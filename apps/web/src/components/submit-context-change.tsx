import { lazy, Suspense, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as concord from "@/api/generated/concord";
import {
  omitUndefined,
  contextChangeSchema,
  type ContextPublicationMode,
  type DraftArtifactInput,
} from "@concord/contracts";
import { projectStoryMarkdown } from "@concord/context/story";
import { Button } from "@/components/ui/button";
import { SparklesIcon } from "lucide-react";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { DraftAiReviewCard } from "@/platform-views";
import { ChangeComparison } from "@/components/change-comparison";
import { markdownBody, useWorkspace } from "@/lib/page-primitives";
import { createUuid } from "@/lib/uuid";
import { authoringOrigin, restoreEditSearch } from "@/lib/artifact-navigation";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type SnapshotRef,
  localEdits,
  keepEditsAfterSubmission,
  forgetEdit,
  submissionPending,
  submissionRecord,
  submissionAttempt,
  trackSubmission,
  submitting,
  retrySubmissionLookup,
  trackPublication,
  retainMissingSubmission,
  rememberEdit,
  retainedInputs,
  retainInput,
} from "@/lib/local-context-edit";

const AnnotatedStoryPreview = lazy(() =>
  import("@/components/annotated-story-preview").then((module) => ({
    default: module.AnnotatedStoryPreview,
  })),
);

function snapshotStory(input: string) {
  try {
    const request = contextChangeSchema.safeParse(JSON.parse(input));
    const artifact = request.data?.artifact;
    if (artifact?.type === "story") return artifact;
  } catch {
    return undefined;
  }
  return undefined;
}

async function withSubmissionLock<T>(requestId: string, run: () => Promise<T>) {
  return navigator.locks
    ? navigator.locks.request(`concord:submission:${requestId}`, run)
    : run();
}

export function useSubmissionStatus(
  workspaceId: string,
  requestId: string,
  enabled: boolean,
) {
  return concord.useGetApiWorkspacesWorkspaceIdChangesSubmissionsRequestId(
    workspaceId,
    requestId,
    {
      query: {
        enabled,
        retry: false,
        queryFn: ({ signal }) =>
          withSubmissionLock(requestId, () => {
            if (!navigator.locks && submitting(requestId))
              throw new Error(
                "Submission in progress. Check again when it finishes.",
              );
            return concord.getApiWorkspacesWorkspaceIdChangesSubmissionsRequestId(
              workspaceId,
              requestId,
              { signal },
            );
          }),
      },
    },
  );
}

export function SubmitContextChange({
  lastSnapshot,
  getRecoveryId,
  reviewOnly = false,
  compareSeparate,
  publishedRevision,
  workspaceId,
  requestId,
  path,
  existing,
  baseRevision,
  artifact,
  mode,
  prioritizeSave = artifact.type !== "story",
  onSubmitted,
  onResume,
  onRebase,
  savedDraft,
  reviewUpdate,
  mergeReceiptId,
  overrides,
}: ReturnType<typeof contextChangeSchema.parse> & {
  lastSnapshot: SnapshotRef;
  getRecoveryId: () => string;
  reviewOnly?: boolean;
  compareSeparate?: string | undefined;
  publishedRevision?: string | undefined;
  workspaceId: string;
  mode: ContextPublicationMode | undefined;
  prioritizeSave?: boolean;
  onSubmitted: (number: number) => void;
  onResume?: () => void;
  onRebase?: (change: ReturnType<typeof contextChangeSchema.parse>) => void;
  overrides?: {
    customId: string;
    customPath: string;
    customCapabilities: string;
  };
}) {
  const [open, setOpen] = useState(false);
  const [resumeFailed, setResumeFailed] = useState(false);
  const [storyReviewOpen, setStoryReviewOpen] = useState(false);
  const navigate = useNavigate();
  const origin = useLocation({
    select: (location) =>
      authoringOrigin(location.search, artifact.type === "story"),
  });
  const { data: workspace } = useWorkspace(workspaceId);
  const session = concord.useGetApiSession();
  const user = session.data?.user.email;
  const [selectedInput, setSelectedInput] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const checkReceipt =
    uncertain ||
    Boolean(user && submissionPending(workspaceId, user, requestId));
  const [statusMessage, setStatusMessage] = useState("");
  const preview = concord.usePostApiWorkspacesWorkspaceIdChangesPreview();
  const rebase = concord.usePostApiWorkspacesWorkspaceIdChangesRebase();
  const [resolutions, setResolutions] = useState<
    Record<string, "current" | "draft">
  >({});
  const [rebased, setRebased] = useState<{
    original: string;
    reviewUpdate?: NonNullable<
      ReturnType<typeof contextChangeSchema.parse>["reviewUpdate"]
    >;
    baseRevision: string;
    existing: boolean;
    artifact: DraftArtifactInput;
  }>();
  const submit = concord.usePostApiWorkspacesWorkspaceIdChangesSubmit();
  const review = concord.usePostApiWorkspacesWorkspaceIdChangesAiReviewInput();
  const original = JSON.stringify([
    requestId,
    path,
    existing,
    baseRevision,
    artifact,
    savedDraft,
    reviewUpdate,
  ]);
  const version =
    rebased?.original === original
      ? rebased
      : { baseRevision, existing, artifact };
  const data = {
    requestId,
    path,
    existing: version.existing,
    baseRevision: version.baseRevision,
    artifact: omitUndefined(version.artifact),
    ...(savedDraft && { savedDraft }),
    ...(reviewUpdate && {
      reviewUpdate:
        rebased?.original === original
          ? (rebased.reviewUpdate ?? reviewUpdate)
          : reviewUpdate,
    }),
    ...(mergeReceiptId && { mergeReceiptId }),
  };
  const current =
    preview.variables &&
    JSON.stringify(preview.variables.data) === JSON.stringify(data)
      ? preview.data
      : undefined;
  const reviewKey = savedDraft?.id ?? requestId;
  const reviewData =
    reviewOnly && reviewUpdate
      ? {
          requestId,
          path,
          artifact: data.artifact,
          existing: publishedRevision ? true : data.existing,
          baseRevision: publishedRevision ?? data.baseRevision,
        }
      : data;
  const inputVersion = JSON.stringify({ ...reviewData, requestId: reviewKey });
  const inputs = user ? retainedInputs(workspaceId, user, reviewKey) : [];
  const selected =
    inputs.find((item) => item.id === selectedInput) ?? inputs[0];
  const snapshot =
    selected ??
    (review.data && {
      ...review.data,
      input: JSON.stringify(review.variables?.data),
    });
  const isStory = artifact.type === "story";
  const reviewedStory =
    isStory && storyReviewOpen && snapshot
      ? snapshotStory(snapshot.input)
      : undefined;
  const canReview =
    workspace?.aiValidationEnabled && workspace.actions.includes("product.use");
  const action = reviewUpdate
    ? {
        label: "Update review",
        pending: "Updating review…",
        description:
          "Concord publishes your changes when a maintainer merges the pull request.",
      }
    : mode === "forge_review"
      ? {
          label: "Request review",
          pending: "Requesting review…",
          description:
            "This opens a review. Concord publishes your changes when a maintainer merges the pull request.",
        }
      : {
          label: isStory ? "Publish story" : "Publish document",
          pending: "Publishing…",
          description: `Confirm to publish this ${isStory ? "story" : "document"} directly to the context repository.`,
        };
  const check = () => {
    submit.reset();
    setStatusMessage("");
    rebase.reset();
    if (onRebase || compareSeparate) {
      setResolutions({});
      rebase.mutate({ workspaceId, data });
    } else preview.mutate({ workspaceId, data });
    setOpen(true);
  };
  const status = useSubmissionStatus(workspaceId, requestId, false);
  function changeOpen(next: boolean) {
    if (!next && submit.isPending) return;
    if (!next && rebased?.original === original) {
      if (!user || !workspace) {
        setResumeFailed(true);
        return;
      }
      const recoveryId = getRecoveryId();
      const previous = localEdits(workspaceId, user).find(
        (item) =>
          item.edit.requestId === requestId && item.storageId === recoveryId,
      )?.edit;
      const storageId = isStory ? createUuid() : recoveryId;
      if (
        !rememberEdit(
          workspaceId,
          user,
          {
            ...data,
            ...(compareSeparate && { requestId: compareSeparate }),
            ...omitUndefined({
              customId: previous?.customId,
              customPath: previous?.customPath,
              customCapabilities:
                JSON.stringify(previous?.artifact.capabilities) ===
                JSON.stringify(data.artifact.capabilities)
                  ? previous?.customCapabilities
                  : data.artifact.capabilities.join(", "),
            }),
          },
          storageId,
          {
            origin,
            ...(!isStory && {
              lastSnapshot: { current: lastSnapshot.current },
            }),
          },
        )
      ) {
        setResumeFailed(true);
        return;
      }
      const originalSnapshot =
        lastSnapshot.current ?? lastSnapshot.restoredStory;
      if (isStory && originalSnapshot)
        forgetEdit(workspaceId, user, recoveryId, originalSnapshot);
      if (!isStory && onResume) onResume();
      else
        void navigate({
          to: "/$workspaceSlug/changes/$editId",
          params: { workspaceSlug: workspace.slug, editId: storageId },
          search: restoreEditSearch(),
          state: { continuedAtTimeOrigin: performance.timeOrigin },
          ignoreBlocker: true,
        });
    }
    setResumeFailed(false);
    setOpen(next);
  }
  return (
    <>
      {(!reviewOnly || checkReceipt || compareSeparate) && (
        <Button
          type="button"
          variant={prioritizeSave ? "outline" : "default"}
          disabled={!baseRevision || !mode}
          onClick={check}
        >
          {checkReceipt && savedDraft && !isStory
            ? "Check submission status"
            : compareSeparate && !checkReceipt
              ? "Compare latest version"
              : reviewOnly
                ? "Check publication"
                : onRebase
                  ? "Compare latest version"
                  : action.label}
        </Button>
      )}
      {!onRebase &&
        canReview &&
        (artifact.type === "story" || artifact.type === "feature") && (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={!baseRevision || review.isPending}
              onClick={() => {
                if (isStory) setStoryReviewOpen(true);
                review.mutate(
                  { workspaceId, data: reviewData },
                  {
                    onSuccess: (record) => {
                      if (user)
                        retainInput(workspaceId, user, reviewKey, {
                          ...record,
                          input: inputVersion,
                        });
                      setSelectedInput(record.id);
                    },
                  },
                );
              }}
            >
              {isStory && (
                <SparklesIcon data-icon="inline-start" aria-hidden="true" />
              )}
              Review inputs for AI
            </Button>
            {isStory && snapshot && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setStoryReviewOpen(true)}
              >
                View snapshot review
              </Button>
            )}
            {!isStory && review.error && (
              <Alert variant="destructive">
                <AlertDescription>{review.error.message}</AlertDescription>
              </Alert>
            )}
            {!isStory && snapshot && (
              <div>
                {inputs.length > 1 && (
                  <label>
                    Review inputs{" "}
                    <select
                      value={snapshot.id}
                      onChange={(event) => setSelectedInput(event.target.value)}
                    >
                      {inputs.map((item) => (
                        <option key={item.id} value={item.id}>
                          {new Date(item.updatedAt).toLocaleString()}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {snapshot.input !== inputVersion && (
                  <p>This review covers an earlier version of your edits.</p>
                )}
                <DraftAiReviewCard
                  workspaceId={workspaceId}
                  key={snapshot.id}
                  draftId={snapshot.id}
                  draftUpdatedAt={snapshot.updatedAt}
                  kind={artifact.type}
                  dirty={false}
                />
              </div>
            )}
          </>
        )}
      {isStory && canReview && (
        <Dialog open={storyReviewOpen} onOpenChange={setStoryReviewOpen}>
          <DialogContent
            initialFocus="content"
            className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 motion-reduce:animate-none sm:max-w-5xl"
          >
            <DialogHeader className="shrink-0 border-b px-4 py-4 pe-12 sm:px-6">
              <DialogTitle>AI story review</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {reviewedStory?.title ?? (artifact.title || "Untitled story")}
              </DialogDescription>
            </DialogHeader>
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 sm:p-6">
              {review.isPending ? (
                <p role="status">Preparing a snapshot of your edits…</p>
              ) : (
                <>
                  {review.error && (
                    <Alert variant="destructive">
                      <AlertDescription>
                        {review.error.message} Close the review and choose
                        Review inputs for AI to try again.
                      </AlertDescription>
                    </Alert>
                  )}
                  {snapshot && (
                    <>
                      {inputs.length > 1 && (
                        <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          Draft snapshot
                          <NativeSelect
                            value={snapshot.id}
                            onChange={(event) =>
                              setSelectedInput(event.target.value)
                            }
                          >
                            {inputs.map((item) => (
                              <NativeSelectOption key={item.id} value={item.id}>
                                {new Date(item.updatedAt).toLocaleString()}
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                        </label>
                      )}
                      {snapshot.input !== inputVersion && (
                        <p
                          role="status"
                          className="border-s-2 border-warning ps-3 text-sm"
                        >
                          This snapshot contains an earlier version of your
                          edits.
                        </p>
                      )}
                      <DraftAiReviewCard
                        key={snapshot.id}
                        workspaceId={workspaceId}
                        draftId={snapshot.id}
                        draftUpdatedAt={snapshot.updatedAt}
                        dirty={false}
                        inputLabel="Draft snapshot"
                        {...(reviewedStory && {
                          renderStory: (report) => {
                            const body = projectStoryMarkdown(
                              reviewedStory.markdown,
                            );
                            return (
                              <section
                                aria-label="Story snapshot"
                                className="flex min-w-0 flex-col gap-4"
                              >
                                <h2 className="text-base font-semibold tracking-tight">
                                  {report
                                    ? "Annotated story"
                                    : "Story snapshot"}
                                </h2>
                                <Suspense
                                  fallback={
                                    <Skeleton className="h-48 w-full rounded-lg" />
                                  }
                                >
                                  <AnnotatedStoryPreview
                                    workspaceId={workspaceId}
                                    title={reviewedStory.title}
                                    description={body.description}
                                    acceptanceCriteria={body.acceptanceCriteria}
                                    report={report ?? null}
                                    markdownClassName={markdownBody}
                                  />
                                </Suspense>
                              </section>
                            );
                          },
                        })}
                      />
                    </>
                  )}
                </>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          initialFocus="content"
          className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl motion-reduce:animate-none"
        >
          <DialogHeader className="shrink-0 border-b px-5 py-4 pe-12">
            <DialogTitle>Check changes</DialogTitle>
            <DialogDescription>
              {onRebase
                ? "Apply your changes to the latest version and resume editing. This does not publish them."
                : action.description}
            </DialogDescription>
          </DialogHeader>
          <div
            role="region"
            aria-label="Change preview"
            tabIndex={0}
            className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {(preview.isPending || rebase.isPending) && (
              <p role="status">Checking changes...</p>
            )}
            {(submit.error || preview.error) && (
              <Alert variant="destructive">
                <AlertDescription>
                  {(submit.error ?? preview.error)?.message}
                </AlertDescription>
              </Alert>
            )}
            {[submit.error?.code, preview.error?.code].some(
              (code) => code === "stale_base" || code === "review_changed",
            ) && (
              <Button
                type="button"
                disabled={rebase.isPending}
                onClick={() => {
                  setResolutions({});
                  rebase.mutate({ workspaceId, data });
                }}
              >
                Compare latest version
              </Button>
            )}
            {rebase.error && <p role="alert">{rebase.error.message}</p>}
            {rebase.data && (
              <section className="flex flex-col items-start gap-4">
                {rebase.data.conflicts.map((conflict) => (
                  <fieldset key={conflict.field} className="min-w-0 max-w-full">
                    <legend className="font-semibold">
                      Resolve {conflict.field}
                    </legend>
                    <div>
                      Base
                      <pre className="wrap-anywhere whitespace-pre-wrap">
                        {displayConflict(conflict.base)}
                      </pre>
                    </div>
                    {(["current", "draft"] as const).map((choice) => (
                      <label key={choice} className="block">
                        <input
                          type="radio"
                          name={conflict.field}
                          checked={resolutions[conflict.field] === choice}
                          onChange={() =>
                            setResolutions({
                              ...resolutions,
                              [conflict.field]: choice,
                            })
                          }
                        />
                        {choice === "current"
                          ? "Current source"
                          : conflict.field === "artifact" &&
                              !rebase.data?.existing
                            ? "Restore my version"
                            : "My edits"}
                        <pre className="wrap-anywhere whitespace-pre-wrap">
                          {displayConflict(conflict[choice])}
                        </pre>
                      </label>
                    ))}
                  </fieldset>
                ))}
                <Button
                  type="button"
                  disabled={rebase.data.conflicts.some(
                    (c) =>
                      !resolutions[c.field] ||
                      (c.field === "artifact" &&
                        resolutions[c.field] === "current"),
                  )}
                  onClick={() => {
                    const result = rebase.data!;
                    const merged = { ...result.artifact };
                    for (const conflict of result.conflicts) {
                      if (
                        conflict.field !== "artifact" &&
                        resolutions[conflict.field] === "current"
                      )
                        Object.assign(merged, {
                          [conflict.field]: conflict.current,
                        });
                    }
                    const version = {
                      ...(result.reviewUpdate || data.reviewUpdate
                        ? {
                            reviewUpdate:
                              result.reviewUpdate ?? data.reviewUpdate!,
                          }
                        : {}),
                      baseRevision: result.baseRevision,
                      existing: result.existing,
                      artifact: merged,
                    };
                    if (onRebase) {
                      onRebase({ ...data, ...version });
                      return;
                    }
                    setRebased({ original, ...version });
                    submit.reset();
                    rebase.reset();
                    preview.mutate({
                      workspaceId,
                      data: {
                        ...data,
                        ...version,
                        artifact: omitUndefined(merged),
                      },
                    });
                  }}
                >
                  {onRebase
                    ? "Apply and resume editing"
                    : "Check updated change"}
                </Button>
              </section>
            )}
            {current && (
              <>
                {current.errors.length > 0 && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {current.errors.map((error, index) => (
                        <p key={index}>{error.message}</p>
                      ))}
                    </AlertDescription>
                  </Alert>
                )}
                <ChangeComparison
                  before={current.previousArtifact}
                  after={version.artifact}
                  diff={current.diff}
                  updating={Boolean(reviewUpdate)}
                />
              </>
            )}
          </div>
          <DialogFooter className="m-0 shrink-0 flex-col sm:flex-wrap">
            {!onRebase &&
              preview.isSuccess &&
              !current &&
              !submit.isPending &&
              !rebase.data && (
                <>
                  <p role="status" className="basis-full">
                    The draft changed. Check the latest preview before
                    continuing.
                  </p>
                  <Button type="button" variant="outline" onClick={check}>
                    Refresh preview
                  </Button>
                </>
              )}
            {resumeFailed && (
              <>
                <p role="alert" className="basis-full">
                  Concord could not keep the resolution. Retry or return to your
                  original edits.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={submit.isPending}
                  onClick={() => {
                    setRebased(undefined);
                    setResumeFailed(false);
                    setOpen(false);
                  }}
                >
                  Discard resolution
                </Button>
              </>
            )}
            {statusMessage && (
              <p className="basis-full" role="status">
                {statusMessage}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={submit.isPending}
              onClick={() => changeOpen(false)}
            >
              Continue editing
            </Button>
            {reviewOnly && reviewUpdate && !checkReceipt && (
              <p role="status">This review can no longer be updated.</p>
            )}
            {checkReceipt && !submit.isPending && (
              <Button
                disabled={status.isFetching}
                type="button"
                variant="outline"
                onClick={async (event) => {
                  const button = event.currentTarget;
                  const marker =
                    user && submissionPending(workspaceId, user, requestId);
                  if (!retrySubmissionLookup(requestId)) return;
                  const result = await status.refetch();
                  const active =
                    user && submissionRecord(workspaceId, user, requestId);
                  if (user && marker !== active && !result.isSuccess) {
                    setStatusMessage(
                      "The submission changed in another tab. Check its status again.",
                    );
                    return;
                  }
                  if (result.isSuccess) {
                    if (
                      user &&
                      keepEditsAfterSubmission(
                        workspaceId,
                        user,
                        requestId,
                        getRecoveryId(),
                        lastSnapshot,
                        marker || null,
                      )
                    ) {
                      submissionPending(workspaceId, user, requestId, false);
                      if (button.isConnected) onSubmitted(result.data.number);
                      else if (lastSnapshot.current)
                        forgetEdit(
                          workspaceId,
                          user,
                          getRecoveryId(),
                          lastSnapshot,
                        );
                    }
                  } else if (result.error?.status === 404) {
                    if (user) {
                      const stored = lastSnapshot.current;
                      if (
                        marker &&
                        (!stored || stored === marker) &&
                        !JSON.parse(marker).saved &&
                        !lastSnapshot.reverted
                      ) {
                        if (
                          rememberEdit(
                            workspaceId,
                            user,
                            lastSnapshot.conflicted?.edit ??
                              JSON.parse(marker).edit,
                            getRecoveryId(),
                            { lastSnapshot, origin },
                          )
                        )
                          submissionPending(
                            workspaceId,
                            user,
                            requestId,
                            false,
                          );
                        else
                          retainMissingSubmission(
                            workspaceId,
                            user,
                            marker,
                            lastSnapshot,
                          );
                      } else {
                        submissionPending(workspaceId, user, requestId, false);
                        if (
                          stored &&
                          JSON.parse(stored).reverted &&
                          lastSnapshot.conflicted &&
                          !lastSnapshot.reverted
                        ) {
                          if (
                            forgetEdit(
                              workspaceId,
                              user,
                              getRecoveryId(),
                              stored,
                            )
                          )
                            lastSnapshot.current = undefined;
                        } else if (lastSnapshot.reverted)
                          forgetEdit(
                            workspaceId,
                            user,
                            getRecoveryId(),
                            lastSnapshot,
                          );
                      }
                    }
                    setUncertain(false);
                    setStatusMessage(
                      "No submission was found. Choose Continue editing to return to your changes.",
                    );
                  } else
                    setStatusMessage(
                      result.error?.message ??
                        "Could not verify the submission. Check again.",
                    );
                }}
              >
                Check submission status
              </Button>
            )}
            <Button
              type="button"
              hidden={Boolean(onRebase) || reviewOnly}
              disabled={
                !current?.diff ||
                Boolean(current.errors.length) ||
                submit.isPending ||
                checkReceipt
              }
              onClick={(event) => {
                if (!current) return;
                if (!mode) return;
                const button = event.currentTarget;
                const submitted = { ...data, ...overrides };
                const attempt = submissionAttempt(
                  submitted,
                  getRecoveryId(),
                  Boolean(
                    savedDraft &&
                    rebased?.original !== original &&
                    !lastSnapshot.current &&
                    !lastSnapshot.conflicted,
                  ),
                  origin,
                );
                const previous =
                  user && submissionRecord(workspaceId, user, requestId);
                if (
                  previous &&
                  JSON.parse(previous).missing &&
                  previous !== lastSnapshot.current
                ) {
                  setStatusMessage(
                    "Another tab changed these edits. Restore the newer copy before publishing.",
                  );
                  return;
                }
                if (user && submissionPending(workspaceId, user, requestId)) {
                  setUncertain(true);
                  setStatusMessage(
                    "Check the pending submission before trying again.",
                  );
                  return;
                }
                if (
                  !user ||
                  !submissionPending(workspaceId, user, requestId, attempt)
                ) {
                  setStatusMessage(
                    "Submission status could not be saved on this device. Your changes have not been submitted.",
                  );
                  return;
                }
                trackSubmission(
                  workspaceId,
                  user,
                  getRecoveryId(),
                  lastSnapshot,
                  attempt,
                );
                if (rebased?.original === original && !isStory) {
                  rememberEdit(workspaceId, user, submitted, getRecoveryId(), {
                    lastSnapshot,
                    origin,
                  });
                }
                void trackPublication(requestId, () =>
                  withSubmissionLock(requestId, () =>
                    submit.mutateAsync({
                      workspaceId,
                      data: {
                        ...data,
                        publicationMode: mode,
                        contentHash: current.contentHash,
                      },
                    }),
                  ),
                ).then(
                  (result) => {
                    if (
                      !keepEditsAfterSubmission(
                        workspaceId,
                        user,
                        requestId,
                        getRecoveryId(),
                        lastSnapshot,
                        attempt,
                      )
                    )
                      return;
                    submissionPending(workspaceId, user, requestId, false);
                    if (button.isConnected) onSubmitted(result.number);
                    else if (lastSnapshot.current)
                      forgetEdit(
                        workspaceId,
                        user,
                        getRecoveryId(),
                        lastSnapshot,
                      );
                  },
                  (error) => {
                    if (
                      submissionPending(workspaceId, user, requestId) !==
                      attempt
                    )
                      return;
                    if (error.status && error.status < 500) {
                      if (
                        lastSnapshot.current === attempt ||
                        lastSnapshot.conflicted
                      )
                        retainMissingSubmission(
                          workspaceId,
                          user,
                          attempt,
                          lastSnapshot,
                        );
                      else
                        submissionPending(workspaceId, user, requestId, false);
                    }
                    setUncertain(!error.status || error.status >= 500);
                  },
                );
              }}
            >
              {submit.isPending ? action.pending : action.label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function displayConflict(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
