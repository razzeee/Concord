import { hash } from "argon2";
import { eq, sql } from "drizzle-orm";
import {
  pilotInstallations,
  users,
  type createDatabase,
} from "@concord/database";
import { bootstrapAdministrator } from "./bootstrap-administrator.js";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;
type Installation = {
  id: string;
  planHash: string;
  sourceHash: string;
  database: { name: string; oid: string; system_identifier: string };
};
const uuid = (value: string) =>
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );

export async function initializePilotInstallation(
  db: Database,
  input: Installation,
) {
  if (
    !uuid(input.id) ||
    ![input.planHash, input.sourceHash].every((value) =>
      /^[a-f0-9]{64}$/.test(value),
    )
  )
    throw Error("pilot_identity_invalid");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('concord-pilot-installation',0))`,
    );
    const actual = (
      await tx.execute<{
        name: string;
        oid: string;
        system_identifier: string;
      }>(
        sql`select current_database() as name,(select oid::text from pg_database where datname=current_database()) as oid,(select system_identifier::text from pg_control_system()) as system_identifier`,
      )
    ).rows[0]!;
    if (
      actual.name !== input.database.name ||
      actual.oid !== input.database.oid ||
      actual.system_identifier !== input.database.system_identifier
    )
      throw Error("pilot_database_changed");
    const [existing] = await tx
      .select()
      .from(pilotInstallations)
      .where(eq(pilotInstallations.singleton, 1))
      .for("update");
    if (existing) {
      if (
        existing.id !== input.id ||
        existing.planHash !== input.planHash ||
        existing.sourceHash !== input.sourceHash ||
        existing.databaseOid !== actual.oid ||
        existing.databaseSystemIdentifier !== actual.system_identifier
      )
        throw Error("pilot_installation_conflict");
      return existing;
    }
    await tx.execute(
      sql`lock table users,workspaces,command_requests in share row exclusive mode`,
    );
    const empty = (
      await tx.execute<{ empty: boolean }>(
        sql`select not exists(select 1 from users) and not exists(select 1 from workspaces) and not exists(select 1 from command_requests) as empty`,
      )
    ).rows[0]?.empty;
    if (!empty) throw Error("pilot_database_not_fresh");
    const [created] = await tx
      .insert(pilotInstallations)
      .values({
        id: input.id,
        planHash: input.planHash,
        sourceHash: input.sourceHash,
        databaseOid: actual.oid,
        databaseSystemIdentifier: actual.system_identifier,
      })
      .returning();
    return created!;
  });
}

export async function bootstrapPilotUsers(
  db: Database,
  installationId: string,
  passwords: { administrator: string; reviewer: string },
) {
  if (
    !uuid(installationId) ||
    passwords.administrator.length < 12 ||
    passwords.reviewer.length < 12 ||
    passwords.administrator === passwords.reviewer
  )
    throw Error("pilot_credentials_invalid");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('concord-pilot-installation',0))`,
    );
    const [installation] = await tx
      .select()
      .from(pilotInstallations)
      .where(eq(pilotInstallations.id, installationId))
      .for("update");
    if (!installation) throw Error("pilot_installation_missing");
    await tx.execute(sql`lock table users in share row exclusive mode`);
    if (installation.administratorId && installation.reviewerId) {
      const accounts = await tx
        .select()
        .from(users)
        .where(
          sql`${users.id} in (${installation.administratorId},${installation.reviewerId})`,
        );
      if (
        !accounts.some(
          (user) =>
            user.id === installation.administratorId &&
            user.email === "admin@concord.invalid" &&
            user.isAdministrator,
        ) ||
        !accounts.some(
          (user) =>
            user.id === installation.reviewerId &&
            user.email === "reviewer@concord.invalid" &&
            !user.isAdministrator,
        )
      )
        throw Error("pilot_user_identity_changed");
      return {
        administratorId: installation.administratorId,
        reviewerId: installation.reviewerId,
      };
    }
    if (
      !["initializing", "restoring", "normal"].includes(installation.phase) ||
      (await tx.select({ id: users.id }).from(users).limit(1)).length
    )
      throw Error("pilot_user_collision");
    // Table lock plus positive empty-database proof prevents the bootstrap's
    // conflict branch from promoting an account this installation did not create.
    if (
      !(await bootstrapAdministrator(
        tx,
        "admin@concord.invalid",
        passwords.administrator,
      ))
    )
      throw Error("pilot_user_collision");
    const [administrator] = await tx
      .select()
      .from(users)
      .where(eq(users.email, "admin@concord.invalid"));
    const [reviewer] = await tx
      .insert(users)
      .values({
        email: "reviewer@concord.invalid",
        name: "Pilot reviewer",
        passwordHash: await hash(passwords.reviewer),
        isAdministrator: false,
      })
      .returning();
    const result = {
      administratorId: administrator!.id,
      reviewerId: reviewer!.id,
    };
    await tx
      .update(pilotInstallations)
      .set(result)
      .where(eq(pilotInstallations.id, installationId));
    return result;
  });
}
