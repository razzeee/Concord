import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, posix } from "node:path";
import type { FastifyInstance } from "fastify";
import {
  runnerImportRepositoryRequestSchema,
  runnerInspectRefsRequestSchema,
  runnerPublishBatchRequestSchema,
  type RepositoryCredential,
  type RunnerImportRepositoryRequest,
  type RunnerImportRepositoryResponse,
  type RunnerInspectRefsRequest,
  type RunnerInspectRefsResponse,
  type RunnerPublishBatchRequest,
  type RunnerPublishBatchResponse,
} from "@werkli/contracts";
import {
  assertSafeExternalUrl,
  getEnvAllowedPrivateHosts,
  ImportSecurityError,
} from "@werkli/git";

const IMPORT_TIMEOUT_MS = 600_000;
const GIT_SHORT_TIMEOUT_MS = 60_000;
const MAX_MIRROR_BYTES = 4 * 1024 * 1024 * 1024;
const MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const DISK_POLL_MS = 250;

export type ImportRunnerErrorCode =
  | "invalid_source_url"
  | "blocked_source_host"
  | "empty_source_repository"
  | "repository_not_empty"
  | "repository_unavailable"
  | "repository_push_failed"
  | "repository_import_failed"
  | "source_capacity_exhausted"
  | "import_timeout"
  | "stale_base"
  | "publication_preparation_failed"
  | "publication_conflict"
  | "invalid_snapshot";

export class ImportRunnerError extends Error {
  constructor(
    public readonly code: ImportRunnerErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "ImportRunnerError";
  }
}

function isLocalPath(url: string): boolean {
  return isAbsolute(url) && !url.includes("://");
}

function buildAuthHeader(
  credential: RepositoryCredential,
  defaultUsername?: string,
): string {
  if (/[\r\n\0]/.test(credential.token)) {
    throw new ImportRunnerError(
      "invalid_source_url",
      "Credential token contains invalid characters",
    );
  }
  const username = credential.username ?? defaultUsername;
  if (username !== undefined) {
    if (/[\r\n\0:]/.test(username)) {
      throw new ImportRunnerError(
        "invalid_source_url",
        "Credential username contains invalid characters",
      );
    }
    return `Authorization: Basic ${Buffer.from(`${username}:${credential.token}`).toString("base64")}`;
  }
  return `Authorization: Bearer ${credential.token}`;
}

interface HardenedGitOptions {
  cwd?: string;
  timeoutMs?: number;
  allowProtocols: string;
  scopedAuth?: {
    url: string;
    credential?: RepositoryCredential | undefined;
    defaultUsername?: string;
  };
  extraConfig?: Array<[string, string]>;
  monitorDir?: string;
  maxDirBytes?: number;
}

async function directoryUsageBytes(root: string): Promise<number> {
  let total = 0;
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      try {
        const st = await lstat(full);
        total += st.blocks ? st.blocks * 512 : st.size;
        if (st.isDirectory() && !st.isSymbolicLink()) {
          stack.push(full);
        }
      } catch {}
    }
  }
  return total;
}

async function assertMinimumFreeSpace(
  path: string,
  minBytes = MIN_FREE_BYTES,
): Promise<void> {
  let stats;
  try {
    stats = await statfs(path);
  } catch {
    throw new ImportRunnerError(
      "source_capacity_exhausted",
      "Could not verify free disk space on runner",
    );
  }
  const available = Number(stats.bavail) * Number(stats.bsize);
  if (!Number.isFinite(available) || available < minBytes) {
    throw new ImportRunnerError(
      "source_capacity_exhausted",
      "Insufficient free disk space on runner",
    );
  }
}

async function runHardenedGit(
  args: string[],
  options: HardenedGitOptions,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const configs: Array<[string, string]> = [
    ["core.hooksPath", "/dev/null"],
    ["credential.helper", ""],
    ["http.followRedirects", "false"],
    ["http.sslVerify", "true"],
    ["protocol.allow", "never"],
    ["fetch.uriprotocols", ""],
    ["transfer.bundleURI", "false"],
  ];
  for (const proto of options.allowProtocols.split(":").filter(Boolean)) {
    configs.push([`protocol.${proto}.allow`, "always"]);
  }
  if (options.scopedAuth?.credential && !isLocalPath(options.scopedAuth.url)) {
    const header = buildAuthHeader(
      options.scopedAuth.credential,
      options.scopedAuth.defaultUsername,
    );
    configs.push([`http.${options.scopedAuth.url}.extraHeader`, header]);
  }
  if (options.extraConfig) {
    configs.push(...options.extraConfig);
  }

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: tmpdir(),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: options.allowProtocols,
    GIT_CONFIG_COUNT: String(configs.length),
  };
  configs.forEach(([key, value], idx) => {
    env[`GIT_CONFIG_KEY_${idx}`] = key;
    env[`GIT_CONFIG_VALUE_${idx}`] = value;
  });

  const timeoutMs = options.timeoutMs ?? GIT_SHORT_TIMEOUT_MS;
  const stderrBuf = Buffer.alloc(MAX_STDERR_BYTES);
  let stderrLen = 0;
  const stdoutChunks: Buffer[] = [];
  let killedReason: ImportRunnerErrorCode | null = null;

  const child = spawn("git", args, {
    cwd: options.cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const terminateGroup = () => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
    setTimeout(() => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, 2_000).unref();
  };

  const timer = setTimeout(() => {
    killedReason = "import_timeout";
    terminateGroup();
  }, timeoutMs);
  timer.unref();

  let pollTimer: NodeJS.Timeout | undefined;
  if (options.monitorDir && options.maxDirBytes) {
    const dir = options.monitorDir;
    const cap = options.maxDirBytes;
    pollTimer = setInterval(async () => {
      const used = await directoryUsageBytes(dir);
      if (used > cap) {
        killedReason = "source_capacity_exhausted";
        terminateGroup();
      }
    }, DISK_POLL_MS);
    pollTimer.unref();
  }

  child.stdout.on("data", (chunk: Buffer) => {
    stdoutChunks.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    const remaining = MAX_STDERR_BYTES - stderrLen;
    if (remaining > 0) {
      const toCopy = Math.min(remaining, chunk.length);
      chunk.copy(stderrBuf, stderrLen, 0, toCopy);
      stderrLen += toCopy;
    }
  });

  try {
    const exitCode = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 1));
    });
    const stderrText = stderrBuf.subarray(0, stderrLen).toString("utf8");
    if (killedReason) {
      throw new ImportRunnerError(killedReason);
    }
    return {
      stdout: Buffer.concat(stdoutChunks).toString("utf8"),
      stderr: stderrText,
      exitCode,
    };
  } finally {
    clearTimeout(timer);
    if (pollTimer) clearInterval(pollTimer);
    stderrBuf.fill(0);
  }
}

async function validateExternalSource(
  sourceUrl: string,
  allowLocalRepositories: boolean,
): Promise<{ allowProtocols: string }> {
  if (allowLocalRepositories && isLocalPath(sourceUrl)) {
    return { allowProtocols: "file" };
  }
  try {
    await assertSafeExternalUrl(sourceUrl, {
      allowedPrivateHosts: getEnvAllowedPrivateHosts(),
      allowInsecureHttpForTests: allowLocalRepositories,
      allowLoopbackForTests: allowLocalRepositories,
    });
  } catch (error) {
    if (error instanceof ImportSecurityError) {
      throw new ImportRunnerError(error.code, error.message);
    }
    throw new ImportRunnerError("invalid_source_url");
  }
  const parsed = new URL(sourceUrl);
  return {
    allowProtocols: parsed.protocol === "http:" ? "http:https" : "https",
  };
}

function targetProtocols(
  targetUrl: string,
  allowLocalRepositories: boolean,
): string {
  if (allowLocalRepositories && isLocalPath(targetUrl)) return "file";
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === "http:") return "http:https";
    if (parsed.protocol === "https:") return "https";
  } catch {}
  throw new ImportRunnerError(
    "invalid_source_url",
    "Invalid target repository URL",
  );
}

function parseLsRemoteRefs(output: string): {
  branches: Array<{ name: string; revision: string }>;
  tags: Array<{ name: string; revision: string }>;
} {
  const branches: Array<{ name: string; revision: string }> = [];
  const tags: Array<{ name: string; revision: string }> = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [revision, ref] = trimmed.split(/\s+/);
    if (!revision || !ref || !/^[0-9a-f]{40,64}$/.test(revision)) continue;
    if (ref.startsWith("refs/heads/")) {
      branches.push({ name: ref.slice("refs/heads/".length), revision });
    } else if (ref.startsWith("refs/tags/") && !ref.endsWith("^{}")) {
      tags.push({ name: ref.slice("refs/tags/".length), revision });
    }
  }
  branches.sort((a, b) => a.name.localeCompare(b.name));
  tags.sort((a, b) => a.name.localeCompare(b.name));
  return { branches, tags };
}

function parseHeadSymref(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const match = /^ref:\s+refs\/heads\/([^\s]+)\s+HEAD$/.exec(line.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}

export async function inspectRepositoryRefs(
  input: RunnerInspectRefsRequest,
  allowLocalRepositories: boolean,
): Promise<RunnerInspectRefsResponse> {
  const allowProtocols = targetProtocols(input.url, allowLocalRepositories);
  const res = await runHardenedGit(
    ["ls-remote", "--heads", "--tags", input.url],
    {
      allowProtocols,
      scopedAuth: { url: input.url, credential: input.credential },
      timeoutMs: GIT_SHORT_TIMEOUT_MS,
    },
  );
  if (res.exitCode !== 0) {
    throw new ImportRunnerError("repository_unavailable");
  }
  return parseLsRemoteRefs(res.stdout);
}

export async function importExternalRepository(
  checkoutRoot: string,
  input: RunnerImportRepositoryRequest,
  allowLocalRepositories: boolean,
): Promise<RunnerImportRepositoryResponse> {
  const { allowProtocols: sourceProtocols } = await validateExternalSource(
    input.sourceUrl,
    allowLocalRepositories,
  );
  const destProtocols = targetProtocols(
    input.targetUrl,
    allowLocalRepositories,
  );

  const importsRoot = join(checkoutRoot, "imports");
  await mkdir(importsRoot, { recursive: true });
  await assertMinimumFreeSpace(importsRoot);

  const headProbe = await runHardenedGit(
    ["ls-remote", "--symref", input.sourceUrl, "HEAD"],
    {
      allowProtocols: sourceProtocols,
      scopedAuth: {
        url: input.sourceUrl,
        credential: input.sourceCredential,
        defaultUsername: "x-access-token",
      },
      timeoutMs: GIT_SHORT_TIMEOUT_MS,
    },
  );
  if (headProbe.exitCode !== 0) {
    throw new ImportRunnerError("repository_unavailable");
  }
  const symrefDefaultBranch = parseHeadSymref(headProbe.stdout);

  const refsProbe = await runHardenedGit(
    ["ls-remote", "--heads", input.sourceUrl],
    {
      allowProtocols: sourceProtocols,
      scopedAuth: {
        url: input.sourceUrl,
        credential: input.sourceCredential,
        defaultUsername: "x-access-token",
      },
      timeoutMs: GIT_SHORT_TIMEOUT_MS,
    },
  );
  if (refsProbe.exitCode !== 0) {
    throw new ImportRunnerError("repository_unavailable");
  }
  const sourceBranches = parseLsRemoteRefs(refsProbe.stdout).branches;
  if (sourceBranches.length === 0) {
    throw new ImportRunnerError("empty_source_repository");
  }

  const branchNames = sourceBranches.map((b) => b.name);
  const defaultBranch =
    (symrefDefaultBranch && branchNames.includes(symrefDefaultBranch)
      ? symrefDefaultBranch
      : null) ??
    (branchNames.includes("main") ? "main" : null) ??
    (branchNames.includes("master") ? "master" : null) ??
    branchNames[0]!;

  const bareDir = await mkdtemp(join(importsRoot, "mirror-"));
  try {
    const initRes = await runHardenedGit(["init", "--bare", bareDir], {
      allowProtocols: "file",
    });
    if (initRes.exitCode !== 0) {
      throw new ImportRunnerError("repository_import_failed");
    }

    const fetchRes = await runHardenedGit(
      [
        "--git-dir",
        bareDir,
        "fetch",
        "--no-recurse-submodules",
        "--prune",
        input.sourceUrl,
        "+refs/heads/*:refs/heads/*",
        "+refs/tags/*:refs/tags/*",
      ],
      {
        allowProtocols: sourceProtocols,
        scopedAuth: {
          url: input.sourceUrl,
          credential: input.sourceCredential,
          defaultUsername: "x-access-token",
        },
        timeoutMs: IMPORT_TIMEOUT_MS,
        monitorDir: bareDir,
        maxDirBytes: MAX_MIRROR_BYTES,
      },
    );
    if (fetchRes.exitCode !== 0) {
      throw new ImportRunnerError("repository_unavailable");
    }

    const revRes = await runHardenedGit(
      ["--git-dir", bareDir, "rev-parse", `refs/heads/${defaultBranch}`],
      { allowProtocols: "file" },
    );
    const revision = revRes.stdout.trim();
    if (revRes.exitCode !== 0 || !/^[0-9a-f]{40,64}$/.test(revision)) {
      throw new ImportRunnerError("repository_import_failed");
    }

    const tsRes = await runHardenedGit(
      ["--git-dir", bareDir, "show", "-s", "--format=%cI", revision],
      { allowProtocols: "file" },
    );
    const sourceTimestamp = tsRes.stdout.trim() || new Date().toISOString();

    const forEachRes = await runHardenedGit(
      [
        "--git-dir",
        bareDir,
        "for-each-ref",
        "--format=%(refname)",
        "refs/heads",
        "refs/tags",
      ],
      { allowProtocols: "file" },
    );
    const branches: string[] = [];
    const tags: string[] = [];
    for (const ref of forEachRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (ref.startsWith("refs/heads/"))
        branches.push(ref.slice("refs/heads/".length));
      else if (ref.startsWith("refs/tags/"))
        tags.push(ref.slice("refs/tags/".length));
    }

    const pushExtraConfig: Array<[string, string]> = [
      ["http.postBuffer", "524288000"],
    ];

    if (!input.replaceExisting && input.seedBranch && input.seedRevision) {
      if (branches.includes(input.seedBranch)) {
        const leasePush = await runHardenedGit(
          [
            "--git-dir",
            bareDir,
            "push",
            `--force-with-lease=refs/heads/${input.seedBranch}:${input.seedRevision}`,
            input.targetUrl,
            `refs/heads/${input.seedBranch}:refs/heads/${input.seedBranch}`,
          ],
          {
            allowProtocols: destProtocols,
            scopedAuth: {
              url: input.targetUrl,
              credential: input.targetCredential,
            },
            extraConfig: pushExtraConfig,
            timeoutMs: IMPORT_TIMEOUT_MS,
          },
        );
        if (leasePush.exitCode !== 0) {
          if (/stale info|rejected|non-fast-forward/i.test(leasePush.stderr)) {
            throw new ImportRunnerError("repository_not_empty");
          }
          throw new ImportRunnerError("repository_import_failed");
        }
      } else {
        const targetRefs = await inspectRepositoryRefs(
          { url: input.targetUrl, credential: input.targetCredential },
          allowLocalRepositories,
        );
        const seedRef = targetRefs.branches.find(
          (b) => b.name === input.seedBranch,
        );
        if (
          targetRefs.tags.length > 0 ||
          targetRefs.branches.length > 1 ||
          (seedRef && seedRef.revision !== input.seedRevision)
        ) {
          throw new ImportRunnerError("repository_not_empty");
        }
      }
    }

    const refspecs: string[] = [];
    if (branches.length > 0) refspecs.push("+refs/heads/*:refs/heads/*");
    if (tags.length > 0) refspecs.push("+refs/tags/*:refs/tags/*");

    if (refspecs.length > 0) {
      let pushRes;
      try {
        pushRes = await runHardenedGit(
          ["--git-dir", bareDir, "push", input.targetUrl, ...refspecs],
          {
            allowProtocols: destProtocols,
            scopedAuth: {
              url: input.targetUrl,
              credential: input.targetCredential,
            },
            extraConfig: pushExtraConfig,
            timeoutMs: IMPORT_TIMEOUT_MS,
          },
        );
      } catch {
        throw new ImportRunnerError("repository_push_failed");
      }
      if (pushRes.exitCode !== 0) {
        throw new ImportRunnerError("repository_push_failed");
      }
    }

    return {
      defaultBranch,
      revision,
      sourceTimestamp,
      branches,
      tags,
      branchCount: branches.length,
      tagCount: tags.length,
    };
  } finally {
    await rm(bareDir, { recursive: true, force: true });
  }
}

async function writeSafeFile(
  root: string,
  relPath: string,
  content: string,
): Promise<void> {
  const normalized = posix.normalize(relPath);
  if (
    normalized.startsWith("/") ||
    normalized.startsWith("..") ||
    normalized.includes("\0")
  ) {
    throw new ImportRunnerError("invalid_snapshot");
  }
  const parts = normalized.split("/");
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    try {
      const entry = await lstat(parent);
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        throw new ImportRunnerError("invalid_snapshot");
      }
    } catch (error) {
      if (error instanceof ImportRunnerError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await mkdir(parent);
    }
  }
  const target = join(root, normalized);
  try {
    const entry = await lstat(target);
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new ImportRunnerError("invalid_snapshot");
    }
  } catch (error) {
    if (error instanceof ImportRunnerError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await writeFile(target, content, "utf8");
}

export function operationTrailer(id: string) {
  return `Werkli-Operation: ${id}`;
}

export async function publishContextBatch(
  checkoutRoot: string,
  input: RunnerPublishBatchRequest,
  allowLocalRepositories: boolean,
): Promise<RunnerPublishBatchResponse> {
  let workDir: string | undefined;
  let pushing = false;
  try {
    const allowProtocols = targetProtocols(input.url, allowLocalRepositories);
    const targetRef = input.ref.startsWith("refs/heads/")
      ? input.ref
      : `refs/heads/${input.ref}`;
    const mirrorRoot = join(checkoutRoot, "repositories");
    await mkdir(mirrorRoot, { recursive: true });
    const mirror = join(
      mirrorRoot,
      createHash("sha256").update(input.url).digest("hex"),
    );
    try {
      await lstat(mirror);
    } catch {
      const init = await runHardenedGit(["init", "--bare", mirror], {
        allowProtocols: "file",
      });
      if (init.exitCode !== 0)
        throw new ImportRunnerError("publication_preparation_failed");
    }

    const fetchBase = await runHardenedGit(
      ["--git-dir", mirror, "fetch", "--force", input.url, targetRef],
      {
        allowProtocols,
        scopedAuth: { url: input.url, credential: input.credential },
      },
    );
    if (fetchBase.exitCode !== 0) {
      throw new ImportRunnerError("publication_preparation_failed");
    }
    const currentHead = (
      await runHardenedGit(["--git-dir", mirror, "rev-parse", "FETCH_HEAD"], {
        allowProtocols: "file",
      })
    ).stdout.trim();
    if (currentHead !== input.baseRevision) {
      throw new ImportRunnerError("stale_base");
    }

    workDir = await mkdtemp(join(tmpdir(), "werkli-batch-publish-"));
    const clone = await runHardenedGit(
      ["clone", "--no-checkout", mirror, workDir],
      {
        allowProtocols: "file",
      },
    );
    if (clone.exitCode !== 0)
      throw new ImportRunnerError("publication_preparation_failed");

    const checkout = await runHardenedGit(
      ["checkout", "--detach", input.baseRevision],
      {
        cwd: workDir,
        allowProtocols: "file",
      },
    );
    if (checkout.exitCode !== 0) throw new ImportRunnerError("stale_base");

    for (const file of input.files) {
      await writeSafeFile(workDir, file.path, file.content);
    }
    if (input.removeSkills?.length) {
      const removed = await runHardenedGit(
        ["--literal-pathspecs", "rm", "--", ...input.removeSkills],
        { cwd: workDir, allowProtocols: "file" },
      );
      if (removed.exitCode !== 0)
        throw new ImportRunnerError("publication_preparation_failed");
    }

    const add = await runHardenedGit(
      ["--literal-pathspecs", "add", "--", ...input.files.map((f) => f.path)],
      {
        cwd: workDir,
        allowProtocols: "file",
      },
    );
    if (add.exitCode !== 0) throw new ImportRunnerError("invalid_snapshot");

    const commitMessage = `${input.message}\n\n${operationTrailer(input.operationId)}`;
    const commit = await runHardenedGit(
      [
        "-c",
        `user.name=${input.authorName}`,
        "-c",
        `user.email=${input.authorEmail}`,
        "commit",
        "-m",
        commitMessage,
      ],
      {
        cwd: workDir,
        allowProtocols: "file",
      },
    );
    if (commit.exitCode !== 0) {
      throw new ImportRunnerError("publication_preparation_failed");
    }

    const revision = (
      await runHardenedGit(["rev-parse", "HEAD"], {
        cwd: workDir,
        allowProtocols: "file",
      })
    ).stdout.trim();

    pushing = true;
    if (input.advanceSource) {
      const pushDirect = await runHardenedGit(
        [
          "push",
          `--force-with-lease=${targetRef}:${input.baseRevision}`,
          input.url,
          `HEAD:${targetRef}`,
        ],
        {
          cwd: workDir,
          allowProtocols,
          scopedAuth: { url: input.url, credential: input.credential },
          extraConfig: [["http.postBuffer", "524288000"]],
          timeoutMs: IMPORT_TIMEOUT_MS,
        },
      );
      if (pushDirect.exitCode !== 0) {
        if (/stale info|rejected|non-fast-forward/i.test(pushDirect.stderr)) {
          throw new ImportRunnerError("stale_base");
        }
        throw new ImportRunnerError("repository_unavailable");
      }
      return {
        branch: input.ref,
        revision,
        filesWritten: input.files.length + (input.removeSkills?.length ?? 0),
      };
    }

    const pushBranch = await runHardenedGit(
      ["push", input.url, `HEAD:refs/heads/${input.branch}`],
      {
        cwd: workDir,
        allowProtocols,
        scopedAuth: { url: input.url, credential: input.credential },
        extraConfig: [["http.postBuffer", "524288000"]],
        timeoutMs: IMPORT_TIMEOUT_MS,
      },
    );
    if (pushBranch.exitCode !== 0) {
      throw new ImportRunnerError("publication_conflict");
    }

    return {
      branch: input.branch,
      revision,
      filesWritten: input.files.length + (input.removeSkills?.length ?? 0),
    };
  } catch (error) {
    if (pushing || error instanceof ImportRunnerError) throw error;
    throw new ImportRunnerError("publication_preparation_failed");
  } finally {
    if (workDir)
      await rm(workDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
  }
}

export function registerImportRoutes(
  app: FastifyInstance,
  checkoutRoot: string,
  allowLocalRepositories: boolean,
  withLock: <T>(key: string, fn: () => Promise<T>) => Promise<T>,
) {
  app.post("/repositories/inspect-refs", async (request) => {
    const input = runnerInspectRefsRequestSchema.parse(request.body);
    return withLock(input.url, () =>
      inspectRepositoryRefs(input, allowLocalRepositories),
    );
  });

  app.post("/repositories/import", async (request) => {
    const input = runnerImportRepositoryRequestSchema.parse(request.body);
    return withLock(input.targetUrl, () =>
      importExternalRepository(checkoutRoot, input, allowLocalRepositories),
    );
  });

  app.post("/repositories/publish-batch", async (request, reply) => {
    const input = runnerPublishBatchRequestSchema.parse(request.body);
    return reply
      .code(201)
      .send(
        await withLock(input.url, () =>
          publishContextBatch(checkoutRoot, input, allowLocalRepositories),
        ),
      );
  });
}
