import { ChildProcess, execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { expect, test, vi } from "vitest";
import { openEditingGuest } from "./workbench-guest.js";
import { listWorktreeSkills, openInteractivePiSession } from "./interactive.js";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import * as pi from "./pi-durable.js";

function pausedTurn() {
  let resolve!: () => void;
  const promise = new Promise<void>((resume) => {
    resolve = resume;
  });
  return { promise, resolve };
}

test.runIf(process.env.TEST_WORKBENCH_GUEST)(
  "a pinned guest shares edits, forks independently and refuses replacement",
  async () => {
    const root = await mkdtemp(join(homedir(), ".concord-edit-"));
    const tree = join(root, "tree");
    const storage = join(root, "journal");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: tree, encoding: "utf8" }).trim();
    try {
      await mkdir(tree);
      await mkdir(storage);
      await writeFile(join(storage, "secret"), "private");
      git("init", "-q");
      await writeFile(join(tree, "story"), "base");
      await writeFile(join(tree, ".gitignore"), "ignored/\n");
      await symlink(join(storage, "secret"), join(tree, "link"));
      await mkdir(join(tree, ".agents/skills/guest"), { recursive: true });
      await writeFile(
        join(tree, ".agents/skills/guest/SKILL.md"),
        "---\nname: guest\ndescription: Check guest files\n---\nRead the story",
      );
      git("add", ".");
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        "base",
      );
      const thread = {
        worktreePath: tree,
        storagePath: storage,
        baseRevision: git("rev-parse", "HEAD"),
      };
      await writeFile(join(tree, "story"), "draft");
      vi.stubEnv("CONCORD_WORKBENCH_GUEST_SHA256", "0".repeat(128));
      await expect(openEditingGuest(thread)).rejects.toThrow(/digest/);
      vi.unstubAllEnvs();
      await mkdir(join(tree, "ignored"));
      await writeFile(join(tree, "ignored", ".env"), "private");
      await expect(openEditingGuest(thread)).rejects.toThrow(/ignored/);
      await rm(join(tree, "ignored"), { recursive: true });
      await mkdir(join(root, "config/git"), { recursive: true });
      await writeFile(join(root, "config/git/ignore"), "private.env\n");
      vi.stubEnv("XDG_CONFIG_HOME", join(root, "config"));
      await writeFile(join(tree, "private.env"), "secret");
      await expect(openEditingGuest(thread)).rejects.toThrow(/ignored/);
      vi.unstubAllEnvs();
      await rm(join(tree, "private.env"));
      git(
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${thread.baseRevision},module`,
      );
      await mkdir(join(tree, "module"));
      await writeFile(join(tree, "module", ".env"), "private");
      await expect(openEditingGuest(thread)).rejects.toThrow(/submodule/);
      git("update-index", "--force-remove", "module");
      await rm(join(tree, "module"), { recursive: true });
      await writeFile(join(tree, "existing"), "old");
      await writeFile(join(tree, "untouched"), "original");
      await writeFile(join(tree, "empty"), "");
      const spawned = channel("tracing:child_process.spawn:end");
      const children: ChildProcess[] = [];
      const observe = (event: unknown) => {
        if (
          event &&
          typeof event === "object" &&
          "process" in event &&
          event.process instanceof ChildProcess
        )
          children.push(event.process);
      };
      spawned.subscribe(observe);
      const guest = (await openEditingGuest(thread).finally(() =>
        spawned.unsubscribe(observe),
      ))!;
      const readFromAnotherProcess = () =>
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `
          import {openEditingGuest} from "./dist/workbench-guest.js";
          import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
          process.umask(0o077);
          const guest=await openEditingGuest(JSON.parse(process.argv[1]));
          try {
            for(const path of ["/base/story","story"]){
              const result=await guest.env.readTextFile(path,BACKGROUND_CONTEXT);
              if(!result.ok)throw result.error;
              process.stdout.write(result.value+"\\n");
            }
          } finally {
            guest.closeEnvironment();
          }
        `,
            JSON.stringify(thread),
          ],
          {
            cwd: join(import.meta.dirname, ".."),
            encoding: "utf8",
            stdio: "pipe",
            timeout: 40000,
          },
        );
      const vm = children.find((child) =>
        child.spawnargs.includes("qemu-system-x86_64"),
      )!;
      try {
        const { env } = guest;
        expect(readFromAnotherProcess).toThrow(
          /Workbench file lock unavailable/,
        );
        expect(await env.readTextFile("/base/story", context)).toEqual({
          ok: true,
          value: "base",
        });
        expect(await env.readTextFile("story", context)).toEqual({
          ok: true,
          value: "draft",
        });
        expect((await env.readTextFile(".git/config", context)).ok).toBe(false);
        expect((await env.readTextFile("link", context)).ok).toBe(false);
        const claimed = join(storage, "attachments", "claimed");
        await mkdir(claimed, { recursive: true });
        const file = join(
          claimed,
          "12345678-1234-4123-8123-123456789abc-txt.txt",
        );
        await writeFile(file, "attached");
        const reader = await env.openBinaryReader(
          guest.attachmentPath(file),
          undefined,
          context,
        );
        if (!reader.ok) throw reader.error;
        await reader.value.close(context);
        expect(
          await env.readTextFile(guest.attachmentPath(file), context),
        ).toEqual({ ok: true, value: "attached" });
        expect((await env.writeFile("link", "bad", context)).ok).toBe(false);
        expect((await env.writeFile("../base/story", "bad", context)).ok).toBe(
          false,
        );
        expect((await env.exec("id", {}, context)).ok).toBe(false);
        expect(await listWorktreeSkills(env, [])).toContainEqual(
          expect.objectContaining({ name: "guest" }),
        );
        const config = {
          storageDir: storage,
          model: "fixture",
          provider: "fixture",
          env,
          editorFor: guest.editorFor,
        };
        const models = await pi.createConfiguredModelsWithStore(config);
        const faux = fauxProvider({
          provider: "fixture",
          models: [{ id: "fixture" }],
        });
        const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
          fauxAssistantMessage(fauxToolCall(name, args), {
            stopReason: "toolUse",
          });
        const command = {
          executable: "git",
          arguments: ["status"],
          workingDirectory: ".",
        };
        const { promise: queued, resolve: resume } = pausedTurn();
        const firstTurn = vi.fn(async () => {
          await queued;
          return call("write", { path: "direct", content: "first" });
        });
        const secondTurn = vi.fn(() => fauxAssistantMessage("Second turn"));
        const { promise: steering, resolve: resumeSteering } = pausedTurn();
        const turnAwaitingSteering = vi.fn(async () => {
          await steering;
          return call("read", { path: "direct" });
        });
        const mixedTurn = vi.fn(() =>
          fauxAssistantMessage("Finished mixed turn"),
        );
        faux.setResponses([
          firstTurn,
          call("codemode", {
            code: 'await tools.write({path:"direct",content:"overwrite"})',
          }),
          call("request_command", command),
          call("codemode", {
            code: `await tools.write({path:"code",content:"second"}); return await tools.request_command(${JSON.stringify(command)})`,
          }),
          call("subagent", { task: "Write the third file" }),
          call("write", { path: "child", content: "third" }),
          call("write", { path: "sections", content: "title\ncollaborator\n" }),
          call("bash", { command: "touch bypass" }),
          call("request_command", command),
          fauxAssistantMessage("Child finished"),
          fauxAssistantMessage("Done"),
          call("edit", {
            path: "direct",
            edits: [{ oldText: "missing", newText: "replacement" }],
          }),
          call("write", { path: "direct", content: "stale collaborator" }),
          call("read", { path: "direct", offset: 999 }),
          call("write", { path: "direct", content: "after failed read" }),
          call("grep", { pattern: "absent pattern", path: "direct" }),
          call("write", { path: "direct", content: "after search" }),
          call("read", { path: "direct", limit: 0 }),
          call("write", { path: "direct", content: "after empty selection" }),
          call("read", { path: "empty", limit: 0 }),
          call("write", { path: "empty", content: "not read" }),
          call("read", { path: "existing" }),
          call("write", { path: "existing", content: "updated" }),
          call("edit", {
            path: "sections",
            edits: [{ oldText: "title", newText: "heading" }],
          }),
          call("write", { path: "sections", content: "stale" }),
          secondTurn,
          turnAwaitingSteering,
          call("write", { path: "unattributed", content: "mixed" }),
          call("request_command", command),
          mixedTurn,
        ]);
        models.models.setProvider(faux.provider);
        const provider = vi
          .spyOn(pi, "createConfiguredModelsWithStore")
          .mockResolvedValue(models);
        const requestCommand = vi.fn(async () => {
          throw Error("Unavailable");
        });
        const session = await openInteractivePiSession({
          ...config,
          requestCommand,
        });
        try {
          await session.submit(
            "Edit in the shared guest",
            "follow-up",
            crypto.randomUUID(),
          );
          await vi.waitFor(() => expect(firstTurn).toHaveBeenCalledOnce());
          await session.submit(
            "Write using the original version",
            "follow-up",
            crypto.randomUUID(),
          );
          resume();
          await session.conversation.waitForIdle(context);
          expect(secondTurn).toHaveBeenCalledOnce();
          await session.submit(
            "Review the file",
            "follow-up",
            crypto.randomUUID(),
          );
          await vi.waitFor(() =>
            expect(turnAwaitingSteering).toHaveBeenCalledOnce(),
          );
          await session.submit(
            "Change the file too",
            "steer",
            crypto.randomUUID(),
          );
          resumeSteering();
          await session.conversation.waitForIdle(context);
          expect(mixedTurn).toHaveBeenCalledOnce();
          expect((await env.readTextFile("unattributed", context)).ok).toBe(
            false,
          );
          for (const [path, value] of [
            ["direct", "overwrite"],
            ["empty", ""],
            ["code", "second"],
            ["child", "third"],
            ["sections", "heading\ncollaborator\n"],
          ] as const)
            expect(await env.readTextFile(path, context)).toEqual({
              ok: true,
              value,
            });
          expect((await env.readTextFile("bypass", context)).ok).toBe(false);
          expect(requestCommand).toHaveBeenCalledTimes(3);
          expect(requestCommand).toHaveBeenCalledWith(
            command,
            expect.any(String),
            expect.any(String),
            expect.any(String),
          );
        } finally {
          resume();
          resumeSteering();
          await session.close();
          provider.mockRestore();
        }
        expect(
          (await env.writeFile("ignored/private", "ignored edit", context)).ok,
        ).toBe(false);
        expect((await env.readTextFile("ignored/private", context)).ok).toBe(
          false,
        );
        const peer = (await openEditingGuest(thread))!;
        try {
          expect((await peer.env.readTextFile("story", context)).ok).toBe(true);
          const [first, second] = await Promise.all([
            env.writeFile("story", "one", context),
            peer.env.writeFile("./story", "two", context),
          ]);
          expect(first.ok).not.toBe(second.ok);
          const loser = first.ok ? peer.env : env;
          const opened = await loser.openBinaryReader(
            "story",
            undefined,
            context,
          );
          if (!opened.ok) throw opened.error;
          await opened.value.close(context);
          await loser.readTextLines("story", { maxLines: 0 }, context);
          expect((await loser.writeFile("story", "stale", context)).ok).toBe(
            false,
          );
          expect(await loser.readBinaryFile("story", context)).toEqual({
            ok: true,
            value: Buffer.from(first.ok ? "one" : "two"),
          });
          expect((await loser.writeFile("story", "two", context)).ok).toBe(
            true,
          );
          expect(await env.readTextFile("story", context)).toEqual({
            ok: true,
            value: "two",
          });
          expect(await readFile(join(tree, "story"), "utf8")).toBe("two");
        } finally {
          peer.closeEnvironment();
        }
        expect((await env.readTextFile(".gitignore", context)).ok).toBe(true);
        expect(
          (
            await env.writeFile(
              ".gitignore",
              "ignored/\ndirect\nexisting\nuntouched\n",
              context,
            )
          ).ok,
        ).toBe(true);
        for (const [file, expected] of [
          ["direct", "overwrite"],
          ["existing", "updated"],
          ["untouched", "original"],
        ] as const)
          expect(git("diff", "HEAD", "--", file)).toContain(`+${expected}`);
        const fork = join(root, "fork");
        git("worktree", "add", "--detach", fork, thread.baseRevision);
        execFileSync("git", ["apply", "--index"], {
          cwd: fork,
          input: execFileSync("git", ["diff", "--binary", "HEAD"], {
            cwd: tree,
          }),
        });
        const forkStorage = join(root, "fork-journal");
        await mkdir(forkStorage);
        const other = (await openEditingGuest({
          ...thread,
          worktreePath: fork,
          storagePath: forkStorage,
        }))!;
        try {
          expect(
            (await other.env.writeFile("fork-only", "independent", context)).ok,
          ).toBe(true);
          expect(git("-C", fork, "ls-files", "fork-only")).toBe("fork-only");
          expect(git("ls-files", "fork-only")).toBe("");
          execFileSync("bash", [
            join(import.meta.dirname, "../../../tests/guest/check-worktree.sh"),
            tree,
          ]);
          expect(await other.env.readTextFile("story", context)).toEqual({
            ok: true,
            value: "two",
          });
          expect((await other.env.writeFile("story", "fork", context)).ok).toBe(
            true,
          );
          expect(await env.readTextFile("story", context)).toEqual({
            ok: true,
            value: "two",
          });
          expect(vm.kill("SIGKILL")).toBe(true);
          await vi.waitFor(async () =>
            expect((await env.readTextFile("story", context)).ok).toBe(false),
          );
          await expect(openEditingGuest(thread)).rejects.toThrow();
          expect((await env.writeFile("story", "lost", context)).ok).toBe(
            false,
          );
          expect(await other.env.readTextFile("story", context)).toEqual({
            ok: true,
            value: "fork",
          });
        } finally {
          other.closeEnvironment();
        }
      } finally {
        guest.closeEnvironment();
      }
      expect((await guest.env.writeFile("story", "lost", context)).ok).toBe(
        false,
      );
      expect(readFromAnotherProcess()).toBe("base\ntwo\n");
      const reopened = (await openEditingGuest(thread))!;
      try {
        expect(
          (await reopened.env.writeFile("story", "stale after reload", context))
            .ok,
        ).toBe(false);
        expect(await reopened.env.readTextFile("story", context)).toEqual({
          ok: true,
          value: "two",
        });
      } finally {
        reopened.closeEnvironment();
      }
      vi.stubEnv("CONCORD_WORKBENCH_GUEST_DIR", undefined);
      vi.stubEnv("CONCORD_WORKBENCH_GUEST_SHA256", undefined);
      await expect(openEditingGuest(thread)).rejects.toThrow(/required/);
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  60000,
);
