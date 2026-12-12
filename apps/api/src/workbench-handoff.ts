import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { commitShaSchema, idSchema } from "@concord/contracts";
import {
  MAX_MCP_TOOL_OUTPUT_BYTES,
  redactToolSecrets,
  withWorkbenchFiles,
} from "@concord/agents/interactive";
import {
  interactiveThreads as threads,
  repositoryConnections as repositories,
  workspaceAgentProfiles as profiles,
  type createDatabase,
} from "@concord/database";
import { and, desc, eq, isNull, ne } from "drizzle-orm";
import { readableProfile } from "./workbench-followups.js";
import type { pushInput } from "./workbench-actions.js";
import { withThreadMutation } from "./workbench-thread-lock.js";

const git = promisify(execFile);
export async function previewTree(
  cwd: string,
  base: string,
  paths: string[] = [],
) {
  commitShaSchema.parse(base);
  const objects = (
    await git(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
      { cwd },
    )
  ).stdout.trim();
  const dir = await mkdtemp(join(tmpdir(), "concord-preview-"));
  const run = async (...args: string[]) =>
    (
      await git("git", ["--literal-pathspecs", ...args], {
        cwd,
        env: {
          ...process.env,
          GIT_INDEX_FILE: join(dir, "index"),
          GIT_OBJECT_DIRECTORY: join(dir, "objects"),
          GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
        },
        timeout: 15000,
        maxBuffer: 1024 * 1024,
      })
    ).stdout;
  try {
    await mkdir(join(dir, "objects"));
    const head = (await run("rev-parse", "HEAD")).trim();
    await run("read-tree", base);
    await run("add", "-A", "--", ...paths);
    const tree = (await run("write-tree")).trim();
    const diff = ["diff", "--no-renames", "--no-ext-diff", "--no-textconv"];
    const patch = await run(
      ...diff,
      "--full-index",
      base,
      tree,
      "--",
      ...paths,
    );
    const names = (
      await run(...diff, "--name-only", "-z", base, tree, "--", ...paths)
    )
      .split("\0")
      .filter(Boolean);
    return { head, tree, patch, names };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const filePath = z
  .string()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_ ./-]*$/)
  .refine(
    (path) =>
      !path.split("/").some((part) => !part || part.startsWith(".")) &&
      !/\.(pem|key|p12|pfx|env|jks|keystore|kdbx|sqlite|db)$/i.test(path) &&
      !/(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)|(?:[a-z0-9_-]+[._-])?(?:sessions?|cookies?|credentials?|secrets?|tokens?|auth|passwords?|netrc|pgpass|htpasswd|kubeconfig|storage[-_]?state))(?:[._/-]|$)/i.test(
        path,
      ),
  );
export const handoffInput = z.strictObject({
  sourceThreadId: idSchema,
  paths: z.array(filePath).min(1).max(50),
  applyDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  reverseDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

export async function handoffSources(
  db: ReturnType<typeof createDatabase>["db"],
  target: typeof threads.$inferSelect,
  actorId: string,
  authorize: (thread: typeof threads.$inferSelect) => Promise<unknown>,
) {
  if (
    !target.applicationConnectionId ||
    !target.applicationSourceGeneration ||
    !target.baseRevision
  )
    return [];
  const candidates = await db
    .select({ thread: threads, repository: repositories.fullName })
    .from(threads)
    .innerJoin(
      profiles,
      and(
        eq(profiles.id, threads.agentProfileId),
        eq(profiles.workspaceId, target.workspaceId),
        readableProfile(actorId),
      ),
    )
    .innerJoin(
      repositories,
      and(
        eq(repositories.id, threads.applicationConnectionId),
        eq(repositories.workspaceId, target.workspaceId),
        eq(repositories.sourceGeneration, threads.applicationSourceGeneration),
        isNull(repositories.deletedAt),
      ),
    )
    .where(
      and(
        eq(threads.workspaceId, target.workspaceId),
        ne(threads.id, target.id),
        eq(threads.applicationConnectionId, target.applicationConnectionId),
        eq(
          threads.applicationSourceGeneration,
          target.applicationSourceGeneration,
        ),
        eq(threads.baseRevision, target.baseRevision),
      ),
    )
    .orderBy(desc(threads.updatedAt))
    .limit(20);
  const sources = [];
  for (const { thread, repository } of candidates) {
    try {
      await authorize(thread);
      const read = async (...args: string[]) =>
        (
          await git("git", args, {
            cwd: thread.worktreePath,
            timeout: 3000,
            maxBuffer: 256000,
          })
        ).stdout;
      const head = (await read("rev-parse", "HEAD")).trim();
      const tracked = await read(
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        target.baseRevision,
        "--",
      );
      const added = await read(
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
      );
      const paths = (tracked + added)
        .split("\0")
        .filter((name) => filePath.safeParse(name).success);
      if (paths.length)
        sources.push({
          sourceThreadId: thread.id,
          number: thread.number,
          repository,
          connectionId: thread.applicationConnectionId,
          base: target.baseRevision,
          head,
          paths: paths.slice(0, 50),
          partial: paths.length > 50,
        });
    } catch {
      continue;
    }
  }
  return sources;
}

type HandoffAudit = (receipt: {
  digest: string;
  reverse: boolean;
}) => Promise<unknown>;
export async function handoff(
  source: string,
  target: string,
  base: string,
  targetId: string,
  input: z.infer<typeof handoffInput>,
  audit?: HandoffAudit,
) {
  commitShaSchema.parse(base);
  const run = async (cwd: string, ...args: string[]) =>
    (
      await git("git", ["--literal-pathspecs", ...args], {
        cwd,
        maxBuffer: 1024 * 1024,
        timeout: 15000,
      })
    ).stdout;
  const diffArgs = [
    "diff",
    "--full-index",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    base,
    "--",
    ...input.paths,
  ];
  const reverse = !!input.reverseDigest;
  const from = reverse ? target : source;
  const { patch, names, head } = await previewTree(from, base, input.paths);
  if (
    names.length !== input.paths.length ||
    names.some(
      (path) =>
        !input.paths.includes(path) || !filePath.safeParse(path).success,
    ) ||
    !patch ||
    redactToolSecrets(patch) !== patch ||
    /^[+ -][^:\r\n]*:(?:\*|\d*):[^:\r\n]*:[^:\r\n]*:.+/m.test(patch) ||
    /\b(?:password|passwd|authorization|token|secret|api[_-]?key)\s+\S+/i.test(
      patch,
    ) ||
    /-----BEGIN [\w ]*PRIVATE KEY-----|\b[a-z0-9_-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|cookies?|authorization|session(?:[_-]?id)?|credentials?)\b["']?\s*[:=]\s*["']?\S+/i.test(
      patch,
    ) ||
    patch.includes("\uFFFD") ||
    Buffer.byteLength(JSON.stringify(patch)) >
      MAX_MCP_TOOL_OUTPUT_BYTES - 2048 ||
    /^(?:[+ -])?(?:#HttpOnly_)?[^\t\r\n]+\t(?:TRUE|FALSE)\t[^\t\r\n]*\t(?:TRUE|FALSE)\t\d+\t/im.test(
      patch,
    ) ||
    /^(?:Binary files |(?:new file |deleted file |old |new )?mode (?:120|160)|index .* (?:120|160))/m.test(
      patch,
    )
  )
    throw new Error("Choose changed text files without credentials.");
  async function checkTarget() {
    const ignored = await git("git", ["check-ignore", "--", ...input.paths], {
      cwd: target,
      timeout: 15000,
    }).then(
      () => true,
      (error) => {
        if (error.code === 1) return false;
        throw error;
      },
    );
    if (ignored) throw new Error("The target ignores a selected file.");
    const head = (await run(target, "rev-parse", "HEAD")).trim();
    const current = reverse
      ? (await previewTree(target, base, input.paths)).patch
      : await run(target, ...diffArgs);
    if (
      head !== base ||
      current !== (reverse ? patch : "") ||
      (
        await run(
          target,
          "diff",
          "--cached",
          "--name-only",
          base,
          "--",
          ...input.paths,
        )
      ).trim()
    )
      throw new Error(
        "The target has conflicting changes or a different base.",
      );
  }
  await checkTarget();
  const fingerprint = (revision: string) =>
    createHash("sha256")
      .update(
        JSON.stringify([input.sourceThreadId, targetId, base, revision, patch]),
      )
      .digest("hex");
  const reverseDigest = fingerprint("imported");
  if (reverse && input.reverseDigest !== reverseDigest)
    throw new Error("The imported files have changed.");
  const digest = fingerprint(reverse ? "undo" : head);
  if (input.applyDigest && input.applyDigest !== digest)
    throw new Error("The handoff changed. Preview it again.");
  const dir = await mkdtemp(join(tmpdir(), "concord-handoff-"));
  try {
    const file = join(dir, "changes.patch");
    await writeFile(file, patch, { mode: 0o600 });
    const args = [
      "apply",
      "--whitespace=nowarn",
      ...(reverse ? ["--reverse"] : []),
    ];
    await run(target, ...args, "--check", file);
    if (input.applyDigest) {
      if (!reverse) {
        const latest = await previewTree(source, base, input.paths);
        if (latest.head !== head || latest.patch !== patch)
          throw new Error("Source changed during handoff.");
      }
      await checkTarget();
      await run(target, ...args, file);
      try {
        await audit?.({ digest, reverse });
      } catch (error) {
        await run(
          target,
          "apply",
          "--whitespace=nowarn",
          ...(reverse ? [] : ["--reverse"]),
          file,
        );
        throw error;
      }
    }
    return {
      applied: !!input.applyDigest,
      head,
      ...(!reverse && input.applyDigest ? { reverseDigest } : {}),
      digest,
      base,
      patch,
      reverse,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function lockedHandoff(
  origin: typeof threads.$inferSelect,
  target: typeof threads.$inferSelect,
  base: string,
  input: z.infer<typeof handoffInput>,
  audit?: HandoffAudit,
) {
  const [first, second] =
    origin.id < target.id ? [origin, target] : [target, origin];
  return withThreadMutation(first.id, () =>
    withThreadMutation(second.id, () =>
      withWorkbenchFiles(first.worktreePath, () =>
        withWorkbenchFiles(second.worktreePath, () =>
          handoff(
            origin.worktreePath,
            target.worktreePath,
            base,
            target.id,
            input,
            audit,
          ),
        ),
      ),
    ),
  );
}

export async function previewPush(
  thread: typeof threads.$inferSelect & { baseRevision: string },
  codeRepo: typeof repositories.$inferSelect,
  branch: string,
  remoteHead: string | null,
  description: Omit<z.infer<typeof pushInput>, "applyDigest">,
) {
  const { tree, head, patch, names } = await withWorkbenchFiles(
    thread.worktreePath,
    () => previewTree(thread.worktreePath, thread.baseRevision),
  );
  const pin = {
    tree,
    head,
    branch,
    connectionId: codeRepo.id,
    generation: codeRepo.sourceGeneration,
    remoteHead,
  };
  const proposal = {
    ...description,
    ...pin,
    repository: codeRepo.fullName,
    base: thread.baseBranch,
    number: thread.pullRequestNumber,
  };
  const digest = createHash("sha256")
    .update(JSON.stringify([thread.id, proposal]))
    .digest("hex");
  return { pin, proposal, digest, names, patch };
}
