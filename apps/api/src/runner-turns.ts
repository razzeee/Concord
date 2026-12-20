import { configuredWorktreeRoot } from "./worktree-root.js";
import {
  runnerTurnSchema,
  runnerQuestionSchema,
  type RunnerQuestion,
  sanitizeRunnerText,
  type runnerPulseSchema,
} from "@werkli/contracts";
import {
  readWorkbenchCheckpoint,
  redactToolSecrets,
} from "@werkli/agents/interactive";
import {
  aiUsageCalls as calls,
  type workspaceAgentProfiles,
  runnerEvents,
  personalRunnerGrants,
  personalRunners,
  interactiveThreads,
  type createDatabase,
} from "@werkli/database";
import { and, desc, eq, exists, gt, isNull, lt } from "drizzle-orm";
import { loadWorkspaceAccess } from "@werkli/auth";
import { decideWorkspaceAction } from "@werkli/policy";
import { runnerConnection } from "./personal-runner-access.js";
import { syncRunnerTranscripts } from "./agentsview-archive.js";
import { isDeepStrictEqual } from "node:util";
import { EventEmitter, once } from "node:events";
import { getCachedInteractiveSession } from "./interactive-workbench.js";
import type { z } from "zod";
import { reserve, release } from "./runner-capacity.js";
import { ExtensionHttpError } from "./extension-http-error.js";

type Turn = z.infer<typeof runnerTurnSchema>;
type Database = ReturnType<typeof createDatabase>["db"];
type Pending = {
  runnerId: string;
  turn: Turn;
  grantId: string;
  attempt: typeof calls.$inferInsert;
  claimed: boolean;
  authorize: (connectionId: string) => Promise<boolean>;
  finish: (text: string | null, parked?: RunnerQuestion) => void;
};
const pending = new Map<string, Pending>();
const pulses = new EventEmitter();

async function publish(db: Database, workspaceId: string, threadId: string) {
  if (workspaceId !== process.env.AGENTSVIEW_WORKSPACE_ID) return;
  await syncRunnerTranscripts(
    db,
    configuredWorktreeRoot(),
    workspaceId,
    threadId,
  ).catch(() => {
    console.error(`Could not export Runner thread ${threadId} to AgentsView`);
  });
}

export async function confirmRunnerJournal(runnerId: string, digest: string) {
  return once(pulses, runnerId, { signal: AbortSignal.timeout(3500) }).then(
    ([journals]) => Array.isArray(journals) && journals.includes(digest),
    () => false,
  );
}

export function hasPendingTurn(runnerId: string, id: string) {
  return pending.get(id)?.runnerId === runnerId;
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
  {
    profile,
    actorId,
  }: { profile: typeof workspaceAgentProfiles.$inferSelect; actorId: string },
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
  const turn = runnerTurnSchema.parse({
    ...input,
    workspaceId: profile.workspaceId,
    id: crypto.randomUUID(),
  });
  if (signal.aborted) throw new Error("Personal runner unavailable");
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
  if (signal.aborted) throw new Error("Personal runner unavailable");
  return new Promise<
    string | { id: string; questions: RunnerQuestion["questions"] }
  >((resolve, reject) => {
    const abort = () => finish(null);
    function finish(text: string | null, parked?: RunnerQuestion) {
      if (!pending.delete(turn.id)) return;
      signal.removeEventListener("abort", abort);
      if (parked) resolve({ id: turn.id, questions: parked.questions });
      else if (text) resolve(text);
      else reject(new Error("Personal runner unavailable"));
    }
    pending.set(turn.id, {
      runnerId,
      turn,
      grantId,
      attempt: {
        callId: turn.id,
        workspaceId: profile.workspaceId,
        runId: turn.threadId,
        kind: "workbench",
        profileId: profile.id,
        ownerUserId: profile.ownerUserId,
        provider: profile.provider,
        model: turn.model,
        actorId,
        runnerId,
        runnerGrantId: grantId,
      },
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
  if (!model) return;
  const entry = result
    ? pending.get(result.id)
    : Array.from(pending.values()).find(
        (p) => p.runnerId === id && p.turn.model === model && !p.claimed,
      );
  const authorized = (threadId: string, grantId: string) =>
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
            eq(interactiveThreads.id, threadId),
            eq(
              interactiveThreads.workspaceId,
              personalRunnerGrants.workspaceId,
            ),
          ),
        )
        .where(
          and(
            eq(personalRunners.id, id),
            eq(personalRunnerGrants.id, grantId),
            eq(personalRunners.connectionId, connectionId),
            isNull(personalRunners.revokedAt),
            gt(personalRunners.expiresAt, new Date()),
            eq(personalRunners.model, model),
            eq(interactiveThreads.personalRunnerId, id),
            eq(interactiveThreads.status, "active"),
          ),
        ),
    );
  const usage = result?.usage;
  if (result && entry?.runnerId !== id) {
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
    ) {
      if (usage) {
        const [attempt] = await db
          .select()
          .from(calls)
          .where(
            and(
              eq(calls.callId, result.id),
              eq(calls.runnerId, id),
              eq(calls.workspaceId, usage.workspaceId),
              eq(calls.model, model),
            ),
          );
        if (!attempt?.actorId) return { rejected: result.id };
        if (usage.revision > attempt.revision) {
          const access = await loadWorkspaceAccess(
            db,
            attempt.actorId,
            usage.workspaceId,
          );
          const lease = await runnerConnection(
            db,
            usage.workspaceId,
            attempt.actorId,
            id,
            model,
            true,
          );
          if (
            !access ||
            access.archived ||
            decideWorkspaceAction(
              access.roles,
              access.capabilities,
              "engineering.use",
              access.archived,
            ).outcome !== "allow" ||
            lease?.connectionId !== connectionId ||
            lease.grantId !== attempt.runnerGrantId
          )
            return { rejected: result.id };
          const [updated] = await db
            .update(calls)
            .set({ ...usage, reportedAt: new Date() })
            .where(
              and(
                eq(calls.callId, result.id),
                lt(calls.revision, usage.revision),
                authorized(attempt.runId, lease.grantId),
              ),
            )
            .returning({ id: calls.callId });
          if (!updated) return { rejected: result.id };
          await publish(db, usage.workspaceId, attempt.runId);
        }
      }
      return { acknowledged: result.id };
    }
    await db.transaction((tx) => release(tx, id, result.id, "turn", false));
    return { rejected: result.id };
  }
  if (!entry || entry.turn.model !== model || (result && !entry.claimed))
    return;
  if (result && usage && usage.workspaceId !== entry.attempt.workspaceId)
    return { rejected: result.id };
  if (!(await entry.authorize(connectionId).catch(() => false))) {
    if (result)
      await db.transaction((tx) => release(tx, id, result.id, "turn", false));
    entry.finish(null);
    return result ? { rejected: result.id } : undefined;
  }
  if (pending.get(entry.turn.id) !== entry) return;
  if (!entry.claimed) {
    if (entry.turn.resume && !journals?.includes(entry.turn.resume.digest)) {
      entry.finish(null);
      return;
    }
    try {
      const admitted = await db.transaction(async (tx) => {
        const reserved = await reserve(tx, id, entry.turn.id, {
          kind: "turn",
          connectionId,
          grantId: entry.grantId,
        });
        if (reserved) await tx.insert(calls).values(entry.attempt);
        return reserved;
      });
      if (!admitted) return;
    } catch (error) {
      if (!(error instanceof ExtensionHttpError)) throw error;
      if (error.errorCode === "runner_capacity") return;
      entry.finish(null);
      return;
    }
    if (!pending.has(entry.turn.id)) {
      await db.transaction((tx) =>
        release(tx, id, entry.turn.id, "turn", false),
      );
      return;
    }
    entry.claimed = true;
    return { turn: entry.turn };
  }
  if (!result) return;
  const text = clean(result.text);
  const parked = result.parked;
  if (entry.turn.resume && !text && !parked) {
    await db.transaction((tx) => release(tx, id, result.id, "turn", false));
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
    await db.transaction((tx) => release(tx, id, result.id, "turn", false));
    entry.finish(null);
    return { rejected: result.id };
  }
  const accepted = await db.transaction(async (tx) => {
    const [saved] = await tx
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
          authorized(entry.turn.threadId, entry.grantId),
        ),
      )
      .returning({ id: runnerEvents.id });
    if (saved && usage)
      await tx
        .update(calls)
        .set({ ...usage, reportedAt: new Date() })
        .where(
          and(
            eq(calls.callId, result.id),
            eq(calls.workspaceId, usage.workspaceId),
            eq(calls.runnerId, id),
            lt(calls.revision, usage.revision),
          ),
        );
    if (saved) await release(tx, id, result.id, "turn", !!text || !!parked);
    return saved;
  });
  if (!accepted) return;
  entry.finish(text, parked);
  await publish(db, entry.attempt.workspaceId, entry.turn.threadId);
  return { acknowledged: result.id };
}

function clean(text: string | null) {
  return text && sanitizeRunnerText(redactToolSecrets(text));
}
