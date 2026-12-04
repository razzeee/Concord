import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { createDatabase } from "@concord/database";

export function cutoverDigest(value: unknown): string {
  const canonical = (value: unknown): unknown =>
    value instanceof Date
      ? value.toISOString()
      : Array.isArray(value)
        ? value.map(canonical)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, entry]) => [key, canonical(entry)]),
            )
          : value;
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}

// Operator-only evidence gathering. This transaction cannot mutate authority,
// renew a lease, consume an approval or reset an outbox delivery marker.
export async function assessPostgresCutover(
  db: Omit<ReturnType<typeof createDatabase>["db"], "$client">,
  fresh = false,
) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`set transaction isolation level repeatable read, read only`,
    );
    await tx.execute(sql`set local statement_timeout = '10s'`);
    const executions = (
      await tx.execute<{
        operation_id: string;
        policy_decision_id: string;
        command_digest: string;
        signed_body_digest: string | null;
        state: string;
        cancellation_operation_id: string | null;
        result: unknown;
        authority: unknown;
      }>(
        sql`select e.operation_id,e.policy_decision_id,e.command_digest,e.signed_body_digest,e.state,e.cancellation_operation_id,e.result,jsonb_build_object('commandId',c.id,'commandDigest',c.digest,'requestHash',md5(c.request::text),'commandState',c.status,'decisionId',d.id,'decisionDigest',d.command_digest,'reviewId',e.review_id,'startedAt',e.started_at,'completedAt',e.completed_at) as authority from command_executions e join command_requests c on c.id=e.command_id join command_policy_decisions d on d.id=e.policy_decision_id order by e.operation_id limit 10001`,
      )
    ).rows;
    const outbox = (
      await tx.execute(
        sql`select id,queue,payload,dispatched_at,available_at from job_outbox where queue in ('command-execute','command-cancel','command-source-reconcile','analysis-command-resume') order by id limit 10001`,
      )
    ).rows;
    const targets = (
      await tx.execute(
        sql`select execution_operation_id,descriptor_digest,state,attempts,active_delivery_id,failure_operation_id,runtime_state,source_cleanup,reconciliation,reconcile_lease_until,reconcile_generation,md5(coalesce(receipt::text,'')) as receipt_hash from command_source_targets order by execution_operation_id limit 10001`,
      )
    ).rows;
    const deliveries = (
      await tx.execute(
        sql`select request_operation_id,execution_operation_id,descriptor_digest,body_digest,action,state from command_source_deliveries order by request_operation_id limit 10001`,
      )
    ).rows;
    const queueInstalled = Boolean(
      (
        await tx.execute(
          sql`select to_regclass('pgboss.job') is not null as installed`,
        )
      ).rows[0]?.installed,
    );
    const queue = queueInstalled
      ? (
          await tx.execute(
            sql`select id,name,data,state::text,retry_count,created_on,started_on,completed_on from pgboss.job where name in ('command-execute','command-cancel','command-source-reconcile','analysis-command-resume') order by id limit 10001`,
          )
        ).rows
      : [];
    const nonExecutableCommands = (
      await tx.execute(
        sql`select c.id as command_id,c.digest as command_digest,d.id as policy_decision_id,c.status,d.outcome from command_requests c join command_policy_decisions d on d.command_id=c.id where c.status in ('policy_denied','review_denied','review_expired') and not exists (select 1 from command_executions e where e.command_id=c.id) order by c.id limit 10001`,
      )
    ).rows;
    const requests = fresh
      ? (
          await tx.execute(
            sql`select id from command_requests order by id limit 10001`,
          )
        ).rows
      : [];
    const decisions = fresh
      ? (
          await tx.execute(
            sql`select id from command_policy_decisions order by id limit 10001`,
          )
        ).rows
      : [];
    const metadata = (
      await tx.execute(
        sql`select current_database() as database,(select oid::text from pg_database where datname=current_database()) as database_oid,(select system_identifier::text from pg_control_system()) as system_identifier,pg_current_snapshot()::text as snapshot,pg_current_wal_lsn()::text as wal_position`,
      )
    ).rows[0]!;
    if (
      [
        executions,
        outbox,
        targets,
        deliveries,
        queue,
        nonExecutableCommands,
        requests,
        decisions,
      ].some((rows) => rows.length > 10000)
    )
      throw new Error("command_cutover_evidence_too_large");
    // Do not export retained command output; its digest still detects changes.
    const records = {
      databaseIdentity: {
        database: metadata.database,
        oid: metadata.database_oid,
        systemIdentifier: metadata.system_identifier,
      },
      executions: executions.map(({ result, ...row }) => ({
        ...row,
        resultDigest: cutoverDigest(result),
        resultKind:
          (result as { runtime?: { kind?: string } } | null)?.runtime?.kind ??
          null,
        hasResult: result !== null,
      })),
      outbox,
      targets,
      deliveries,
      queueInstalled,
      queue,
      nonExecutableCommands,
    };
    const assessed = fresh ? { ...records, requests, decisions } : records;
    return {
      version: "command-postgres-assessment-v1" as const,
      metadata,
      records: assessed,
      digest: cutoverDigest(assessed),
    };
  });
}
