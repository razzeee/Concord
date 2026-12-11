import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import * as concord from "@/api/generated/concord";
import {
  omitUndefined,
  type contextChangeSchema,
  type ContextPublicationMode,
  type DraftArtifactInput,
} from "@concord/contracts";
import { Button } from "@/components/ui/button";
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
import { useWorkspace } from "@/lib/page-primitives";
import {
  localEdits,
  keepEditsAfterSubmission,
  submissionPending,
  submissionSnapshot,
  rememberEdit,
  retainedInputs,
  retainInput,
} from "@/lib/local-context-edit";

export function SubmitContextChange({
  workspaceId,
  requestId,
  path,
  existing,
  baseRevision,
  artifact,
  mode,
  onSubmitted,
  onResume,
  savedDraft,
  reviewUpdate,
  mergeReceiptId,
  overrides,
}: ReturnType<typeof contextChangeSchema.parse> & {
  workspaceId: string;
  mode: ContextPublicationMode | undefined;
  onSubmitted: (number: number) => void;
  onResume?: () => void;
  overrides?: {
    customId: string;
    customPath: string;
    customCapabilities: string;
  };
}) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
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
  const inputVersion = JSON.stringify({ ...data, requestId: reviewKey });
  const inputs = user ? retainedInputs(workspaceId, user, reviewKey) : [];
  const selected =
    inputs.find((item) => item.id === selectedInput) ?? inputs[0];
  const snapshot =
    selected ??
    (review.data && {
      ...review.data,
      input: JSON.stringify(review.variables?.data),
    });
  const label = reviewUpdate
    ? "Update review"
    : mode === "forge_review"
      ? "Request review"
      : artifact.type === "story"
        ? "Publish story"
        : "Publish document";
  const check = () => {
    submit.reset();
    setStatusMessage("");
    rebase.reset();
    preview.mutate({ workspaceId, data });
    setOpen(true);
  };
  const status =
    concord.useGetApiWorkspacesWorkspaceIdChangesSubmissionsRequestId(
      workspaceId,
      requestId,
      { query: { enabled: false, retry: false } },
    );
  function changeOpen(next: boolean) {
    if (!next && rebased?.original === original) {
      if (!user || !workspace) return;
      const previous = localEdits(workspaceId, user).find(
        ({ edit }) => edit.requestId === requestId,
      )?.edit;
      if (
        !rememberEdit(workspaceId, user, {
          ...data,
          ...omitUndefined({
            customId: previous?.customId,
            customPath: previous?.customPath,
            customCapabilities:
              JSON.stringify(previous?.artifact.capabilities) ===
              JSON.stringify(data.artifact.capabilities)
                ? previous?.customCapabilities
                : data.artifact.capabilities.join(", "),
          }),
        })
      )
        return;
      if (onResume) onResume();
      else
        void navigate({
          to: "/$workspaceSlug/changes/$editId",
          params: { workspaceSlug: workspace.slug, editId: requestId },
          search: { restore: true },
          ignoreBlocker: true,
        });
    }
    setOpen(next);
  }
  return (
    <>
      <Button type="button" disabled={!baseRevision || !mode} onClick={check}>
        {label}
      </Button>
      {workspace?.aiValidationEnabled &&
        workspace.actions.includes("product.use") &&
        (artifact.type === "story" || artifact.type === "feature") && (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={!baseRevision || review.isPending}
              onClick={() =>
                review.mutate(
                  { workspaceId, data },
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
                )
              }
            >
              Review inputs for AI
            </Button>
            {review.error && (
              <Alert variant="destructive">
                <AlertDescription>{review.error.message}</AlertDescription>
              </Alert>
            )}
            {snapshot && (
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
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          initialFocus="content"
          className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl motion-reduce:animate-none"
        >
          <DialogHeader className="shrink-0 border-b px-5 py-4 pe-12">
            <DialogTitle>Check changes</DialogTitle>
            <DialogDescription>
              {reviewUpdate
                ? "Compare your edits with the version already in review."
                : version.existing
                  ? "Compare your edits with the published version."
                  : "Review the new document before you submit it."}
            </DialogDescription>
          </DialogHeader>
          <div
            role="region"
            aria-label="Change preview"
            tabIndex={0}
            className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {preview.isPending && <p role="status">Checking changes...</p>}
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
                  Check updated change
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
            {checkReceipt && !submit.isPending && (
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  const result = await status.refetch();
                  if (result.isSuccess) {
                    if (
                      user &&
                      keepEditsAfterSubmission(workspaceId, user, requestId)
                    )
                      onSubmitted(result.data.number);
                  } else if (result.error?.status === 404) {
                    if (user)
                      submissionPending(workspaceId, user, requestId, false);
                    setUncertain(false);
                    setStatusMessage(
                      "No submission was found. You can confirm again.",
                    );
                  } else
                    setStatusMessage(
                      "Could not verify the submission. Check again.",
                    );
                }}
              >
                Check submission status
              </Button>
            )}
            <Button
              type="button"
              disabled={
                !current?.diff ||
                Boolean(current.errors.length) ||
                submit.isPending ||
                checkReceipt
              }
              onClick={() => {
                if (!current) return;
                if (!mode) return;
                if (
                  !user ||
                  !submissionPending(
                    workspaceId,
                    user,
                    requestId,
                    submissionSnapshot({
                      requestId,
                      path,
                      existing,
                      baseRevision,
                      artifact,
                      ...omitUndefined({
                        savedDraft,
                        reviewUpdate,
                        mergeReceiptId,
                      }),
                      ...overrides,
                    }),
                  )
                ) {
                  setStatusMessage(
                    "Submission status could not be saved on this device. Your changes have not been submitted.",
                  );
                  return;
                }
                submit.mutate(
                  {
                    workspaceId,
                    data: {
                      ...data,
                      publicationMode: mode,
                      contentHash: current.contentHash,
                    },
                  },
                  {
                    onSuccess: (result) => {
                      if (
                        user &&
                        !keepEditsAfterSubmission(workspaceId, user, requestId)
                      )
                        return;
                      if (user)
                        submissionPending(workspaceId, user, requestId, false);
                      onSubmitted(result.number);
                    },
                    onError: (error) => {
                      if (user && error.status && error.status < 500)
                        submissionPending(workspaceId, user, requestId, false);
                      setUncertain(!error.status || error.status >= 500);
                    },
                  },
                );
              }}
            >
              {label}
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
