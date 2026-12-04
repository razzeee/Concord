import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import {
  buildRawGistUrl,
  formatMarkdownEmbed,
  parseArgs,
  resolveUploadEntries,
} from "./upload-pr-evidence.mjs";

const cli = new URL("./upload-pr-evidence.mjs", import.meta.url);

test("CLI --help prints usage and exits 0", () => {
  const result = spawnSync(process.execPath, [cli.pathname, "--help"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Upload PR screenshots or recordings/);
  assert.match(result.stdout, /--gist <id>/);
});

test("parseArgs accepts files and options and rejects invalid flags", () => {
  const parsed = parseArgs([
    "--gist",
    "0123456789abcdef0123456789abcdef",
    "--description",
    "PR #59",
    "--json",
    "before.png",
    "after.png",
  ]);
  assert.deepEqual(parsed, {
    gistId: "0123456789abcdef0123456789abcdef",
    description: "PR #59",
    json: true,
    help: false,
    files: ["before.png", "after.png"],
  });

  assert.throws(() => parseArgs(["--unknown"]), /Unknown option/);
  assert.throws(() => parseArgs(["--gist", "not-a-gist"]), /Invalid --gist id/);
  assert.throws(
    () => parseArgs(["--description"]),
    /Missing value for --description/,
  );
});

test("resolveUploadEntries validates existence, file type, reserved names, and duplicates", () => {
  const virtualFs = new Map([
    [path.resolve("a/before-desktop.png"), { isFile: () => true }],
    [path.resolve("b/after-desktop.png"), { isFile: () => true }],
    [path.resolve("c/before-desktop.png"), { isFile: () => true }],
    [path.resolve("a/README.md"), { isFile: () => true }],
    [path.resolve("a/folder"), { isFile: () => false }],
  ]);
  const statFn = (p) => {
    const entry = virtualFs.get(p);
    if (!entry) throw new Error("ENOENT");
    return entry;
  };

  const entries = resolveUploadEntries(
    ["a/before-desktop.png", "b/after-desktop.png"],
    statFn,
  );
  assert.deepEqual(
    entries.map((e) => e.name),
    ["before-desktop.png", "after-desktop.png"],
  );

  assert.throws(
    () => resolveUploadEntries([], statFn),
    /Provide at least one file/,
  );
  assert.throws(
    () => resolveUploadEntries(["a/missing.png"], statFn),
    /File not found/,
  );
  assert.throws(
    () => resolveUploadEntries(["a/folder"], statFn),
    /Not a regular file/,
  );
  assert.throws(
    () => resolveUploadEntries(["a/README.md"], statFn),
    /README\.md/,
  );
  assert.throws(
    () =>
      resolveUploadEntries(
        ["a/before-desktop.png", "c/before-desktop.png"],
        statFn,
      ),
    /Duplicate filename/,
  );
});

test("buildRawGistUrl and formatMarkdownEmbed format images and recordings", () => {
  const pngUrl = buildRawGistUrl(
    "razzeee",
    "abc123",
    "deadbeef",
    "before-mobile view.png",
  );
  assert.equal(
    pngUrl,
    "https://gist.githubusercontent.com/razzeee/abc123/raw/deadbeef/before-mobile%20view.png",
  );
  assert.equal(
    formatMarkdownEmbed("before-mobile.png", pngUrl),
    `![before mobile](${pngUrl})`,
  );

  const webmUrl = buildRawGistUrl(
    "razzeee",
    "abc123",
    "deadbeef",
    "after_flow.webm",
  );
  assert.equal(
    formatMarkdownEmbed("after_flow.webm", webmUrl),
    `[after flow](${webmUrl})`,
  );
});
