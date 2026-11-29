import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createSessionWorktree, forkSessionWorktree, readWorktreeDiff } from "./interactive-workbench.js";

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
    const input = { workspaceId: "project", threadId: "one", branch: "thread-one", baseBranch: "main", repoCloneUrl: repo, pinnedRevision, username: "fixture", token: "unused" };
    const thread = await createSessionWorktree(input);
    expect(thread.baseRevision).toBe(pinnedRevision);
    expect(await readFile(join(thread.worktreePath, "story"), "utf8")).toBe("reviewed\n");
    await writeFile(join(thread.worktreePath, "story"), "proposal\n");
    git(thread.worktreePath, "add", "story");
    const privateFile = join(directory, "private");
    await writeFile(privateFile, "private fixture outside the workspace");
    await symlink(privateFile, join(thread.worktreePath, "attachment"));
    await expect(createSessionWorktree(input)).rejects.toThrow("already exists");
    const diff = await readWorktreeDiff(thread.worktreePath, "main", pinnedRevision);
    expect(diff.diff).toContain("+proposal");
    expect(diff.diff).not.toContain("private fixture");
    await expect(forkSessionWorktree({ workspaceId: "project", parentWorktreePath: join(directory, "missing"), parentStoragePath: thread.storagePath, newThreadId: "two", newBranch: "fork" })).rejects.toThrow();
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
