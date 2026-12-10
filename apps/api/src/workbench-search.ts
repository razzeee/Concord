import { readInteractiveSearchBatch } from "@concord/agents/interactive";
import type {
  WorkbenchSearchPage,
  WorkbenchSearchQuery,
} from "@concord/contracts";
import {
  auditEvents,
  interactiveThreads,
  createDatabase,
  users,
  workbenchSearchEntries,
  workbenchSearchState,
} from "@concord/database";
import { and, asc, count, desc, eq, gt, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

type SearchEntry = typeof workbenchSearchEntries.$inferInsert;
type Database = ReturnType<typeof createDatabase>["db"];
type ThreadJournal = Pick<
  typeof interactiveThreads.$inferSelect,
  "id" | "storagePath" | "scheduleRunId" | "scheduleId"
>;

const words = /[\p{L}\p{M}\p{N}_]+/gu;
const normalizeWord = (word: string) => word.normalize("NFC").toLowerCase();
function searchTerms(text: string) {
  return Array.from(text.matchAll(words), ([word]) =>
    word.length <= 240 ? normalizeWord(word) : "",
  );
}

function excerpt(text: string, terms: string[], phrase: boolean) {
  const matches = Array.from(text.matchAll(words));
  const first = matches.find((match, index) =>
    phrase
      ? terms.every(
          (term, delta) =>
            normalizeWord(matches[index + delta]?.[0] ?? "") === term,
        )
      : terms.includes(normalizeWord(match[0])),
  );
  const start = Math.max(0, (first?.index ?? 0) - 65);
  const passage = text.slice(start, start + 320);
  return `${start ? "…" : ""}${passage}${start + passage.length < text.length ? "…" : ""}`;
}

export function legacyWorkbenchQuestionAttribution(
  db: Pick<Database, "select">,
  threadId: string,
) {
  return async (taskId: string) => {
    const [row] = await db
      .select({
        author: { id: users.id, name: users.name, email: users.email },
        answeredAt: auditEvents.createdAt,
      })
      .from(auditEvents)
      .innerJoin(users, eq(users.id, auditEvents.actorId))
      .where(
        and(
          eq(auditEvents.targetType, "interactive_thread"),
          eq(auditEvents.targetId, threadId),
          eq(auditEvents.action, "workbench.question_responded"),
          eq(auditEvents.outcome, "succeeded"),
          sql`${auditEvents.metadata}->>'taskId' = ${taskId}`,
          sql`${auditEvents.metadata}->>'kind' = 'answered'`,
        ),
      )
      .orderBy(asc(auditEvents.id))
      .limit(1);
    return row
      ? { author: row.author, respondedAt: row.answeredAt.toISOString() }
      : undefined;
  };
}

async function indexJournal(db: Database, thread: ThreadJournal) {
  await db.transaction(async (tx) => {
    await tx
      .insert(workbenchSearchState)
      .values({ threadId: thread.id })
      .onConflictDoNothing();
    const [state] = await tx
      .select()
      .from(workbenchSearchState)
      .where(eq(workbenchSearchState.threadId, thread.id))
      .for("update");
    if (!state) return;
    const batch = await readInteractiveSearchBatch(
      thread.storagePath,
      state,
      100,
      legacyWorkbenchQuestionAttribution(tx, thread.id),
    );
    if (!batch) return;
    const entries: SearchEntry[] = [];
    for (const item of batch.items) {
      if (
        item.kind !== "user" &&
        item.kind !== "assistant" &&
        item.kind !== "question"
      )
        continue;
      const text = item.text
        .replace(
          /\s*<(mentioned_file|mentioned_symbol|skill_content)\s+[^>]+>[\s\S]*?<\/\1>\s*/g,
          "\n",
        )
        .replaceAll("\0", "")
        .trim();
      const timestamp = new Date(item.timestamp ?? 0);
      if (!text || Number.isNaN(timestamp.getTime())) continue;
      const prompt = item.questionAnswers
        ?.map(({ prompt }) => prompt.replaceAll("\0", ""))
        .join("\n");
      entries.push({
        threadId: thread.id,
        entryId: Number(item.id),
        kind: item.kind,
        text,
        prompt,
        terms: prompt
          ? [...searchTerms(prompt), "", ...searchTerms(text)]
          : searchTerms(text),
        speaker:
          item.author?.name.replaceAll("\0", "") ??
          (item.kind === "assistant"
            ? "Assistant"
            : item.kind === "user" &&
                (thread.scheduleRunId || thread.scheduleId)
              ? "Schedule"
              : "Participant"),
        timestamp,
      });
    }
    if (entries.length > 0)
      await tx
        .insert(workbenchSearchEntries)
        .values(entries)
        .onConflictDoNothing();
    if (
      batch.lastEntryId !== state.lastEntryId ||
      batch.beforeEntryId !== state.beforeEntryId ||
      batch.complete !== state.complete
    ) {
      await tx
        .update(workbenchSearchState)
        .set({
          lastEntryId: batch.lastEntryId,
          beforeEntryId: batch.beforeEntryId,
          complete: batch.complete,
        })
        .where(eq(workbenchSearchState.threadId, thread.id));
    }
  });
}

export function startWorkbenchSearchIndex(app: FastifyInstance, db: Database) {
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let indexing: Promise<void> | undefined;
  async function sweep() {
    let cursor: string | undefined;
    while (!stopping) {
      const threads: ThreadJournal[] = await db
        .select({
          id: interactiveThreads.id,
          storagePath: interactiveThreads.storagePath,
          scheduleRunId: interactiveThreads.scheduleRunId,
          scheduleId: interactiveThreads.scheduleId,
        })
        .from(interactiveThreads)
        .where(cursor ? gt(interactiveThreads.id, cursor) : undefined)
        .orderBy(asc(interactiveThreads.id))
        .limit(16);
      if (!threads.length) break;
      await Promise.all(
        threads.map(async (thread) => {
          try {
            await indexJournal(db, thread);
          } catch (error) {
            app.log.warn(
              {
                threadId: thread.id,
                code: error instanceof Error ? error.name : undefined,
              },
              "Could not index Workbench journal",
            );
          }
        }),
      );
      cursor = threads.at(-1)?.id;
    }
  }
  function schedule() {
    if (stopping) return;
    timer = setTimeout(() => {
      indexing = sweep()
        .catch(() => {
          app.log.warn("Could not scan for Workbench journals");
        })
        .finally(schedule);
    }, 1000).unref();
  }
  app.addHook("onReady", () => {
    schedule();
  });
  app.addHook("onClose", async () => {
    stopping = true;
    clearTimeout(timer);
    await indexing;
  });
}

export async function searchWorkbench(
  db: Database,
  threadIds: string[],
  query: WorkbenchSearchQuery,
): Promise<WorkbenchSearchPage> {
  if (!threadIds.length) return { items: [], total: 0, complete: true };
  const { q, limit, offset } = query;
  const terms = searchTerms(q);
  const phrase = ` ${terms.join(" ")} `;
  const exact = sql<boolean>`strpos(' ' || array_to_string(${workbenchSearchEntries.terms}, ' ') || ' ', ${phrase}) > 0`;
  const matches = and(
    sql`${workbenchSearchEntries.threadId} = any(${sql.param(threadIds)}::uuid[])`,
    terms.length
      ? sql`${workbenchSearchEntries.terms} @> ${sql.param(terms)}::text[]`
      : sql`false`,
  );
  return db.transaction(
    async (tx) => {
      const [coverage] = await tx
        .select({ count: count() })
        .from(workbenchSearchState)
        .where(
          and(
            sql`${workbenchSearchState.threadId} = any(${sql.param(threadIds)}::uuid[])`,
            eq(workbenchSearchState.complete, true),
          ),
        );
      const [result] = await tx
        .select({ count: count() })
        .from(workbenchSearchEntries)
        .where(matches);
      const rows = await tx
        .select({
          entry: workbenchSearchEntries,
          exact,
          thread: {
            id: interactiveThreads.id,
            number: interactiveThreads.number,
            title: interactiveThreads.title,
            status: interactiveThreads.status,
            scheduleId: interactiveThreads.scheduleId,
            scheduleRunId: interactiveThreads.scheduleRunId,
          },
        })
        .from(workbenchSearchEntries)
        .innerJoin(
          interactiveThreads,
          eq(workbenchSearchEntries.threadId, interactiveThreads.id),
        )
        .where(matches)
        .orderBy(
          desc(exact),
          desc(workbenchSearchEntries.timestamp),
          asc(workbenchSearchEntries.threadId),
          asc(workbenchSearchEntries.entryId),
        )
        .limit(limit)
        .offset(offset);
      return {
        items: rows.map(({ entry, exact, thread }) => ({
          entryId: String(entry.entryId),
          kind: entry.kind,
          speaker: entry.speaker,
          passage: excerpt(entry.text, terms, exact && !entry.prompt),
          ...(entry.prompt
            ? { prompt: excerpt(entry.prompt, terms, false) }
            : {}),
          timestamp: entry.timestamp.toISOString(),
          thread: {
            id: thread.id,
            number: thread.number,
            title: thread.title,
            archived: thread.status === "archived",
            scheduled: Boolean(thread.scheduleId || thread.scheduleRunId),
          },
        })),
        total: result?.count ?? 0,
        complete: coverage?.count === threadIds.length,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
