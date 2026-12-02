import { createHash } from "node:crypto";
import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { commandArtifactSchema, commandLimits, type CommandArtifact } from "@concord/contracts";
import { digestWorkbenchCommandRequest, workbenchCaptureSchema, type NormalizedCommandRequest, type WorkbenchExecutionRequest } from "@concord/contracts";

export interface CommandArtifactStore {
  bucket: string;
  put(key: string, bytes: Uint8Array, checksum: string): Promise<void>;
  get(artifact: CommandArtifact): Promise<Buffer>;
  close(): void;
}

function capturePrefix(request: NormalizedCommandRequest, threadId: string, digest: string) {
  return `workspaces/${request.workspaceId}/threads/${threadId}/commands/${request.commandRequestId}/${digest}`;
}

// The base archive contains the trusted Git metadata for the pinned revision.
// The editable worktree archive excludes .git and restores into an empty tree.
export async function retainWorkbenchCapture(store: CommandArtifactStore, request: NormalizedCommandRequest, threadId: string,
  base: Buffer, worktree: Buffer, reviewDiff: string) {
  const checksum = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
  const binding = { threadId, baseChecksum: checksum(base), worktreeChecksum: checksum(worktree), reviewDiffChecksum: checksum(reviewDiff) };
  const capture = workbenchCaptureSchema.parse({ ...binding, baseBytes: base.length, worktreeBytes: worktree.length, reviewDiff });
  const digest = await digestWorkbenchCommandRequest({ version: "workbench-command-request-v1", request, ...binding });
  const prefix = capturePrefix(request, threadId, digest);
  await Promise.all([store.put(`${prefix}/base`, base, binding.baseChecksum), store.put(`${prefix}/worktree`, worktree, binding.worktreeChecksum)]);
  return capture;
}

export async function readWorkbenchCapture(store: CommandArtifactStore, body: WorkbenchExecutionRequest) {
  const { threadId, baseChecksum, worktreeChecksum, reviewDiffChecksum, baseBytes, worktreeBytes } = body.capture;
  const digest = await digestWorkbenchCommandRequest({ version: "workbench-command-request-v1", request: body.command, threadId, baseChecksum, worktreeChecksum, reviewDiffChecksum });
  if (digest !== body.commandDigest) throw new Error("command_digest_mismatch");
  const prefix = capturePrefix(body.command, threadId, digest);
  const get = (name: string, bytes: number, checksum: string) => store.get({ bucket: store.bucket, key: `${prefix}/${name}`,
    bytes, checksum, mediaType: "application/octet-stream" });
  const [base, worktree] = await Promise.all([get("base", baseBytes, baseChecksum), get("worktree", worktreeBytes, worktreeChecksum)]);
  return { base, worktree };
}

export function createCommandArtifactStore(environment: NodeJS.ProcessEnv = process.env): CommandArtifactStore | undefined {
  const bucket = environment.S3_COMMAND_BUCKET ?? environment.S3_BUCKET;
  if (!bucket || !environment.S3_ENDPOINT || !environment.S3_ACCESS_KEY_ID || !environment.S3_SECRET_ACCESS_KEY) return undefined;
  const client = new S3Client({ endpoint: environment.S3_ENDPOINT, region: environment.S3_REGION ?? "us-east-1", forcePathStyle: true, credentials: { accessKeyId: environment.S3_ACCESS_KEY_ID, secretAccessKey: environment.S3_SECRET_ACCESS_KEY }, maxAttempts: 2 });
  let bucketReady: Promise<void> | undefined;
  const ensureBucket = () => (bucketReady ??= (async () => {
    const abortSignal = AbortSignal.timeout(30_000);
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal });
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      const name = (error as { name?: string }).name;
      if (status !== 404 && name !== "NotFound" && name !== "NoSuchBucket") throw error;
      try {
        await client.send(new CreateBucketCommand({ Bucket: bucket }), { abortSignal });
      } catch (createError) {
        const createName = (createError as { name?: string }).name;
        if (createName !== "BucketAlreadyOwnedByYou" && createName !== "BucketAlreadyExists") throw createError;
      }
    }
  })().catch((error) => {
    bucketReady = undefined;
    throw error;
  }));
  return {
    bucket,
    put: async (key, bytes, checksum) => {
      if (bytes.length > commandLimits.diffBytes || createHash("sha256").update(bytes).digest("hex") !== checksum) throw new Error("command_artifact_invalid");
      await ensureBucket();
      const result = await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentLength: bytes.length, ContentType: "application/octet-stream", ChecksumSHA256: Buffer.from(checksum, "hex").toString("base64") }), { abortSignal: AbortSignal.timeout(30_000) });
      if (result.ChecksumSHA256 !== Buffer.from(checksum, "hex").toString("base64")) throw new Error("command_artifact_checksum_unverified");
    },
    get: async (input) => {
      const artifact = commandArtifactSchema.parse(input);
      if (artifact.bucket !== bucket || artifact.bytes > commandLimits.diffBytes) throw new Error("command_artifact_invalid");
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: artifact.key }), { abortSignal: AbortSignal.timeout(30_000) });
      if (!response.Body || response.ContentLength !== artifact.bytes || !(Symbol.asyncIterator in response.Body)) throw new Error("command_artifact_invalid");
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > artifact.bytes) throw new Error("command_artifact_invalid");
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (bytes.length !== artifact.bytes || createHash("sha256").update(bytes).digest("hex") !== artifact.checksum) throw new Error("command_artifact_invalid");
      return bytes;
    },
    close: () => client.destroy(),
  };
}
