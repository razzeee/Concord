import { productSearch } from "@/story-order";
import * as werkli from "@/api/generated/werkli";
import { useAuthoringContext } from "@/authoring-context";
import { RefineDraft } from "@/refine-draft";
import { ProposedEdits } from "@/proposed-edits";
import { LinkedDrafts } from "@/linked-drafts";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  documentFilters,
  authoringOrigin,
  productNavigation,
  documentQuery,
} from "@/lib/artifact-navigation";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  contextDraftPathSchema,
  defaultMarkdownForType,
  documentDirectories,
  artifactStatusSchema,
  artifactTypeSchema,
  type ArtifactRelationshipType,
  type ArtifactStatus,
  type ArtifactType,
  type Capability,
  type ContextDraft,
} from "@werkli/contracts";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CompassIcon,
  FileTextIcon,
  GitBranchIcon,
  LayersIcon,
  ListChecksIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FindGaps } from "@/components/find-gaps";
import { SubmitContextChange } from "@/components/submit-context-change";
import {
  ContextReviewList,
  isUnfinishedDraft,
} from "@/components/context-review-list";
import { LocalEditList } from "@/components/local-edit-list";
import { MarkdownPreview, MarkdownSource } from "@/components/markdown-editor";
import {
  rememberEdit,
  forgetEdit,
  forgetRevertedEdit,
  useSeparateDraft,
  useRecoverySnapshot,
  submissionPending,
  useDocumentRecoveryGuard,
  useDocumentRequestId,
  usePendingSubmission,
  usePendingDraftRecoveries,
  pendingDraftRecoveries,
  discardEdit,
  type LocalContextEdit,
} from "@/lib/local-context-edit";
import { createUuid } from "@/lib/uuid";
import {
  OwnerChips,
  OwnerPicker,
  RelationshipPicker,
  useWorkspaceMembersDirectory,
} from "@/components/document-pickers";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { SourcesRequiredEmpty } from "@/components/sources-required-empty";
import {
  useDocumentReadiness,
  WorkspaceSetupHint,
} from "@/components/workspace-readiness";
import { isAuthoringReadinessError, isNotIndexedError } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  surfaceCard,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import {
  ErrorAlert,
  markdownBody,
  pagePad,
  pageTitle,
  SourceNotice,
  studioContainer,
  WorkspaceShell,
} from "@/lib/page-primitives";
import {
  draftDisplayTitle,
  draftGuidance,
  draftTypeLabel,
} from "@/story-guidance";

const artifactTypes = artifactTypeSchema.options;
const artifactStatuses = artifactStatusSchema.options;

export type DocumentsSearchParams = ReturnType<typeof documentFilters>;

interface DocumentTemplate {
  type: ArtifactType;
  label: string;
  tagline: string;
  icon: typeof LayersIcon;
}

const PRIMARY_TEMPLATES: readonly DocumentTemplate[] = [
  {
    type: "feature",
    label: "Feature",
    tagline: "Product capability grouping stories, requirements, and designs.",
    icon: LayersIcon,
  },
  {
    type: "requirement",
    label: "Requirement",
    tagline: "Canonical business rule or constraint stories must respect.",
    icon: ListChecksIcon,
  },
  {
    type: "decision",
    label: "Decision (ADR)",
    tagline:
      "Architecture or product decision recording context and trade-offs.",
    icon: CompassIcon,
  },
  {
    type: "plan",
    label: "Plan",
    tagline: "Technical rollout, migration, or delivery plan.",
    icon: GitBranchIcon,
  },
];

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function DocumentsPage({
  workspaceId,
  search,
}: {
  workspaceId: string;
  search: DocumentsSearchParams;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { ownerLabel } = useWorkspaceMembersDirectory(workspaceId);
  const {
    workspace,
    ready: canStartDocument,
    checking,
    failed,
    retry,
    canCreateDraft,
    canEditDrafts,
  } = useDocumentReadiness(workspaceId);
  const session = werkli.useGetApiSession();
  const pendingRecoveries = usePendingDraftRecoveries(
    workspaceId,
    session.data?.user.email,
  );
  const [abandoningDraftId, setAbandoningDraftId] = useState<string | null>(
    null,
  );
  const [pendingAbandonDraft, setPendingAbandonDraft] =
    useState<ContextDraft | null>(null);
  const artifacts = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    documentQuery(search),
    {
      query: {
        refetchInterval: (query) =>
          isNotIndexedError(query.state.error) ||
          (query.state.data && query.state.data.indexStatus !== "current")
            ? 15_000
            : false,
      },
    },
  );

  const showSetupHint = canCreateDraft && !checking && !canStartDocument;
  const drafts = werkli.useGetApiWorkspacesWorkspaceIdDrafts(
    workspaceId,
    undefined,
    {
      query: {
        enabled: canEditDrafts,
        refetchInterval: search.tab === "reviews" ? 5000 : false,
      },
    },
  );
  const abandonDraft =
    werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdAbandon({
      mutation: {
        onSuccess: async () => {
          toast({ title: "Draft abandoned" });
          await queryClient.invalidateQueries({
            queryKey:
              werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
          });
        },
        onSettled: () => setAbandoningDraftId(null),
      },
    });

  const nonStoryDrafts = (drafts.data?.drafts ?? []).filter(
    (d) => d.artifact.type !== "story",
  );
  const activeDrafts = nonStoryDrafts.filter(isUnfinishedDraft);
  const abandonedDrafts = nonStoryDrafts.filter(
    (d) => d.status === "abandoned",
  );
  const activeTab = canEditDrafts ? (search.tab ?? "published") : "published";
  const activeTypeTab = search.type.length === 1 ? search.type[0]! : "all";
  const hasFilters = Boolean(
    search.q ||
    search.type.length ||
    search.status.length ||
    search.owner.length ||
    search.capability.length,
  );

  const navigation =
    hasFilters || activeTab !== "published" ? { documents: search } : {};
  const updateSearch = (patch: Partial<DocumentsSearchParams>) => {
    const next = { ...search, ...patch };
    if (next.tab === "published") delete next.tab;
    void navigate({
      to: "/$workspaceSlug/artifacts",
      params: { workspaceSlug },
      search: next,
    });
  };

  return (
    <WorkspaceShell workspace={workspace} active="artifacts">
      <section className={`${pagePad} ${studioContainer} flex flex-col gap-6`}>
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border/80 pb-5">
          <div className="min-w-0 flex flex-col gap-1">
            <div className="flex items-center gap-2.5">
              <h1 className={pageTitle}>Documents</h1>
              {artifacts.data ? (
                <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                  {artifacts.data.artifacts.length}
                </span>
              ) : null}
            </div>
            <p className="max-w-[64ch] text-sm text-muted-foreground">
              Features, requirements, architecture decisions, and plans stored
              as versioned Markdown in Git.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canStartDocument ? (
              <Button
                size="default"
                render={
                  <Link
                    to="/$workspaceSlug/drafts/new"
                    search={navigation}
                    params={{ workspaceSlug }}
                  />
                }
              >
                <PlusIcon data-icon="inline-start" />
                New document
              </Button>
            ) : null}
            {activeTab === "published" && artifacts.data && (
              <FindGaps
                workspaceId={workspaceId}
                documents={artifacts.data.artifacts}
              />
            )}
          </div>
        </header>
        {showSetupHint ? (
          <WorkspaceSetupHint
            workspaceId={workspaceId}
            missing={failed ? "check-failed" : "document-context"}
            onRetry={() => {
              retry();
              void artifacts.refetch();
            }}
          />
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-4">
          <Tabs
            value={activeTab}
            onValueChange={(value) => value && updateSearch({ tab: value })}
          >
            <TabsList>
              <TabsTrigger value="published">
                Published{" "}
                {artifacts.data ? (
                  <Badge
                    variant="secondary"
                    className="ml-1.5 h-4 px-1.5 text-3xs tabular-nums"
                  >
                    {artifacts.data.artifacts.length}
                  </Badge>
                ) : null}
              </TabsTrigger>
              {canEditDrafts ? (
                <TabsTrigger value="drafts">
                  Drafts{" "}
                  {activeDrafts.length > 0 ? (
                    <Badge
                      variant="default"
                      className="ml-1.5 h-4 px-1.5 text-3xs tabular-nums"
                    >
                      {activeDrafts.length}
                    </Badge>
                  ) : null}
                </TabsTrigger>
              ) : null}
              {canEditDrafts && (
                <TabsTrigger value="reviews">In review</TabsTrigger>
              )}
            </TabsList>
          </Tabs>
        </div>

        {canEditDrafts && session.data && (
          <LocalEditList
            actions={workspace?.actions ?? []}
            workspaceId={workspaceId}
            workspaceSlug={workspaceSlug}
            user={session.data.user.email}
            stories={false}
            documents={search}
          />
        )}
        {activeTab === "reviews" ? (
          <ContextReviewList
            workspaceSlug={workspaceSlug}
            query={drafts}
            drafts={nonStoryDrafts}
            search={navigation}
          />
        ) : activeTab === "published" ? (
          <>
            <div className="flex min-w-0 flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <div className="min-w-0 max-w-full overflow-x-auto [scrollbar-width:none]">
                <Tabs
                  value={activeTypeTab}
                  onValueChange={(val) =>
                    updateSearch({
                      type: val === "all" ? [] : [val as ArtifactType],
                    })
                  }
                >
                  <TabsList>
                    <TabsTrigger value="all">All</TabsTrigger>
                    <TabsTrigger value="feature">Features</TabsTrigger>
                    <TabsTrigger value="requirement">Requirements</TabsTrigger>
                    <TabsTrigger value="decision">Decisions</TabsTrigger>
                    <TabsTrigger value="plan">Plans</TabsTrigger>
                    <TabsTrigger value="story">Stories</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <form
                aria-label="Search documents"
                className="w-full xl:w-auto xl:min-w-[420px]"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  const rawStatus = String(data.get("status") ?? "");
                  updateSearch({
                    q: String(data.get("q") ?? "").trim(),
                    status:
                      rawStatus &&
                      artifactStatuses.includes(rawStatus as ArtifactStatus)
                        ? [rawStatus as ArtifactStatus]
                        : [],
                  });
                }}
              >
                <div
                  key={`${search.q}:${search.status.join(",")}`}
                  className="flex flex-wrap items-center gap-2"
                >
                  <InputGroup className="min-w-52 flex-1 bg-card/60">
                    <InputGroupAddon align="inline-start">
                      <SearchIcon />
                    </InputGroupAddon>
                    <InputGroupInput
                      id="artifact-search"
                      name="q"
                      type="search"
                      aria-label="Search documents"
                      defaultValue={search.q}
                      maxLength={200}
                      placeholder="Search title, path, owner, or content..."
                    />
                  </InputGroup>
                  <NativeSelect
                    name="status"
                    aria-label="Status"
                    defaultValue={search.status[0] ?? ""}
                    className="w-36"
                  >
                    <NativeSelectOption value="">
                      All statuses
                    </NativeSelectOption>
                    {artifactStatuses.map((status) => (
                      <NativeSelectOption key={status} value={status}>
                        {status}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button type="submit" size="sm" variant="secondary">
                    Apply
                  </Button>
                  {hasFilters ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        updateSearch({
                          q: "",
                          type: [],
                          status: [],
                          owner: [],
                          capability: [],
                        })
                      }
                    >
                      <XIcon data-icon="inline-start" />
                      Clear
                    </Button>
                  ) : null}
                </div>
              </form>
            </div>

            {search.owner.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>Filtered by owner:</span>
                {search.owner.map((owner) => (
                  <Badge key={owner} variant="secondary" className="gap-1">
                    {ownerLabel(owner)}
                    <button
                      type="button"
                      onClick={() =>
                        updateSearch({
                          owner: search.owner.filter((o) => o !== owner),
                        })
                      }
                    >
                      <XIcon className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}

            {artifacts.isError ? (
              isNotIndexedError(artifacts.error) ? (
                !showSetupHint && (
                  <SourcesRequiredEmpty
                    title="No documents yet"
                    description="Documents appear here once the context repository is connected and indexed."
                  />
                )
              ) : (
                <ErrorAlert
                  title="Could not load documents"
                  message={artifacts.error.message}
                />
              )
            ) : null}

            {artifacts.data ? (
              <>
                <SourceNotice
                  sourceStatus={artifacts.data.sourceStatus}
                  errorCode={artifacts.data.sourceErrorCode}
                  indexedRevision={artifacts.data.indexedRevision}
                  sourceRevision={artifacts.data.sourceRevision}
                  indexStatus={artifacts.data.indexStatus}
                />
                <Card variant="surface">
                  <CardContent className="p-0">
                    {artifacts.data.artifacts.length > 0 ? (
                      <ul className="divide-y divide-border/70">
                        {artifacts.data.artifacts.map((artifact) => (
                          <li key={artifact.path}>
                            <Link
                              to="/$workspaceSlug/artifacts/$"
                              search={{ documents: search }}
                              params={{ workspaceSlug, _splat: artifact.path }}
                              className="grid grid-cols-1 items-center gap-3 px-5 py-4 no-underline transition-colors hover:bg-muted/35 sm:grid-cols-[minmax(0,1fr)_auto]"
                            >
                              <div className="min-w-0 flex flex-col gap-1.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                  <span className="truncate text-body font-medium text-foreground">
                                    {artifact.title ??
                                      artifact.path.split("/").at(-1)}
                                  </span>
                                  {artifact.type ? (
                                    <Badge
                                      variant="outline"
                                      className="capitalize text-3xs"
                                    >
                                      {artifact.type.replaceAll("-", " ")}
                                    </Badge>
                                  ) : null}
                                </div>
                                <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
                                  <code className="truncate font-mono text-2xs">
                                    {artifact.path}
                                  </code>
                                  <OwnerChips
                                    workspaceId={workspaceId}
                                    owners={artifact.owners}
                                    onSelectOwner={(email) =>
                                      updateSearch({ owner: [email] })
                                    }
                                  />
                                </div>
                              </div>
                              <div className="flex items-center gap-2 text-xs text-muted-foreground sm:justify-end">
                                <Badge
                                  variant={
                                    artifact.authoritative
                                      ? "secondary"
                                      : "destructive"
                                  }
                                  className="capitalize"
                                >
                                  {artifact.authoritative
                                    ? (artifact.status ?? "active")
                                    : `${artifact.errors.length} error${artifact.errors.length === 1 ? "" : "s"}`}
                                </Badge>
                              </div>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <Empty className="border-0 py-14">
                        <EmptyHeader>
                          <EmptyTitle variant="section">
                            No documents match
                          </EmptyTitle>
                          <EmptyDescription>
                            {hasFilters
                              ? "Try clearing your filters."
                              : canStartDocument
                                ? "Create your first document."
                                : "This workspace has no published documents."}
                          </EmptyDescription>
                        </EmptyHeader>
                        {canStartDocument ? (
                          <Button
                            size="sm"
                            render={
                              <Link
                                to="/$workspaceSlug/drafts/new"
                                search={navigation}
                                params={{ workspaceSlug }}
                              />
                            }
                          >
                            <PlusIcon data-icon="inline-start" />
                            New document
                          </Button>
                        ) : null}
                      </Empty>
                    )}
                  </CardContent>
                </Card>
              </>
            ) : null}
          </>
        ) : (
          <div id="drafts" className="flex flex-col gap-5">
            {abandonDraft.error ? (
              <ErrorAlert message={abandonDraft.error.message} />
            ) : null}
            {drafts.isPending ? (
              <p role="status" className="text-sm text-muted-foreground">
                Loading drafts...
              </p>
            ) : drafts.error ? (
              <div className="flex flex-col gap-3">
                <ErrorAlert message={drafts.error.message} />
                <Button
                  variant="outline"
                  size="sm"
                  className="w-fit"
                  onClick={() => void drafts.refetch()}
                >
                  Retry
                </Button>
              </div>
            ) : (
              <>
                {activeDrafts.length > 0 ? (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {activeDrafts.map((draft) => {
                      const canAbandon =
                        draft.status !== "publishing" &&
                        draft.status !== "published";
                      return (
                        <Card key={draft.id}>
                          <CardHeader className="pb-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex flex-col gap-1">
                                <CardTitle className="text-base font-semibold">
                                  <Link
                                    to="/$workspaceSlug/drafts/$draftNumber"
                                    params={{
                                      workspaceSlug,
                                      draftNumber: String(draft.number),
                                    }}
                                    search={navigation}
                                    className="no-underline hover:text-primary"
                                  >
                                    {draftDisplayTitle(draft)}
                                  </Link>
                                </CardTitle>
                                <code className="block truncate font-mono text-2xs text-muted-foreground">
                                  {draft.path}
                                </code>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <Badge
                                  variant="outline"
                                  className="capitalize text-3xs"
                                >
                                  {draftTypeLabel(draft)}
                                </Badge>
                                <Badge
                                  variant={
                                    draft.status === "conflicted" ||
                                    draft.status === "stale"
                                      ? "destructive"
                                      : "secondary"
                                  }
                                  className="capitalize"
                                >
                                  {draft.status}
                                </Badge>
                              </div>
                            </div>
                            <CardDescription>
                              {draftGuidance(draft)}{" "}
                              {draft.savedBy &&
                                `Last saved by ${draft.savedBy}.`}
                            </CardDescription>
                          </CardHeader>
                          <CardFooter className="flex items-center justify-between gap-2 border-t pt-3">
                            <Link
                              to="/$workspaceSlug/drafts/$draftNumber"
                              params={{
                                workspaceSlug,
                                draftNumber: String(draft.number),
                              }}
                              search={navigation}
                              className={buttonVariants({
                                size: "sm",
                                variant: "outline",
                              })}
                            >
                              Resume draft
                            </Link>
                            {canAbandon ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={
                                  abandonDraft.isPending ||
                                  pendingRecoveries.has(draft.id)
                                }
                                onClick={() => setPendingAbandonDraft(draft)}
                              >
                                {abandoningDraftId === draft.id
                                  ? "Abandoning..."
                                  : "Abandon"}
                              </Button>
                            ) : null}
                          </CardFooter>
                        </Card>
                      );
                    })}
                  </div>
                ) : (
                  <Empty variant="outline">
                    <EmptyHeader>
                      <EmptyTitle>No active drafts</EmptyTitle>
                      {canStartDocument && (
                        <EmptyDescription>
                          Create a new document or open a published document to
                          draft an update.
                        </EmptyDescription>
                      )}
                    </EmptyHeader>
                    {canStartDocument && (
                      <Button
                        size="sm"
                        render={
                          <Link
                            to="/$workspaceSlug/drafts/new"
                            search={navigation}
                            params={{ workspaceSlug }}
                          />
                        }
                      >
                        <PlusIcon data-icon="inline-start" />
                        New document
                      </Button>
                    )}
                  </Empty>
                )}

                {abandonedDrafts.length > 0 ? (
                  <details className="group rounded-lg bg-card text-sm">
                    <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-3 font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                      <ChevronRightIcon
                        aria-hidden="true"
                        className="size-4 text-muted-foreground group-open:rotate-90 motion-safe:transition-transform"
                      />
                      Abandoned drafts ({abandonedDrafts.length})
                    </summary>
                    <p className="px-4 pb-2 text-muted-foreground">
                      Open a draft to review the saved changes or reopen them in
                      a new draft.
                    </p>
                    <ul className="px-2 pb-2">
                      {abandonedDrafts.map((draft) => (
                        <li key={draft.id}>
                          <Link
                            className="flex items-center gap-3 rounded-md px-2 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                            to="/$workspaceSlug/drafts/$draftNumber"
                            params={{
                              workspaceSlug,
                              draftNumber: String(draft.number),
                            }}
                            search={navigation}
                          >
                            <span className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
                              <span className="font-semibold">
                                {draftDisplayTitle(draft)}
                              </span>
                              <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                <span className="first-letter:uppercase">
                                  {draftTypeLabel(draft)} #{draft.number}
                                </span>
                                {draft.savedBy && (
                                  <span>Last saved by {draft.savedBy}</span>
                                )}
                                <time dateTime={draft.updatedAt}>
                                  Updated{" "}
                                  {new Date(draft.updatedAt).toLocaleDateString(
                                    undefined,
                                    { dateStyle: "medium" },
                                  )}
                                </time>
                              </span>
                            </span>
                            <span className="flex items-center gap-1 font-medium text-primary">
                              View
                              <ChevronRightIcon
                                aria-hidden="true"
                                className="size-4"
                              />
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </>
            )}
          </div>
        )}
      </section>
      <ConfirmDialog
        open={pendingAbandonDraft !== null}
        onOpenChange={(open) => {
          if (!open) setPendingAbandonDraft(null);
        }}
        title="Abandon draft?"
        description={
          pendingAbandonDraft?.status === "reviewing"
            ? `Abandon "${draftDisplayTitle(pendingAbandonDraft)}"? This draft is currently in review. Closing it does not merge or change Git, and saved content stays in history.`
            : pendingAbandonDraft
              ? `Abandon "${draftDisplayTitle(pendingAbandonDraft)}"? Nothing will be published, and saved content stays in history so it can be reopened later.`
              : ""
        }
        confirmLabel="Abandon draft"
        pending={abandonDraft.isPending}
        onConfirm={() => {
          if (!pendingAbandonDraft) return;
          const id = pendingAbandonDraft.id;
          setPendingAbandonDraft(null);
          if (
            pendingDraftRecoveries(workspaceId, session.data?.user.email).has(
              id,
            )
          ) {
            toast({
              title: "Check submission status before abandoning this draft.",
            });
            return;
          }
          setAbandoningDraftId(id);
          abandonDraft.mutate({ workspaceId, draftId: id });
        }}
      />
    </WorkspaceShell>
  );
}

export function NewDocumentDraftPage({
  workspaceId,
  initial,
  initialSnapshot,
  recoveryId,
  continuingEdit,
  onResume,
}: {
  workspaceId: string;
  initial?: LocalContextEdit;
  initialSnapshot?: string | undefined;
  recoveryId?: string;
  continuingEdit?: boolean;
  onResume?: () => void;
}) {
  const [initialRequestId, setRequestId] = useState(
    () => initial?.requestId ?? createUuid(),
  );
  const [storageId, setStorageId] = useState(recoveryId ?? initialRequestId);
  const repositories =
    werkli.useGetApiWorkspacesWorkspaceIdRepositories(workspaceId);
  const navigate = useNavigate();
  const navigation = useLocation({
    select: (location) => productNavigation(location.search),
    structuralSharing: true,
  });
  const queryClient = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const origin = authoringOrigin(navigation, false);
  const destination =
    origin === "product"
      ? {
          to: "/$workspaceSlug/product" as const,
          search: productSearch(navigation),
        }
      : {
          to: "/$workspaceSlug/artifacts" as const,
          search: navigation.documents ?? documentFilters(),
        };
  const { workspace, ready, checking, failed, retry, canCreateDraft } =
    useDocumentReadiness(workspaceId);
  const { currentUserId, currentUserEmail } =
    useWorkspaceMembersDirectory(workspaceId);

  const allowedTypes = artifactTypes.filter(
    (type) =>
      type !== "story" &&
      workspace?.actions.includes(
        `${documentDirectories[type].capability}.use`,
      ),
  );
  const [selectedType, setDocType] = useState<ArtifactType>(
    initial?.artifact.type ?? "feature",
  );
  const templates = PRIMARY_TEMPLATES.filter((template) =>
    allowedTypes.includes(template.type),
  );
  const docType = allowedTypes.includes(selectedType)
    ? selectedType
    : (allowedTypes[0] ?? "feature");
  const [title, setTitle] = useState(initial?.artifact.title ?? "");
  const [status, setStatus] = useState<ArtifactStatus>(
    initial?.artifact.status ?? "proposed",
  );
  const [selectedOwners, setOwners] = useState<string[]>();
  const owners = useMemo(
    () =>
      selectedOwners ??
      initial?.artifact.owners ??
      (currentUserId ? [currentUserId] : []),
    [selectedOwners, initial?.artifact.owners, currentUserId],
  );
  const [relationships, setRelationships] = useState<
    Array<{ type: ArtifactRelationshipType; target: string }>
  >(initial?.artifact.relationships ?? []);
  const [editedMarkdown, setMarkdown] = useState<string | undefined>(
    initial?.artifact.markdown,
  );
  const markdown = editedMarkdown ?? defaultMarkdownForType(docType);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customId, setCustomId] = useState(
    initial?.customId ?? initial?.artifact.id ?? "",
  );
  const [customPath, setCustomPath] = useState(
    initial?.customPath ?? initial?.path ?? "",
  );
  const [customCapabilities, setCustomCapabilities] = useState(
    initial?.customCapabilities ??
      initial?.artifact.capabilities.join(", ") ??
      "",
  );

  const derivedSlug = slugify(title) || "untitled";
  const effectiveId = customId.trim() || `${docType}-${derivedSlug}`;
  const defaults = documentDirectories[docType];
  const effectivePath =
    customPath.trim() || `${defaults.folder}/${derivedSlug}.md`;
  const defaultCapability = workspace?.capabilities.includes(
    defaults.capability,
  )
    ? defaults.capability
    : "core";
  const effectiveCapabilities = useMemo<Capability[]>(
    () =>
      customCapabilities.trim()
        ? (customCapabilities
            .split(",")
            .map((c) => c.trim())
            .filter(Boolean) as Capability[])
        : [defaultCapability],
    [customCapabilities, defaultCapability],
  );

  const validPath =
    contextDraftPathSchema.safeParse(effectivePath).success &&
    effectivePath.startsWith(`${defaults.folder}/`);
  const artifact = useMemo(
    () => ({
      id: effectiveId,
      type: docType,
      title: title.trim(),
      status,
      owners,
      capabilities: effectiveCapabilities,
      relationships,
      markdown,
    }),
    [
      effectiveId,
      docType,
      title,
      status,
      owners,
      effectiveCapabilities,
      relationships,
      markdown,
    ],
  );
  const [pinnedRevision, setPinnedRevision] = useState(initial?.baseRevision);
  const baseRevision =
    pinnedRevision ??
    repositories.data?.find((repo) => repo.kind === "context")?.revision ??
    "";
  const lastSnapshot = useRecoverySnapshot(
    initialSnapshot,
    currentUserEmail && initial
      ? submissionPending(workspaceId, currentUserEmail, initial.requestId)
      : null,
  );
  const requestId = useDocumentRequestId(
    { workspaceId, user: currentUserEmail, id: storageId, lastSnapshot },
    initialRequestId,
  );
  const pendingSubmission = usePendingSubmission(
    workspaceId,
    currentUserEmail,
    requestId,
  );
  const [sourceInfo, setSourceInfo] = useState({
    assistance: initial?.assistance,
    requestId: initial?.assistanceRequestId ?? requestId,
  });
  const { assistance } = sourceInfo;
  useDocumentRecoveryGuard({
    workspaceId,
    user: currentUserEmail,
    id: storageId,
    lastSnapshot,
  });
  const { separateRequestId, handleConflict, recoveryExists, resetConflict } =
    useSeparateDraft(
      { workspaceId, user: currentUserEmail, id: storageId, lastSnapshot },
      initial?.separateRequestId,
    );
  const saveRequestId = separateRequestId ?? requestId;
  const matchingSources = sourceInfo.requestId === saveRequestId;
  function applySuggestion(
    field: string,
    value: string,
    source: LocalContextEdit["assistance"],
    sourceRequestId?: string,
  ) {
    markEdited();
    setSourceInfo({
      assistance: source,
      requestId: sourceRequestId ?? saveRequestId,
    });
    if (field === "title") setTitle(value);
    else setMarkdown(value);
  }
  function setAssistance(assistance: LocalContextEdit["assistance"]) {
    setSourceInfo({ assistance, requestId: saveRequestId });
  }
  const [touched, setTouched] = useState(false);
  const defaultType = allowedTypes.includes("feature")
    ? "feature"
    : (allowedTypes[0] ?? "feature");
  const dirty = !touched
    ? Boolean(initial)
    : Boolean(
        title.trim() ||
        docType !== defaultType ||
        status !== "proposed" ||
        owners.length !== 1 ||
        owners[0] !== currentUserId ||
        relationships.length ||
        markdown !== defaultMarkdownForType(defaultType) ||
        customId ||
        customPath ||
        customCapabilities ||
        assistance,
      );
  const context = useAuthoringContext(workspaceId, docType, baseRevision);
  const [suggestion, setSuggestion] = useState<{
    result: Awaited<
      ReturnType<typeof werkli.postApiWorkspacesWorkspaceIdChangesDraftDocument>
    >;
    title: string;
    editedMarkdown: string | undefined;
    previous: typeof sourceInfo;
  }>();
  const active = useRef<AbortController | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => () => active.current?.abort(), []);

  function cancelDrafting() {
    active.current?.abort();
    active.current = null;
    setDrafting(false);
  }
  function selectType(type: ArtifactType) {
    if (type === docType) return;
    markEdited();
    setDocType(type);
    context.reset();
    setAssistance(undefined);
    setSuggestion(undefined);
    setNotice("");
  }
  function markEdited() {
    if (create.isError) create.reset();
    if (active.current) {
      cancelDrafting();
      setNotice("Your notes changed. Draft again to include your edits.");
    }
    if (baseRevision && !pinnedRevision) setPinnedRevision(baseRevision);
    setTouched(true);
  }
  async function draftDocument() {
    if (active.current || docType === "story") return;
    const controller = new AbortController();
    active.current = controller;
    setDrafting(true);
    setNotice("");
    try {
      const result =
        await werkli.postApiWorkspacesWorkspaceIdChangesDraftDocument(
          workspaceId,
          {
            requestId: saveRequestId,
            baseRevision,
            type: docType,
            title,
            markdown,
            references: context.references,
          },
          { signal: controller.signal },
        );
      if (controller.signal.aborted) return;
      active.current = null;
      markEdited();
      setSuggestion({ result, title, editedMarkdown, previous: sourceInfo });
      setAssistance(result.assistance);
      context.showMatches(result.related);
      setTitle(result.title);
      setMarkdown(result.markdown);
    } catch {
      if (!controller.signal.aborted)
        setNotice(
          "AI could not draft this document. Try again or keep writing.",
        );
    } finally {
      if (!controller.signal.aborted) cancelDrafting();
    }
  }
  if (touched && !dirty && separateRequestId) {
    setRequestId(createUuid());
    resetConflict();
  }
  const recoveryIdentity = useEffectEvent(() => ({
    requestId,
    separateRequestId,
    assistanceRequestId:
      assistance && sourceInfo.requestId !== requestId
        ? sourceInfo.requestId
        : undefined,
  }));
  useEffect(() => {
    if (!currentUserEmail || !baseRevision || !touched) return;
    if (!dirty) {
      forgetRevertedEdit(
        {
          workspaceId,
          user: currentUserEmail,
          id: storageId,
          lastSnapshot,
          requestId: recoveryIdentity().requestId,
        },
        (replaced) => {
          const next = replaced ? createUuid() : storageId;
          if (replaced) {
            setStorageId(next);
            setRequestId(next);
          }
          if (initial && recoveryId) {
            void navigate({
              to: "/$workspaceSlug/changes/$editId",
              params: { workspaceSlug, editId: next },
              search: { ...navigation, restore: true, newDocument: true },
              state: (previous) => ({
                ...previous,
                editorSessionId: previous.editorSessionId ?? recoveryId,
              }),
              replace: true,
              resetScroll: false,
            });
          }
        },
      );
      return;
    }
    rememberEdit(
      workspaceId,
      currentUserEmail,
      {
        ...recoveryIdentity(),
        path: effectivePath,
        baseRevision,
        existing: false,
        assistance,
        artifact: {
          ...artifact,
          capabilities: effectiveCapabilities.filter((c) =>
            ["core", "product", "design", "delivery"].includes(c),
          ),
        },
        customCapabilities,
        customId,
        customPath,
      },
      storageId,
      { lastSnapshot, origin },
    );
  }, [
    workspaceId,
    currentUserEmail,
    storageId,
    recoveryId,
    effectivePath,
    baseRevision,
    touched,
    workspaceSlug,
    navigate,
    navigation,
    origin,
    dirty,
    initial,
    sourceInfo.requestId,
    assistance,
    artifact,
    customCapabilities,
    customId,
    customPath,
  ]);

  const create = werkli.usePostApiWorkspacesWorkspaceIdDrafts({
    mutation: {
      onMutate: recoveryExists,
      onError: (error, variables, hadRecovery) => {
        handleConflict(error.code, variables.data, hadRecovery);
        context.onSaveError(error, artifact);
        if (isAuthoringReadinessError(error)) {
          toast({ title: error.message });
          retry();
        }
      },
      onSuccess: async (draft) => {
        if (currentUserEmail)
          forgetEdit(workspaceId, currentUserEmail, storageId, lastSnapshot);
        await queryClient.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
        });
        await navigate({
          to: "/$workspaceSlug/drafts/$draftNumber",
          search: navigation,
          params: { workspaceSlug, draftNumber: String(draft.number) },
        });
      },
    },
  });

  const saveDisabled =
    pendingSubmission ||
    !validPath ||
    !canCreateDraft ||
    create.isPending ||
    context.blocked ||
    Boolean(separateRequestId && !dirty);
  return (
    <WorkspaceShell workspace={workspace} active={origin} title="New document">
      <section
        className={`${pagePad} mx-auto w-full max-w-4xl flex flex-col gap-7`}
      >
        <nav
          aria-label="Breadcrumb"
          className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          <Link
            {...destination}
            params={{ workspaceSlug }}

            className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
          >
            <ArrowLeftIcon className="size-3.5" />
            {origin === "product" ? "All stories" : "All documents"}
          </Link>
          <ChevronRightIcon className="size-3 opacity-50" aria-hidden="true" />
          <span className="text-foreground/80">New document</span>
        </nav>

        <header className="flex flex-col gap-1.5 border-b border-border/80 pb-5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className={pageTitle}>New document</h1>
            {dirty && (
              <span
                role="status"
                className="text-sm font-medium text-warning motion-safe:animate-in motion-safe:fade-in"
              >
                {initial && !touched && !continuingEdit
                  ? pendingSubmission
                    ? "Restored submission"
                    : "Restored unsaved edits"
                  : "Unsaved edits"}
              </span>
            )}
          </div>
          {ready && canCreateDraft && (
            <p className="max-w-[68ch] text-sm text-muted-foreground">
              Werkli generates the Git file path and document ID from the title.
            </p>
          )}
        </header>

        {workspace && !canCreateDraft ? (
          <Alert>
            <AlertTitle>
              {workspace.archivedAt
                ? "Workspace is archived"
                : "Read-only access"}
            </AlertTitle>
            <AlertDescription>
              {workspace.archivedAt
                ? "Restore this workspace in Settings before creating new document drafts."
                : "Your workspace role or enabled capabilities do not allow creating document drafts."}
            </AlertDescription>
          </Alert>
        ) : checking ? (
          <p role="status">Checking the context repository...</p>
        ) : !ready ? (
          <WorkspaceSetupHint
            workspaceId={workspaceId}
            missing={failed ? "check-failed" : "document-context"}
            preserveTask
            onRetry={retry}
          />
        ) : (
          <>
            <div className="flex flex-col gap-3" inert={create.isPending}>
              {templates.length > 0 && (
                <>
                  <p className="text-xs font-medium text-muted-foreground">
                    Choose a document type
                  </p>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    {templates.map((tpl) => {
                      const Icon = tpl.icon;
                      const active = docType === tpl.type;
                      return (
                        <button
                          key={tpl.type}
                          type="button"
                          onClick={() => selectType(tpl.type)}
                          className={`flex flex-col items-start gap-1.5 rounded-lg border p-3.5 text-left transition-colors ${
                            active
                              ? "border-primary bg-primary/8 ring-1 ring-primary/30"
                              : `${surfaceCard} hover:bg-muted/40`
                          }`}
                        >
                          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                            <Icon className="size-4 text-primary" />
                            <span>{tpl.label}</span>
                          </div>
                          <p className="text-xs leading-snug text-muted-foreground">
                            {tpl.tagline}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <label htmlFor="document-type">
                  {templates.length ? "Other document type" : "Document type"}
                </label>
                <NativeSelect
                  id="document-type"
                  value={docType}
                  onChange={(e) => selectType(e.target.value as ArtifactType)}
                  className="h-8 w-48 text-xs"
                >
                  {allowedTypes.map((type) => (
                    <NativeSelectOption key={type} value={type}>
                      {type.replaceAll("-", " ")}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {workspace?.actions.includes("product.use") && (
                  <Link
                    to="/$workspaceSlug/product"
                    params={{ workspaceSlug }}
                    search={{}}
                    className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    <BookOpenIcon className="size-3.5" />
                    Writing a user story? Use Stories
                  </Link>
                )}
              </div>
            </div>

            <form
              inert={create.isPending}
              noValidate
              onChange={markEdited}
              className={`flex flex-col gap-5 rounded-xl border ${surfaceCard} p-5 sm:p-7`}
              onSubmit={(event) => {
                event.preventDefault();
                if (saveDisabled) return;
                cancelDrafting();
                create.mutate({
                  workspaceId,
                  data: {
                    path: effectivePath,
                    baseRevision,
                    requestId: saveRequestId,
                    ...(matchingSources && assistance && { assistance }),
                    ...(context.confirmedRelated && {
                      confirmedRelated: context.confirmedRelated,
                    }),
                    artifact,
                  },
                });
              }}
            >
              <FieldGroup>
                <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
                  <Field>
                    <FieldLabel htmlFor="new-doc-title">Title</FieldLabel>
                    <Input
                      id="new-doc-title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder={`e.g. ${docType === "decision" ? "Use local volume for command artifacts" : docType === "requirement" ? "Passwords must be at least 12 characters" : "Checkout flow"}`}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-doc-status">Status</FieldLabel>
                    <NativeSelect
                      id="new-doc-status"
                      value={status}
                      onChange={(e) =>
                        setStatus(e.target.value as ArtifactStatus)
                      }
                    >
                      {artifactStatuses.map((s) => (
                        <NativeSelectOption key={s} value={s}>
                          {s}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                </FieldGroup>

                <Field>
                  <FieldLabel htmlFor="new-doc-owners">Owners</FieldLabel>
                  <OwnerPicker
                    workspaceId={workspaceId}
                    value={owners}
                    onChange={(next) => {
                      markEdited();
                      setOwners(next);
                    }}
                    id="new-doc-owners"
                  />
                </Field>

                <Field>
                  <FieldLabel>Relationships (optional)</FieldLabel>
                  <RelationshipPicker
                    workspaceId={workspaceId}
                    value={relationships}
                    onChange={(next) => {
                      markEdited();
                      setRelationships(next);
                    }}
                  />
                </Field>

                {workspace?.aiValidationEnabled && (
                  <div className="flex flex-col gap-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={
                          !drafting &&
                          (create.isPending ||
                            !baseRevision ||
                            (!title.trim() &&
                              (!markdown.trim() ||
                                markdown === defaultMarkdownForType(docType))))
                        }
                        onClick={
                          drafting ? cancelDrafting : () => void draftDocument()
                        }
                      >
                        {drafting ? "Cancel drafting" : "Draft with AI"}
                      </Button>
                      {context.picker(drafting)}
                      {suggestion &&
                        !drafting &&
                        title === suggestion.result.title &&
                        markdown === suggestion.result.markdown && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setTitle(suggestion.title);
                              setMarkdown(suggestion.editedMarkdown);
                              setSourceInfo(suggestion.previous);
                              context.showMatches();
                              setSuggestion(undefined);
                              setNotice("Notes restored.");
                            }}
                          >
                            Undo
                          </Button>
                        )}
                      <span role="status" className="text-muted-foreground">
                        {drafting
                          ? "Drafting…"
                          : notice ||
                            (!suggestion &&
                              "Use the title or content as notes.")}
                      </span>
                    </div>
                    {suggestion && (
                      <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3 wrap-anywhere motion-safe:animate-in motion-safe:fade-in">
                        <RefineDraft
                          key={`refine-${suggestion.result.assistance.runId}`}
                          artifact={artifact}
                          workspaceId={workspaceId}
                          result={suggestion.result}
                          assistance={assistance}
                          assistanceRequestId={sourceInfo.requestId}
                          request={{
                            requestId: saveRequestId,
                            type: docType,
                            baseRevision,
                            references: context.references,
                            fields: { title, markdown },
                          }}
                          disabled={drafting || create.isPending}
                          apply={applySuggestion}
                        />
                        {!!suggestion.result.breakdown?.length && (
                          <LinkedDrafts
                            key={suggestion.result.assistance.runId}
                            workspaceId={workspaceId}
                            proposals={suggestion.result.breakdown}
                            assistance={suggestion.result.assistance}
                            owners={owners}
                          />
                        )}
                      </div>
                    )}
                    {context.panel}
                    <ProposedEdits
                      key={docType}
                      previousSource={sourceInfo}
                      workspaceId={workspaceId}
                      type={docType}
                      requestId={saveRequestId}
                      baseRevision={baseRevision}
                      references={context.references}
                      fields={{ title, markdown }}
                      inputs={{
                        "new-doc-title": "title",
                        "new-doc-markdown": "markdown",
                      }}
                      disabled={drafting || create.isPending}
                      apply={applySuggestion}
                    />
                  </div>
                )}
                <div className="grid gap-4 lg:grid-cols-2">
                  <Field className="min-w-0">
                    <FieldLabel htmlFor="new-doc-markdown">
                      Content (Markdown)
                    </FieldLabel>
                    <MarkdownSource
                      id="new-doc-markdown"
                      value={markdown}
                      onChange={(event) => setMarkdown(event.target.value)}
                      required
                    />
                  </Field>
                  <section
                    aria-labelledby="new-doc-preview-label"
                    className="flex min-w-0 flex-col gap-2"
                  >
                    <h2
                      id="new-doc-preview-label"
                      className="text-sm font-semibold text-muted-foreground"
                    >
                      Live preview
                    </h2>
                    <MarkdownPreview
                      markdown={markdown}
                      className={`${markdownBody} wrap-anywhere overflow-auto rounded-lg border bg-card px-3 py-2`}
                    />
                  </section>
                </div>

                <div className="rounded-md border bg-muted/20 p-3">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="flex w-full items-center justify-between text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    <span>
                      Git metadata:{" "}
                      <code className="font-mono text-foreground">
                        {effectivePath}
                      </code>{" "}
                      · ID{" "}
                      <code className="font-mono text-foreground">
                        {effectiveId}
                      </code>
                    </span>
                    <ChevronDownIcon
                      className={`size-4 transition-transform ${showAdvanced ? "rotate-180" : ""}`}
                    />
                  </button>
                  {showAdvanced ? (
                    <div className="mt-3 grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-3">
                      <Field>
                        <FieldLabel htmlFor="adv-id">Stable ID</FieldLabel>
                        <Input
                          id="adv-id"
                          value={customId}
                          onChange={(e) => setCustomId(e.target.value)}
                          placeholder={effectiveId}
                          pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="adv-path">
                          Repository path
                        </FieldLabel>
                        <Input
                          id="adv-path"
                          value={customPath}
                          onChange={(e) => setCustomPath(e.target.value)}
                          placeholder={effectivePath}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="adv-caps">Capabilities</FieldLabel>
                        <Input
                          id="adv-caps"
                          value={customCapabilities}
                          onChange={(e) =>
                            setCustomCapabilities(e.target.value)
                          }
                          placeholder={effectiveCapabilities.join(", ")}
                        />
                      </Field>
                    </div>
                  ) : null}
                </div>
              </FieldGroup>

              {!validPath && (
                <Alert>
                  <AlertDescription>
                    Use a Markdown file in {defaults.folder} with a lowercase
                    filename such as example.md.
                  </AlertDescription>
                </Alert>
              )}
              {create.isError &&
              create.error.code !== "related_work_changed" &&
              !isAuthoringReadinessError(create.error) ? (
                <ErrorAlert message={create.error.message} />
              ) : null}
              {!matchingSources && assistance && (
                <p role="status" className="text-sm text-muted-foreground">
                  The separate draft will not include the AI sources linked to
                  the original draft.
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                <Button type="submit" disabled={saveDisabled}>
                  {create.isPending
                    ? "Saving..."
                    : separateRequestId
                      ? "Save as separate draft"
                      : "Save draft"}
                </Button>
                <SubmitContextChange
                  reviewOnly={Boolean(separateRequestId)}
                  compareSeparate={
                    create.error?.code === "stale_base"
                      ? separateRequestId
                      : undefined
                  }
                  lastSnapshot={lastSnapshot}
                  getRecoveryId={() => storageId}
                  workspaceId={workspaceId}
                  {...(onResume && { onResume })}
                  overrides={{ customId, customPath, customCapabilities }}
                  requestId={requestId}
                  path={effectivePath}
                  baseRevision={baseRevision}
                  mode={workspace?.contextPublicationMode}
                  existing={false}
                  artifact={artifact}
                  onSubmitted={(number) => {
                    if (currentUserEmail)
                      forgetEdit(
                        workspaceId,
                        currentUserEmail,
                        storageId,
                        lastSnapshot,
                      );
                    void navigate({
                      to: "/$workspaceSlug/drafts/$draftNumber",
                      search: navigation,
                      params: { workspaceSlug, draftNumber: String(number) },
                    });
                  }}
                />
                {dirty && currentUserEmail && (
                  <Button
                    variant="ghost"
                    className="ms-auto"
                    type="button"
                    onClick={() => {
                      if (
                        !window.confirm(
                          "Discard the unsaved edits in this tab?",
                        )
                      )
                        return;
                      if (
                        !discardEdit(
                          workspaceId,
                          currentUserEmail,
                          storageId,
                          lastSnapshot.current,
                          lastSnapshot,
                        )
                      )
                        return;
                      void navigate({
                        ...destination,
                        ignoreBlocker: true,
                        params: { workspaceSlug },
                      });
                    }}
                  >
                    Discard unsaved edits
                  </Button>
                )}
              </div>
            </form>
          </>
        )}
      </section>
    </WorkspaceShell>
  );
}
