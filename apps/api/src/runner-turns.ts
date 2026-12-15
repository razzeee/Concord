import {
  runnerTurnSchema,
  runnerQuestionSchema,
  type RunnerQuestion,
  sanitizeRunnerText,
  type runnerPulseSchema,
} from "@concord/contracts";
import {
  readWorkbenchCheckpoint,
  redactToolSecrets,
} from "@concord/agents/interactive";
import {
  runnerEvents,
  personalRunnerGrants,
  personalRunners,
  interactiveThreads,
  type createDatabase,
} from "@concord/database";
import { and, desc, eq, exists, gt, isNull } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { EventEmitter, once } from "node:events";
import { getCachedInteractiveSession } from "./interactive-workbench.js";
import type { z } from "zod";

type Turn = z.infer<typeof runnerTurnSchema>;
type Database = ReturnType<typeof createDatabase>["db"];
type Pending = {
  turn: Turn;
  grantId: string;
  claimed: boolean;
  authorize: (connectionId: string) => Promise<boolean>;
  finish: (text: string | null, parked?: RunnerQuestion) => void;
};
const pending = new Map<string, Pending>();
const pulses = new EventEmitter();

export async function confirmRunnerJournal(runnerId: string, digest: string) {
  return once(pulses, runnerId, { signal: AbortSignal.timeout(3500) }).then(
    ([journals]) => Array.isArray(journals) && journals.includes(digest),
    () => false,
  );
}

export function hasPendingTurn(runnerId: string, id: string) {
  return pending.get(runnerId)?.turn.id === id;
}

export async function latestRunnerEvent(db: Database, threadId: string) {
  const [event] = await db
    .select()
    .from(runnerEvents)
    .where(eq(runnerEvents.threadId, threadId))
    .orderBy(desc(runnerEvents.entryId))
    .limit(1);
  return event;
}

export async function dispatchRunnerTurn(
  db: Database,
  runnerId: string,
  grantId: string,
  storagePath: string,
  input: Omit<Turn, "id">,
  signal: AbortSignal,
  authorize: Pending["authorize"],
  answered?: { id: string; response: NonNullable<Turn["resume"]>["response"] },
) {
  const previous = await latestRunnerEvent(db, input.threadId);
  if (previous?.parked || answered) {
    if (
      !previous?.parked ||
      previous.id !== answered?.id ||
      previous.parked.grantId !== grantId ||
      previous.parked.actorId !== input.actorId ||
      previous.runnerId !== runnerId ||
      previous.model !== input.model
    )
      throw new Error("Unmatched Runner question");
    input.resume = {
      digest: previous.parked.digest,
      response: answered.response,
    };
    input.messages = [];
  }
  const turn = runnerTurnSchema.parse({ ...input, id: crypto.randomUUID() });
  if (pending.has(runnerId) || signal.aborted)
    throw new Error("Personal runner unavailable");
  const view = await (
    await getCachedInteractiveSession(turn.threadId)
  )?.snapshot();
  const user = view?.items.findLast((item) =>
    answered
      ? item.toolCallId === answered.id &&
        (item.kind === "question" || item.kind === "tool_result")
      : item.kind === "user",
  );
  const entryId = view?.lastEntryId;
  if (!entryId || !user) throw new Error("Missing Runner submission");
  const journalIdentity = await readWorkbenchCheckpoint(storagePath, entryId);
  if (!journalIdentity) throw new Error("Missing Runner journal");
  const prompt = {
    id: user.id,
    kind: user.kind,
    author: user.author,
    text: sanitizeRunnerText(
      redactToolSecrets(user.submittedText ?? user.text),
    ),
  };
  await db.insert(runnerEvents).values({
    id: turn.id,
    runnerId,
    threadId: turn.threadId,
    entryId,
    journalIdentity,
    model: turn.model,
    prompt,
  });
  if (pending.has(runnerId) || signal.aborted)
    throw new Error("Personal runner unavailable");
  return new Promise<
    string | { id: string; questions: RunnerQuestion["questions"] }
  >((resolve, reject) => {
    const abort = () => finish(null);
    function finish(text: string | null, parked?: RunnerQuestion) {
      if (pending.get(runnerId)?.turn !== turn) return;
      pending.delete(runnerId);
      signal.removeEventListener("abort", abort);
      if (parked) resolve({ id: turn.id, questions: parked.questions });
      else if (text) resolve(text);
      else reject(new Error("Personal runner unavailable"));
    }
    pending.set(runnerId, {
      turn,
      grantId,
      claimed: false,
      authorize: async (connectionId) =>
        (await readWorkbenchCheckpoint(storagePath, entryId)) ===
          journalIdentity && (await authorize(connectionId)),
      finish,
    });
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function exchangeRunnerTurn(
  db: Database,
  id: string,
  connectionId: string,
  model: string | undefined,
  result: z.infer<typeof runnerPulseSchema>["result"],
  journals?: string[],
) {
  pulses.emit(id, journals);
  const entry = pending.get(id);
  if (!model) return;
  if (result && result.id !== entry?.turn.id) {
    const [receipt] = await db
      .select({ result: runnerEvents.result, parked: runnerEvents.parked })
      .from(runnerEvents)
      .where(
        and(
          eq(runnerEvents.runnerId, id),
          eq(runnerEvents.id, result.id),
          eq(runnerEvents.model, model),
          eq(runnerEvents.accepted, true),
        ),
      );
    if (
      receipt &&
      receipt.result === clean(result.text) &&
      isDeepStrictEqual(
        receipt.parked ? runnerQuestionSchema.parse(receipt.parked) : undefined,
        result.parked,
      )
    )
      return { acknowledged: result.id };
    return { rejected: result.id };
  }
  if (!entry || entry.turn.model !== model || (result && !entry.claimed))
    return;
  if (!(await entry.authorize(connectionId).catch(() => false))) {
    entry.finish(null);
    return result ? { rejected: result.id } : undefined;
  }
  if (pending.get(id) !== entry) return;
  if (!entry.claimed) {
    if (entry.turn.resume && !journals?.includes(entry.turn.resume.digest)) {
      entry.finish(null);
      return;
    }
    entry.claimed = true;
    return { turn: entry.turn };
  }
  if (!result) return;
  const text = clean(result.text);
  const parked = result.parked;
  if (entry.turn.resume && !text && !parked) {
    entry.finish(null);
    return { rejected: result.id };
  }
  if (
    parked &&
    (text !== null ||
      !entry.turn.actorId ||
      JSON.stringify(parked, (_, v) =>
        typeof v === "string" ? clean(v) : v,
      ) !== JSON.stringify(parked))
  ) {
    entry.finish(null);
    return { rejected: result.id };
  }
  const [accepted] = await db
    .update(runnerEvents)
    .set({
      result: text,
      accepted: true,
      parked: parked
        ? { ...parked, grantId: entry.grantId, actorId: entry.turn.actorId! }
        : null,
    })
    .where(
      and(
        eq(runnerEvents.id, result.id),
        eq(runnerEvents.accepted, false),
        exists(
          db
            .select({ id: personalRunners.id })
            .from(personalRunners)
            .innerJoin(
              personalRunnerGrants,
              eq(personalRunnerGrants.runnerId, personalRunners.id),
            )
            .innerJoin(
              interactiveThreads,
              and(
                eq(interactiveThreads.id, entry.turn.threadId),
                eq(
                  interactiveThreads.workspaceId,
                  personalRunnerGrants.workspaceId,
                ),
              ),
            )
            .where(
              and(
                eq(personalRunners.id, id),
                eq(personalRunnerGrants.id, entry.grantId),
                eq(personalRunners.connectionId, connectionId),
                isNull(personalRunners.revokedAt),
                gt(personalRunners.expiresAt, new Date()),
                eq(personalRunners.model, model),
                eq(interactiveThreads.personalRunnerId, id),
                eq(interactiveThreads.status, "active"),
              ),
            ),
        ),
      ),
    )
    .returning({ id: runnerEvents.id });
  if (!accepted) return;
  entry.finish(text, parked);
  return { acknowledged: result.id };
}

function clean(text: string | null) {
  return text && sanitizeRunnerText(redactToolSecrets(text));
}
