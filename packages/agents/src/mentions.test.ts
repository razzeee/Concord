import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { describe, expect, test } from "vitest";
import {
  expandMentionedContext,
  extractCodeMentions,
  formatMentionBlock,
} from "./mentions.js";

describe("extractCodeMentions", () => {
  test("extracts file, file:line, and symbol (path:line) mentions without duplicates", () => {
    const text =
      "Check @src/app.ts, @searchIndex (packages/index/src/search.ts:42), @src/util.ts:15, and again @src/app.ts.";
    expect(extractCodeMentions(text)).toEqual([
      {
        kind: "symbol",
        name: "searchIndex",
        path: "packages/index/src/search.ts",
        line: 42,
      },
      { kind: "file", path: "src/app.ts" },
      { kind: "file", path: "src/util.ts", line: 15 },
    ]);
  });

  test("ignores emails, absolute paths, traversal paths, and .git internals", () => {
    const text =
      "Email dev@example.com about @/etc/passwd @../secret.env @src/../../etc/hosts @.git/config and @./src/safe.ts";
    expect(extractCodeMentions(text)).toEqual([
      { kind: "file", path: "src/safe.ts" },
    ]);
  });
});

describe("expandMentionedContext", () => {
  test("resolves files and symbol windows safely inside the worktree and blocks symlinks/binary files", async () => {
    const root = await mkdtemp(join(tmpdir(), "concord-mentions-"));
    try {
      const worktree = join(root, "worktree");
      await mkdir(join(worktree, "src"), { recursive: true });
      await mkdir(join(root, "outside"), { recursive: true });
      await writeFile(join(root, "outside", "secret.txt"), "TOP_SECRET");

      const lines = Array.from(
        { length: 90 },
        (_, i) => `export const line${i + 1} = ${i + 1};`,
      ).join("\n");
      await writeFile(join(worktree, "src", "big.ts"), lines);
      await writeFile(
        join(worktree, "src", "note.txt"),
        "Contains </mentioned_file> tag safely",
      );
      await writeFile(
        join(worktree, "src", "bin.dat"),
        Buffer.from([0x89, 0x50, 0x00, 0x47]),
      );
      await symlink(
        join(root, "outside", "secret.txt"),
        join(worktree, "src", "leak.txt"),
      );
      await symlink(join(root, "outside"), join(worktree, "linked-outside"));

      const env = new NodeExecutionEnv({ cwd: worktree });
      const prompt = [
        "Inspect @line40 (src/big.ts:40)",
        "and @src/note.txt",
        "and @src/leak.txt",
        "and @linked-outside/secret.txt",
        "and @src/bin.dat",
        "and @src/missing.ts",
      ].join(" ");

      const result = await expandMentionedContext(
        prompt,
        env,
        BACKGROUND_CONTEXT,
      );

      const joined = result.blocks.join("\n\n");
      expect(result.mentions.map((m) => `${m.kind}:${m.path}`)).toEqual([
        "symbol:src/big.ts",
        "file:src/note.txt",
      ]);
      expect(joined).toContain(
        '<mentioned_symbol name="line40" path="src/big.ts" line="40" lines="30-90">',
      );
      expect(joined).toContain("export const line40 = 40;");
      expect(joined).toContain(
        '<mentioned_file path="src/note.txt" lines="1-1">',
      );
      expect(joined).toContain("Contains &lt;/mentioned_file&gt; tag safely");
      expect(joined).not.toContain("TOP_SECRET");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("truncates oversized files to line and char budgets", async () => {
    const root = await mkdtemp(join(tmpdir(), "concord-mentions-budget-"));
    try {
      const worktree = join(root, "worktree");
      await mkdir(join(worktree, "src"), { recursive: true });
      const manyLines = Array.from(
        { length: 260 },
        (_, i) => `const row_${i + 1} = "${"x".repeat(40)}";`,
      ).join("\n");
      await writeFile(join(worktree, "src", "long.ts"), manyLines);

      const env = new NodeExecutionEnv({ cwd: worktree });
      const result = await expandMentionedContext(
        "Review @src/long.ts",
        env,
        BACKGROUND_CONTEXT,
      );

      expect(result.mentions).toHaveLength(1);
      expect(result.mentions[0]?.truncated).toBe(true);
      expect(result.mentions[0]?.endLine).toBe(200);
      expect(result.blocks[0]).toContain('truncated="true"');
      expect(result.blocks[0]).toContain("use the read tool to inspect more");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("skips symbol/line mentions that lie past the 256 KB read cap instead of attaching wrong lines", async () => {
    const root = await mkdtemp(join(tmpdir(), "concord-mentions-huge-"));
    try {
      const worktree = join(root, "worktree");
      await mkdir(join(worktree, "src"), { recursive: true });
      const paddingLine = `${"a".repeat(200)}\n`;
      const huge = `${paddingLine.repeat(1_500)}export function lateFn() {}\n`;
      await writeFile(join(worktree, "src", "huge.ts"), huge);

      const env = new NodeExecutionEnv({ cwd: worktree });
      const result = await expandMentionedContext(
        "Check @lateFn (src/huge.ts:1501)",
        env,
        BACKGROUND_CONTEXT,
      );
      expect(result.mentions).toEqual([]);
      expect(result.blocks).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("does not let non-file @tokens exhaust the resolved mention cap before a real file", async () => {
    const root = await mkdtemp(join(tmpdir(), "concord-mentions-nonfile-"));
    try {
      const worktree = join(root, "worktree");
      await mkdir(join(worktree, "src"), { recursive: true });
      await writeFile(join(worktree, "src", "real.ts"), "export const ok = 1;");

      const env = new NodeExecutionEnv({ cwd: worktree });
      const prompt =
        "@param @returns @deprecated @todo @override @concord/agents @concord/api @concord/web @vitejs/plugin Check @src/real.ts";
      const result = await expandMentionedContext(
        prompt,
        env,
        BACKGROUND_CONTEXT,
      );
      expect(result.mentions.map((m) => m.path)).toEqual(["src/real.ts"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("formatMentionBlock escapes XML attributes cleanly", () => {
    const block = formatMentionBlock({
      kind: "symbol",
      name: 'fn"1',
      path: "src/a&b.ts",
      line: 5,
      startLine: 1,
      endLine: 10,
      truncated: false,
      content: "body </mentioned_symbol>",
    });
    expect(block).toContain('name="fn&quot;1"');
    expect(block).toContain('path="src/a&amp;b.ts"');
    expect(block).toContain("body &lt;/mentioned_symbol&gt;");
    expect(block.match(/<\/mentioned_symbol>/g)?.length).toBe(1);
  });
});
