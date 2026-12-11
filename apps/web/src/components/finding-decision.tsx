import { useId, useState } from "react";
import { findingDecisionRequiresNote } from "@concord/contracts";
import { useQueryClient } from "@tanstack/react-query";
import * as concord from "@/api/generated/concord";
import type { PostApiWorkspacesWorkspaceIdCodeReviewsFindingsFindingIdDecisionBody as DecisionInput } from "@/api/generated/models";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { RelativeTime } from "@/components/relative-time";
import type { DiffReviewFinding } from "@/lib/diff-annotations";
import { toast } from "@/components/ui/toast";

export function FindingDecision({
  workspaceId,
  finding,
  canDecide,
}: {
  workspaceId: string;
  finding: DiffReviewFinding;
  canDecide: boolean;
}) {
  const client = useQueryClient();
  const noteId = useId();
  const [pending, setPending] = useState<DecisionInput | null>(null);
  const history = finding.decisionHistory ?? [];
  const recheck = finding.rechecks?.at(-1);
  const save =
    concord.usePostApiWorkspacesWorkspaceIdCodeReviewsFindingsFindingIdDecision(
      {
        mutation: {
          onSuccess: () => setPending(null),
          onError: (error) => {
            if (error.status === 409) setPending(null);
            toast({
              type: "error",
              title: "Could not update finding",
              description: error.message,
            });
          },
          onSettled: async () => {
            await Promise.all([
              client.invalidateQueries({
                queryKey:
                  concord.getGetApiWorkspacesWorkspaceIdCodeReviewsQueryKey(
                    workspaceId,
                  ),
              }),
              client.invalidateQueries({
                queryKey:
                  concord.getGetApiWorkspacesWorkspaceIdCodeReviewsFindingsFindingIdQueryKey(
                    workspaceId,
                    finding.id,
                  ),
              }),
              client.invalidateQueries({
                queryKey:
                  concord.getGetApiWorkspacesWorkspaceIdCodeReviewsSummaryQueryKey(
                    workspaceId,
                  ),
              }),
            ]);
          },
        },
      },
    );
  const submit = (data: DecisionInput) =>
    save.mutate({ workspaceId, findingId: finding.id, data });
  function decide(decision: DecisionInput["decision"]) {
    const data = {
      decision,
      expectedDecisionVersion: history.length,
      ...(recheck ? { expectedRecheckRunId: recheck.runId } : {}),
    };
    if (findingDecisionRequiresNote(decision, recheck?.verdict))
      setPending(data);
    else submit(data);
  }
  return (
    <>
      {canDecide &&
        (finding.decision === "open" ? (
          <>
            <Button
              size="xs"
              variant="ghost"
              disabled={save.isPending}
              onClick={() => decide("fixed")}
            >
              Mark fixed
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={save.isPending}
              onClick={() => decide("dismissed")}
            >
              Dismiss
            </Button>
          </>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => decide("open")}
          >
            Reopen
          </Button>
        ))}
      {history.length > 0 ? (
        <details className="min-w-0 text-xs text-muted-foreground open:basis-full">
          <summary className="cursor-pointer">Decision history</summary>
          <ol className="mt-1 grid gap-2">
            {[...history].reverse().map((event, index) => (
              <li key={history.length - index}>
                <span className="capitalize">
                  {event.decision === "open" ? "Reopened" : event.decision}
                </span>
                {event.actorName && <> by {event.actorName}</>}
                {event.inspectedRevision && (
                  <>
                    {" at "}
                    <code title={event.inspectedRevision}>
                      {event.inspectedRevision.slice(0, 8)}
                    </code>
                  </>
                )}
                {event.decidedAt && (
                  <>
                    {" · "}
                    <RelativeTime iso={event.decidedAt} />
                  </>
                )}
                {event.note && (
                  <p className="wrap-anywhere whitespace-pre-wrap">
                    {event.note}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </details>
      ) : finding.decisionNote ? (
        <p>{finding.decisionNote}</p>
      ) : null}
      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setPending(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {pending?.decision === "dismissed"
                ? "Dismiss finding"
                : "Mark finding fixed"}
            </DialogTitle>
            <DialogDescription>
              {pending?.decision === "dismissed"
                ? "Record why you are dismissing this finding."
                : "The recheck did not find a complete fix. Record why you are closing the finding."}
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!save.isPending && pending?.note?.trim()) submit(pending);
            }}
          >
            <label htmlFor={noteId} className="text-sm font-medium">
              Decision note
            </label>
            <Textarea
              id={noteId}
              required
              maxLength={2000}
              value={pending?.note ?? ""}
              onChange={(event) => {
                const note = event.target.value;
                setPending((current) => current && { ...current, note });
              }}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={save.isPending}
                onClick={() => setPending(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={save.isPending || !pending?.note?.trim()}
              >
                {pending?.decision === "dismissed"
                  ? "Dismiss finding"
                  : "Mark finding fixed"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
