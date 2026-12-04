import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import {
  createDatabase,
  migrateDatabase,
} from "../../packages/database/dist/index.js";
import {
  initializePilotInstallation,
  bootstrapPilotUsers,
} from "../../packages/auth/dist/pilot.js";
import {
  initializeWorkerQueues,
  createWorkerQueues,
  createPenpotQueues,
} from "../../apps/worker/dist/queue-bootstrap.js";
import { createPilotWorkspace } from "../../apps/api/dist/workspace-creation.js";
import { assessPostgresCutover } from "../../packages/commands/dist/runtime-cutover.js";
import { transitionPilotMaintenance } from "../../packages/commands/dist/maintenance.js";
import { loadServiceSecrets } from "./service-config.mjs";
import { createForgejoProvider } from "../../packages/git/dist/forgejo.js";
import { createRequire } from "node:module";
const { PgBoss } = createRequire(
  new URL("../../apps/worker/package.json", import.meta.url),
)("pg-boss");
const ADMIN_ACTIONS = new Set([
  "identity",
  "assess_pg",
  "migrate",
  "database-role",
  "queues",
]);

export function usesDatabaseAdmin(action) {
  return ADMIN_ACTIONS.has(action);
}

export async function applicationTask(input, dependencies = {}) {
  if (
    !input ||
    Object.keys(input).some(
      (key) =>
        ![
          "action",
          "installation",
          "passwords",
          "passwordRefs",
          "providerToken",
          "transition",
          "fixtureId",
          "database",
          "workspaceId",
          "workspaces",
          "marker",
          "repositoryName",
        ].includes(key),
    )
  )
    throw Error("application_task_invalid");
  if (input.action === "forgejo-identity") {
    if (
      typeof input.providerToken !== "string" ||
      !input.providerToken.length ||
      input.providerToken.length > 8192 ||
      // oxlint-disable-next-line no-control-regex
      /[\x00-\x1f\x7f]/.test(input.providerToken)
    )
      throw Error("application_provider_token_invalid");
    const response = await (dependencies.fetch ?? fetch)(
      "http://forgejo:3000/api/v1/user",
      {
        headers: { authorization: `token ${input.providerToken}` },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) throw Error("application_provider_identity_unverified");
    const user = await response.json();
    if (
      !Number.isSafeInteger(user.id) ||
      user.id < 1 ||
      user.login !== "concord-provider" ||
      user.is_admin !== false
    )
      throw Error("application_provider_identity_changed");
    return { accountId: user.id, username: user.login };
  }
  const priorPassword = process.env.PGPASSWORD;
  const databasePassword = process.env.PGPASSWORD;
  if (input.action === "managed-repository") {
    if (
      typeof process.env.PROVISIONING_FORGEJO_URL !== "string" ||
      typeof process.env.PROVISIONING_FORGEJO_TOKEN !== "string" ||
      typeof input.repositoryName !== "string" ||
      typeof input.marker !== "string"
    )
      throw Error("application_provider_configuration_missing");
    return await createForgejoProvider(
      process.env.PROVISIONING_FORGEJO_URL,
      process.env.PROVISIONING_FORGEJO_TOKEN,
    ).ensureWorkspaceRepository({
      name: input.repositoryName,
      marker: input.marker,
    });
  }
  if (usesDatabaseAdmin(input.action)) {
    if (!process.env.DATABASE_ADMIN_PASSWORD || !process.env.DATABASE_ADMIN_URL)
      throw Error("application_database_admin_missing");
    process.env.PGPASSWORD = process.env.DATABASE_ADMIN_PASSWORD;
  }
  const database = createDatabase(
    usesDatabaseAdmin(input.action)
      ? process.env.DATABASE_ADMIN_URL
      : undefined,
  );
  try {
    const identity = (
      await database.pool.query(
        "select current_database() as name,(select oid::text from pg_database where datname=current_database()) as oid,(select system_identifier::text from pg_control_system()) as system_identifier",
      )
    ).rows[0];
    if (
      (input.database ||
        !["identity", "database-role"].includes(input.action)) &&
      (!input.database ||
        ["name", "oid", "system_identifier"].some(
          (key) => identity[key] !== input.database[key],
        ))
    )
      throw Error("application_database_changed");
    switch (input.action) {
      case "identity":
        return identity;
      case "migrate":
        await migrateDatabase(
          process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL,
        );
        return { database: identity, migrated: true };
      case "database-role": {
        const role = "concord_app";
        const password = databasePassword;
        if (!password || !process.env.DATABASE_ADMIN_URL)
          throw Error("application_database_admin_missing");
        const client = await database.pool.connect();
        try {
          await client.query(
            "select pg_advisory_lock(hashtextextended($1,0))",
            [`concord-pilot-role:${role}`],
          );
          try {
            await client.query(
              "create role concord_app login nosuperuser nocreatedb nocreaterole noreplication",
            );
          } catch (error) {
            if (error?.code !== "42710") throw error;
          }
          const roleState = (
            await client.query(
              "select rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication from pg_roles where rolname='concord_app'",
            )
          ).rows[0];
          if (
            !roleState ||
            !roleState.rolcanlogin ||
            roleState.rolsuper ||
            roleState.rolcreatedb ||
            roleState.rolcreaterole ||
            roleState.rolreplication
          )
            throw Error("application_database_role_conflict");
          // ALTER ROLE's password grammar does not accept a bind parameter.
          // Ask PostgreSQL to quote the value, rather than interpolating it in
          // application code or placing it in a command argument.
          const statement = (
            await client.query(
              "select format('alter role concord_app password %L', $1) as statement",
              [password],
            )
          ).rows[0]?.statement;
          if (typeof statement !== "string")
            throw Error("application_database_role_conflict");
          await client.query(statement);
          await client.query(
            "grant connect on database concord to concord_app",
          );
          await client.query("grant usage on schema public to concord_app");
          await client.query(
            "grant execute on function pg_catalog.pg_control_system() to concord_app",
          );
          await client.query(
            "grant select,insert,update,delete on all tables in schema public to concord_app",
          );
          await client.query(
            "grant usage,select,update on all sequences in schema public to concord_app",
          );
          await client.query(
            "alter default privileges in schema public grant select,insert,update,delete on tables to concord_app",
          );
          await client.query(
            "alter default privileges in schema public grant usage,select,update on sequences to concord_app",
          );
          return { role, superuser: false, createdb: false, createrole: false };
        } finally {
          await client.query("select pg_advisory_unlock_all()");
          client.release();
        }
      }
      case "initialize":
        return await initializePilotInstallation(
          database.db,
          input.installation,
        );
      case "assess_pg":
        return await assessPostgresCutover(database.db, true);
      case "maintenance":
        return await transitionPilotMaintenance(database.db, input.transition);
      case "maintenance-state": {
        const state = (
          await database.pool.query(
            'select id,generation,phase,owner,drain_operations as "drainOperations" from pilot_installations where id=$1',
            [input.installation.id],
          )
        ).rows[0];
        if (!state) throw Error("pilot_installation_missing");
        const unsettled = (
          await database.pool.query(
            "select exists(select 1 from command_executions where state in ('queued','running')) or exists(select 1 from command_source_targets where source_cleanup <> 'completed' or reconcile_lease_until is not null) or exists(select 1 from command_source_deliveries where state='in_flight') as unsettled",
          )
        ).rows[0].unsettled;
        return { state, unsettled };
      }
      case "fixture-cleanup": {
        if (
          !Array.isArray(input.workspaces) ||
          input.workspaces.length !== 2 ||
          new Set(input.workspaces).size !== 2
        )
          throw Error("pilot_cleanup_scope_invalid");
        const owned = (
          await database.pool.query(
            "select id,identity from pilot_fixture_receipts where installation_id=$1 and kind='workspace' and id=any($2::uuid[])",
            [input.installation.id, input.workspaces],
          )
        ).rows;
        if (
          owned.length !== 2 ||
          owned.some((row) => row.identity.workspaceId !== row.id)
        )
          throw Error("pilot_cleanup_scope_invalid");
        const executions = (
          await database.pool.query(
            "select e.operation_id,e.workspace_id,e.state,e.result,t.source_cleanup,t.runtime_state,t.reconcile_lease_until from command_executions e left join command_source_targets t on t.execution_operation_id=e.operation_id where e.workspace_id=any($1::uuid[]) order by e.operation_id",
            [input.workspaces],
          )
        ).rows;
        const deliveries = (
          await database.pool.query(
            "select count(*)::int as count from command_source_deliveries where workspace_id=any($1::uuid[]) and state='in_flight'",
            [input.workspaces],
          )
        ).rows[0].count;
        if (
          !executions.length ||
          deliveries ||
          executions.some(
            (row) =>
              ["queued", "running"].includes(row.state) ||
              row.source_cleanup !== "completed" ||
              row.reconcile_lease_until !== null ||
              (row.runtime_state !== "not_started" &&
                row.result?.cleanup !== "completed"),
          )
        )
          throw Error("pilot_cleanup_unsettled");
        return {
          fixtureId: input.fixtureId,
          state: "verified",
          sourceCleanup: "completed",
          workspaceCleanup: "completed",
          operations: executions.map((row) => row.operation_id),
          workspaces: input.workspaces,
        };
      }
      case "onboard":
        return await bootstrapPilotUsers(
          database.db,
          input.installation.id,
          input.passwords ?? {
            administrator: process.env.PILOT_ADMIN_PASSWORD,
            reviewer: process.env.PILOT_REVIEWER_PASSWORD,
          },
        );
      case "workspace":
        return await database.db.transaction((tx) =>
          createPilotWorkspace(tx, input.installation.id, input.fixtureId),
        );
      case "verify-workspace":
        return await database.db.transaction((tx) =>
          createPilotWorkspace(
            tx,
            input.installation.id,
            input.fixtureId,
            false,
          ),
        );
      case "verify-users": {
        const row = (
          await database.pool.query(
            "select i.administrator_id,i.reviewer_id,a.email as administrator_email,a.is_administrator,r.email as reviewer_email,r.is_administrator as reviewer_is_administrator from pilot_installations i join users a on a.id=i.administrator_id join users r on r.id=i.reviewer_id where i.id=$1",
            [input.installation.id],
          )
        ).rows[0];
        if (
          !row ||
          row.administrator_email !== "admin@concord.invalid" ||
          row.is_administrator !== true ||
          row.reviewer_email !== "reviewer@concord.invalid" ||
          row.reviewer_is_administrator !== false
        )
          throw Error("pilot_user_identity_changed");
        return {
          administratorId: row.administrator_id,
          reviewerId: row.reviewer_id,
        };
      }
      case "queues": {
        const client = await database.pool.connect();
        const hash = createHash("sha256")
          .update(`queues:${input.installation.id}`)
          .digest("hex");
        const receiptId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
        try {
          await client.query(
            "select pg_advisory_lock(hashtextextended($1,0))",
            [`concord-pilot-queues:${input.installation.id}`],
          );
          const receipt = (
            await client.query(
              "select * from pilot_fixture_receipts where id=$1",
              [receiptId],
            )
          ).rows[0];
          const present = (
            await client.query(
              "select to_regclass('pgboss.job') is not null as present",
            )
          ).rows[0].present;
          if (!receipt && present) throw Error("pilot_queue_schema_unowned");
          if (
            receipt &&
            (receipt.installation_id !== input.installation.id ||
              receipt.kind !== "queue-schema")
          )
            throw Error("pilot_queue_receipt_changed");
          if (!receipt)
            await client.query(
              "insert into pilot_fixture_receipts(id,installation_id,kind,identity) values($1,$2,'queue-schema',$3)",
              [
                receiptId,
                input.installation.id,
                { state: "intent", database: identity },
              ],
            );
          const adapter = {
            executeSql: (text, values) => client.query(text, values),
          };
          if (!present) await initializeWorkerQueues(adapter);
          else {
            const queues = new PgBoss({
              db: adapter,
              migrate: false,
              schedule: false,
              supervise: false,
              useListenNotify: false,
            });
            await createWorkerQueues(queues);
            await createPenpotQueues(queues);
          }
          await client.query("grant usage on schema pgboss to concord_app");
          await client.query(
            "grant select,insert,update,delete on all tables in schema pgboss to concord_app",
          );
          await client.query(
            "grant usage,select,update on all sequences in schema pgboss to concord_app",
          );
          await client.query(
            "grant execute on all functions in schema pgboss to concord_app",
          );
          const queues = (
            await client.query("select name from pgboss.queue order by name")
          ).rows;
          const jobs = (
            await client.query("select count(*)::int as count from pgboss.job")
          ).rows[0].count;
          if (jobs !== 0) throw Error("pilot_queue_not_empty");
          const result = { state: "verified", database: identity, queues };
          await client.query(
            "update pilot_fixture_receipts set identity=$2 where id=$1",
            [receiptId, result],
          );
          return {
            receiptId,
            ...result,
            queueDigest: createHash("sha256")
              .update(JSON.stringify({ queues, jobs }))
              .digest("hex"),
          };
        } finally {
          await client.query("select pg_advisory_unlock_all()");
          client.release();
        }
      }
      default:
        throw Error("application_task_invalid");
    }
  } finally {
    await database.pool.end();
    if (priorPassword === undefined) delete process.env.PGPASSWORD;
    else process.env.PGPASSWORD = priorPassword;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await loadServiceSecrets("pilot-tool");
    let bytes = 0;
    const chunks = [];
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > 1048576) throw Error("application_task_too_large");
      chunks.push(chunk);
    }
    process.stdout.write(
      JSON.stringify(
        await applicationTask(
          JSON.parse(Buffer.concat(chunks).toString("utf8")),
        ),
      ) + "\n",
    );
  } catch {
    console.error("pilot_application_task_refused");
    process.exitCode = 3;
  }
}
