import assert from "node:assert/strict";
import test from "node:test";
import { checkHistory } from "../packages/database/check-migrations.mjs";

const first = { idx: 0, tag: "0000_base", when: 10 };
const next = { idx: 1, tag: "0001_change", when: 11 };
const files = ["0000_base.sql", "0001_change.sql"];

test("a new migration must run even on a database already at the base timestamp", () => {
  for (const when of [9, 10])
    assert.throws(
      () =>
        checkHistory({ entries: [first, { ...next, when }], files }, [first]),
      /timestamp/,
    );
  checkHistory({ entries: [first, next], files }, [first]);
});

test("reject rewritten history, numbering gaps and SQL outside the journal", () => {
  const entries = [first, next];
  assert.throws(
    () => checkHistory({ entries, files }, [{ ...first, when: 8 }]),
    /changed/,
  );
  for (const change of [{ idx: 2 }, { tag: "0002_change" }])
    assert.throws(
      () =>
        checkHistory({ entries: [first, { ...next, ...change }], files }, [
          first,
        ]),
      /index/,
    );
  assert.throws(
    () => checkHistory({ entries, files: files.slice(1) }, []),
    /Missing SQL/,
  );
  assert.throws(
    () => checkHistory({ entries: [first], files }, []),
    /Untracked/,
  );
});
