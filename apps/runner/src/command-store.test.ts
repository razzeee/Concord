import { test, expect } from "vitest";
import { cp, mkdtemp, rm, readdir } from "node:fs/promises";
import { legacyCommandJournal } from "./command-runtime-fixtures.js";
import {
  initializeGuestJournal,
  verifyRestoredJournal,
} from "./command-bootstrap.js";
import { createCommandAdmission } from "./command-admission.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCommandStore } from "./command-store.js";

test("guest cutover refuses unresolved pool work and retains receipts and nonce fences on restore", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-upgrade-"));
  try {
    const { state, journal } = await legacyCommandJournal(root);
    journal.exec(`INSERT INTO executions VALUES('old','running',0,NULL)`);
    state.exec(`INSERT INTO nonces VALUES('spent');
      INSERT INTO operations VALUES('old','old','execute','digest','{}',NULL,NULL)`);
    try {
      state.exec(`UPDATE operations SET result='{"kind":"rootless-podman"}'`);
      await expect(initializeGuestJournal(root, "upgrade")).rejects.toThrow(
        "unresolved",
      );
      state.exec("UPDATE operations SET result=NULL");
      journal.exec(
        `UPDATE executions SET phase='complete',result='{"kind":"rootless-podman"}'`,
      );
      await expect(initializeGuestJournal(root, "upgrade")).rejects.toThrow(
        "unresolved",
      );
      state.exec(`UPDATE operations SET result='{"kind":"rootless-podman"}'`);
      await initializeGuestJournal(root, "upgrade");
    } finally {
      journal.close();
      state.close();
    }
    const restored = join(root, "restored");
    for (const dir of ["command-state", "command-runtime"])
      await cp(join(root, dir), join(restored, dir), { recursive: true });
    await verifyRestoredJournal(restored);
    const db = await openCommandStore(restored);
    try {
      expect(db.prepare("SELECT result FROM operations").get()?.result).toBe(
        '{"kind":"rootless-podman"}',
      );
      const admission = createCommandAdmission(restored);
      const identity = {
        executionOperationId: crypto.randomUUID(),
        policyDecisionId: crypto.randomUUID(),
        commandDigest: "a".repeat(64),
      };
      await expect(
        admission.admit(db, identity, () =>
          db.exec("INSERT INTO nonces VALUES('spent')"),
        ),
      ).rejects.toThrow("UNIQUE");
      await admission.admit(db, identity, () => {});
      db.exec("INSERT INTO workbench_dispatch VALUES('indeterminate',NULL)");
      await expect(verifyRestoredJournal(restored)).rejects.toThrow(
        "unresolved",
      );
      await rm(join(restored, "command-runtime", "identity"));
      await expect(admission.assert(identity)).rejects.toThrow();
      await expect(initializeGuestJournal(restored, "fresh")).rejects.toThrow();
    } finally {
      db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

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
