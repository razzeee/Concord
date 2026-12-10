import {
  readInteractiveJournalIdentity,
  readInteractiveSearchBatch,
} from "@concord/agents/interactive";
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
  workspaceAgentProfiles,
} from "@concord/database";
import { workbenchProfileRestriction } from "@concord/policy";
import { and, asc, count, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { caseFold } from "unicode-case-folding";
import {
  getActiveWorkbenchProfileId,
  getManagedWorkbenchThreadIds,
} from "./interactive-workbench.js";

type SearchEntry = typeof workbenchSearchEntries.$inferInsert;
type Database = ReturnType<typeof createDatabase>["db"];
type ThreadJournal = Pick<
  typeof interactiveThreads.$inferSelect,
  "id" | "storagePath" | "startedBySchedule"
> & {
  state: Pick<
    typeof workbenchSearchState.$inferSelect,
    "lastEntryId" | "beforeEntryId" | "complete" | "journalIdentity"
  > | null;
};

const words = /[\p{L}\p{M}\p{N}_]+/gu;
const normalizeWord = (word: string) => caseFold(word.normalize("NFC"));
const graphemes = new Intl.Segmenter();
function searchTerms(text: string) {
  const terms = new Set<string>();
  for (const [word] of text.matchAll(words)) {
    if (word.length <= 240) terms.add(normalizeWord(word));
  }
  return [...terms];
}

function excerpt(text: string, terms: string[], phrase: RegExp) {
  const foldedPhraseIndex = normalizeWord(text).search(phrase);
  let phraseIndex = -1;
  if (foldedPhraseIndex >= 0) {
    let remainingOffset = foldedPhraseIndex;
    for (const { index, segment } of graphemes.segment(text)) {
      remainingOffset -= normalizeWord(segment).length;
      if (remainingOffset < 0) {
        phraseIndex = index;
        break;
      }
    }
  }
  const firstTerm =
    phraseIndex < 0
      ? Array.from(text.matchAll(words)).find(([word]) =>
          terms.includes(normalizeWord(word)),
        )
      : undefined;
  const start = Math.max(0, (firstTerm?.index ?? phraseIndex) - 65);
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
  const state = thread.state ?? {
    lastEntryId: 0,
    beforeEntryId: null,
    complete: false,
  };
  const cursorMatches = and(
    eq(workbenchSearchState.threadId, thread.id),
    eq(workbenchSearchState.lastEntryId, state.lastEntryId),
    sql`${workbenchSearchState.beforeEntryId} is not distinct from ${state.beforeEntryId}::bigint`,
    eq(workbenchSearchState.complete, state.complete),
    thread.state
      ? eq(workbenchSearchState.journalIdentity, thread.state.journalIdentity)
      : undefined,
  );
  const batch = await readInteractiveSearchBatch(
    thread.storagePath,
    state,
    100,
    legacyWorkbenchQuestionAttribution(db, thread.id),
  );
  if (!batch) {
    if (thread.state) {
      await db.delete(workbenchSearchState).where(cursorMatches);
    }
    return;
  }
  if (
    batch.lastEntryId === state.lastEntryId &&
    batch.beforeEntryId === state.beforeEntryId &&
    batch.complete === state.complete
  )
    return;
  await db.transaction(async (tx) => {
    const next = {
      lastEntryId: batch.lastEntryId,
      beforeEntryId: batch.beforeEntryId,
      complete: batch.complete,
      journalIdentity: batch.journalIdentity,
    };
    const [claimed] = thread.state
      ? await tx
          .update(workbenchSearchState)
          .set(next)
          .where(cursorMatches)
          .returning({ id: workbenchSearchState.threadId })
      : await tx
          .insert(workbenchSearchState)
          .values({ threadId: thread.id, ...next })
          .onConflictDoNothing()
          .returning({ id: workbenchSearchState.threadId });
    if (!claimed) return;
    const entries: SearchEntry[] = [];
    for (const item of batch.items) {
      if (
        item.kind !== "user" &&
        item.kind !== "assistant" &&
        item.kind !== "question"
      )
        continue;
      const visibleText =
        item.questionAnswers?.map(({ answer }) => answer).join("\n") ??
        item.text;
      const text = visibleText.replaceAll("\0", "").trim();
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
        foldedText: normalizeWord(text),
        foldedPrompt: prompt ? normalizeWord(prompt) : undefined,
        terms: searchTerms(prompt ? `${prompt}\n${text}` : text),
        speaker:
          item.author?.name.replaceAll("\0", "") ??
          (item.kind === "assistant"
            ? "Assistant"
            : item.kind === "user" && thread.startedBySchedule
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
  });
}

export function startWorkbenchSearchIndex(app: FastifyInstance, db: Database) {
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let indexing: Promise<void> | undefined;
  let backfillCursor: string | undefined;
  const pageSize = 16;
  function journals() {
    return db
      .select({
        id: interactiveThreads.id,
        storagePath: interactiveThreads.storagePath,
        startedBySchedule: interactiveThreads.startedBySchedule,
        state: {
          lastEntryId: workbenchSearchState.lastEntryId,
          beforeEntryId: workbenchSearchState.beforeEntryId,
          complete: workbenchSearchState.complete,
          journalIdentity: workbenchSearchState.journalIdentity,
        },
      })
      .from(interactiveThreads)
      .leftJoin(
        workbenchSearchState,
        eq(interactiveThreads.id, workbenchSearchState.threadId),
      );
  }
  async function indexThreads(threads: ThreadJournal[]) {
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
  }
  async function sweep() {
    const managedIds = getManagedWorkbenchThreadIds();
    if (managedIds.length) {
      await indexThreads(
        await journals().where(inArray(interactiveThreads.id, managedIds)),
      );
    }
    if (stopping) return;
    const threads = await journals()
      .where(
        backfillCursor ? gt(interactiveThreads.id, backfillCursor) : undefined,
      )
      .orderBy(asc(interactiveThreads.id))
      .limit(pageSize);
    await indexThreads(threads);
    backfillCursor = threads.length < pageSize ? undefined : threads.at(-1)?.id;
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
  workspaceId: string,
  userId: string,
  unreadableJournals: ReadonlySet<string>,
  query: WorkbenchSearchQuery,
): Promise<WorkbenchSearchPage> {
  const { q, limit, offset } = query;
  const terms = searchTerms(q);
  const phraseParts = (phrase: string) =>
    phrase
      .split(/\s+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = `(^|[^[:alnum:]_])${phraseParts(normalizeWord(q)).join("[[:space:]]+")}($|[^[:alnum:]_])`;
  const exact = sql<boolean>`(
    ${workbenchSearchEntries.foldedText} ~ ${pattern}
    or coalesce(${workbenchSearchEntries.foldedPrompt} ~ ${pattern}, false)
  )`;
  const excerptPhrase = new RegExp(
    `(?<![\\p{L}\\p{N}_])${phraseParts(normalizeWord(q)).join("\\s+")}(?![\\p{L}\\p{N}_])`,
    "u",
  );
  return db.transaction(
    async (tx) => {
      const profiles = await tx
        .select({
          id: workspaceAgentProfiles.id,
          scope: workspaceAgentProfiles.scope,
          enabled: workspaceAgentProfiles.enabled,
          ownerUserId: workspaceAgentProfiles.ownerUserId,
        })
        .from(workspaceAgentProfiles)
        .where(eq(workspaceAgentProfiles.workspaceId, workspaceId));
      const authorizedProfiles = new Set(
        profiles
          .filter((profile) => !workbenchProfileRestriction(profile, userId))
          .map(({ id }) => id),
      );
      const threads = await tx
        .select({
          id: interactiveThreads.id,
          agentProfileId: interactiveThreads.agentProfileId,
          storagePath: interactiveThreads.storagePath,
          journalIdentity: workbenchSearchState.journalIdentity,
          lastEntryId: workbenchSearchState.lastEntryId,
        })
        .from(interactiveThreads)
        .leftJoin(
          workbenchSearchState,
          eq(interactiveThreads.id, workbenchSearchState.threadId),
        )
        .where(eq(interactiveThreads.workspaceId, workspaceId));
      const readableThreads = threads.filter(({ id, agentProfileId }) => {
        if (
          !authorizedProfiles.has(agentProfileId) ||
          unreadableJournals.has(id)
        )
          return false;
        const activeProfileId = getActiveWorkbenchProfileId(id);
        return !activeProfileId || authorizedProfiles.has(activeProfileId);
      });
      const availableThreadIds: string[] = [];
      const indexedThreads = readableThreads.filter(
        ({ journalIdentity }) => journalIdentity !== null,
      );
      for (let offset = 0; offset < indexedThreads.length; offset += 16) {
        const batch = await Promise.all(
          indexedThreads
            .slice(offset, offset + 16)
            .map(async ({ id, storagePath, journalIdentity, lastEntryId }) =>
              (await readInteractiveJournalIdentity(
                storagePath,
                lastEntryId ?? 0,
              ).catch(() => null)) === journalIdentity
                ? id
                : null,
            ),
        );
        availableThreadIds.push(...batch.filter((id) => id !== null));
      }
      if (!availableThreadIds.length) {
        return { items: [], total: 0, complete: !readableThreads.length };
      }
      const matches = and(
        sql`${workbenchSearchEntries.threadId} = any(${sql.param(availableThreadIds)}::uuid[])`,
        terms.length
          ? sql`${workbenchSearchEntries.terms} @> ${sql.param(terms)}::text[]`
          : sql`false`,
      );
      const [coverage] = await tx
        .select({ count: count() })
        .from(workbenchSearchState)
        .where(
          and(
            sql`${workbenchSearchState.threadId} = any(${sql.param(availableThreadIds)}::uuid[])`,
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
          thread: {
            id: interactiveThreads.id,
            number: interactiveThreads.number,
            title: interactiveThreads.title,
            status: interactiveThreads.status,
            startedBySchedule: interactiveThreads.startedBySchedule,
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
        items: rows.map(({ entry, thread }) => ({
          entryId: String(entry.entryId),
          kind: entry.kind,
          speaker: entry.speaker,
          passage: excerpt(entry.text, terms, excerptPhrase),
          ...(entry.prompt
            ? { prompt: excerpt(entry.prompt, terms, excerptPhrase) }
            : {}),
          timestamp: entry.timestamp.toISOString(),
          thread: {
            id: thread.id,
            number: thread.number,
            title: thread.title,
            archived: thread.status === "archived",
            scheduled: thread.startedBySchedule,
          },
        })),
        total: result?.count ?? 0,
        complete: coverage?.count === readableThreads.length,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
