import { lazy, Suspense, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import type { AiUsageKind, AiUsageResponse } from "@concord/contracts";
import {
  ActivityIcon,
  ArrowUpRightIcon,
  BarChart3Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  Code2Icon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  PaletteIcon,
  PenLineIcon,
  RefreshCwIcon,
  TerminalSquareIcon,
} from "lucide-react";
import {
  useGetApiAgentsviewAccess,
  useGetApiWorkspacesWorkspaceIdAiUsage,
  usePostApiWorkspacesWorkspaceIdAgentsviewSync,
} from "@/api/generated/concord";
import { RelativeTime } from "@/components/relative-time";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { RequestErrorAlert } from "@/lib/page-primitives";
import { cn } from "@/lib/utils";

const kindMeta: Record<
  AiUsageKind,
  { label: string; Icon: typeof ActivityIcon }
> = {
  analysis: { label: "Analysis session", Icon: ActivityIcon },
  authoring: { label: "AI drafting", Icon: PenLineIcon },
  workbench: { label: "Workbench thread", Icon: TerminalSquareIcon },
  code_review: { label: "Code review", Icon: GitPullRequestIcon },
  implementation: { label: "Implementation", Icon: Code2Icon },
  mockup: { label: "Design mockup", Icon: PaletteIcon },
};

const usdZero = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const usdStandard = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});
const usdMicro = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 4,
  maximumFractionDigits: 6,
});

function formatUsd(value: number): string {
  if (value === 0) return usdZero.format(0);
  if (Math.abs(value) < 0.01) return usdMicro.format(value);
  return usdStandard.format(value);
}

function formatFigure(value: number | null, currency = false) {
  if (value === null) return "Not reported";
  return currency ? formatUsd(value) : value.toLocaleString();
}

function formatCompactTokens(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return value.toLocaleString();
}

function UnreportedNote({
  missing,
  value,
}: {
  missing: number;
  value: number | null;
}) {
  if (value === null || missing <= 0) return null;
  return (
    <span className="mt-1 block text-2xs font-normal text-warning tabular-nums">
      {missing} {missing === 1 ? "call" : "calls"} unreported
    </span>
  );
}

function UsageSummaryStrip({ totals }: { totals: AiUsageResponse["totals"] }) {
  const input = totals.inputTokens ?? 0;
  const output = totals.outputTokens ?? 0;
  const knownTokens = input + output;
  const inputShare =
    knownTokens > 0 ? Math.round((input / knownTokens) * 100) : 0;
  const outputShare = knownTokens > 0 ? 100 - inputShare : 0;
  const avgTokensPerCall =
    knownTokens > 0 && totals.calls > 0
      ? Math.round(knownTokens / totals.calls)
      : null;

  return (
    <div className="grid grid-cols-1 divide-y divide-border/80 overflow-hidden rounded-lg border border-border/80 bg-card/80 md:grid-cols-[minmax(0,0.88fr)_minmax(0,1.45fr)] md:divide-x md:divide-y-0">
      {/* Spend & call count */}
      <div className="flex flex-col justify-between gap-4 p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Reported spend
          </span>
          <span className="rounded-md bg-muted/80 px-2 py-0.5 font-mono text-2xs font-medium text-muted-foreground tabular-nums">
            {totals.calls.toLocaleString()}{" "}
            {totals.calls === 1 ? "call" : "calls"}
          </span>
        </div>
        <div>
          <p
            className={cn(
              "font-mono text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl sm:leading-none",
              totals.costUsd === null
                ? "text-muted-foreground"
                : "text-foreground",
            )}
          >
            {formatFigure(totals.costUsd, true)}
          </p>
          <UnreportedNote missing={totals.missingCost} value={totals.costUsd} />
        </div>
      </div>

      {/* Token volume & input/output composition */}
      <div className="flex flex-col justify-between gap-4 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Token volume
          </span>
          {knownTokens > 0 ? (
            <div className="flex items-baseline gap-3 font-mono text-xs text-muted-foreground tabular-nums">
              <span className="font-medium text-foreground">
                {knownTokens.toLocaleString()} total
              </span>
              {avgTokensPerCall !== null ? (
                <span>{formatCompactTokens(avgTokensPerCall)} / call</span>
              ) : null}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              No token counts reported
            </span>
          )}
        </div>

        <div
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
          aria-hidden
        >
          {knownTokens > 0 ? (
            <div className="flex h-full w-full gap-0.5">
              {input > 0 ? (
                <div
                  className="h-full bg-primary transition-[width]"
                  style={{ width: `${inputShare}%` }}
                />
              ) : null}
              {output > 0 ? (
                <div
                  className="h-full bg-chart-2 transition-[width]"
                  style={{ width: `${outputShare}%` }}
                />
              ) : null}
            </div>
          ) : null}
        </div>

        <dl className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden className="size-2 rounded-full bg-primary" />
              <span>Input tokens</span>
              {knownTokens > 0 ? (
                <span className="font-mono text-2xs tabular-nums">
                  {inputShare}%
                </span>
              ) : null}
            </dt>
            <dd className="mt-1 font-mono text-sm font-medium text-foreground tabular-nums">
              {formatFigure(totals.inputTokens)}
              <UnreportedNote
                missing={totals.missingInput}
                value={totals.inputTokens}
              />
            </dd>
          </div>
          <div>
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden className="size-2 rounded-full bg-chart-2" />
              <span>Output tokens</span>
              {knownTokens > 0 ? (
                <span className="font-mono text-2xs tabular-nums">
                  {outputShare}%
                </span>
              ) : null}
            </dt>
            <dd className="mt-1 font-mono text-sm font-medium text-foreground tabular-nums">
              {formatFigure(totals.outputTokens)}
              <UnreportedNote
                missing={totals.missingOutput}
                value={totals.outputTokens}
              />
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

function BreakdownCard({
  title,
  metricHeading,
  items,
  activeKey,
  onSelect,
}: {
  title: string;
  metricHeading: string;
  items: Array<{
    key: string;
    label: string;
    mono?: boolean;
    primary: number;
    primaryLabel: string;
    secondaryLabel?: string | undefined;
  }>;
  activeKey?: string | undefined;
  onSelect?: ((key: string) => void) | undefined;
}) {
  const maxValue = Math.max(...items.map((item) => item.primary), 1);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border/80 bg-card/60 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">{title}</h3>
        <span className="text-2xs text-muted-foreground">{metricHeading}</span>
      </div>
      <ul className="flex flex-col gap-1.5">
        {items.slice(0, 6).map((item) => {
          const selected = activeKey === item.key;
          const pct = Math.max(6, Math.round((item.primary / maxValue) * 100));
          const content = (
            <>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span
                  className={cn(
                    "min-w-0 truncate",
                    selected
                      ? "font-medium text-foreground"
                      : "text-foreground/90",
                    item.mono && "font-mono text-2xs",
                  )}
                  title={item.label}
                >
                  {item.label}
                </span>
                <span className="flex shrink-0 items-baseline gap-2.5 font-mono text-2xs text-muted-foreground tabular-nums">
                  <span className="text-foreground/85">
                    {item.primaryLabel}
                  </span>
                  {item.secondaryLabel ? (
                    <span>{item.secondaryLabel}</span>
                  ) : null}
                </span>
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                aria-hidden
              >
                <div
                  className={cn(
                    "h-full rounded-full transition-colors",
                    selected ? "bg-primary" : "bg-primary/65",
                  )}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </>
          );
          return (
            <li key={item.key}>
              {onSelect ? (
                <button
                  type="button"
                  onClick={() => onSelect(item.key)}
                  aria-pressed={selected}
                  className={cn(
                    "flex w-full flex-col gap-1 rounded-md px-1.5 py-1 text-left transition-colors",
                    selected ? "bg-accent/70" : "hover:bg-muted/60",
                  )}
                >
                  {content}
                </button>
              ) : (
                <div className="flex flex-col gap-1 px-1.5 py-1">{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function UsageSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">Loading usage...</span>
      <div className="grid grid-cols-1 divide-y divide-border/80 overflow-hidden rounded-lg border border-border/80 bg-card/80 md:grid-cols-[minmax(0,0.88fr)_minmax(0,1.45fr)] md:divide-x md:divide-y-0">
        <div className="flex flex-col gap-3 p-5">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-8 w-36" />
        </div>
        <div className="flex flex-col gap-3.5 p-5">
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="h-2 w-full rounded-full" />
          <div className="grid grid-cols-2 gap-4">
            <Skeleton className="h-9 w-24" />
            <Skeleton className="h-9 w-24" />
          </div>
        </div>
      </div>
    </div>
  );
}

type UsageRun = AiUsageResponse["runs"][number];
const RunCallsChart = lazy(() => import("./run-calls-chart"));
const emptyRuns: UsageRun[] = [];
const runColumns: ColumnDef<UsageRun>[] = [
  { accessorKey: "kind", header: "Run", filterFn: "equals" },
  { accessorKey: "models", header: "Models" },
  { accessorKey: "calls", header: "Calls" },
  { accessorKey: "inputTokens", header: "Input" },
  { accessorKey: "outputTokens", header: "Output" },
  { accessorKey: "costUsd", header: "Cost" },
];

export function AiUsagePanel({
  workspaceId,
  canViewWorkspace,
}: {
  workspaceId: string;
  canViewWorkspace?: boolean | undefined;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [personal, setPersonal] = useState(false);
  const [kindFilter, setKindFilter] = useState<AiUsageKind | "all">("all");
  const canViewBotUsage = Boolean(canViewWorkspace);
  const scope = canViewBotUsage && !personal ? "workspace_bot" : "user_agent";
  const usage = useGetApiWorkspacesWorkspaceIdAiUsage(workspaceId, { scope });
  const runs = usage.data?.runs ?? emptyRuns;

  const availableKinds = useMemo(() => {
    const seen = new Set<AiUsageKind>();
    for (const run of runs) seen.add(run.kind);
    return Array.from(seen);
  }, [runs]);

  const effectiveKindFilter =
    kindFilter !== "all" && availableKinds.includes(kindFilter)
      ? kindFilter
      : "all";
  const columnFilters = useMemo(
    () =>
      effectiveKindFilter === "all"
        ? []
        : [{ id: "kind", value: effectiveKindFilter }],
    [effectiveKindFilter],
  );
  const table = useReactTable({
    data: runs,
    columns: runColumns,
    getRowId: (run) => `${run.kind}:${run.runId}`,
    state: { columnFilters },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    autoResetPageIndex: false,
  });
  const filteredRuns = table.getRowModel().rows;

  const modelBreakdown = useMemo(() => {
    const map = new Map<string, { runs: number; tokens: number }>();
    for (const run of runs) {
      const runTokens = (run.inputTokens ?? 0) + (run.outputTokens ?? 0);
      const divisor = Math.max(run.models.length, 1);
      for (const model of run.models) {
        const current = map.get(model) ?? { runs: 0, tokens: 0 };
        current.runs += 1;
        current.tokens += Math.round(runTokens / divisor);
        map.set(model, current);
      }
    }
    return Array.from(map.entries())
      .map(([model, stats]) => ({
        key: model,
        label: model,
        mono: true,
        primary: stats.tokens > 0 ? stats.tokens : stats.runs,
        primaryLabel:
          stats.tokens > 0
            ? `${formatCompactTokens(stats.tokens)} tok`
            : `${stats.runs} ${stats.runs === 1 ? "run" : "runs"}`,
        secondaryLabel:
          stats.tokens > 0
            ? `${stats.runs} ${stats.runs === 1 ? "run" : "runs"}`
            : undefined,
      }))
      .sort((a, b) => b.primary - a.primary);
  }, [runs]);

  const workflowBreakdown = useMemo(() => {
    const map = new Map<AiUsageKind, { calls: number; tokens: number }>();
    for (const run of runs) {
      const current = map.get(run.kind) ?? { calls: 0, tokens: 0 };
      current.calls += run.calls;
      current.tokens += (run.inputTokens ?? 0) + (run.outputTokens ?? 0);
      map.set(run.kind, current);
    }
    return Array.from(map.entries())
      .map(([kind, stats]) => ({
        key: kind,
        label: kindMeta[kind].label,
        primary: stats.calls,
        primaryLabel: `${stats.calls.toLocaleString()} ${stats.calls === 1 ? "call" : "calls"}`,
        secondaryLabel:
          stats.tokens > 0
            ? `${formatCompactTokens(stats.tokens)} tok`
            : undefined,
      }))
      .sort((a, b) => b.primary - a.primary);
  }, [runs]);

  return (
    <section className="flex flex-col gap-6" aria-label="AI usage">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            AI usage
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Provider-reported usage for{" "}
            {scope === "user_agent" ? "your personal agents" : "workspace bots"}
            .
          </p>
        </div>
        {canViewBotUsage ? (
          <NativeSelect
            aria-label="Agent usage scope"
            value={scope}
            onChange={(event) => {
              setPersonal(event.target.value === "user_agent");
              setKindFilter("all");
            }}
          >
            <NativeSelectOption value="workspace_bot">
              Workspace bots
            </NativeSelectOption>
            <NativeSelectOption value="user_agent">
              My personal agents
            </NativeSelectOption>
          </NativeSelect>
        ) : null}
      </header>

      {usage.isError ? <RequestErrorAlert error={usage.error} /> : null}
      {usage.isPending ? <UsageSkeleton /> : null}

      {usage.data?.totals.calls === 0 ? (
        <div className="flex flex-col justify-between gap-4 rounded-lg border border-border/80 bg-card/50 p-5 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3.5">
            <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <BarChart3Icon className="size-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                No provider calls recorded for this scope.
              </p>
              <p className="mt-0.5 max-w-[54ch] text-xs leading-5 text-muted-foreground">
                Token counts and spend appear here after{" "}
                {scope === "user_agent"
                  ? "one of your personal agents"
                  : "a workspace bot"}{" "}
                completes a workbench thread, story validation, or code review.
              </p>
            </div>
          </div>
          <Link
            to="/$workspaceSlug/workbench"
            params={{ workspaceSlug }}
            className={cn(
              buttonVariants({ size: "sm", variant: "outline" }),
              "shrink-0 self-start sm:self-center",
            )}
          >
            Open workbench
          </Link>
        </div>
      ) : null}

      {usage.data && usage.data.totals.calls > 0 ? (
        <UsageSummaryStrip totals={usage.data.totals} />
      ) : null}

      {runs.length > 0 &&
      (modelBreakdown.length > 0 || workflowBreakdown.length > 0) ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {modelBreakdown.length > 0 ? (
            <BreakdownCard
              title="By model"
              metricHeading="Tokens / runs"
              items={modelBreakdown}
            />
          ) : null}
          {workflowBreakdown.length > 0 ? (
            <BreakdownCard
              title="By workflow"
              metricHeading="Calls / tokens"
              items={workflowBreakdown}
              activeKey={
                effectiveKindFilter === "all" ? undefined : effectiveKindFilter
              }
              onSelect={
                availableKinds.length > 1
                  ? (key) =>
                      setKindFilter((current) =>
                        current === key ? "all" : (key as AiUsageKind),
                      )
                  : undefined
              }
            />
          ) : null}
        </div>
      ) : null}

      {runs.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-foreground">
                Recent runs
              </h3>
              <p className="text-xs text-muted-foreground">
                Showing{" "}
                {filteredRuns.length === runs.length
                  ? `the latest ${runs.length}`
                  : `${filteredRuns.length} of ${runs.length}`}{" "}
                {runs.length === 1 ? "run" : "runs"} with recorded provider
                calls.
              </p>
            </div>
            {availableKinds.length > 1 ? (
              <div
                className="flex flex-wrap items-center gap-1"
                role="group"
                aria-label="Filter runs by workflow"
              >
                <button
                  type="button"
                  onClick={() => setKindFilter("all")}
                  aria-pressed={effectiveKindFilter === "all"}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    effectiveKindFilter === "all"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  All
                </button>
                {availableKinds.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setKindFilter(kind)}
                    aria-pressed={effectiveKindFilter === kind}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                      effectiveKindFilter === kind
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {kindMeta[kind].label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {filteredRuns.length >= 5 ? (
            <Suspense fallback={<div className="h-28" />}>
              <RunCallsChart
                calls={filteredRuns.map((row) => row.original.calls)}
              />
            </Suspense>
          ) : null}
          <div className="overflow-hidden rounded-lg border border-border/80 bg-card/70">
            <div className="hidden border-b border-border/70 bg-muted/35 px-4 py-2 text-2xs font-medium text-muted-foreground md:grid md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.1fr)_4.5rem_6rem_6rem_7.5rem] md:items-center md:gap-3">
              {table.getFlatHeaders().map((header) => (
                <span
                  key={header.id}
                  className={header.index < 2 ? undefined : "text-right"}
                >
                  {flexRender(
                    header.column.columnDef.header,
                    header.getContext(),
                  )}
                </span>
              ))}
            </div>

            <ul className="divide-y divide-border/70">
              {filteredRuns.map(({ id, original: run }) => {
                const { label, Icon } = kindMeta[run.kind];
                return (
                  <li
                    key={id}
                    className="grid grid-cols-1 gap-3 px-4 py-3 transition-colors hover:bg-muted/30 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.1fr)_4.5rem_6rem_6rem_7.5rem] md:items-center"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                        <Icon className="size-3.5" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {run.kind === "workbench" && run.runNumber ? (
                            <Link
                              className="group inline-flex items-center gap-1 text-sm font-medium text-foreground hover:text-primary hover:underline hover:underline-offset-4"
                              to="/$workspaceSlug/workbench/$threadNumber"
                              params={{
                                workspaceSlug,
                                threadNumber: String(run.runNumber),
                              }}
                            >
                              {label}
                              <ArrowUpRightIcon className="size-3 text-muted-foreground transition-colors group-hover:text-primary" />
                            </Link>
                          ) : (
                            <span className="text-sm font-medium text-foreground">
                              {label}
                            </span>
                          )}
                          <RelativeTime
                            iso={run.lastCallAt}
                            className="text-xs text-muted-foreground tabular-nums"
                          />
                        </div>
                        <p
                          className="mt-0.5 truncate font-mono text-2xs text-muted-foreground/75"
                          title={run.runId}
                        >
                          {run.runId.slice(0, 8)}
                        </p>
                      </div>
                    </div>

                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      {run.models.map((model) => (
                        <span
                          key={model}
                          title={model}
                          className="max-w-full truncate rounded bg-muted/75 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground"
                        >
                          {model}
                        </span>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/50 pt-2 text-xs md:contents md:border-t-0 md:pt-0">
                      <div className="md:text-right">
                        <span className="block text-2xs text-muted-foreground md:hidden">
                          Calls
                        </span>
                        <span className="font-mono text-foreground tabular-nums">
                          {run.calls.toLocaleString()}
                        </span>
                      </div>
                      <div className="md:text-right">
                        <span className="block text-2xs text-muted-foreground md:hidden">
                          Input
                        </span>
                        <span className="font-mono text-foreground tabular-nums">
                          {formatFigure(run.inputTokens)}
                        </span>
                        <UnreportedNote
                          missing={run.missingInput}
                          value={run.inputTokens}
                        />
                      </div>
                      <div className="md:text-right">
                        <span className="block text-2xs text-muted-foreground md:hidden">
                          Output
                        </span>
                        <span className="font-mono text-foreground tabular-nums">
                          {formatFigure(run.outputTokens)}
                        </span>
                        <UnreportedNote
                          missing={run.missingOutput}
                          value={run.outputTokens}
                        />
                      </div>
                      <div className="md:text-right">
                        <span className="block text-2xs text-muted-foreground md:hidden">
                          Cost
                        </span>
                        <span
                          className={cn(
                            "font-mono font-medium tabular-nums",
                            run.costUsd === null
                              ? "font-normal text-muted-foreground"
                              : "text-foreground",
                          )}
                        >
                          {formatFigure(run.costUsd, true)}
                        </span>
                        <UnreportedNote
                          missing={run.missingCost}
                          value={run.costUsd}
                        />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      ) : null}
    </section>
  );
}

const AGENTSVIEW_URL = "/agentsview/";

export function AgentsViewSection({
  workspaceId,
  isArchived = false,
}: {
  workspaceId: string;
  isArchived?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  const {
    mutate: syncSessions,
    isPending: isSyncing,
    isError: syncFailed,
    data: syncData,
  } = usePostApiWorkspacesWorkspaceIdAgentsviewSync({
    mutation: {
      onSuccess: (res) => {
        toast({
          title: `Synced ${res.synced} ${res.synced === 1 ? "session" : "sessions"} to AgentsView`,
        });
      },
      onError: (err) => {
        toast({
          type: "error",
          title: "Could not sync sessions",
          description: err.message,
        });
      },
    },
  });

  const access = useGetApiAgentsviewAccess({ query: { retry: false } });
  const authorized =
    access.data?.workspaceId === workspaceId && !access.isError;
  const availabilityQuery = useQuery({
    enabled: authorized,
    queryKey: ["agentsview", "availability", workspaceId],
    queryFn: async ({ signal }) => {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      const timeout = window.setTimeout(() => controller.abort(), 5_000);
      try {
        const res = await fetch(AGENTSVIEW_URL, { signal: controller.signal });
        return res.ok;
      } catch {
        return false;
      } finally {
        window.clearTimeout(timeout);
        signal.removeEventListener("abort", onAbort);
      }
    },
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });

  const availability =
    access.isPending || (authorized && availabilityQuery.isPending)
      ? "checking"
      : authorized && availabilityQuery.data
        ? "available"
        : "unavailable";

  function maybeSyncSessions() {
    if (!isArchived && !syncData && !isSyncing) {
      syncSessions({ workspaceId });
    }
  }

  function handleOpenChange(nextOpen: boolean) {
    setExpanded(nextOpen);
    if (nextOpen && availability === "available") {
      maybeSyncSessions();
    }
  }

  return (
    <section aria-label="AgentsView session transcripts">
      <Collapsible
        open={expanded}
        onOpenChange={handleOpenChange}
        className="overflow-hidden rounded-lg border border-border/80 bg-card/60"
      >
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <ActivityIcon className="size-3.5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  AgentsView
                </h3>
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs font-medium whitespace-nowrap",
                    availability === "available"
                      ? "border-success/25 bg-success/10 text-success"
                      : "border-border bg-muted/60 text-muted-foreground",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 rounded-full",
                      availability === "available"
                        ? "bg-success"
                        : "bg-muted-foreground/50",
                    )}
                  />
                  {availability === "available"
                    ? "Connected"
                    : availability === "checking"
                      ? "Checking…"
                      : "Optional · Not configured"}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {availability === "available" && syncData
                  ? `Synced ${syncData.synced} ${syncData.synced === 1 ? "workspace session" : "workspace sessions"} into AgentsView.`
                  : availability === "available" && syncFailed
                    ? "Last session sync failed. Retry syncing to update transcripts."
                    : "Explore synced Pi session transcripts and tool-call timelines."}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {availability === "available" ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isArchived || isSyncing}
                  title={
                    isArchived
                      ? "Syncing is disabled while this workspace is archived"
                      : undefined
                  }
                  onClick={() => syncSessions({ workspaceId })}
                >
                  {isSyncing ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <RefreshCwIcon data-icon="inline-start" />
                  )}
                  {isSyncing ? "Syncing…" : "Sync sessions"}
                </Button>
                <a
                  href={AGENTSVIEW_URL}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                >
                  <ExternalLinkIcon className="size-3.5" />
                  Open
                </a>
              </>
            ) : null}
            {availability !== "checking" ? (
              <CollapsibleTrigger
                render={<Button type="button" size="sm" variant="ghost" />}
              >
                {expanded ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
                {availability === "available"
                  ? expanded
                    ? "Hide preview"
                    : "Preview"
                  : expanded
                    ? "Hide details"
                    : "Details"}
              </CollapsibleTrigger>
            ) : null}
          </div>
        </div>

        <CollapsibleContent>
          {availability === "available" && expanded ? (
            <div className="border-t border-border/80 bg-background">
              <iframe
                title="AgentsView"
                src={AGENTSVIEW_URL}
                className="h-[520px] w-full border-0 bg-background sm:h-[680px]"
              />
            </div>
          ) : availability === "unavailable" ? (
            <div className="flex flex-col items-start justify-between gap-3 border-t border-border/70 bg-muted/20 px-4 py-3 text-xs text-muted-foreground sm:flex-row sm:items-center">
              <p className="max-w-[64ch] leading-5">
                AgentsView is an optional companion service for inspecting full
                agent transcripts. When running and proxied at{" "}
                <code className="font-mono text-foreground/85">
                  {AGENTSVIEW_URL}
                </code>
                , you can sync and browse workspace sessions here.
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={access.isFetching || availabilityQuery.isFetching}
                onClick={async () => {
                  const permission = await access.refetch();
                  if (
                    permission.isSuccess &&
                    permission.data.workspaceId === workspaceId &&
                    (await availabilityQuery.refetch()).data
                  )
                    maybeSyncSessions();
                }}
              >
                <RefreshCwIcon data-icon="inline-start" />
                Check again
              </Button>
            </div>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
