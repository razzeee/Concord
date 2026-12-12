import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createCommandArtifactStore } from "./artifact-store.js";

test("missing artifact directory configuration is unavailable, not an in-memory fallback", () => {
  expect(createCommandArtifactStore({})).toBeUndefined();
});

test("capture admission counts retained data across workspaces without blocking receipts", async () => {
  const root = await mkdtemp(join(tmpdir(), "capture-budget-"));
  const store = createCommandArtifactStore({ CONCORD_ARTIFACT_DIR: root })!;
  const bytes = Buffer.from("capture");
  const checksum = createHash("sha256").update(bytes).digest("hex");
  try {
    const previous = join(root, "workspaces/first/threads/a/commands/b/c");
    await mkdir(previous, { recursive: true });
    await writeFile(join(previous, "base"), "");
    await truncate(join(previous, "base"), 8 * 1024 ** 3);
    await expect(
      store.put(
        "workspaces/second/threads/a/commands/b/c/worktree",
        bytes,
        checksum,
      ),
    ).rejects.toThrow("command_capture_capacity");
    await store.put("workspaces/second/executions/a/stdout", bytes, checksum);
  } finally {
    await rm(root, { recursive: true });
  }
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
    await store.remove(key);
    await expect(store.get(artifact)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    store.close();
    await rm(rootDir, { recursive: true, force: true });
  }
});
