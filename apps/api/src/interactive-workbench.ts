import { execFile } from "node:child_process";
import { accessSync, constants, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { WorkbenchGuest, inspectWorkbenchCapture, type GuestIdentity } from "@concord/agents/workbench-guest";
import { commandLimits } from "@concord/contracts";
import { join } from "node:path";
import { promisify } from "node:util";
import { openInteractivePiSession, type InteractiveSessionHandle, type InteractiveThreadView } from "@concord/agents/interactive";

const execFileAsync = promisify(execFile);

type GuestThread = { worktreePath: string; baseRevision: string | null; guest: GuestIdentity | null };
const baseFile = (path: string) => `${path}.base.tar`;

export async function createThreadGuest(worktreePath: string, revision: string, image: string, forkFiles?: Buffer) {
  const temp = await mkdtemp(join(tmpdir(), "concord-pinned-"));
  try {
    await runGit(["init", "--quiet", "--template=", temp]);
    await runGit(["fetch", "--no-write-fetch-head", "--no-tags", "--depth=1", pathToFileURL(worktreePath).href, revision], { cwd: temp });
    await runGit(["update-ref", "HEAD", revision], { cwd: temp });
    await runGit(["read-tree", revision], { cwd: temp });
    // Review raw workspace bytes, including changes a repository's clean
    // filters, text conversions or working-tree encoding would normalize away.
    await mkdir(join(temp, ".git/info"), { recursive: true });
    await writeFile(join(temp, ".git/info/attributes"), "* -text -ident !eol !filter !working-tree-encoding !diff\n");
    const { stdout: base } = await execFileAsync("tar", ["-C", temp, "-cf", "-", ".git"], { encoding: "buffer", maxBuffer: commandLimits.diffBytes });
    await writeFile(baseFile(worktreePath), base, { mode: 0o600, flag: "wx" });
    const guest = await WorkbenchGuest.create(image);
    try {
      if (forkFiles) await guest.restore(forkFiles);
      else {
        await guest.restore(base);
        await guest.run(["git", "checkout-index", "--all"]);
        await guest.run(["rm", "-rf", ".git"]);
      }
      return guest.identity;
    } catch (error) { await guest.remove(); throw error; }
    finally { guest.connection.close(); }
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function frozenThreadInput(thread: GuestThread) {
  if (!thread.guest) throw Error("The thread has no isolated workspace");
  const guest = await WorkbenchGuest.reopen(thread.guest);
  try {
    const base = await readFile(baseFile(thread.worktreePath));
    const files = await guest.capture();
    const changes = await inspectWorkbenchCapture(thread.guest.image, base, files);
    return { ...changes, base, files };
  } finally { guest.connection.close(); }
}

function resolveWorktreeRoot(): string {
  const configured = process.env.CONCORD_WORKTREE_ROOT || "/var/lib/concord-worktrees";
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
  const encoded = Buffer.from(`${username}:${token}`, "utf8").toString("base64");
  return `AUTHORIZATION: basic ${encoded}`;
}

async function runGit(args: string[], opts: { cwd?: string; auth?: { username: string; token: string }; timeoutMs?: number } = {}): Promise<string> {
  const fullArgs = opts.auth
    ? ["-c", `http.extraheader=${authHeader(opts.auth.username, opts.auth.token)}`, ...args]
    : args;
  const { stdout } = await execFileAsync("git", fullArgs, {
    cwd: opts.cwd,
    timeout: opts.timeoutMs ?? 60_000,
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  return stdout;
}

export async function createSessionWorktree(input: {
  workspaceId: string;
  threadId: string;
  repoCloneUrl: string;
  baseBranch: string;
  pinnedRevision?: string | null;
  branch: string;
  username: string;
  token: string;
}): Promise<{ barePath: string; worktreePath: string; storagePath: string; baseRevision: string }> {
  const root = resolveWorktreeRoot();
  const wsDir = join(root, input.workspaceId);
  const barePath = join(wsDir, "bare.git");
  const worktreePath = join(wsDir, "worktrees", input.threadId);
  const storagePath = join(wsDir, "sessions", input.threadId);

  mkdirSync(join(wsDir, "worktrees"), { recursive: true });
  mkdirSync(storagePath, { recursive: true });

  const auth = { username: input.username, token: input.token };
  if (!existsSync(barePath)) {
    await runGit(["clone", "--bare", input.repoCloneUrl, barePath], { auth });
    // Ensure standard fetch refspec so origin/<branch> refs exist
    await runGit(["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"], { cwd: barePath });
  } else {
    await runGit(["remote", "set-url", "origin", input.repoCloneUrl], { cwd: barePath });
  }
  await runGit(["fetch", "origin", "--prune"], { cwd: barePath, auth });

  if (existsSync(worktreePath)) {
    throw new Error("Thread worktree already exists");
  }
  await runGit(["worktree", "prune"], { cwd: barePath }).catch(() => {});

  if (input.pinnedRevision && !/^[a-f0-9]{40}$/.test(input.pinnedRevision)) throw new Error("Invalid pinned application revision");
  const startRef = input.pinnedRevision ?? `refs/remotes/origin/${input.baseBranch}`;
  const baseRevision = (await runGit(["rev-parse", "--verify", "--end-of-options", `${startRef}^{commit}`], { cwd: barePath })).trim();
  await runGit(["worktree", "add", "-b", input.branch, worktreePath, baseRevision], { cwd: barePath });
  await runGit(["config", "user.name", "Concord Agent"], { cwd: worktreePath });
  await runGit(["config", "user.email", "agent@concord.local"], { cwd: worktreePath });

  return { barePath, worktreePath, storagePath, baseRevision };
}

export async function forkSessionWorktree(input: {
  workspaceId: string;
  parentWorktreePath: string;
  parentStoragePath: string;
  newThreadId: string;
  newBranch: string;
}): Promise<{ worktreePath: string; storagePath: string }> {
  const root = resolveWorktreeRoot();
  const wsDir = join(root, input.workspaceId);
  const barePath = join(wsDir, "bare.git");
  const worktreePath = join(wsDir, "worktrees", input.newThreadId);
  const storagePath = join(wsDir, "sessions", input.newThreadId);

  mkdirSync(join(wsDir, "worktrees"), { recursive: true });
  mkdirSync(storagePath, { recursive: true });

  const startRef = (await runGit(["rev-parse", "--verify", "HEAD^{commit}"], { cwd: input.parentWorktreePath })).trim();

  await runGit(["worktree", "add", "-b", input.newBranch, worktreePath, startRef], { cwd: barePath });
  await runGit(["config", "user.name", "Concord Agent"], { cwd: worktreePath });
  await runGit(["config", "user.email", "agent@concord.local"], { cwd: worktreePath });

  if (existsSync(input.parentStoragePath)) {
    cpSync(input.parentStoragePath, storagePath, { recursive: true, force: true });
  }
  return { worktreePath, storagePath };
}

export async function readWorktreeDiff(worktreePath: string, baseBranch: string, baseRevision?: string | null): Promise<{
  changedFiles: Array<{ status: string; path: string }>;
  diff: string;
  headSha: string | null;
}> {
  if (!existsSync(worktreePath)) {
    return { changedFiles: [], diff: "", headSha: null };
  }
  let headSha: string | null = null;
  try {
    headSha = (await runGit(["rev-parse", "HEAD"], { cwd: worktreePath })).trim() || null;
  } catch { /* empty repo */ }

  const statusOut = await runGit(["status", "--porcelain"], { cwd: worktreePath }).catch(() => "");
  const changedFiles: Array<{ status: string; path: string }> = [];
  const untrackedPaths: string[] = [];
  for (const line of statusOut.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2).trim() || "M";
    const filePath = line.slice(3).trim();
    if (filePath) {
      changedFiles.push({ status, path: filePath });
      if (status === "??") untrackedPaths.push(filePath);
    }
  }

  const base = baseRevision ?? `origin/${baseBranch}`;
  let baseDiff = "";
  try {
    baseDiff = await runGit(["diff", "--no-ext-diff", "--no-textconv", `${base}...HEAD`], { cwd: worktreePath });
  } catch { /* ignore if base ref missing */ }
  const workingDiff = await runGit(["diff", "--no-ext-diff", "--no-textconv", "HEAD"], { cwd: worktreePath }).catch(() => "");

  const untrackedBlocks: string[] = [];
  for (const rel of untrackedPaths.slice(0, 12)) {
    try {
      const file = await open(join(worktreePath, rel), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let content: string;
      try {
        if (!(await file.stat()).isFile()) continue;
        const bytes = Buffer.alloc(6000);
        const { bytesRead } = await file.read(bytes);
        content = bytes.toString("utf8", 0, bytesRead);
      } finally {
        await file.close();
      }
      const lines = content.split(/\r?\n/).map((l) => `+${l}`).join("\n");
      untrackedBlocks.push(`diff --git a/${rel} b/${rel}\nnew file\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${lines}`);
    } catch { /* ignore binary/unreadable */ }
  }

  // Also list files committed on branch vs origin/baseBranch
  if (changedFiles.length === 0) {
    const committedNames = await runGit(["diff", "--name-status", `${base}...HEAD`], { cwd: worktreePath }).catch(() => "");
    for (const line of committedNames.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 2) {
        changedFiles.push({ status: parts[0]!, path: parts.slice(1).join(" ") });
      }
    }
  }

  const combinedDiff = [baseDiff.trim(), workingDiff.trim(), ...untrackedBlocks].filter(Boolean).join("\n\n").slice(0, 60_000);
  return { changedFiles, diff: combinedDiff, headSha };
}

export async function commitAndPushWorktree(input: {
  worktreePath: string;
  branch: string;
  commitMessage: string;
  frozen?: { baseRevision: string; diff: string };
  username: string;
  token: string;
}): Promise<{ committed: boolean; headSha: string }> {
  if (input.frozen) {
    const cwd = input.worktreePath;
    const temp = await mkdtemp(join(tmpdir(), "concord-publish-"));
    try {
      const git = async (args: string[]) => (await execFileAsync("git", args, { cwd, env: { ...process.env, GIT_INDEX_FILE: join(temp, "index"), GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();
      await git(["read-tree", input.frozen.baseRevision]);
      if (input.frozen.diff) {
        const patch = join(temp, "changes");
        await writeFile(patch, input.frozen.diff);
        await git(["apply", "--binary", "--cached", patch]);
      }
      const tree = await git(["write-tree"]);
      const parent = await git(["rev-parse", "HEAD"]);
      const committed = tree !== await git(["rev-parse", `${parent}^{tree}`]);
      const headSha = committed ? await git(["commit-tree", tree, "-p", parent, "-m", input.commitMessage]) : parent;
      if (committed) await git(["update-ref", `refs/heads/${input.branch}`, headSha, parent]);
      await runGit(["push", "origin", `${headSha}:refs/heads/${input.branch}`], { cwd, auth: { username: input.username, token: input.token } });
      return { committed, headSha };
    } finally { await rm(temp, { recursive: true, force: true }); }
  }
  const statusOut = await runGit(["status", "--porcelain"], { cwd: input.worktreePath });
  let committed = false;
  if (statusOut.trim().length > 0) {
    await runGit(["add", "-A"], { cwd: input.worktreePath });
    await runGit(["commit", "-m", input.commitMessage], { cwd: input.worktreePath });
    committed = true;
  }
  await runGit(["push", "-u", "origin", `HEAD:${input.branch}`], {
    cwd: input.worktreePath,
    auth: { username: input.username, token: input.token },
  });
  const headSha = (await runGit(["rev-parse", "HEAD"], { cwd: input.worktreePath })).trim();
  return { committed, headSha };
}

export async function removeSessionWorktree(workspaceId: string, worktreePath: string): Promise<void> {
  const root = resolveWorktreeRoot();
  const barePath = join(root, workspaceId, "bare.git");
  if (existsSync(barePath)) {
    await runGit(["worktree", "remove", "--force", worktreePath], { cwd: barePath }).catch(() => {});
    await runGit(["worktree", "prune"], { cwd: barePath }).catch(() => {});
  }
  if (existsSync(worktreePath)) {
    rmSync(worktreePath, { recursive: true, force: true });
  }
  await rm(baseFile(worktreePath), { force: true });
}

const activeHandles = new Map<string, Promise<InteractiveSessionHandle>>();

export async function getOrOpenInteractiveSession(
  threadId: string,
  loader: () => Promise<Parameters<typeof openInteractivePiSession>[0]>,
): Promise<InteractiveSessionHandle> {
  const existing = activeHandles.get(threadId);
  if (existing) return existing;
  const opening = (async () => {
    const config = await loader();
    return openInteractivePiSession(config);
  })();
  activeHandles.set(threadId, opening);
  try {
    return await opening;
  } catch (err) {
    activeHandles.delete(threadId);
    throw err;
  }
}

export async function closeInteractiveSession(threadId: string): Promise<void> {
  const existing = activeHandles.get(threadId);
  if (!existing) return;
  activeHandles.delete(threadId);
  try {
    const handle = await existing;
    await handle.close();
  } catch { /* ignore */ }
}

/** Mirrors a Concord interactive thread into AgentsView's native Pi JSONL format under <worktreeRoot>/agentsview-pi/<workspaceId>/<threadId>.jsonl. */
export function syncThreadToAgentsView(input: {
  workspaceId: string;
  threadId: string;
  title: string;
  worktreePath: string;
  provider: string;
  model: string;
  view: InteractiveThreadView;
}): void {
  try {
    const root = resolveWorktreeRoot();
    const dir = join(root, "agentsview-pi", input.workspaceId);
    mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    const lines: string[] = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: input.threadId,
        timestamp: input.view.items[0]?.timestamp ?? now,
        cwd: input.worktreePath,
        name: input.title,
      }),
      JSON.stringify({
        type: "model_change",
        id: `${input.threadId}-model`,
        timestamp: input.view.items[0]?.timestamp ?? now,
        provider: input.provider,
        modelId: input.model,
      }),
    ];
    let parentId: string | null = `${input.threadId}-model`;
    for (const item of input.view.items) {
      const ts = item.timestamp ?? now;
      if (item.kind === "user") {
        lines.push(JSON.stringify({
          type: "message",
          id: item.id,
          parentId,
          timestamp: ts,
          message: { role: "user", content: [{ type: "text", text: item.text }] },
        }));
      } else if (item.kind === "assistant") {
        lines.push(JSON.stringify({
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
        }));
      } else if (item.kind === "tool_call") {
        let parsedArgs: unknown = {};
        try { parsedArgs = JSON.parse(item.text); } catch { parsedArgs = { raw: item.text }; }
        lines.push(JSON.stringify({
          type: "message",
          id: item.id,
          parentId,
          timestamp: ts,
          message: {
            role: "assistant",
            provider: input.provider,
            model: input.model,
            content: [{ type: "toolCall", id: item.toolCallId ?? item.id, name: item.toolName ?? "tool", arguments: parsedArgs }],
          },
        }));
      } else if (item.kind === "tool_result") {
        lines.push(JSON.stringify({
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
        }));
      }
      parentId = item.id;
    }
    writeFileSync(join(dir, `${input.threadId}.jsonl`), `${lines.join("\n")}\n`, "utf8");
  } catch { /* non-fatal */ }
}

/** Mirrors a Concord analysis session (events + findings) into AgentsView's native Pi JSONL format so all Concord sessions appear in AgentsView. */
export function syncAnalysisSessionToAgentsView(input: {
  workspaceId: string;
  workspaceSlug?: string;
  sessionId: string;
  instruction: string;
  provider: string;
  model: string;
  createdAt: string;
  events: Array<{ id: number; type: string; createdAt: string; payload: Record<string, unknown> }>;
  findings: Array<{ id: string; title: string; summary: string }>;
}): void {
  try {
    const root = resolveWorktreeRoot();
    const dir = join(root, "agentsview-pi", input.workspaceSlug || input.workspaceId);
    mkdirSync(dir, { recursive: true });
    const lines: string[] = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: input.sessionId,
        timestamp: input.createdAt,
        cwd: `/concord/${input.workspaceSlug || input.workspaceId}`,
        name: input.instruction.split(/\r?\n/)[0]?.slice(0, 120) || "Analysis session",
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
        message: { role: "user", content: [{ type: "text", text: input.instruction }] },
      }),
    ];
    let parentId = `${input.sessionId}-user`;
    for (const ev of input.events) {
      if (ev.type === "conversation" && typeof ev.payload.message === "string" && ev.payload.message.trim()) {
        const msgId = `${input.sessionId}-ev-${ev.id}`;
        lines.push(JSON.stringify({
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
        }));
        parentId = msgId;
      }
    }
    if (input.findings.length > 0) {
      const findingsText = input.findings.map((f) => `## ${f.title}\n${f.summary}`).join("\n\n");
      const findId = `${input.sessionId}-findings`;
      lines.push(JSON.stringify({
        type: "message",
        id: findId,
        parentId,
        timestamp: input.events[input.events.length - 1]?.createdAt ?? input.createdAt,
        message: {
          role: "assistant",
          provider: input.provider,
          model: input.model,
          content: [{ type: "text", text: findingsText }],
        },
      }));
    }
    writeFileSync(join(dir, `${input.sessionId}.jsonl`), `${lines.join("\n")}\n`, "utf8");
  } catch { /* non-fatal */ }
}
