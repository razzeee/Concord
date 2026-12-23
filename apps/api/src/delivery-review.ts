import {
  deliveryProposalSchema,
  storyDeliverySchema,
  deliveryEventSchema,
  manualDeliveryActionSchema,
} from "@werkli/contracts";
import { hasAssignee } from "@werkli/context";
import type { z } from "zod";

type Event = z.infer<typeof deliveryEventSchema>;

export function reviewReachedIndex(
  delivery: z.infer<typeof deliveryProposalSchema>,
  status: z.infer<typeof storyDeliverySchema>["status"] | undefined,
  team?: string[],
) {
  const { event, proposal } = delivery;
  return (
    (event.from === event.to || status === proposal.status) &&
    ((!event.added.length && !event.removed.length) ||
      (!!team &&
        event.added.every((handle) => hasAssignee(team, handle)) &&
        event.removed.every((handle) => !hasAssignee(team, handle))))
  );
}

export function sameHandles(left: string[], right: string[]) {
  return (
    left.every((ref) => hasAssignee(right, ref)) &&
    right.every((ref) => hasAssignee(left, ref))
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
    proposal.from === event.from &&
    proposal.to === event.to &&
    sameHandles(proposal.added, event.added) &&
    sameHandles(proposal.removed, event.removed)
  );
}

export function reviewedChangeUntil(
  userId: string | undefined,
  revision: string,
  proposal:
    | Pick<z.infer<typeof deliveryProposalSchema>, "actorId" | "event">
    | undefined,
  change: Record<string, unknown> | undefined,
) {
  if (
    !userId ||
    proposal?.actorId !== userId ||
    !manualDeliveryActionSchema.safeParse(proposal.event.cause).success ||
    change?.revision !== revision ||
    !matchesReviewedChange(proposal.event, change)
  )
    return;
  return undoUntil(change.at);
}

export function undoUntil(at: unknown) {
  if (typeof at !== "string") return;
  const until = Date.parse(at) + 60_000;
  return until > Date.now() ? new Date(until).toISOString() : undefined;
}
