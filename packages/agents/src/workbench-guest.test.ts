import { ChildProcess, execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import {
  cp,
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
      const vm = children.find((child) =>
        child.spawnargs.includes("qemu-system-x86_64"),
      )!;
      try {
        const { env } = guest;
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
          childEnvironment: guest.childEnvironment,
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
        faux.setResponses([
          call("write", { path: "direct", content: "first" }),
          call("codemode", {
            code: 'await tools.write({path:"direct",content:"overwrite"})',
          }),
          call("request_command", command),
          call("codemode", {
            code: `await tools.write({path:"code",content:"second"}); return await tools.request_command(${JSON.stringify(command)})`,
          }),
          call("subagent", { task: "Write the third file" }),
          call("write", { path: "child", content: "third" }),
          call("bash", { command: "touch bypass" }),
          call("request_command", command),
          fauxAssistantMessage("Child finished"),
          fauxAssistantMessage("Done"),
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
          await session.submit("Edit in the shared guest");
          await session.conversation.waitForIdle(context);
          for (const [path, value] of [
            ["direct", "first"],
            ["code", "second"],
            ["child", "third"],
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
            undefined,
            expect.any(String),
          );
        } finally {
          await session.close();
          provider.mockRestore();
        }
        const peer = (await openEditingGuest(thread))!;
        try {
          expect((await peer.env.readTextFile("story", context)).ok).toBe(true);
          const [first, second] = await Promise.all([
            env.writeFile("story", "one", context),
            peer.env.writeFile("./story", "two", context),
          ]);
          expect(first.ok).not.toBe(second.ok);
          const loser = first.ok ? peer.env : env;
          expect((await loser.writeFile("story", "stale", context)).ok).toBe(
            false,
          );
          expect(await loser.readTextFile("story", context)).toEqual({
            ok: true,
            value: first.ok ? "one" : "two",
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
        const fork = join(root, "fork");
        await cp(tree, fork, { recursive: true, verbatimSymlinks: true });
        const forkStorage = join(root, "fork-journal");
        await mkdir(forkStorage);
        const other = (await openEditingGuest({
          ...thread,
          worktreePath: fork,
          storagePath: forkStorage,
        }))!;
        try {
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
      const reopened = (await openEditingGuest(thread))!;
      try {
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
