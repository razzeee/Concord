import { execFileSync, spawnSync } from "node:child_process";
import {
  globSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");
const regularFileModes = new Set(["100644", "100755"]);
const maxBlobBytes = 64 * 1024 * 1024;

const checks = {
  lint: {
    command: "oxlint",
    options: [
      "--deny-warnings",
      "--no-error-on-unmatched-pattern",
      "--config",
      ".oxlintrc.json",
    ],
    extensions: /\.(?:[cm]?[jt]sx?)$/,
    ignoredPrefixes: ["apps/web/src/api/generated/"],
  },
};

const [checkName, target] = process.argv.slice(2);
const checkConfig = checks[checkName];
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

function runCheck(targetFiles, cwd) {
  const result = spawnSync(
    checkConfig.command,
    [...checkConfig.options, "--", ...targetFiles],
    { cwd, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

function listStagedFiles() {
  const raw = git(
    "diff",
    "--cached",
    "--raw",
    "-z",
    "--no-renames",
    "--diff-filter=AMT",
    "--",
  );
  const tokens = raw.split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const mode = tokens[i].split(" ")[1];
    const file = tokens[i + 1];
    if (
      regularFileModes.has(mode) &&
      checkConfig.extensions.test(file) &&
      !checkConfig.ignoredPrefixes.some((prefix) => file.startsWith(prefix))
    ) {
      files.push(file);
    }
  }
  return files;
}

function listWorkingTreeFiles(baseArg) {
  const base = baseArg || git("merge-base", "HEAD", "origin/main").trim();
  // GitHub uses an all-zero before SHA for the first push to a branch.
  const comparison = /^0{40}$/.test(base)
    ? git("hash-object", "-t", "tree", "--stdin").trim()
    : git(
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${base}^{commit}`,
      ).trim();

  return git(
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
}

const files =
  target === "--staged" ? listStagedFiles() : listWorkingTreeFiles(target);

if (target !== "--staged") {
  runCheck(
    [
      ...globSync("{apps,packages}/*/src"),
      ...files.filter(
        (file) => !/^\.\/(apps|packages)\/[^/]+\/src\//.test(file),
      ),
    ],
    process.cwd(),
  );
} else if (files.length === 0) {
  console.log("No changed files to check.");
} else {
  const tempDir = mkdtempSync(join(tmpdir(), "concord-staged-lint-"));
  try {
    writeFileSync(
      join(tempDir, ".oxlintrc.json"),
      JSON.stringify({ extends: [join(repoRoot, ".oxlintrc.json")] }),
    );
    const stagedPaths = [];
    for (const file of files) {
      const content = execFileSync("git", ["show", `:${file}`], {
        maxBuffer: maxBlobBytes,
      });
      const dest = join(tempDir, file);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content);
      stagedPaths.push(`./${file}`);
    }
    runCheck(stagedPaths, tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
