import { createHash } from "node:crypto";
import { commandArtifactSchema } from "@concord/contracts";

export interface CommandObjectStore {
  bucket: string;
  put(key: string, bytes: Uint8Array, checksum: string): Promise<void>;
}

export async function retainCommandOutput(
  bytes: Buffer,
  key: string,
  limit: number,
  store: CommandObjectStore,
) {
  if (bytes.length > limit) throw new Error("command_output_limit");
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const artifact = commandArtifactSchema.parse({
    bucket: store.bucket,
    key,
    bytes: bytes.length,
    checksum,
    mediaType: "application/octet-stream",
  });
  await store.put(key, bytes, checksum);
  return {
    head: bytes.subarray(0, 32768).toString("utf8"),
    tail:
      bytes.length > 32768
        ? bytes.subarray(Math.max(32768, bytes.length - 32768)).toString("utf8")
        : "",
    omittedBytes: Math.max(0, bytes.length - 65536),
    artifact,
  };
}
