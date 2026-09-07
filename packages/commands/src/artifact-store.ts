import { createHash } from "node:crypto";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { commandArtifactSchema, commandLimits, type CommandArtifact } from "@concord/contracts";

export interface CommandArtifactStore {
  bucket: string;
  put(key: string, bytes: Uint8Array, checksum: string): Promise<void>;
  get(artifact: CommandArtifact): Promise<Buffer>;
  close(): void;
}

export function createCommandArtifactStore(environment: NodeJS.ProcessEnv = process.env): CommandArtifactStore | undefined {
  const bucket = environment.S3_COMMAND_BUCKET ?? environment.S3_BUCKET;
  if (!bucket || !environment.S3_ENDPOINT || !environment.S3_ACCESS_KEY_ID || !environment.S3_SECRET_ACCESS_KEY) return undefined;
  const client = new S3Client({ endpoint: environment.S3_ENDPOINT, region: environment.S3_REGION ?? "us-east-1", forcePathStyle: true, credentials: { accessKeyId: environment.S3_ACCESS_KEY_ID, secretAccessKey: environment.S3_SECRET_ACCESS_KEY }, maxAttempts: 2 });
  return {
    bucket,
    put: async (key, bytes, checksum) => {
      if (bytes.length > commandLimits.diffBytes || createHash("sha256").update(bytes).digest("hex") !== checksum) throw new Error("command_artifact_invalid");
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
