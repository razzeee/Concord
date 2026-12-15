import {
  constants,
  copyFileSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import {
  idSchema,
  sanitizeRunnerText,
  type ProviderUsageReport,
} from "@concord/contracts";
import { copyFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import {
  aiUsageCalls as calls,
  runnerEvents,
  analysisSessions,
  createDatabase,
  interactiveThreads,
  workspaces,
} from "@concord/database";

export function agentsViewArchiveRoot() {
  return process.env.CONCORD_WORKTREE_ROOT || "/var/lib/concord-worktrees";
}

export function piUsage(
  report: Pick<
    ProviderUsageReport,
    | "inputTokens"
    | "outputTokens"
    | "cacheReadTokens"
    | "cacheWriteTokens"
    | "costUsd"
  >,
) {
  const {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    costUsd,
  } = report;
  return {
    input:
      inputTokens === null
        ? null
        : Math.max(
            0,
            inputTokens - (cacheReadTokens ?? 0) - (cacheWriteTokens ?? 0),
          ),
    output: outputTokens,
    cacheRead: cacheReadTokens,
    cacheWrite: cacheWriteTokens,
    cost: { total: costUsd },
  };
}

export function reviewArchiveDirectory(root: string, workspaceId: string) {
  return join(root, "review-transcripts", idSchema.parse(workspaceId));
}

export function publishReviewTranscript(
  root: string,
  workspaceId: string,
  runId: string,
) {
  const name = `${idSchema.parse(runId)}.jsonl`;
  const source = join(reviewArchiveDirectory(root, workspaceId), name);
  const destination = join(root, "scoped-agentsview", workspaceId);
  mkdirSync(destination, { recursive: true });
  const temporary = join(destination, `${randomUUID()}.tmp`);
  const published = join(destination, name);
  try {
    // AgentsView watches the exported directory. Appends through a private
    // hard link change the bytes but do not notify that directory's watcher.
    do {
      copyFileSync(source, temporary, constants.COPYFILE_FICLONE);
      renameSync(temporary, published);
    } while (statSync(published).size < statSync(source).size);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function syncReviewTranscripts(root: string, workspaceId: string) {
  const directory = reviewArchiveDirectory(root, workspaceId);
  mkdirSync(directory, { recursive: true });
  let count = 0;
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
    publishReviewTranscript(root, workspaceId, file.name.slice(0, -6));
    count++;
  }
  return count;
}

export async function syncRunnerTranscripts(
  db: ReturnType<typeof createDatabase>["db"],
  root: string,
  workspaceId: string,
  threadId?: string,
) {
  const rows = await db
    .select({
      event: runnerEvents,
      call: calls,
      title: interactiveThreads.title,
      createdAt: interactiveThreads.createdAt,
    })
    .from(runnerEvents)
    .innerJoin(
      interactiveThreads,
      eq(interactiveThreads.id, runnerEvents.threadId),
    )
    .leftJoin(
      calls,
      and(
        eq(calls.callId, runnerEvents.id),
        eq(calls.workspaceId, workspaceId),
        eq(calls.runnerId, runnerEvents.runnerId),
      ),
    )
    .where(
      and(
        eq(interactiveThreads.workspaceId, workspaceId),
        eq(runnerEvents.accepted, true),
        threadId ? eq(runnerEvents.threadId, threadId) : undefined,
      ),
    )
    .orderBy(runnerEvents.threadId, runnerEvents.entryId);
  const directory = join(
    root,
    "scoped-agentsview",
    idSchema.parse(workspaceId),
  );
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = groups.get(row.event.threadId);
    if (group) group.push(row);
    else groups.set(row.event.threadId, [row]);
  }
  if (groups.size) mkdirSync(directory, { recursive: true });
  for (const [id, events] of groups) {
    const first = events[0]!;
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id,
        timestamp: first.createdAt,
        cwd: `/concord/${workspaceId}`,
        name: sanitizeRunnerText(first.title ?? id),
      }),
    ];
    let parentId: string | null = null;
    for (const { event, call } of events) {
      const timestamp = call?.createdAt ?? first.createdAt;
      const prompt = `${event.id}-prompt`;
      lines.push(
        JSON.stringify({
          type: "message",
          id: prompt,
          parentId,
          timestamp,
          message: {
            role: "user",
            content: [{ type: "text", text: event.prompt.text }],
          },
        }),
      );
      lines.push(
        JSON.stringify({
          type: "message",
          id: event.id,
          parentId: prompt,
          timestamp: call?.reportedAt ?? timestamp,
          workspaceId,
          runnerId: event.runnerId,
          actorId: call?.actorId,
          message: {
            role: "assistant",
            model: event.model,
            provider: call?.provider,
            content: [
              {
                type: "text",
                text:
                  event.result ?? JSON.stringify(event.parked?.questions ?? []),
              },
            ],
            usage: call && piUsage(call),
          },
        }),
      );
      parentId = event.id;
    }
    const temporary = join(directory, `${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, `${lines.join("\n")}\n`, { mode: 0o600 });
      renameSync(temporary, join(directory, `${id}.jsonl`));
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  return groups.size;
}

export async function prepareAgentsViewArchive(
  databaseUrl: string,
  root: string,
  workspaceId: string,
) {
  const destination = join(root, "scoped-agentsview", workspaceId);
  await mkdir(destination, { recursive: true });
  const { db, pool } = createDatabase(databaseUrl);
  try {
    const [workspace] = await db
      .select({ slug: workspaces.slug })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    if (!workspace) return;
    syncReviewTranscripts(root, workspaceId);
    await syncRunnerTranscripts(db, root, workspaceId);
    for (const [directory, table] of [
      [workspaceId, interactiveThreads],
      [workspace.slug, analysisSessions],
    ] as const) {
      const source = join(root, "agentsview-pi", directory);
      const files = await readdir(source, { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        },
      );
      if (!files.length) continue;
      const sessions = await db
        .select({ id: table.id })
        .from(table)
        .where(eq(table.workspaceId, workspaceId));
      const names = new Set(sessions.map((session) => `${session.id}.jsonl`));
      for (const file of files) {
        if (!file.isFile() || !names.has(file.name)) continue;
        try {
          await copyFile(
            join(source, file.name),
            join(destination, file.name),
            constants.COPYFILE_EXCL,
          );
        } catch (error) {
          if (!(
            error instanceof Error &&
            "code" in error &&
            error.code === "EEXIST"
          ))
            throw error;
        }
      }
    }
  } finally {
    await pool.end();
  }
}
