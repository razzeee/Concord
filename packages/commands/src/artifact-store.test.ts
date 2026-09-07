import { createHash } from "node:crypto";
import { CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { expect, test } from "vitest";
import { createCommandArtifactStore } from "./artifact-store.js";

test("missing object storage configuration is unavailable, not an in-memory fallback", () => {
  expect(createCommandArtifactStore({})).toBeUndefined();
});

test.skipIf(!process.env.TEST_S3_ENDPOINT)("MinIO stores complete binary output and rejects a mismatched receipt checksum", async () => {
  const bucket = `concord-command-test-${crypto.randomUUID()}`;
  const environment = { S3_ENDPOINT: process.env.TEST_S3_ENDPOINT!, S3_BUCKET: bucket, S3_ACCESS_KEY_ID: process.env.TEST_S3_ACCESS_KEY_ID ?? "concord", S3_SECRET_ACCESS_KEY: process.env.TEST_S3_SECRET_ACCESS_KEY ?? "replace-with-a-long-random-value" };
  const client = new S3Client({ endpoint: environment.S3_ENDPOINT, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: environment.S3_ACCESS_KEY_ID, secretAccessKey: environment.S3_SECRET_ACCESS_KEY } });
  const store = createCommandArtifactStore(environment)!;
  const key = "test/stdout", bytes = Buffer.from([0, 255, 10, 32, 65]);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  try {
    await store.put(key, bytes, checksum);
    const artifact = { bucket, key, bytes: bytes.length, checksum, mediaType: "application/octet-stream" as const };
    expect(await store.get(artifact)).toEqual(bytes);
    await expect(store.get({ ...artifact, checksum: "a".repeat(64) })).rejects.toThrow("command_artifact_invalid");
  } finally {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    await client.send(new DeleteBucketCommand({ Bucket: bucket }));
    store.close(); client.destroy();
  }
});
