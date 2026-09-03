import { createHash, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import Fastify from "fastify";
import { runnerCheckoutSchema, runnerDraftPreviewSchema, runnerDraftPublicationSchema, runnerRepositorySchema, runnerSnapshotSchema, type RepositoryCredential, type RunnerDraftPublication } from "@concord/contracts";

const exec = promisify(execFile);
const repositoryLocks = new Map<string, Promise<void>>();

export type RunnerAppOptions = {
  token: string;
  checkoutRoot: string;
  allowLocalRepositories?: boolean;
  logger?: boolean;
};

class RepositoryError extends Error {
  constructor(public code: "repository_unavailable" | "revision_not_found" | "snapshot_too_large" | "invalid_snapshot" | "stale_base" | "publication_conflict") {
    super(code);
  }
}

async function diffDraft(path: string, baseContent: string | null, content: string) {
  const directory = await mkdtemp(join(tmpdir(), "concord-draft-preview-"));
  try {
    await git(["init", "--initial-branch=preview", directory]);
    await git(["config", "user.email", "preview@concord.invalid"], { cwd: directory });
    await git(["config", "user.name", "Concord Preview"], { cwd: directory });
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true });
    if (baseContent !== null) {
      await writeFile(target, baseContent);
      await git(["add", path], { cwd: directory });
      await git(["commit", "-m", "base"], { cwd: directory });
    } else {
      await git(["commit", "--allow-empty", "-m", "base"], { cwd: directory });
    }
    await writeFile(target, content);
    if (baseContent === null) await git(["add", "--intent-to-add", path], { cwd: directory });
    try {
      return (await git(["diff", "--no-ext-diff", "--", path], { cwd: directory })).stdout;
    } catch (error) {
      const output = error as { stdout?: string };
      if (typeof output.stdout === "string") return output.stdout;
      throw error;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function writeRepositoryFile(root: string, path: string, content: string) {
  const parts = path.split("/");
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    try {
      const entry = await lstat(parent);
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw new RepositoryError("invalid_snapshot");
    } catch (error) {
      if (error instanceof RepositoryError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await mkdir(parent);
    }
  }
  const target = join(root, path);
  try {
    const entry = await lstat(target);
    if (!entry.isFile() || entry.isSymbolicLink()) throw new RepositoryError("invalid_snapshot");
  } catch (error) {
    if (error instanceof RepositoryError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await writeFile(target, content);
}

async function publishedBranch(mirror: string, input: RunnerDraftPublication, branch: string) {
  try {
    await git(["--git-dir", mirror, "fetch", "--force", input.url, `refs/heads/${branch}`], { credential: input.credential });
  } catch {
    return null;
  }
  const { stdout } = await git(["--git-dir", mirror, "rev-parse", "FETCH_HEAD"]);
  const revision = stdout.trim();
  const { stdout: parent } = await git(["--git-dir", mirror, "rev-parse", `${revision}^`]);
  const { stdout: message } = await git(["--git-dir", mirror, "show", "-s", "--format=%B", revision]);
  let content: string;
  try {
    content = (await git(["--git-dir", mirror, "show", `${revision}:${input.path}`])).stdout;
  } catch {
    throw new RepositoryError("publication_conflict");
  }
  if (parent.trim() !== input.revision || content !== input.content || !message.includes(`Concord-Operation: ${input.operationId}`)) throw new RepositoryError("publication_conflict");
  return { branch, revision, path: input.path, content };
}

async function publishDraft(root: string, input: RunnerDraftPublication) {
  const mirror = await ensureMirror(root, input.url);
  const branch = `concord/drafts/${input.draftId}`;
  const existing = await publishedBranch(mirror, input, branch);
  if (existing) return existing;
  let current: string;
  try {
    await git(["--git-dir", mirror, "fetch", "--force", input.url, input.ref], { credential: input.credential });
    current = (await git(["--git-dir", mirror, "rev-parse", "FETCH_HEAD"])).stdout.trim();
  } catch {
    throw new RepositoryError("repository_unavailable");
  }
  if (current !== input.revision) throw new RepositoryError("stale_base");

  const directory = await mkdtemp(join(tmpdir(), "concord-draft-publication-"));
  try {
    await git(["init", "--initial-branch", branch, directory]);
    await git(["fetch", mirror, input.revision], { cwd: directory });
    await git(["checkout", "-B", branch, input.revision], { cwd: directory });
    await git(["config", "user.name", input.authorName], { cwd: directory });
    await git(["config", "user.email", input.authorEmail], { cwd: directory });
    await writeRepositoryFile(directory, input.path, input.content);
    await git(["add", input.path], { cwd: directory });
    const environment = { ...gitEnvironment(input.credential), GIT_AUTHOR_DATE: input.authoredAt, GIT_COMMITTER_DATE: input.authoredAt };
    await exec("git", ["commit", "-m", `Publish context draft ${input.draftId}`, "-m", `Concord-Operation: ${input.operationId}`], { cwd: directory, env: environment, maxBuffer: 1024 * 1024 });
    const revision = (await git(["rev-parse", "HEAD"], { cwd: directory })).stdout.trim();
    try {
      await git(["push", input.url, `${revision}:refs/heads/${branch}`], { cwd: directory, credential: input.credential });
    } catch {
      const raced = await publishedBranch(mirror, input, branch);
      if (raced) return raced;
      throw new RepositoryError("publication_conflict");
    }
    await git(["--git-dir", mirror, "fetch", "--force", input.url, `refs/heads/${branch}`], { credential: input.credential });
    const result = await publishedBranch(mirror, input, branch);
    if (!result || result.revision !== revision) throw new RepositoryError("publication_conflict");
    return result;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function gitEnvironment(credential?: RepositoryCredential) {
  const environment = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  if (!credential) return environment;
  const authorization = credential.username
    ? `Basic ${Buffer.from(`${credential.username}:${credential.token}`).toString("base64")}`
    : `Bearer ${credential.token}`;
  return {
    ...environment,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: `Authorization: ${authorization}`,
  };
}

async function git(args: string[], options: { cwd?: string; credential?: RepositoryCredential } = {}) {
  return exec("git", args, { cwd: options.cwd, env: gitEnvironment(options.credential), maxBuffer: 1024 * 1024 });
}

async function withRepositoryLock<T>(url: string, operation: () => Promise<T>) {
  const previous = repositoryLocks.get(url) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolveCurrent) => { release = resolveCurrent; });
  const queued = previous.then(() => current);
  repositoryLocks.set(url, queued);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (repositoryLocks.get(url) === queued) repositoryLocks.delete(url);
  }
}

async function makeReadOnly(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await makeReadOnly(path);
      await chmod(path, 0o555);
    } else if (!entry.isSymbolicLink()) {
      await chmod(path, 0o444);
    }
  }
  await chmod(directory, 0o555);
}

function repositoryDirectory(root: string, url: string) {
  return join(root, "repositories", createHash("sha256").update(url).digest("hex"));
}

function validateRepositoryUrl(url: string, allowLocal: boolean) {
  const scheme = /^[a-z][a-z\d+.-]*:\/\//i.exec(url)?.[0].toLowerCase();
  if (scheme === "http://" || scheme === "https://" || scheme === "ssh://") return;
  if (!scheme && allowLocal && resolve(url) === url) return;
  throw new RepositoryError("repository_unavailable");
}

async function ensureMirror(root: string, url: string) {
  const mirror = repositoryDirectory(root, url);
  await mkdir(join(root, "repositories"), { recursive: true });
  try {
    await git(["--git-dir", mirror, "rev-parse", "--is-bare-repository"]);
  } catch {
    await git(["init", "--bare", mirror]);
  }
  return mirror;
}

async function resolveRevision(root: string, url: string, ref: string, credential?: RepositoryCredential) {
  const mirror = await ensureMirror(root, url);
  try {
    await git(["--git-dir", mirror, "fetch", "--force", url, ref], { credential });
    const { stdout: revisionOutput } = await git(["--git-dir", mirror, "rev-parse", "FETCH_HEAD"]);
    const revision = revisionOutput.trim();
    const { stdout: timestampOutput } = await git(["--git-dir", mirror, "show", "-s", "--format=%cI", revision]);
    return { revision, sourceTimestamp: new Date(timestampOutput.trim()).toISOString() };
  } catch {
    throw new RepositoryError("repository_unavailable");
  }
}

async function checkoutRevision(root: string, url: string, revision: string, credential?: RepositoryCredential) {
  const mirror = await ensureMirror(root, url);
  await ensureRevision(mirror, url, revision, credential);
  const checkoutId = crypto.randomUUID();
  const directory = join(root, "checkouts", checkoutId);
  await mkdir(join(root, "checkouts"), { recursive: true });
  try {
    await git(["init", directory]);
    await git(["fetch", "--depth=1", mirror, revision], { cwd: directory });
    await git(["checkout", "--detach", revision], { cwd: directory });
    const { stdout } = await git(["rev-parse", "HEAD"], { cwd: directory });
    if (stdout.trim() !== revision) throw new RepositoryError("revision_not_found");
    await makeReadOnly(directory);
    return { checkoutId, revision };
  } catch (error) {
    if (error instanceof RepositoryError) throw error;
    throw new RepositoryError("revision_not_found");
  }
}

async function ensureRevision(mirror: string, url: string, revision: string, credential?: RepositoryCredential) {
  try {
    await git(["--git-dir", mirror, "cat-file", "-e", `${revision}^{commit}`]);
    return;
  } catch {
    // Recorded commits may no longer be advertised by the configured ref, so try the commit and then all branches.
  }
  try {
    await git(["--git-dir", mirror, "fetch", "--force", url, revision], { credential });
    await git(["--git-dir", mirror, "cat-file", "-e", `${revision}^{commit}`]);
    return;
  } catch {
    // Some servers reject fetching a raw object ID.
  }
  try {
    await git(["--git-dir", mirror, "fetch", "--force", url, "+refs/heads/*:refs/remotes/source/*"], { credential });
    await git(["--git-dir", mirror, "cat-file", "-e", `${revision}^{commit}`]);
  } catch {
    throw new RepositoryError("revision_not_found");
  }
}

async function readContextSnapshot(root: string, url: string, revision: string, credential?: RepositoryCredential) {
  const mirror = await ensureMirror(root, url);
  await ensureRevision(mirror, url, revision, credential);
  const { stdout } = await git(["--git-dir", mirror, "ls-tree", "-r", "-z", revision, "--", "context"]);
  const entries = stdout.split("\0").filter(Boolean).flatMap((entry) => {
    const match = /^(\d+) blob ([0-9a-f]+)\t(.+)$/.exec(entry);
    return match && match[1] !== "120000" && match[3]!.endsWith(".md") ? [{ object: match[2]!, path: match[3]! }] : [];
  });
  if (entries.length > 500) throw new RepositoryError("snapshot_too_large");
  let totalBytes = 0;
  const files = [];
  for (const entry of entries) {
    const { stdout: content } = await git(["--git-dir", mirror, "cat-file", "blob", entry.object]);
    const bytes = Buffer.byteLength(content);
    totalBytes += bytes;
    if (bytes > 512 * 1024 || totalBytes > 8 * 1024 * 1024) throw new RepositoryError("snapshot_too_large");
    if (content.includes("\0")) throw new RepositoryError("invalid_snapshot");
    files.push({ path: entry.path, content });
  }
  return { revision, files };
}

export async function createRunnerApp(options: RunnerAppOptions) {
  if (options.token.length < 24) throw new Error("Runner token must contain at least 24 characters");
  const app = Fastify({ logger: options.logger ?? true });
  app.addHook("onRequest", async (request, reply) => {
    const authorization = request.headers.authorization;
    const supplied = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    const valid = supplied.length === options.token.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(options.token));
    if (!valid) return reply.code(401).send({ error: { code: "unauthorized", message: "Runner authentication failed", requestId: request.id } });
  });
  app.setErrorHandler((error, request, reply) => {
    const errorName = error instanceof Error ? error.name : "UnknownError";
    const code = error instanceof RepositoryError ? error.code : errorName === "ZodError" ? "invalid_request" : "internal_error";
    const status = error instanceof RepositoryError ? error.code === "stale_base" || error.code === "publication_conflict" ? 409 : 422 : errorName === "ZodError" ? 400 : 500;
    reply.code(status).send({ error: { code, message: code === "revision_not_found" ? "The recorded revision is unavailable" : code === "repository_unavailable" ? "Repository access could not be verified" : "The request could not be completed", requestId: request.id } });
  });
  app.get("/health", async () => ({ status: "ok", service: "runner" }));
  app.get("/capabilities", async () => ({ execution: false, repositories: true, isolation: "rootless-docker", reason: "Command execution begins in milestone 4" }));
  app.post("/repositories/resolve", async (request) => {
    const input = runnerRepositorySchema.parse(request.body);
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    return withRepositoryLock(input.url, () => resolveRevision(options.checkoutRoot, input.url, input.ref, input.credential));
  });
  app.post("/repositories/checkout", async (request, reply) => {
    const input = runnerCheckoutSchema.parse(request.body);
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    return reply.code(201).send(await withRepositoryLock(input.url, () => checkoutRevision(options.checkoutRoot, input.url, input.revision, input.credential)));
  });
  app.post("/repositories/snapshot", async (request) => {
    const input = runnerSnapshotSchema.parse(request.body);
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    return withRepositoryLock(input.url, () => readContextSnapshot(options.checkoutRoot, input.url, input.revision, input.credential));
  });
  app.post("/repositories/draft-preview", async (request) => {
    const input = runnerDraftPreviewSchema.parse(request.body);
    return { diff: await diffDraft(input.path, input.baseContent, input.content) };
  });
  app.post("/repositories/publish-draft", async (request, reply) => {
    const input = runnerDraftPublicationSchema.parse(request.body);
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    return reply.code(201).send(await withRepositoryLock(input.url, () => publishDraft(options.checkoutRoot, input)));
  });
  return app;
}
