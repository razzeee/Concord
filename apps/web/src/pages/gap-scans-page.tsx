import { useEffect, useId, useState, type ReactNode } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useDebouncedValue } from "@tanstack/react-pacer";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  GitForkIcon,
  HistoryIcon,
  PanelsTopLeftIcon,
  PlusIcon,
  ScanSearchIcon,
} from "lucide-react";
import * as concord from "@/api/generated/concord";
import {
  canScanGaps,
  gapScanStatusLabels,
  isGapScanActive,
  useGapScanHistory,
  type GapScanSetup,
} from "@/components/find-gaps";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  ErrorAlert,
  pagePad,
  useWorkspace,
  WorkspaceShell,
} from "@/lib/page-primitives";
import { useCreateStoryDraft } from "@/lib/use-create-story-draft";
import { cn } from "@/lib/utils";
import { isUuid, useWorkspaceRoute } from "@/lib/workspace-route";

type Scan = concord.GetApiWorkspacesWorkspaceIdGapScansScanIdQueryResult;
type Selection = NonNullable<Scan["selection"]>;
const coverage: Record<string, string> = {
  design_unavailable: "Designs unavailable",
  repository_unavailable: "The scan could not check all selected code.",
  sources_unavailable: "Some code and designs were unavailable.",
  multiple_sources_unavailable: "Delivery checks and other sources unavailable",
  delivery_unavailable: "Delivery history or acceptance evidence unavailable",
  incomplete_coverage: "Some published stories were unavailable.",
  source_changed: "Published context changed. Preview a new scan.",
  access_denied: "Scan access changed.",
  scan_failed: "The scan stopped before it finished.",
};
const statusColor = {
  queued: "bg-primary",
  running: "bg-primary",
  completed: "bg-success",
  failed: "bg-destructive",
  partial: "bg-warning",
  cancelled: "bg-muted-foreground",
};

function ScanPage({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { data: workspace } = useWorkspace(workspaceId);
  return (
    <WorkspaceShell workspace={workspace} active="gaps" title={title}>
      <div className={`${pagePad} mx-auto w-full max-w-6xl`}>
        <nav
          aria-label="Breadcrumb"
          className="mb-5 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground"
        >
          <Link
            to="/$workspaceSlug/gaps"
            params={{ workspaceSlug }}
            className="hover:text-foreground hover:underline"
          >
            Gaps
          </Link>
          <ChevronRightIcon
            aria-hidden="true"
            className="size-3.5 rtl:rotate-180"
          />
          {title === "Scan details" && (
            <>
              <Link
                to="/$workspaceSlug/gaps/scans"
                params={{ workspaceSlug }}
                className="hover:text-foreground hover:underline"
              >
                Scan history
              </Link>
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 rtl:rotate-180"
              />
            </>
          )}
          <span aria-current="page" className="text-foreground">
            {title}
          </span>
        </nav>
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b pb-5 sm:mb-8 sm:pb-6">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-primary/20 bg-primary/10 text-primary sm:size-12">
              {title === "Scan history" ? (
                <HistoryIcon aria-hidden="true" className="size-5" />
              ) : (
                <ScanSearchIcon aria-hidden="true" className="size-5" />
              )}
            </span>
            <div className="min-w-0">
              <h1 className="font-heading text-2xl leading-tight font-semibold tracking-tight sm:text-3xl">
                {title}
              </h1>
              <p className="mt-1 max-w-prose text-sm text-muted-foreground">
                {description}
              </p>
            </div>
          </div>
          {canScanGaps(workspace) && action}
        </header>
        {canScanGaps(workspace) ? (
          children
        ) : (
          <p className="text-sm text-muted-foreground">
            Gap scans are unavailable in this workspace.
          </p>
        )}
      </div>
    </WorkspaceShell>
  );
}

function NewScanLink({ workspaceSlug }: { workspaceSlug: string }) {
  return (
    <Link
      to="/$workspaceSlug/gaps/scans/new"
      params={{ workspaceSlug }}
      state={{ gapScanSetup: {} }}
      className={buttonVariants()}
    >
      <PlusIcon aria-hidden="true" data-icon="inline-start" /> New scan
    </Link>
  );
}

export function NewGapScanPage() {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const setup = useLocation({
    select: (location) => location.state.gapScanSetup,
  });
  return (
    <ScanPage
      title="New gap scan"
      description="Check published documents for missing links, incomplete criteria, and conflicting rules."
      action={
        <Link
          to="/$workspaceSlug/gaps/scans"
          params={{ workspaceSlug }}
          className={cn(buttonVariants({ variant: "outline" }))}
        >
          <HistoryIcon aria-hidden="true" data-icon="inline-start" /> Scan
          history
        </Link>
      }
    >
      <SetupPreview key={workspaceId} workspaceId={workspaceId} setup={setup} />
    </ScanPage>
  );
}

function SetupPreview({
  workspaceId,
  setup,
}: {
  workspaceId: string;
  setup: GapScanSetup | undefined;
}) {
  const { mutate, data, error } =
    concord.usePostApiWorkspacesWorkspaceIdGapScansPreview();
  useEffect(() => {
    mutate({
      workspaceId,
      data: setup?.documentIds ? { documentIds: setup.documentIds } : {},
    });
  }, [mutate, workspaceId, setup]);

  if (error)
    return (
      <div className="grid justify-items-start gap-3">
        <ErrorAlert message={error.message} />
        <Button
          variant="outline"
          onClick={() =>
            mutate({
              workspaceId,
              data: setup?.documentIds
                ? { documentIds: setup.documentIds }
                : {},
            })
          }
        >
          Retry preview
        </Button>
      </div>
    );
  if (!data)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Checking sources…
      </p>
    );
  return (
    <GapScanScopeForm
      key={data.previewId}
      workspaceId={workspaceId}
      initial={data}
      setup={setup}
    />
  );
}

function GapScanScopeForm({
  workspaceId,
  initial,
  setup,
}: {
  workspaceId: string;
  initial: concord.PostApiWorkspacesWorkspaceIdGapScansPreviewMutationResult;
  setup: GapScanSetup | undefined;
}) {
  const { workspaceSlug } = useWorkspaceRoute();
  const router = useRouter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [input, setInput] = useState({
    fullScan: false,
    ...(setup?.documentIds !== undefined && {
      documentIds: initial.documentIds,
    }),
    focus: "",
    ...(initial.includeDelivery && { includeDelivery: true }),
    includeIdeas: false,
    repositoryIds: initial.repositories.map((repo) => repo.id),
    designIds: initial.designs.map((design) => design.id),
  });
  const [original] = useState(input);
  const { mutate, data, variables, error } =
    concord.usePostApiWorkspacesWorkspaceIdGapScansPreview();
  const start = concord.usePostApiWorkspacesWorkspaceIdGapScans({
    mutation: {
      onSuccess: (scan) => {
        queryClient.setQueryData(
          concord.getGetApiWorkspacesWorkspaceIdGapScansScanIdQueryKey(
            workspaceId,
            scan.id,
          ),
          scan,
        );
        void queryClient.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdGapScansQueryKey(workspaceId),
        });
      },
    },
  });
  const fullScanHint = useId();
  const deliveryHint = useId();
  const [scope] = useDebouncedValue(input, { wait: 250 });
  useEffect(() => {
    if (scope !== original) mutate({ workspaceId, data: scope });
  }, [scope, original, mutate, workspaceId]);
  const preview =
    variables?.data === input ? data : input === original ? initial : undefined;
  const previewError = variables?.data === input ? error : null;

  return (
    <div className="grid items-start gap-7 md:grid-cols-[minmax(0,1fr)_16rem] lg:grid-cols-[minmax(0,1fr)_19rem] lg:gap-10">
      <div className="min-w-0">
        <fieldset
          disabled={start.isPending || start.isSuccess}
          className="grid min-w-0 gap-6 text-sm"
        >
          <section aria-label="Sources" className="grid gap-3">
            <h2 className="text-base font-semibold">Sources</h2>
            <div className="flex items-center gap-3 rounded-lg border bg-muted/50 px-3 py-2.5">
              <FileTextIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <div className="min-w-0">
                <p className="font-medium">Published documents</p>
                <p className="text-xs wrap-anywhere text-muted-foreground">
                  {setup?.documentIds ? "Current list" : "Workspace"}
                </p>
              </div>
            </div>
            {(["repositoryIds", "designIds"] as const).map((key) => {
              const options =
                key === "repositoryIds"
                  ? initial.repositories
                  : initial.designs;
              if (!options.length) return null;
              const category =
                key === "repositoryIds" ? "Repositories" : "Designs";
              const all = input[key].length === options.length;
              return (
                <fieldset key={key} className="grid min-w-0 gap-1">
                  <legend className="mb-1 w-full text-sm font-medium">
                    <span className="flex items-center justify-between">
                      {category}
                      {options.length > 1 && (
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={`${all ? "Clear" : "Select all"} ${category.toLowerCase()}`}
                          onClick={() =>
                            setInput({
                              ...input,
                              [key]: all
                                ? []
                                : options.map((option) => option.id),
                            })
                          }
                        >
                          {all ? "Clear" : "Select all"}
                        </Button>
                      )}
                    </span>
                  </legend>
                  {options.map(({ id, name }) => (
                    <label
                      key={id}
                      className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 wrap-anywhere hover:bg-muted"
                    >
                      <Checkbox
                        checked={input[key].includes(id)}
                        onCheckedChange={(checked) =>
                          setInput({
                            ...input,
                            [key]: checked
                              ? [...input[key], id]
                              : input[key].filter((value) => value !== id),
                          })
                        }
                      />
                      {name}
                    </label>
                  ))}
                </fieldset>
              );
            })}
          </section>
          <section
            aria-label="Scan options"
            className="grid gap-3 border-t pt-5"
          >
            <h2 className="text-base font-semibold">Scan options</h2>
            <div className="grid gap-1">
              <div className="rounded-md px-2 py-1 hover:bg-muted">
                <label className="flex min-h-7 cursor-pointer items-center gap-2.5">
                  <Checkbox
                    aria-describedby={fullScanHint}
                    checked={input.fullScan}
                    onCheckedChange={(checked) =>
                      setInput({ ...input, fullScan: checked === true })
                    }
                  />
                  Full scan
                </label>
                <p
                  id={fullScanHint}
                  className="ps-[26px] text-xs leading-relaxed text-muted-foreground"
                >
                  {input.fullScan
                    ? "Check every selected document."
                    : "Check changes since the last matching scan, or all documents if there’s no match."}
                </p>
              </div>
              {initial.includeDelivery && (
                <div className="rounded-md px-2 py-1 hover:bg-muted">
                  <label className="flex min-h-7 cursor-pointer items-center gap-2.5 has-disabled:cursor-default has-disabled:text-muted-foreground">
                    <Checkbox
                      aria-describedby={deliveryHint}
                      disabled={!input.repositoryIds.length}
                      checked={
                        !!input.repositoryIds.length && !!input.includeDelivery
                      }
                      onCheckedChange={(checked) =>
                        setInput({
                          ...input,
                          includeDelivery: checked === true,
                        })
                      }
                    />
                    Check merge receipts
                  </label>
                  <p
                    id={deliveryHint}
                    className="ps-[26px] text-xs leading-relaxed text-muted-foreground"
                  >
                    {!input.repositoryIds.length
                      ? "Select a repository to check its merge receipts."
                      : "Check selected repositories for stories without linked acceptance evidence."}
                  </p>
                </div>
              )}
              <label className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 hover:bg-muted">
                <Checkbox
                  checked={input.includeIdeas}
                  onCheckedChange={(checked) =>
                    setInput({ ...input, includeIdeas: checked === true })
                  }
                />
                Include product ideas
              </label>
            </div>
            <label className="grid gap-1.5">
              <span className="font-medium">
                Focus{" "}
                <span className="font-normal text-muted-foreground">
                  (optional)
                </span>
              </span>
              <Input
                placeholder="How do customers request refunds?"
                maxLength={500}
                value={input.focus}
                onChange={(event) =>
                  setInput({ ...input, focus: event.target.value })
                }
              />
            </label>
          </section>
        </fieldset>
        <details className="group mt-3 text-sm text-muted-foreground">
          <summary className="flex min-h-9 w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm font-medium hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronDownIcon
              aria-hidden="true"
              className="size-3.5 group-open:rotate-180"
            />{" "}
            What the scan checks
          </summary>
          <p className="max-w-prose ps-5 text-xs leading-relaxed">
            The scan also checks for missing documents. Concord suggests links
            when story and screen titles match Penpot object names. In indexed
            JavaScript and TypeScript, the scan compares static JSX control
            labels and duration constants with published text.
          </p>
        </details>
      </div>
      <section
        aria-label="Scan preview"
        className="rounded-xl border bg-card p-4 text-sm md:sticky md:top-20 sm:p-5"
      >
        <h2 className="text-base font-semibold">Scan preview</h2>
        <div role="status" className="my-4">
          {preview ? (
            <SourceCounts selection={preview} />
          ) : (
            <p className="text-muted-foreground">
              {previewError ? "Preview unavailable" : "Updating preview…"}
            </p>
          )}
          {preview?.documentCount === 0 && (
            <p className="mt-3 text-muted-foreground">
              No published documents match this scan.
            </p>
          )}
        </div>
        {previewError && <ErrorAlert message={previewError.message} />}
        {start.error && <ErrorAlert message={start.error.message} />}
        {(previewError || start.error) && (
          <Button
            variant="outline"
            className="mb-3"
            onClick={() => {
              start.reset();
              mutate({ workspaceId, data: input });
            }}
          >
            Refresh preview
          </Button>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          <Button
            variant="outline"
            disabled={start.isPending}
            onClick={() => {
              if (setup && router.history.canGoBack()) router.history.back();
              else
                void navigate({
                  to: "/$workspaceSlug/gaps",
                  params: { workspaceSlug },
                });
            }}
          >
            Cancel
          </Button>
          <Button
            disabled={
              !preview?.documentCount || start.isPending || start.isSuccess
            }
            onClick={() => {
              if (!preview) return;
              start.mutate(
                {
                  workspaceId,
                  data: { ...input, previewId: preview.previewId },
                },
                {
                  onSuccess: (scan) => {
                    void navigate({
                      to: "/$workspaceSlug/gaps/scans/$scanId",
                      params: { workspaceSlug, scanId: scan.id },
                      replace: true,
                    });
                  },
                },
              );
            }}
          >
            {start.isPending ? "Starting scan…" : "Start scan"}
          </Button>
        </div>
      </section>
    </div>
  );
}

function SourceCounts({ selection }: { selection: Selection }) {
  const counts = [
    {
      count: selection.documentCount,
      singular: "document",
      plural: "documents",
      icon: FileTextIcon,
    },
    {
      count: selection.repositories.length,
      singular: "repository",
      plural: "repositories",
      icon: GitForkIcon,
    },
    {
      count: selection.designs.length,
      singular: "design",
      plural: "designs",
      icon: PanelsTopLeftIcon,
    },
  ];
  return (
    <ul className="grid divide-y rounded-lg border bg-muted/40">
      {counts.map(({ count, singular, plural, icon: Icon }) => (
        <li key={singular} className="flex items-center gap-2.5 px-3 py-2.5">
          <Icon
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="flex flex-1 items-baseline justify-between gap-2">
            <span className="order-last text-lg leading-none font-semibold tabular-nums">
              {count}
            </span>{" "}
            <span className="text-sm first-letter:uppercase">
              {count === 1 ? singular : plural}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ScanStatus({ status }: { status: Scan["status"] }) {
  return (
    <span className="inline-flex items-center gap-2 font-semibold">
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-full ${statusColor[status]}`}
      />
      {gapScanStatusLabels[status]}
    </span>
  );
}

function ScanDate({ value }: { value: string }) {
  return (
    <time dateTime={value}>
      {new Date(value).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })}
    </time>
  );
}

export function GapScanHistoryPage() {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { data: workspace } = useWorkspace(workspaceId);
  const history = useGapScanHistory(workspaceId, canScanGaps(workspace));
  return (
    <ScanPage
      title="Scan history"
      description="Review scans you started in this workspace."
      action={<NewScanLink workspaceSlug={workspaceSlug} />}
    >
      {history.error ? (
        <ErrorAlert message={history.error.message} />
      ) : history.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading scans…
        </p>
      ) : history.data?.length ? (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
          {history.data.map((scan) => (
            <li key={scan.id}>
              <Link
                to="/$workspaceSlug/gaps/scans/$scanId"
                params={{ workspaceSlug, scanId: scan.id }}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-4 py-3.5 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:gap-4 sm:px-5"
              >
                <span className="grid gap-1">
                  <ScanStatus status={scan.status} />
                  <span className="text-xs text-muted-foreground">
                    <ScanDate value={scan.createdAt} />
                  </span>
                </span>
                <span className="col-start-1 row-start-2 text-sm text-muted-foreground sm:col-start-2 sm:row-start-1">
                  {scan.comparison
                    ? `${scan.comparison.checked} ${scan.comparison.checked === 1 ? "document" : "documents"} checked`
                    : scan.errorCode && coverage[scan.errorCode]}
                  {scan.includeIdeas && scan.status === "completed" && (
                    <span className="block text-xs">Product ideas</span>
                  )}
                </span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="col-start-2 row-start-1 size-4 text-muted-foreground rtl:rotate-180 sm:col-start-3"
                />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-xl border border-dashed px-5 py-8 text-sm text-muted-foreground">
          No scans yet. Start a new scan to check your published documents.
        </p>
      )}
    </ScanPage>
  );
}

export function GapScanDetailsPage({ scanId }: { scanId: string }) {
  return (
    <ScanPage
      title="Scan details"
      description="Check the status and sources of this scan."
    >
      {isUuid(scanId) ? (
        <ScanDetails key={scanId} scanId={scanId} />
      ) : (
        <p className="text-sm text-muted-foreground">Scan not found.</p>
      )}
    </ScanPage>
  );
}

function ScanDetails({ scanId }: { scanId: string }) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const history = useGapScanHistory(workspaceId, true);
  const entry = history.data?.find((scan) => scan.id === scanId);
  const detail = concord.useGetApiWorkspacesWorkspaceIdGapScansScanId(
    workspaceId,
    scanId,
    {
      query: {
        retry: false,
        refetchInterval: (query) =>
          query.state.data && isGapScanActive(query.state.data.status)
            ? 2000
            : false,
      },
    },
  );
  const cancel = concord.usePostApiWorkspacesWorkspaceIdGapScansScanIdCancel();
  const retry = concord.usePostApiWorkspacesWorkspaceIdGapScansScanIdRetry();
  const scan = detail.data;
  const mutationError = cancel.error ?? retry.error;
  function refreshHistory() {
    void queryClient.invalidateQueries({
      queryKey:
        concord.getGetApiWorkspacesWorkspaceIdGapScansQueryKey(workspaceId),
    });
  }
  if (detail.error) return <ErrorAlert message={detail.error.message} />;
  if (!scan)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading scan…
      </p>
    );

  const isActive = isGapScanActive(scan.status);
  const comparison = scan.comparison ?? entry?.comparison;
  return (
    <div className="grid items-start gap-7 md:grid-cols-[minmax(0,1fr)_16rem] lg:grid-cols-[minmax(0,1fr)_19rem] lg:gap-10">
      <div className="grid gap-5">
        <section
          aria-label="Scan outcome"
          className="rounded-xl border bg-card p-4 text-sm sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div role="status" className="min-w-0">
              <h2 className="text-lg">
                <ScanStatus status={scan.status} />
              </h2>
              {isActive && (
                <p className="mt-1 text-muted-foreground">
                  You can leave this page and return from Scan history.
                </p>
              )}
              {scan.storyCount !== null && (
                <p className="mt-1">
                  Checked {scan.storyCount} published{" "}
                  {scan.storyCount === 1 ? "story" : "stories"}.
                </p>
              )}
              {scan.errorCode && (
                <p className="mt-1 text-muted-foreground">
                  {coverage[scan.errorCode] ?? "Some results are unavailable."}
                </p>
              )}
            </div>
            {entry && scan.status !== "completed" && !entry.retryId && (
              <Button
                variant="outline"
                disabled={
                  cancel.isPending || retry.isPending || retry.isSuccess
                }
                onClick={() => {
                  cancel.reset();
                  retry.reset();
                  if (isActive)
                    cancel.mutate(
                      { workspaceId, scanId },
                      {
                        onSuccess: () => {
                          void detail.refetch();
                        },
                        onSettled: refreshHistory,
                      },
                    );
                  else
                    retry.mutate(
                      { workspaceId, scanId },
                      {
                        onSuccess: (result) => {
                          queryClient.setQueryData(
                            concord.getGetApiWorkspacesWorkspaceIdGapScansScanIdQueryKey(
                              workspaceId,
                              result.id,
                            ),
                            result,
                          );
                          void navigate({
                            to: "/$workspaceSlug/gaps/scans/$scanId",
                            params: { workspaceSlug, scanId: result.id },
                          });
                        },
                        onSettled: refreshHistory,
                      },
                    );
                }}
              >
                {isActive ? "Cancel scan" : "Retry scan"}
              </Button>
            )}
          </div>
          {mutationError && <ErrorAlert message={mutationError.message} />}
          {entry?.retryId && (
            <Link
              to="/$workspaceSlug/gaps/scans/$scanId"
              params={{ workspaceSlug, scanId: entry.retryId }}
              className={cn(
                buttonVariants({
                  variant: "outline",
                  className: "mt-3",
                }),
              )}
            >
              Open retry
            </Link>
          )}
          {comparison && (
            <p className="mt-3 text-muted-foreground">
              {comparison.baselineId
                ? "Changes since the last matching scan"
                : "Full scan"}
              . {comparison.checked}{" "}
              {comparison.checked === 1 ? "document" : "documents"} checked.
            </p>
          )}
        </section>
        {(scan.status === "completed" || scan.status === "partial") && (
          <ScanFindings scanId={scanId} />
        )}
        {scan.status === "completed" &&
          (scan.selection?.includeIdeas || entry?.includeIdeas) && (
            <section className="grid gap-3 text-sm">
              <h2 className="text-base font-semibold">Product ideas</h2>
              <p className="text-muted-foreground">
                {!scan.selection?.includeIdeas || scan.ideasUnavailable
                  ? "Product ideas are unavailable. You can still review the gaps."
                  : scan.ideas.length
                    ? "These suggestions stay in this scan and do not count as gaps."
                    : "No product ideas for this scan."}
              </p>
              {scan.ideas.map((idea, index) => (
                <Idea key={index} workspaceId={workspaceId} idea={idea} />
              ))}
            </section>
          )}
      </div>
      <section
        aria-label="Scan sources"
        className="grid gap-4 rounded-xl border bg-card p-4 text-sm sm:p-5"
      >
        <h2 className="text-base font-semibold">Scan sources</h2>
        <dl className="grid gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-1">
            <dt className="text-muted-foreground">Context revision</dt>
            <dd>
              <code
                className="rounded border bg-muted px-1.5 py-0.5 text-xs"
                title={scan.revision}
              >
                {scan.revision.slice(0, 7)}
              </code>
            </dd>
          </div>
          {entry && (
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <dt className="text-muted-foreground">Requested</dt>
              <dd>
                <ScanDate value={entry.createdAt} />
              </dd>
            </div>
          )}
        </dl>
        {scan.selection && <SourceCounts selection={scan.selection} />}
        {scan.selection?.focus && (
          <p className="wrap-anywhere">
            <span className="block font-medium">Focus</span>{" "}
            {scan.selection.focus}
          </p>
        )}
      </section>
    </div>
  );
}

function ScanFindings({ scanId }: { scanId: string }) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const findings = concord.useGetApiWorkspacesWorkspaceIdGaps(
    workspaceId,
    { scanId },
    { query: { retry: false } },
  );
  return (
    <section className="grid gap-3 text-sm">
      <h2 className="text-base font-semibold">Gaps found</h2>
      {findings.error ? (
        <ErrorAlert message={findings.error.message} />
      ) : findings.isPending ? (
        <p role="status" className="text-muted-foreground">
          Loading gaps…
        </p>
      ) : findings.data?.items.length ? (
        <ul className="divide-y rounded-xl border bg-card">
          {findings.data.items.map((gap) => (
            <li key={gap.id}>
              <Link
                to="/$workspaceSlug/gaps"
                params={{ workspaceSlug }}
                search={{ gap: gap.id }}
                className="flex items-center justify-between gap-2 rounded-md px-4 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <span className="min-w-0 wrap-anywhere">
                  <span className="block font-medium">
                    {gap.evidence.title}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {gap.reason}
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">
          No gaps from this scan are visible.
        </p>
      )}
    </section>
  );
}

function Idea({
  workspaceId,
  idea,
}: {
  workspaceId: string;
  idea: Scan["ideas"][number];
}) {
  const draft = useCreateStoryDraft(workspaceId, idea);
  return (
    <article className="grid gap-2 border-t pt-3 wrap-anywhere">
      <h3 className="font-medium">{idea.title}</h3>
      <p className="text-muted-foreground">Based on {idea.sourceTitle}</p>
      <p>{idea.description}</p>
      <Button
        variant="outline"
        className="justify-self-start"
        disabled={draft.isPending}
        onClick={draft.create}
      >
        Preview story
      </Button>
    </article>
  );
}
