import { sessionKey } from "@/lib/storage-key";
import { MarkdownPreview } from "@/components/markdown-editor";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import { formatExactTime } from "@/lib/time";
import { NewThreadDialog } from "@/components/new-thread-dialog";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { useMemo, useState } from "react";
import { z } from "zod";
import { v5 as nameUuid } from "uuid";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  browserCheckProposalSchema,
  browserCheckConfirmationSchema,
  legacyBrowserCheckIdSchema,
  ambiguousBrowserCheckMessage,
  draftPreviewInstructions,
  isPreviewScreenshot,
  matchesCheckApplication,
  matchesCheckCriterion,
  matchesCheckProposal,
  type BrowserCheckProposal,
  type BrowserCheckConfirmation,
  type WorkbenchThreadSummary,
} from "@werkli/contracts";
import * as api from "@/api/generated/werkli";
import { ApiError } from "@/lib/api-client";
import { createUuid } from "@/lib/uuid";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

const pendingCheckSchema = z.object({
  submission: browserCheckConfirmationSchema,
  legacyRefused: z.boolean(),
});

function readPendingCheck(key: string) {
  try {
    return pendingCheckSchema.safeParse(
      JSON.parse(sessionStorage.getItem(sessionKey(key)) ?? "null"),
    ).data;
  } catch {
    return undefined;
  }
}

function ApplicationPin({
  application,
}: {
  application: BrowserCheckProposal["application"];
}) {
  return (
    <span className="break-all">
      Application repository: {application.fullName ?? "Name not recorded"}
      <br />
      Connection: <code>{application.connectionId}</code> (generation{" "}
      {application.generation})
      <br />
      Application revision: <code>{application.revision}</code>
    </span>
  );
}

export function StoryBrowserChecks({
  userId,
  workspaceId,
  storyId,
  storyPath,
  threads,
  revision,
  canRun,
  proposalFragment,
}: {
  userId: string;
  workspaceId: string;
  storyId: string;
  storyPath: string;
  threads: WorkbenchThreadSummary[];
  revision: string;
  canRun: boolean;
  proposalFragment: string;
}) {
  const history =
    api.useGetApiWorkspacesWorkspaceIdStoriesStoryArtifactIdBrowserChecks(
      workspaceId,
      storyId,
      { query: { refetchInterval: 10000 } },
    );
  const confirm =
    api.usePostApiWorkspacesWorkspaceIdStoriesStoryArtifactIdBrowserChecks();
  const navigate = useNavigate();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [fixPrompt, setFixPrompt] = useState("");
  const queryClient = useQueryClient();
  const pendingKey = JSON.stringify([
    "werkli.browser-check",
    userId,
    workspaceId,
    storyId,
    proposalFragment,
  ]);
  const [storageFailed, setStorageFailed] = useState(false);
  const [linkedProposal] = useState<BrowserCheckConfirmation | null>(() => {
    const params = new URLSearchParams(proposalFragment);
    const raw = params.get("browserCheck");
    if (!raw) return null;
    try {
      const linked = browserCheckProposalSchema.parse(JSON.parse(raw));
      const confirmationId =
        browserCheckConfirmationSchema.shape.confirmationId.safeParse(
          params.get("confirmationId"),
        ).data ?? nameUuid(JSON.stringify(linked), nameUuid.URL);
      return { ...linked, confirmationId, expectedActorId: userId };
    } catch {
      return null;
    }
  });
  const [pending, setPending] = useState(() => readPendingCheck(pendingKey));
  const submitted = pending?.submission;
  const [proposal, setProposal] = useState(submitted ?? linkedProposal);
  function rememberSubmission(
    submission: BrowserCheckConfirmation,
    legacyRefused = false,
  ) {
    const record = { submission, legacyRefused };
    try {
      sessionStorage.setItem(sessionKey(pendingKey), JSON.stringify(record));
      setPending(record);
      setStorageFailed(false);
      return true;
    } catch {
      setStorageFailed(true);
      return false;
    }
  }
  function forgetPendingCheck() {
    setPending(undefined);
    try {
      sessionStorage.removeItem(sessionKey(pendingKey));
    } catch {
      return;
    }
  }
  async function closeProposal() {
    forgetPendingCheck();
    setProposal(null);
    setRetryDefaults(null);
    if (new URLSearchParams(proposalFragment).has("browserCheck"))
      await navigate({
        to: ".",
        search: true,
        hash: "",
        replace: true,
        resetScroll: false,
      });
  }
  const [retryDefaults, setRetryDefaults] =
    useState<BrowserCheckProposal | null>(null);
  const data = history.data;
  const application =
    canRun && data?.storyCurrent && data.storyRevision === revision
      ? data.application
      : null;
  const criteria = data?.criteria ?? [];
  const criterionOptions = useMemo(
    () =>
      data?.criteria.map(({ offset, text }) => (
        <NativeSelectOption key={offset} value={offset}>
          {toString(fromMarkdown(text))}
        </NativeSelectOption>
      )),
    [data?.criteria],
  );
  const staleCriterion =
    proposal &&
    data &&
    !matchesCheckCriterion(data.storyRevision, criteria, proposal);
  const applicationChanged =
    proposal &&
    application &&
    !matchesCheckApplication(application, proposal.application);
  const historyAttempts = data?.attempts ?? [];
  const confirmed =
    proposal &&
    historyAttempts.find(
      (attempt) =>
        attempt.confirmedBy === userId &&
        attempt.confirmationId === proposal.confirmationId,
    );
  const attempts = confirmed
    ? [
        confirmed,
        ...historyAttempts.filter((attempt) => attempt.id !== confirmed.id),
      ]
    : historyAttempts;
  const reviewedProposal =
    submitted ??
    (linkedProposal &&
    proposal &&
    !matchesCheckProposal(proposal, linkedProposal)
      ? proposal
      : null);
  const awaitingReceipt = Boolean(submitted && !confirmed);
  const ambiguousLegacy =
    !confirmed &&
    legacyBrowserCheckIdSchema.safeParse(proposal?.confirmationId).success &&
    (pending?.legacyRefused ||
      historyAttempts.some(
        (attempt) => attempt.confirmedBy === userId && !attempt.confirmationId,
      ));
  const replayRejected = [
    "actor_changed",
    "legacy_confirmation_unknown",
    "confirmation_conflict",
  ].includes(confirm.error?.code ?? "");
  const canConfirm =
    !ambiguousLegacy &&
    !replayRejected &&
    (awaitingReceipt ||
      (application && !applicationChanged && !staleCriterion));
  function prepare(
    offset: number,
    previous = retryDefaults,
    confirmationId = createUuid(),
  ) {
    forgetPendingCheck();
    const criterion = criteria.find((item) => item.offset === offset);
    if (!application || !criterion) return setProposal(null);
    setRetryDefaults(null);
    confirm.reset();
    setStorageFailed(false);
    const wording = criterion.text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "");
    const previousCheck =
      previous?.criterion.text === criterion.text ? previous : null;
    const defaults = data?.previewDefaults;
    const matchingInstructions =
      defaults && draftPreviewInstructions(defaults.action, wording);
    const action = defaults
      ? matchingInstructions && defaults.action
      : `Open the preview and test this criterion: ${wording}`.slice(0, 1000);
    setProposal({
      confirmationId,
      expectedActorId: userId,
      storyRevision: revision,
      application,
      criterion,
      width: previousCheck?.width ?? 390,
      height: previousCheck?.height ?? 844,
      action: previousCheck?.action ?? action ?? "",
      ...(previousCheck?.steps ? { steps: previousCheck.steps } : {}),
      expected:
        previousCheck?.expected ??
        matchingInstructions?.expected ??
        wording.slice(0, 1000),
    });
  }
  return (
    <Card aria-label="Browser checks">
      <CardHeader>
        <CardTitle>Browser checks</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {application && criteria.length > 0 && (
          <p className="text-sm text-muted-foreground">
            This preview checks whether a named draft remains listed after
            submission and reload. Screenshots record what appeared without
            testing the criterion.
          </p>
        )}
        {fixPrompt && application && (
          <NewThreadDialog
            workspaceId={workspaceId}
            open
            onOpenChange={(open) => {
              if (!open) setFixPrompt("");
            }}
            initialTitle={`Investigate failed check for ${storyId}`}
            initialPrompt={fixPrompt}
            story={{
              storyArtifactId: storyId,
              storyPath,
              storyRevision: revision,
              targetRepositoryId: application.connectionId,
            }}
            onCreated={(thread) =>
              void navigate({
                to: "/$workspaceSlug/workbench/$threadNumber",
                params: { workspaceSlug, threadNumber: String(thread.number) },
              })
            }
          />
        )}
        {history.isError ? (
          <p role="alert">Browser check history is unavailable.</p>
        ) : (
          <>
            {canRun &&
              data &&
              (!data.storyCurrent ||
                revision !== data.storyRevision ||
                (proposal && !application)) && (
                <div role="alert">
                  <p>
                    The story or its application changed. Reload to see which
                    checks are available.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={confirm.isPending}
                    onClick={() => window.location.reload()}
                  >
                    Reload story
                  </Button>
                </div>
              )}
            {application && criteria.length > 0 && (
              <Field>
                <FieldLabel htmlFor="browser-criterion">
                  Acceptance criterion
                </FieldLabel>
                {retryDefaults && !proposal && (
                  <div>
                    <p>Select the current criterion for this retry.</p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setRetryDefaults(null)}
                    >
                      Cancel retry
                    </Button>
                  </div>
                )}
                <NativeSelect
                  id="browser-criterion"
                  autoFocus={Boolean(proposal && proposalFragment)}
                  disabled={awaitingReceipt || confirm.isPending}
                  value={
                    staleCriterion ? "" : (proposal?.criterion.offset ?? "")
                  }
                  onChange={(event) =>
                    prepare(
                      event.target.value === ""
                        ? -1
                        : Number(event.target.value),
                      retryDefaults,
                      confirmed || retryDefaults
                        ? undefined
                        : (proposal?.confirmationId ??
                            linkedProposal?.confirmationId),
                    )
                  }
                >
                  <NativeSelectOption value="">
                    Select a criterion
                  </NativeSelectOption>
                  {criterionOptions}
                </NativeSelect>
              </Field>
            )}
            {canRun && data && !data.application && (
              <p>No synchronized application revision is available.</p>
            )}
            {proposal && !confirmed && canRun && data && (
              <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!canConfirm) return;
                  const submission =
                    browserCheckConfirmationSchema.parse(proposal);
                  if (!rememberSubmission(submission)) return;
                  confirm.mutate(
                    {
                      workspaceId,
                      storyArtifactId: storyId,
                      data: submission,
                    },
                    {
                      onError: (error) => {
                        if (error.code === "legacy_confirmation_unknown")
                          rememberSubmission(submission, true);
                        if (
                          error instanceof ApiError &&
                          error.code === "stale_base"
                        )
                          forgetPendingCheck();
                        void history.refetch();
                      },
                      onSuccess: async () => {
                        await closeProposal();
                        await queryClient.invalidateQueries({
                          queryKey: history.queryKey,
                        });
                      },
                    },
                  );
                }}
              >
                <p>
                  <ApplicationPin
                    application={
                      application && !applicationChanged
                        ? application
                        : proposal.application
                    }
                  />
                </p>
                <FieldGroup>
                  {staleCriterion && !awaitingReceipt && (
                    <p role="alert">
                      This proposal refers to an earlier story revision. Select
                      the current criterion before confirming.
                    </p>
                  )}
                  {isPreviewScreenshot(proposal) ? (
                    <p>This capture does not test the acceptance criterion.</p>
                  ) : (
                    data?.previewDefaults && (
                      <div className="flex flex-col gap-2">
                        <p>
                          This preview can submit a named draft, reload the
                          page, and check whether the draft is listed or the
                          list is empty. If that does not test this criterion,
                          cancel to leave it untested.
                        </p>
                        <details>
                          <summary>Supported action and outcomes</summary>
                          <p>
                            To choose a name, enter{" "}
                            <code>
                              Submit a draft named "Release notes" and reload.
                            </code>{" "}
                            Set the expected outcome to{" "}
                            <code>
                              The submitted draft is listed after reload.
                            </code>{" "}
                            or <code>The list is empty after reload.</code>
                          </p>
                        </details>
                      </div>
                    )
                  )}
                  {(["action", "expected"] as const).map((key) => (
                    <Field key={key}>
                      <FieldLabel htmlFor={`browser-${key}`}>
                        {key === "action" ? "Action" : "Expected outcome"}
                      </FieldLabel>
                      <Textarea
                        id={`browser-${key}`}
                        readOnly={!!proposal.steps}
                        disabled={awaitingReceipt || confirm.isPending}
                        required
                        maxLength={1000}
                        value={proposal[key]}
                        onChange={(e) =>
                          setProposal({ ...proposal, [key]: e.target.value })
                        }
                      />
                    </Field>
                  ))}
                  <div className="grid grid-cols-2 gap-3">
                    {(["width", "height"] as const).map((key) => (
                      <Field key={key}>
                        <FieldLabel htmlFor={`browser-${key}`}>
                          Viewport {key}
                        </FieldLabel>
                        <Input
                          id={`browser-${key}`}
                          disabled={awaitingReceipt || confirm.isPending}
                          required
                          type="number"
                          min={240}
                          max={2560}
                          value={String(proposal[key] || "")}
                          onChange={(e) =>
                            setProposal({
                              ...proposal,
                              [key]: Number(e.target.value),
                            })
                          }
                        />
                      </Field>
                    ))}
                  </div>
                </FieldGroup>
                {storageFailed && (
                  <p role="alert">
                    Allow session storage in this tab before confirming the
                    check.
                  </p>
                )}
                {ambiguousLegacy ? (
                  <p role="alert">{ambiguousBrowserCheckMessage}</p>
                ) : (
                  confirm.isError && <p role="alert">{confirm.error.message}</p>
                )}
                {awaitingReceipt &&
                  !ambiguousLegacy &&
                  !replayRejected &&
                  !confirm.isPending && (
                    <p role="status">
                      Confirm again to recover the submitted check.
                    </p>
                  )}
                {applicationChanged && !awaitingReceipt && (
                  <div>
                    <p>
                      The application changed after you prepared this check.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={confirm.isPending}
                      onClick={() =>
                        prepare(
                          proposal.criterion.offset,
                          proposal,
                          proposal.confirmationId,
                        )
                      }
                    >
                      Review current revision
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    disabled={
                      confirm.isPending ||
                      !canConfirm ||
                      !proposal.action.trim() ||
                      !proposal.expected.trim()
                    }
                  >
                    Confirm browser check
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={confirm.isPending}
                    onClick={closeProposal}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
            {data?.attempts?.length === 0 && <p>No confirmed checks yet.</p>}
            {attempts.map((attempt) => (
              <article
                key={attempt.id}
                data-confirmed={confirm.data?.id === attempt.id || undefined}
                className="flex flex-col gap-2 border-t pt-4 motion-safe:data-confirmed:animate-in motion-safe:data-confirmed:fade-in motion-safe:data-confirmed:duration-200"
              >
                {attempt.id === confirmed?.id && (
                  <div>
                    {reviewedProposal &&
                    !matchesCheckProposal(attempt, reviewedProposal) ? (
                      <p role="alert">
                        This check was already confirmed with different details.
                        Use Retry check to run another attempt.
                      </p>
                    ) : (
                      <p role="status">You already confirmed this check.</p>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={closeProposal}
                    >
                      Dismiss proposal
                    </Button>
                  </div>
                )}
                <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                  <Badge
                    variant={
                      attempt.outcome === "Failed" ? "destructive" : "secondary"
                    }
                  >
                    {attempt.outcome === "Passed" &&
                    isPreviewScreenshot(attempt)
                      ? "Screenshot captured"
                      : attempt.outcome}
                  </Badge>
                  {attempt.observation}
                </h3>
                <blockquote className="border-s-2 ps-3">
                  <MarkdownPreview markdown={attempt.criterion.text} />
                </blockquote>
                {attempt.storyRevision !== revision && (
                  <p>
                    {isPreviewScreenshot(attempt) ||
                    attempt.outcome === "Pending" ||
                    attempt.outcome === "Blocked"
                      ? revision === data?.storyRevision
                        ? "Confirmed against an earlier story revision"
                        : "Confirmed against a different story revision"
                      : revision === data?.storyRevision
                        ? "Tested an earlier story revision"
                        : "Tested a different story revision"}
                  </p>
                )}
                <p className="whitespace-pre-wrap">Action: {attempt.action}</p>
                <p className="whitespace-pre-wrap">
                  Expected: {attempt.expected}
                </p>
                <p>
                  Viewport: {attempt.width} × {attempt.height}
                </p>
                <p className="break-all text-sm text-muted-foreground">
                  Story revision: <code>{attempt.storyRevision}</code>
                  <br />
                  <ApplicationPin application={attempt.application} />
                </p>
                <p className="break-all text-sm text-muted-foreground">
                  Confirmed {formatExactTime(attempt.confirmedAt)} by{" "}
                  {attempt.confirmedBy}
                </p>
                {attempt.hasScreenshot ? (
                  <a
                    className="w-fit font-medium text-primary underline"
                    href={api.getGetApiWorkspacesWorkspaceIdStoriesStoryArtifactIdBrowserChecksAttemptIdScreenshotUrl(
                      workspaceId,
                      storyId,
                      attempt.id,
                    )}
                  >
                    Open screenshot
                  </a>
                ) : attempt.outcome !== "Pending" ? (
                  <p>Screenshot unavailable</p>
                ) : null}
                {application &&
                  attempt.outcome === "Failed" &&
                  !isPreviewScreenshot(attempt) && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        const draft = [
                          `Investigate failed browser check ${attempt.id} for ${storyPath} at ${attempt.storyRevision}.`,
                          `Tested ${attempt.application.fullName ?? attempt.application.connectionId} at ${attempt.application.revision} (${attempt.width}x${attempt.height}).`,
                          `Criterion: ${attempt.criterion.text}`,
                          `Action: ${attempt.action}`,
                          `Expected: ${attempt.expected}`,
                          `Observed: ${attempt.observation}`,
                          "Check the current revision before making changes.",
                        ].join("\n");
                        const thread = threads.find(
                          (t) =>
                            t.status === "active" &&
                            !t.profileRestriction &&
                            t.applicationConnectionId ===
                              application.connectionId &&
                            t.applicationSourceGeneration ===
                              application.generation &&
                            (t.storyMatchesCurrent ||
                              t.storyRevision === revision),
                        );
                        if (!thread) return setFixPrompt(draft);
                        void navigate({
                          to: "/$workspaceSlug/workbench/$threadNumber",
                          params: {
                            workspaceSlug,
                            threadNumber: String(thread.number),
                          },
                          state: { browserCheckDraft: draft },
                        });
                      }}
                    >
                      Investigate in Workbench
                    </Button>
                  )}
                {application && criteria.length > 0 && (
                  <Button
                    variant="outline"
                    disabled={confirm.isPending}
                    onClick={() => {
                      setRetryDefaults(attempt);
                      const matches = criteria.filter(
                        (item) => item.text === attempt.criterion.text,
                      );
                      const current =
                        attempt.storyRevision === revision
                          ? attempt.criterion
                          : matches.length === 1
                            ? matches[0]
                            : null;
                      prepare(current?.offset ?? -1, attempt);
                    }}
                  >
                    Retry check
                  </Button>
                )}
              </article>
            ))}
          </>
        )}
      </CardContent>
    </Card>
  );
}
