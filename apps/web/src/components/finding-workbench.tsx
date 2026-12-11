import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { type z } from "zod";
import type { findingRequestSchema } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { AskAgentToFixButton } from "@/components/ask-agent-to-fix-button";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  formatFindingFixPrompt,
  type DiffReviewFinding,
} from "@/lib/diff-annotations";
import { useWorkspaceSlug } from "@/lib/workspace-route";

export type FindingRequest = z.infer<typeof findingRequestSchema>;

export function FindingWorkbench({
  workspaceId,
  finding,
  head,
  copySource,
  copyOnly = false,
}: {
  workspaceId: string;
  finding: DiffReviewFinding;
  head?: string | null | undefined;
  copySource?: string | undefined;
  copyOnly?: boolean;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const query =
    concord.useGetApiWorkspacesWorkspaceIdCodeReviewsFindingsFindingId(
      workspaceId,
      finding.id,
      head ? { head } : undefined,
      {
        query: {
          enabled: open,
          staleTime: 0,
          refetchInterval: open ? 5000 : false,
        },
      },
    );
  const current = query.data?.review.findings[0];
  const target: FindingRequest | null =
    head &&
    current?.decision === "open" &&
    (current.decisionHistory?.length ?? 0) ===
      (finding.decisionHistory?.length ?? 0)
      ? {
          findingId: finding.id,
          expectedHeadRevision: head,
          expectedDecisionVersion: current.decisionHistory?.length ?? 0,
        }
      : null;
  function compose(number: number, findingRequest: FindingRequest) {
    void navigate({
      to: "/$workspaceSlug/workbench/$threadNumber",
      params: { workspaceSlug, threadNumber: String(number) },
      search: { findingDraft: formatFindingFixPrompt(finding), findingRequest },
    });
  }
  const start = concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreads({
    mutation: {
      onSuccess: (thread, { data }) => {
        if (data.finding) compose(thread.number, data.finding);
      },
    },
  });
  async function copyFinding() {
    try {
      await navigator.clipboard.writeText(
        `${copySource}\n${formatFindingFixPrompt(finding)}`,
      );
      toast({ title: "You copied the finding." });
    } catch {
      toast({ type: "error", title: "Concord could not copy the finding." });
    }
  }
  if (copyOnly)
    return (
      <Button size="xs" variant="outline" onClick={() => void copyFinding()}>
        Copy finding
      </Button>
    );
  return (
    <>
      {head && finding.decision === "open" ? (
        <AskAgentToFixButton onClick={() => setOpen(true)} />
      ) : (
        <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
          Workbench requests
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!start.isPending) setOpen(next);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Workbench requests</DialogTitle>
            <DialogDescription>{finding.title}</DialogDescription>
          </DialogHeader>
          {query.isError ? (
            <div className="grid gap-2">
              <p role="alert" className="text-sm">
                {query.error.message}
              </p>
              <Button variant="outline" onClick={() => void query.refetch()}>
                Retry
              </Button>
            </div>
          ) : !query.data ? (
            <p className="text-sm">Loading Workbench requests…</p>
          ) : (
            <>
              {query.data.messages.length ? (
                <ul className="grid gap-2 text-sm">
                  {query.data.messages.map(
                    ({ threadNumber, message }, index) => (
                      <li key={`${threadNumber}:${message}`}>
                        <Link
                          to="/$workspaceSlug/workbench/$threadNumber"
                          params={{
                            workspaceSlug,
                            threadNumber: String(threadNumber),
                          }}
                          search={{ message }}
                          className="text-primary underline"
                        >
                          Open request {index + 1} in thread #{threadNumber}
                        </Link>
                      </li>
                    ),
                  )}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No sent requests you can open.
                </p>
              )}
              {target && (
                <div className="grid gap-2 border-t pt-3">
                  {query.data.threads.length ? (
                    query.data.threads.map(({ number, title }) => (
                      <Button
                        key={number}
                        variant="outline"
                        onClick={() => compose(number, target)}
                      >
                        <span className="truncate">
                          Compose in #{number} {title}
                        </span>
                      </Button>
                    ))
                  ) : (
                    <Button
                      disabled={start.isPending}
                      onClick={() => {
                        start.mutate({
                          workspaceId,
                          data: { finding: target },
                        });
                      }}
                    >
                      Start a Workbench thread
                    </Button>
                  )}
                  {start.isError && (
                    <p role="alert" className="text-sm text-destructive">
                      {start.error.message}
                    </p>
                  )}
                </div>
              )}
              {head && !target && (
                <p className="text-sm">
                  The finding changed. Review the current decision before
                  sending.
                </p>
              )}
              {copySource &&
                finding.decision === "open" &&
                query.data.threads.length === 0 && (
                  <Button variant="outline" onClick={() => void copyFinding()}>
                    Copy finding
                  </Button>
                )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
