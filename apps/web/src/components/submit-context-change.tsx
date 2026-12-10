import { useState } from "react";
import * as concord from "@/api/generated/concord";
import {
  omitUndefined,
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
import { retainedInputs, retainInput } from "@/lib/local-context-edit";

export function SubmitContextChange({
  workspaceId,
  requestId,
  path,
  existing,
  baseRevision,
  artifact,
  mode,
  onSubmitted,
  savedDraft,
  reviewUpdate,
  mergeReceiptId,
}: {
  workspaceId: string;
  requestId: string;
  path: string;
  existing: boolean;
  baseRevision: string;
  artifact: DraftArtifactInput;
  mode: ContextPublicationMode | undefined;
  onSubmitted: (number: number) => void;
  savedDraft?: { id: string; updatedAt: string };
  mergeReceiptId?: number | undefined;
  reviewUpdate?: { draftId: string; head: string };
}) {
  const [open, setOpen] = useState(false);
  const { data: workspace } = useWorkspace(workspaceId);
  const session = concord.useGetApiSession();
  const user = session.data?.user.email;
  const [selectedInput, setSelectedInput] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const preview = concord.usePostApiWorkspacesWorkspaceIdChangesPreview();
  const rebase = concord.usePostApiWorkspacesWorkspaceIdChangesRebase();
  const [resolutions, setResolutions] = useState<
    Record<string, "current" | "draft">
  >({});
  const [rebased, setRebased] = useState<{
    original: string;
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
    ...(reviewUpdate && { reviewUpdate }),
    ...(mergeReceiptId && { mergeReceiptId }),
  };
  const current =
    preview.variables &&
    JSON.stringify(preview.variables.data) === JSON.stringify(data)
      ? preview.data
      : undefined;
  const inputs = user ? retainedInputs(workspaceId, user, requestId) : [];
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
    rebase.reset();
    preview.mutate({ workspaceId, data });
    setOpen(true);
  };
  const status = concord.useGetApiWorkspacesWorkspaceIdDraftsDraftId(
    workspaceId,
    savedDraft?.id ?? requestId,
    { query: { enabled: false, retry: false } },
  );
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
                        retainInput(workspaceId, user, requestId, {
                          ...record,
                          input: JSON.stringify(data),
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
                {snapshot.input !== JSON.stringify(data) && (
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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Check changes</DialogTitle>
            <DialogDescription>
              {existing
                ? "Compare the proposed change with the published version."
                : "Check the document before submitting it."}
            </DialogDescription>
          </DialogHeader>
          {preview.isPending && <p role="status">Checking changes...</p>}
          {(submit.error || preview.error) && (
            <Alert variant="destructive">
              <AlertDescription>
                {(submit.error ?? preview.error)?.message}
              </AlertDescription>
            </Alert>
          )}
          {(submit.error?.code === "stale_base" ||
            preview.error?.code === "stale_base") && (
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
            <section>
              {rebase.data.conflicts.map((conflict) => (
                <fieldset key={conflict.field}>
                  <legend>Resolve {conflict.field}</legend>
                  <div>
                    Base
                    <pre className="whitespace-pre-wrap">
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
                      <pre className="whitespace-pre-wrap">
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
            <div className="max-h-96 overflow-auto">
              {current.errors.map((error, index) => (
                <p key={index}>{error.message}</p>
              ))}
              <ChangeComparison
                before={current.previousArtifact}
                after={version.artifact}
                diff={current.diff}
                updating={Boolean(reviewUpdate)}
              />
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submit.isPending}
              onClick={() => setOpen(false)}
            >
              Continue editing
            </Button>
            {uncertain && (
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  const result = await status.refetch();
                  if (result.data?.publicationOperationId === requestId)
                    onSubmitted(result.data.number);
                  else if (result.error?.status === 404) setUncertain(false);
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
                submit.isPending
              }
              onClick={() => {
                if (!current) return;
                if (!mode) return;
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
                    onSuccess: (result) => onSubmitted(result.number),
                    onError: () => setUncertain(true),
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
