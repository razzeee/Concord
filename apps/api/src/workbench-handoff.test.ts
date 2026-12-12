import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { handoff, previewTree } from "./workbench-handoff.js";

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
    ).rejects.toThrow("could not restore the target");
    expect(await readFile(join(target, "new.txt"), "utf8")).toBe(
      "concurrent edit\n",
    );
    expect(git("-C", source, "diff", "--cached", "--name-only")).toBe("");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
