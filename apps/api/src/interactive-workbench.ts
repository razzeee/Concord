import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  createReadStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import {
  commandLimits,
  idSchema,
  type WorkbenchThreadViewer,
} from "@concord/contracts";
import { promisify } from "node:util";
import { stageWorkbenchDiff } from "@concord/agents/command-guest";
import {
  openInteractivePiSession,
  withWorkbenchFiles,
  readInteractivePendingQuestions,
  type InteractiveSessionHandle,
  type InteractiveSessionReport,
  type InteractiveThreadView,
} from "@concord/agents/interactive";
import {
  publishWorkbenchCommit,
  type TemporaryWorkbenchIndex,
  withTemporaryWorkbenchIndex,
} from "./workbench-git-index.js";

const execFileAsync = promisify(execFile);

export function resolveWorktreeRoot(): string {
  const configured =
    process.env.CONCORD_WORKTREE_ROOT || "/var/lib/concord-worktrees";
  try {
    mkdirSync(configured, { recursive: true });
    accessSync(configured, constants.W_OK);
    return configured;
  } catch {
    const fallback = "/tmp/concord-worktrees";
    mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

function authHeader(username: string, token: string): string {
  const encoded = Buffer.from(`${username}:${token}`, "utf8").toString(
    "base64",
  );
  return `AUTHORIZATION: basic ${encoded}`;
}

async function runGit(
  args: string[],
  opts: {
    cwd?: string;
    auth?: { username: string; token: string };
    author?: { name: string; email: string };
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
  } = {},
): Promise<string> {
  const fullArgs = opts.auth
    ? ["--config-env=http.extraheader=CONCORD_GIT_AUTH_HEADER", ...args]
    : args;
  const { stdout } = await execFileAsync("git", fullArgs, {
    cwd: opts.cwd,
    timeout: opts.timeoutMs ?? 60_000,
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      ...opts.env,
      ...(opts.author
        ? {
            GIT_AUTHOR_NAME: opts.author.name,
            GIT_AUTHOR_EMAIL: opts.author.email,
            GIT_COMMITTER_NAME: opts.author.name,
            GIT_COMMITTER_EMAIL: opts.author.email,
          }
        : {}),
      ...(opts.auth
        ? {
            CONCORD_GIT_AUTH_HEADER: authHeader(
              opts.auth.username,
              opts.auth.token,
            ),
          }
        : {}),
    },
  });
  return stdout;
}

export async function createSessionWorktree(input: {
  workspaceId: string;
  additionalRepositoryId?: string | undefined;
  threadId: string;
  repoCloneUrl: string;
  baseBranch: string;
  pinnedRevision?: string | null;
  branch: string;
  username: string;
  token: string;
}): Promise<{
  barePath: string;
  worktreePath: string;
  storagePath: string;
  baseRevision: string;
}> {
  const root = resolveWorktreeRoot();
  const wsDir = join(root, input.workspaceId);
  const repoDir = input.additionalRepositoryId
    ? join(wsDir, "repositories", idSchema.parse(input.additionalRepositoryId))
    : wsDir;
  const barePath = join(repoDir, "bare.git");
  const worktreePath = join(repoDir, "worktrees", input.threadId);
  const storagePath = join(wsDir, "sessions", input.threadId);

  mkdirSync(join(repoDir, "worktrees"), { recursive: true });

  const auth = { username: input.username, token: input.token };
  if (!existsSync(barePath)) {
    await runGit(["clone", "--bare", input.repoCloneUrl, barePath], { auth });
    // Ensure standard fetch refspec so origin/<branch> refs exist
    await runGit(
      ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"],
      { cwd: barePath },
    );
  }

  if (existsSync(worktreePath)) {
    throw new Error("Thread worktree already exists");
  }
  await runGit(["worktree", "prune"], { cwd: barePath }).catch(() => {});

  const { pinnedRevision } = input;
  if (pinnedRevision && !/^[a-f0-9]{40}$/.test(pinnedRevision))
    throw new Error("Invalid pinned application revision");
  const startRef = `refs/concord/workbench/${input.threadId}`;
  const branchRef = `refs/heads/${input.baseBranch}`;
  const fetchStart = (source: string) =>
    runGit(
      [
        "fetch",
        "--no-write-fetch-head",
        "--",
        input.repoCloneUrl,
        `${source}:${startRef}`,
      ],
      { cwd: barePath, auth },
    );
  let baseRevision: string;
  try {
    try {
      await fetchStart(pinnedRevision ?? branchRef);
    } catch (error) {
      if (!pinnedRevision) throw error;
      await fetchStart(branchRef);
      if (!(await worktreeContainsRevision(barePath, pinnedRevision, startRef)))
        throw error;
    }
    const revision = pinnedRevision ?? startRef;
    baseRevision = (
      await runGit(["rev-parse", "--verify", `${revision}^{commit}`], {
        cwd: barePath,
      })
    ).trim();
    await runGit(["branch", "--", input.branch, baseRevision], {
      cwd: barePath,
    });
  } finally {
    await runGit(["update-ref", "-d", startRef], { cwd: barePath }).catch(
      () => {},
    );
  }
  try {
    mkdirSync(worktreePath);
  } catch (error) {
    await runGit(["branch", "-D", "--", input.branch], { cwd: barePath });
    throw error;
  }
  try {
    await runGit(["worktree", "add", "--", worktreePath, input.branch], {
      cwd: barePath,
    });
    await runGit(["config", "user.name", "Concord Agent"], {
      cwd: worktreePath,
    });
    await runGit(["config", "user.email", "agent@concord.local"], {
      cwd: worktreePath,
    });
    mkdirSync(dirname(storagePath), { recursive: true });
    mkdirSync(storagePath);
  } catch (error) {
    await removeSessionWorktree(input.workspaceId, worktreePath, input.branch);
    throw error;
  }

  return { barePath, worktreePath, storagePath, baseRevision };
}

export async function worktreeContainsRevision(
  worktreePath: string,
  revision: string,
  head = "HEAD",
) {
  try {
    await runGit(["merge-base", "--is-ancestor", revision, head], {
      cwd: worktreePath,
    });
    return true;
  } catch {
    return false;
  }
}

type WorktreeRevision = {
  worktreePath: string;
  baseBranch: string;
  baseRevision: string | null | undefined;
};

export async function readWorktreeDiff(
  worktreePath: string,
  baseBranch: string,
  baseRevision?: string | null,
) {
  return withWorkbenchFiles(worktreePath, () =>
    readStableDiff({ worktreePath, baseBranch, baseRevision }),
  );
}

const diffLimit = 60_000;
function boundedDiff(diff: string) {
  const notice = "\n\nDiff truncated";
  return diff.length > diffLimit
    ? diff.slice(0, diffLimit - notice.length) + notice
    : diff;
}
async function readPatch(
  git: { cwd: string; env?: NodeJS.ProcessEnv },
  ...args: string[]
) {
  try {
    return await runGit(
      ["diff", "--no-ext-diff", "--no-textconv", ...args],
      git,
    );
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
      "stdout" in error &&
      typeof error.stdout === "string" &&
      error.stdout.length > diffLimit
    )
      return boundedDiff(error.stdout);
    throw error;
  }
}

async function readStableDiff({
  worktreePath,
  baseBranch,
  baseRevision,
}: WorktreeRevision): Promise<{
  changedFiles: Array<{ status: string; path: string }>;
  diff: string;
  headSha: string | null;
  hasUncommittedChanges?: boolean;
  baseSha?: string;
}> {
  if (!existsSync(worktreePath)) {
    return { changedFiles: [], diff: "", headSha: null };
  }
  let headSha: string | null = null;
  try {
    headSha =
      (await runGit(["rev-parse", "HEAD"], { cwd: worktreePath })).trim() ||
      null;
  } catch {
    /* empty repo */
  }

  const statusOut = await runGit(
    ["status", "--porcelain", "-z", "--untracked-files=all"],
    {
      cwd: worktreePath,
    },
  ).catch(() => null);
  const changedFiles: Array<{ status: string; path: string }> = [];
  const untrackedPaths: string[] = [];
  const records = (statusOut ?? "").split("\0").values();
  for (const line of records) {
    if (!line) continue;
    const status = line.slice(0, 2).trim() || "M";
    const filePath = line.slice(3);
    if (/[RC]/.test(status)) records.next();
    if (filePath) {
      changedFiles.push({ status, path: filePath });
      if (status === "??") untrackedPaths.push(filePath);
    }
  }

  const base = baseRevision ?? `origin/${baseBranch}`;
  let baseDiff = "";
  let baseSha: string | undefined;
  try {
    baseSha = (
      await runGit(["merge-base", base, headSha ?? "HEAD"], {
        cwd: worktreePath,
      })
    ).trim();
  } catch {
    /* ignore if base ref missing */
  }
  if (baseSha)
    baseDiff = await readPatch(
      { cwd: worktreePath },
      baseSha,
      headSha ?? "HEAD",
    );
  const workingDiff = headSha
    ? await readPatch({ cwd: worktreePath }, "HEAD")
    : "";

  const untrackedBlocks: string[] = [];
  for (const rel of untrackedPaths.slice(0, 12)) {
    try {
      const file = await open(
        join(worktreePath, rel),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      let content: string;
      try {
        if (!(await file.stat()).isFile()) continue;
        const bytes = Buffer.alloc(6000);
        const { bytesRead } = await file.read(bytes);
        content = bytes.toString("utf8", 0, bytesRead);
      } finally {
        await file.close();
      }
      const lines = content
        .split(/\r?\n/)
        .map((l) => `+${l}`)
        .join("\n");
      untrackedBlocks.push(
        `diff --git a/${rel} b/${rel}\nnew file\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${lines}`,
      );
    } catch {
      /* ignore binary/unreadable */
    }
  }

  // Also list files committed on branch vs origin/baseBranch
  if (changedFiles.length === 0) {
    const committedNames = await runGit(
      ["diff", "--name-status", `${base}...HEAD`],
      { cwd: worktreePath },
    ).catch(() => "");
    for (const line of committedNames.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 2) {
        changedFiles.push({
          status: parts[0]!,
          path: parts.slice(1).join(" "),
        });
      }
    }
  }

  const combinedDiff = [baseDiff.trim(), workingDiff.trim(), ...untrackedBlocks]
    .filter(Boolean)
    .join("\n\n");
  return {
    changedFiles,
    diff: boundedDiff(combinedDiff),
    ...(baseSha !== undefined ? { baseSha } : {}),
    headSha,
    ...(statusOut === null
      ? {}
      : { hasUncommittedChanges: Boolean(statusOut.trim() || workingDiff) }),
  };
}

export async function readPullRequestChanges(input: {
  worktreePath: string;
  repositoryUrl: string;
  baseBranch: string;
  headSha: string;
  username: string;
  token: string;
}) {
  const git = { cwd: input.worktreePath };
  const baseRef = `refs/concord/pr-base/${randomUUID()}`;
  try {
    await runGit(
      [
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "--",
        input.repositoryUrl,
        `refs/heads/${input.baseBranch}:${baseRef}`,
      ],
      { ...git, auth: { username: input.username, token: input.token } },
    );
    const [commits, diff] = await Promise.all([
      runGit(
        ["log", "--format=%h %s%n%b", `${baseRef}..${input.headSha}`, "--"],
        git,
      ),
      readPatch(
        git,
        "--no-color",
        "--stat",
        "--patch",
        `${baseRef}...${input.headSha}`,
        "--",
      ),
    ]);
    return { commits, diff };
  } finally {
    await runGit(["update-ref", "-d", baseRef], git);
  }
}

async function stageWorkbenchTree(
  git: { cwd: string },
  { env, index }: TemporaryWorkbenchIndex,
) {
  const staged = { ...git, env };
  if (existsSync(index)) await cp(index, env.GIT_INDEX_FILE);
  else await runGit(["read-tree", "HEAD"], staged);
  await runGit(["add", "-A"], staged);
  const tree = (await runGit(["write-tree"], staged)).trim();
  return { tree, staged };
}

export async function previewWorkbenchCommit(worktreePath: string) {
  return withWorkbenchFiles(worktreePath, async () => {
    const git = { cwd: worktreePath };
    const head = (await runGit(["rev-parse", "HEAD"], git)).trim();
    const status = await runGit(
      ["--no-optional-locks", "status", "--porcelain"],
      git,
    );
    if (!status.trim()) return { head, tree: undefined, changes: null };

    return withTemporaryWorkbenchIndex(git.cwd, async (temporary) => {
      const { tree, staged } = await stageWorkbenchTree(git, temporary);
      if (tree === (await runGit(["rev-parse", `${head}^{tree}`], git)).trim())
        return { head, tree, changes: null };
      const configured = (
        await runGit(
          ["config", "--path", "--get", "commit.template"],
          git,
        ).catch(() => "")
      ).trimEnd();
      const template = relative(
        worktreePath,
        resolve(worktreePath, configured),
      );
      const guidePaths = new Set([
        "AGENTS.md",
        "CONTRIBUTING.md",
        ".github/CONTRIBUTING.md",
        "docs/CONTRIBUTING.md",
        ".gitmessage",
      ]);
      if (
        template &&
        !isAbsolute(template) &&
        template !== ".." &&
        !template.startsWith("../")
      )
        guidePaths.add(template);
      const [diff, recentMessages, ...guides] = await Promise.all([
        readPatch(staged, "--no-color", "--stat", "--patch", head, tree, "--"),
        runGit(["log", "-12", "--no-merges", "--format=%B", head], git),
        ...[...guidePaths].map((file) =>
          runGit(["show", `${head}:${file}`], git).catch(() => ""),
        ),
      ]);
      return {
        head,
        tree,
        changes: {
          diff: boundedDiff(diff),
          recentMessages: recentMessages.slice(0, 8000),
          guides: guides.filter(Boolean).map((text) => text.slice(0, 8000)),
        },
      };
    });
  });
}

export async function commitAndPushWorktree(input: {
  worktreePath: string;
  repositoryUrl: string;
  branch: string;
  commitMessage?: string | undefined;
  author: { name: string; email: string };
  username: string;
  token: string;
  expectedBranchHead?: string | undefined;
  expectedTree?: string | undefined;
  expectedHead?: string | undefined;
  beforePush?: (headSha: string) => Promise<void>;
}): Promise<{ committed: boolean; headSha: string }> {
  const { committed, headSha } = await withWorkbenchFiles(
    input.worktreePath,
    async () => {
      const git = { cwd: input.worktreePath };
      const statusOut = await runGit(
        ["--no-optional-locks", "status", "--porcelain"],
        git,
      );
      const parent = (await runGit(["rev-parse", "HEAD"], git)).trim();
      if (input.expectedHead && parent !== input.expectedHead)
        throw new WorkbenchCommitChangedError();
      if (!statusOut.trim()) return { committed: false, headSha: parent };
      const { commitMessage, expectedTree } = input;
      if (expectedTree) {
        return withTemporaryWorkbenchIndex(git.cwd, async (temporary) => {
          const validate = async () => {
            const { tree, staged } = await stageWorkbenchTree(git, temporary);
            if (tree !== expectedTree) throw new WorkbenchCommitChangedError();
            return staged;
          };
          if (!commitMessage) {
            await validate();
            return { committed: false, headSha: parent };
          }
          const headSha = await publishWorkbenchCommit(
            temporary,
            async () => {
              const staged = await validate();
              return (
                await runGit(
                  [
                    "commit-tree",
                    expectedTree,
                    "-p",
                    parent,
                    "-m",
                    commitMessage,
                  ],
                  { ...staged, author: input.author },
                )
              ).trim();
            },
            async (sha) => {
              try {
                await runGit(["update-ref", "HEAD", sha, parent], git);
              } catch (error) {
                if (
                  (await runGit(["rev-parse", "HEAD"], git)).trim() !== parent
                )
                  throw new WorkbenchCommitChangedError();
                throw error;
              }
            },
          );
          return { committed: true, headSha };
        });
      }
      if (!commitMessage) throw new WorkbenchCommitChangedError();
      await runGit(["add", "-A"], git);
      await runGit(["commit", "-m", commitMessage], {
        ...git,
        author: input.author,
      });
      return {
        committed: true,
        headSha: (await runGit(["rev-parse", "HEAD"], git)).trim(),
      };
    },
  );
  const destination = `refs/heads/${input.branch}`;
  if (
    input.expectedTree &&
    (
      await runGit(["rev-parse", `${headSha}^{tree}`], {
        cwd: input.worktreePath,
      })
    ).trim() !== input.expectedTree
  )
    throw new WorkbenchCommitChangedError();
  if (
    input.expectedBranchHead &&
    !(await worktreeContainsRevision(
      input.worktreePath,
      input.expectedBranchHead,
      headSha,
    ))
  )
    throw new WorkbenchReviewHeadChangedError();
  const gitOptions = {
    cwd: input.worktreePath,
    auth: { username: input.username, token: input.token },
  };
  await input.beforePush?.(headSha);
  try {
    await runGit(
      [
        "push",
        ...(input.expectedBranchHead !== undefined
          ? [`--force-with-lease=${destination}:${input.expectedBranchHead}`]
          : []),
        "--",
        input.repositoryUrl,
        `${headSha}:${destination}`,
      ],
      gitOptions,
    );
  } catch (error) {
    if (input.expectedBranchHead !== undefined) {
      const current = await runGit(
        ["ls-remote", "--refs", "--", input.repositoryUrl, destination],
        gitOptions,
      ).catch(() => null);
      if (current !== null) {
        const remoteHead = current.trim().split("\t")[0];
        if (remoteHead === headSha) return { committed, headSha };
        if (remoteHead !== input.expectedBranchHead)
          throw new WorkbenchReviewHeadChangedError();
      }
    }
    throw error;
  }
  return { committed, headSha };
}

export class WorkbenchReviewHeadChangedError extends Error {
  constructor() {
    super(
      "The review branch changed. Open the current review and start a thread at its latest head.",
    );
  }
}

export class WorkbenchCommitChangedError extends WorkbenchReviewHeadChangedError {}

export async function removeExpiredWorktrees(
  workspaceId: string,
  isRetained: (id: string, path: string) => Promise<boolean>,
) {
  const root = resolve(resolveWorktreeRoot());
  const workspace = join(root, idSchema.parse(workspaceId));
  const repositories = join(workspace, "repositories");
  const dirs = [workspace];
  if (existsSync(repositories)) {
    if ((await realpath(repositories)) !== repositories)
      throw new Error("Untrusted repository directory");
    for (const dir of await readdir(repositories, { withFileTypes: true })) {
      if (dir.isDirectory() && idSchema.safeParse(dir.name).success)
        dirs.push(join(repositories, dir.name));
    }
  }
  const removed: string[] = [];
  for (const dir of dirs)
    removed.push(
      ...(await removeExpiredRepositoryWorktrees(
        root,
        workspace,
        dir,
        isRetained,
      )),
    );
  return removed;
}

async function removeExpiredRepositoryWorktrees(
  root: string,
  workspace: string,
  repoDir: string,
  isRetained: (id: string, path: string) => Promise<boolean>,
) {
  const bare = join(repoDir, "bare.git");
  const trees = join(repoDir, "worktrees");
  if (!existsSync(bare) || !existsSync(trees)) return [];
  const dirs =
    repoDir === workspace
      ? [root, workspace, bare, trees]
      : [root, workspace, dirname(repoDir), repoDir, bare, trees];
  for (const dir of dirs) {
    const stat = await lstat(dir);
    if (
      !stat.isDirectory() ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o022 ||
      (await realpath(dir)) !== dir
    )
      throw new Error("Untrusted worktree directory");
  }
  const removed: string[] = [];
  const cutoff = Date.now() - 30 * 86400_000;
  const registrations = await runGit(
    ["worktree", "list", "--porcelain", "-z"],
    { cwd: bare },
  );
  for (const entry of registrations.split("\0\0")) {
    const fields = entry.split("\0");
    if (
      !fields[0]?.startsWith("worktree ") ||
      fields.some((field) => /^(locked|prunable)(?: |$)/.test(field))
    )
      continue;
    const path = fields[0].slice("worktree ".length);
    const id = basename(path);
    if (
      dirname(path) !== trees ||
      !idSchema.safeParse(id).success ||
      activeHandles.has(id)
    )
      continue;
    if (await isRetained(id, path)) continue;
    const marker = join(path, ".git");
    const stat = await lstat(marker);
    if (
      !stat.isFile() ||
      stat.mtimeMs >= cutoff ||
      (await realpath(path)) !== path
    )
      continue;
    const admin = join(bare, "worktrees", id);
    if (
      (await readFile(marker, "utf8")).trimEnd() !== `gitdir: ${admin}` ||
      (await realpath(admin)) !== admin ||
      (await readFile(join(admin, "gitdir"), "utf8")).trimEnd() !== marker
    )
      continue;
    // A session store may still contain recoverable Pi history after the
    // owning row disappears. Leave both it and its working directory intact.
    const storage = join(workspace, "sessions", id);
    if (existsSync(storage) && (await readdir(storage)).length) continue;
    // Status intentionally ignores changes to assume-unchanged and
    // skip-worktree entries. Don't rely on a clean status in that case.
    const index = await runGit(["ls-files", "-v", "-z"], { cwd: path });
    if (index.split("\0").some((entry) => /^[a-zS] /.test(entry))) continue;
    if (
      await runGit(
        ["status", "--porcelain", "--untracked-files=all", "--ignored"],
        { cwd: path },
      )
    )
      continue;
    await runGit(["worktree", "remove", "--", path], { cwd: bare });
    removed.push(id);
  }
  return removed;
}

export async function captureWorktreeArchive(
  worktreePath: string,
  baseRevision: string,
) {
  return withWorkbenchFiles(worktreePath, () =>
    captureStableArchive(worktreePath, baseRevision),
  );
}

async function captureStableArchive(
  worktreePath: string,
  baseRevision: string,
) {
  if (!/^[a-f0-9]{40}$/.test(baseRevision))
    throw Error("Invalid base revision");
  const dir = await mkdtemp(join(dirname(worktreePath), ".capture-"));
  const base = join(dir, "base");
  const files = join(dir, "files");
  const options = {
    cwd: worktreePath,
    env: {
      PATH: process.env.PATH,
      GIT_INDEX_FILE: join(dir, "index"),
      GIT_NO_REPLACE_OBJECTS: "1",
    },
    encoding: "buffer" as const,
    maxBuffer: commandLimits.diffBytes,
    timeout: 60_000,
  };
  const archive = async (path: string) =>
    (
      await execFileAsync(
        "tar",
        ["--exclude=.git", "-czf", "-", "-C", path, "."],
        options,
      )
    ).stdout;
  try {
    await mkdir(base);
    await execFileAsync("git", ["read-tree", baseRevision], options);
    await execFileAsync(
      "git",
      ["checkout-index", "-a", `--prefix=${base}/`],
      options,
    );
    await cp(worktreePath, files, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path) => basename(path) !== ".git",
    });
    const repository = join(dir, "review.git");
    const git = async (cwd: string, ...args: string[]) =>
      (
        await execFileAsync(
          "git",
          [`--git-dir=${repository}`, `--work-tree=${cwd}`, ...args],
          {
            ...options,
            cwd,
            env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" },
            maxBuffer: 256 * 1024,
          },
        )
      ).stdout;
    const diff = await stageWorkbenchDiff(
      base,
      files,
      git,
      async (attributes) => {
        await mkdir(join(repository, "info"), { recursive: true });
        await writeFile(join(repository, "info", "attributes"), attributes);
      },
    );
    const stdout = await diff("--binary");
    const reviewDiff = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
    return {
      base: await archive(base),
      worktree: await archive(files),
      reviewDiff: reviewDiff || "(no diff)",
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function removeSessionWorktree(
  workspaceId: string,
  worktreePath: string,
  branch?: string | null,
): Promise<void> {
  const root = resolveWorktreeRoot();
  const workspace = join(root, workspaceId);
  const repoDir = dirname(dirname(worktreePath));
  const additional =
    dirname(repoDir) === join(workspace, "repositories") &&
    idSchema.safeParse(basename(repoDir)).success;
  const barePath = join(additional ? repoDir : workspace, "bare.git");
  if (existsSync(barePath)) {
    await runGit(["worktree", "remove", "--force", worktreePath], {
      cwd: barePath,
    }).catch(() => {});
    await runGit(["worktree", "prune"], { cwd: barePath }).catch(() => {});
    if (branch) {
      await runGit(["branch", "-D", branch], { cwd: barePath }).catch(() => {});
    }
  }
  if (existsSync(worktreePath)) {
    rmSync(worktreePath, { recursive: true, force: true });
  }
}

export function removeSessionStorage(storagePath: string): void {
  if (storagePath && existsSync(storagePath)) {
    rmSync(storagePath, { recursive: true, force: true });
  }
}

const DEFAULT_IDLE_HANDLE_TTL_MS = 10 * 60_000;
const IDLE_EVICTION_SWEEP_INTERVAL_MS = 60_000;

type ActiveHandleEntry = {
  catalogRevision?: string;
  handle?: InteractiveSessionHandle;
  stopExport?: () => Promise<void>;
  rawPromise: Promise<InteractiveSessionHandle>;
  wrappedPromise: Promise<InteractiveSessionHandle>;
  lastUsedAt: number;
  useSeq: number;
  activeSubscribers: number;
};

const activeHandles = new Map<string, ActiveHandleEntry>();
const closingHandles = new Map<string, Promise<void>>();
let evictionTimer: ReturnType<typeof setInterval> | null = null;

function ensureEvictionTimer(): void {
  if (evictionTimer) return;
  evictionTimer = setInterval(() => {
    void evictIdleInteractiveSessions();
  }, IDLE_EVICTION_SWEEP_INTERVAL_MS);
  evictionTimer.unref?.();
}

function maybeStopEvictionTimer(): void {
  if (activeHandles.size === 0 && evictionTimer) {
    clearInterval(evictionTimer);
    evictionTimer = null;
  }
}

function wrapManagedHandle(
  threadId: string,
  entry: ActiveHandleEntry,
  raw: InteractiveSessionHandle,
): InteractiveSessionHandle {
  const touch = () => {
    entry.lastUsedAt = Date.now();
    entry.useSeq += 1;
  };
  return {
    closed: raw.closed,
    ...(raw.tools ? { tools: raw.tools } : {}),
    conversation: raw.conversation,
    findSubmission(actorId, requestId) {
      touch();
      return raw.findSubmission(actorId, requestId);
    },
    respond(...args) {
      touch();
      return raw.respond(...args);
    },
    async signalChild(taskId, key) {
      touch();
      return raw.signalChild?.(taskId, key) ?? "not_found";
    },
    signalCommandResult(taskId, result) {
      touch();
      return raw.signalCommandResult(taskId, result);
    },
    submit(
      content,
      mode,
      actor,
      submittedImages,
      nextModel,
      submittedFiles,
      admit,
    ) {
      touch();
      return raw.submit(
        content,
        mode,
        actor,
        submittedImages,
        nextModel,
        submittedFiles,
        admit,
      );
    },
    getEntryImage(entryId, imageIndex) {
      touch();
      return raw.getEntryImage(entryId, imageIndex);
    },
    continue(actorId) {
      touch();
      return raw.continue(actorId);
    },
    compactAndContinue(instructions, actorId) {
      touch();
      return raw.compactAndContinue(instructions, actorId);
    },
    setModel(next) {
      touch();
      return raw.setModel(next);
    },
    getModel() {
      touch();
      return raw.getModel();
    },
    abort(actorUserId) {
      touch();
      return raw.abort(actorUserId);
    },
    compact(instructions) {
      touch();
      return raw.compact(instructions);
    },
    entries(options) {
      touch();
      return raw.entries(options);
    },
    reset(handoff) {
      touch();
      return raw.reset(handoff);
    },
    snapshot() {
      touch();
      return raw.snapshot();
    },
    async subscribe(onUpdate, options) {
      touch();
      entry.activeSubscribers += 1;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        entry.activeSubscribers = Math.max(0, entry.activeSubscribers - 1);
        touch();
      };
      try {
        const unsubscribe = await raw.subscribe(onUpdate, {
          ...options,
          onEnd: (end) => {
            release();
            options?.onEnd?.(end);
          },
        });
        return async () => {
          release();
          await unsubscribe();
        };
      } catch (err) {
        release();
        throw err;
      }
    },
    close() {
      return closeInteractiveSession(threadId);
    },
  };
}

function closeEntry(threadId: string, entry: ActiveHandleEntry): Promise<void> {
  const closing = (async () => {
    try {
      const handle = await entry.rawPromise;
      try {
        if (entry.stopExport) await entry.stopExport();
      } finally {
        await handle.close();
      }
    } catch {}
  })().finally(() => {
    if (closingHandles.get(threadId) === closing) {
      closingHandles.delete(threadId);
    }
  });
  closingHandles.set(threadId, closing);
  return closing;
}

export function createInteractiveReportLogger(
  log: { error(obj: Record<string, unknown>, msg: string): void },
  context: { workspaceId: string; threadId: string },
): (report: InteractiveSessionReport) => void {
  return (report) => {
    const fields: Record<string, unknown> = {
      workspaceId: context.workspaceId,
      threadId: context.threadId,
      reportKind: report.kind,
      err: report.error,
    };
    if ("task" in report && report.task) {
      fields.taskId = String(report.task.id);
      fields.taskKind = report.task.kind;
      fields.conversationId = String(report.task.conversationId);
    }
    if ("extension" in report && report.extension) {
      fields.extension = report.extension;
    }
    if ("reason" in report && report.reason) {
      fields.reason = report.reason;
    }
    if ("restarts" in report && typeof report.restarts === "number") {
      fields.restarts = report.restarts;
    }
    if ("conversationId" in report && report.conversationId) {
      fields.conversationId = String(report.conversationId);
    }
    if ("callback" in report && report.callback) {
      fields.callback = report.callback;
    }
    log.error(fields, "Workbench Pi Durable runtime report");
  };
}

export async function getOrOpenInteractiveSession(
  threadId: string,
  loader: () => Promise<
    Parameters<typeof openInteractivePiSession>[0] & {
      catalogRevision?: string;
      threadExport?: ThreadExportContext;
    }
  >,
): Promise<InteractiveSessionHandle> {
  const pendingClose = closingHandles.get(threadId);
  if (pendingClose) await pendingClose;

  const existing = activeHandles.get(threadId);
  if (existing) {
    existing.lastUsedAt = Date.now();
    existing.useSeq += 1;
    return existing.wrappedPromise;
  }

  let entry!: ActiveHandleEntry;
  const rawPromise = (async () => {
    const { threadExport, catalogRevision, ...config } = await loader();
    if (catalogRevision !== undefined) entry.catalogRevision = catalogRevision;
    const raw = await openInteractivePiSession(config).catch((error) => {
      config.closeEnvironment?.();
      throw error;
    });
    if (
      threadExport &&
      threadExport.workspaceId === process.env.AGENTSVIEW_WORKSPACE_ID
    ) {
      entry.stopExport = observeThreadExport(raw, threadExport, threadId);
    }
    return raw;
  })();
  const wrappedPromise = rawPromise.then((raw) => {
    entry.handle = raw;
    void raw.closed.then((end) => {
      if (end.kind === "failed" && activeHandles.get(threadId) === entry) {
        activeHandles.delete(threadId);
        maybeStopEvictionTimer();
        if (entry.stopExport) void closeEntry(threadId, entry);
      }
    });
    return wrapManagedHandle(threadId, entry, raw);
  });
  entry = {
    rawPromise,
    wrappedPromise,
    lastUsedAt: Date.now(),
    useSeq: 0,
    activeSubscribers: 0,
  };
  activeHandles.set(threadId, entry);
  ensureEvictionTimer();
  try {
    return await wrappedPromise;
  } catch (err) {
    if (activeHandles.get(threadId) === entry) {
      activeHandles.delete(threadId);
      maybeStopEvictionTimer();
    }
    throw err;
  }
}

export async function abortAndCloseInteractiveSession(
  threadId: string,
  actorId: string,
) {
  try {
    const handle = await getCachedInteractiveSession(threadId);
    if (handle) {
      try {
        await handle.abort(actorId);
      } catch {
        await handle.abort(actorId);
      }
    }
  } finally {
    await closeInteractiveSession(threadId);
  }
}

export async function closeInteractiveSession(threadId: string): Promise<void> {
  const existing = activeHandles.get(threadId);
  if (!existing) {
    const pendingClose = closingHandles.get(threadId);
    if (pendingClose) await pendingClose;
    return;
  }
  activeHandles.delete(threadId);
  maybeStopEvictionTimer();
  await closeEntry(threadId, existing);
}

export async function getCachedInteractiveSession(threadId: string) {
  const closing = closingHandles.get(threadId);
  if (closing) await closing;
  return activeHandles.get(threadId)?.wrappedPromise;
}

export function getActiveWorkbenchProfileId(threadId: string) {
  return activeHandles.get(threadId)?.handle?.getModel().agentProfileId;
}
export async function refreshInteractiveCatalog(
  threadId: string,
  revision: string,
) {
  const entry = activeHandles.get(threadId);
  if (!entry || entry.catalogRevision === revision) return;
  const handle = await entry.wrappedPromise;
  const view = await handle.snapshot();
  if (
    !view.busy &&
    !view.pendingQuestions.length &&
    activeHandles.get(threadId) === entry
  )
    await closeInteractiveSession(threadId);
}

export function getManagedWorkbenchThreadIds() {
  return Array.from(activeHandles.keys());
}

export async function evictIdleInteractiveSessions(
  options: { maxIdleMs?: number; now?: number } = {},
): Promise<string[]> {
  const maxIdleMs = options.maxIdleMs ?? DEFAULT_IDLE_HANDLE_TTL_MS;
  const now = options.now ?? Date.now();
  const evicted: string[] = [];

  for (const [threadId, entry] of activeHandles) {
    if (entry.activeSubscribers > 0) continue;
    if (now - entry.lastUsedAt < maxIdleMs) continue;
    const checkedUseSeq = entry.useSeq;
    let snap: InteractiveThreadView;
    try {
      const rawHandle = await entry.rawPromise;
      snap = await rawHandle.snapshot();
    } catch {
      continue;
    }
    if (activeHandles.get(threadId) !== entry) continue;
    if (entry.activeSubscribers > 0) continue;
    if (entry.useSeq !== checkedUseSeq) continue;
    if (
      snap.busy ||
      snap.compacting ||
      snap.pendingQuestions.length > 0 ||
      snap.queuedInputs > 0
    ) {
      entry.lastUsedAt = Math.max(entry.lastUsedAt, now);
      continue;
    }
    activeHandles.delete(threadId);
    maybeStopEvictionTimer();
    await closeEntry(threadId, entry);
    evicted.push(threadId);
  }

  return evicted;
}

export function getActiveInteractiveSessionCount(): number {
  return activeHandles.size;
}

type ThreadViewerConnection = {
  connectionId: string;
  user: { id: string; name: string; email: string };
  connectedAt: string;
  onPresence: (viewers: WorkbenchThreadViewer[]) => void;
};

const threadViewerConnections = new Map<
  string,
  Map<string, ThreadViewerConnection>
>();

function computeThreadViewers(
  connections: Map<string, ThreadViewerConnection> | undefined,
): WorkbenchThreadViewer[] {
  if (!connections || connections.size === 0) return [];
  const byUserId = new Map<string, WorkbenchThreadViewer>();
  for (const conn of connections.values()) {
    const existing = byUserId.get(conn.user.id);
    if (!existing) {
      byUserId.set(conn.user.id, {
        id: conn.user.id,
        name: conn.user.name,
        email: conn.user.email,
        connectedAt: conn.connectedAt,
      });
    } else if (conn.connectedAt < existing.connectedAt) {
      existing.connectedAt = conn.connectedAt;
    }
  }
  return Array.from(byUserId.values()).sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    return a.id.localeCompare(b.id);
  });
}

function broadcastThreadViewers(
  connections: Map<string, ThreadViewerConnection>,
  viewers: WorkbenchThreadViewer[],
): void {
  for (const conn of connections.values()) {
    try {
      conn.onPresence(viewers);
    } catch {}
  }
}

export function getThreadViewers(threadId: string): WorkbenchThreadViewer[] {
  return computeThreadViewers(threadViewerConnections.get(threadId));
}

export function registerThreadViewer(input: {
  threadId: string;
  user: { id: string; name: string; email: string };
  onPresence: (viewers: WorkbenchThreadViewer[]) => void;
}): () => void {
  let connections = threadViewerConnections.get(input.threadId);
  if (!connections) {
    connections = new Map();
    threadViewerConnections.set(input.threadId, connections);
  }
  const alreadyPresent = Array.from(connections.values()).some(
    (c) => c.user.id === input.user.id,
  );
  const connectionId = randomUUID();
  const entry: ThreadViewerConnection = {
    connectionId,
    user: {
      id: input.user.id,
      name: input.user.name,
      email: input.user.email,
    },
    connectedAt: new Date().toISOString(),
    onPresence: input.onPresence,
  };
  connections.set(connectionId, entry);

  const viewers = computeThreadViewers(connections);
  if (alreadyPresent) {
    try {
      entry.onPresence(viewers);
    } catch {}
  } else {
    broadcastThreadViewers(connections, viewers);
  }

  let unregistered = false;
  return () => {
    if (unregistered) return;
    unregistered = true;
    const current = threadViewerConnections.get(input.threadId);
    if (!current || !current.delete(connectionId)) return;
    if (current.size === 0) {
      threadViewerConnections.delete(input.threadId);
      return;
    }
    const stillPresent = Array.from(current.values()).some(
      (c) => c.user.id === input.user.id,
    );
    if (stillPresent) return;
    broadcastThreadViewers(current, computeThreadViewers(current));
  };
}

export async function readThreadLiveStatus(
  threadId: string,
  storagePath: string,
): Promise<{ busy: boolean; pendingQuestionCount: number }> {
  const existing = activeHandles.get(threadId);
  if (existing) {
    try {
      const handle = await existing.rawPromise;
      const snap = await handle.snapshot();
      return {
        busy: Boolean(snap.busy || snap.compacting),
        pendingQuestionCount: snap.pendingQuestions.length,
      };
    } catch {
      /* fall back to persisted storage */
    }
  }
  return {
    busy: false,
    pendingQuestionCount: (await readInteractivePendingQuestions(storagePath))
      .length,
  };
}

type ThreadExportContext = {
  workspaceId: string;
  worktreePath: string;
  loadTitle: () => Promise<string>;
  reportError: (error: unknown) => void;
};

type ThreadExport = ThreadExportContext & {
  threadId: string;
  revision: string;
  provider: string;
  model: string;
  view: InteractiveThreadView;
  handle: Pick<InteractiveSessionHandle, "entries">;
};

export function observeThreadExport(
  handle: Pick<InteractiveSessionHandle, "subscribe" | "entries" | "getModel">,
  context: ThreadExportContext,
  threadId: string,
) {
  let stopped = false;
  let pending: ThreadExport | undefined;
  let writing: Promise<void> | undefined;
  let retryWrite: NodeJS.Timeout | undefined;
  let retryWatch: NodeJS.Timeout | undefined;
  let unsubscribe: (() => Promise<void>) | undefined;
  let attaching: Promise<void>;

  async function drain() {
    while (pending) {
      const input = pending;
      pending = undefined;
      try {
        await withThreadExport(input.workspaceId, threadId, (path) =>
          writeThreadExport(path, input),
        );
      } catch (error) {
        context.reportError(error);
        pending ??= input;
        if (!stopped) {
          retryWrite = setTimeout(() => {
            retryWrite = undefined;
            startWrite();
          }, 5000).unref();
        }
        break;
      }
    }
  }
  function startWrite() {
    if (writing || retryWrite) return;
    writing = drain().finally(() => {
      writing = undefined;
      if (pending && !stopped && !retryWrite) startWrite();
    });
  }
  function reconnect() {
    if (stopped || retryWatch) return;
    retryWatch = setTimeout(() => {
      retryWatch = undefined;
      attaching = listen();
    }, 5000).unref();
  }
  async function listen() {
    try {
      unsubscribe = await handle.subscribe(
        (view, revision) => {
          if (revision === undefined) return;
          pending = {
            ...context,
            ...handle.getModel(),
            threadId,
            view,
            revision,
            handle,
          };
          startWrite();
        },
        {
          transcriptOnly: true,
          onEnd: reconnect,
          onError: context.reportError,
        },
      );
    } catch (error) {
      context.reportError(error);
      reconnect();
    }
  }
  attaching = listen();
  return async () => {
    stopped = true;
    clearTimeout(retryWatch);
    clearTimeout(retryWrite);
    await attaching;
    try {
      await unsubscribe?.();
    } finally {
      await writing;
      if (pending) await drain();
    }
  };
}

const exportWrites = new Map<string, Promise<void>>();

async function withThreadExport(
  workspaceId: string,
  threadId: string,
  write: (path: string) => Promise<void>,
) {
  const path = join(
    resolveWorktreeRoot(),
    "scoped-agentsview",
    workspaceId,
    `${threadId}.jsonl`,
  );
  const previous = exportWrites.get(path);
  const next = (previous ?? Promise.resolve())
    .catch(() => {})
    .then(() => write(path));
  exportWrites.set(path, next);
  try {
    await next;
  } finally {
    if (exportWrites.get(path) === next) exportWrites.delete(path);
  }
}

async function readExportHeader(path: string) {
  try {
    const parts: Buffer[] = [];
    for await (const chunk of createReadStream(path)) {
      const end = chunk.indexOf(10);
      if (end < 0) {
        parts.push(chunk);
        continue;
      }
      parts.push(chunk.subarray(0, end));
      const line = Buffer.concat(parts);
      const header = JSON.parse(line.toString("utf8")) as Record<
        string,
        unknown
      >;
      if (header?.type === "session")
        return { header, bodyOffset: line.length + 1 };
      break;
    }
  } catch (error) {
    if (
      !(error instanceof SyntaxError) &&
      (error as NodeJS.ErrnoException).code !== "ENOENT"
    )
      throw error;
  }
  return undefined;
}

async function updateExportTitle(
  path: string,
  existing: NonNullable<Awaited<ReturnType<typeof readExportHeader>>>,
  title: string,
) {
  if (existing.header.name === title) return;
  async function* content() {
    yield Buffer.from(
      `${JSON.stringify({ ...existing.header, name: title })}\n`,
    );
    yield* createReadStream(path, { start: existing.bodyOffset });
  }
  await replaceExport(path, content());
}

export async function refreshThreadExportTitle(
  workspaceId: string,
  threadId: string,
  loadTitle: () => Promise<string>,
) {
  if (workspaceId !== process.env.AGENTSVIEW_WORKSPACE_ID) return;
  await withThreadExport(workspaceId, threadId, async (path) => {
    const existing = await readExportHeader(path);
    if (existing) await updateExportTitle(path, existing, await loadTitle());
  });
}

async function writeThreadExport(
  path: string,
  input: ThreadExport,
): Promise<void> {
  const title = await input.loadTitle();
  const existing = await readExportHeader(path);
  if (existing && existing.header.concordJournalRevision === input.revision) {
    await updateExportTitle(path, existing, title);
    return;
  }
  const olderPages: InteractiveThreadView["items"][] = [];
  let cursor =
    input.view.hasEarlier && input.view.beforeEntryId
      ? input.view.beforeEntryId
      : null;
  while (cursor) {
    const page = await input.handle.entries({ before: cursor, limit: 200 });
    olderPages.push(page.items);
    if (
      !page.hasEarlier ||
      !page.beforeEntryId ||
      page.beforeEntryId === cursor
    ) {
      break;
    }
    cursor = page.beforeEntryId;
  }
  const seenIds = new Set<string>();
  const allItems: InteractiveThreadView["items"] = [];
  for (const batch of [...olderPages.reverse(), input.view.items]) {
    for (const item of batch) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      allItems.push(item);
    }
  }

  await mkdir(dirname(path), { recursive: true });
  const now = new Date().toISOString();
  const lines: string[] = [
    JSON.stringify({
      concordJournalRevision: input.revision,
      type: "session",
      version: 3,
      id: input.threadId,
      timestamp: allItems[0]?.timestamp ?? now,
      cwd: input.worktreePath,
      name: title,
    }),
    JSON.stringify({
      type: "model_change",
      id: `${input.threadId}-model`,
      timestamp: allItems[0]?.timestamp ?? now,
      provider: input.provider,
      modelId: input.model,
    }),
  ];
  let parentId: string | null = `${input.threadId}-model`;
  for (const item of allItems) {
    const ts = item.timestamp ?? now;
    if (item.kind === "user") {
      const imageNote =
        item.images && item.images.length > 0
          ? `[${item.images.length} ${item.images.length === 1 ? "image" : "images"} attached]`
          : "";
      const fileNote =
        item.attachments && item.attachments.length > 0
          ? `[${item.attachments.length} ${item.attachments.length === 1 ? "file" : "files"} attached]`
          : "";
      const userText = [item.text, imageNote, fileNote]
        .filter(Boolean)
        .join("\n");
      lines.push(
        JSON.stringify({
          type: "message",
          id: item.id,
          parentId,
          timestamp: ts,
          message: {
            role: "user",
            content: [{ type: "text", text: userText }],
          },
        }),
      );
    } else if (item.kind === "assistant") {
      lines.push(
        JSON.stringify({
          type: "message",
          id: item.id,
          parentId,
          timestamp: ts,
          message: {
            role: "assistant",
            provider: input.provider,
            model: input.model,
            content: [{ type: "text", text: item.text }],
          },
        }),
      );
    } else if (item.kind === "tool_call") {
      let parsedArgs: unknown = {};
      try {
        parsedArgs = JSON.parse(item.text);
      } catch {
        parsedArgs = { raw: item.text };
      }
      lines.push(
        JSON.stringify({
          type: "message",
          id: item.id,
          parentId,
          timestamp: ts,
          message: {
            role: "assistant",
            provider: input.provider,
            model: input.model,
            content: [
              {
                type: "toolCall",
                id: item.toolCallId ?? item.id,
                name: item.toolName ?? "tool",
                arguments: parsedArgs,
              },
            ],
          },
        }),
      );
    } else if (item.kind === "system") {
      lines.push(
        JSON.stringify({
          type: "custom_message",
          id: item.id,
          parentId,
          timestamp: ts,
          customType: "concord.context",
          content: item.text,
          display: true,
        }),
      );
    } else if (item.kind === "tool_result" || item.kind === "question") {
      lines.push(
        JSON.stringify({
          type: "message",
          id: item.id,
          parentId,
          timestamp: ts,
          message: {
            role: "toolResult",
            toolCallId: item.toolCallId ?? item.id,
            toolName: item.toolName ?? "tool",
            isError: Boolean(item.isError),
            content: [{ type: "text", text: item.text }],
          },
        }),
      );
    } else continue;
    parentId = item.id;
  }
  await replaceExport(path, `${lines.join("\n")}\n`);
}

async function replaceExport(
  path: string,
  content: string | AsyncIterable<Uint8Array>,
) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Mirrors a Concord analysis session (events + findings) into AgentsView's native Pi JSONL format so all Concord sessions appear in AgentsView. */
export function syncAnalysisSessionToAgentsView(input: {
  workspaceId: string;
  workspaceSlug?: string | undefined;
  sessionId: string;
  instruction: string;
  provider: string;
  model: string;
  createdAt: string;
  events: Array<{
    id: number;
    type: string;
    createdAt: string;
    payload: Record<string, unknown>;
  }>;
  findings: Array<{ id: string; title: string; summary: string }>;
}): boolean {
  try {
    const root = resolveWorktreeRoot();
    const dir = join(root, "scoped-agentsview", input.workspaceId);
    mkdirSync(dir, { recursive: true });
    const lines: string[] = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: input.sessionId,
        timestamp: input.createdAt,
        cwd: `/concord/${input.workspaceSlug || input.workspaceId}`,
        name:
          input.instruction.split(/\r?\n/)[0]?.slice(0, 120) ||
          "Analysis session",
      }),
      JSON.stringify({
        type: "model_change",
        id: `${input.sessionId}-model`,
        timestamp: input.createdAt,
        provider: input.provider,
        modelId: input.model,
      }),
      JSON.stringify({
        type: "message",
        id: `${input.sessionId}-user`,
        parentId: `${input.sessionId}-model`,
        timestamp: input.createdAt,
        message: {
          role: "user",
          content: [{ type: "text", text: input.instruction }],
        },
      }),
    ];
    let parentId = `${input.sessionId}-user`;
    for (const ev of input.events) {
      if (
        ev.type === "conversation" &&
        typeof ev.payload.message === "string" &&
        ev.payload.message.trim()
      ) {
        const msgId = `${input.sessionId}-ev-${ev.id}`;
        lines.push(
          JSON.stringify({
            type: "message",
            id: msgId,
            parentId,
            timestamp: ev.createdAt,
            message: {
              role: ev.payload.role === "user" ? "user" : "assistant",
              provider: input.provider,
              model: input.model,
              content: [{ type: "text", text: ev.payload.message }],
            },
          }),
        );
        parentId = msgId;
      }
    }
    if (input.findings.length > 0) {
      const findingsText = input.findings
        .map((f) => `## ${f.title}\n${f.summary}`)
        .join("\n\n");
      const findId = `${input.sessionId}-findings`;
      lines.push(
        JSON.stringify({
          type: "message",
          id: findId,
          parentId,
          timestamp:
            input.events[input.events.length - 1]?.createdAt ?? input.createdAt,
          message: {
            role: "assistant",
            provider: input.provider,
            model: input.model,
            content: [{ type: "text", text: findingsText }],
          },
        }),
      );
    }
    const path = join(dir, `${input.sessionId}.jsonl`);
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${lines.join("\n")}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
    return true;
  } catch {
    return false;
  }
}
