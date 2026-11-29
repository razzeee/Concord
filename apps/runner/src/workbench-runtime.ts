import { createHash } from "node:crypto";
import { readWorkbenchCapture, type CommandArtifactStore } from "@concord/commands/artifact-store";
import { WorkbenchGuest, inspectWorkbenchCapture, type GuestIdentity } from "@concord/agents/workbench-guest";
import { commandLimits, type CommandResult, type WorkbenchExecutionRequest } from "@concord/contracts";
import { openCommandStore } from "./command-store.js";
import type { WorkbenchRuntime } from "./commands.js";

export async function createWorkbenchRuntime(root: string, image: string, store: CommandArtifactStore) {
  const db = await openCommandStore(root);
  db.exec("CREATE TABLE IF NOT EXISTS workbench_guests (operation TEXT PRIMARY KEY, identity TEXT NOT NULL, started TEXT NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0, receipt TEXT)");
  const active = new Map<string, AbortController>();
  function failed(body: WorkbenchExecutionRequest, verificationDigest: string, startedAt: string): CommandResult {
    const empty = { head: "", tail: "", omittedBytes: 0, artifact: null };
    return { version: "command-result-v1", executionOperationId: body.executionOperationId, commandDigest: body.commandDigest,
      verificationDigest, limits: commandLimits, runtime: { kind: "rootless-podman", imageDigest: `sha256:${image.replace(/^sha256:/, "")}` },
      startedAt, completedAt: new Date().toISOString(), state: "failed", reason: "collection_failed", exitCode: null, signal: null,
      stdout: empty, stderr: empty, diff: null, changedFiles: { complete: false, files: [] }, cleanup: "completed" };
  }
  const row = (id: string) => db.prepare("SELECT identity,started,cancelled,receipt FROM workbench_guests WHERE operation=?").get(id) as
    { identity: string; started: string; cancelled: number; receipt: string | null } | undefined;
  async function finish(body: WorkbenchExecutionRequest, identity: GuestIdentity, result: CommandResult) {
    // Persist collection before cleanup so a process restart can complete it.
    db.prepare("UPDATE workbench_guests SET receipt=? WHERE operation=?").run(JSON.stringify(result), body.executionOperationId);
    try {
      await WorkbenchGuest.removeIdentity(identity);
      return result;
    } catch {
      return { ...result, state: "failed" as const, reason: "cleanup_failed" as const, cleanup: "failed" as const };
    }
  }
  const runtime: WorkbenchRuntime = {
    available: async () => WorkbenchGuest.checkImage(image).then(() => true, () => false),
    async execute(body, claim) {
      const id = body.executionOperationId;
      const retained = await readWorkbenchCapture(store, body);
      const prior = row(id);
      if (prior) await WorkbenchGuest.removeIdentity(JSON.parse(prior.identity));
      const code = body.command.sources.find(source => source.kind === "code");
      if (code?.availability !== "available") throw Error("Workbench base revision unavailable");
      const guest = await WorkbenchGuest.forExecution(image, retained.base, code.revision);
      const started = new Date().toISOString();
      const abort = new AbortController();
      active.set(id, abort);
      let result: CommandResult | undefined;
      let timer: NodeJS.Timeout | undefined;
      try {
        db.prepare("INSERT INTO workbench_guests(operation,identity,started) VALUES(?,?,?) ON CONFLICT(operation) DO UPDATE SET identity=excluded.identity,started=excluded.started")
          .run(id, JSON.stringify(guest.identity), started);
        await guest.restore(retained.base);
        await guest.restore(retained.worktree);
        const verification = await claim();
        result = failed(body, verification, started);
        const chunks: Record<"stdout" | "stderr", Buffer[]> = { stdout: [], stderr: [] };
        const sizes = { stdout: 0, stderr: 0 };
        function collect(stream: "stdout" | "stderr", bytes: Uint8Array) {
          const limit = commandLimits[`${stream}Bytes`];
          const remaining = limit - sizes[stream];
          if (remaining > 0) chunks[stream].push(Buffer.from(bytes.subarray(0, remaining)));
          sizes[stream] += bytes.length;
          if (sizes[stream] > limit) abort.abort(`${stream}_limit`);
        }
        timer = setTimeout(() => abort.abort("wall_time_limit"), commandLimits.wallTimeMs);
        if (row(id)?.cancelled) abort.abort("cancelled");
        if (!abort.signal.aborted) {
          const command = body.command.command;
          const process = await guest.process([command.executable, ...command.arguments], command.workingDirectory, bytes => collect("stdout", bytes), bytes => collect("stderr", bytes));
          const stop = () => process.close();
          abort.signal.addEventListener("abort", stop, { once: true });
          if (abort.signal.aborted) stop();
          process.closeStdin();
          try { result.exitCode = await process.exited; }
          catch (error) { if (!abort.signal.aborted) throw error; }
          finally { abort.signal.removeEventListener("abort", stop); }
        }
        clearTimeout(timer);
        async function upload(name: string, bytes: Buffer) {
          const key = `${body.objectPrefix}/${name}`, checksum = createHash("sha256").update(bytes).digest("hex");
          try { await store.put(key, bytes, checksum); }
          catch (error) { result!.reason = "object_upload_failed"; throw error; }
          return { key, checksum, bucket: store.bucket, mediaType: "application/octet-stream" as const, bytes: bytes.length };
        }
        for (const stream of ["stdout", "stderr"] as const) {
          const bytes = Buffer.concat(chunks[stream]);
          const head = bytes.subarray(0, 32768), tail = bytes.subarray(Math.max(head.length, bytes.length - 32768));
          result[stream] = { head: head.toString(), tail: tail.toString(), omittedBytes: sizes[stream] - head.length - tail.length, artifact: await upload(stream, bytes) };
        }
        if (abort.signal.aborted) {
          result.reason = abort.signal.reason;
          result.state = result.reason === "wall_time_limit" ? "timed_out" : result.reason === "cancelled" ? "cancelled" : "failed";
        } else {
          const changes = await inspectWorkbenchCapture(image, retained.base, await guest.capture(), retained.worktree);
          const files = changes.changedFiles.map(({ status, path }) => ({ path, change: status === "A" ? "added" as const : status === "D" ? "deleted" as const : "modified" as const }))
            .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
          result.changedFiles = { files: files.slice(0, commandLimits.changedFiles), complete: files.length <= commandLimits.changedFiles };
          if (result.changedFiles.complete) {
            result.diff = await upload("diff", Buffer.from(changes.diff));
            result.state = "completed";
            result.reason = "process_exited";
          } else result.reason = "changed_file_limit";
        }
      } catch (error) {
        if (!result) { await guest.remove(); throw error; }
      } finally { clearTimeout(timer); active.delete(id); guest.connection.close(); }
      result.completedAt = new Date().toISOString();
      return finish(body, guest.identity, result);
    },
    async recover(body, verification) {
      const prior = row(body.executionOperationId);
      if (!prior) throw Error("Workbench execution identity unavailable");
      const result = prior.receipt ? JSON.parse(prior.receipt) as CommandResult : failed(body, verification, prior.started);
      return finish(body, JSON.parse(prior.identity), result);
    },
    async cancel(body) {
      db.prepare("UPDATE workbench_guests SET cancelled=1 WHERE operation=?").run(body.executionOperationId);
      active.get(body.executionOperationId)?.abort("cancelled");
      return { state: row(body.executionOperationId) ? "started" : "not_started" };
    },
  };
  return { ...runtime, close: () => db.close() };
}
