import type { CodeReviewFinding } from "@concord/contracts";

export function FindingEvidence({
  citation,
  rechecks,
  verificationReason,
  verifiersConfirmed,
}: Partial<
  Pick<
    CodeReviewFinding,
    "citation" | "rechecks" | "verificationReason" | "verifiersConfirmed"
  >
>) {
  return (
    <>
      {verificationReason && (
        <p>
          {verifiersConfirmed ? "Verifier" : "Insufficient evidence"}:{" "}
          {verificationReason}
        </p>
      )}
      {rechecks?.map((check) => (
        <p key={check.runId} className="mt-1">
          Recheck at {check.headRevision.slice(0, 8)}:{" "}
          {check.verdict.replaceAll("_", " ")}. {check.reason}
        </p>
      ))}
      {citation && (
        <details>
          <summary>
            Reviewed passage at {citation.side} {citation.revision.slice(0, 8)}
          </summary>
          <pre className="overflow-x-auto whitespace-pre-wrap">
            {citation.passage}
          </pre>
        </details>
      )}
    </>
  );
}
