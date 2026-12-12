import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { openCommandGuest } from "@concord/agents/command-guest";
import {
  createCommandArtifactStore,
  type CommandArtifactStore,
  readWorkbenchCapture,
} from "@concord/commands/artifact-store";
import {
  commandLimits,
  commandResultSchema,
  type CommandResult,
  type CommandExecutionRequest,
  type WorkbenchExecutionRequest,
} from "@concord/contracts";
import type { createSecretDelivery } from "./command-secret.js";
import type { createDestinationReader } from "./command-destination.js";
import { retainCommandOutput } from "./artifacts.js";
import type { WorkbenchRuntime } from "./commands.js";

export function commandGuestConfiguration() {
  const directory = process.env.CONCORD_WORKBENCH_GUEST_DIR;
  const digest = process.env.CONCORD_WORKBENCH_GUEST_SHA256;
  const store = createCommandArtifactStore();
  if (!directory || !digest || !/^[a-f0-9]{128}$/.test(digest) || !store)
    return;
  return {
    image: { directory, digest },
    store,
    artifactRoot: process.env.CONCORD_ARTIFACT_DIR!.trim(),
  };
}

export function createWorkbenchRuntime(
  root: string,
  hostReady: () => Promise<boolean>,
): WorkbenchRuntime | undefined {
  const config = commandGuestConfiguration();
  if (!config) return;
  const { image, store } = config;
  const running = new Map<string, AbortController>();
  const slot = join(root, "command-state", "workbench-slot");
  const cleanup = () => rm(slot, { recursive: true, force: true });
  return {
    reconcile: cleanup,
    available: hostReady,
    async cancel({ executionOperationId }) {
      const current = running.get(executionOperationId);
      if (!current) return { state: "unknown" };
      current.abort();
      return { state: "started" };
    },
    async execute(body, claim, checkpoint, leaseFd) {
      const { executionOperationId } = body;
      if (!(await hostReady())) throw Error("command_runtime_unavailable");
      const capture = await readWorkbenchCapture(store, body);
      const controller = new AbortController();
      await mkdir(slot, { mode: 0o700 });
      const guest = await openCommandGuest(
        slot,
        image,
        { ...capture, reviewDiffChecksum: body.capture.reviewDiffChecksum },
        controller.signal,
        leaseFd,
      );
      running.set(executionOperationId, controller);
      try {
        const verificationDigest = await claim();
        if (!verificationDigest) return;
        checkpoint(
          await collectGuestCommand(
            guest,
            image.digest,
            body,
            verificationDigest,
            controller,
            store,
          ),
        );
      } finally {
        running.delete(executionOperationId);
        await guest.close();
        await cleanup();
      }
    },
  };
}

export async function collectGuestCommand(
  guest: Awaited<ReturnType<typeof openCommandGuest>>,
  digest: string,
  body: WorkbenchExecutionRequest | CommandExecutionRequest,
  verificationDigest: string,
  controller: AbortController,
  store: CommandArtifactStore,
  grants?: {
    deliver: ReturnType<typeof createSecretDelivery>;
    read: ReturnType<typeof createDestinationReader>;
  },
): Promise<CommandResult> {
  const { executionOperationId, commandDigest, objectPrefix } = body;
  const imageDigest = `sha256:${createHash("sha256").update(Buffer.from(digest, "hex")).digest("hex")}`;
  const empty = { head: "", tail: "", omittedBytes: 0, artifact: null };
  const result: CommandResult = {
    version: "command-result-v1",
    executionOperationId,
    commandDigest,
    verificationDigest,
    state: "failed",
    reason: "collection_failed",
    exitCode: null,
    signal: null,
    limits: commandLimits,
    runtime: { kind: "qemu-kvm", imageDigest },
    stdout: empty,
    stderr: empty,
    diff: null,
    changedFiles: { complete: false, files: [] },
    cleanup: "completed",
    startedAt: new Date().toISOString(),
    completedAt: "",
  };
  const timeout = setTimeout(() => {
    controller.abort("wall_time_limit");
  }, commandLimits.wallTimeMs);
  try {
    const secretCommand =
      body.version === "command-execution-v1" && body.secretGrant ? body : null;
    if (secretCommand) result.outputWithheld = "secret";
    controller.signal.throwIfAborted();
    if (secretCommand) {
      if (!grants) throw Error("command_secret_unavailable");
      await grants.deliver(secretCommand, async (bytes) => {
        controller.signal.throwIfAborted();
        const secret = Uint8Array.from(bytes);
        try {
          const output = await guest.execute(body.command.command, secret);
          result.exitCode = commandResultSchema.shape.exitCode.parse(
            output.exitCode,
          );
        } finally {
          secret.fill(0);
        }
      });
      result.state = "completed";
      result.reason = "process_exited";
    } else {
      const execute = async () => {
        if (body.version !== "command-execution-v1" || !body.destinationGrant)
          return guest.execute(body.command.command);
        if (!grants) throw Error("command_destination_unavailable");
        const access = new AbortController();
        const signal = AbortSignal.any([controller.signal, access.signal]);
        try {
          return await guest.executeWithDestination(
            body.command.command,
            body.destinationGrant.origin,
            (url) => grants.read(body, url, signal),
          );
        } finally {
          access.abort();
        }
      };
      const output = await execute();
      result.exitCode = commandResultSchema.shape.exitCode.parse(
        output.exitCode,
      );
      result.reason = "object_upload_failed";
      const retain = async (name: string, bytes: Buffer, limit: number) => {
        const retained = await retainCommandOutput(
          bytes,
          `${objectPrefix}/${name}`,
          limit,
          store,
        );
        await store.get(retained.artifact);
        return retained;
      };
      result.stdout = await retain(
        "stdout",
        output.stdout,
        commandLimits.stdoutBytes,
      );
      result.stderr = await retain(
        "stderr",
        output.stderr,
        commandLimits.stderrBytes,
      );
      result.reason = "collection_failed";
      const { files, diff } = await guest.changes();
      result.changedFiles = commandResultSchema.shape.changedFiles.parse({
        complete: files.length <= commandLimits.changedFiles,
        files: files.slice(0, commandLimits.changedFiles),
      });
      result.reason = "object_upload_failed";
      result.diff = (
        await retain("diff", diff, commandLimits.diffBytes)
      ).artifact;
      if (files.length > commandLimits.changedFiles) {
        result.reason = "changed_file_limit";
      } else {
        result.reason = "process_exited";
        result.state = "completed";
      }
    }
  } catch {
    result.state = "failed";
  }
  if (controller.signal.aborted) {
    const timedOut = controller.signal.reason === "wall_time_limit";
    result.state = timedOut ? "timed_out" : "cancelled";
    result.reason = timedOut ? "wall_time_limit" : "cancelled";
  }
  result.completedAt = new Date().toISOString();
  clearTimeout(timeout);
  return commandResultSchema.parse(result);
}
