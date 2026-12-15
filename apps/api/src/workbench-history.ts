import {
  readWorkbenchCheckpoint,
  readInteractiveEntryContext,
  redactToolSecrets,
  type InteractiveThreadView,
} from "@concord/agents/interactive";
import {
  sanitizeRunnerText,
  type InteractiveTranscriptItem,
} from "@concord/contracts";
import {
  runnerEvents,
  personalRunners,
  workbenchQuestionHistory as questions,
  type createDatabase,
  type interactiveThreads,
} from "@concord/database";
import { and, desc, eq, gt, isNotNull, isNull, lt } from "drizzle-orm";
import { getActiveWorkbenchProfileId } from "./interactive-workbench.js";
import { hasPendingTurn } from "./runner-turns.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Thread = typeof interactiveThreads.$inferSelect;

export async function retainParkedQuestion(
  db: Pick<Database, "insert">,
  thread: Thread,
  view: InteractiveThreadView,
) {
  const entryId = view.lastEntryId;
  if (!view.pendingQuestions.length || !entryId) return;
  const journalIdentity = await readWorkbenchCheckpoint(
    thread.storagePath,
    entryId,
  );
  if (!journalIdentity) return;
  const clean = (text: string) => sanitizeRunnerText(redactToolSecrets(text));
  const items: InteractiveTranscriptItem[] = view.items
    .filter((item) => ["user", "assistant", "question"].includes(item.kind))
    .map(({ id, kind, author, submittedText, text }) => ({
      id,
      kind,
      author,
      text: clean(submittedText ?? text),
    }));
  for (const pending of view.pendingQuestions)
    items.push({
      id: `parked-${pending.taskId}`,
      kind: "system",
      text: clean(pending.questions.map((q) => q.question).join("\n")),
    });
  const snapshot = { entryId, journalIdentity, items };
  await db
    .insert(questions)
    .values({ threadId: thread.id, ...snapshot })
    .onConflictDoUpdate({
      target: questions.threadId,
      set: snapshot,
      setWhere: lt(questions.entryId, entryId),
    });
}

export async function retainedHistory(
  db: Database,
  thread: Thread,
): Promise<InteractiveThreadView | null> {
  const [checkpoint] = thread.personalRunnerId
    ? await db
        .select()
        .from(runnerEvents)
        .where(eq(runnerEvents.threadId, thread.id))
        .orderBy(desc(runnerEvents.entryId))
        .limit(1)
    : await db
        .select()
        .from(questions)
        .where(eq(questions.threadId, thread.id));
  if (!checkpoint) return null;
  let missing =
    (await readWorkbenchCheckpoint(thread.storagePath, checkpoint.entryId)) !==
    checkpoint.journalIdentity;
  let offline = false;
  if (!missing) {
    if ("items" in checkpoint) return null;
    if (checkpoint.accepted) {
      if (!checkpoint.result || getActiveWorkbenchProfileId(thread.id))
        return null;
      const page = await readInteractiveEntryContext(
        thread.storagePath,
        checkpoint.entryId,
        async () => undefined,
      );
      if (
        page?.items.some(
          (item) =>
            item.kind === "assistant" &&
            Number(item.id) > checkpoint.entryId &&
            item.text.trim() === checkpoint.result?.trim(),
        )
      )
        return null;
      missing = true;
    } else if (hasPendingTurn(checkpoint.runnerId, checkpoint.id)) {
      const [online] = await db
        .select({ id: personalRunners.id })
        .from(personalRunners)
        .where(
          and(
            eq(personalRunners.id, checkpoint.runnerId),
            isNotNull(personalRunners.connectionId),
            isNull(personalRunners.revokedAt),
            gt(personalRunners.expiresAt, new Date()),
            eq(personalRunners.model, checkpoint.model),
          ),
        );
      if (online) return null;
      offline = true;
    }
  }
  const items: InteractiveTranscriptItem[] = [];
  let uncertain = false;
  if ("items" in checkpoint) items.push(...checkpoint.items);
  else {
    const events = await db
      .select()
      .from(runnerEvents)
      .where(eq(runnerEvents.threadId, thread.id))
      .orderBy(runnerEvents.entryId);
    for (const event of events) {
      items.push(event.prompt);
      if (event.accepted && event.result)
        items.push({ id: event.id, kind: "assistant", text: event.result });
      if (!event.accepted) uncertain = true;
    }
  }
  const detail = [
    missing
      ? "The original journal is missing or does not match this thread."
      : "",
    uncertain
      ? "The Runner has unsynchronized work. Check the original device before starting another turn."
      : "",
    offline
      ? "Reconnect the same Runner to synchronize its reply."
      : missing
        ? "Restore the matching journal to resume, or start a new thread."
        : "Start a new thread after checking the outcome.",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    items,
    busy: offline,
    streamingText: "",
    activeTools: [],
    queuedInputs: 0,
    pendingQuestions: [],
    beforeEntryId: null,
    hasEarlier: false,
    runFailure: { reason: "history_only", detail, retryable: false },
  };
}
