import { type createDatabase, users } from "@concord/database";
import { and, eq, isNull } from "drizzle-orm";
import { ExtensionHttpError } from "./extension-http-error.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function lockActiveAccount(tx: Transaction, userId: string) {
  const [account] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deactivatedAt)))
    .for("share");
  if (!account)
    throw new ExtensionHttpError(401, "unauthorized", "Sign in to continue");
}
