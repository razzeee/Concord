import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  captureWorktreeArchive,
  closeInteractiveSession,
  commitAndPushWorktree,
  createSessionWorktree,
  forkSessionWorktree,
  getActiveInteractiveSessionCount,
  getOrOpenInteractiveSession,
  readThreadLiveStatus,
  readWorktreeDiff,
  removeExpiredWorktrees,
  removeSessionStorage,
  syncThreadToAgentsView,
} from "./interactive-workbench.js";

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
    const replacement = join(directory, "replacement.git");
    git(directory, "clone", "--bare", repo, replacement);
    await createSessionWorktree({
      ...input,
      threadId: "replacement",
      branch: "thread-replacement",
      repoCloneUrl: replacement,
    });
    const pushed = await commitAndPushWorktree({
      worktreePath: thread.worktreePath,
      repositoryUrl: repo,
      branch: input.branch,
      commitMessage: "Implement reviewed story",
      username: input.username,
      token: input.token,
    });
    expect(git(repo, "rev-parse", `refs/heads/${input.branch}`)).toBe(
      pushed.headSha,
    );
    expect(git(replacement, "branch", "--list", input.branch)).toBe("");
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});

test("forkSessionWorktree flushes an active SQLite parent handle into a clean fork and removeSessionStorage cleans up WAL/SHM sidecars", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-fork-sqlite-"));
  vi.stubEnv("CONCORD_WORKTREE_ROOT", join(root, "workspaces"));
  const workspaceId = crypto.randomUUID();
  const parentThreadId = crypto.randomUUID();
  const forkThreadId = crypto.randomUUID();
  const repo = join(root, "upstream");

  try {
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    await writeFile(join(repo, "README.md"), "hello\n");
    execFileSync("git", ["add", "README.md"], { cwd: repo });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-qm",
        "init",
      ],
      { cwd: repo },
    );

    const parent = await createSessionWorktree({
      workspaceId,
      threadId: parentThreadId,
      repoCloneUrl: repo,
      baseBranch: "main",
      branch: "parent-branch",
      username: "fixture",
      token: "unused",
    });

    const parentSession = await getOrOpenInteractiveSession(
      parentThreadId,
      async () => ({
        storageDir: parent.storagePath,
        worktreeDir: parent.worktreePath,
        provider: "openai",
        model: "gpt-4o",
      }),
    );
    await parentSession.setModel({ provider: "openai", model: "gpt-4o-mini" });
    expect(getActiveInteractiveSessionCount()).toBe(1);

    const forked = await forkSessionWorktree({
      workspaceId,
      parentThreadId,
      parentWorktreePath: parent.worktreePath,
      parentStoragePath: parent.storagePath,
      newThreadId: forkThreadId,
      newBranch: "fork-branch",
    });

    expect(getActiveInteractiveSessionCount()).toBe(0);
    expect(await readdir(forked.storagePath)).toEqual(["session.sqlite"]);

    const forkSession = await getOrOpenInteractiveSession(
      forkThreadId,
      async () => ({
        storageDir: forked.storagePath,
        worktreeDir: forked.worktreePath,
        provider: "openai",
        model: "gpt-4o-mini",
      }),
    );
    expect((await forkSession.snapshot()).busy).toBe(false);
    await closeInteractiveSession(forkThreadId);

    expect(
      await readThreadLiveStatus(forkThreadId, forked.storagePath),
    ).toEqual({
      busy: false,
      pendingQuestionCount: 0,
    });
    expect(getActiveInteractiveSessionCount()).toBe(0);

    await writeFile(join(forked.storagePath, "session.sqlite-wal"), "wal");
    await writeFile(join(forked.storagePath, "session.sqlite-shm"), "shm");
    removeSessionStorage(forked.storagePath);
    expect(existsSync(forked.storagePath)).toBe(false);
  } finally {
    await closeInteractiveSession(parentThreadId);
    await closeInteractiveSession(forkThreadId);
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("syncThreadToAgentsView pages full conversation history beyond the watch window", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-agentsview-export-"));
  vi.stubEnv("CONCORD_WORKTREE_ROOT", root);
  const workspaceId = crypto.randomUUID();
  const threadId = crypto.randomUUID();
  try {
    const makeItem = (n: number) => ({
      id: String(n),
      kind: (n % 2 === 1 ? "user" : "assistant") as "user" | "assistant",
      text: `Entry ${n}`,
      timestamp: `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`,
    });

    const entries = vi.fn(async (options?: { before?: string }) => {
      if (options?.before === "10") {
        return {
          items: [6, 7, 8, 9, 10].map(makeItem),
          beforeEntryId: "5",
          hasEarlier: true,
        };
      }
      if (options?.before === "5") {
        return {
          items: [1, 2, 3, 4, 5].map(makeItem),
          beforeEntryId: null,
          hasEarlier: false,
        };
      }
      return { items: [], beforeEntryId: null, hasEarlier: false };
    });

    await syncThreadToAgentsView({
      workspaceId,
      threadId,
      title: "Long thread",
      worktreePath: join(root, "wt"),
      provider: "openai",
      model: "gpt-4o",
      handle: { entries },
      view: {
        busy: false,
        compacting: false,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [],
        queuedInputs: 0,
        runFailure: null,
        compactionFailure: null,
        beforeEntryId: "10",
        hasEarlier: true,
        items: [11, 12, 13, 14, 15].map(makeItem),
      },
    });

    expect(entries).toHaveBeenCalledTimes(2);
    const exportedPath = join(
      root,
      "scoped-agentsview",
      workspaceId,
      `${threadId}.jsonl`,
    );
    const lines = (await readFile(exportedPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const messageEntries = lines.filter((line) => line.type === "message");
    expect(messageEntries.map((line) => line.id)).toEqual(
      Array.from({ length: 15 }, (_, idx) => String(idx + 1)),
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
