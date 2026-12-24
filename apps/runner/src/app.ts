import { reportException } from "@werkli/reporting/node";
import { isDraftReviewBranch } from "@werkli/git";
import { storyHistoryChange } from "@werkli/context";
import { registerPreview } from "./preview.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import Fastify from "fastify";
import { executionDisabled } from "@werkli/commands/host-policy";
import {
  registerCommandRoutes,
  type CommandRunnerOptions,
} from "./commands.js";
import {
  ImportRunnerError,
  operationTrailer,
  registerImportRoutes,
} from "./import.js";
import {
  applicationRepositorySnapshotRequestSchema,
  runnerCheckoutSchema,
  runnerDraftPreviewSchema,
  runnerDraftPublicationSchema,
  runnerRepositorySchema,
  runnerSnapshotSchema,
  type ApplicationIndexCoverage,
  type ApplicationRepositorySnapshotFile,
  type RepositorySnapshotFile,
  type RepositoryCredential,
  type RunnerDraftPublication,
  repoSkillRoots,
  projectInstructionNames,
  isRepositoryGuidancePath,
  repositorySnapshotLimits,
  attachmentLimits,
  skillAdoptionPaths,
} from "@werkli/contracts";

const exec = promisify(execFile);
const repositoryLocks = new Map<string, Promise<void>>();

export type RunnerAppOptions = {
  token: string;
  checkoutRoot: string;
  allowLocalRepositories?: boolean;
  logger?: boolean;
  commands?: CommandRunnerOptions | undefined;
};

class RepositoryError extends Error {
  constructor(
    public code:
      | "repository_unavailable"
      | "revision_not_found"
      | "snapshot_too_large"
      | "invalid_snapshot"
      | "stale_base"
      | "publication_conflict",
  ) {
    super(code);
  }
}

async function diffDraft(
  path: string,
  baseContent: string | null,
  content: string,
) {
  const directory = await mkdtemp(join(tmpdir(), "werkli-draft-preview-"));
  try {
    await git(["init", "--initial-branch=preview", directory]);
    await git(["config", "user.email", "preview@werkli.invalid"], {
      cwd: directory,
    });
    await git(["config", "user.name", "Werkli Preview"], { cwd: directory });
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
    if (baseContent === null)
      await git(["add", "--intent-to-add", path], { cwd: directory });
    try {
      return (
        await git(["diff", "--no-ext-diff", "--", path], { cwd: directory })
      ).stdout;
    } catch (error) {
      const output = error as { stdout?: string };
      if (typeof output.stdout === "string") return output.stdout;
      throw error;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function writeRepositoryFile(
  root: string,
  path: string,
  content: string,
) {
  const parts = path.split("/");
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    try {
      const entry = await lstat(parent);
      if (!entry.isDirectory() || entry.isSymbolicLink())
        throw new RepositoryError("invalid_snapshot");
    } catch (error) {
      if (error instanceof RepositoryError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await mkdir(parent);
    }
  }
  const target = join(root, path);
  try {
    const entry = await lstat(target);
    if (!entry.isFile() || entry.isSymbolicLink())
      throw new RepositoryError("invalid_snapshot");
  } catch (error) {
    if (error instanceof RepositoryError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await writeFile(target, content);
}

async function publishedBranch(
  mirror: string,
  input: RunnerDraftPublication,
  branch: string,
) {
  try {
    await git(
      [
        "--git-dir",
        mirror,
        "fetch",
        "--force",
        input.url,
        `refs/heads/${branch}`,
      ],
      { credential: input.credential },
    );
  } catch {
    return null;
  }
  const { stdout } = await git([
    "--git-dir",
    mirror,
    "rev-parse",
    "FETCH_HEAD",
  ]);
  const revision = stdout.trim();
  const { stdout: parents } = await git([
    "--git-dir",
    mirror,
    "rev-list",
    "--parents",
    "-n",
    "1",
    revision,
  ]);
  const { stdout: message } = await git([
    "--git-dir",
    mirror,
    "show",
    "-s",
    "--format=%B",
    revision,
  ]);
  let content: string;
  try {
    content = (
      await git(["--git-dir", mirror, "show", `${revision}:${input.path}`])
    ).stdout;
  } catch {
    throw new RepositoryError("publication_conflict");
  }
  const changed = (
    await git([
      "--git-dir",
      mirror,
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      "-z",
      input.reviewTargetRevision ?? input.revision,
      revision,
    ])
  ).stdout;
  const baseEntry = (
    await git([
      "--git-dir",
      mirror,
      "ls-tree",
      input.reviewTargetRevision ?? input.revision,
      "--",
      input.path,
    ])
  ).stdout;
  const resultEntry = (
    await git(["--git-dir", mirror, "ls-tree", revision, "--", input.path])
  ).stdout;
  const expectedMode = baseEntry ? baseEntry.split(" ", 1)[0] : "100644";
  if (
    parents.trim() !==
      [revision, input.revision, input.reviewTargetRevision]
        .filter(Boolean)
        .join(" ") ||
    (changed !== `${input.path}\0` &&
      !(input.reviewTargetRevision && changed === "")) ||
    !["100644", "100755"].includes(expectedMode!) ||
    !resultEntry.startsWith(`${expectedMode} blob `) ||
    content !== input.content ||
    !message
      .split("\n")
      .some(
        (line) =>
          line === operationTrailer(input.operationId) ||
          line === `Concord-Operation: ${input.operationId}`,
      )
  )
    throw new RepositoryError("publication_conflict");
  return { branch, revision, path: input.path, content };
}

async function publishDraft(root: string, input: RunnerDraftPublication) {
  if (
    input.reviewTargetRevision &&
    (!input.advanceSource || !isDraftReviewBranch(input.ref))
  )
    throw new RepositoryError("publication_conflict");
  const mirror = await ensureMirror(root, input.url);
  const suffix = `drafts/${input.draftId}-${input.operationId}`;
  const branch = `werkli/${suffix}`;
  async function finish(result: {
    branch: string;
    revision: string;
    path: string;
    content: string;
  }) {
    if (!input.advanceSource) return result;
    const target = input.ref.startsWith("refs/heads/")
      ? input.ref
      : `refs/heads/${input.ref}`;
    try {
      await git(["check-ref-format", target]);
      await git(["--git-dir", mirror, "fetch", "--force", input.url, target], {
        credential: input.credential,
      });
      const current = (
        await git(["--git-dir", mirror, "rev-parse", "FETCH_HEAD"])
      ).stdout.trim();
      if (current !== result.revision) {
        if (current !== input.revision) throw new RepositoryError("stale_base");
        try {
          await git(
            [
              "--git-dir",
              mirror,
              "push",
              `--force-with-lease=${target}:${input.revision}`,
              input.url,
              `${result.revision}:${target}`,
            ],
            { credential: input.credential },
          );
        } catch {
          throw new RepositoryError("stale_base");
        }
      }
      await git(["--git-dir", mirror, "fetch", "--force", input.url, target], {
        credential: input.credential,
      });
      const accepted = (
        await git(["--git-dir", mirror, "rev-parse", "FETCH_HEAD"])
      ).stdout.trim();
      const content = (
        await git(["--git-dir", mirror, "show", `${accepted}:${input.path}`])
      ).stdout;
      if (accepted !== result.revision || content !== input.content)
        throw new RepositoryError("stale_base");
      return result;
    } catch (error) {
      if (error instanceof RepositoryError) throw error;
      throw new RepositoryError("publication_conflict");
    }
  }
  const candidates = [branch, `concord/${suffix}`];
  const refs = await git(
    [
      "ls-remote",
      "--heads",
      input.url,
      ...candidates.map((name) => `refs/heads/${name}`),
    ],
    { credential: input.credential },
  ).catch(() => {
    throw new RepositoryError("repository_unavailable");
  });
  const matches = candidates.filter((name) =>
    refs.stdout.includes(`\trefs/heads/${name}\n`),
  );
  if (matches.length > 1) throw new RepositoryError("publication_conflict");
  if (matches[0]) {
    const existing = await publishedBranch(mirror, input, matches[0]);
    if (!existing) throw new RepositoryError("publication_conflict");
    return finish(existing);
  }
  let current: string;
  try {
    await git(["--git-dir", mirror, "fetch", "--force", input.url, input.ref], {
      credential: input.credential,
    });
    current = (
      await git(["--git-dir", mirror, "rev-parse", "FETCH_HEAD"])
    ).stdout.trim();
  } catch {
    throw new RepositoryError("repository_unavailable");
  }
  if (current !== input.revision) throw new RepositoryError("stale_base");

  const directory = await mkdtemp(join(tmpdir(), "werkli-draft-publication-"));
  try {
    await git(["init", "--initial-branch", branch, directory]);
    await git(["fetch", mirror, input.revision], { cwd: directory });
    await git(["checkout", "-B", branch, input.revision], { cwd: directory });
    if (input.reviewTargetRevision) {
      await git(["fetch", input.url, input.reviewTargetRevision], {
        cwd: directory,
        credential: input.credential,
      });
      await git(["read-tree", "--reset", "-u", input.reviewTargetRevision], {
        cwd: directory,
      });
    }
    await git(["config", "user.name", input.authorName], { cwd: directory });
    await git(["config", "user.email", input.authorEmail], { cwd: directory });
    await writeRepositoryFile(directory, input.path, input.content);
    await git(["add", input.path], { cwd: directory });
    const environment = {
      ...gitEnvironment(input.credential),
      GIT_AUTHOR_DATE: input.authoredAt,
      GIT_COMMITTER_DATE: input.authoredAt,
    };
    const message = [
      "-m",
      `Publish context draft ${input.draftId}`,
      "-m",
      operationTrailer(input.operationId),
    ];
    const commitOptions = {
      cwd: directory,
      env: environment,
      maxBuffer: 1024 * 1024,
    };
    let revision: string;
    if (input.reviewTargetRevision) {
      const tree = (
        await git(["write-tree"], { cwd: directory })
      ).stdout.trim();
      revision = (
        await exec(
          "git",
          [
            "commit-tree",
            tree,
            "-p",
            input.revision,
            "-p",
            input.reviewTargetRevision,
            ...message,
          ],
          commitOptions,
        )
      ).stdout.trim();
    } else {
      await exec("git", ["commit", ...message], commitOptions);
      revision = (
        await git(["rev-parse", "HEAD"], { cwd: directory })
      ).stdout.trim();
    }
    try {
      await git(["push", input.url, `${revision}:refs/heads/${branch}`], {
        cwd: directory,
        credential: input.credential,
      });
    } catch {
      const raced = await publishedBranch(mirror, input, branch);
      if (raced) return finish(raced);
      throw new RepositoryError("publication_conflict");
    }
    await git(
      [
        "--git-dir",
        mirror,
        "fetch",
        "--force",
        input.url,
        `refs/heads/${branch}`,
      ],
      { credential: input.credential },
    );
    const result = await publishedBranch(mirror, input, branch);
    if (!result || result.revision !== revision)
      throw new RepositoryError("publication_conflict");
    return finish(result);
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

async function git(
  args: string[],
  options: {
    cwd?: string;
    credential?: RepositoryCredential | undefined;
    maxBuffer?: number;
  } = {},
) {
  return exec("git", args, {
    cwd: options.cwd,
    env: gitEnvironment(options.credential),
    maxBuffer: options.maxBuffer ?? 1024 * 1024,
  });
}

async function withRepositoryLock<T>(url: string, operation: () => Promise<T>) {
  const previous = repositoryLocks.get(url) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolveCurrent) => {
    release = resolveCurrent;
  });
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
  return join(
    root,
    "repositories",
    createHash("sha256").update(url).digest("hex"),
  );
}

function applicationRepositoryDirectory(
  root: string,
  isolationKey: string,
  url: string,
) {
  return join(
    root,
    "application-repositories",
    createHash("sha256")
      .update(isolationKey)
      .update("\0")
      .update(url)
      .digest("hex"),
  );
}

function validateRepositoryUrl(url: string, allowLocal: boolean) {
  const scheme = /^[a-z][a-z\d+.-]*:\/\//i.exec(url)?.[0].toLowerCase();
  if (scheme === "http://" || scheme === "https://" || scheme === "ssh://")
    return;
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

async function ensureApplicationMirror(
  root: string,
  isolationKey: string,
  url: string,
) {
  const mirror = applicationRepositoryDirectory(root, isolationKey, url);
  await mkdir(join(root, "application-repositories"), { recursive: true });
  try {
    await git(["--git-dir", mirror, "rev-parse", "--is-bare-repository"]);
  } catch {
    await git(["init", "--bare", mirror]);
  }
  return mirror;
}

async function resolveRevision(
  root: string,
  url: string,
  ref: string,
  credential?: RepositoryCredential,
) {
  const mirror = await ensureMirror(root, url);
  try {
    await git(["--git-dir", mirror, "fetch", "--force", url, ref], {
      credential,
    });
    const { stdout: revisionOutput } = await git([
      "--git-dir",
      mirror,
      "rev-parse",
      "FETCH_HEAD",
    ]);
    const revision = revisionOutput.trim();
    const { stdout: timestampOutput } = await git([
      "--git-dir",
      mirror,
      "show",
      "-s",
      "--format=%cI",
      revision,
    ]);
    return {
      revision,
      sourceTimestamp: new Date(timestampOutput.trim()).toISOString(),
    };
  } catch {
    throw new RepositoryError("repository_unavailable");
  }
}

async function checkoutRevision(
  root: string,
  url: string,
  revision: string,
  credential?: RepositoryCredential,
) {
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
    if (stdout.trim() !== revision)
      throw new RepositoryError("revision_not_found");
    await makeReadOnly(directory);
    return { checkoutId, revision };
  } catch (error) {
    if (error instanceof RepositoryError) throw error;
    throw new RepositoryError("revision_not_found");
  }
}

async function ensureRevision(
  mirror: string,
  url: string,
  revision: string,
  credential?: RepositoryCredential,
) {
  try {
    await git(["--git-dir", mirror, "cat-file", "-e", `${revision}^{commit}`]);
    return;
  } catch {
    // Recorded commits may no longer be advertised by the configured ref, so try the commit and then all branches.
  }
  try {
    await git(["--git-dir", mirror, "fetch", "--force", url, revision], {
      credential,
    });
    await git(["--git-dir", mirror, "cat-file", "-e", `${revision}^{commit}`]);
    return;
  } catch {
    // Some servers reject fetching a raw object ID.
  }
  try {
    await git(
      [
        "--git-dir",
        mirror,
        "fetch",
        "--force",
        url,
        "+refs/heads/*:refs/remotes/source/*",
      ],
      { credential },
    );
    await git(["--git-dir", mirror, "cat-file", "-e", `${revision}^{commit}`]);
  } catch {
    throw new RepositoryError("revision_not_found");
  }
}

type StoryVersion = { revision: string; object: string; renamed: boolean };

async function readStoryHistory(
  mirror: string,
  versions: Map<string, StoryVersion[]>,
) {
  const ids = [...versions.values()].flatMap((history) =>
    history.map((version) => version.object),
  );
  const blobs = new Map<string, string>();
  if (!ids.length) return blobs;
  const batch = async (option: string, objects: string[]) => {
    const result = exec("git", ["--git-dir", mirror, "cat-file", option], {
      env: gitEnvironment(),
      encoding: "buffer",
      maxBuffer: repositorySnapshotLimits.maxTotalBytes + objects.length * 96,
    });
    const [response] = await Promise.all([
      result,
      pipeline([objects.join("\n") + "\n"], result.child.stdin!),
    ]);
    return response.stdout;
  };
  const sizes = (await batch("--batch-check", ids))
    .toString()
    .trim()
    .split("\n");
  let remaining: number = repositorySnapshotLimits.maxTotalBytes;
  const selected = ids.filter((id, index) => {
    const [object, type, size] = sizes[index]!.split(" ");
    const bytes = Number(size);
    if (
      object !== id ||
      type !== "blob" ||
      !Number.isSafeInteger(bytes) ||
      bytes > Math.min(remaining, repositorySnapshotLimits.maxFileBytes)
    )
      return false;
    remaining -= bytes;
    return true;
  });
  if (!selected.length) return blobs;
  const data = await batch("--batch", selected);
  let offset = 0;
  for (const id of selected) {
    const end = data.indexOf(10, offset);
    const [object, type, size] = data.toString("ascii", offset, end).split(" ");
    if (object !== id || type !== "blob") break;
    offset = end + 1 + Number(size);
    blobs.set(id, data.toString("utf8", end + 1, offset));
    offset++;
  }
  return blobs;
}

async function readStoryDates(
  mirror: string,
  revision: string,
  paths: Set<string>,
) {
  const child = spawn(
    "git",
    [
      "--git-dir",
      mirror,
      "log",
      "--first-parent",
      "--find-renames=100%",
      "--format=%ct:%H",
      "--raw",
      "--no-abbrev",
      "-z",
      "--diff-filter=AMTR",
      revision,
      "--",
      "context/product/stories/",
    ],
    { env: gitEnvironment(), stdio: ["ignore", "pipe", "ignore"] },
  );
  const closed = once(child, "close");
  const dates = new Map<
    string,
    { createdAt: string; updatedAt: string; storyRevision: string }
  >();
  const updated = new Map<
    string,
    { updatedAt: string; storyRevision: string }
  >();
  const versions = new Map<string, StoryVersion[]>();
  const tracked = new Map([...paths].map((path) => [path, path]));
  const typeChanges = new Set<string>();
  const renamed = new Set<string>();
  let oldPath: string | undefined;
  let timestamp = "";
  let storyRevision = "";
  let status = "";
  let remainder = "";
  try {
    for await (const chunk of child.stdout.setEncoding("utf8")) {
      const fields = (remainder + chunk).split("\0");
      remainder = fields.pop()!;
      for (const field of fields) {
        if (!status) {
          const value = field.trim();
          const commit = /^(\d+):([0-9a-f]{40,64})$/.exec(value);
          if (commit) {
            timestamp = new Date(Number(commit[1]) * 1000).toISOString();
            storyRevision = commit[2]!;
          } else status = value;
          continue;
        }
        const [, , , object, change] = status.split(" ");
        if (change === "R100" && !oldPath) {
          oldPath = field;
          continue;
        }
        const path = tracked.get(field);
        if (path) {
          if (!updated.has(path)) {
            updated.set(path, { updatedAt: timestamp, storyRevision });
            versions.set(path, []);
          } else if (
            !typeChanges.has(path) &&
            object &&
            versions.get(path)!.length <
              repositorySnapshotLimits.maxPriorStoryVersions
          )
            versions.get(path)!.push({
              revision: storyRevision,
              object,
              renamed: renamed.delete(path),
            });
          if ((change === "A" || oldPath) && !dates.has(path))
            dates.set(path, {
              createdAt: timestamp,
              ...updated.get(path)!,
            });
          if (change === "A" || oldPath) tracked.delete(field);
          if (oldPath) {
            tracked.set(oldPath, path);
            renamed.add(path);
          }
          if (change === "T") typeChanges.add(path);
        }
        oldPath = undefined;
        status = "";
      }
    }
  } finally {
    if (!child.stdout.readableEnded) child.kill();
  }
  const [code] = await closed;
  if (code !== 0) throw new RepositoryError("repository_unavailable");
  const blobs = await readStoryHistory(mirror, versions).catch(
    () => new Map<string, string>(),
  );
  return {
    dates,
    decisions(path: string, content: string) {
      let storyDecisionRevision: string | undefined;
      let storyStatusRevision: string | undefined;
      let storyReviewStatusRevision: string | undefined;
      const storyAssignmentHistory: NonNullable<
        RepositorySnapshotFile["storyAssignmentHistory"]
      > = [];
      let scopeChanged = false;
      let assignment = false;
      let statusChanged = false;
      for (const version of versions.get(path) ?? []) {
        const previous = blobs.get(version.object);
        if (previous === undefined || previous.includes("\0")) break;
        let added: string[] = [];
        let removed: string[] | undefined;
        try {
          if (version.renamed) {
            if (previous !== content) break;
          } else {
            const change = storyHistoryChange(previous, content);
            if (!change) break;
            added = change.added;
            removed = change.removed;
            if (change.kind === "status") statusChanged = true;
            if (change.kind === "assignment") assignment = true;
            if (change.kind === "scope") scopeChanged = true;
          }
        } catch {
          break;
        }
        storyAssignmentHistory.push({
          revision: version.revision,
          added,
          ...(removed?.length && { removed }),
        });
        content = previous;
        if (statusChanged) continue;
        if (scopeChanged) storyReviewStatusRevision = version.revision;
        else if (assignment) storyStatusRevision = version.revision;
        else storyDecisionRevision = version.revision;
      }
      return {
        ...(storyAssignmentHistory.length && {
          storyAssignmentHistory,
        }),
        storyDecisionRevision,
        storyStatusRevision,
        storyReviewStatusRevision,
      };
    },
  };
}

async function matchingFirstParents(
  mirror: string,
  revision: string,
  candidates: string[],
) {
  const wanted = new Set(candidates);
  const found: string[] = [];
  const child = spawn(
    "git",
    ["--git-dir", mirror, "rev-list", "--first-parent", "--skip=1", revision],
    { env: gitEnvironment(), stdio: ["ignore", "pipe", "ignore"] },
  );
  const closed = once(child, "close");
  for await (const sha of createInterface({ input: child.stdout })) {
    if (wanted.delete(sha)) found.push(sha);
    if (!wanted.size) {
      child.kill();
      break;
    }
  }
  const [code] = await closed;
  if (code !== 0 && wanted.size)
    throw new RepositoryError("repository_unavailable");
  return found;
}

async function readContextSnapshot(
  root: string,
  url: string,
  revision: string,
  credential?: RepositoryCredential,
  guidanceRepositoryId?: string,
  attachmentPaths?: string[],
  includeStoryDates?: boolean,
  firstParentCandidates?: string[],
) {
  const mirror = guidanceRepositoryId
    ? await ensureApplicationMirror(root, guidanceRepositoryId, url)
    : await ensureMirror(root, url);
  await ensureRevision(mirror, url, revision, credential);
  if (firstParentCandidates) {
    if (guidanceRepositoryId || attachmentPaths || includeStoryDates)
      throw new RepositoryError("invalid_snapshot");
    return {
      revision,
      files: [],
      firstParents: await matchingFirstParents(
        mirror,
        revision,
        firstParentCandidates,
      ),
    };
  }
  if (attachmentPaths) {
    if (guidanceRepositoryId) throw new RepositoryError("invalid_snapshot");
    const { stdout } = await git([
      "--git-dir",
      mirror,
      "ls-tree",
      "-lz",
      revision,
      "--",
      ...attachmentPaths,
    ]);
    const attachments = [];
    for (const entry of stdout.split("\0")) {
      const match = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/.exec(
        entry,
      );
      if (
        !match ||
        !attachmentPaths.includes(match[3]!) ||
        Number(match[2]) > attachmentLimits.bytes
      )
        continue;
      const blob = await exec(
        "git",
        ["--git-dir", mirror, "cat-file", "blob", match[1]!],
        {
          env: gitEnvironment(),
          encoding: "buffer",
          maxBuffer: attachmentLimits.bytes,
        },
      );
      attachments.push({
        path: match[3]!,
        base64: blob.stdout.toString("base64"),
      });
    }
    return { revision, files: [], attachments };
  }
  const { stdout } = await git([
    "--git-dir",
    mirror,
    "ls-tree",
    "-r",
    "-z",
    revision,
    "--",
    ...(guidanceRepositoryId
      ? [
          ...repoSkillRoots,
          ...projectInstructionNames,
          "skills-lock.json",
          ...skillAdoptionPaths,
        ]
      : ["context"]),
  ]);
  const entries = stdout
    .split("\0")
    .filter(Boolean)
    .flatMap((entry) => {
      const match = /^(\d+) blob ([0-9a-f]+)\t(.+)$/.exec(entry);
      return match &&
        match[1] !== "120000" &&
        (guidanceRepositoryId
          ? isRepositoryGuidancePath(match[3]!)
          : match[3]!.endsWith(".md"))
        ? [{ object: match[2]!, path: match[3]! }]
        : [];
    });
  if (entries.length > repositorySnapshotLimits.maxFiles)
    throw new RepositoryError("snapshot_too_large");
  const dates =
    includeStoryDates && !guidanceRepositoryId
      ? await readStoryDates(
          mirror,
          revision,
          new Set(entries.map((entry) => entry.path)),
        ).catch(() => undefined)
      : undefined;
  let totalBytes = 0;
  const files = [];
  for (const entry of entries) {
    const { stdout: content } = await git([
      "--git-dir",
      mirror,
      "cat-file",
      "blob",
      entry.object,
    ]);
    const bytes = Buffer.byteLength(content);
    totalBytes += bytes;
    if (
      bytes > repositorySnapshotLimits.maxFileBytes ||
      totalBytes > repositorySnapshotLimits.maxTotalBytes
    )
      throw new RepositoryError("snapshot_too_large");
    if (content.includes("\0")) throw new RepositoryError("invalid_snapshot");
    const storyDates = dates?.dates.get(entry.path);
    files.push({
      path: entry.path,
      content,
      ...(storyDates && {
        storyDates: {
          createdAt: storyDates.createdAt,
          updatedAt: storyDates.updatedAt,
        },
        storyRevision: storyDates.storyRevision,
        ...dates?.decisions(entry.path, content),
      }),
    });
  }
  const firstParents =
    includeStoryDates && !guidanceRepositoryId
      ? (
          await git([
            "--git-dir",
            mirror,
            "rev-list",
            "--first-parent",
            `--max-count=${repositorySnapshotLimits.maxFirstParents + 1}`,
            revision,
          ])
        ).stdout
          .trim()
          .split("\n")
          .slice(1)
      : undefined;
  return { revision, files, firstParents };
}

const languageByExtension: Record<string, string> = {
  ".bash": "shell",
  ".c": "c",
  ".cc": "cpp",
  ".cjs": "javascript",
  ".cpp": "cpp",
  ".cts": "typescript",
  ".cxx": "cpp",
  ".go": "go",
  ".h": "c",
  ".hh": "cpp",
  ".hpp": "cpp",
  ".java": "java",
  ".js": "javascript",
  ".json": "json",
  ".jsx": "javascript",
  ".md": "markdown",
  ".markdown": "markdown",
  ".mjs": "javascript",
  ".mts": "typescript",
  ".py": "python",
  ".rs": "rust",
  ".sh": "shell",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".zsh": "shell",
};

type ApplicationExclusionReason =
  keyof ApplicationIndexCoverage["exclusionCounts"];

function generatedPath(path: string) {
  return (
    /(^|\/)(?:node_modules|vendor|dist|build|generated)(?:\/|$)/i.test(path) ||
    /\.min\.(?:js|css)$/i.test(path)
  );
}

function policyDeniedPath(path: string) {
  const name = basename(path).toLowerCase();
  return (
    /^\.env(?:\..+)?$/.test(name) ||
    /\.(?:pem|key|p12|pfx)$/i.test(name) ||
    /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i.test(name) ||
    /(?:^|[._-])(?:credentials?|secrets?)(?:[._-]|$)/i.test(name)
  );
}

function policyDeniedContent(content: string) {
  return /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/.test(
    content.slice(0, 4096),
  );
}

async function gitAttributes(directory: string, path: string) {
  const { stdout } = await git(
    ["check-attr", "-z", "binary", "linguist-generated", "--", path],
    { cwd: directory },
  );
  const fields = stdout.split("\0");
  const enabled = (value: string | undefined) =>
    value === "set" || value === "true";
  return { binary: enabled(fields[2]), generated: enabled(fields[5]) };
}

async function ignoredPath(directory: string, path: string) {
  try {
    await git(["check-ignore", "--no-index", "--quiet", "--", path], {
      cwd: directory,
    });
    return true;
  } catch {
    return false;
  }
}

async function readApplicationSnapshot(
  root: string,
  url: string,
  revision: string,
  isolationKey: string,
  credential?: RepositoryCredential,
) {
  const mirror = await ensureApplicationMirror(root, isolationKey, url);
  await ensureRevision(mirror, url, revision, credential);
  await mkdir(join(root, "application-checkouts"), { recursive: true });
  const directory = await mkdtemp(
    join(root, "application-checkouts", "snapshot-"),
  );
  try {
    await git(["init", directory]);
    await git(["fetch", "--depth=1", mirror, revision], { cwd: directory });
    await git(["checkout", "--detach", revision], { cwd: directory });
    const actualRevision = (
      await git(["rev-parse", "HEAD"], { cwd: directory })
    ).stdout.trim();
    if (actualRevision !== revision)
      throw new RepositoryError("revision_not_found");

    const { stdout } = await git(["ls-files", "--stage", "-z"], {
      cwd: directory,
      maxBuffer: 64 * 1024 * 1024,
    });
    const entries = stdout
      .split("\0")
      .filter(Boolean)
      .map((entry) => {
        const match = /^(\d+) [0-9a-f]+ \d+\t(.+)$/.exec(entry);
        if (!match) throw new RepositoryError("invalid_snapshot");
        return { mode: match[1]!, path: match[2]! };
      });
    if (entries.length > 10_000)
      throw new RepositoryError("snapshot_too_large");

    const exclusionCounts: ApplicationIndexCoverage["exclusionCounts"] = {
      binary: 0,
      oversized: 0,
      generated: 0,
      ignored: 0,
      policyDenied: 0,
      symlink: 0,
    };
    const files: ApplicationRepositorySnapshotFile[] = [];
    let totalBytes = 0;
    for (const entry of entries) {
      let reason: ApplicationExclusionReason | undefined;
      if (entry.mode === "120000") reason = "symlink";
      else if (entry.mode === "160000") reason = "policyDenied";
      else if (policyDeniedPath(entry.path)) reason = "policyDenied";
      else if (await ignoredPath(directory, entry.path)) reason = "ignored";
      else {
        const attributes = await gitAttributes(directory, entry.path);
        if (generatedPath(entry.path) || attributes.generated)
          reason = "generated";
        else {
          const content = await readFile(join(directory, entry.path));
          if (content.byteLength > 1024 * 1024) reason = "oversized";
          else if (content.includes(0) || attributes.binary) reason = "binary";
          else {
            let decoded: string | null = null;
            try {
              decoded = new TextDecoder("utf-8", { fatal: true }).decode(
                content,
              );
            } catch {
              reason = "binary";
            }
            if (decoded !== null && policyDeniedContent(decoded))
              reason = "policyDenied";
            else if (decoded !== null) {
              totalBytes += content.byteLength;
              if (totalBytes > 32 * 1024 * 1024)
                throw new RepositoryError("snapshot_too_large");
              files.push({
                path: entry.path,
                content: decoded,
                byteCount: content.byteLength,
                language:
                  languageByExtension[extname(entry.path).toLowerCase()] ??
                  null,
              });
            }
          }
        }
      }
      if (reason) exclusionCounts[reason] += 1;
    }
    return {
      revision: actualRevision,
      files,
      coverage: {
        totalFileCount: entries.length,
        indexedFileCount: files.length,
        excludedFileCount: entries.length - files.length,
        exclusionCounts,
      },
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function createRunnerApp(options: RunnerAppOptions) {
  if (options.token.length < 24)
    throw new Error("Runner token must contain at least 24 characters");
  const app = Fastify({
    logger: options.logger ?? true,
    genReqId: () => crypto.randomUUID(),
  });
  app.addHook("onRequest", async (request, reply) => {
    const authorization = request.headers.authorization;
    const supplied = authorization?.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    const valid =
      Buffer.byteLength(supplied) === Buffer.byteLength(options.token) &&
      timingSafeEqual(Buffer.from(supplied), Buffer.from(options.token));
    if (!valid)
      return reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Runner authentication failed",
          requestId: request.id,
        },
      });
  });
  app.setErrorHandler((error, request, reply) => {
    const errorName = error instanceof Error ? error.name : "UnknownError";
    if (error instanceof ImportRunnerError) {
      const status =
        error.code === "stale_base" ||
        error.code === "publication_conflict" ||
        error.code === "repository_not_empty"
          ? 409
          : error.code === "invalid_source_url" ||
              error.code === "blocked_source_host"
            ? 400
            : 422;
      return reply.code(status).send({
        error: {
          code: error.code,
          message: "The import request could not be completed",
          requestId: request.id,
        },
      });
    }
    const code =
      error instanceof RepositoryError
        ? error.code
        : errorName === "ZodError"
          ? "invalid_request"
          : "internal_error";
    const status =
      error instanceof RepositoryError
        ? error.code === "stale_base" || error.code === "publication_conflict"
          ? 409
          : 422
        : errorName === "ZodError"
          ? 400
          : 500;
    if (status >= 500) reportException(error, { requestId: request.id });
    return reply.code(status).send({
      error: {
        code,
        message:
          code === "revision_not_found"
            ? "The recorded revision is unavailable"
            : code === "repository_unavailable"
              ? "Repository access could not be verified"
              : "The request could not be completed",
        requestId: request.id,
      },
    });
  });
  app.get("/health", async () => ({ status: "ok", service: "runner" }));
  if (executionDisabled()) {
    app.get("/capabilities", async () => ({
      execution: false,
      workbenchExecution: false,
      reason: "runtime_not_provisioned",
    }));
  } else {
    await registerCommandRoutes(app, options.checkoutRoot, options.commands);
    registerPreview(app, options.checkoutRoot);
  }
  registerImportRoutes(
    app,
    options.checkoutRoot,
    options.allowLocalRepositories ?? false,
    withRepositoryLock,
  );
  app.post("/repositories/resolve", async (request) => {
    const input = runnerRepositorySchema.parse(request.body);
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    return withRepositoryLock(input.url, () =>
      resolveRevision(
        options.checkoutRoot,
        input.url,
        input.ref,
        input.credential,
      ),
    );
  });
  app.post("/repositories/checkout", async (request, reply) => {
    const input = runnerCheckoutSchema.parse(request.body);
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    return reply
      .code(201)
      .send(
        await withRepositoryLock(input.url, () =>
          checkoutRevision(
            options.checkoutRoot,
            input.url,
            input.revision,
            input.credential,
          ),
        ),
      );
  });
  app.post("/repositories/snapshot", async (request) => {
    const input = runnerSnapshotSchema.parse(request.body);
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    const isolation = input.guidanceRepositoryId
      ? `${input.guidanceRepositoryId}\0${input.url}`
      : input.url;
    return withRepositoryLock(isolation, () =>
      readContextSnapshot(
        options.checkoutRoot,
        input.url,
        input.revision,
        input.credential,
        input.guidanceRepositoryId,
        input.attachmentPaths,
        input.includeStoryDates,
        input.firstParentCandidates,
      ),
    );
  });
  app.post("/repositories/application-snapshot", async (request) => {
    const input = applicationRepositorySnapshotRequestSchema.parse(
      request.body,
    );
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    const isolation = `${input.isolationKey}\0${input.url}`;
    return withRepositoryLock(isolation, () =>
      readApplicationSnapshot(
        options.checkoutRoot,
        input.url,
        input.revision,
        input.isolationKey,
        input.credential,
      ),
    );
  });
  app.post("/repositories/draft-preview", async (request) => {
    const input = runnerDraftPreviewSchema.parse(request.body);
    return {
      diff: await diffDraft(input.path, input.baseContent, input.content),
    };
  });
  app.post("/repositories/publish-draft", async (request, reply) => {
    const input = runnerDraftPublicationSchema.parse(request.body);
    validateRepositoryUrl(input.url, options.allowLocalRepositories ?? false);
    return reply
      .code(201)
      .send(
        await withRepositoryLock(input.url, () =>
          publishDraft(options.checkoutRoot, input),
        ),
      );
  });
  return app;
}
