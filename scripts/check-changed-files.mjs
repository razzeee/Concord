import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";

const checks = {
  format: ["prettier", "--check", "--ignore-unknown"],
  lint: [
    "oxlint",
    "--deny-warnings",
    "--no-error-on-unmatched-pattern",
    "--ignore-pattern",
    "apps/web/src/api/generated/**",
  ],
};

const [check, suppliedBase] = process.argv.slice(2);
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const base = suppliedBase || git("merge-base", "HEAD", "origin/main").trim();
// GitHub uses an all-zero before SHA for the first push to a branch.
const comparison = /^0{40}$/.test(base)
  ? git("hash-object", "-t", "tree", "--stdin").trim()
  : git("rev-parse", "--verify", "--end-of-options", `${base}^{commit}`).trim();

const files = git(
  "diff",
  "--name-only",
  "-z",
  "--no-renames",
  "--diff-filter=AMT",
  comparison,
  "--",
)
  .split("\0")
  .filter(Boolean)
  .map((file) => `./${file}`)
  .filter((file) => lstatSync(file, { throwIfNoEntry: false })?.isFile());

if (files.length === 0) {
  console.log("No changed files to check.");
} else {
  const [command, ...options] = checks[check];
  const result = spawnSync(command, [...options, "--", ...files], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
