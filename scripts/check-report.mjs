import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { frontier } from "./check-tickets.mjs";

function strings(value) {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.trim())
  );
}

export function checkReport(
  root,
  feature,
  ticket,
  base,
  report,
  implementation,
) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  if (
    !/^[\w-]+$/.test(feature) ||
    !/^\d+$/.test(ticket) ||
    report.ticket !== ticket ||
    report.feature !== feature
  )
    throw new Error("Expected the assigned feature and ticket number");
  if (report.integration_base !== base || !/^[0-9a-f]{40}$/.test(base))
    throw new Error("Use the full assigned integration base SHA");
  if (report.commit !== git("rev-parse", "HEAD"))
    throw new Error("Reported commit is not the worktree HEAD");
  git("merge-base", "--is-ancestor", base, report.commit);
  if (implementation !== undefined) {
    if (!/^[0-9a-f]{40}$/.test(implementation))
      throw new Error("Expected a full implementation SHA");
    git("merge-base", "--is-ancestor", implementation, report.commit);
  }
  if (report.working_tree !== "clean" || git("status", "--porcelain"))
    throw new Error("Expected a clean worktree");
  const directory = join(root, ".scratch", feature);
  const issues = join(directory, "issues");
  const files = readdirSync(issues)
    .filter((name) => name.endsWith(".md"))
    .map((name) => [name, readFileSync(join(issues, name), "utf8")]);
  const deferred = readdirSync(directory).includes("deferred")
    ? readdirSync(join(directory, "deferred"))
    : [];
  const { tickets } = frontier(files, deferred);
  const item = tickets.get(Number(ticket));
  if (
    !item ||
    report.status !== item.status ||
    !["completed", "ready-for-agent"].includes(item.status)
  )
    throw new Error("Report must match the agent ticket status");
  const complete = item.status === "completed";
  const [filename] =
    files.find(([name]) => name.startsWith(`${ticket}-`)) ?? [];
  if (!filename) throw new Error("Use the ticket number from the filename");
  const path = `.scratch/${feature}/issues/${filename}`;
  const original = git("show", `${base}:${path}`)
    .split(/^## Comments\b/m, 1)[0]
    .replaceAll("**", "");
  if (!/^Status:[ \t]*ready-for-agent[ \t]*$/m.test(original))
    throw new Error("Only ready-for-agent tickets can be assigned");
  if (complete && !git("diff", "--name-only", base, report.commit, "--", path))
    throw new Error(
      "The completed ticket did not change since the assigned base",
    );
  if (
    !strings(report.checks?.passed) ||
    !strings(report.checks?.skipped) ||
    !strings(report.evidence) ||
    !strings(report.remaining_blockers)
  )
    throw new Error(
      "List passed and skipped checks, evidence and remaining blockers",
    );
  if (
    complete &&
    (report.remaining_blockers.length ||
      !report.checks.passed.length ||
      !report.evidence.length ||
      item.unchecked ||
      !item.dependencies.every((id) =>
        ["completed", "resolved"].includes(tickets.get(id).status),
      ))
  )
    throw new Error(
      "Completed ticket needs evidence, passing checks and no unresolved acceptance criteria or blockers",
    );
  if (!complete && !report.remaining_blockers.length)
    throw new Error("Explain what blocks the open ticket");
  const changed = git(
    "diff",
    "--name-only",
    base,
    report.commit,
    "--",
    "packages/database/drizzle/*.sql",
  );
  const migrations = changed
    ? changed.split("\n").map((path) => path.split("/").at(-1))
    : [];
  if (!isDeepStrictEqual(report.migrations, migrations))
    throw new Error(`Expected migrations: ${JSON.stringify(migrations)}`);
}

if (import.meta.main) {
  const [feature, ticket, base, implementation] = process.argv.slice(2);
  checkReport(
    process.cwd(),
    feature,
    ticket,
    base,
    JSON.parse(readFileSync(0, "utf8")),
    implementation,
  );
  console.log(`Verified ${feature} ticket ${ticket}`);
}
