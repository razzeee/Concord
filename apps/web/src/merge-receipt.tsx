import type { PostApiWorkspacesWorkspaceIdPullRequestsNumberMergeBody } from "@/api/generated/models";
import { useState } from "react";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, FormDialogContent } from "@/components/ui/dialog";
import { browserForgeUrl } from "@/lib/git-forge";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  omitUndefined,
  followUpStoryPath,
  type ContextDraft,
  type MergeReceipt,
} from "@concord/contracts";
import {
  getGetApiWorkspacesWorkspaceIdArtifactQueryOptions,
  useGetApiWorkspacesWorkspaceIdArtifact,
} from "@/api/generated/concord";
import type { GetApiWorkspacesWorkspaceIdArtifact200 } from "@/api/generated/models";
import { toast } from "@/components/ui/toast";
import { useWorkspace } from "@/lib/page-primitives";
import { useWorkspaceSlug } from "@/lib/workspace-route";

const unavailableStory = "The current story is unavailable for editing.";
const openCurrentStory = "Open current story";

function storyOutcomeDescription(result: MergeReceipt) {
  return {
    requires_review:
      "Concord did not update the story. This workspace requires context review.",
    story_changed:
      "The story changed after implementation started. Concord left it unchanged.",
    write_failed: "Concord could not confirm the story update.",
    unchanged: "Concord did not update the linked story.",
    updated: `Concord recorded the merge in ${result.linkedStoryPath}.`,
    already_recorded: "The story already records this merge.",
    not_linked: "No story is linked to this pull request.",
  }[result.storyOutcome];
}

function storyDescription(result: MergeReceipt) {
  const outcome = storyOutcomeDescription(result);
  const story =
    result.linkedStoryPath && result.storyOutcome !== "updated"
      ? `${result.linkedStoryPath}: ${outcome}`
      : outcome;
  return result.repositoryFullName
    ? `${result.repositoryFullName} #${result.pullRequestNumber}. ${story}`
    : story;
}

export function DraftMergeReceipt({
  receipt,
}: {
  receipt: NonNullable<ContextDraft["mergeReceipt"]>;
}) {
  const label = `${receipt.repositoryFullName} #${receipt.pullRequestNumber}`;
  return (
    <div
      id={`merge-receipt-${receipt.receiptId}`}
      className="mt-2 text-sm text-muted-foreground"
    >
      Merge receipt:{" "}
      <a
        href={browserForgeUrl(receipt.pullRequestUrl)}
        target="_blank"
        rel="noreferrer"
        className="font-medium text-primary hover:underline"
      >
        {label}
      </a>
      {receipt.mergeCommitSha && (
        <>
          {" "}
          at <code className="break-all">{receipt.mergeCommitSha}</code>
        </>
      )}
      <p>
        {storyOutcomeDescription(receipt)} Reviewed head:{" "}
        <code className="break-all">{receipt.reviewedHead}</code>
      </p>
    </div>
  );
}

function followUpPath(result: MergeReceipt, canEdit: boolean) {
  return canEdit &&
    result.receiptId &&
    result.reviewedHead &&
    result.linkedStoryId
    ? followUpStoryPath(result)
    : null;
}

function storyDestination(
  workspaceSlug: string,
  path: string,
  receipt: MergeReceipt,
) {
  return {
    to: "/$workspaceSlug/artifacts/$" as const,
    params: { workspaceSlug, _splat: path },
    search: omitUndefined({ mergeReceiptId: receipt.receiptId }),
  };
}

function editableStory(
  detail: GetApiWorkspacesWorkspaceIdArtifact200 | null | undefined,
  receipt: MergeReceipt,
) {
  return (
    detail?.sourceStatus === "current" &&
    detail.indexStatus === "current" &&
    detail.artifact.type === "story" &&
    detail.artifact.id === receipt.linkedStoryId &&
    detail.artifact.title &&
    detail.artifact.status
  );
}

export function DeliveryMergeReceipt({
  workspaceId,
  receipt,
}: {
  workspaceId: string;
  receipt: MergeReceipt;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  const path = followUpPath(
    receipt,
    !!workspace?.actions.includes("product.use"),
  );
  const detail = useGetApiWorkspacesWorkspaceIdArtifact(
    workspaceId,
    { path: path ?? "" },
    { query: { enabled: !!path, retry: false } },
  );
  return (
    <p className="mt-2 text-sm text-muted-foreground">
      {storyDescription(receipt)}{" "}
      {path &&
        !detail.isPending &&
        (editableStory(detail.data, receipt) && !detail.isError ? (
          <Link
            {...storyDestination(workspaceSlug, path, receipt)}
            className="font-medium text-primary hover:underline"
          >
            {openCurrentStory}
          </Link>
        ) : (
          unavailableStory
        ))}
    </p>
  );
}

export function useMergeReceipt(workspaceId: string) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  return async (result: MergeReceipt) => {
    const path = followUpPath(
      result,
      !!workspace?.actions.includes("product.use"),
    );
    const description = storyDescription(result);
    const receipt = toast({
      title: `Merged PR #${result.pullRequestNumber}${result.mergeCommitSha ? ` at ${result.mergeCommitSha.slice(0, 8)}` : ""}.`,
      description,
      ...(path && { duration: Infinity }),
    });
    if (!path) return;
    const detail = await client
      .fetchQuery(
        getGetApiWorkspacesWorkspaceIdArtifactQueryOptions(
          workspaceId,
          { path },
          { query: { retry: false, staleTime: 0 } },
        ),
      )
      .catch(() => null);
    if (!editableStory(detail, result)) {
      toast.update(receipt, {
        description: `${description} ${unavailableStory}`,
        duration: 5000,
      });
      return;
    }
    toast.update(receipt, {
      duration: Infinity,
      description: description + " Open the current story to edit a draft.",
      action: {
        label: openCurrentStory,
        onAction: () => {
          toast.dismiss(receipt);
          void navigate(storyDestination(workspaceSlug, path, result));
        },
      },
    });
  };
}

export function ReviewMergeButton({
  workspaceId,
  number,
  url,
  head,
  connectionId,
  sourceGeneration,
  threadId,
  recordHostMerge = false,
}: {
  workspaceId: string;
  number: number;
  url: string;
  head?: string | null | undefined;
  connectionId?: string | undefined;
  sourceGeneration?: number | undefined;
  threadId?: string;
  recordHostMerge?: boolean;
}) {
  const [reviewed, setReviewed] =
    useState<PostApiWorkspacesWorkspaceIdPullRequestsNumberMergeBody | null>(
      null,
    );
  const client = useQueryClient();
  const showReceipt = useMergeReceipt(workspaceId);
  const diff = concord.useGetApiWorkspacesWorkspaceIdPullRequestsNumberDiff(
    workspaceId,
    String(number),
    omitUndefined({
      connectionId: reviewed?.connectionId,
      sourceGeneration: reviewed?.sourceGeneration,
      expectedPullRequestUrl: reviewed?.expectedPullRequestUrl,
      expectedHeadRevision: reviewed?.expectedHeadRevision,
      threadId,
    }),
    {
      query: {
        enabled: !!reviewed,
        retry: false,
      },
    },
  );
  const inspectedDiff = diff.data;
  const needsHostReview = inspectedDiff?.partial && !reviewed?.recordHostMerge;
  const refresh = () =>
    client.invalidateQueries({
      queryKey:
        concord.getGetApiWorkspacesWorkspaceIdPullRequestsQueryKey(workspaceId),
    });
  const merge = concord.usePostApiWorkspacesWorkspaceIdPullRequestsNumberMerge({
    mutation: {
      onError: refresh,
      onSuccess: async (receipt) => {
        setReviewed(null);
        void showReceipt(receipt);
        await Promise.all([
          refresh(),
          client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryKey(
                workspaceId,
              ),
          }),
          threadId &&
            client.invalidateQueries({
              queryKey:
                concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdQueryKey(
                  workspaceId,
                  threadId,
                ),
            }),
        ]);
      },
    },
  });
  function inspect() {
    if (!connectionId || !sourceGeneration || !head) return;
    merge.reset();
    setReviewed({
      connectionId,
      sourceGeneration,
      ...(recordHostMerge && { recordHostMerge }),
      expectedPullRequestUrl: url,
      expectedHeadRevision: head,
    });
  }
  const sourceChanged =
    reviewed &&
    (connectionId !== reviewed.connectionId ||
      sourceGeneration !== reviewed.sourceGeneration ||
      url !== reviewed.expectedPullRequestUrl);
  const headChanged = reviewed && head !== reviewed.expectedHeadRevision;
  return (
    <>
      <Button
        size="sm"
        disabled={!head || !connectionId || !sourceGeneration}
        onClick={inspect}
      >
        {recordHostMerge ? "Record host merge" : "Merge PR"}
      </Button>
      <Dialog
        open={!!reviewed}
        onOpenChange={(open) => {
          if (!open && !merge.isPending) setReviewed(null);
        }}
      >
        <FormDialogContent
          title={
            reviewed?.recordHostMerge
              ? `Record host merge for PR #${number}`
              : `Review PR #${number} before merging`
          }
          description={
            <span className="break-all">
              Head {reviewed?.expectedHeadRevision}
            </span>
          }
          footer={
            <>
              <a
                href={browserForgeUrl(reviewed?.expectedPullRequestUrl ?? url)}
                target="_blank"
                rel="noreferrer"
                className="text-sm underline"
              >
                Open on Git host
              </a>
              {headChanged && !sourceChanged ? (
                <Button onClick={inspect}>Inspect new revision</Button>
              ) : (
                <Button
                  disabled={
                    !reviewed ||
                    (needsHostReview && !reviewed.reviewedFullDiff) ||
                    !!sourceChanged ||
                    diff.isError ||
                    inspectedDiff?.headSha !== reviewed?.expectedHeadRevision ||
                    merge.isPending ||
                    merge.isError
                  }
                  onClick={() => {
                    if (reviewed)
                      merge.mutate({
                        workspaceId,
                        number: String(number),
                        data: {
                          ...reviewed,
                          strategy: "merge",
                          deleteBranch: true,
                        },
                      });
                  }}
                >
                  {reviewed?.recordHostMerge
                    ? "Record merge receipt"
                    : "Confirm merge"}
                </Button>
              )}
            </>
          }
        >
          {sourceChanged && (
            <p role="alert">
              The repository connection changed. Open the current pull request
              to review it.
            </p>
          )}
          {headChanged && !sourceChanged && (
            <p role="status">
              The pull request changed. Inspect the new revision.
            </p>
          )}
          {(diff.error || merge.error) && (
            <p role="alert">{(diff.error ?? merge.error)?.message}</p>
          )}
          {needsHostReview && reviewed && (
            <div className="space-y-2 rounded-md border p-3 text-sm">
              <p>
                This diff may omit changes. Open the pull request on the Git
                host to review the full diff.
              </p>
              <label className="flex items-start gap-2">
                <Checkbox
                  checked={reviewed.reviewedFullDiff ?? false}
                  onCheckedChange={(checked) =>
                    setReviewed({
                      ...reviewed,
                      reviewedFullDiff: checked === true,
                    })
                  }
                />
                I reviewed the full diff on the Git host.
              </label>
            </div>
          )}
          {inspectedDiff &&
          inspectedDiff.headSha === reviewed?.expectedHeadRevision ? (
            <pre className="overflow-x-auto text-xs">
              {inspectedDiff.diff || "No file changes."}
            </pre>
          ) : diff.isPending ? (
            "Loading diff..."
          ) : null}
        </FormDialogContent>
      </Dialog>
    </>
  );
}
