import {
  deliveryProposalSchema,
  storyDeliverySchema,
  deliveryEventSchema,
  manualDeliveryActionSchema,
  acceptedPlacementSchema,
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

export type PlacementDecision = Pick<
  z.infer<typeof deliveryProposalSchema>,
  "actorId" | "event"
> & { decisionRevision?: string };

export function placementFeedback(
  userId: string | undefined,
  result: {
    version: string;
    failed: string | null;
    indexed_revision: string | null;
    accepted_revision: string | null;
  },
  proposal: PlacementDecision | undefined,
  change: Record<string, unknown> | undefined,
) {
  const revision =
    change?.cause === "git"
      ? proposal?.decisionRevision
      : result.accepted_revision;
  const version = result.failed ?? result.version;
  if (
    !userId ||
    !result.indexed_revision ||
    !revision ||
    proposal?.actorId !== userId ||
    change?.revision !== revision ||
    change.scopeChanged !== undefined ||
    !(
      manualDeliveryActionSchema.safeParse(proposal.event.cause).success ||
      (result.failed && proposal.event.cause === "undo")
    )
  )
    return;
  if (
    change.cause === "git"
      ? !matchesReviewedChange(proposal.event, change)
      : acceptedPlacementSchema.safeParse(change.placement).data
          ?.acceptedVersion !== version
  )
    return;
  const until = undoUntil(
    "at" in proposal.event ? proposal.event.at : change.at,
  );
  return until
    ? { version, revision, applied: !result.failed, until }
    : undefined;
}
