import { formatExactTime } from "@/lib/time";
import { MarkdownPreview } from "@/components/markdown-editor";
import * as werkli from "@/api/generated/werkli";
import {
  deliveryPullRequestSearch,
  matchesStoryPullRequest,
} from "@/lib/story-pull-requests";
import { toast } from "@/components/ui/toast";
import { useCodingDelivery } from "@/lib/coding-delivery";
import type { StoryAiReport } from "@/lib/story-annotations";
import { cn } from "@/lib/utils";
import { FindingDecision } from "@/components/finding-decision";
import { FindingWorkbench } from "@/components/finding-workbench";
import { DeliveryMergeReceipt, ReviewMergeButton } from "./merge-receipt";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { EvidenceExcerpt } from "@/components/evidence-excerpt";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { productNavigation } from "@/lib/artifact-navigation";
import {
  useWorkbenchReadiness,
  WorkbenchRepositorySelect,
  WorkspaceSetupHint,
} from "@/components/workspace-readiness";
import {
  ChangedFilesTree,
  WorkspaceModelPicker,
  useWorkspaceModels,
  type SelectedModel,
} from "@/components/ai-elements";
import {
  RichCombobox,
  type RichComboboxOption,
} from "@/components/rich-combobox";
import { RelativeTime } from "@/components/relative-time";
import {
  FindingRecheck,
  type FindingRecheckTarget,
} from "@/components/finding-recheck";
import { FindingEvidence } from "@/components/finding-evidence";
import { DeliveryRevision } from "./delivery-revisions";
import {
  browserForgeUrl,
  forgePullRequestsUrl,
  gitForgeDisplayName,
  openInForgeLabel,
} from "@/lib/git-forge";
import { DesignImpact, type MappedFeature } from "./design-impact.js";
import {
  SaveImpactDraft,
  type ImpactDraftContext,
} from "./save-impact-draft.js";
import {
  omitUndefined,
  penpotReviewTarget,
  renderPromptTemplate,
  WORKSPACE_PROMPT_DEFAULTS,
} from "@werkli/contracts";
import {
  ReviewFindingsBar,
  type ReviewFindingFilter,
} from "@/components/review-findings-bar";
import type {
  SelectWorkbenchThread,
  WorkbenchRouteSearch,
} from "@/interactive-workbench-view";
const InteractiveWorkbenchPanel = lazy(() =>
  import("@/interactive-workbench-view").then((m) => ({
    default: m.InteractiveWorkbenchPanel,
  })),
);
const UnifiedDiffViewer = lazy(
  () => import("@/components/unified-diff-viewer"),
);
import {
  compareSeverity,
  findingForDiff,
  normalizeDiffPath,
  summarizeFindingsByFile,
  type DiffReviewFinding,
} from "@/lib/diff-annotations";
import type {
  DeliveryPullRequests,
  RequirementImpact,
  CodeReview,
  CodeReviewFinding,
  ConnectedRepositoryKind,
  Workspace,
} from "@werkli/contracts";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronRightIcon,
  GitMergeIcon,
  MoreHorizontalIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FilesIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  HistoryIcon,
  LayersIcon,
  Link2Icon,
  RefreshCwIcon,
  SparklesIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { ErrorAlert, ListSkeleton } from "@/lib/page-primitives";
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js";
import { Badge } from "./components/ui/badge.js";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs.js";
import { Button, buttonVariants } from "./components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu.js";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "./components/ui/card.js";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./components/ui/empty.js";
import { Field, FieldLabel } from "./components/ui/field.js";
import { SourcesRequiredEmpty } from "@/components/sources-required-empty";
import { Input } from "./components/ui/input.js";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select.js";
import { encodeRepoPath, useWorkspaceSlug } from "@/lib/workspace-route";

const pullRequestDate = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
});

function impactEvidenceLinks(workspaceSlug: string, report: RequirementImpact) {
  const root = `${window.location.origin}/${workspaceSlug}`;
  return {
    context: (path: string, revision: string) =>
      `${root}/context-evidence?${new URLSearchParams({ connectionId: report.contextConnectionId, revision, path })}`,
    code: (ref: RequirementImpact["features"][number]["references"][number]) =>
      report.codeSource
        ? `${root}/code/blob/${encodeRepoPath(ref.path)}?${new URLSearchParams({ connectionId: report.codeSource.connectionId, sourceGeneration: String(report.codeSource.sourceGeneration), rev: ref.revision })}#L${ref.line}`
        : undefined,
  };
}

function Citation({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <a
      className="break-all underline"
      href={href}
      target="_blank"
      rel="noreferrer"
    >
      {children}
    </a>
  );
}

function requirementImpactMarkdown(
  report: RequirementImpact,
  links: ReturnType<typeof impactEvidenceLinks>,
) {
  const excerpt = (text: string) =>
    text
      .split("\n")
      .map((line) => `    ${line}`)
      .join("\n");
  const sections = [`## Changed meaning\n\n${report.change.explanation}`];
  for (const [label, version, passage] of [
    ["Before", report.before, report.change.beforeExcerpt],
    ["After", report.after, report.change.afterExcerpt],
  ] as const) {
    sections.push(
      `${label} evidence: ${version.path} @ ${version.revision}\n\n${passage ? excerpt(passage) : "No changed passage."}`,
    );
    sections.push(
      `[Open ${label.toLowerCase()} evidence](${links.context(version.path, version.revision)})`,
    );
    if (version.text.trim() !== passage)
      sections.push(
        `## Full ${label.toLowerCase()} revision\n\n${version.path} @ ${version.revision}\n\n${excerpt(version.text)}`,
      );
  }
  for (const artifact of [...report.features, ...report.relatedArtifacts]) {
    sections.push(
      `### ${artifact.text}\n\n${artifact.path} @ ${artifact.revision}\n\n${artifact.edge.source} ${artifact.edge.relationship} ${artifact.edge.target}`,
    );
    sections.push(
      `[Open cited artifact](${links.context(artifact.path, artifact.revision)}) · [Open recorded relationship](${links.context(artifact.edge.source, artifact.revision)})`,
    );
    if ("references" in artifact) {
      for (const ref of artifact.references) {
        sections.push(
          `${ref.testFile ? "Test" : "Code"}: ${ref.path}:${ref.line}${ref.symbol ? ` · ${ref.symbol}` : ""} @ ${ref.revision}\n\n${excerpt(ref.text)}`,
        );
        if (links.code(ref))
          sections.push(`[Open cited line](${links.code(ref)})`);
      }
    }
  }
  for (const item of report.deletedArtifacts) {
    sections.push(
      `### Deleted: ${item.stableId} · ${item.path}\n\nPresent at ${item.before}; absent at ${item.after}.\n\nBefore: ${item.edge.source} ${item.edge.relationship} ${item.edge.target}`,
    );
    sections.push(
      `[Inspect before](${links.context(item.path, item.before)}) · [Inspect after](${links.context(item.path, item.after)}) · [Open recorded relationship](${links.context(item.edge.source, item.before)})`,
    );
  }
  sections.push(
    `## Coverage and uncertainty\n\nApplication revision: ${report.codeRevision ?? "unavailable"}\n\n${report.notes.join("\n\n")}`,
  );
  return sections.join("\n\n");
}

export function RequirementImpactCard({
  workspaceId,
  stableId,
  owners,
  workspace,
}: {
  workspaceId: string;
  stableId: string;
  owners: string[];
  workspace: Workspace;
}) {
  const revisions =
    werkli.useGetApiWorkspacesWorkspaceIdRequirementsStableIdRevisions(
      workspaceId,
      stableId,
    );
  const [before, setBefore] = useState("");
  const [after, setAfter] = useState("");
  const report =
    werkli.usePostApiWorkspacesWorkspaceIdRequirementsStableIdImpact();
  const links = report.data && impactEvidenceLinks(workspace.slug, report.data);
  return (
    <Card variant="surface">
      <CardHeader divided>
        <CardTitle variant="subsection">Requirement impact</CardTitle>
        <CardDescription>
          Compare two recorded versions and trace relationships through
          features, decisions, plans, and acceptance evidence.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {revisions.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {revisions.error.message}
          </p>
        ) : revisions.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading revisions…</p>
        ) : (revisions.data?.length ?? 0) < 2 ? (
          <p className="text-sm text-muted-foreground">
            Two indexed requirement revisions are needed for comparison.
          </p>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            {(["Before", "After"] as const).map((label) => {
              const fieldId = `requirement-impact-${label.toLowerCase()}-revision`;
              return (
                <Field key={label} className="min-w-44 flex-1">
                  <FieldLabel htmlFor={fieldId}>{label} revision</FieldLabel>
                  <NativeSelect
                    id={fieldId}
                    className="w-full"
                    value={label === "Before" ? before : after}
                    onChange={(event) => {
                      report.reset();
                      (label === "Before" ? setBefore : setAfter)(
                        event.target.value,
                      );
                    }}
                  >
                    <NativeSelectOption value="">
                      Select revision
                    </NativeSelectOption>
                    {revisions.data?.map((revision) => (
                      <NativeSelectOption key={revision} value={revision}>
                        {revision}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              );
            })}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={
                !before || !after || before === after || report.isPending
              }
              onClick={() =>
                report.mutate({
                  workspaceId,
                  stableId,
                  data: { before, after },
                })
              }
            >
              {report.isPending
                ? "Comparing revisions…"
                : "Compare requirement revisions"}
            </Button>
          </div>
        )}
        {report.isError ? (
          <p role="alert">{report.error.message}</p>
        ) : (
          report.data &&
          links && (
            <section
              aria-label="Requirement impact report"
              className="flex flex-col gap-4"
            >
              <section
                aria-label="Changed meaning"
                className="@container flex flex-col gap-2"
              >
                <h3 className="font-semibold">Changed meaning</h3>
                <p>{report.data.change.explanation}</p>
                <div className="grid gap-4 @xl:grid-cols-2">
                  {(["Before", "After"] as const).map((label) => {
                    const version =
                      label === "Before"
                        ? report.data.before
                        : report.data.after;
                    const quote =
                      label === "Before"
                        ? report.data.change.beforeExcerpt
                        : report.data.change.afterExcerpt;
                    return (
                      <div
                        role="group"
                        aria-label={`${label} evidence`}
                        key={label}
                        className="grid min-w-0 content-start gap-1.5 border-s-2 border-primary/50 ps-3 [overflow-wrap:anywhere] @xl:row-span-3 @xl:grid-rows-subgrid"
                      >
                        <h4 className="font-semibold">{label}</h4>
                        {quote ? (
                          <blockquote className="whitespace-pre-wrap">
                            <EvidenceExcerpt
                              text={quote}
                              compare={
                                label === "Before"
                                  ? report.data.change.afterExcerpt
                                  : report.data.change.beforeExcerpt
                              }
                            />
                          </blockquote>
                        ) : (
                          <p>No changed passage.</p>
                        )}
                        <p className="font-mono text-xs text-muted-foreground">
                          <Citation
                            href={links.context(version.path, version.revision)}
                          >
                            {version.path} @ {version.revision}
                          </Citation>
                        </p>
                      </div>
                    );
                  })}
                </div>
              </section>
              <details>
                <summary className="cursor-pointer">
                  Full requirement revisions
                </summary>
                {(["before", "after"] as const).map((key) => (
                  <div key={key}>
                    <h4 className="capitalize">{key}</h4>
                    <code className="break-all">
                      {report.data[key].path} @ {report.data[key].revision}
                    </code>
                    <MarkdownPreview
                      className="text-sm"
                      markdown={report.data[key].text}
                    />
                  </div>
                ))}
              </details>
              {report.data.features.length > 0 && (
                <h3 className="font-semibold">
                  Affected features and application references
                </h3>
              )}
              {report.data.features.map((feature) => (
                <div
                  key={`${feature.path}:${feature.relationship}`}
                  className="flex flex-col gap-1"
                >
                  <p>
                    {feature.text} ·{" "}
                    <Citation
                      href={links.context(feature.path, feature.revision)}
                    >
                      {feature.path} @ {feature.revision}
                    </Citation>
                  </p>
                  <Citation
                    href={links.context(feature.edge.source, feature.revision)}
                  >
                    {feature.edge.source} {feature.edge.relationship}{" "}
                    {feature.edge.target}
                  </Citation>
                  {feature.references.map((ref, index) => (
                    <details key={index}>
                      <summary className="cursor-pointer break-all">
                        {ref.testFile ? "Test" : "Code"}: {ref.path}:{ref.line}
                        {ref.symbol && ` · ${ref.symbol}`} @ {ref.revision}
                      </summary>
                      <pre className="whitespace-pre-wrap">{ref.text}</pre>
                      {links.code(ref) && (
                        <Citation href={links.code(ref)!}>
                          Open {ref.path}:{ref.line}
                        </Citation>
                      )}
                    </details>
                  ))}
                </div>
              ))}
              {report.data.relatedArtifacts.length > 0 && (
                <h3 className="font-semibold">
                  Decisions, plans and acceptance evidence
                </h3>
              )}
              {report.data.relatedArtifacts.map((item) => (
                <div key={item.path} className="flex flex-col gap-1">
                  <p>
                    {item.text} ·{" "}
                    <Citation href={links.context(item.path, item.revision)}>
                      {item.path} @ {item.revision}
                    </Citation>
                  </p>
                  <Citation
                    href={links.context(item.edge.source, item.revision)}
                  >
                    {item.edge.source} {item.edge.relationship}{" "}
                    {item.edge.target}
                  </Citation>
                </div>
              ))}
              {report.data.deletedArtifacts.length > 0 && (
                <h3 className="font-semibold">Deleted artifacts</h3>
              )}
              {report.data.deletedArtifacts.map((item) => (
                <div key={item.path} className="flex flex-col gap-1 break-all">
                  <p>
                    Deleted: {item.stableId} · {item.path}
                  </p>
                  <p>
                    <Citation href={links.context(item.path, item.before)}>
                      Present at {item.before}
                    </Citation>
                    ;{" "}
                    <Citation href={links.context(item.path, item.after)}>
                      absent at {item.after}
                    </Citation>
                    .
                  </p>
                  <p>
                    Before:{" "}
                    <Citation
                      href={links.context(item.edge.source, item.before)}
                    >
                      {item.edge.source} {item.edge.relationship}{" "}
                      {item.edge.target}
                    </Citation>
                  </p>
                </div>
              ))}
              {report.data.notes.length > 0 && (
                <h3 className="font-semibold">Coverage and uncertainty</h3>
              )}
              {report.data.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
              {workspace.actions.includes("delivery.use") && (
                <SaveImpactDraft
                  context={{
                    workspaceId,
                    owners,
                    capabilities: workspace.capabilities,
                  }}
                  target={stableId}
                  title={`Requirement impact: ${stableId}`}
                  markdown={() => requirementImpactMarkdown(report.data, links)}
                />
              )}
            </section>
          )
        )}
      </CardContent>
    </Card>
  );
}

type WorkspacePullRequest = DeliveryPullRequests["pullRequests"][number];

const eyebrow = "text-xs font-medium text-muted-foreground";

function severityVariant(severity: CodeReviewFinding["severity"]) {
  if (severity === "critical" || severity === "high")
    return "destructive" as const;
  if (severity === "medium") return "default" as const;
  return "outline" as const;
}

// ==================== 1. LIVE MULTI-SESSION AGENT WORKBENCH (ISSUE 28 + 29) ====================

export function AgentWorkbenchView({
  workspace,
  workspaceId,
  search,
  onSelect,
  onClearDraftAndMessage,
}: {
  workspace: Workspace | undefined;
  workspaceId: string;
  search: WorkbenchRouteSearch;
  onSelect: SelectWorkbenchThread;
  onClearDraftAndMessage: () => void;
}) {
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden sm:rounded-lg">
      <h1 className="sr-only">Workbench</h1>
      <InteractiveWorkbenchPanel
        workspaceId={workspaceId}
        search={search}
        onSelect={onSelect}
        onClearDraftAndMessage={onClearDraftAndMessage}
        canEdit={Boolean(workspace?.actions.includes("engineering.use"))}
        canManageSchedules={Boolean(
          workspace?.actions.includes("schedules.manage"),
        )}
      />
    </section>
  );
}

export function DraftAiReviewCard({
  workspaceId,
  draftId,
  draftUpdatedAt,
  addFinding,
  addDesignLink,
  dirty,
  kind = "story",
  renderStory,
  aiValidationEnabled = true,
  inputLabel = "Saved draft",
}: {
  kind?: "story" | "feature";
  workspaceId: string;
  draftId: string;
  draftUpdatedAt: string;
  addFinding?: ((area: string, text: string) => void) | undefined;
  addDesignLink?: (path: string) => void;
  dirty: boolean;
  renderStory?: (
    report: StoryAiReport | undefined,
    sourcesChanged: boolean,
  ) => React.ReactNode;
  aiValidationEnabled?: boolean;
  inputLabel?: string;
}) {
  const queryClient = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const reviewKey =
    werkli.getGetApiWorkspacesWorkspaceIdDraftsDraftIdAiReviewQueryKey(
      workspaceId,
      draftId,
    );
  const retained = werkli.useGetApiWorkspacesWorkspaceIdDraftsDraftIdAiReview(
    workspaceId,
    draftId,
    {
      query: {
        refetchInterval: (query) =>
          ["queued", "running"].includes(
            query.state.data?.session?.status ?? "",
          )
            ? 1000
            : false,
      },
    },
  );
  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(
    null,
  );
  const agentsQuery = werkli.useGetApiWorkspacesWorkspaceIdAgents(workspaceId, {
    query: { enabled: aiValidationEnabled },
  });
  const enabledAgents = (agentsQuery.data ?? []).filter(
    (a) => a.enabled && a.allowedCapabilities.includes("product"),
  );
  const [reviewKind, setReviewKind] = useState<"validation" | "impact">(
    "validation",
  );
  const selection = {
    ...(selectedModel
      ? {
          agentProfileId: selectedModel.agentProfileId,
          model: selectedModel.model,
        }
      : {}),
    ...(kind === "feature" ? { reviewKind } : {}),
  };
  const preflight =
    werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdAiReviewPreflight(
      workspaceId,
      draftId,
      selection,
      {
        query: {
          queryKey: [...reviewKey, "preflight", draftUpdatedAt, selection],
          enabled: kind === "feature" && enabledAgents.length > 0 && !dirty,
          retry: false,
        },
      },
    );
  const refreshReview = () =>
    queryClient.invalidateQueries({ queryKey: reviewKey });
  const reviewMutation =
    werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdAiReview({
      mutation: {
        onSuccess: refreshReview,
        onError: () => {
          if (kind === "feature") void preflight.refetch();
        },
      },
    });
  const result = retained.data?.report;
  const session = retained.data?.session;
  const active = session?.status === "queued" || session?.status === "running";
  const cancel =
    werkli.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCancel({
      mutation: { onSuccess: refreshReview },
    });
  const retry =
    werkli.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdRetry({
      mutation: { onSuccess: refreshReview },
    });
  const sessionAction = cancel.submittedAt > retry.submittedAt ? cancel : retry;
  const isStale = Boolean(result && result.draftUpdatedAt !== draftUpdatedAt);
  const inlineIntegrated = Boolean(renderStory);
  const story = kind === "story";
  const feasibility =
    result?.feasibility === "high_risk"
      ? "High risk"
      : result?.feasibility === "ready"
        ? "Ready"
        : "Needs clarification";

  const controls = (
    <div className="flex min-w-0 flex-col gap-3">
      {!aiValidationEnabled ? (
        <p className="text-sm text-muted-foreground">
          AI validation is disabled for your workspace membership.
        </p>
      ) : agentsQuery.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading agents…
        </p>
      ) : agentsQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-sm">Could not load agents.</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void agentsQuery.refetch()}
          >
            Retry loading agents
          </Button>
        </div>
      ) : enabledAgents.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <WorkspaceModelPicker
            workspaceId={workspaceId}

            value={selectedModel}
            onChange={setSelectedModel}
            disabled={reviewMutation.isPending || active}
            allowedAgentIds={enabledAgents.map((agent) => agent.id)}
          />
          {kind === "feature" && (
            <Field
              orientation="horizontal"
              className="w-auto items-center gap-2"
            >
              <FieldLabel
                htmlFor="feature-review-type"
                className="whitespace-nowrap"
              >
                Review type
              </FieldLabel>
              <NativeSelect
                id="feature-review-type"
                value={reviewKind}
                onChange={(event) =>
                  setReviewKind(
                    event.target.value === "impact" ? "impact" : "validation",
                  )
                }
              >
                <NativeSelectOption value="validation">
                  Feature validation
                </NativeSelectOption>
                <NativeSelectOption value="impact">
                  Change impact
                </NativeSelectOption>
              </NativeSelect>
            </Field>
          )}
          {kind === "feature" && !dirty ? (
            <section
              className="basis-full text-sm"
              aria-label="Feature review sources"
            >
              <h3 className="font-medium">Sources for this review</h3>
              {preflight.isError ? (
                <p role="alert">
                  {preflight.error.message}{" "}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void preflight.refetch()}
                  >
                    Refresh sources
                  </Button>
                </p>
              ) : !preflight.data ? (
                <p role="status">Checking available evidence…</p>
              ) : (
                <dl className="grid gap-1 break-words">
                  <dt>Saved feature</dt>
                  <dd className="break-all">
                    Base {preflight.data.baseRevision} · SHA-256{" "}
                    {preflight.data.contentHash}
                  </dd>
                  <dt>Model</dt>
                  <dd>
                    {preflight.data.provider}/{preflight.data.model}
                  </dd>
                  {(["context", "code"] as const).map((kind) => (
                    <div key={kind}>
                      <dt>
                        {kind === "code"
                          ? "Application code"
                          : "Product context"}
                      </dt>
                      <dd className="break-all">
                        {preflight.data[kind].revision &&
                          `${preflight.data[kind].revision} (${preflight.data[kind].excerpts} ${preflight.data[kind].excerpts === 1 ? "excerpt" : "excerpts"})`}{" "}
                        {preflight.data[kind].note}
                      </dd>
                    </div>
                  ))}
                  <dt>Penpot designs</dt>
                  {preflight.data.designs.map((pin) => (
                    <dd className="break-all" key={pin.snapshotId}>
                      {pin.name}: revision {pin.revision}, snapshot{" "}
                      {pin.snapshotId}
                    </dd>
                  ))}
                  {preflight.data.designNotes.map((note, index) => (
                    <dd key={index}>{note}</dd>
                  ))}
                </dl>
              )}
            </section>
          ) : null}
          <Button
            type="button"
            variant={story ? "default" : "outline"}
            size="sm"
            disabled={
              reviewMutation.isPending ||
              retained.isPending ||
              active ||
              dirty ||
              (kind === "feature" &&
                (!preflight.data || preflight.isFetching || preflight.isError))
            }
            onClick={() =>
              reviewMutation.mutate({
                workspaceId,
                draftId,
                data: omitUndefined({
                  ...selection,
                  preflightDigest:
                    kind === "feature" ? preflight.data?.digest : undefined,
                }),
              })
            }
          >
            {story && (
              <SparklesIcon data-icon="inline-start" aria-hidden="true" />
            )}
            {reviewMutation.isPending ? "Starting review…" : "Review with AI"}
          </Button>
          {dirty ? (
            <p className="basis-full text-xs text-muted-foreground">
              {story
                ? "To review your latest edits, save the draft or choose Review inputs for AI in Edit story."
                : "Choose Review inputs for AI to review your unsaved changes."}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No enabled agent has Product access. Configure a workspace bot or
          personal agent in{" "}
          <Link
            to="/$workspaceSlug/agents"
            params={{ workspaceSlug }}
            className="text-primary underline"
          >
            Agents &amp; skills
          </Link>
          .
        </p>
      )}

      {session && session.status !== "completed" ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status">
            Review {session.status}
            {session.error ? `: ${session.error}` : ""}
          </span>
          {active ? (
            <Button
              variant="outline"
              size="sm"
              disabled={sessionAction.isPending}
              onClick={() =>
                cancel.mutate({
                  workspaceId,
                  sessionId: session.id,
                  data: {},
                })
              }
            >
              Cancel review
            </Button>
          ) : null}
          {session.retryable && aiValidationEnabled ? (
            <Button
              variant="outline"
              size="sm"
              disabled={sessionAction.isPending}
              onClick={() =>
                retry.mutate({ workspaceId, sessionId: session.id, data: {} })
              }
            >
              Retry review
            </Button>
          ) : null}
        </div>
      ) : null}
      {sessionAction.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not update review</AlertTitle>
          <AlertDescription>{sessionAction.error.message}</AlertDescription>
        </Alert>
      ) : null}
      {retained.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load the saved review</AlertTitle>
          <AlertDescription>{retained.error.message}</AlertDescription>
        </Alert>
      ) : null}
      {reviewMutation.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Review failed</AlertTitle>
          <AlertDescription>{reviewMutation.error.message}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );

  const reportDetails = result && (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-5 [overflow-wrap:anywhere]",
        story
          ? "rounded-lg border bg-muted/35 p-4 sm:p-5"
          : "border-t pt-4 text-sm",
      )}
    >
      {story ? (
        <h2 className="text-base font-semibold tracking-tight">
          Review evidence
        </h2>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {result.reviewKind && (
            <strong>
              {result.reviewKind === "impact"
                ? "Change impact report"
                : "Feature validation report"}
            </strong>
          )}
          <Badge
            variant={
              result.feasibility === "high_risk"
                ? "destructive"
                : result.feasibility === "ready"
                  ? "default"
                  : "outline"
            }
          >
            {result.feasibility.replaceAll("_", " ")}
          </Badge>
          <span className="font-mono text-xs text-muted-foreground">
            {result.provider}/{result.model}
            {result.codeRevision
              ? ` · code ${result.codeRevision.slice(0, 8)}`
              : " · no code supplied"}
          </span>
        </div>
      )}
      {!story && isStale ? (
        <p className="text-xs text-muted-foreground">
          This draft was saved again after this review ran. Re-run to review the
          latest version.
        </p>
      ) : null}
      {!story && retained.data?.sourcesChanged ? (
        <p className="text-xs text-muted-foreground">
          The indexed sources have changed or are no longer current. Run a new
          review before applying these findings.
        </p>
      ) : null}
      <details className="group/inputs text-xs text-muted-foreground">
        <summary className="cursor-pointer rounded-sm text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          Review inputs
        </summary>
        <dl className="mt-3 grid gap-2 [overflow-wrap:anywhere] *:[dd]:font-mono *:[dt]:font-medium">
          {story && (
            <>
              <dt>Model</dt>
              <dd>
                {result.provider}/{result.model}
              </dd>
            </>
          )}
          <dt>Session</dt>
          <dd>{result.sessionId}</dd>
          {result.evidence ? (
            <>
              <dt>Adapter</dt>
              <dd>{result.evidence.adapter}</dd>
              {result.evidence.parentFeature && (
                <div role="group" aria-label="Reviewed parent feature">
                  <dt>Parent feature</dt>
                  <dd>{result.evidence.parentFeature.target}</dd>
                  {result.evidence.parentFeature.path ? (
                    <dd>
                      <code>
                        {result.evidence.parentFeature.path} @{" "}
                        {result.contextRevision}
                      </code>
                      <pre className="whitespace-pre-wrap">
                        {result.evidence.parentFeature.excerpt}
                      </pre>
                    </dd>
                  ) : (
                    <dd>
                      Parent feature unavailable in the authorized context
                      revision.
                    </dd>
                  )}
                </div>
              )}
              <dt>Supplied evidence</dt>
              <dd>
                {result.evidence.codeFilesSupplied} code excerpts,{" "}
                {result.evidence.contextArtifactsSupplied} context artifacts,{" "}
                {result.evidence.designSnapshotIds.length} design snapshots
              </dd>
              {result.evidence.contextExcerpts?.map((excerpt) => (
                <dd key={excerpt.path}>
                  <details>
                    <summary>{excerpt.path}</summary>
                    <pre className="whitespace-pre-wrap">{excerpt.content}</pre>
                  </details>
                </dd>
              ))}
              {result.evidence.designSnapshotIds.map((id) => (
                <dd key={id}>{id}</dd>
              ))}
            </>
          ) : null}
          <dt>Completed</dt>
          <dd>{formatExactTime(result.completedAt)}</dd>
          <dt>Saved draft SHA-256</dt>
          <dd>{result.draftContentHash}</dd>
          <dt>Draft base revision</dt>
          <dd>{result.baseRevision}</dd>
          <dt>Context revision</dt>
          <dd>{result.contextRevision ?? "No context indexed"}</dd>
          <dt>Code revision</dt>
          <dd>{result.codeRevision ?? "No code supplied"}</dd>
        </dl>
      </details>
      {!story && <p className="leading-relaxed">{result.summary}</p>}
      {!inlineIntegrated && result.storyRisks && (
        <section aria-label="Story risks">
          <h3 className={eyebrow}>Risks</h3>
          {result.storyRisks.length ? (
            result.storyRisks.map((risk, index) => (
              <div key={index}>
                <p>{risk.detail}</p>
                <blockquote>{risk.draftQuote}</blockquote>
                <small className="break-all">
                  Saved story · {result.draftContentHash}
                </small>
              </div>
            ))
          ) : (
            <p>No risks identified from the supplied evidence.</p>
          )}
        </section>
      )}
      {inlineIntegrated &&
      result.storyRisks &&
      result.storyRisks.length === 0 ? (
        <section aria-label="Story risks">
          <h3 className={eyebrow}>Risks</h3>
          <p className="text-xs text-muted-foreground">
            No risks identified from the supplied evidence.
          </p>
        </section>
      ) : null}
      {result.storyUnknowns && (
        <section
          aria-label="Unresolved story questions"
          className="flex flex-col gap-2"
        >
          <h3 className={eyebrow}>What remains unknown</h3>
          {result.storyUnknowns.length ? (
            result.storyUnknowns.map((item, index) => (
              <div
                key={index}
                className="rounded-md border border-border/80 bg-muted/25 px-3 py-2 text-xs"
              >
                <p className="leading-relaxed text-foreground">
                  {item.question}
                </p>
                <small className="mt-1 block text-2xs text-muted-foreground">
                  {item.coverageNote}
                </small>
              </div>
            ))
          ) : (
            <p className="text-xs text-muted-foreground">
              No unresolved questions attributed to a coverage gap.
            </p>
          )}
        </section>
      )}
      {result.storyCodeImpact && result.codeRevision && (
        <section
          aria-label="Affected story symbols"
          className="flex flex-col gap-2"
        >
          <h3 className={eyebrow}>Affected symbols</h3>
          {result.storyCodeImpact.symbols.length ? (
            <ul className="flex flex-col gap-1.5">
              {result.storyCodeImpact.symbols.map((symbol, index) => (
                <li
                  key={index}
                  className="rounded-md border border-border/70 bg-muted/25 px-3 py-2 text-xs"
                >
                  <a
                    className="break-all font-mono text-primary underline underline-offset-4"
                    href={`/${workspaceSlug}/code/blob/${encodeRepoPath(symbol.path)}?${new URLSearchParams(
                      {
                        connectionId: result.storyCodeImpact!.connectionId,
                        sourceGeneration: String(
                          result.storyCodeImpact!.sourceGeneration,
                        ),
                        rev: result.codeRevision!,
                      },
                    )}#L${symbol.line}`}
                  >
                    {symbol.name} · {symbol.path}:{symbol.line}
                  </a>
                  <p className="mt-1 text-muted-foreground">{symbol.reason}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              No affected indexed symbols identified.
            </p>
          )}
        </section>
      )}
      {!inlineIntegrated &&
        result.storyDesignConflicts?.map(
          ({ detail, draftQuote, object }, index) => (
            <section key={index} aria-label="Design conflict">
              <h3 className={eyebrow}>Design conflict · AI finding</h3>
              <p>{detail}</p>
              <blockquote>{draftQuote}</blockquote>
              <small className="break-all">
                Saved story · {result.draftContentHash}
              </small>
              <p>
                Human-confirmed mapping · artifact{" "}
                {object.artifactRevision ?? "revision unknown"}
              </p>
              <a
                className="break-all underline"
                href={`/${workspaceSlug}/design-evidence?${new URLSearchParams({
                  source: object.sourceId,
                  snapshot: object.snapshotId,
                  object: object.objectId,
                })}`}
              >
                {object.name} · snapshot {object.snapshotId} · object{" "}
                {object.objectId}
              </a>
            </section>
          ),
        )}
      {!inlineIntegrated &&
        result.storyFindings?.map((finding, index) => (
          <section
            key={index}
            aria-label={
              finding.kind === "acceptance_gap"
                ? "Acceptance criteria gap"
                : "Requirement conflict"
            }
          >
            <h3 className={eyebrow}>
              {finding.kind === "acceptance_gap"
                ? "Acceptance criteria gap"
                : "Requirement conflict"}{" "}
              · AI finding
            </h3>
            <p>{finding.detail}</p>
            <blockquote>{finding.draftQuote}</blockquote>
            <small className="break-all">
              Saved story · {result.draftContentHash}
            </small>
            {finding.requirement && (
              <>
                <blockquote>{finding.requirement.quote}</blockquote>
                <small className="break-all">
                  {finding.requirement.path} @ {result.contextRevision}
                </small>
              </>
            )}
            {finding.kind === "acceptance_gap" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  !addFinding || isStale || !!retained.data?.sourcesChanged
                }
                onClick={() =>
                  addFinding?.("acceptance_criteria", finding.detail)
                }
              >
                Add to acceptance criteria
              </Button>
            )}
          </section>
        ))}
      {kind === "story" && Boolean(result.evidence?.coverageNotes?.length) && (
        <section aria-label="Story evidence coverage">
          <h3 className={eyebrow}>Evidence coverage</h3>
          {result.evidence?.coverageNotes?.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </section>
      )}
      {result.assessment && (
        <section
          aria-label="Feature assessment"
          className="flex flex-col gap-3"
        >
          <h3 className={eyebrow}>Affected symbols</h3>
          {result.assessment.affectedSymbols.length ? (
            <ul>
              {result.assessment.affectedSymbols.map((symbol, index) => (
                <li key={index}>
                  <code>
                    {symbol.path}:{symbol.line} · {symbol.name}
                  </code>
                </li>
              ))}
            </ul>
          ) : (
            <p>No affected indexed symbols identified.</p>
          )}
          {(
            [
              ["Requirement or design gaps", result.assessment.gaps],
              ["Risks", result.assessment.risks],
              ["Uncertainty", [result.assessment.uncertainty]],
            ] as const
          ).map(([title, findings]) => (
            <div key={title}>
              <h3 className={eyebrow}>{title}</h3>
              {findings.length ? (
                <ul>
                  {findings.map((finding, index) => (
                    <li key={index}>
                      {finding.detail}
                      <p className="break-all text-xs text-muted-foreground">
                        Sources: {finding.sources.join(", ")}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>None identified in the supplied evidence.</p>
              )}
            </div>
          ))}
          <h3 className={eyebrow}>Evidence coverage</h3>
          {result.evidence && (
            <p>
              {result.evidence.codeFilesSupplied} code excerpts,{" "}
              {result.evidence.contextArtifactsSupplied} context artifacts,{" "}
              {result.evidence.designSnapshotIds.length} design snapshots
            </p>
          )}
          {result.evidence?.coverageNotes?.map((note, index) => (
            <p key={index}>{note}</p>
          ))}
          {result.evidence?.citedExcerpts.map((file) => (
            <details key={file.path}>
              <summary>{file.path}</summary>
              <pre className="whitespace-pre-wrap break-all">
                {file.content}
              </pre>
            </details>
          ))}
        </section>
      )}
      {addDesignLink && result.suggestedDesignLinks?.length ? (
        <section className="flex flex-col gap-2">
          <h3 className={eyebrow}>Suggested design links</h3>
          {result.suggestedDesignLinks.map((link) => (
            <div key={link.target} className="rounded-sm border p-3 text-xs">
              <code>{link.target}</code>
              <p className="my-2">{link.reason}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isStale || !!retained.data?.sourcesChanged}
                onClick={() => addDesignLink(`/${link.target}`)}
              >
                Add design link to draft
              </Button>
            </div>
          ))}
        </section>
      ) : null}

      {addDesignLink &&
        result.suggestedPenpotObjects?.map((object) => (
          <section
            key={`${object.snapshotId}:${object.objectId}`}
            className="flex flex-col gap-2 rounded-sm border p-3 text-sm"
          >
            <h3 className="font-medium">
              Suggested Penpot {object.kind}: {object.name}
            </h3>
            <p>{object.reason}</p>
            <p className="break-all">
              Object {object.objectId} · revision {object.revision} · snapshot{" "}
              {object.snapshotId}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isStale || !!retained.data?.sourcesChanged}
              onClick={() =>
                addDesignLink(penpotReviewTarget(result.sessionId, object))
              }
            >
              Add Penpot object to draft
            </Button>
          </section>
        ))}
      {!inlineIntegrated && result.recommendations.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className={eyebrow}>
            Recommendations ({result.recommendations.length})
          </p>
          {result.recommendations.map((rec, i) => (
            <div key={i} className="rounded-sm border p-3 text-xs">
              <div className="flex items-center gap-2">
                <Badge variant="outline">{rec.area.replaceAll("_", " ")}</Badge>
                <span className="font-medium text-sm">{rec.title}</span>
              </div>
              <p className="mt-1.5 text-muted-foreground">{rec.detail}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                disabled={
                  !addFinding || isStale || !!retained.data?.sourcesChanged
                }
                onClick={() =>
                  addFinding?.(rec.area, `${rec.title}: ${rec.detail}`)
                }
              >
                Add to{" "}
                {kind === "feature"
                  ? "proposal"
                  : rec.area === "acceptance_criteria"
                    ? "acceptance criteria"
                    : "description"}
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      {result.affectedFiles.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className={eyebrow}>Affected repo files</p>
          <ul className="flex flex-col gap-1 text-xs">
            {result.affectedFiles.map((f, i) => (
              <li key={i} className="rounded-sm bg-muted/50 px-2.5 py-1.5">
                <code className="font-mono text-primary">{f.path}</code>:{" "}
                <span className="text-muted-foreground">{f.reason}</span>
                {result.evidence?.citedExcerpts
                  .filter((excerpt) => excerpt.path === f.path)
                  .map((excerpt) => (
                    <details key={excerpt.path} className="mt-2">
                      <summary>Inspect reviewed excerpt</summary>
                      <pre className="mt-1 whitespace-pre-wrap break-all">
                        {excerpt.content}
                      </pre>
                    </details>
                  ))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.questions.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className={eyebrow}>Open questions</p>
          <ul className="list-disc flex flex-col gap-1 pl-5 text-xs text-muted-foreground">
            {result.questions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {!story && (
        <p className="text-2xs text-muted-foreground">
          Advisory review only. Your draft is not modified automatically.
        </p>
      )}
    </div>
  );

  if (story) {
    return (
      <div className="@container flex min-w-0 flex-col gap-6">
        <section
          aria-label="Review overview"
          className="flex min-w-0 flex-col gap-4 rounded-lg border bg-card p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-xs font-medium text-muted-foreground">
                {inputLabel}
              </p>
              <h2 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
                {result && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2.5 shrink-0 rounded-full",
                      result.feasibility === "high_risk"
                        ? "bg-destructive"
                        : result.feasibility === "ready"
                          ? "bg-success"
                          : "bg-warning",
                    )}
                  />
                )}
                {result
                  ? feasibility
                  : active
                    ? "Review in progress"
                    : retained.isPending
                      ? "Loading review…"
                      : retained.isError
                        ? "Review unavailable"
                        : session
                          ? "No completed review"
                          : "Review this story"}
              </h2>
            </div>
            {controls}
          </div>
          <p className="max-w-[72ch] text-sm leading-relaxed text-muted-foreground sm:text-base">
            {result?.summary ??
              "Check feasibility, acceptance criteria, and risks against the workspace sources the selected agent can read."}
          </p>
          {(dirty || isStale || retained.data?.sourcesChanged) && result && (
            <div className="flex flex-col gap-1 border-l-2 border-warning pl-3 text-sm text-foreground">
              {dirty ? (
                <p>
                  This report covers the saved draft. Your unsaved changes are
                  not included.
                </p>
              ) : isStale ? (
                <p>
                  This draft was saved again after this review ran. Run a new
                  review to check the latest version.
                </p>
              ) : null}
              {retained.data?.sourcesChanged && (
                <p>
                  The indexed sources have changed. Run a new review before
                  applying findings.
                </p>
              )}
            </div>
          )}
        </section>
        <div
          className={cn(
            "grid min-w-0 items-start gap-6",
            renderStory &&
              reportDetails &&
              "@min-[52rem]:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]",
          )}
        >
          {renderStory?.(
            result ?? undefined,
            Boolean(retained.data?.sourcesChanged),
          )}
          {reportDetails}
        </div>
      </div>
    );
  }

  return (
    <Card className="mt-6">
      <CardHeader className="pb-3">
        <CardTitle>AI feature proposal review</CardTitle>
        <CardDescription>
          Review your saved draft against the workspace's codebase and existing
          product context for feasibility and recommendations.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {controls}
        {reportDetails}
      </CardContent>
    </Card>
  );
}

export function ImplementStoryCard({
  trackDelivery,
  workspaceId,
  targetRepositoryId,
  artifactId,
  path,
  title,
  revision,
  activeThreadNumber,
  relatedPrs,
}: {
  trackDelivery: boolean;
  workspaceId: string;
  artifactId: string;
  path: string;
  title: string;
  revision: string;
  activeThreadNumber?: number | undefined;
  targetRepositoryId?: string | undefined;
  relatedPrs: WorkspacePullRequest[];
}) {
  const navigate = useNavigate();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(
    null,
  );
  const [extraInstruction, setExtraInstruction] = useState("");
  const [repositoryId, setRepositoryId] = useState(targetRepositoryId ?? "");
  const readiness = useWorkbenchReadiness(
    workspaceId,
    true,
    true,
    repositoryId,
  );
  const canStart =
    activeThreadNumber === undefined &&
    !readiness.checking &&
    !readiness.missing;
  const promptsQuery = werkli.useGetApiWorkspacesWorkspaceIdPrompts(
    workspaceId,
    {
      query: {
        staleTime: 60_000,
      },
    },
  );
  const storyFilters = useLocation({
    select: (location) => productNavigation(location.search),
  });
  const delivery = useCodingDelivery(workspaceId);
  const startInteractiveMutation =
    werkli.usePostApiWorkspacesWorkspaceIdWorkbenchThreads({
      mutation: {
        onSuccess: (res) => {
          if (trackDelivery) delivery.report(res);
          void navigate({
            to: "/$workspaceSlug/workbench/$threadNumber",
            params: { workspaceSlug, threadNumber: String(res.number) },
            state: { storyFilters },
          });
        },
      },
    });
  function submitStartInteractiveMutation() {
    const workbenchTemplate =
      promptsQuery.data?.find((p) => p.key === "implement_workbench")
        ?.content ??
      WORKSPACE_PROMPT_DEFAULTS.implement_workbench.defaultContent;
    const basePrompt = renderPromptTemplate(workbenchTemplate, { title, path });
    startInteractiveMutation.mutate({
      workspaceId,
      data: omitUndefined({
        title: `Implement: ${title}`,
        ...(trackDelivery && { codingRequestId: delivery.codingRequestId }),
        storyArtifactId: artifactId,
        repositoryId: readiness.application?.id,
        sourceGeneration: readiness.application?.sourceGeneration,
        storyPath: path,
        storyRevision: revision,
        prompt: [
          basePrompt,
          ...(extraInstruction.trim()
            ? [`Additional guidance: ${extraInstruction.trim()}`]
            : []),
        ].join("\n\n"),
        ...(selectedModel
          ? {
              agentProfileId: selectedModel.agentProfileId,
              model: selectedModel.model,
            }
          : {}),
      }),
    });
  }
  return (
    <Card variant="surface">
      <CardHeader divided>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex flex-col gap-1">
            <CardTitle variant="subsection" className="flex items-center gap-2">
              <TerminalSquareIcon className="size-4 text-muted-foreground" />
              Implementation &amp; pull requests
            </CardTitle>
            <CardDescription className="text-xs">
              Start a Workbench thread for this published revision.
            </CardDescription>
          </div>
          {readiness.hasModels ? (
            <WorkspaceModelPicker
              workspaceId={workspaceId}

              value={selectedModel}
              onChange={setSelectedModel}
              disabled={startInteractiveMutation.isPending}
            />
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5 pt-5">
        {activeThreadNumber === undefined && (
          <label className="flex flex-col gap-1 text-sm font-medium">
            Workbench repository
            <WorkbenchRepositorySelect
              readiness={readiness}
              storyTarget={targetRepositoryId}
              onChange={setRepositoryId}
            />
          </label>
        )}
        {readiness.missing ? (
          <WorkspaceSetupHint
            workspaceId={workspaceId}
            missing={readiness.missing}
            onRetry={readiness.retry}
            preserveTask
          />
        ) : null}
        {canStart ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <Input
                value={extraInstruction}
                onChange={(e) => setExtraInstruction(e.target.value)}
                placeholder="Optional guidance (target module, test style, constraints)..."
                className="h-9 min-w-0 flex-1 bg-background/60 text-sm"
              />
              <Button
                type="button"
                size="default"
                variant="secondary"
                disabled={startInteractiveMutation.isPending}
                onClick={submitStartInteractiveMutation}
              >
                <TerminalSquareIcon data-icon="inline-start" />
                {startInteractiveMutation.isPending
                  ? "Creating worktree..."
                  : "Start coding"}
              </Button>
            </div>
            {startInteractiveMutation.isError ? (
              <p className="text-xs text-destructive">
                {startInteractiveMutation.error.message}
              </p>
            ) : null}
          </div>
        ) : null}

        {relatedPrs.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-muted-foreground">
              Linked pull requests
            </p>
            <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70 bg-background/40">
              {relatedPrs.map((pr) => {
                const stateColor =
                  pr.state === "open"
                    ? "bg-primary"
                    : pr.state === "merged"
                      ? "bg-success"
                      : "bg-muted-foreground/60";
                return (
                  <div
                    key={pr.url}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition-colors hover:bg-muted/30"
                  >
                    <div className="min-w-0 flex flex-col gap-0.5">
                      <a
                        href={browserForgeUrl(pr.url)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex max-w-full items-center gap-1.5 font-medium text-foreground hover:text-primary hover:underline"
                      >
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${stateColor}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          PR #{pr.number}: {pr.title}
                        </span>
                        <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
                      </a>
                      <p className="truncate pl-3 font-mono text-2xs text-muted-foreground">
                        {pr.headRef} into {pr.baseRef}
                      </p>
                    </div>
                    <Badge
                      variant={pr.state === "open" ? "default" : "secondary"}
                      className="capitalize"
                    >
                      {pr.state}
                    </Badge>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ==================== 6. STORY <-> PENPOT DESIGN LINKS ====================

type AvailablePenpotObject = {
  penpotSourceId: string;
  sourceName: string;
  penpotObjectId: string;
  objectKind: "file" | "board" | "flow" | "component";
  objectName: string;
  sourceUrl: string;
  currentSnapshotId: string;
};

function browserPenpotUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === "penpot-frontend" && parsed.port === "8080") {
      parsed.hostname = window.location.hostname || "localhost";
      parsed.port = "9090";
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return rawUrl;
  }
}

function MappingHistory({
  workspaceId,
  sourceId,
  objectId,
  pinned,
  current,
  feature,
}: {
  workspaceId: string;
  sourceId: string;
  objectId: string;
  pinned: string | null;
  current: string | null;
  feature?: MappedFeature | undefined;
}) {
  const [open, setOpen] = useState(false);
  const history =
    werkli.useGetApiWorkspacesWorkspaceIdPenpotSourcesSourceIdSnapshots(
      workspaceId,
      sourceId,
      {
        query: {
          enabled: open,
        },
      },
    );
  return (
    <>
      <Button
        size="xs"
        variant="ghost-muted"
        className="mt-1.5 -ml-2"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <HistoryIcon data-icon="inline-start" />
        Snapshot history
      </Button>
      {open && (
        <div className="mt-2.5 flex flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-xs">
          {history.isPending ? (
            <p className="text-muted-foreground">Loading snapshots...</p>
          ) : history.isError ? (
            <p role="alert" className="text-destructive">
              {history.error.message}
            </p>
          ) : (
            history.data.snapshots.map((snapshot) => {
              const object = snapshot.objects.find(
                (item) => item.id === objectId,
              );
              return (
                <p
                  key={snapshot.id}
                  className="break-all font-mono text-2xs text-muted-foreground"
                >
                  {snapshot.id === pinned ? "Pinned · " : ""}
                  {snapshot.id === current ? "Current · " : ""}
                  <span className="text-foreground">
                    {object?.name ?? "Object absent"}
                  </span>{" "}
                  · revision {snapshot.sourceRevision} ·{" "}
                  {formatExactTime(snapshot.createdAt)}
                </p>
              );
            })
          )}
          {feature && history.isSuccess && (
            <DesignImpact
              feature={feature}
              sourceId={sourceId}
              objectId={objectId}
              history={history.data}
            />
          )}
        </div>
      )}
    </>
  );
}

function DesignMappingStatusBadge({
  unavailable,
  stale,
}: {
  unavailable: boolean;
  stale: boolean;
}) {
  if (unavailable)
    return <Badge variant="destructive">Design unavailable</Badge>;
  if (stale)
    return (
      <Badge
        variant="outline"
        className="border-warning/40 bg-warning/10 text-warning"
      >
        Revision changed
      </Badge>
    );
  return null;
}

export function StoryDesignLinksCard({
  workspaceId,
  storyArtifactId,
  artifactPath,
  artifactRevision,
  connectionId,
  featurePath,
  draftContext,
  hasDesignCapability = true,
  canManageSources = false,
  canEdit,
}: {
  workspaceId: string;
  storyArtifactId: string;
  artifactPath?: string;
  artifactRevision: string;
  connectionId: string;
  featurePath?: string | undefined;
  draftContext?: ImpactDraftContext | undefined;
  hasDesignCapability?: boolean;
  canManageSources?: boolean;
  canEdit: boolean;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [selectedKey, setSelectedKey] = useState("");
  const [unlinkingTarget, setUnlinkingTarget] = useState<string | null>(null);
  const [mockupOpen, setMockupOpen] = useState(false);
  const [mockupPrompt, setMockupPrompt] = useState("");
  const [replaceBoardId, setReplaceBoardId] = useState("");
  const [mockupSourceId, setMockupSourceId] = useState("");
  const [mockupRevision, setMockupRevision] = useState("");
  const queryKey =
    werkli.getGetApiWorkspacesWorkspaceIdStoriesStoryArtifactIdDesignLinksQueryKey(
      workspaceId,
      storyArtifactId,
    );
  const linksQuery =
    werkli.useGetApiWorkspacesWorkspaceIdStoriesStoryArtifactIdDesignLinks(
      workspaceId,
      storyArtifactId,
      { query: { refetchInterval: 15_000 } },
    );

  const sources = linksQuery.data?.sources ?? [];
  const destination = sources.find(
    (source) => source.sourceId === mockupSourceId,
  );
  const completeMockup =
    werkli.usePostApiWorkspacesWorkspaceIdStoriesStoryArtifactIdPenpotMockupResultIdComplete(
      { mutation: { onSuccess: () => client.invalidateQueries({ queryKey }) } },
    );
  const generateMockupMutation =
    werkli.usePostApiWorkspacesWorkspaceIdStoriesStoryArtifactIdPenpotMockup({
      mutation: {
        onSuccess: async (result) => {
          toast({
            description: result.boardWriteConfirmed
              ? `${result.boardName}: ${result.shapeCount} editable elements. ${result.generator.mode === "wireframe" ? "Starter wireframe." : (result.generator.model ?? "")}`.trim()
              : undefined,
            title: result.snapshotId
              ? "Board created and snapshot linked"
              : result.boardWriteConfirmed
                ? "Board created. Complete the snapshot link below."
                : "Board write unconfirmed. Check the board below.",
          });
          setMockupPrompt("");
          setReplaceBoardId("");
          await client.invalidateQueries({ queryKey });
        },
      },
    });
  function submitGenerateMockupMutation() {
    if (
      !destination ||
      replacementUnavailable ||
      mockupRevision !== artifactRevision ||
      generateMockupMutation.isPending
    )
      return;
    generateMockupMutation.mutate({
      workspaceId,
      storyArtifactId,
      data: omitUndefined({
        sourceId: destination.sourceId,
        artifactRevision: mockupRevision,
        instruction: mockupPrompt.trim() || undefined,
        replaceBoardId: replaceBoardId || undefined,
      }),
    });
  }

  const linkMutation =
    werkli.usePostApiWorkspacesWorkspaceIdStoriesStoryArtifactIdDesignLinks({
      mutation: {
        onSuccess: async () => {
          setSelectedKey("");
          await client.invalidateQueries({ queryKey });
        },
      },
    });
  function submitLinkMutation({
    penpotSourceId,
    penpotObjectId,
    currentSnapshotId,
  }: Pick<
    AvailablePenpotObject,
    "penpotSourceId" | "penpotObjectId" | "currentSnapshotId"
  >) {
    linkMutation.mutate({
      workspaceId,
      storyArtifactId,
      data: {
        penpotSourceId,
        penpotObjectId,
        snapshotId: currentSnapshotId,
        artifactRevision,
      },
    });
  }

  const unlinkMutation =
    werkli.useDeleteApiWorkspacesWorkspaceIdStoriesStoryArtifactIdDesignLinksLinkId(
      {
        mutation: {
          onSuccess: async () => {
            await client.invalidateQueries({ queryKey });
          },
        },
      },
    );

  const createUnlinkDraft = werkli.usePostApiWorkspacesWorkspaceIdDrafts();
  const patchUnlinkDraft =
    werkli.usePatchApiWorkspacesWorkspaceIdDraftsDraftId();

  async function unlinkReviewedMapping(target: string, name: string) {
    if (!artifactPath || unlinkingTarget) return;
    setUnlinkingTarget(target);
    try {
      const created = await createUnlinkDraft.mutateAsync({
        workspaceId,
        data: {
          path: artifactPath,
          baseRevision: artifactRevision,
        },
      });
      const nextRelationships = created.artifact.relationships.filter(
        (rel) => !(rel.type === "represented-by" && rel.target === target),
      );
      await patchUnlinkDraft.mutateAsync({
        workspaceId,
        draftId: created.id,
        data: {
          ...created.artifact,
          expectedUpdatedAt: created.updatedAt,
          relationships: nextRelationships,
        },
      });
      await Promise.all([
        client.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
        }),
        client.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(
              workspaceId,
            ),
        }),
      ]);
      toast({
        title: `Draft opened with "${name}" unlinked`,
        description:
          "Save and publish the draft to remove the mapping from Git.",
      });
      await navigate({
        to: "/$workspaceSlug/drafts/$draftNumber",
        params: { workspaceSlug, draftNumber: String(created.number) },
      });
    } catch (err) {
      toast({
        title: "Could not start unlink draft",
        description:
          err instanceof Error
            ? err.message
            : "Reload the document and try again.",
      });
    } finally {
      setUnlinkingTarget(null);
    }
  }

  const links = linksQuery.data?.links ?? [];
  const reviewed = linksQuery.data?.reviewedMappings ?? [];
  const available = linksQuery.data?.availableObjects ?? [];
  const linkedIds = new Set(
    links.map((l) => `${l.penpotSourceId}:${l.penpotObjectId}`),
  );
  for (const pin of reviewed) linkedIds.add(`${pin.sourceId}:${pin.objectId}`);
  const unlinked = available.filter(
    (obj) => !linkedIds.has(`${obj.penpotSourceId}:${obj.penpotObjectId}`),
  );
  const selectedObject = unlinked.find(
    (obj) =>
      `${obj.penpotSourceId}:${obj.penpotObjectId}:${obj.currentSnapshotId}` ===
      selectedKey,
  );

  const linkedBoards = links.filter(
    (l) =>
      l.objectKind === "board" && !l.unavailable && !l.mockupWriteUnconfirmed,
  );

  const replacementUnavailable = Boolean(
    replaceBoardId &&
    !linkedBoards.some(
      (board) =>
        board.penpotObjectId === replaceBoardId &&
        board.penpotSourceId === destination?.sourceId,
    ),
  );

  if (linksQuery.isError)
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load design mappings</AlertTitle>
        <AlertDescription>{linksQuery.error.message}</AlertDescription>
      </Alert>
    );
  if (
    !canEdit &&
    available.length === 0 &&
    links.length === 0 &&
    !reviewed.length
  )
    return null;

  const totalMapped = new Set([
    ...links
      .filter((link) => !link.mockupSnapshotPending)
      .map((link) => `${link.penpotSourceId}:${link.penpotObjectId}`),
    ...reviewed.map((pin) => `${pin.sourceId}:${pin.objectId}`),
  ]).size;

  return (
    <Card variant="surface">
      <CardHeader divided>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex flex-col gap-0.5">
            <CardTitle variant="subsection" className="flex items-center gap-2">
              <LayersIcon className="size-4 text-muted-foreground" />
              Linked Penpot designs
              {totalMapped > 0 ? (
                <span className="rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
                  {totalMapped}
                </span>
              ) : null}
            </CardTitle>
          </div>
          {canEdit ? (
            <Button
              type="button"
              size="sm"
              variant={mockupOpen ? "secondary" : "outline"}
              aria-expanded={mockupOpen}
              onClick={() => {
                setMockupRevision(artifactRevision);
                setMockupSourceId(
                  sources.length === 1 ? sources[0]!.sourceId : "",
                );
                setReplaceBoardId("");
                setMockupOpen(!mockupOpen);
              }}
            >
              <SparklesIcon data-icon="inline-start" />
              {linkedBoards.length > 0 ? "Iterate mockup" : "Generate mockup"}
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 pt-4">
        {reviewed.length > 0 ? (
          <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70 bg-background/40">
            {reviewed.map((pin) => (
              <div
                role="group"
                aria-label={`Mapping: ${pin.name}`}
                className="flex flex-wrap items-start justify-between gap-3 p-3.5 text-sm"
                key={pin.target}
              >
                <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="capitalize">
                      {pin.kind}
                    </Badge>
                    <strong className="font-medium text-foreground">
                      {pin.name}
                    </strong>
                    <span className="text-xs text-muted-foreground">
                      proposed by agent, published through draft
                    </span>
                    <DesignMappingStatusBadge
                      unavailable={pin.unavailable}
                      stale={pin.stale}
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 break-all font-mono text-2xs text-muted-foreground">
                    <span>Object {pin.objectId}</span>
                    <span>revision {pin.revision}</span>
                    <span>snapshot {pin.snapshotId}</span>
                    <span>Artifact revision {pin.artifactRevision}</span>
                  </div>
                  <MappingHistory
                    workspaceId={workspaceId}
                    sourceId={pin.sourceId}
                    objectId={pin.objectId}
                    pinned={pin.snapshotId}
                    current={pin.currentSnapshotId}
                    feature={
                      featurePath
                        ? {
                            id: storyArtifactId,
                            path: featurePath,
                            revision: pin.artifactRevision,
                            workspaceId,
                            connectionId,
                            draftContext,
                          }
                        : undefined
                    }
                  />
                </div>
                {canEdit ? (
                  <div className="flex shrink-0 items-center gap-1.5">
                    {pin.stale && !pin.unavailable && pin.currentSnapshotId ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={linkMutation.isPending}
                        onClick={() =>
                          submitLinkMutation({
                            penpotSourceId: pin.sourceId,
                            penpotObjectId: pin.objectId,
                            currentSnapshotId: pin.currentSnapshotId!,
                          })
                        }
                      >
                        <RefreshCwIcon data-icon="inline-start" />
                        Re-pin latest
                      </Button>
                    ) : null}
                    {artifactPath ? (
                      <Button
                        size="sm"
                        variant="ghost-muted"

                        disabled={unlinkingTarget !== null}
                        onClick={() =>
                          void unlinkReviewedMapping(pin.target, pin.name)
                        }
                      >
                        {unlinkingTarget === pin.target
                          ? "Opening draft..."
                          : "Unlink"}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {links.length > 0 ? (
          <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70 bg-background/40">
            {links.map((link) => (
              <div
                key={link.id}
                role="group"
                aria-label={`Mapping: ${link.objectName}`}
                className="flex flex-col items-start justify-between gap-3 p-3.5 text-sm sm:flex-row"
              >
                <div className="min-w-0 w-full sm:flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="capitalize">
                      {link.objectKind}
                    </Badge>
                    <a
                      href={browserPenpotUrl(link.sourceUrl)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex max-w-full items-center gap-1.5 font-medium text-foreground hover:text-primary hover:underline"
                    >
                      <span className="truncate">{link.objectName}</span>
                      <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
                    </a>
                    {!link.mockupSnapshotPending && (
                      <DesignMappingStatusBadge
                        unavailable={link.unavailable}
                        stale={link.stale}
                      />
                    )}
                  </div>
                  <p className="mt-1 break-all font-mono text-2xs text-muted-foreground">
                    {link.mockupWriteUnconfirmed
                      ? "Board write unconfirmed"
                      : link.mockupSnapshotPending
                        ? "Board created. Snapshot link incomplete"
                        : "Confirmed mapping"}{" "}
                    · artifact{" "}
                    {link.artifactRevision?.slice(0, 8) ?? "revision unknown"}
                    {link.pinnedSnapshotId &&
                      ` · Snapshot ${link.pinnedSnapshotId}`}
                  </p>
                  <p className="break-all text-xs text-muted-foreground">
                    {sources.find((s) => s.sourceId === link.penpotSourceId)
                      ?.sourceName ?? "Design file"}{" "}
                    · Object {link.penpotObjectId}
                  </p>
                  <MappingHistory
                    workspaceId={workspaceId}
                    sourceId={link.penpotSourceId}
                    objectId={link.penpotObjectId}
                    pinned={link.pinnedSnapshotId}
                    current={link.currentSnapshotId}
                    feature={
                      featurePath
                        ? {
                            id: storyArtifactId,
                            path: featurePath,
                            revision: link.artifactRevision,
                            workspaceId,
                            connectionId,
                            draftContext,
                          }
                        : undefined
                    }
                  />
                </div>
                {canEdit ? (
                  <div className="flex shrink-0 items-center gap-1.5">
                    {link.mockupSnapshotPending ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={completeMockup.isPending}
                        onClick={() =>
                          completeMockup.mutate({
                            workspaceId,
                            storyArtifactId,
                            resultId: link.id,
                          })
                        }
                      >
                        {link.mockupWriteUnconfirmed
                          ? "Check board and link"
                          : "Complete snapshot link"}
                      </Button>
                    ) : link.stale && !link.unavailable ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={linkMutation.isPending}
                        onClick={() => {
                          const object = available.find(
                            (obj) =>
                              obj.penpotSourceId === link.penpotSourceId &&
                              obj.penpotObjectId === link.penpotObjectId,
                          );
                          if (object) submitLinkMutation(object);
                        }}
                      >
                        <RefreshCwIcon data-icon="inline-start" />
                        Re-pin latest
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost-muted"

                      disabled={unlinkMutation.isPending}
                      onClick={() =>
                        unlinkMutation.mutate({
                          workspaceId,
                          storyArtifactId,
                          linkId: link.id,
                        })
                      }
                    >
                      Unlink
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          !reviewed.length && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                No Penpot boards or components linked to this artifact yet.
              </span>
              <span className="flex flex-wrap items-center gap-3">
                {hasDesignCapability ? (
                  <Link
                    to="/$workspaceSlug/design"
                    params={{ workspaceSlug }}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                  >
                    Open Design
                  </Link>
                ) : null}
                {canManageSources ? (
                  <Link
                    to="/$workspaceSlug/repositories"
                    params={{ workspaceSlug }}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                  >
                    Configure in Sources
                  </Link>
                ) : null}
              </span>
            </div>
          )
        )}

        {completeMockup.isError && (
          <Alert variant="destructive">
            <AlertTitle>Snapshot link incomplete</AlertTitle>
            <AlertDescription>{completeMockup.error.message}</AlertDescription>
          </Alert>
        )}
        {canEdit && mockupOpen ? (
          <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/30 p-4">
            <div className="flex flex-col gap-0.5">
              <p className="text-xs font-semibold text-foreground">
                Generate or iterate mockup in Penpot
              </p>
              <p className="break-all text-xs text-muted-foreground">
                Story revision {mockupRevision}.{" "}
                {mockupRevision !== artifactRevision &&
                  "The story changed. Review the new revision and reopen this form."}
              </p>
            </div>
            <Field>
              <FieldLabel htmlFor="mockup-destination">
                Destination file
              </FieldLabel>
              <RichCombobox
                id="mockup-destination"
                value={destination?.sourceId ?? ""}
                onValueChange={(id) => {
                  setMockupSourceId(id);
                  setReplaceBoardId("");
                }}
                options={sources.map((source) => ({
                  value: source.sourceId,
                  label: source.sourceName,
                  subtitle: `File ${source.fileId}`,
                }))}
                placeholder="Choose a design file"
                popupLabel="Choose a design file"
                searchLabel="Search design files"
                listLabel="Design files"
                searchPlaceholder="Search files…"
                emptyText="No connected design files."
              />
            </Field>
            <Field className="min-w-0">
              <FieldLabel htmlFor="story-penpot-mockup-prompt">
                Prompt (optional)
              </FieldLabel>
              <Input
                id="story-penpot-mockup-prompt"
                value={mockupPrompt}
                onChange={(e) => setMockupPrompt(e.target.value)}
                className="bg-background/70"
                placeholder={
                  linkedBoards.length > 0
                    ? "e.g. Add a move counter, timer, and scramble button at the top"
                    : "e.g. Clean desktop layout with interactive canvas and controls sidebar"
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !generateMockupMutation.isPending) {
                    e.preventDefault();
                    submitGenerateMockupMutation();
                  }
                }}
              />
            </Field>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end sm:justify-between">
              {linkedBoards.length > 0 ? (
                <Field className="min-w-0 flex-1 sm:max-w-xs">
                  <FieldLabel htmlFor="story-penpot-mockup-target">
                    Target board
                  </FieldLabel>
                  <RichCombobox
                    id="story-penpot-mockup-target"
                    value={replaceBoardId}
                    onValueChange={setReplaceBoardId}
                    options={[
                      { value: "", label: "New board (side-by-side)" },
                      ...linkedBoards
                        .filter(
                          (board) =>
                            board.penpotSourceId === destination?.sourceId,
                        )
                        .map((board): RichComboboxOption => ({
                          value: board.penpotObjectId,
                          label: board.objectName,
                          badge: "Replace",
                          subtitle: board.penpotObjectId,
                          keywords: [board.objectName, board.penpotObjectId]
                            .filter(Boolean)
                            .join(" "),
                        })),
                    ]}
                    popupLabel="Choose a target board"
                    searchLabel="Search target boards"
                    listLabel="Target boards"
                    placeholder="New board (side-by-side)"
                    searchPlaceholder="Search boards…"
                    emptyText="No matching boards."
                    className="w-full"
                  />
                </Field>
              ) : (
                <div />
              )}
              <Button
                size="default"
                variant="secondary"
                className="shrink-0"
                disabled={
                  !destination ||
                  replacementUnavailable ||
                  mockupRevision !== artifactRevision ||
                  generateMockupMutation.isPending
                }
                onClick={submitGenerateMockupMutation}
              >
                <SparklesIcon data-icon="inline-start" />
                {generateMockupMutation.isPending
                  ? "Generating..."
                  : replaceBoardId
                    ? "Iterate in Penpot"
                    : "Generate mockup"}
              </Button>
            </div>
            {generateMockupMutation.isError ? (
              <Alert variant="destructive">
                <AlertTitle>Could not generate Penpot mockup</AlertTitle>
                <AlertDescription>
                  {generateMockupMutation.error.message}
                  {generateMockupMutation.error.code ===
                    "artifact_revision_unavailable" && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => window.location.reload()}
                    >
                      Reload story
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}

        {canEdit && unlinked.length > 0 ? (
          <div className="flex flex-col gap-2 border-t border-border/70 pt-3.5 sm:flex-row sm:items-center">
            <label htmlFor="story-penpot-select" className="sr-only">
              Attach Penpot board or component
            </label>
            <div className="min-w-0 flex-1">
              <RichCombobox
                id="story-penpot-select"
                value={selectedKey}
                onValueChange={setSelectedKey}
                options={unlinked.map((obj): RichComboboxOption => ({
                  value: `${obj.penpotSourceId}:${obj.penpotObjectId}:${obj.currentSnapshotId}`,
                  label: obj.objectName,
                  badge: obj.objectKind,
                  subtitle: obj.sourceName,
                  keywords: [obj.objectKind, obj.sourceName, obj.penpotObjectId]
                    .filter(Boolean)
                    .join(" "),
                }))}
                popupLabel="Choose a Penpot board or component"
                searchLabel="Search Penpot objects"
                listLabel="Penpot objects"
                placeholder="Attach a Penpot board or component…"
                searchPlaceholder="Search by name, source, or kind…"
                emptyText="No matching Penpot objects."
                clearLabel="Clear selection"
                className="w-full"
              />
            </div>
            <Button
              size="default"
              variant="outline"
              className="shrink-0"
              disabled={!selectedObject || linkMutation.isPending}
              onClick={() => {
                if (selectedObject) submitLinkMutation(selectedObject);
              }}
            >
              <Link2Icon data-icon="inline-start" />
              {linkMutation.isPending ? "Linking..." : "Link design"}
            </Button>
          </div>
        ) : null}
        {linkMutation.isError || unlinkMutation.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Mapping not changed</AlertTitle>
            <AlertDescription>
              {linkMutation.error?.message ?? unlinkMutation.error?.message}
            </AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ==================== 7. DELIVERY HUB (PRS & ATTACHED CODE REVIEWS) ====================

function DeliveryPrDiffPanel({
  workspaceId,
  repositoryKind,
  source,
  prUrl,
  prNumber,
  headRevision,
  review,
  renderFindingActions,
}: {
  workspaceId: string;
  repositoryKind: ConnectedRepositoryKind;
  source: { connectionId?: string; sourceGeneration?: number };
  prUrl: string;
  prNumber: number;
  headRevision: string | null;
  review: CodeReview | null;
  renderFindingActions: (finding: DiffReviewFinding) => React.ReactNode;
}) {
  const client = useQueryClient();
  const [filesOpen, setFilesOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [findingFilter, setFindingFilter] =
    useState<ReviewFindingFilter>("open");
  const [showInlineFindings, setShowInlineFindings] = useState(true);
  const [showReviewSummary, setShowReviewSummary] = useState(false);
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);

  const diffQuery = werkli.useGetApiWorkspacesWorkspaceIdPullRequestsNumberDiff(
    workspaceId,
    String(prNumber),
    omitUndefined({
      ...source,
      repositoryKind,
      expectedPullRequestUrl: prUrl,
      expectedHeadRevision: headRevision ?? undefined,
    }),
  );
  const comparisonKey = diffQuery.data?.comparisonKey ?? "";
  const seenQuery = werkli.useGetApiAccountDiffSeenComparisonKey(
    comparisonKey,
    {
      query: { enabled: Boolean(comparisonKey) },
    },
  );
  const seenPaths = useMemo(() => new Set(seenQuery.data), [seenQuery.data]);
  const saveSeen = werkli.usePutApiAccountDiffSeenComparisonKey({
    mutation: {
      onSuccess: async ({ path, seen }, { comparisonKey }) => {
        const queryKey =
          werkli.getGetApiAccountDiffSeenComparisonKeyQueryKey(comparisonKey);
        await client.cancelQueries({ queryKey });
        client.setQueryData<string[]>(queryKey, (previous = []) =>
          seen
            ? [...new Set([...previous, path])]
            : previous.filter((file) => file !== path),
        );
        await client.invalidateQueries({ queryKey });
      },
    },
  });
  const seenCount =
    diffQuery.data?.changedFiles.filter(({ path }) => seenPaths.has(path))
      .length ?? 0;

  const allFindings = useMemo<DiffReviewFinding[]>(() => {
    if (!review) return [];
    return review.findings
      .map((finding) => findingForDiff(finding, review, diffQuery.data))
      .sort(
        (a, b) =>
          a.filePath.localeCompare(b.filePath) ||
          a.startLine - b.startLine ||
          compareSeverity(a.severity, b.severity),
      );
  }, [review, diffQuery.data]);

  const openFindingsCount = useMemo(
    () => allFindings.filter((f) => f.decision === "open").length,
    [allFindings],
  );
  const resolvedFindingsCount = allFindings.length - openFindingsCount;

  const effectiveFilter =
    findingFilter === "open" &&
    openFindingsCount === 0 &&
    resolvedFindingsCount > 0
      ? "all"
      : findingFilter;

  const filteredFindings = useMemo(() => {
    if (effectiveFilter === "open")
      return allFindings.filter((f) => f.decision === "open");
    if (effectiveFilter === "resolved")
      return allFindings.filter((f) => f.decision !== "open");
    return allFindings;
  }, [allFindings, effectiveFilter]);

  const fileFindingCounts = useMemo(
    () => summarizeFindingsByFile(allFindings),
    [allFindings],
  );

  const activeFindingIndex = activeFindingId
    ? filteredFindings.findIndex((f) => f.id === activeFindingId)
    : -1;

  const stepReviewFinding = (delta: number) => {
    if (!filteredFindings.length) return;
    if (!showInlineFindings) setShowInlineFindings(true);
    const nextIdx =
      activeFindingIndex === -1
        ? delta > 0
          ? 0
          : filteredFindings.length - 1
        : (activeFindingIndex + delta + filteredFindings.length) %
          filteredFindings.length;
    const next = filteredFindings[nextIdx]!;
    setActiveFindingId(next.id);
    if (
      selectedFile &&
      normalizeDiffPath(selectedFile) !== normalizeDiffPath(next.filePath)
    ) {
      const matchingFile = diffQuery.data?.changedFiles.find(
        (file) =>
          normalizeDiffPath(file.path) === normalizeDiffPath(next.filePath),
      );
      setSelectedFile(matchingFile?.path ?? null);
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border bg-background">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/35 px-2 py-2 text-xs sm:px-3.5">
        <span className="font-medium text-foreground">
          PR #{prNumber} diff
          {diffQuery.data
            ? ` (${diffQuery.data.changedFiles.length} ${diffQuery.data.changedFiles.length === 1 ? "file" : "files"})`
            : ""}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {diffQuery.data && diffQuery.data.changedFiles.length > 0 ? (
            <Popover open={filesOpen} onOpenChange={setFilesOpen}>
              <PopoverTrigger
                render={<Button type="button" size="xs" variant="outline" />}
              >
                <FilesIcon data-icon="inline-start" />
                Files
                {seenQuery.isSuccess ? (
                  <span className="text-muted-foreground tabular-nums">
                    {seenCount}/{diffQuery.data.changedFiles.length} seen
                  </span>
                ) : null}
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="max-h-[min(60vh,var(--available-height))] max-w-[calc(100vw-2rem)] overflow-y-auto"
              >
                <PopoverTitle>Changed files</PopoverTitle>
                <ChangedFilesTree
                  files={diffQuery.data.changedFiles}
                  selectedPath={selectedFile}
                  onSelect={(path) => {
                    setSelectedFile(path);
                    setFilesOpen(false);
                  }}
                  findingCounts={fileFindingCounts}
                  seenPaths={seenPaths}
                />
              </PopoverContent>
            </Popover>
          ) : null}
          {selectedFile ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"

              onClick={() => setSelectedFile(null)}
            >
              All files
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"

            onClick={() => void diffQuery.refetch()}
          >
            <RefreshCwIcon data-icon="inline-start" />
            <span className="max-sm:sr-only">Refresh</span>
          </Button>
        </div>
      </div>

      {review ? (
        <ReviewFindingsBar
          mergeAdvice={review.mergeAdvice}
          summary={review.summary}
          model={review.model}
          verifierModel={review.verifierModel}
          createdAt={review.createdAt}
          totalCount={allFindings.length}
          openCount={openFindingsCount}
          resolvedCount={resolvedFindingsCount}
          filteredCount={filteredFindings.length}
          activeIndex={activeFindingIndex}
          filter={effectiveFilter}
          showInline={showInlineFindings}
          showSummary={showReviewSummary}
          onFilterChange={(next) => {
            setFindingFilter(next);
            setActiveFindingId(null);
          }}
          onStep={stepReviewFinding}
          onToggleInline={() => setShowInlineFindings((v) => !v)}
          onToggleSummary={() => setShowReviewSummary((v) => !v)}
          className="bg-muted/25 px-3.5"
        />
      ) : null}

      {diffQuery.isPending ? (
        <p
          role="status"
          className="px-4 py-8 text-center text-xs text-muted-foreground"
        >
          Loading pull request diff...
        </p>
      ) : diffQuery.isError ? (
        <div className="p-4">
          <Alert variant="destructive">
            <AlertTitle>Could not load pull request diff</AlertTitle>
            <AlertDescription>{diffQuery.error.message}</AlertDescription>
          </Alert>
        </div>
      ) : (
        <div className="min-w-0 p-2 sm:p-4">
          {comparisonKey && seenQuery.isError ? (
            <p role="alert" className="mb-2 text-xs text-destructive">
              Could not load seen files.{" "}
              <button
                type="button"
                className="underline"
                onClick={() => void seenQuery.refetch()}
              >
                Retry
              </button>
            </p>
          ) : saveSeen.isError &&
            saveSeen.variables?.comparisonKey === comparisonKey ? (
            <p role="alert" className="mb-2 text-xs text-destructive">
              Could not update the seen status. Try again.
            </p>
          ) : null}
          {diffQuery.data.diff || filteredFindings.length ? (
            <Suspense
              fallback={
                <p
                  role="status"
                  className="py-8 text-center text-xs text-muted-foreground"
                >
                  Loading diff viewer...
                </p>
              }
            >
              <UnifiedDiffViewer
                diff={diffQuery.data.diff}
                selectedFile={selectedFile}
                {...(comparisonKey && seenQuery.isSuccess
                  ? {
                      renderSeen: (path: string) => {
                        const seen = seenPaths.has(path);
                        return (
                          <Button
                            type="button"
                            size="xs"
                            variant={seen ? "secondary" : "outline"}
                            aria-label={`Seen: ${path}`}
                            aria-pressed={seen}
                            disabled={saveSeen.isPending}
                            onClick={() =>
                              saveSeen.mutate({
                                comparisonKey,
                                data: { path, seen: !seen },
                              })
                            }
                          >
                            {seen ? (
                              <CheckIcon data-icon="inline-start" />
                            ) : null}
                            Seen
                          </Button>
                        );
                      },
                    }
                  : {})}
                findings={filteredFindings}
                activeFindingId={activeFindingId}
                showFindings={showInlineFindings}
                onSelectFinding={setActiveFindingId}
                renderFindingActions={renderFindingActions}
              />
            </Suspense>
          ) : (
            <p className="py-12 text-center text-xs text-muted-foreground">
              No diff recorded yet.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function DeliveryHubView({
  workspaceId,
  canEdit,
  canDecide,
  productEnabled,
  canUseEngineering = false,
  initialPrNumber,
  prState,
  initialPrUrl,
  initialFindingId,
  connectionId,
  sourceGeneration,
  initialKind,
}: {
  workspaceId: string;
  canEdit: boolean;
  canDecide: boolean;
  productEnabled: boolean;
  canUseEngineering?: boolean;
  initialPrNumber?: number | undefined;
  prState?: string | undefined;
  initialPrUrl?: string | undefined;
  initialFindingId?: string | undefined;
  connectionId?: string | undefined;
  sourceGeneration?: number | undefined;
  initialKind?: ConnectedRepositoryKind | undefined;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const storyFilters = useLocation({
    select: (location) => location.state.storyFilters,
  });
  const pinnedFinding =
    werkli.useGetApiWorkspacesWorkspaceIdCodeReviewsFindingsFindingId(
      workspaceId,
      initialFindingId ?? "",
      undefined,
      {
        query: {
          enabled: !!initialFindingId,
          retry: false,
          refetchInterval: 5000,
        },
      },
    );
  const [reviewingPr, setReviewingPr] = useState<number | null>(null);
  const repositories =
    werkli.useGetApiWorkspacesWorkspaceIdRepositories(workspaceId);
  const [expandedDiffPrs, setExpandedDiffPrs] = useState<
    Record<number, boolean>
  >({});
  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(
    null,
  );
  const isDiffExpanded = (
    prNumber: number,
    state: Record<number, boolean> = expandedDiffPrs,
  ) => state[prNumber] ?? initialPrNumber === prNumber;

  const storiesQuery = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    { type: "story" },
    {
      query: {
        enabled: !initialFindingId,
        retry: false,
      },
    },
  );
  const prsQuery = werkli.useGetApiWorkspacesWorkspaceIdPullRequests(
    workspaceId,
    omitUndefined({
      delivery: "true",
      include: initialPrNumber,
      connectionId,
      sourceGeneration,
      repositoryKind: initialKind,
    }),
    {
      query: {
        enabled: !initialFindingId,
        refetchInterval: 15_000,
      },
    },
  );
  const historyConnectionId = prsQuery.data?.connectionId ?? connectionId;
  const knownRepositoryKind =
    prsQuery.data?.repositoryKind ??
    initialKind ??
    repositories.data?.find((repo) => repo.id === historyConnectionId)?.kind;
  const repositoryKind = knownRepositoryKind ?? "primary_application";
  const contextRepository = repositoryKind === "context";
  const canStartFromStory =
    productEnabled && canUseEngineering && !contextRepository;
  const source = omitUndefined({
    connectionId: prsQuery.data?.connectionId,
    sourceGeneration: prsQuery.data?.sourceGeneration,
  });
  const reviewModels = useWorkspaceModels(
    workspaceId,
    canEdit && !!prsQuery.data?.repositoryFullName,
  );
  const hasReviewModels = reviewModels.data?.some(
    (agent) => agent.models.length > 0,
  );
  const prs = (prsQuery.isSuccess ? prsQuery.data.pullRequests : []).filter(
    (pr) =>
      !initialPrUrl || pr.number !== initialPrNumber || pr.url === initialPrUrl,
  );
  const selectedPr = prs.find((pr) => pr.number === initialPrNumber);
  const historySource = omitUndefined({
    connectionId: historyConnectionId,
    sourceGeneration: source.sourceGeneration ?? sourceGeneration,
    repositoryKind: historyConnectionId ? knownRepositoryKind : repositoryKind,
    unversionedOnly: historyConnectionId ? undefined : ("true" as const),
  });
  const historyPinned = !!(
    historySource.connectionId && historySource.sourceGeneration
  );
  const forgeUnavailable = prsQuery.isError
    ? !prsQuery.error.status || prsQuery.error.status >= 500
    : !!prsQuery.data?.delivery?.unavailable;
  const historicalDetail =
    !selectedPr &&
    forgeUnavailable &&
    historyPinned &&
    !!initialPrNumber &&
    !!initialPrUrl;
  const canLoadHistory =
    (prsQuery.isSuccess &&
      (historyPinned || (!historyConnectionId && !forgeUnavailable))) ||
    (historyPinned && forgeUnavailable);
  const queueSummary = werkli.useGetApiWorkspacesWorkspaceIdCodeReviewsSummary(
    workspaceId,
    { ...historySource, pullRequestNumbers: prs.map((pr) => pr.number) },
    {
      query: {
        enabled: !initialPrNumber && prs.length > 0 && canLoadHistory,
        retry: false,
        refetchInterval: 5000,
      },
    },
  );
  const reviewsQuery = werkli.useGetApiWorkspacesWorkspaceIdCodeReviews(
    workspaceId,
    omitUndefined({
      ...historySource,
      pullRequestNumber: selectedPr?.number ?? initialPrNumber,
      pullRequestUrl: selectedPr?.url ?? initialPrUrl,
    }),
    {
      query: {
        enabled:
          !initialFindingId &&
          canLoadHistory &&
          (!initialPrNumber || !!selectedPr || !!historicalDetail),
        refetchInterval: initialPrNumber ? 5000 : 15000,
        retry: false,
      },
    },
  );
  const reviewPrMutation = werkli.usePostApiWorkspacesWorkspaceIdCodeReviewsRun(
    {
      mutation: {
        onSuccess: async (_data, variables) => {
          await client.invalidateQueries({
            queryKey:
              werkli.getGetApiWorkspacesWorkspaceIdCodeReviewsQueryKey(
                workspaceId,
              ),
          });
          const prNum = variables.data?.pullRequestNumber;
          if (prNum) setExpandedDiffPrs((curr) => ({ ...curr, [prNum]: true }));
        },
        onSettled: () => setReviewingPr(null),
      },
    },
  );
  function submitReviewPrMutation(
    pullRequestNumber: number,
    expectedPullRequestUrl: string,
    recheck?: FindingRecheckTarget,
  ) {
    setReviewingPr(pullRequestNumber);
    reviewPrMutation.mutate({
      workspaceId,
      data: {
        mode: "human",
        pullRequestNumber,
        expectedPullRequestUrl,
        ...source,
        repositoryKind,
        ...recheck,
        ...(selectedModel
          ? {
              agentProfileId: selectedModel.agentProfileId,
              model: selectedModel.model,
            }
          : {}),
      },
    });
  }
  const deliveryForgeName = gitForgeDisplayName(prsQuery.data?.provider);
  const reviews = canLoadHistory ? (reviewsQuery.data ?? []) : [];
  const stories = storiesQuery.data?.artifacts ?? [];

  const repositorySearch = omitUndefined({
    prState,
    repositoryKind: prsQuery.data?.repositoryKind ?? initialKind,
    connectionId: source.connectionId ?? connectionId,
    sourceGeneration: source.sourceGeneration ?? sourceGeneration,
  });
  const repositoryChanged = prsQuery.error?.code === "repository_changed";
  const { refetch: refreshRepositories } = repositories;
  useEffect(() => {
    if (repositoryChanged) void refreshRepositories();
  }, [repositoryChanged, refreshRepositories]);
  const failedReview = reviewPrMutation.variables?.data;

  const reviewsByPr = new Map<string, CodeReview[]>();
  const unattachedReviews: CodeReview[] = [];
  const knownPrNumbers = new Map(prs.map((p) => [p.url, p.number]));
  for (const review of reviews) {
    if (
      review.pullRequestUrl &&
      knownPrNumbers.get(review.pullRequestUrl) === review.pullRequestNumber
    ) {
      const list = reviewsByPr.get(review.pullRequestUrl) ?? [];
      list.push(review);
      reviewsByPr.set(review.pullRequestUrl, list);
    } else {
      unattachedReviews.push(review);
    }
  }

  const visiblePrs = prState ? prs.filter((pr) => pr.state === prState) : prs;
  const showStateTabs = !initialPrNumber && prs.length > 0;
  const listSearch = omitUndefined({
    repositoryKind: initialKind,
    connectionId,
    sourceGeneration,
  });
  const prGroups = stories
    .map((story) => ({
      story,
      prs: visiblePrs.filter((pr) => matchesStoryPullRequest(pr, story)),
    }))
    .filter((g) => g.prs.length > 0);
  const groupedPrNumbers = new Set(
    prGroups.flatMap((g) => g.prs.map((p) => p.number)),
  );
  const ungroupedPrs = visiblePrs.filter(
    (pr) => !groupedPrNumbers.has(pr.number),
  );

  function recheckButton(
    finding: DiffReviewFinding,
    review: CodeReview | null,
    pr?: WorkspacePullRequest,
  ) {
    if (!canEdit || !pr || !review || finding.decision !== "open") return null;
    return (
      <FindingRecheck
        review={review}
        repositoryKind={repositoryKind}
        head={pr.headSha}
        disabled={reviewPrMutation.isPending || !hasReviewModels}
        onRecheck={(head) =>
          submitReviewPrMutation(pr.number, pr.url, {
            recheckReviewId: review.id,
            recheckFindingId: finding.id,
            expectedHeadRevision: head,
          })
        }
      />
    );
  }
  function findingWorkbenchAction(
    finding: DiffReviewFinding,
    review: CodeReview,
    pr?: WorkspacePullRequest,
  ) {
    const copySource =
      canUseEngineering && pr && finding.decision === "open"
        ? `${pr.url} (${pr.headRef})`
        : undefined;
    return review.connectionId || copySource ? (
      <FindingWorkbench
        workspaceId={workspaceId}
        finding={finding}
        head={
          review.connectionId && canUseEngineering && pr?.state === "open"
            ? pr.headSha
            : null
        }
        copySource={copySource}
        copyOnly={!review.connectionId}
      />
    ) : null;
  }
  const renderReviewBlock = (
    review: CodeReview,
    pr?: WorkspacePullRequest,
    earlier = false,
  ) => {
    const prNumber = pr?.number;
    const openCount = openFindings(review).length;
    const fixedCount = review.findings.filter(
      (f) => f.decision === "fixed",
    ).length;
    const diffExpanded = prNumber ? isDiffExpanded(prNumber) : false;
    return (
      <div
        key={review.id}
        className="flex flex-col gap-2.5 rounded-md border bg-muted/30 p-3 text-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={openCount > 0 ? "destructive" : "secondary"}>
              {openCount > 0 ? `${openCount} open` : "No open findings"}
            </Badge>
            {fixedCount > 0 ? (
              <Badge variant="outline">{fixedCount} fixed</Badge>
            ) : null}
            <span className="font-mono text-xs text-muted-foreground">
              {review.model}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <RelativeTime
              iso={review.createdAt}
              className="text-xs text-muted-foreground"
            />
            {prNumber &&
            pr &&
            !earlier &&
            !diffExpanded &&
            review.findings.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="outline"

                onClick={() =>
                  setExpandedDiffPrs((curr) => ({ ...curr, [prNumber]: true }))
                }
              >
                <FileDiffIcon data-icon="inline-start" />
                Review in diff
              </Button>
            ) : null}
          </div>
        </div>
        <p className="font-medium leading-snug">{review.mergeAdvice}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {review.summary}
        </p>
        {review.findings.length > 0 ? (
          <details
            className="pt-1"
            open={!!initialFindingId || (earlier && openCount > 0)}
          >
            <summary className="cursor-pointer text-xs font-medium text-primary hover:underline">
              Show {review.findings.length} review{" "}
              {review.findings.length === 1 ? "finding" : "findings"} as list
            </summary>
            <div className="mt-2.5 flex flex-col gap-2">
              {review.findings.map((finding) => (
                <div
                  key={finding.id}
                  id={`finding-${finding.id}`}
                  data-finding-id={finding.id}
                  className="flex flex-col gap-1.5 rounded-md border bg-card p-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={severityVariant(finding.severity)}
                        className="capitalize"
                      >
                        {finding.severity}
                      </Badge>
                      <span className="font-medium text-foreground">
                        {finding.title}
                      </span>
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="capitalize">
                        {finding.decision}
                      </Badge>
                      {findingWorkbenchAction(finding, review, pr)}
                      {recheckButton(finding, review, pr)}
                      <FindingDecision
                        workspaceId={workspaceId}
                        finding={finding}
                        canDecide={canDecide}
                      />
                    </div>
                  </div>
                  <code className="font-mono text-compact wrap-anywhere text-foreground/80">
                    {finding.filePath}:{finding.startLine}
                    {finding.endLine !== finding.startLine
                      ? `-${finding.endLine}`
                      : ""}
                  </code>
                  <p className="leading-relaxed text-muted-foreground">
                    {finding.body}
                  </p>
                  <FindingEvidence
                    verificationReason={finding.verificationReason}
                    verifiersConfirmed={finding.verifiersConfirmed}
                    citation={finding.citation}
                    rechecks={finding.rechecks}
                  />
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    );
  };

  const renderPrRow = (pr: WorkspacePullRequest) => {
    const attached = reviewsByPr.get(pr.url) ?? [];
    const latestReview = attached[0] ?? null;
    const earlierReviews = attached.slice(1);
    const earlierFindings = earlierReviews.flatMap(openFindings);
    const firstEarlierFinding = earlierFindings[0];
    const openCount =
      earlierFindings.length +
      (latestReview ? openFindings(latestReview).length : 0);
    const diffExpanded = isDiffExpanded(pr.number);
    return (
      <div
        key={pr.number}
        className="flex min-w-0 flex-col gap-3 text-sm sm:gap-4"
      >
        <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:justify-between sm:gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={pr.state === "open" ? "default" : "outline"}
                className="capitalize"
              >
                {pr.state}
              </Badge>
              {openCount > 0 ? (
                <Badge variant="destructive" className="tabular-nums">
                  {openCount} open {openCount === 1 ? "finding" : "findings"}
                </Badge>
              ) : null}
              {firstEarlierFinding && (
                <a
                  href={`#finding-${firstEarlierFinding.id}`}
                  className="text-xs text-primary underline"
                >
                  {earlierFindings.length} in earlier reviews
                </a>
              )}
              {!contextRepository && pr.workbenchThreadNumber ? (
                <Link
                  to="/$workspaceSlug/workbench/$threadNumber"
                  params={{
                    workspaceSlug,
                    threadNumber: String(pr.workbenchThreadNumber),
                  }}
                  state={{ storyFilters }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  <TerminalSquareIcon className="size-3" />
                  Workbench thread
                </Link>
              ) : null}
              {pr.storyPath ? (
                <Link
                  to="/$workspaceSlug/artifacts/$"
                  params={{ workspaceSlug, _splat: pr.storyPath }}
                  state={{
                    storyFilters,
                    returnToReview: {
                      ...repositorySearch,
                      ...deliveryPullRequestSearch(pr),
                      ...omitUndefined({ finding: initialFindingId }),
                    },
                  }}
                  search={omitUndefined({
                    product: true,
                    ...storyFilters,
                    rev: pr.storyRevision ?? undefined,
                  })}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  {pr.storyRevision
                    ? `Story at ${pr.storyRevision.slice(0, 7)}`
                    : "Published story"}
                </Link>
              ) : null}
              <a
                href={browserForgeUrl(pr.url)}
                target="_blank"
                rel="noreferrer"
                className="text-compact text-primary hover:underline"
              >
                {openInForgeLabel(prsQuery.data?.provider)}
              </a>
            </div>
            <p className="mt-1 font-mono text-compact text-foreground/80 [overflow-wrap:anywhere]">
              {pr.headRef} into {pr.baseRef}
            </p>
            <DeliveryRevision pr={pr} delivery={prsQuery.data?.delivery} />
            {pr.unverifiedMergeReceipt && (
              <p>
                An earlier merge receipt has no verified repository version.
              </p>
            )}
            {pr.mergeReceipt && (
              <DeliveryMergeReceipt
                workspaceId={workspaceId}
                receipt={pr.mergeReceipt}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={diffExpanded ? "secondary" : "outline"}
              aria-expanded={diffExpanded}
              onClick={() =>
                setExpandedDiffPrs((curr) => ({
                  ...curr,
                  [pr.number]: !isDiffExpanded(pr.number, curr),
                }))
              }
            >
              <FileDiffIcon data-icon="inline-start" />
              {diffExpanded
                ? "Hide diff"
                : latestReview
                  ? "Inspect diff & findings"
                  : "Inspect diff"}
            </Button>
            {pr.state === "open" && canEdit ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={reviewPrMutation.isPending || !hasReviewModels}
                  onClick={() => submitReviewPrMutation(pr.number, pr.url)}
                >
                  {reviewingPr === pr.number
                    ? "Reviewing..."
                    : latestReview
                      ? "Repeat AI review"
                      : "Review with AI"}
                </Button>
              </>
            ) : null}
            {canEdit &&
              !contextRepository &&
              (pr.state === "open" ||
                (pr.state === "merged" &&
                  !pr.mergeReceipt &&
                  !pr.unverifiedMergeReceipt)) && (
                <ReviewMergeButton
                  workspaceId={workspaceId}
                  number={pr.number}
                  url={pr.url}
                  head={pr.headSha}
                  recordHostMerge={pr.state === "merged"}
                  {...source}
                />
              )}
          </div>
        </div>
        {diffExpanded ? (
          <DeliveryPrDiffPanel
            workspaceId={workspaceId}
            repositoryKind={repositoryKind}
            source={source}
            prUrl={pr.url}
            prNumber={pr.number}
            headRevision={pr.headSha}
            review={latestReview}
            renderFindingActions={(finding) => (
              <>
                {recheckButton(finding, latestReview, pr)}
                {latestReview &&
                  findingWorkbenchAction(finding, latestReview, pr)}
                <FindingDecision
                  workspaceId={workspaceId}
                  finding={finding}
                  canDecide={canDecide}
                />
              </>
            )}
          />
        ) : latestReview ? (
          renderReviewBlock(latestReview, pr)
        ) : reviewsQuery.isSuccess ? (
          <p className="text-xs text-muted-foreground">
            No AI code review on this pull request yet.
          </p>
        ) : null}
        {attached.length > 1 ? (
          <details
            id="earlier-reviews"
            className="text-xs"
            open={!!firstEarlierFinding}
          >
            <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
              {attached.length - 1} earlier{" "}
              {attached.length - 1 === 1 ? "review" : "reviews"}
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              {earlierReviews.map((r) => renderReviewBlock(r, pr, true))}
            </div>
          </details>
        ) : null}
      </div>
    );
  };

  function openFindings(review: CodeReview) {
    return review.findings.filter((finding) => finding.decision === "open");
  }

  function queueRow(pr: WorkspacePullRequest) {
    const summary = queueSummary.data?.find(
      (row) =>
        row.pullRequestNumber === pr.number && row.pullRequestUrl === pr.url,
    );
    const open = summary?.openFindings;
    const StateIcon =
      pr.state === "merged"
        ? GitMergeIcon
        : pr.state === "closed"
          ? GitPullRequestClosedIcon
          : GitPullRequestIcon;
    return (
      <Link
        key={pr.url}
        to="/$workspaceSlug/delivery"
        params={{ workspaceSlug }}
        search={{
          ...repositorySearch,
          ...deliveryPullRequestSearch(pr),
        }}
        className="group grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-3 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:px-4"
      >
        <StateIcon
          aria-hidden="true"
          className={cn(
            "mt-0.5 size-5 self-start",
            pr.state === "open" ? "text-success" : "text-muted-foreground",
          )}
        />
        <div className="min-w-0">
          <span className="block text-base font-semibold leading-snug group-hover:text-primary [overflow-wrap:anywhere]">
            {pr.title}
          </span>
          <span className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
            <span>#{pr.number}</span>
            <span className="capitalize">{pr.state}</span>
            <span className="truncate font-mono">{pr.headRef}</span>
          </span>
          <span className="mt-1 flex flex-wrap gap-x-4 text-xs text-muted-foreground empty:hidden">
            {Object.entries({
              Created: pr.createdAt,
              "Last updated": pr.updatedAt,
            }).map(([label, iso]) => {
              const timestamp = Date.parse(iso);
              if (Number.isNaN(timestamp)) return null;
              return (
                <span key={label}>
                  {label}{" "}
                  <time dateTime={iso} title={formatExactTime(iso)}>
                    {pullRequestDate.format(timestamp)}
                  </time>
                </span>
              );
            })}
          </span>
        </div>
        <div className="col-start-2 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground sm:col-start-auto">
          {open ? (
            <span className="text-destructive">
              {open} open {open === 1 ? "finding" : "findings"}
            </span>
          ) : summary ? (
            "No open findings"
          ) : null}
          <DeliveryRevision
            pr={pr}
            delivery={prsQuery.data?.delivery}
            compact
          />
        </div>
        <ChevronRightIcon
          aria-hidden="true"
          className="col-start-3 row-start-1 size-4 text-muted-foreground sm:col-start-4"
        />
      </Link>
    );
  }

  if (initialFindingId) {
    const review = pinnedFinding.data?.review;
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <h1 className="text-3xl font-semibold">Review finding</h1>
        {pinnedFinding.isError ? (
          <p role="alert">{pinnedFinding.error.message}</p>
        ) : review ? (
          <>
            <p className="text-sm text-muted-foreground">
              Reviewed revision{" "}
              <code className="break-all">{review.headRevision}</code>
            </p>
            {review.pullRequestNumber && review.pullRequestUrl && (
              <Link
                to="/$workspaceSlug/delivery"
                params={{ workspaceSlug }}
                search={omitUndefined({
                  pr: review.pullRequestNumber,
                  prUrl: review.pullRequestUrl,
                  repositoryKind: review.repositoryKind ?? undefined,
                  connectionId: review.connectionId,
                  sourceGeneration: review.sourceGeneration,
                })}
                className="text-sm text-primary underline"
              >
                Open review request #{review.pullRequestNumber}
              </Link>
            )}
            {renderReviewBlock(review)}
          </>
        ) : (
          <p>Loading review finding…</p>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "mx-auto flex min-w-0 flex-col gap-6",
        !initialPrNumber && "max-w-6xl",
      )}
    >
      <section id={selectedPr ? `delivery-pr-${selectedPr.number}` : undefined}>
        <header
          className={cn(
            "flex flex-wrap justify-between gap-2 border-b sm:gap-4",
            showStateTabs ? "items-start" : "items-end pb-3 sm:pb-5",
          )}
        >
          <div className="flex min-w-0 flex-col gap-1">
            {initialPrNumber ? (
              <Link
                to="/$workspaceSlug/delivery"
                params={{ workspaceSlug }}
                search={repositorySearch}
                className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline sm:mb-2"
              >
                <ArrowLeftIcon className="size-4" /> Back to recent pull
                requests
              </Link>
            ) : null}
            <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl">
              {selectedPr ? (
                <>
                  <span className="font-normal text-muted-foreground">
                    #{selectedPr.number}
                  </span>{" "}
                  {selectedPr.title}
                </>
              ) : initialPrNumber ? (
                "Pull request review"
              ) : (
                "Recent pull requests"
              )}
              {!initialPrNumber &&
                prsQuery.isSuccess &&
                prsQuery.data.repositoryFullName &&
                !prsQuery.data.delivery?.unavailable && (
                  <span className="ms-3 text-xl font-normal text-muted-foreground">
                    {" "}
                    {visiblePrs.length}
                  </span>
                )}
            </h1>
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
              {prsQuery.data?.repositoryFullName
                ? prsQuery.data.repositoryFullName
                : contextRepository
                  ? "Proposed changes to canonical context."
                  : "Pull requests from the application repository."}
            </p>
            {!initialPrNumber && prsQuery.data?.repositoryFullName ? (
              <p className="text-sm text-muted-foreground">
                This list shows up to 30 recent pull requests.
              </p>
            ) : null}
            {prsQuery.isSuccess && !prsQuery.data.repositoryFullName ? (
              <WorkspaceSetupHint
                workspaceId={workspaceId}
                missing={contextRepository ? "context" : "application"}
              />
            ) : canEdit &&
              (reviewModels.isError ||
                (reviewModels.isSuccess && !hasReviewModels)) ? (
              <WorkspaceSetupHint
                workspaceId={workspaceId}
                missing={reviewModels.isError ? "check-failed" : "agent"}
                onRetry={() => void reviewModels.refetch()}
              />
            ) : null}
          </div>
          <div
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-2",
              initialPrNumber &&
                canEdit &&
                hasReviewModels &&
                "max-sm:grid max-sm:w-full max-sm:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto] max-sm:gap-1.5",
            )}
          >
            <NativeSelect
              aria-label="Repository under review"
              className="min-w-0 max-w-full max-sm:max-w-32"
              value={
                repositoryChanged
                  ? ""
                  : repositoryKind === "application"
                    ? connectionId
                    : repositoryKind
              }
              onChange={(event) => {
                const value = event.currentTarget.value;
                const repo = repositories.data?.find(
                  (item) => item.id === value,
                );
                if (
                  !repo &&
                  value !== "context" &&
                  value !== "primary_application"
                )
                  return;
                void navigate({
                  to: "/$workspaceSlug/delivery",
                  params: { workspaceSlug },
                  search: omitUndefined({
                    prState,
                    repositoryKind:
                      value === "context"
                        ? "context"
                        : repo
                          ? "application"
                          : "primary_application",
                    connectionId: repo?.id,
                    sourceGeneration: repo?.sourceGeneration,
                  }),
                });
              }}
            >
              {repositoryChanged ? (
                <NativeSelectOption value="" disabled>
                  Select a repository
                </NativeSelectOption>
              ) : null}
              <NativeSelectOption value="primary_application">
                Application
              </NativeSelectOption>
              <NativeSelectOption value="context">Context</NativeSelectOption>
              {repositories.data
                ?.filter((repo) => repo.kind === "application")
                .map((repo) => (
                  <NativeSelectOption
                    key={repo.id}
                    value={repo.id}
                    disabled={
                      repositoryChanged &&
                      (repositories.isFetching || repositories.isError)
                    }
                  >
                    {repo.activeRepository?.fullName ??
                      repo.provider?.fullName ??
                      repo.url}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
            {initialPrNumber && canEdit ? (
              <WorkspaceModelPicker
                workspaceId={workspaceId}
                value={selectedModel}
                onChange={setSelectedModel}
                disabled={reviewPrMutation.isPending}
              />
            ) : null}
            {prsQuery.data?.repositoryFullName ||
            prsQuery.data?.repositoryUrl ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Repository actions"
                    />
                  }
                >
                  <MoreHorizontalIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuGroup>
                    {prsQuery.data.repositoryFullName ? (
                      <DropdownMenuItem
                        render={
                          <Link
                            to="/$workspaceSlug/workbench"
                            params={{ workspaceSlug }}
                          />
                        }
                      >
                        <TerminalSquareIcon />
                        Open Workbench
                      </DropdownMenuItem>
                    ) : null}
                    {prsQuery.data?.repositoryUrl ? (
                      <DropdownMenuItem
                        render={
                          <a
                            href={forgePullRequestsUrl(
                              prsQuery.data.repositoryUrl,
                              prsQuery.data.provider,
                            )}
                            target="_blank"
                            rel="noreferrer"
                          />
                        }
                      >
                        <ExternalLinkIcon />
                        {openInForgeLabel(
                          prsQuery.data.provider,
                          "all pull requests",
                        )}
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
          {showStateTabs && (
            <Tabs
              className="basis-full"
              value={prState ?? "all"}
              onValueChange={(value) => {
                void navigate({
                  to: "/$workspaceSlug/delivery",
                  params: { workspaceSlug },
                  search: omitUndefined({
                    ...listSearch,
                    prState: value === "all" ? undefined : value,
                  }),
                });
              }}
            >
              <TabsList
                variant="line"
                aria-label="Pull request state"
                className="max-sm:w-full"
              >
                {["All", "Open", "Merged", "Closed"].map((label) => {
                  const state = label.toLowerCase();
                  const count =
                    state === "all"
                      ? prs.length
                      : prs.filter((pr) => pr.state === state).length;
                  return (
                    <TabsTrigger key={state} value={state}>
                      {label}
                      <Badge variant="secondary" className="max-sm:hidden">
                        {count}
                      </Badge>
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>
          )}
        </header>
        {initialPrNumber &&
        prsQuery.isSuccess &&
        !prsQuery.data.delivery?.unavailable &&
        !prs.some((pr) => pr.number === initialPrNumber) ? (
          <div className="pt-4">
            <p role="status" className="text-sm text-muted-foreground">
              Pull request #{initialPrNumber} is unavailable.
            </p>
          </div>
        ) : null}
        <div className="flex flex-col gap-6 pt-3 sm:pt-5">
          {reviewsQuery.isError ||
          (queueSummary.isError && !initialPrNumber) ? (
            <ErrorAlert
              title="Could not load review history"
              message={(reviewsQuery.error ?? queueSummary.error)!.message}
              onRetry={() => {
                if (reviewsQuery.isError) void reviewsQuery.refetch();
                if (!initialPrNumber && queueSummary.isError)
                  void queueSummary.refetch();
              }}
            />
          ) : null}
          {repositoryChanged && repositories.isError ? (
            <ErrorAlert
              title="Could not load repositories"
              message={repositories.error.message}
              onRetry={() => void refreshRepositories()}
            />
          ) : null}
          {reviewPrMutation.isError &&
          selectedPr &&
          failedReview?.pullRequestNumber === selectedPr.number &&
          failedReview.expectedPullRequestUrl === selectedPr.url &&
          failedReview.repositoryKind === repositoryKind &&
          failedReview.connectionId === source.connectionId &&
          failedReview.sourceGeneration === source.sourceGeneration ? (
            <Alert variant="destructive">
              <AlertTitle>Code review failed</AlertTitle>
              <AlertDescription>
                {reviewPrMutation.error.message}
                {canEdit &&
                reviewPrMutation.error.code === "review_context_not_indexed" &&
                reviewPrMutation.error.requestId &&
                reviewPrMutation.variables.workspaceId === workspaceId &&
                source.connectionId ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const { data } = reviewPrMutation.variables;
                      setReviewingPr(data?.pullRequestNumber ?? null);
                      reviewPrMutation.mutate({
                        workspaceId,
                        data: omitUndefined({
                          ...data,
                          retryRequestId: reviewPrMutation.error.requestId,
                        }),
                      });
                    }}
                  >
                    Retry with original revisions
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {selectedPr ? renderPrRow(selectedPr) : null}
          {historicalDetail && reviewsQuery.isSuccess && (
            <section
              aria-label="Saved review history"
              className="flex flex-col gap-2"
            >
              <h2 className="font-semibold">
                Saved reviews for PR #{initialPrNumber}
              </h2>
              {reviews.length ? (
                reviews.map((review) =>
                  renderReviewBlock(review, undefined, true),
                )
              ) : (
                <p>No saved reviews for this pull request.</p>
              )}
            </section>
          )}
          {!initialPrNumber &&
            prGroups.map(({ story, prs: storyPrs }) => (
              <section key={story.path} className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <BookOpenIcon
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                  <Link
                    to="/$workspaceSlug/artifacts/$"
                    params={{ workspaceSlug, _splat: story.path }}
                    search={{ product: true }}
                    className="text-sm font-semibold text-foreground hover:underline"
                  >
                    {story.title ?? story.path}
                  </Link>
                  {story.status ? (
                    <Badge variant="secondary" className="capitalize">
                      {story.status}
                    </Badge>
                  ) : null}
                </div>
                <div className="divide-y overflow-hidden rounded-lg border bg-card">
                  {storyPrs.map(queueRow)}
                </div>
              </section>
            ))}
          {!initialPrNumber && ungroupedPrs.length > 0 ? (
            <div className="flex flex-col gap-3">
              {prGroups.length > 0 ? (
                <span className="text-xs font-medium text-muted-foreground">
                  Other pull requests
                </span>
              ) : null}
              <div className="divide-y overflow-hidden rounded-lg border bg-card">
                {ungroupedPrs.map(queueRow)}
              </div>
            </div>
          ) : null}
          {prsQuery.isError || prsQuery.data?.delivery?.unavailable ? (
            <ErrorAlert
              title={
                deliveryForgeName
                  ? `Could not load pull requests from ${deliveryForgeName}`
                  : "Could not load pull requests from the git host"
              }
              message={
                prsQuery.error?.message ??
                "Check the repository connection, then retry."
              }
              onRetry={() => void prsQuery.refetch()}
            />
          ) : prsQuery.isPending ? (
            <ListSkeleton label="Loading pull requests" rows={2} />
          ) : !prsQuery.data?.repositoryFullName ? (
            <SourcesRequiredEmpty
              title="No repository to track"
              description={`Pull requests appear here once ${contextRepository ? "a context" : "an application"} repository from a git host is connected.`}
            />
          ) : !initialPrNumber && prs.length === 0 ? (
            <Empty variant="outline">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <GitPullRequestIcon />
                </EmptyMedia>
                <EmptyTitle>No recent pull requests</EmptyTitle>
                <EmptyDescription>
                  {contextRepository
                    ? "Pull requests for document changes appear here for review."
                    : canStartFromStory
                      ? "Open a story to start coding in a Workbench thread."
                      : "Pull requests for this application appear here for review."}
                </EmptyDescription>
              </EmptyHeader>
              {canStartFromStory && (
                <EmptyContent>
                  <Link
                    to="/$workspaceSlug/product"
                    params={{ workspaceSlug }}
                    search={{}}
                    className={buttonVariants({ size: "sm" })}
                  >
                    Go to stories
                  </Link>
                </EmptyContent>
              )}
            </Empty>
          ) : !initialPrNumber && visiblePrs.length === 0 ? (
            <Empty variant="outline">
              <EmptyHeader>
                <EmptyTitle>No recent {prState} pull requests</EmptyTitle>
                <EmptyDescription>
                  <Link
                    to="/$workspaceSlug/delivery"
                    params={{ workspaceSlug }}
                    search={listSearch}
                    className="text-primary hover:underline"
                  >
                    Show all recent pull requests
                  </Link>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}
        </div>
      </section>

      {!initialPrNumber && unattachedReviews.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">
            Other code reviews ({unattachedReviews.length})
          </summary>
          <div className="flex flex-col gap-3 pt-4">
            {unattachedReviews.map((review) => renderReviewBlock(review))}
          </div>
        </details>
      ) : null}
    </div>
  );
}
