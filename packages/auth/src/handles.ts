import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { handleSchema } from "@werkli/contracts";
import { federationHandles, type createDatabase } from "@werkli/database";

type Database = ReturnType<typeof createDatabase>["db"];

export async function suggestHandle(db: Pick<Database, "select">) {
  for (;;) {
    const handle = `member_${randomBytes(5).toString("hex")}`;
    const [existing] = await db
      .select({ handle: federationHandles.handle })
      .from(federationHandles)
      .where(eq(federationHandles.handle, handle));
    if (!existing) return handle;
  }
}

export async function claimHandle(
  tx: Pick<Database, "insert">,
  userId: string,
  origin: string,
  handle: string,
) {
  const [claimed] = await tx
    .insert(federationHandles)
    .values({
      userId,
      origin,
      handle: handleSchema.parse(handle),
      enabled: false,
      personalActorId: randomUUID(),
      signingKeyEncrypted: "",
    })
    .onConflictDoNothing()
    .returning({ handle: federationHandles.handle });
  if (!claimed)
    throw Object.assign(
      new Error("That handle is reserved. Choose another handle."),
      {
        statusCode: 409,
        errorCode: "reserved_handle",
      },
    );
}

export function formatHandle(handle: string, origin: string) {
  return `@${handle}@${new URL(origin).host}`;
}
