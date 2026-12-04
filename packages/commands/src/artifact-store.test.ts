import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createCommandArtifactStore } from "./artifact-store.js";

test("missing artifact directory configuration is unavailable, not an in-memory fallback", () => {
  expect(createCommandArtifactStore({})).toBeUndefined();
});

test("local filesystem artifact store stores complete binary output and rejects mismatched checksum or traversal", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "concord-artifacts-test-"));
  const store = createCommandArtifactStore({ CONCORD_ARTIFACT_DIR: rootDir })!;
  const key = "test/stdout";
  const bytes = Buffer.from([0, 255, 10, 32, 65]);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  try {
    await store.put(key, bytes, checksum);
    const artifact = {
      bucket: store.bucket,
      key,
      bytes: bytes.length,
      checksum,
      mediaType: "application/octet-stream" as const,
    };
    expect(await store.get(artifact)).toEqual(bytes);
    await expect(
      store.get({ ...artifact, checksum: "a".repeat(64) }),
    ).rejects.toThrow("command_artifact_invalid");
    await expect(store.put("../escape", bytes, checksum)).rejects.toThrow(
      "command_artifact_invalid",
    );
  } finally {
    store.close();
    await rm(rootDir, { recursive: true, force: true });
  }
});
