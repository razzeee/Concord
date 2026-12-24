import {
  deliveryProposalSchema,
  deliveryEventSchema,
  manualDeliveryActionSchema,
  acceptedPlacementSchema,
} from "@werkli/contracts";
import { hasAssignee } from "@werkli/context";
import type { z } from "zod";

type Event = z.infer<typeof deliveryEventSchema>;

export function orderDeliveryEvents<
  T extends {
    eventId: number;
    action: string;
    metadata: Record<string, unknown>;
  },
>(events: T[]) {
  if (
    !events.some((event) => typeof event.metadata.beforeDeliveryId === "number")
  )
    return events;
  const prior = new Map<number, T>();
  const publications = new Map(events.map((event) => [event.eventId, event]));
  for (const event of events) {
    const { beforeDeliveryId, cause, revision, sourceGeneration } =
      event.metadata;
    if (
      event.action !== "story.delivery" ||
      cause !== "git" ||
      typeof beforeDeliveryId !== "number"
    )
      continue;
    const publication = publications.get(beforeDeliveryId);
    if (
      publication?.action === "story.delivery" &&
      publication.eventId < event.eventId &&
      publication.metadata.revision === revision &&
      publication.metadata.sourceGeneration === sourceGeneration &&
      publication.metadata.from !== publication.metadata.to
    )
      prior.set(beforeDeliveryId, event);
  }
  if (!prior.size) return events;
  const moved = new Set(prior.values());
  return events.flatMap((event) => {
    const earlier = prior.get(event.eventId);
    return earlier ? [earlier, event] : moved.has(event) ? [] : [event];
  });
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
