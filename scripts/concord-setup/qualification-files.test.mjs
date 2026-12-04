import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, open, rename, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as files from "./qualification-files.mjs";
import * as launch from "./qualification-launch.mjs";

test("directory descriptor walk pins an ancestor while its name is replaced", async () => {
  const root = await mkdtemp(join(tmpdir(), "qualification-walk-"));
  try {
    await mkdir(join(root, "original"));
    await mkdir(join(root, "foreign"));
    for (const [dir, text] of [
      ["original", "approved"],
      ["foreign", "foreign"],
    ]) {
      const f = await open(join(root, dir, "data"), "wx");
      await f.writeFile(text);
      await f.close();
    }
    const file = await files.openPath(
      join(root, "original", "data"),
      false,
      async (part) => {
        if (part === "original") {
          await rename(join(root, "original"), join(root, "pinned"));
          await symlink(join(root, "foreign"), join(root, "original"));
        }
      },
    );
    try {
      assert.equal((await files.readBounded(file, 100)).toString(), "approved");
    } finally {
      await file.close();
    }
  } finally {
    await rm(root, { recursive: true });
  }
});
test("bounded descriptor reads refuse oversized files before JSON parsing", async () => {
  const root = await mkdtemp(join(tmpdir(), "qualification-bound-"));
  const f = await open(join(root, "data"), "wx+");
  try {
    await f.writeFile("x".repeat(4097));
    await assert.rejects(
      files.readBounded(f, 4096),
      /qualification_file_unbounded/,
    );
  } finally {
    await f.close();
    await rm(root, { recursive: true });
  }
});
test("growth while reading cannot bypass the limit or initial identity", async () => {
  const root = await mkdtemp(join(tmpdir(), "qualification-growth-"));
  const f = await open(join(root, "data"), "wx+");
  try {
    await f.writeFile("before");
    await assert.rejects(
      files.readBounded(f, 4096, async () => {
        await f.write("after", 0, "utf8");
      }),
      /qualification_file_changed/,
    );
  } finally {
    await f.close();
    await rm(root, { recursive: true });
  }
});
test("startup failure retains process identity before waiting for guest channel", async () => {
  const order = [];
  await assert.rejects(
    launch.trackStartup(
      { pid: 123 },
      {
        identity: async () => ({ pid: 123, startTime: "7" }),
        record: async (v) => order.push(["record", v]),
        release: async () => order.push(["release"]),
        connect: async () => {
          order.push(["connect"]);
          throw Error("startup_failed");
        },
      },
    ),
    /startup_failed/,
  );
  assert.deepEqual(
    order.map((r) => r[0]),
    ["record", "release", "connect"],
  );
  assert.equal(order[0][1].startTime, "7");
});
test("unqualified writable-image handoff is blocked rather than authorized by hashes", () => {
  assert.throws(
    () => launch.requireProtectedExecutionStorage(),
    /qualification_private_execution_storage_unresolved/,
  );
});
