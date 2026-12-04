import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initializeRuntimeStores } from "./runtime-tool.mjs";

test("operator store initialization binds durable UUIDs without creating runtime or listeners", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-store-bootstrap-"));
  const request = {
    storeId: "11111111-1111-4111-8111-111111111111",
    sourceStoreId: "22222222-2222-4222-8222-222222222222",
  };
  try {
    const result = await initializeRuntimeStores(root, request);
    assert.deepEqual((await readdir(root)).sort(), [
      "command-sources",
      "command-state",
    ]);
    assert.equal(
      await readFile(join(root, "command-state/identity"), "utf8"),
      request.storeId,
    );
    assert.deepEqual(await initializeRuntimeStores(root, request), result);
    await assert.rejects(
      initializeRuntimeStores(root, {
        ...request,
        sourceStoreId: "33333333-3333-4333-8333-333333333333",
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
