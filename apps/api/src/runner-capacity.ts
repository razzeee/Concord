import {
  defaultRunnerSettings,
  runnerReservation,
  runnerWaitMessage,
  type RunnerJob,
} from "@concord/contracts";
import {
  personalRunnerGrants,
  personalRunners as runners,
  type createDatabase,
} from "@concord/database";
import { and, eq } from "drizzle-orm";
import { ExtensionHttpError } from "./extension-http-error.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Runner = typeof runners.$inferSelect;

export function capacityBlock(
  runner: Pick<Runner, "settings" | "reservations">,
  kind: RunnerJob,
) {
  const { limits } = runner.settings ?? defaultRunnerSettings;
  if (limits.paused) return "paused";
  const hour = new Date().getUTCHours();
  const { startUtc: start, endUtc: end } = limits;
  if (start < end ? hour < start || hour >= end : hour < start && hour >= end)
    return "hours";
  const jobs = Object.values(runner.reservations);
  if (jobs.length >= limits.concurrency) return "concurrency";
  const required = { ...runnerReservation[kind] };
  for (const job of jobs) {
    const cost = runnerReservation[job];
    required.cpu += cost.cpu;
    required.memoryMiB += cost.memoryMiB;
    required.diskMiB += cost.diskMiB;
  }
  if (required.cpu > limits.cpu) return "cpu";
  if (required.memoryMiB > limits.memoryMiB) return "memory";
  if (required.diskMiB > limits.diskMiB) return "disk";
  return null;
}

export function requireCapacity(
  runner: Pick<Runner, "settings" | "reservations">,
  kind: RunnerJob,
) {
  const reason = capacityBlock(runner, kind);
  if (reason)
    throw new ExtensionHttpError(
      409,
      "runner_capacity",
      runnerWaitMessage[reason],
    );
}

export async function reserve(
  tx: Transaction,
  id: string,
  jobId: string,
  job:
    | { kind: "worktree"; tracked: boolean }
    | { kind: "turn"; connectionId: string; grantId: string },
) {
  const [runner] = await tx
    .select()
    .from(runners)
    .where(eq(runners.id, id))
    .for("update");
  if (
    !runner ||
    runner.revokedAt ||
    !runner.connectionId ||
    runner.expiresAt <= new Date() ||
    (job.kind === "turn" && job.connectionId !== runner.connectionId) ||
    runner.reservations[jobId]
  )
    return false;
  if (job.kind === "turn") {
    const [grant] = await tx
      .select({ id: personalRunnerGrants.id })
      .from(personalRunnerGrants)
      .where(
        and(
          eq(personalRunnerGrants.runnerId, id),
          eq(personalRunnerGrants.id, job.grantId),
        ),
      )
      .for("share");
    if (!grant)
      throw new ExtensionHttpError(
        403,
        "runner_access",
        "Runner access denied.",
      );
  }
  requireCapacity(runner, job.kind);
  if (job.kind === "worktree" && !job.tracked) {
    if (runner.settings)
      throw new ExtensionHttpError(
        409,
        "runner_upgrade",
        "Upgrade the runner CLI to use capacity limits.",
      );
    return true;
  }
  await tx
    .update(runners)
    .set({ reservations: { ...runner.reservations, [jobId]: job.kind } })
    .where(eq(runners.id, id));
  return true;
}

export async function release(
  tx: Transaction,
  id: string,
  jobId: string,
  kind: RunnerJob,
  success: boolean,
) {
  const [runner] = await tx
    .select()
    .from(runners)
    .where(eq(runners.id, id))
    .for("update");
  if (runner?.reservations[jobId] !== kind) return false;
  delete runner.reservations[jobId];
  await tx
    .update(runners)
    .set({
      reservations: runner.reservations,
      failures: success
        ? runner.failures
        : [{ kind, at: new Date().toISOString() }, ...runner.failures].slice(
            0,
            5,
          ),
    })
    .where(eq(runners.id, id));
  return true;
}
