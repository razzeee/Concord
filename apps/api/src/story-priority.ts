import type { createDatabase } from "@werkli/database";
import type { storyDeliverySchema } from "@werkli/contracts";
import type { z } from "zod";
import { sql } from "drizzle-orm";
import { ExtensionHttpError } from "./extension-http-error.js";

type Database = ReturnType<typeof createDatabase>["db"];

export async function priorityRows(
  tx: Pick<Database, "execute">,
  connectionId: string,
) {
  const { rows } = await tx.execute<{
    id: string;
    version: string;
    position: number;
    status: z.infer<typeof storyDeliverySchema>["status"];
    actor: string | null;
  }>(sql`select p.story_id as id,p.version,p.position,p.status,u.name as actor
    from story_priorities p left join users u on u.id=p.actor_id
    where p.connection_id=${connectionId} order by p.position`);
  return rows;
}

export function checkPriority(
  rows: Awaited<ReturnType<typeof priorityRows>>,
  id: string,
  version: string,
  conflict: Error,
) {
  const index = rows.findIndex((row) => row.id === id);
  const card = rows[index];
  if (!card) throw conflict;
  if (card.version !== version) {
    const number = rows
      .slice(0, index + 1)
      .filter((row) => row.status === card.status).length;
    throw new ExtensionHttpError(
      409,
      "priority_conflict",
      `${card.actor ?? "Another member"} moved this Story. It is now number ${number} in this column.`,
    );
  }
  return { card, index };
}
