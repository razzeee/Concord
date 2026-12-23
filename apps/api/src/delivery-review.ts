import {
  deliveryProposalSchema,
  storyDeliverySchema,
  deliveryEventSchema,
  manualDeliveryActionSchema,
} from "@werkli/contracts";
import { hasAssignee } from "@werkli/context";
import type { createDatabase } from "@werkli/database";
import { sql } from "drizzle-orm";
import { ExtensionHttpError } from "./extension-http-error.js";
import type { z } from "zod";

type Event = z.infer<typeof deliveryEventSchema>;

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

export function reviewReachedIndex(
  delivery: z.infer<typeof deliveryProposalSchema>,
  status: z.infer<typeof storyDeliverySchema>["status"] | undefined,
  team?: string[],
) {
  const { event, proposal } = delivery;
  return (
    status === proposal.status &&
    (event.from !== event.to ||
      (!!team &&
        event.added.every((handle) => hasAssignee(team, handle)) &&
        event.removed.every((handle) => !hasAssignee(team, handle))))
  );
}

export function matchesReviewedChange(
  proposal: Pick<Event, "from" | "to" | "added" | "removed" | "cause">,
  metadata: Record<string, unknown>,
) {
  const event = deliveryEventSchema.safeParse(metadata).data;
  return (
    event?.cause === "git" &&
    event.scopeChanged === undefined &&
    manualDeliveryActionSchema.safeParse(proposal.cause).success &&
    proposal.from === event.from &&
    proposal.to === event.to &&
    JSON.stringify(proposal.added) === JSON.stringify(event.added) &&
    JSON.stringify(proposal.removed) === JSON.stringify(event.removed)
  );
}

export function reviewedChangeUntil(
  userId: string | undefined,
  revision: string,
  proposal: z.infer<typeof deliveryProposalSchema> | undefined,
  change: Record<string, unknown> | undefined,
) {
  if (
    !userId ||
    proposal?.actorId !== userId ||
    change?.revision !== revision ||
    typeof change.at !== "string" ||
    !matchesReviewedChange(proposal.event, change)
  )
    return;
  const until = Date.parse(change.at) + 60_000;
  return until > Date.now() ? new Date(until).toISOString() : undefined;
}
