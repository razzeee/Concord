#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const GIST_ID_PATTERN = /^[a-f0-9]{20,64}$/i;

export function parseArgs(argv) {
  let gistId = null;
  let description = "Concord PR evidence";
  let json = false;
  let help = false;
  const files = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--gist") {
      const value = argv[++i];
      if (!value || !GIST_ID_PATTERN.test(value)) {
        throw new Error(`Invalid --gist id: ${value ?? "(missing)"}`);
      }
      gistId = value;
    } else if (arg === "--description") {
      const value = argv[++i];
      if (!value) throw new Error("Missing value for --description");
      description = value;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      files.push(arg);
    }
  }

  return { gistId, description, json, help, files };
}

export function resolveUploadEntries(filePaths, statFn = statSync) {
  if (filePaths.length === 0) {
    throw new Error("Provide at least one file path to upload.");
  }

  const seenNames = new Set();
  const entries = [];
  for (const inputPath of filePaths) {
    const resolved = path.resolve(inputPath);
    let stats;
    try {
      stats = statFn(resolved);
    } catch {
      throw new Error(`File not found: ${inputPath}`);
    }
    if (!stats.isFile()) {
      throw new Error(`Not a regular file: ${inputPath}`);
    }
    const name = path.basename(resolved);
    if (name === "README.md") {
      throw new Error(
        `Filename "README.md" is reserved for the gist placeholder: ${inputPath}`,
      );
    }
    if (seenNames.has(name)) {
      throw new Error(
        `Duplicate filename "${name}". Rename one of the files before uploading.`,
      );
    }
    seenNames.add(name);
    entries.push({ inputPath, resolved, name });
  }
  return entries;
}

export function buildRawGistUrl(owner, gistId, sha, filename) {
  return `https://gist.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(gistId)}/raw/${encodeURIComponent(sha)}/${encodeURIComponent(filename)}`;
}

export function formatMarkdownEmbed(filename, url) {
  const ext = path.extname(filename).toLowerCase();
  const label = path.basename(filename, ext).replace(/[-_]+/g, " ");
  return IMAGE_EXTENSIONS.has(ext)
    ? `![${label}](${url})`
    : `[${label}](${url})`;
}

export function usageText() {
  return [
    "Upload PR screenshots or recordings to a secret GitHub Gist and print raw embed URLs.",
    "",
    "Usage:",
    "  node scripts/upload-pr-evidence.mjs [options] <file> [<file> ...]",
    "",
    "Options:",
    "  --gist <id>           Append files to an existing gist instead of creating a new one",
    '  --description <text>  Gist description (default: "Concord PR evidence")',
    "  --json                Emit machine-readable JSON output",
    "  -h, --help            Show this help",
  ].join("\n");
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", ...options }).trim();
}

function makeWorkDir() {
  try {
    return mkdtempSync(path.join(tmpdir(), "concord-pr-evidence-"));
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOSPC"
    ) {
      const fallback = path.join(homedir(), ".cache");
      mkdirSync(fallback, { recursive: true });
      return mkdtempSync(path.join(fallback, "concord-pr-evidence-"));
    }
    throw error;
  }
}

function uploadToGist({ gistId, description, entries }) {
  const owner = run("gh", ["api", "user", "--jq", ".login"]);
  if (!owner) {
    throw new Error(
      "Could not determine GitHub login. Run `gh auth login` first.",
    );
  }

  let targetGistId = gistId;
  if (!targetGistId) {
    const created = JSON.parse(
      run("gh", [
        "api",
        "--method",
        "POST",
        "/gists",
        "-F",
        "public=false",
        "-f",
        `description=${description}`,
        "-f",
        "files[README.md][content]=PR evidence uploaded for Concord.",
      ]),
    );
    targetGistId = created.id;
  }

  const workDir = makeWorkDir();
  try {
    const repoDir = path.join(workDir, "gist");
    const remoteUrl = `https://gist.github.com/${targetGistId}.git`;
    const gitAuthArgs = [
      "-c",
      "credential.helper=",
      "-c",
      "credential.helper=!gh auth git-credential",
    ];

    run("git", [...gitAuthArgs, "clone", "--quiet", remoteUrl, repoDir], {
      stdio: "pipe",
    });

    for (const entry of entries) {
      copyFileSync(entry.resolved, path.join(repoDir, entry.name));
    }

    run("git", ["add", "--", ...entries.map((entry) => entry.name)], {
      cwd: repoDir,
    });
    const status = run("git", ["status", "--porcelain"], { cwd: repoDir });
    if (status) {
      run("git", ["commit", "--quiet", "-m", "Upload PR evidence"], {
        cwd: repoDir,
      });
      run("git", [...gitAuthArgs, "push", "--quiet", "origin", "HEAD"], {
        cwd: repoDir,
        stdio: "pipe",
      });
    }

    const sha = run("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const uploaded = entries.map((entry) => {
      const url = buildRawGistUrl(owner, targetGistId, sha, entry.name);
      return {
        file: entry.inputPath,
        name: entry.name,
        url,
        markdown: formatMarkdownEmbed(entry.name, url),
      };
    });

    return {
      gistId: targetGistId,
      gistUrl: `https://gist.github.com/${owner}/${targetGistId}`,
      sha,
      files: uploaded,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.help) {
    console.log(usageText());
    return;
  }

  const entries = resolveUploadEntries(parsed.files);
  const result = uploadToGist({
    gistId: parsed.gistId,
    description: parsed.description,
    entries,
  });

  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`Gist: ${result.gistUrl}`);
  for (const item of result.files) {
    console.log(item.markdown);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
