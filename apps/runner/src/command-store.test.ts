import { test, expect } from "vitest";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCommandStore } from "./command-store.js";

test("one-shot signed initialization persists schema without runtime or listeners", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-bootstrap-"));
  try {
    const state = await openCommandStore(root);
    state.prepare("INSERT INTO nonces VALUES(?)").run("retained-nonce");
    state.close();
    expect(await readdir(root)).toEqual(["command-state"]);
    const reopened = await openCommandStore(root);
    try {
      expect(reopened.prepare("SELECT nonce FROM nonces").get()).toEqual({
        nonce: "retained-nonce",
      });
      for (const table of [
        "operations",
        "preparation_actions",
        "preparation_fences",
      ])
        expect(
          reopened.prepare(`SELECT count(*) AS count FROM ${table}`).get(),
        ).toEqual({ count: 0 });
    } finally {
      reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
