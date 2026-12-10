import type { CommitStatus, DeliveryPullRequests } from "@concord/contracts";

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

export function DeliveryRevision({
  pr,
  delivery,
}: {
  pr: PullRequest;
  delivery?: Delivery | undefined;
}) {
  if (!delivery) return null;
  return (
    <p className="text-xs">
      CI: {labels[pr.commitStatus ?? "unknown"]}
      {pr.headSha && (
        <>
          {" "}
          · <code title={pr.headSha}>{pr.headSha.slice(0, 12)}</code>
        </>
      )}
    </p>
  );
}
