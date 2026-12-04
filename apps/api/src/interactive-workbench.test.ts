import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { WorkbenchGuest } from "@concord/agents/workbench-guest";
import {
  createThreadGuest,
  frozenThreadInput,
  commitAndPushWorktree,
  captureWorktreeArchive,
  createSessionWorktree,
  forkSessionWorktree,
  readWorktreeDiff,
  removeExpiredWorktrees,
} from "./interactive-workbench.js";

test.skipIf(!process.env.CONCORD_WORKBENCH_IMAGE)(
  "reopens, forks and publishes the isolated files from the pinned commit",
  async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "concord-isolated-worktree-"),
    );
    const image = process.env.CONCORD_WORKBENCH_IMAGE!;
    const guests: WorkbenchGuest[] = [];
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    vi.stubEnv("CONCORD_WORKTREE_ROOT", join(directory, "threads"));
    try {
      git(directory, "init", "-q", "-b", "main", "upstream");
      const repo = join(directory, "upstream");
      await writeFile(join(repo, "story"), "pinned\n");
      git(repo, "add", ".");
      git(
        repo,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-qm",
        "Base",
      );
      const input = {
        workspaceId: "workspace",
        threadId: "thread",
        branch: "proposal",
        baseBranch: "main",
        username: "test",
        token: "unused",
        repoCloneUrl: repo,
      };
      const thread = await createSessionWorktree(input);
      const identity = await createThreadGuest(
        thread.worktreePath,
        thread.baseRevision,
        image,
      );
      const guest = await WorkbenchGuest.reopen(identity);
      guests.push(guest);
      await guest.run(["sed", "-i", "s/pinned/reviewed/", "story"]);
      const frozen = await frozenThreadInput({ ...thread, guest: identity });
      expect(frozen.diff).toContain("+reviewed");
      expect(frozen.changedFiles).toEqual([{ path: "story", status: "M" }]);
      expect(
        await readFile(join(thread.worktreePath, "story"), "utf8"),
      ).toEqual("pinned\n");
      await guest.run(["sed", "-i", "s/reviewed/later/", "story"]);
      const execution = await WorkbenchGuest.forExecution(
        image,
        frozen.base,
        thread.baseRevision,
      );
      guests.push(execution);
      await execution.restore(frozen.files);
      expect(await execution.run(["cat", "/inputs/code/story"])).toBe(
        "pinned\n",
      );
      expect(await execution.run(["cat", "story"])).toBe("reviewed\n");
      expect(await guest.run(["cat", "story"])).toBe("later\n");
      await expect(
        execution.run(["touch", "/inputs/code/probe"]),
      ).rejects.toThrow();
      for (const path of [
        thread.worktreePath,
        "/var/run/docker.sock",
        `/run/user/${process.getuid?.()}/podman/podman.sock`,
      ]) {
        await execution.run(["test", "!", "-e", path]);
      }
      expect(await execution.run(["cat", "/sys/fs/cgroup/memory.max"])).toBe(
        "536870912\n",
      );
      expect(await execution.run(["cat", "/sys/fs/cgroup/pids.max"])).toBe(
        "128\n",
      );
      expect(
        (await execution.run(["cat", "/sys/fs/cgroup/cpu.max"]))
          .trim()
          .split(" "),
      ).toEqual(["100000", "100000"]);
      const fork = await forkSessionWorktree({
        workspaceId: input.workspaceId,
        parentWorktreePath: thread.worktreePath,
        parentStoragePath: thread.storagePath,
        newThreadId: "fork",
        newBranch: "fork",
      });
      const copy = await WorkbenchGuest.reopen(
        await createThreadGuest(
          fork.worktreePath,
          thread.baseRevision,
          image,
          frozen.files,
        ),
      );
      guests.push(copy);
      await guest.run(["rm", "story"]);
      expect(await copy.run(["cat", "story"])).toBe("reviewed\n");
      const publish = await commitAndPushWorktree({
        ...thread,
        ...input,
        frozen: { baseRevision: thread.baseRevision, diff: frozen.diff },
        commitMessage: "Publish reviewed files",
      });
      expect(git(repo, "show", `${publish.headSha}:story`)).toBe("reviewed");
    } finally {
      try {
        await Promise.all(guests.map((guest) => guest.remove()));
      } finally {
        vi.unstubAllEnvs();
        await rm(directory, { recursive: true, force: true });
      }
    }
  },
  120_000,
);

test("a failed authenticated worktree clone keeps its credential out of Git errors", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-clone-error-"));
  vi.stubEnv("CONCORD_WORKTREE_ROOT", root);
  const token = crypto.randomUUID();
  try {
    const failure = await createSessionWorktree({
      workspaceId: "workspace",
      threadId: "thread",
      repoCloneUrl: join(root, "missing"),
      baseBranch: "main",
      branch: "proposal",
      username: "reader",
      token,
    }).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).not.toContain(
      Buffer.from(`reader:${token}`).toString("base64"),
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("expiry preserves clean owned trees and edits hidden from git status", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-expiry-"));
  vi.stubEnv("CONCORD_WORKTREE_ROOT", join(root, "workspaces"));
  const workspaceId = crypto.randomUUID(),
    threadId = crypto.randomUUID();
  const repo = join(root, "upstream");
  try {
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    await writeFile(join(repo, "file"), "base");
    execFileSync("git", ["add", "file"], { cwd: repo });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-qm",
        "base",
      ],
      { cwd: repo },
    );
    const tree = await createSessionWorktree({
      workspaceId,
      threadId,
      repoCloneUrl: repo,
      baseBranch: "main",
      branch: "thread",
      username: "fixture",
      token: "unused",
    });
    const old = new Date(Date.now() - 31 * 86400_000);
    await utimes(join(tree.worktreePath, ".git"), old, old);
    expect(
      await removeExpiredWorktrees(workspaceId, async (id) => id === threadId),
    ).toEqual([]);
    execFileSync("git", ["update-index", "--assume-unchanged", "file"], {
      cwd: tree.worktreePath,
    });
    await writeFile(join(tree.worktreePath, "file"), "uncommitted");
    expect(
      await removeExpiredWorktrees(workspaceId, async () => false),
    ).toEqual([]);
    expect(await readFile(join(tree.worktreePath, "file"), "utf8")).toBe(
      "uncommitted",
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("opens the pinned application commit, preserves existing threads and includes staged edits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "concord-worktree-"));
  vi.stubEnv("CONCORD_WORKTREE_ROOT", join(directory, "workspaces"));
  function git(cwd: string, ...args: string[]) {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  }
  try {
    git(directory, "init", "-q", "-b", "main", "upstream");
    const repo = join(directory, "upstream");
    git(repo, "config", "user.email", "fixture@example.test");
    git(repo, "config", "user.name", "Fixture");
    await writeFile(join(repo, "story"), "reviewed\n");
    git(repo, "add", "story");
    git(repo, "commit", "-qm", "Reviewed base");
    const pinnedRevision = git(repo, "rev-parse", "HEAD");
    await writeFile(join(repo, "story"), "later\n");
    git(repo, "commit", "-qam", "Moved branch");
    const input = {
      workspaceId: "project",
      threadId: "one",
      branch: "thread-one",
      baseBranch: "main",
      repoCloneUrl: repo,
      pinnedRevision,
      username: "fixture",
      token: "unused",
    };
    const thread = await createSessionWorktree(input);
    expect(thread.baseRevision).toBe(pinnedRevision);
    expect(await readFile(join(thread.worktreePath, "story"), "utf8")).toBe(
      "reviewed\n",
    );
    await writeFile(join(thread.worktreePath, "story"), "proposal\n");
    git(thread.worktreePath, "add", "story");
    const privateFile = join(directory, "private");
    await writeFile(privateFile, "private fixture outside the workspace");
    await symlink(privateFile, join(thread.worktreePath, "attachment"));
    await expect(createSessionWorktree(input)).rejects.toThrow(
      "already exists",
    );
    const diff = await readWorktreeDiff(
      thread.worktreePath,
      "main",
      pinnedRevision,
    );
    expect(diff.diff).toContain("+proposal");
    expect(diff.diff).not.toContain("private fixture");
    const captured = await captureWorktreeArchive(thread.worktreePath, "main");
    expect(captured.base.length).toBeGreaterThan(0);
    expect(captured.worktree.length).toBeGreaterThan(0);
    expect(captured.reviewDiff).toContain("+proposal");
    await expect(
      forkSessionWorktree({
        workspaceId: "project",
        parentWorktreePath: join(directory, "missing"),
        parentStoragePath: thread.storagePath,
        newThreadId: "two",
        newBranch: "fork",
      }),
    ).rejects.toThrow();
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
