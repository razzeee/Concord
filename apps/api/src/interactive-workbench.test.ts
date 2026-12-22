import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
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
import {
  captureWorktreeArchive,
  commitAndPushWorktree,
  createSessionWorktree,
  closeInteractiveSession,
  getOrOpenInteractiveSession,
  previewWorkbenchCommit,
  readWorktreeDiff,
  refreshThreadExportTitle,
  removeExpiredWorktrees,
  resolveWorktreeRoot,
  observeThreadExport,
  WorkbenchCommitChangedError,
  WorkbenchReviewHeadChangedError,
} from "./interactive-workbench.js";

test("an unusable configured journal root never falls back to temporary storage", () => {
  vi.stubEnv("WERKLI_WORKTREE_ROOT", import.meta.filename);
  try {
    expect(resolveWorktreeRoot).toThrow();
  } finally {
    vi.unstubAllEnvs();
  }
});

test("a reset exports without a viewer only in the configured workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "werkli-journal-observer-"));
  const workspaceId = crypto.randomUUID();
  vi.stubEnv("AGENTSVIEW_WORKSPACE_ID", workspaceId);
  vi.stubEnv("WERKLI_WORKTREE_ROOT", root);
  try {
    for (const id of [workspaceId, crypto.randomUUID()]) {
      const threadId = crypto.randomUUID();
      const storageDir = await mkdtemp(join(root, "session-"));
      const reportError = vi.fn();
      const loadTitle = vi.fn(async () => "Scheduled task");
      try {
        const handle = await getOrOpenInteractiveSession(
          threadId,
          async () => ({
            storageDir,
            worktreeDir: storageDir,
            provider: "fixture",
            model: "fixture",
            threadExport: {
              workspaceId: id,
              worktreePath: storageDir,
              loadTitle,
              reportError,
            },
          }),
        );
        await handle.reset("Continue with the new context");
        const path = join(root, "scoped-agentsview", id, `${threadId}.jsonl`);
        if (id === workspaceId) {
          await vi.waitFor(async () =>
            expect(await readFile(path, "utf8")).toContain(
              "Continue with the new context",
            ),
          );
        } else {
          await closeInteractiveSession(threadId);
          await expect(readFile(path)).rejects.toMatchObject({
            code: "ENOENT",
          });
          expect(loadTitle).not.toHaveBeenCalled();
        }
        expect(reportError).not.toHaveBeenCalled();
      } finally {
        await closeInteractiveSession(threadId);
      }
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed authenticated worktree clone keeps its credential out of Git errors", async () => {
  const root = await mkdtemp(join(tmpdir(), "werkli-clone-error-"));
  vi.stubEnv("WERKLI_WORKTREE_ROOT", root);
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
    expect(existsSync(join(root, "workspace", "sessions", "thread"))).toBe(
      false,
    );
    expect(String(failure)).not.toContain(
      Buffer.from(`reader:${token}`).toString("base64"),
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("expiry preserves clean owned trees and edits hidden from git status", async () => {
  const root = await mkdtemp(join(tmpdir(), "werkli-expiry-"));
  vi.stubEnv("WERKLI_WORKTREE_ROOT", join(root, "workspaces"));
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

test("fetches branch history when Git refuses an unadvertised pin without using the tip", async () => {
  const root = await mkdtemp(join(tmpdir(), "werkli-pin-"));
  vi.stubEnv("WERKLI_WORKTREE_ROOT", root);
  const repo = join(root, "upstream");
  const bare = join(root, "project", "bare.git");
  function git(cwd: string, ...args: string[]) {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  }
  try {
    git(root, "init", "-q", "-b", "main", repo);
    git(repo, "config", "user.email", "fixture@example.test");
    git(repo, "config", "user.name", "Fixture");
    git(repo, "commit", "--allow-empty", "-qm", "Indexed");
    const pinnedRevision = git(repo, "rev-parse", "HEAD");
    git(repo, "commit", "--allow-empty", "-qm", "New tip");
    git(root, "init", "--bare", "-q", bare);
    git(bare, "config", "protocol.version", "0");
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
    const tree = await createSessionWorktree(input);
    expect(git(tree.worktreePath, "rev-parse", "HEAD")).toBe(pinnedRevision);
    await expect(
      createSessionWorktree({
        ...input,
        threadId: "two",
        branch: "thread-two",
        pinnedRevision: "b".repeat(40),
      }),
    ).rejects.toThrow();
    expect(git(bare, "branch", "--list", "thread-two")).toBe("");
    expect(git(bare, "for-each-ref", "refs/werkli/workbench")).toBe("");
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("opens the pinned application commit, preserves existing threads and includes staged edits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "werkli-worktree-"));
  vi.stubEnv("WERKLI_WORKTREE_ROOT", join(directory, "workspaces"));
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
    const hook = join(thread.barePath, "hooks", "post-checkout");
    await writeFile(hook, "#!/bin/sh\nexit 1\n");
    await chmod(hook, 0o755);
    try {
      await expect(
        createSessionWorktree({
          ...input,
          threadId: "two",
          branch: "thread-two",
        }),
      ).rejects.toThrow();
      expect(
        existsSync(
          join(directory, "workspaces", "project", "worktrees", "two"),
        ),
      ).toBe(false);
      expect(git(thread.barePath, "branch", "--list", "thread-two")).toBe("");
      await expect(
        createSessionWorktree({ ...input, threadId: "two" }),
      ).rejects.toThrow();
      expect(
        git(thread.barePath, "rev-parse", `refs/heads/${input.branch}`),
      ).toBe(pinnedRevision);
    } finally {
      await rm(hook);
    }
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
    expect(diff.baseSha).toBe(pinnedRevision);
    expect(diff.hasUncommittedChanges).toBe(true);
    expect(diff.diff).not.toContain("private fixture");
    await rm(join(thread.worktreePath, "attachment"));
    git(thread.worktreePath, "commit", "-qm", "Implement reviewed story");
    expect(git(thread.worktreePath, "status", "--porcelain")).toBe("");
    expect(
      (await readWorktreeDiff(thread.worktreePath, "main", pinnedRevision))
        .hasUncommittedChanges,
    ).toBe(false);
    expect(
      (await readWorktreeDiff(directory, "main")).hasUncommittedChanges,
    ).toBeUndefined();
    const captured = await captureWorktreeArchive(
      thread.worktreePath,
      pinnedRevision,
    );
    expect(
      execFileSync("tar", ["-xzO", "./story"], {
        input: captured.base,
        encoding: "utf8",
      }),
    ).toBe("reviewed\n");
    expect(captured.base.length).toBeGreaterThan(0);
    expect(captured.worktree.length).toBeGreaterThan(0);
    expect(captured.reviewDiff).toContain("+proposal");
    const large = join(thread.worktreePath, "large.txt");
    await writeFile(large, "x".repeat(9 * 1024 * 1024));
    git(thread.worktreePath, "add", "--intent-to-add", "large.txt");
    await expect(
      captureWorktreeArchive(thread.worktreePath, pinnedRevision),
    ).rejects.toThrow();
    git(thread.worktreePath, "reset", "--", "large.txt");
    await rm(large);
    const replacement = join(directory, "replacement.git");
    git(directory, "clone", "--bare", repo, replacement);
    await createSessionWorktree({
      ...input,
      threadId: "replacement",
      branch: "thread-replacement",
      repoCloneUrl: replacement,
    });
    const previousHead = git(thread.worktreePath, "rev-parse", "HEAD");
    await writeFile(join(thread.worktreePath, "story"), "updated proposal\n");
    const author = { name: "Review Author", email: "author@example.test" };
    const preview = await previewWorkbenchCommit(thread.worktreePath);
    const wrapper = join(directory, "git");
    await writeFile(
      wrapper,
      `#!/bin/sh
export PATH="$ORIGINAL_PATH"
case "$1" in
  commit|commit-tree)
    if test -n "$MOVE_HEAD"; then
      git update-ref HEAD "$MOVE_HEAD"
    else
      echo concurrent > story
      (unset GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
       git add story 2>/dev/null)
    fi
    ;;
esac
exec git "$@"
`,
      { mode: 0o755 },
    );
    vi.stubEnv("ORIGINAL_PATH", process.env.PATH);
    vi.stubEnv("PATH", `${directory}:${process.env.PATH}`);
    const pushInput = {
      expectedHead: preview.head,
      expectedTree: preview.tree,
      worktreePath: thread.worktreePath,
      repositoryUrl: repo,
      branch: input.branch,
      commitMessage: "Update proposed change",
      author,
      username: input.username,
      token: input.token,
    };
    const pushed = await commitAndPushWorktree(pushInput);
    expect(pushed.committed).toBe(true);
    expect(git(repo, "show", `${pushed.headSha}:story`)).toBe(
      "updated proposal",
    );
    expect(git(thread.worktreePath, "status", "--porcelain")).toBe("M story");
    expect(git(thread.worktreePath, "diff", "--cached")).toBe("");
    vi.stubEnv("MOVE_HEAD", previousHead);
    const next = await previewWorkbenchCommit(thread.worktreePath);
    await expect(
      commitAndPushWorktree({
        ...pushInput,
        expectedHead: next.head,
        expectedTree: next.tree,
      }),
    ).rejects.toThrow(WorkbenchCommitChangedError);
    expect(git(thread.worktreePath, "rev-parse", "HEAD")).toBe(previousHead);
    expect(git(thread.worktreePath, "show", ":story")).toBe("updated proposal");
    git(thread.worktreePath, "update-ref", "HEAD", pushed.headSha);
    git(thread.worktreePath, "restore", "story");
    expect(git(repo, "rev-parse", `refs/heads/${input.branch}`)).toBe(
      pushed.headSha,
    );
    expect(git(repo, "rev-parse", `${pushed.headSha}^`)).toBe(previousHead);
    expect(
      git(repo, "show", "-s", "--format=%an <%ae>%n%cn <%ce>", pushed.headSha),
    ).toBe(
      `${author.name} <${author.email}>\n${author.name} <${author.email}>`,
    );
    expect(git(thread.barePath, "config", "user.email")).toBe(
      "agent@werkli.invalid",
    );
    expect(git(replacement, "branch", "--list", input.branch)).toBe("");

    const reviewBranch = "refs/heads/proposed";
    git(repo, "update-ref", reviewBranch, pinnedRevision);
    const reviewPush = {
      worktreePath: thread.worktreePath,
      repositoryUrl: repo,
      branch: "proposed",
      commitMessage: "Update proposed change",
      author: { name: "Teammate", email: "teammate@example.test" },
      username: input.username,
      token: input.token,
    };
    await expect(
      commitAndPushWorktree({ ...reviewPush, expectedBranchHead: "" }),
    ).rejects.toThrow(WorkbenchReviewHeadChangedError);
    expect(git(repo, "rev-parse", reviewBranch)).toBe(pinnedRevision);
    expect(
      await commitAndPushWorktree({
        ...reviewPush,
        expectedBranchHead: pinnedRevision,
      }),
    ).toEqual({ committed: false, headSha: pushed.headSha });
    expect(git(repo, "rev-parse", reviewBranch)).toBe(pushed.headSha);
    git(repo, "update-ref", reviewBranch, pinnedRevision);
    await expect(
      commitAndPushWorktree({
        ...reviewPush,
        expectedBranchHead: pushed.headSha,
      }),
    ).rejects.toThrow(WorkbenchReviewHeadChangedError);
    expect(git(repo, "rev-parse", reviewBranch)).toBe(pinnedRevision);
    git(repo, "update-ref", "-d", reviewBranch);
    await expect(
      commitAndPushWorktree({
        ...reviewPush,
        expectedBranchHead: pinnedRevision,
      }),
    ).rejects.toThrow(WorkbenchReviewHeadChangedError);
    expect(git(repo, "branch", "--list", "proposed")).toBe("");
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("the session observer exports the latest journal revision and resumes across handles", async () => {
  const root = await mkdtemp(join(tmpdir(), "werkli-agentsview-export-"));
  vi.stubEnv("WERKLI_WORKTREE_ROOT", root);
  const workspaceId = crypto.randomUUID();
  vi.stubEnv("AGENTSVIEW_WORKSPACE_ID", workspaceId);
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

    const view = {
      busy: true,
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
    };
    type ExportHandle = Parameters<typeof observeThreadExport>[0];
    let update!: Parameters<ExportHandle["subscribe"]>[0];
    const detach = vi.fn(async () => {});
    const context = {
      workspaceId,
      worktreePath: join(root, "wt"),
      loadTitle: vi.fn(async () => "Long thread"),
      reportError: vi.fn(),
    };
    const observe = (revision: string) =>
      observeThreadExport(
        {
          getModel: () => ({ provider: "openai", model: "gpt-4o" }),
          entries,
          subscribe: async (callback, options) => {
            expect(options?.transcriptOnly).toBe(true);
            update = callback;
            callback(view, revision);
            return detach;
          },
        },
        context,
        threadId,
      );
    const stop = observe("first branch:15");
    update(view, "first branch:16");
    update(view, "second branch:15");
    await stop();
    expect(detach).toHaveBeenCalledOnce();
    expect(entries).toHaveBeenCalledTimes(4);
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
    expect(lines[0]?.concordJournalRevision).toBe("second branch:15");
    expect(messageEntries.map((line) => line.id)).toEqual(
      Array.from({ length: 15 }, (_, idx) => String(idx + 1)),
    );
    const body = (await readFile(exportedPath, "utf8")).split("\n").slice(1);
    context.loadTitle.mockResolvedValue("Renamed while closed");
    await refreshThreadExportTitle(workspaceId, threadId, context.loadTitle);
    const renamed = (await readFile(exportedPath, "utf8")).split("\n");
    expect(JSON.parse(renamed[0]!).name).toBe("Renamed while closed");
    expect(renamed.slice(1)).toEqual(body);
    context.loadTitle.mockResolvedValue("New title on reopen");
    await observe("second branch:15")();
    const reopened = (await readFile(exportedPath, "utf8")).split("\n");
    expect(JSON.parse(reopened[0]!).name).toBe("New title on reopen");
    expect(reopened.slice(1)).toEqual(body);
    expect(entries).toHaveBeenCalledTimes(4);
    const old = await readFile(exportedPath, "utf8");
    entries.mockRejectedValueOnce(new Error("journal unavailable"));
    const stopAfterFailure = observe("third branch:15");
    await vi.waitFor(() => expect(context.reportError).toHaveBeenCalledOnce());
    expect(await readFile(exportedPath, "utf8")).toEqual(old);
    await stopAfterFailure();
    expect(await readFile(exportedPath, "utf8")).toContain("third branch:15");
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
