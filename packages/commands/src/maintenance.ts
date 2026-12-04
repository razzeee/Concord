import { eq, sql } from "drizzle-orm";
import { pilotInstallations, type createDatabase } from "@concord/database";
import { assertEmergencyOpen } from "../../../scripts/concord-setup/emergency-gate.mjs";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Owner = {
  bootId: string;
  pid: number;
  startTime: string;
  pidNamespace: string;
} | null;
const uuid = (value: string) =>
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );

export class CommandMaintenance extends Error {
  readonly statusCode = 503;
  readonly code = "command_maintenance";
  constructor() {
    super("command_maintenance");
  }
}

export async function lockPilotState(
  tx: Transaction,
  environment: NodeJS.ProcessEnv = process.env,
  emergency?: () => Promise<void>,
) {
  const id = environment.CONCORD_INSTALLATION_ID;
  if (!id) return undefined;
  if (!uuid(id)) throw new CommandMaintenance();
  await (
    emergency ??
    (async () => {
      await assertEmergencyOpen(
        "/etc/concord/deployments/concord-pilot/maintenance/emergency",
        id,
      );
    })
  )();
  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended(${`concord-maintenance:${id}`},0))`,
  );
  const [state] = await tx
    .select()
    .from(pilotInstallations)
    .where(eq(pilotInstallations.id, id));
  if (!state) throw new CommandMaintenance();
  return state;
}

export async function assertPilotAdmission(
  tx: Transaction,
  operationId?: string,
  environment: NodeJS.ProcessEnv = process.env,
  emergency?: () => Promise<void>,
) {
  const state = await lockPilotState(tx, environment, emergency);
  if (
    state &&
    state.phase !== "normal" &&
    !(
      state.phase === "draining" &&
      operationId &&
      state.drainOperations.includes(operationId)
    )
  )
    throw new CommandMaintenance();
}

export async function assertPilotRecovery(
  tx: Transaction,
  environment: NodeJS.ProcessEnv = process.env,
) {
  const state = await lockPilotState(tx, environment);
  if (state && !["normal", "draining"].includes(state.phase))
    throw new CommandMaintenance();
}

// Operator-only; no API route exposes transitions. The root coordinator publishes
// its closed-ingress/file-lock boundary before requesting a DB transition.
export async function transitionPilotMaintenance(
  db: Database,
  input: {
    id: string;
    generation: number;
    phase: "draining" | "physical" | "restoring" | "normal" | "blocked";
    owner: Owner;
  },
) {
  if (
    !uuid(input.id) ||
    !Number.isSafeInteger(input.generation) ||
    input.generation < 1 ||
    (input.owner &&
      (!uuid(input.owner.bootId) ||
        !Number.isSafeInteger(input.owner.pid) ||
        input.owner.pid < 1 ||
        !/^\d+$/.test(input.owner.startTime) ||
        !/^\d+$/.test(input.owner.pidNamespace)))
  )
    throw new CommandMaintenance();
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`concord-maintenance:${input.id}`},0))`,
    );
    const [current] = await tx
      .select()
      .from(pilotInstallations)
      .where(eq(pilotInstallations.id, input.id))
      .for("update");
    if (!current || current.generation !== input.generation)
      throw new CommandMaintenance();
    const allowed: Record<string, string[]> = {
      initializing: ["restoring", "blocked"],
      normal: ["draining", "blocked"],
      draining: ["physical", "restoring", "blocked"],
      physical: ["restoring", "blocked"],
      restoring: ["normal", "draining", "blocked"],
      blocked: [],
    };
    if (!allowed[current.phase]?.includes(input.phase))
      throw new CommandMaintenance();
    if (
      current.phase === "restoring" &&
      input.phase === "draining" &&
      current.owner
    )
      throw new CommandMaintenance();
    if (
      (input.phase === "physical" && !input.owner) ||
      (input.phase === "normal" && input.owner)
    )
      throw new CommandMaintenance();
    let operations = current.drainOperations;
    if (input.phase === "draining") {
      operations = (
        await tx.execute<{ operation_id: string }>(
          sql`select operation_id from command_executions where state in ('queued','running') or exists(select 1 from command_source_targets t where t.execution_operation_id=command_executions.operation_id and t.source_cleanup <> 'completed') order by operation_id limit 10001`,
        )
      ).rows.map((row) => row.operation_id);
      if (operations.length > 10000) throw new CommandMaintenance();
    }
    if (["physical", "normal", "restoring"].includes(input.phase)) {
      const unsettled = (
        await tx.execute<{ unsettled: boolean }>(
          sql`select exists(select 1 from command_executions where state in ('queued','running')) or exists(select 1 from command_source_targets where source_cleanup <> 'completed' or reconcile_lease_until is not null) or exists(select 1 from command_source_deliveries where state='in_flight') as unsettled`,
        )
      ).rows[0]?.unsettled;
      if (unsettled) throw new CommandMaintenance();
      if (input.phase === "normal") operations = [];
    }
    const [updated] = await tx
      .update(pilotInstallations)
      .set({
        phase: input.phase,
        generation: current.generation + 1,
        owner: input.owner,
        drainOperations: operations,
      })
      .where(eq(pilotInstallations.id, input.id))
      .returning();
    return updated!;
  });
}
