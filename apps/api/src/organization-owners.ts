import type { createDatabase } from "@concord/database";
import { sql } from "drizzle-orm";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];

export async function isLastOrganizationOwner(
  tx: Transaction,
  userId: string,
  organizationId?: string,
) {
  const result = await tx.execute(sql`
    select 1 from organization_memberships m
    where m.user_id=${userId} and m.role='owner'
      ${organizationId ? sql`and m.organization_id=${organizationId}` : sql``}
      and not exists (
        select 1 from organization_memberships other join users u on other.user_id=u.id
        where other.organization_id=m.organization_id and other.role='owner'
          and other.user_id<>m.user_id and u.deactivated_at is null
      ) limit 1
  `);
  return result.rows.length > 0;
}
