import { formatExactTime } from "@/lib/time";
import { useEffect, useState } from "react";
import { getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdArtifactsNameUrl } from "@/api/generated/concord";
import type { GetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId200CommandsItem as CommandReceipt } from "@/api/generated/models";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";

export function commandRecoveryBlocker(command: {
  status: CommandReceipt["status"];
  audit?: readonly { action: string }[];
}) {
  if (command.status !== "running") return;
  return command.audit?.findLast((event) =>
    [
      "command.operation_missing",
      "command.journal_unavailable",
      "command.dispatch_unconfirmed",
    ].includes(event.action),
  )?.action;
}

export function CommandReceiptCard({
  receipt,
  userId,
  canReview,
  stale,
  cancelled,
  onReview,
  onCancel,
  onAccessRequest,
}: {
  receipt: CommandReceipt;
  userId: string;
  canReview: boolean;
  stale: boolean;
  cancelled: boolean;
  onCancel?: ((target: "command" | "wait") => Promise<unknown>) | undefined;
  onReview: (
    commandId: string,
    action: "approve" | "deny",
    note: string,
  ) => Promise<unknown>;
  onAccessRequest?:
    | ((
        scope: { destination: string } | { secretName: string },
      ) => Promise<void>)
    | undefined;
}) {
  const [requestSecret, setRequestSecret] = useState(false);
  const scopeTitle = receipt.requestedSecretName
    ? "Secret approval scope"
    : "Destination approval scope";
  const requestedAccess =
    receipt.requestedSecretName ?? receipt.requestedDestination;
  const [now, setNow] = useState(Date.now());
  const [note, setNote] = useState("");
  const [pendingAction, setPendingAction] = useState<"approve" | "deny" | null>(
    null,
  );
  const [submittedAction, setSubmittedAction] = useState<
    "approve" | "deny" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (receipt.status !== "waiting_for_approval") {
      setSubmittedAction(null);
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [receipt.status]);
  const expired =
    receipt.decision.expiresAt !== null &&
    now >= Date.parse(receipt.decision.expiresAt);
  const isSelfRequest = userId !== "" && userId === receipt.requestedByUserId;
  const reviewable =
    !receipt.privateRequest &&
    canReview &&
    receipt.status === "waiting_for_approval" &&
    !receipt.review &&
    !expired &&
    !stale &&
    !cancelled;
  const result = receipt.execution?.result;
  const active =
    receipt.status === "running" || receipt.status === "execution_queued";
  const uncertain = commandRecoveryBlocker(receipt);
  const unavailable =
    !result &&
    receipt.audit.some(
      (event) => event.action === "command.runner_unavailable",
    );
  const [cancelling, setCancelling] = useState(false);
  async function cancel(target: "command" | "wait") {
    setCancelling(true);
    setError(null);
    try {
      await onCancel?.(target);
    } catch {
      setError(
        "Could not confirm cancellation. Check the latest command status.",
      );
    } finally {
      setCancelling(false);
    }
  }
  const preparation = receipt.execution?.preparation;
  const pending = pendingAction !== null;
  async function decide(action: "approve" | "deny") {
    setPendingAction(action);
    setError(null);
    try {
      await onReview(receipt.id, action, note);
      setSubmittedAction(action);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Review could not be recorded. Refresh the receipt before trying again.",
      );
    } finally {
      setPendingAction(null);
    }
  }
  return (
    <Card className="min-w-0" aria-label="Command receipt">
      <CardHeader>
        <CardTitle>Isolated command</CardTitle>
        <CardDescription>
          {receipt.privateRequest
            ? `Private request by ${receipt.privateRequest.requester}: ${receipt.privateRequest.purpose}`
            : requestedAccess
              ? "This review includes the access shown below. Execution with scoped access is not available."
              : "Approving a command doesn't give it network access or secrets."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-5">
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">
            {uncertain
              ? "Outcome unknown"
              : receipt.status.replaceAll("_", " ")}
          </Badge>
          <Badge variant="secondary">
            {receipt.decision.policy.outcome.replaceAll("_", " ")}
          </Badge>
          {receipt.execution?.stale ? (
            <Badge variant="destructive">Stale receipt</Badge>
          ) : null}
        </div>
        {receipt.execution && receipt.capture ? (
          <section
            aria-label="Command progress"
            className="flex flex-col gap-2 wrap-anywhere text-sm"
          >
            <h3 className="font-medium">Operation ID</h3>
            <code className="text-xs">{receipt.execution.operationId}</code>
            {uncertain || unavailable ? (
              <Alert>
                <AlertTitle>
                  {unavailable ? "Runner unavailable" : "Launch unconfirmed"}
                </AlertTitle>
                <AlertDescription>
                  {unavailable
                    ? "The command did not run. Check the pinned guest image, QEMU/KVM access and both runner journals."
                    : uncertain === "command.operation_missing" ||
                        uncertain === "command.journal_unavailable"
                      ? "The runner cannot verify this operation. Restore both runner journals before recovery. Do not run this command again."
                      : "The runner has not confirmed the outcome. Check both runner journals with this operation ID. Do not run this command again."}
                </AlertDescription>
              </Alert>
            ) : null}
            <div role="status">
              {receipt.waitCancelledBy ? (
                <p>{receipt.waitCancelledBy} stopped waiting.</p>
              ) : null}
              {receipt.cancellationRequestedBy ? (
                <p>{receipt.cancellationRequestedBy} requested cancellation.</p>
              ) : null}
              {receipt.waiting ? (
                <p>
                  Stopping the wait lets the agent continue without cancelling
                  the command.
                </p>
              ) : null}
            </div>
            {onCancel &&
            active &&
            (receipt.waiting || !receipt.cancellationRequestedBy) ? (
              <div className="flex flex-wrap gap-2">
                {receipt.waiting ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={cancelling}
                    onClick={() => void cancel("wait")}
                  >
                    Stop waiting
                  </Button>
                ) : null}
                {!receipt.cancellationRequestedBy ? (
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={cancelling}
                    onClick={() => void cancel("command")}
                  >
                    Cancel command
                  </Button>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
        <pre className="max-w-full wrap-anywhere whitespace-pre-wrap font-mono text-sm">
          {JSON.stringify(
            [
              receipt.request.command.executable,
              ...receipt.request.command.arguments,
            ],
            null,
            2,
          )}
        </pre>
        {requestedAccess ? (
          <section
            aria-label={scopeTitle}
            className="flex flex-col gap-2 wrap-anywhere text-sm"
          >
            <h3 className="font-medium">{scopeTitle}</h3>
            <p>{requestedAccess}</p>
            <p>Session: {receipt.request.analysisSessionId}</p>
            <p>Requested by: {receipt.requestedByUserId}</p>
            <p>Expires: {receipt.decision.expiresAt}</p>
            <p>
              One use for this command only. No other destinations or secrets.
            </p>
          </section>
        ) : onAccessRequest &&
          !receipt.privateRequest &&
          isSelfRequest &&
          receipt.status === "waiting_for_approval" &&
          !expired &&
          !stale &&
          !cancelled ? (
          <form
            className="grid gap-2"
            onSubmit={async (event) => {
              event.preventDefault();
              setError(null);
              const value = String(
                new FormData(event.currentTarget).get("scope"),
              ).trim();
              try {
                await onAccessRequest(
                  requestSecret
                    ? { secretName: value }
                    : { destination: value },
                );
              } catch (failure) {
                setError(
                  failure instanceof Error
                    ? failure.message
                    : "Access request failed.",
                );
              }
            }}
          >
            <Field>
              <FieldLabel htmlFor={`access-type-${receipt.id}`}>
                Access type
              </FieldLabel>
              <NativeSelect
                id={`access-type-${receipt.id}`}
                value={requestSecret ? "secret" : "destination"}
                onChange={(event) =>
                  setRequestSecret(event.target.value === "secret")
                }
              >
                <NativeSelectOption value="destination">
                  Destination
                </NativeSelectOption>
                <NativeSelectOption value="secret">Secret</NativeSelectOption>
              </NativeSelect>
            </Field>
            <FieldLabel htmlFor={`access-${receipt.id}`}>
              {requestSecret
                ? "Secret name (never its value)"
                : "Requested HTTPS origin"}
            </FieldLabel>
            <Input
              key={String(requestSecret)}
              id={`access-${receipt.id}`}
              type={requestSecret ? "text" : "url"}
              pattern={requestSecret ? "[A-Z][A-Z0-9_]{0,63}" : undefined}
              name="scope"
              autoComplete="off"
              required
            />
            <Button type="submit" className="w-fit" variant="outline">
              Request {requestSecret ? "secret" : "destination"} access
            </Button>
          </form>
        ) : null}
        {receipt.capture ? (
          <section className="min-w-0 flex flex-col gap-2">
            <h3 className="font-medium">Frozen Workbench changes</h3>
            <p className="wrap-anywhere text-sm">
              Thread {receipt.capture.threadId} · base{" "}
              {
                receipt.request.sources.find((source) => source.kind === "code")
                  ?.revision
              }
            </p>
            <pre
              aria-label="Frozen diff"
              className="max-h-96 overflow-auto whitespace-pre-wrap break-all font-mono text-xs"
            >
              {receipt.capture.reviewDiff || "No changes from the pinned base."}
            </pre>
          </section>
        ) : null}
        <dl className="grid min-w-0 grid-cols-1 gap-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
          <dt>Directory</dt>
          <dd className="wrap-anywhere font-mono">
            {receipt.request.command.workingDirectory}
          </dd>
          <dt>Digest</dt>
          <dd className="wrap-anywhere font-mono">{receipt.digest}</dd>
          <dt>Policy</dt>
          <dd className="wrap-anywhere">
            {receipt.decision.policy.ruleId}: {receipt.decision.policy.reason}
          </dd>
          <dt>Review deadline</dt>
          <dd>
            {receipt.decision.expiresAt
              ? formatExactTime(receipt.decision.expiresAt)
              : "No review required"}
          </dd>
        </dl>
        <details>
          <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Pins and enforced limits
          </summary>
          <pre className="mt-3 wrap-anywhere whitespace-pre-wrap font-mono text-xs">
            {JSON.stringify(
              {
                sources: receipt.request.sources,
                network: receipt.request.network,
                secrets: receipt.request.secrets,
                limits: receipt.request.limits,
              },
              null,
              2,
            )}
          </pre>
        </details>
        {receipt.review ? (
          <p className="wrap-anywhere text-sm">
            {receipt.review.outcome} by {receipt.review.reviewerUserId} at{" "}
            {formatExactTime(receipt.review.decidedAt)}
            {receipt.review.note ? `. ${receipt.review.note}` : ""}
          </p>
        ) : null}
        {receipt.status === "review_expired" ||
        (expired && receipt.status === "waiting_for_approval") ? (
          <Alert role="status">
            <AlertTitle>Review deadline passed</AlertTitle>
            <AlertDescription>
              This command expired before it was approved or denied. Start a new
              run or re-request the command from the Workbench thread to review
              it again.
            </AlertDescription>
          </Alert>
        ) : null}
        {!reviewable &&
        !receipt.privateRequest &&
        receipt.status === "waiting_for_approval" &&
        !receipt.review &&
        !expired &&
        !submittedAction ? (
          <Alert role="status">
            <AlertTitle>Cannot review from this account</AlertTitle>
            <AlertDescription>
              {isSelfRequest
                ? "Self-approval is disabled. Sign in as a second workspace member with Admin or Engineer access to approve or deny this command."
                : stale
                  ? "Pinned sources changed since this command was requested."
                  : cancelled
                    ? "This session has a pending cancellation."
                    : "Your workspace role does not have permission to review commands."}
            </AlertDescription>
          </Alert>
        ) : null}
        {submittedAction && receipt.status === "waiting_for_approval" ? (
          <Alert role="status">
            <AlertTitle>
              {submittedAction === "approve"
                ? "Approval recorded. Processing..."
                : "Denial recorded. Resuming session..."}
            </AlertTitle>
            <AlertDescription>
              Waiting for the worker to advance this session. Status updates
              automatically.
            </AlertDescription>
          </Alert>
        ) : null}
        {receipt.status === "execution_queued" ? (
          <p role="status">
            Execution is queued. It cannot start until the runner reports
            verified isolation capabilities.
          </p>
        ) : null}
        {preparation ? (
          <Alert
            variant={
              preparation.state === "failed" ||
              preparation.sourceCleanup === "failed"
                ? "destructive"
                : "default"
            }
          >
            <AlertTitle>
              Source preparation:{" "}
              {result && ["pending", "preparing"].includes(preparation.state)
                ? "receipt unavailable"
                : preparation.state}
            </AlertTitle>
            <AlertDescription>
              {result &&
              ["pending", "preparing"].includes(preparation.state) ? (
                <p>
                  The execution result was recovered without its preparation
                  response.
                </p>
              ) : null}
              {preparation.reason ? (
                <p className="wrap-anywhere">
                  Reason: {preparation.reason.replaceAll("_", " ")}
                </p>
              ) : null}
              {preparation.state === "failed" &&
              preparation.reconciliation === "pending" ? (
                <p>
                  {receipt.execution?.state === "running"
                    ? "No new runs can start while Concord confirms what already ran."
                    : "The run finished. Source cleanup is still pending."}
                </p>
              ) : null}
              <p>
                Source cleanup: {preparation.sourceCleanup}.{" "}
                {preparation.sourceCleanup === "failed"
                  ? "Affected sources remain quarantined while cleanup retries."
                  : preparation.sourceCleanup === "pending"
                    ? "Sources are kept until cleanup is confirmed."
                    : "Source cleanup is complete."}
              </p>
            </AlertDescription>
          </Alert>
        ) : null}
        {result ? (
          <>
            <p role="status">
              Exit code: {result.exitCode ?? "none"}; signal:{" "}
              {result.signal ?? "none"}; reason: {result.reason}; cleanup:{" "}
              {result.cleanup}.
            </p>
            {(["stdout", "stderr"] as const).map((name) => (
              <section key={name} className="min-w-0">
                <h3 className="font-medium">{name}</h3>
                <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">
                  {result[name].head}
                  {result[name].omittedBytes
                    ? `\n[${result[name].omittedBytes} bytes omitted from preview]\n`
                    : ""}
                  {result[name].tail}
                </pre>
                <p className="mt-2 wrap-anywhere font-mono text-xs">
                  SHA-256:{" "}
                  {result[name].artifact?.checksum ?? "No retained object"}
                </p>
              </section>
            ))}
            <details>
              <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                Changed files ({result.changedFiles.files.length})
                {result.changedFiles.complete ? "" : " - incomplete"}
              </summary>
              <ul className="mt-3 flex flex-col gap-2 font-mono text-xs">
                {result.changedFiles.files.map((file, index) => (
                  <li className="wrap-anywhere" key={index}>
                    {file.change}:{" "}
                    {file.previousPath ? `${file.previousPath} -> ` : ""}
                    {file.path}
                  </li>
                ))}
              </ul>
            </details>
            <p className="wrap-anywhere font-mono text-xs">
              Diff SHA-256:{" "}
              {result.diff?.checksum ?? "No complete diff retained"}
            </p>
          </>
        ) : null}
        <details>
          <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Audit trail ({receipt.audit.length})
          </summary>
          <ol className="mt-3 flex flex-col gap-3 text-xs">
            {[...receipt.audit].reverse().map((event) => (
              <li key={event.id} className="wrap-anywhere">
                <time>{formatExactTime(event.createdAt)}</time> {event.action}:{" "}
                {event.outcome}
                {event.actorId ? ` (${event.actorId})` : ""}
                <pre className="mt-1 whitespace-pre-wrap font-mono">
                  {JSON.stringify(event.metadata, null, 2)}
                </pre>
              </li>
            ))}
          </ol>
        </details>
        {result ? (
          <div className="flex flex-wrap gap-4">
            {(["stdout", "stderr", "diff"] as const).map((name) =>
              (name === "diff" ? result.diff : result[name].artifact) ? (
                <a
                  key={name}
                  href={getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdArtifactsNameUrl(
                    receipt.request.workspaceId,
                    receipt.request.analysisSessionId,
                    receipt.id,
                    name,
                  )}
                  download
                  className="text-sm underline"
                >
                  Download complete {name}
                </a>
              ) : null,
            )}
          </div>
        ) : null}
        {result?.diffBytesLowerBound !== undefined ? (
          <p className="text-sm">
            Diff size was at least {result.diffBytesLowerBound} bytes. No
            partial diff is presented as complete.
          </p>
        ) : null}
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>
              {active ? "Cancellation not confirmed" : "Review not recorded"}
            </AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {reviewable && !submittedAction ? (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`review-note-${receipt.id}`}>
                Review note (optional)
              </FieldLabel>
              <Textarea
                id={`review-note-${receipt.id}`}
                maxLength={1000}
                value={note}
                disabled={pending}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
          </FieldGroup>
        ) : null}
      </CardContent>
      {reviewable && !submittedAction ? (
        <CardFooter className="flex flex-wrap gap-3">
          <Button disabled={pending} onClick={() => void decide("approve")}>
            {pendingAction === "approve" ? "Approving..." : "Approve command"}
          </Button>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => void decide("deny")}
          >
            {pendingAction === "deny" ? "Denying..." : "Deny command"}
          </Button>
        </CardFooter>
      ) : null}
    </Card>
  );
}
