import type { createDatabase } from "@werkli/database";
import { sql } from "drizzle-orm";
import { ExtensionHttpError } from "./extension-http-error.js";

export async function withReviewLease<T>(
  db: ReturnType<typeof createDatabase>["db"],
  operation: string,
  work: (owner: string) => Promise<T>,
  busy?: () => T,
) {
  const owner = crypto.randomUUID();
  const claim = await db.execute(sql`
    insert into linked_review_leases (operation, owner, expires_at)
    values (${operation}, ${owner}, now() + interval '10 minutes')
    on conflict (operation) do update set owner = excluded.owner, expires_at = excluded.expires_at
    where linked_review_leases.expires_at <= now()`);
  if (!claim.rowCount) {
    if (busy) return busy();
    throw new ExtensionHttpError(
      503,
      "delivery_unavailable",
      "Retry the delivery update.",
    );
  }
  try {
    return await work(owner);
  } finally {
    await db.execute(
      sql`delete from linked_review_leases where operation=${operation} and owner=${owner}`,
    );
  }
}
