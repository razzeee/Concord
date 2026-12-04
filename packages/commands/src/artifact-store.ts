import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import {
  commandArtifactSchema,
  commandLimits,
  type CommandArtifact,
} from "@concord/contracts";
import {
  digestWorkbenchCommandRequest,
  workbenchCaptureSchema,
  type NormalizedCommandRequest,
  type WorkbenchExecutionRequest,
} from "@concord/contracts";

export interface CommandArtifactStore {
  bucket: string;
  put(key: string, bytes: Uint8Array, checksum: string): Promise<void>;
  get(artifact: CommandArtifact): Promise<Buffer>;
  close(): void;
}

function capturePrefix(
  request: NormalizedCommandRequest,
  threadId: string,
  digest: string,
) {
  return `workspaces/${request.workspaceId}/threads/${threadId}/commands/${request.commandRequestId}/${digest}`;
}

// The base archive contains the trusted Git metadata for the pinned revision.
// The editable worktree archive excludes .git and restores into an empty tree.
export async function retainWorkbenchCapture(
  store: CommandArtifactStore,
  request: NormalizedCommandRequest,
  threadId: string,
  base: Buffer,
  worktree: Buffer,
  reviewDiff: string,
) {
  const checksum = (bytes: Buffer | string) =>
    createHash("sha256").update(bytes).digest("hex");
  const binding = {
    threadId,
    baseChecksum: checksum(base),
    worktreeChecksum: checksum(worktree),
    reviewDiffChecksum: checksum(reviewDiff),
  };
  const capture = workbenchCaptureSchema.parse({
    ...binding,
    baseBytes: base.length,
    worktreeBytes: worktree.length,
    reviewDiff,
  });
  const digest = await digestWorkbenchCommandRequest({
    version: "workbench-command-request-v1",
    request,
    ...binding,
  });
  const prefix = capturePrefix(request, threadId, digest);
  await Promise.all([
    store.put(`${prefix}/base`, base, binding.baseChecksum),
    store.put(`${prefix}/worktree`, worktree, binding.worktreeChecksum),
  ]);
  return capture;
}

export async function readWorkbenchCapture(
  store: CommandArtifactStore,
  body: WorkbenchExecutionRequest,
) {
  const {
    threadId,
    baseChecksum,
    worktreeChecksum,
    reviewDiffChecksum,
    baseBytes,
    worktreeBytes,
  } = body.capture;
  const digest = await digestWorkbenchCommandRequest({
    version: "workbench-command-request-v1",
    request: body.command,
    threadId,
    baseChecksum,
    worktreeChecksum,
    reviewDiffChecksum,
  });
  if (digest !== body.commandDigest) throw new Error("command_digest_mismatch");
  const prefix = capturePrefix(body.command, threadId, digest);
  const get = (name: string, bytes: number, checksum: string) =>
    store.get({
      bucket: store.bucket,
      key: `${prefix}/${name}`,
      bytes,
      checksum,
      mediaType: "application/octet-stream",
    });
  const [base, worktree] = await Promise.all([
    get("base", baseBytes, baseChecksum),
    get("worktree", worktreeBytes, worktreeChecksum),
  ]);
  return { base, worktree };
}

function resolveArtifactPath(rootDir: string, key: string): string {
  const cleanKey = key.replace(/^\/+/, "");
  if (!cleanKey || cleanKey.includes("\0"))
    throw new Error("command_artifact_invalid");
  const root = resolve(rootDir);
  const target = resolve(root, cleanKey);
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error("command_artifact_invalid");
  }
  return target;
}

export function createCommandArtifactStore(
  environment: NodeJS.ProcessEnv = process.env,
): CommandArtifactStore | undefined {
  const rootDir = (environment.CONCORD_ARTIFACT_DIR ?? "").trim();
  if (!rootDir) return undefined;
  const bucket = "local";
  return {
    bucket,
    put: async (key, bytes, checksum) => {
      if (
        bytes.length > commandLimits.diffBytes ||
        createHash("sha256").update(bytes).digest("hex") !== checksum
      ) {
        throw new Error("command_artifact_invalid");
      }
      const targetPath = resolveArtifactPath(rootDir, key);
      await mkdir(dirname(targetPath), { recursive: true });
      const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmpPath, bytes);
        await rename(tmpPath, targetPath);
      } catch (error) {
        await rm(tmpPath, { force: true }).catch(() => {});
        throw error;
      }
    },
    get: async (input) => {
      const artifact = commandArtifactSchema.parse(input);
      if (
        artifact.bucket !== bucket ||
        artifact.bytes > commandLimits.diffBytes
      ) {
        throw new Error("command_artifact_invalid");
      }
      const targetPath = resolveArtifactPath(rootDir, artifact.key);
      const bytes = await readFile(targetPath);
      if (
        bytes.length !== artifact.bytes ||
        createHash("sha256").update(bytes).digest("hex") !== artifact.checksum
      ) {
        throw new Error("command_artifact_invalid");
      }
      return bytes;
    },
    close: () => {},
  };
}
