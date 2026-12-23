import {
  deliveryEventSchema,
  manualDeliveryActionSchema,
} from "@werkli/contracts";
import type { z } from "zod";

type Event = z.infer<typeof deliveryEventSchema>;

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
