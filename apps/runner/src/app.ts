import { createHash, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { chmod, mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import Fastify from "fastify";
import { runnerCheckoutSchema, runnerRepositorySchema, runnerSnapshotSchema, type RepositoryCredential } from "@concord/contracts";

const exec = promisify(execFile);
const repositoryLocks = new Map<string, Promise<void>>();

export type RunnerAppOptions = {
  token: string;
  checkoutRoot: string;
  allowLocalRepositories?: boolean;
  logger?: boolean;
};

class RepositoryError extends Error {
  constructor(public code: "repository_unavailable" | "revision_not_found" | "snapshot_too_large" | "invalid_snapshot") {
    super(code);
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
    const status = error instanceof RepositoryError ? 422 : errorName === "ZodError" ? 400 : 500;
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
  return app;
}
