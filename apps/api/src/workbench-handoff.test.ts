import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { handoff, previewTree } from "./workbench-handoff.js";

test("a stale handoff or undo leaves both worktrees and staged changes intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "handoff-"));
  const source = join(dir, "source");
  const target = join(dir, "target");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  const state = (cwd: string) => ({
    files: git(cwd, "diff", "--binary", "HEAD"),
    index: git(cwd, "ls-files", "--stage"),
    untracked: git(cwd, "ls-files", "--others"),
  });
  try {
    git(dir, "init", "-q", "-b", "main", source);
    const tail = "unchanged\n".repeat(10);
    await writeFile(join(source, "feature"), `base\n${tail}`);
    await writeFile(join(source, "other"), "base\n");
    git(source, "add", ".");
    git(
      source,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "base",
    );
    const base = git(source, "rev-parse", "HEAD").trim();
    git(dir, "clone", "-q", source, target);
    for (const cwd of [source, target]) {
      await writeFile(join(cwd, "other"), "staged\n");
      git(cwd, "add", "other");
      await writeFile(join(cwd, "other"), "unrelated edit\n");
    }
    const sourceFile = join(source, "feature");
    const targetFile = join(target, "feature");
    await writeFile(sourceFile, "staged source\n");
    git(source, "add", "feature");
    const reviewed = `reviewed\n${tail}`;
    await writeFile(sourceFile, reviewed);
    await writeFile(join(source, "another"), "unselected\n");
    const input = { sourceThreadId: randomUUID(), paths: ["feature"] };
    const id = randomUUID();
    const before = state(target);
    const original = state(source);
    const preview = await handoff(source, target, base, id, input);
    const apply = { ...input, applyDigest: preview.digest };
    await expect(
      handoff(source, target, base, id, { ...apply, paths: ["another"] }),
    ).rejects.toThrow("changed");
    await expect(
      handoff(source, target, base, randomUUID(), apply),
    ).rejects.toThrow("changed");
    await writeFile(sourceFile, "changed\n");
    await expect(handoff(source, target, base, id, apply)).rejects.toThrow(
      "changed",
    );
    await writeFile(sourceFile, reviewed);
    expect(state(target)).toEqual(before);
    const concurrent = `base\n${tail}later edit\n`;
    await writeFile(targetFile, concurrent);
    await expect(handoff(source, target, base, id, apply)).rejects.toThrow(
      "conflicting",
    );
    git(target, "add", "feature");
    await writeFile(targetFile, `base\n${tail}`);
    await expect(handoff(source, target, base, id, apply)).rejects.toThrow(
      "conflicting",
    );
    expect(git(target, "show", ":feature")).toBe(concurrent);
    git(target, "restore", "--staged", "feature");
    await writeFile(targetFile, concurrent);
    git(target, "update-index", "--assume-unchanged", "feature");
    await expect(handoff(source, target, base, id, apply)).rejects.toThrow(
      "conflicting",
    );
    expect(await readFile(targetFile, "utf8")).toBe(concurrent);
    git(target, "update-index", "--no-assume-unchanged", "feature");
    git(target, "restore", "feature");
    const imported = await handoff(source, target, base, id, apply);
    expect(await readFile(targetFile, "utf8")).toBe(reviewed);
    expect(state(source)).toEqual(original);
    expect(state(target).index).toBe(before.index);
    expect(await readFile(join(target, "other"), "utf8")).toBe(
      "unrelated edit\n",
    );
    const reverse = { ...input, reverseDigest: imported.reverseDigest! };
    const undo = await handoff(source, target, base, id, reverse);
    const revert = { ...reverse, applyDigest: undo.digest };
    await writeFile(targetFile, "participant edit\n");
    await expect(handoff(source, target, base, id, revert)).rejects.toThrow(
      "changed",
    );
    expect(await readFile(targetFile, "utf8")).toBe("participant edit\n");
    await writeFile(targetFile, reviewed);
    const after = state(target);
    await expect(
      handoff(source, target, base, id, revert, async () => {
        throw new Error("audit interrupted");
      }),
    ).rejects.toThrow("audit interrupted");
    expect(state(target)).toEqual(after);
    await handoff(source, target, base, id, revert);
    expect(state(target)).toEqual(before);
    expect(state(source)).toEqual(original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

test("a handoff pins the preview and preserves unrelated target changes on import and undo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "handoff-"));
  const source = join(dir, "source");
  const target = join(dir, "target");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "main", source);
    await writeFile(join(source, "feature"), "base\n");
    const config = (value: string) =>
      `<add key="ClearTextPassword"\n${"\n".repeat(6)}value="${value}" />\n`;
    await writeFile(join(source, "config.xml"), config("original"));
    git("-C", source, "add", "feature", "config.xml");
    git(
      "-C",
      source,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "initial",
    );
    const base = git("-C", source, "rev-parse", "HEAD");
    git("clone", "-q", source, target);
    await writeFile(join(target, "other"), "keep");
    const input = { sourceThreadId: randomUUID(), paths: ["feature"] };
    const id = randomUUID();
    const run = (opts: { applyDigest?: string; reverseDigest?: string } = {}) =>
      handoff(source, target, base, id, { ...input, ...opts });
    await writeFile(join(source, "config.xml"), config("fixture"));
    await expect(previewTree(source, base)).rejects.toThrow(
      "without credentials",
    );
    await expect(
      handoff(source, target, base, id, { ...input, paths: ["config.xml"] }),
    ).rejects.toThrow("without credentials");
    for (const key of [
      "password",
      "token",
      "client_secret",
      "session",
      "cookies",
    ]) {
      await writeFile(join(source, "feature"), `${key}=fixture\n`);
      await expect(run()).rejects.toThrow("without credentials");
    }
    for (const entry of [
      "2001\\:db8\\:\\:1:5432:app:user:fixture",
      "host\\\\:5432:app:user:fixture",
      '{"auths":{"registry.example.test":{"auth":"dXNlcjpwYXNz"}}}',
      "client-key-data: Zml4dHVyZQ==",
      "Driver=SQL Server;UID=user;PWD=fixture;",
      '{\n"password"\n: "fixture"\n}',
      "<server><password>fixture</password></server>",
      '<add key="ClearTextPassword" value="fixture" />',
      '<add value="fixture"\n key="ClearTextPassword" />',
      "PuTTY-User-Key-File-3: ssh-ed25519\nPrivate-Lines: 1\nfixture",
      "postgresql://user:fixture@localhost/database",
      "localhost:5432:my database:user:fixture",
      "machine example.test login test password fixture",
    ]) {
      await writeFile(join(source, "feature"), entry);
      await expect(run()).rejects.toThrow("without credentials");
    }
    await writeFile(join(source, "feature"), "Cookie: session=fixture\n");
    await expect(run()).rejects.toThrow("without credentials");
    await writeFile(join(source, "feature"), "界".repeat(8000));
    await expect(run()).rejects.toThrow("without credentials");
    await writeFile(
      join(source, "feature"),
      "example.test\tTRUE\t/\tTRUE\t0\tid\tfixture\n",
    );
    await expect(run()).rejects.toThrow("without credentials");
    await writeFile(join(source, "feature"), "first\n");
    const preview = await run();
    git(
      "-C",
      source,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "new revision",
      "--allow-empty",
    );
    await expect(run({ applyDigest: preview.digest })).rejects.toThrow(
      "changed",
    );
    await writeFile(join(source, "feature"), "second\n");
    await expect(run({ applyDigest: preview.digest })).rejects.toThrow(
      "changed",
    );
    expect(await readFile(join(target, "feature"), "utf8")).toBe("base\n");
    const { reverseDigest } = await run({
      applyDigest: (await run()).digest,
    });
    expect(await readFile(join(target, "feature"), "utf8")).toBe("second\n");
    await writeFile(join(source, "feature"), "third\n");
    await expect(run({ reverseDigest: preview.digest })).rejects.toThrow(
      "changed",
    );
    await run({
      reverseDigest: reverseDigest!,
      applyDigest: (await run({ reverseDigest: reverseDigest! })).digest,
    });
    expect(await readFile(join(target, "feature"), "utf8")).toBe("base\n");
    expect(await readFile(join(target, "other"), "utf8")).toBe("keep");
    input.paths = ["new.txt"];
    await writeFile(join(source, "new.txt"), "new\n");
    const excludes = join(target, ".git", "info", "exclude");
    await writeFile(excludes, "new.txt\n");
    await expect(run()).rejects.toThrow("ignores");
    await writeFile(excludes, "");
    const added = await run();
    await expect(
      handoff(
        source,
        target,
        base,
        id,
        { ...input, applyDigest: added.digest },
        async () => {
          throw new Error("audit failed");
        },
      ),
    ).rejects.toThrow("audit failed");
    await expect(readFile(join(target, "new.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const imported = await run({ applyDigest: added.digest });
    expect(await readFile(join(target, "new.txt"), "utf8")).toBe("new\n");
    const undo = await run({ reverseDigest: imported.reverseDigest! });
    await run({
      reverseDigest: imported.reverseDigest!,
      applyDigest: undo.digest,
    });
    await expect(readFile(join(target, "new.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      handoff(
        source,
        target,
        base,
        id,
        { ...input, applyDigest: added.digest },
        async () => {
          await writeFile(join(target, "new.txt"), "concurrent edit\n");
          throw new Error("audit failed");
        },
      ),
    ).rejects.toThrow(`Handoff ${added.digest} to thread ${id}`);
    expect(await readFile(join(target, "new.txt"), "utf8")).toBe(
      "concurrent edit\n",
    );
    expect(git("-C", source, "diff", "--cached", "--name-only")).toBe("");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);
