import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkReport } from "./check-report.mjs";

test("a report must describe the assigned worktree, ticket, evidence and migrations", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ticket-report-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.org");
  git("config", "commit.gpgsign", "false");
  const issues = join(root, ".scratch/example/issues");
  mkdirSync(issues, { recursive: true });
  const save = (status, box) => {
    writeFileSync(
      join(issues, "01-change.md"),
      `# 01: Change\nStatus: ${status}\n- [${box}] Verified\n`,
    );
    git("add", ".");
    git("commit", "-qm", status);
    return git("rev-parse", "HEAD");
  };
  const base = save("ready-for-agent", " ");
  const report = {
    feature: "example",
    ticket: "01",
    integration_base: base,
    commit: base,
    status: "ready-for-agent",
    checks: { passed: [], skipped: ["Live access unavailable"] },
    evidence: [],
    remaining_blockers: ["No access"],
    working_tree: "clean",
    migrations: [],
  };
  const check = (patch = {}, implementation) =>
    checkReport(
      root,
      "example",
      "01",
      base,
      { ...report, ...patch },
      implementation,
    );
  check();
  assert.throws(() => check({ remaining_blockers: [] }), /blocks/);
  assert.throws(() => check({ status: "completed" }), /status/);
  const directory = join(root, "packages/database/drizzle");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "0000_init.sql"), "SELECT 1;");
  assert.throws(() => check(), /clean/);
  Object.assign(report, {
    status: "completed",
    commit: save("completed", " "),
    checks: { passed: ["unit"], skipped: [] },
    evidence: ["unit regression"],
    remaining_blockers: [],
    migrations: ["0000_init.sql"],
  });
  assert.throws(() => check(), /unresolved/);
  const implementation = report.commit;
  report.commit = save("completed", "x");
  check({}, implementation);
  assert.throws(() => check({ commit: implementation }), /HEAD/);
  assert.throws(() => check({ ticket: "02" }), /assigned/);
  assert.throws(() => check({ migrations: [] }), /migrations/);
  assert.throws(() => check({ evidence: [] }), /evidence/);
  assert.throws(
    () => check({ remaining_blockers: ["Not verified"] }),
    /unresolved/,
  );
  git("checkout", "-q", "--detach", base);
  const other = save("ready-for-agent", "x");
  git("checkout", "-q", "--detach", report.commit);
  assert.throws(() => check({}, other), /merge-base/);
  const human = save("ready-for-human", " ");
  const commit = save("completed", "x");
  assert.throws(
    () =>
      checkReport(root, "example", "01", human, {
        ...report,
        integration_base: human,
        commit,
        migrations: [],
      }),
    /Only ready-for-agent/,
  );
});
