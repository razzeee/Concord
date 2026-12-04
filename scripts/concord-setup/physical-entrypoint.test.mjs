import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readProcessIdentity,
  waitAndExec,
  waitForRootPublication,
} from "./physical-entrypoint.mjs";

test("physical entrypoint reports the complete current process identity without changing it", async () => {
  const identity = await readProcessIdentity();
  assert.equal(identity.pid, process.pid);
  assert.match(identity.bootId, /^[a-f0-9-]{36}$/);
  assert.match(identity.startTime, /^\d+$/);
  assert.match(identity.pidNamespace, /^\d+$/);
});

test("physical entrypoint refuses unsafe publication paths before waiting", async () => {
  await assert.rejects(
    waitForRootPublication("/tmp", "../published"),
    /physical_publication_path_invalid/,
  );
  await assert.rejects(
    waitAndExec({ directory: "/tmp", name: "../published", arguments: [] }),
    /physical_publication_path_invalid/,
  );
});
