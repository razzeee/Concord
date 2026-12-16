import type { CommitStatus, DeliveryPullRequests } from "@concord/contracts";
import { Revision } from "@/components/revision";

type Delivery = NonNullable<DeliveryPullRequests["delivery"]>;
type PullRequest = DeliveryPullRequests["pullRequests"][number];
const labels: Record<CommitStatus, string> = {
  none: "No status reported",
  unknown: "Unknown status",
  unavailable: "Status fetch failed",
  success: "Passed",
  failure: "Failed",
  error: "Error",
  pending: "Pending",
  warning: "Warning",
};
const indicator: Partial<Record<CommitStatus, string>> = {
  success: "bg-success",
  failure: "bg-destructive",
  error: "bg-destructive",
  pending: "bg-warning",
  warning: "bg-warning",
};

export function DeliveryRevision({
  pr,
  delivery,
  compact = false,
}: {
  pr: PullRequest;
  delivery?: Delivery | undefined;
  compact?: boolean;
}) {
  if (!delivery) return null;
  return (
    <p className="inline-flex flex-wrap items-baseline gap-x-1 text-xs">
      {compact && (
        <span
          aria-hidden="true"
          className={`me-1 inline-block size-1.5 self-center rounded-full ${indicator[pr.commitStatus ?? "unknown"] ?? "bg-muted-foreground"}`}
        />
      )}
      CI: {labels[pr.commitStatus ?? "unknown"]}
      {!compact && pr.headSha && (
        <>
          {" "}
          · <Revision value={pr.headSha} />
        </>
      )}
    </p>
  );
}
