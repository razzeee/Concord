import { createHash } from "node:crypto";
import {
  readWorkbenchCapture,
  type CommandArtifactStore,
} from "@concord/commands/artifact-store";
import {
  WorkbenchGuest,
  inspectWorkbenchCapture,
} from "@concord/agents/workbench-guest";
import {
  commandLimits,
  type CommandResult,
  type WorkbenchExecutionRequest,
} from "@concord/contracts";
import { openCommandStore } from "./command-store.js";
import type { WorkbenchRuntime } from "./commands.js";

export async function createWorkbenchRuntime(
  root: string,
  image: string,
  store: CommandArtifactStore,
) {
  const db = await openCommandStore(root);
  db.exec(
    "CREATE TABLE IF NOT EXISTS workbench_guest_runs (operation TEXT PRIMARY KEY, started TEXT NOT NULL, launch_attempted INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0, receipt TEXT)",
  );
  const active = new Map<string, AbortController>();
  function failed(
    body: WorkbenchExecutionRequest,
    verificationDigest: string,
    startedAt: string,
  ): CommandResult {
    const empty = { head: "", tail: "", omittedBytes: 0, artifact: null };
    return {
      version: "command-result-v1",
      executionOperationId: body.executionOperationId,
      commandDigest: body.commandDigest,
      verificationDigest,
      limits: commandLimits,
      runtime: {
        kind: "rootless-podman",
        imageDigest: `sha256:${image.replace(/^sha256:/, "")}`,
      },
      startedAt,
      completedAt: new Date().toISOString(),
      state: "failed",
      reason: "collection_failed",
      exitCode: null,
      signal: null,
      stdout: empty,
      stderr: empty,
      diff: null,
      changedFiles: { complete: false, files: [] },
      cleanup: "completed",
    };
  }
  const row = (id: string) =>
    db
      .prepare(
        "SELECT started,launch_attempted,cancelled,receipt FROM workbench_guest_runs WHERE operation=?",
      )
      .get(id) as
      | {
          started: string;
          launch_attempted: number;
          cancelled: number;
          receipt: string | null;
        }
      | undefined;
  async function finish(
    body: WorkbenchExecutionRequest,
    result: CommandResult,
  ) {
    // Persist collection before cleanup so a process restart can complete it.
    db.prepare(
      "UPDATE workbench_guest_runs SET receipt=? WHERE operation=?",
    ).run(JSON.stringify(result), body.executionOperationId);
    try {
      await WorkbenchGuest.removeOperation(body.executionOperationId);
      return result;
    } catch {
      return {
        ...result,
        state: "failed" as const,
        reason: "cleanup_failed" as const,
        cleanup: "failed" as const,
      };
    }
  }
  async function prepare(body: WorkbenchExecutionRequest) {
    const retained = await readWorkbenchCapture(store, body);
    const code = body.command.sources.find((source) => source.kind === "code");
    if (code?.availability !== "available")
      throw Error("Workbench base revision unavailable");
    const guest = await WorkbenchGuest.forExecution(
      image,
      retained.base,
      code.revision,
      body.executionOperationId,
    );
    try {
      await guest.restore(retained.base);
      await guest.restore(retained.worktree);
      return { guest, retained };
    } catch (error) {
      guest.connection.close();
      throw error;
    }
  }
  const runtime: WorkbenchRuntime = {
    available: async () =>
      WorkbenchGuest.checkImage(image).then(
        () => true,
        () => false,
      ),
    async execute(body, claim) {
      const id = body.executionOperationId;
      const started = new Date().toISOString();
      if (row(id)) await WorkbenchGuest.removeOperation(id);
      db.prepare(
        "INSERT OR IGNORE INTO workbench_guest_runs(operation,started) VALUES(?,?)",
      ).run(id, started);
      const prepared = await prepare(body).catch(() => null);
      const verification = await claim().catch(async (error) => {
        prepared?.guest.connection.close();
        await WorkbenchGuest.removeOperation(id);
        throw error;
      });
      const result = failed(body, verification, started);
      result.reason = "sandbox_setup_failed";
      if (!prepared) return finish(body, result);
      const { guest, retained } = prepared;
      const abort = new AbortController();
      active.set(id, abort);
      let timer: NodeJS.Timeout | undefined;
      try {
        const chunks: Record<"stdout" | "stderr", Buffer[]> = {
          stdout: [],
          stderr: [],
        };
        const sizes = { stdout: 0, stderr: 0 };
        function collect(stream: "stdout" | "stderr", bytes: Uint8Array) {
          const limit = commandLimits[`${stream}Bytes`];
          const remaining = limit - sizes[stream];
          if (remaining > 0)
            chunks[stream].push(Buffer.from(bytes.subarray(0, remaining)));
          sizes[stream] += bytes.length;
          if (sizes[stream] > limit) abort.abort(`${stream}_limit`);
        }
        timer = setTimeout(
          () => abort.abort("wall_time_limit"),
          commandLimits.wallTimeMs,
        );
        if (row(id)?.cancelled) abort.abort("cancelled");
        if (!abort.signal.aborted) {
          const command = body.command.command;
          const process = await guest.process(
            [command.executable, ...command.arguments],
            command.workingDirectory,
            (bytes) => collect("stdout", bytes),
            (bytes) => collect("stderr", bytes),
            () => {
              abort.signal.throwIfAborted();
              db.prepare(
                "UPDATE workbench_guest_runs SET launch_attempted=1 WHERE operation=?",
              ).run(id);
              result.reason = "collection_failed";
            },
          );
          const stop = () => process.close();
          abort.signal.addEventListener("abort", stop, { once: true });
          if (abort.signal.aborted) stop();
          process.closeStdin();
          try {
            result.exitCode = await process.exited;
          } catch (error) {
            if (!abort.signal.aborted) throw error;
          } finally {
            abort.signal.removeEventListener("abort", stop);
          }
        }
        clearTimeout(timer);
        async function upload(name: string, bytes: Buffer) {
          const key = `${body.objectPrefix}/${name}`,
            checksum = createHash("sha256").update(bytes).digest("hex");
          try {
            await store.put(key, bytes, checksum);
          } catch (error) {
            result.reason = "object_upload_failed";
            throw error;
          }
          return {
            key,
            checksum,
            bucket: store.bucket,
            mediaType: "application/octet-stream" as const,
            bytes: bytes.length,
          };
        }
        for (const stream of ["stdout", "stderr"] as const) {
          const bytes = Buffer.concat(chunks[stream]);
          const head = bytes.subarray(0, 32768),
            tail = bytes.subarray(Math.max(head.length, bytes.length - 32768));
          result[stream] = {
            head: head.toString(),
            tail: tail.toString(),
            omittedBytes: sizes[stream] - head.length - tail.length,
            artifact: await upload(stream, bytes),
          };
        }
        if (abort.signal.aborted) {
          result.reason = abort.signal.reason;
          result.state =
            result.reason === "wall_time_limit"
              ? "timed_out"
              : result.reason === "cancelled"
                ? "cancelled"
                : "failed";
        } else {
          const changes = await inspectWorkbenchCapture(
            image,
            retained.base,
            await guest.capture(),
            retained.worktree,
            id,
          );
          const files = changes.changedFiles
            .map(({ status, path }) => ({
              path,
              change:
                status === "A"
                  ? ("added" as const)
                  : status === "D"
                    ? ("deleted" as const)
                    : ("modified" as const),
            }))
            .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
          result.changedFiles = {
            files: files.slice(0, commandLimits.changedFiles),
            complete: files.length <= commandLimits.changedFiles,
          };
          if (result.changedFiles.complete) {
            result.diff = await upload("diff", Buffer.from(changes.diff));
            result.state = "completed";
            result.reason = "process_exited";
          } else result.reason = "changed_file_limit";
        }
      } catch {
        // The last recorded phase distinguishes setup failure from an uncertain launch.
      } finally {
        clearTimeout(timer);
        active.delete(id);
        guest.connection.close();
      }
      result.completedAt = new Date().toISOString();
      return finish(body, result);
    },
    async recover(body, verification) {
      const prior = row(body.executionOperationId);
      if (!prior) throw Error("Workbench execution identity unavailable");
      const result = prior.receipt
        ? (JSON.parse(prior.receipt) as CommandResult)
        : failed(body, verification, prior.started);
      if (!prior.receipt && !prior.launch_attempted)
        result.reason = "sandbox_setup_failed";
      return finish(body, result);
    },
    async cancel(body) {
      db.prepare(
        "UPDATE workbench_guest_runs SET cancelled=1 WHERE operation=?",
      ).run(body.executionOperationId);
      active.get(body.executionOperationId)?.abort("cancelled");
      return {
        state: row(body.executionOperationId) ? "started" : "not_started",
      };
    },
  };
  return { ...runtime, close: () => db.close() };
}
