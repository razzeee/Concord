import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  browserCheckProposalSchema,
  type BrowserCheckProposal,
} from "@concord/contracts";
import * as api from "@/api/generated/concord";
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

export function StoryBrowserChecks({
  workspaceId,
  storyId,
  revision,
  canRun,
  proposalFragment,
}: {
  workspaceId: string;
  storyId: string;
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
  function closeProposal() {
    setProposal(null);
    setRetryDefaults(null);
    if (new URLSearchParams(proposalFragment).has("browserCheck"))
      void navigate({
        to: ".",
        search: true,
        hash: "",
        replace: true,
        resetScroll: false,
      });
  }
  const [proposal, setProposal] = useState<BrowserCheckProposal | null>(() => {
    const raw = new URLSearchParams(proposalFragment).get("browserCheck");
    if (!raw) return null;
    try {
      return browserCheckProposalSchema.safeParse(JSON.parse(raw)).data ?? null;
    } catch {
      return null;
    }
  });
  const [retryDefaults, setRetryDefaults] =
    useState<BrowserCheckProposal | null>(null);
  const data = history.data;
  const application =
    canRun && data?.storyCurrent && data.storyRevision === revision
      ? data.application
      : null;
  const criteria = data?.criteria ?? [];
  const staleCriterion =
    proposal &&
    data &&
    (proposal.storyRevision !== data.storyRevision ||
      !criteria.some(
        (c) =>
          c.offset === proposal.criterion.offset &&
          c.text === proposal.criterion.text,
      ));
  const applicationChanged =
    proposal &&
    application &&
    (proposal.application.connectionId !== application.connectionId ||
      proposal.application.generation !== application.generation ||
      proposal.application.revision !== application.revision);
  function prepare(offset: number, previous = retryDefaults) {
    const criterion = criteria.find((item) => item.offset === offset);
    if (!application || !criterion) return setProposal(null);
    setRetryDefaults(null);
    confirm.reset();
    const wording = criterion.text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "");
    setProposal({
      storyRevision: revision,
      application,
      criterion,
      width: previous?.width ?? 390,
      height: previous?.height ?? 844,
      action:
        previous?.action ??
        data?.previewDefaults?.action ??
        `Open the preview and test this criterion: ${wording}`.slice(0, 1000),
      expected:
        previous?.expected ??
        data?.previewDefaults?.expected ??
        wording.slice(0, 1000),
    });
  }
  return (
    <Card aria-label="Browser checks">
      <CardHeader>
        <CardTitle>Browser checks</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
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
                    The story or its application changed. Reload the story to
                    review the current revision.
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
                  disabled={confirm.isPending}
                  value={
                    staleCriterion ? "" : (proposal?.criterion.offset ?? "")
                  }
                  onChange={(event) =>
                    prepare(
                      event.target.value === ""
                        ? -1
                        : Number(event.target.value),
                    )
                  }
                >
                  <NativeSelectOption value="">
                    Select a criterion
                  </NativeSelectOption>
                  {criteria.map((item) => (
                    <NativeSelectOption key={item.offset} value={item.offset}>
                      {item.text}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
            {canRun && data && !data.application && (
              <p>No synchronized application revision is available.</p>
            )}
            {proposal && canRun && data && (
              <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!application || applicationChanged || staleCriterion)
                    return;
                  confirm.mutate(
                    { workspaceId, storyArtifactId: storyId, data: proposal },
                    {
                      onError: () => {
                        void history.refetch();
                      },
                      onSuccess: async () => {
                        await history.refetch();
                        closeProposal();
                      },
                    },
                  );
                }}
              >
                <p>
                  Application revision{" "}
                  <code className="break-all">
                    {proposal.application.revision}
                  </code>
                </p>
                <FieldGroup>
                  {staleCriterion && (
                    <p role="alert">
                      This proposal refers to an earlier story revision. Select
                      the current criterion before confirming.
                    </p>
                  )}
                  {data?.previewDefaults && (
                    <p>
                      To choose a name, enter{" "}
                      <code>
                        Submit a draft named "Release notes" and reload.
                      </code>{" "}
                      Set the expected outcome to{" "}
                      <code>The submitted draft is listed after reload.</code>{" "}
                      or <code>The list is empty after reload.</code>
                    </p>
                  )}
                  {(["action", "expected"] as const).map((key) => (
                    <Field key={key}>
                      <FieldLabel htmlFor={`browser-${key}`}>
                        {key === "action" ? "Action" : "Expected outcome"}
                      </FieldLabel>
                      <Textarea
                        id={`browser-${key}`}
                        disabled={confirm.isPending}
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
                          disabled={confirm.isPending}
                          required
                          type="number"
                          min={240}
                          max={2560}
                          value={proposal[key] || ""}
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
                {confirm.isError && <p role="alert">{confirm.error.message}</p>}
                {applicationChanged && (
                  <div>
                    <p>
                      The application changed after you prepared this check.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={confirm.isPending}
                      onClick={() =>
                        prepare(proposal.criterion.offset, proposal)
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
                      !application ||
                      Boolean(applicationChanged) ||
                      Boolean(staleCriterion) ||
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
            {data?.attempts?.map((attempt) => (
              <article
                key={attempt.id}
                data-confirmed={confirm.data?.id === attempt.id || undefined}
                className="flex flex-col gap-2 border-t pt-4 motion-safe:data-confirmed:animate-in motion-safe:data-confirmed:fade-in motion-safe:data-confirmed:duration-200"
              >
                <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                  <Badge
                    variant={
                      attempt.outcome === "Failed" ? "destructive" : "secondary"
                    }
                  >
                    {attempt.outcome}
                  </Badge>
                  {attempt.observation}
                </h3>
                <blockquote className="border-s-2 ps-3 whitespace-pre-wrap">
                  {attempt.criterion.text}
                </blockquote>
                {attempt.storyRevision !== revision && (
                  <p>
                    {attempt.outcome === "Pending" ||
                    attempt.outcome === "Blocked"
                      ? revision === data.storyRevision
                        ? "Confirmed against an earlier story revision"
                        : "Confirmed against a different story revision"
                      : revision === data.storyRevision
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
                  Application revision:{" "}
                  <code>{attempt.application.revision}</code>
                </p>
                <p className="break-all text-sm text-muted-foreground">
                  Confirmed {new Date(attempt.confirmedAt).toLocaleString()} by{" "}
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
