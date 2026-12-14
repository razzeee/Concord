import {
  registrationModeSchema,
  registrationPolicySchema,
} from "@concord/contracts";
import {
  registrationPolicy,
  signupPolicy,
  type createDatabase,
} from "@concord/database";
import { eq, sql } from "drizzle-orm";

type Reader = Pick<ReturnType<typeof createDatabase>["db"], "select">;

export async function syncRegistrationOverride(
  db: ReturnType<typeof createDatabase>["db"],
  override: string | undefined,
) {
  const deploymentMode =
    override === undefined
      ? null
      : registrationModeSchema.catch("closed").parse(override);
  await db
    .update(signupPolicy)
    .set({ deploymentMode, revision: sql`${signupPolicy.revision} + 1` })
    .where(
      sql`${signupPolicy.deploymentMode} is distinct from ${deploymentMode}`,
    );
}

export async function readPolicy(
  executor: Reader,
  override: string | undefined,
) {
  if (override !== undefined) {
    return registrationPolicySchema.parse({
      source: "environment",
      mode: registrationModeSchema.catch("closed").parse(override),
      revision: 0,
    });
  }
  try {
    const [row] = await executor
      .select()
      .from(registrationPolicy)
      .where(eq(registrationPolicy.singleton, 1))
      .for("share");
    return registrationPolicySchema.parse({
      mode: row ? row.mode : "closed",
      revision: row ? row.revision : 0,
      source: "database",
    });
  } catch {
    return registrationPolicySchema.parse({
      mode: "closed",
      revision: 0,
      source: "unavailable",
    });
  }
}

export async function signupVersion(
  executor: Reader,
  override: string | undefined,
) {
  const policy = await readPolicy(executor, override);
  if (policy.mode !== "public") return null;
  const [signup] = await executor
    .select()
    .from(signupPolicy)
    .where(eq(signupPolicy.singleton, 1))
    .for("share");
  return signup &&
    !signup.paused &&
    signup.deploymentMode === (override ?? null)
    ? `${policy.source}:${policy.revision}:${signup.revision}`
    : null;
}

export async function requireSignup(
  executor: Reader,
  override: string | undefined,
  expected: string,
) {
  if ((await signupVersion(executor, override)) !== expected) {
    throw Object.assign(
      new Error(
        "Signup changed. Reload the sign-in page to check availability.",
      ),
      {
        statusCode: 403,
        errorCode: "signup_closed",
      },
    );
  }
}
