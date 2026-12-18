import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { createUuid } from "@/lib/uuid";
import * as concord from "@/api/generated/concord";
import { canScanGaps, FindGaps } from "@/components/find-gaps";
import { EvidenceExcerpt } from "@/components/evidence-excerpt";
import { Revision } from "@/components/revision";
import { GapActions, ReportGapDialog } from "@/components/gap-triage";
import { GapRemedies } from "@/components/gap-remedies";
import { GapSelection, type SelectedGap } from "@/components/gap-selection";
import { Checkbox } from "@/components/ui/checkbox";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  pagePad,
  pageTitle,
  RequestErrorAlert,
  useWorkspace,
  WorkspaceShell,
} from "@/lib/page-primitives";
import { useWorkspaceRoute } from "@/lib/workspace-route";
import { cn } from "@/lib/utils";
import { SourceLink } from "@/penpot";

type Gap = concord.GetApiWorkspacesWorkspaceIdGapsQueryResult["items"][number];

export function useGaps(
  workspace: ReturnType<typeof useWorkspace>["data"],
  refetchInterval = 30_000,
) {
  return concord.useGetApiWorkspacesWorkspaceIdGaps(
    workspace?.id ?? "",
    undefined,
    {
      query: {
        enabled: Boolean(
          workspace?.capabilities.includes("product") &&
          !workspace.inheritedOnly,
        ),
        refetchInterval,
        retry: false,
      },
    },
  );
}

const filters = [
  ["kind", "Kind", "All kinds"],
  ["impact", "Impact", "All impacts"],
  ["documentType", "Document type", "All types"],
  ["assignee", "Assignee", "All assignees"],
  ["status", "Status", "Unresolved"],
  ["source", "Source", "All sources"],
] as const;
type Filter = (typeof filters)[number][0];
type Search = Partial<Record<Filter | "gap" | "q", string | undefined>>;

export function gapSearch(raw: Record<string, unknown>): Search {
  const search: Search = {};
  for (const [key] of filters)
    if (typeof raw[key] === "string") search[key] = raw[key];
  if (typeof raw.gap === "string") search.gap = raw.gap;
  if (typeof raw.q === "string") search.q = raw.q;
  return search;
}

function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

function values(gap: Gap, key: Filter): string[] {
  if (key === "source") {
    const sources: string[] = [gap.scope];
    if (gap.proposal) sources.push(gap.proposal.kind);
    if (gap.relatedEvidence?.code) sources.push("application_code");
    if (gap.designEvidence) sources.push("penpot");
    if (gap.deliveryEvidence) sources.push("delivery");
    return sources;
  }
  if (key === "assignee") return [gap.assignee?.id ?? "unassigned"];
  return [gap[key]];
}

function matchesGap(gap: Gap, term: string) {
  return [
    gap.feature?.title,
    gap.reason,
    gap.evidence.title,
    gap.evidence.path,
    gap.evidence.quote,
    gap.relatedEvidence?.title,
    gap.relatedEvidence?.path,
    gap.relatedEvidence?.quote,
    gap.designEvidence?.object.name,
    ...(gap.deliveryEvidence ?? []).map((entry) => entry.repository),
  ].some((text) => text?.toLowerCase().includes(term));
}

function GapDetails({ gap }: { gap: Gap }) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const search = useSearch({ from: "/app/$workspaceSlug/gaps" });
  const scroll = useLocation({
    select: (location) => location.state.gapListScroll,
  });
  const returnToGap = { ...search, gap: gap.id, scroll };
  const design = gap.designEvidence;
  const citations: Gap["relatedEvidence"][] = [
    gap.evidence,
    gap.relatedEvidence,
  ];
  return (
    <div className="grid min-w-0 gap-5 text-sm [overflow-wrap:anywhere]">
      <div>
        <p aria-live="polite" className="mb-2 text-compact text-foreground/80">
          {label(gap.kind)} · {label(gap.status)} ·{" "}
          {gap.assignee?.name ?? "Unassigned"}
        </p>
        <p>{gap.reason}</p>
        {gap.proposal && (
          <p role="status" className="mt-3">
            <Link
              to="/$workspaceSlug/drafts/$draftNumber"
              params={{
                workspaceSlug,
                draftNumber: String(gap.proposal.draftNumber),
              }}
              state={{ returnToGap }}
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              Open {gap.proposal.kind} #{gap.proposal.draftNumber}
              <ChevronRightIcon
                aria-hidden="true"
                className="size-4 rtl:rotate-180"
              />
            </Link>
          </p>
        )}
      </div>
      <section className="grid gap-2">
        <h2 className="font-semibold">{gap.impact} impact</h2>
        <p>{gap.impactReason}</p>
        <p className="text-muted-foreground">{gap.uncertainty}</p>
      </section>
      <section
        className={`grid gap-3 ${gap.relatedEvidence ? "@xl:grid-cols-2" : ""}`}
      >
        <h2 className="col-span-full font-semibold">
          {gap.relatedEvidence?.code
            ? "Published context and application code"
            : "Published evidence"}
        </h2>
        {citations.map(
          (citation, index) =>
            citation && (
              <blockquote
                className="grid min-w-0 content-start gap-1.5 border-s-2 border-primary/50 ps-3 @xl:row-span-3 @xl:grid-rows-subgrid"
                key={index}
              >
                {citation.code ? (
                  <p className="font-medium">{citation.title}</p>
                ) : (
                  <Link
                    to="/$workspaceSlug/artifacts/$"
                    params={{ workspaceSlug, _splat: citation.path }}
                    search={{ rev: citation.revision }}
                    state={{ returnToGap }}
                    className="w-fit font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {citation.title}
                  </Link>
                )}
                {citation.code ? (
                  <code className="font-mono text-sm whitespace-pre-wrap">
                    {citation.quote}
                  </code>
                ) : citation.quote !== citation.title ? (
                  <p>
                    <EvidenceExcerpt
                      text={citation.quote}
                      compare={
                        gap.relatedEvidence?.code
                          ? undefined
                          : citations[1 - index]?.quote
                      }
                    />
                  </p>
                ) : null}
                <div className="row-start-3 flex flex-wrap items-center gap-x-2 text-compact text-foreground/80">
                  <code>
                    {citation.path.split(/(?<=\/)/).map((part, index) => (
                      <Fragment key={index}>
                        {index > 0 && <wbr />}
                        {part}
                      </Fragment>
                    ))}
                    {citation.code && `:${citation.code.line}`}
                  </code>
                  <Revision value={citation.revision} />
                </div>
              </blockquote>
            ),
        )}
      </section>
      {design && (
        <section className="grid gap-2">
          <h2 className="font-semibold">Suggested Penpot match</h2>
          <div className="grid gap-1 border-s-2 ps-3">
            <SourceLink url={design.object.sourceUrl}>
              {label(design.object.kind)}: {design.object.name}
            </SourceLink>
            <p className="text-xs text-muted-foreground">
              Revision <code>{design.revision}</code>
              <br />
              Snapshot <code>{design.snapshotId}</code>
              <br />
              Object <code>{design.object.id}</code>
            </p>
          </div>
        </section>
      )}
      {gap.deliveryEvidence && (
        <section className="grid gap-3">
          <h2 className="font-semibold">Delivery history</h2>
          {gap.deliveryEvidence.map((record) => (
            <div className="grid gap-1 border-s-2 ps-3" key={record.receiptId}>
              <p className="font-medium">
                {record.repository} · PR #{record.pullRequestNumber}
              </p>
              <p>
                Receipt #{record.receiptId} ·{" "}
                {record.mergedRevision ? "Merge commit" : "Reviewed head"}
              </p>
              <Revision value={record.revision} />
            </div>
          ))}
        </section>
      )}
      {gap.verification && (
        <section>
          <h2 className="font-semibold">
            {gap.verification.confirmed
              ? "Verified in published context"
              : "Needs review"}
          </h2>
          {!gap.verification.confirmed && (
            <p>
              Concord could not confirm that publication addressed this gap.
            </p>
          )}
          <Revision value={gap.verification.revision} />
        </section>
      )}
      <GapRemedies
        key={`remedy-${gap.id}`}
        workspaceId={workspaceId}
        gap={gap}
      />
      <GapActions key={gap.id} gap={gap} workspaceId={workspaceId} />
    </div>
  );
}

export function GapsPage() {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { data: workspace } = useWorkspace(workspaceId);
  const query = useGaps(workspace, 3000);
  const [selection, setSelection] = useState<SelectedGap[]>([]);
  const canEdit =
    workspace?.actions.includes("product.use") && !workspace.archivedAt;
  const search = useSearch({ from: "/app/$workspaceSlug/gaps" });
  const navigate = useNavigate({ from: "/$workspaceSlug/gaps" });
  const router = useRouter();
  const items =
    query.isEnabled && !query.isError ? (query.data?.items ?? []) : [];
  const { gapId } = useParams({ strict: false });
  const selected = items.find((item) => item.id === gapId);
  const term = search.q?.trim().toLowerCase();
  const filtered = search.q || filters.some(([key]) => search[key]);
  function updateFilters(next: Search) {
    setSelection([]);
    void navigate({ search: next, replace: true });
  }
  const origin = useRef<{ id: string; scroll: number | undefined } | null>(
    null,
  );
  const back = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    if (gapId) {
      origin.current = {
        id: gapId,
        scroll: router.state.location.state.gapListScroll,
      };
      window.scrollTo(0, 0);
      back.current?.focus({ preventScroll: true });
    } else if (origin.current && !query.isPending) {
      const { id, scroll } = origin.current;
      if (scroll !== undefined) window.scrollTo(0, scroll);
      document
        .getElementById(`gap-${id}`)
        ?.focus({ preventScroll: scroll !== undefined });
      origin.current = null;
    }
  }, [gapId, router, query.isPending]);
  const groups = new Map<
    string,
    { feature: Gap["feature"]; findings: Gap[] }
  >();
  for (const item of items) {
    if (term && !matchesGap(item, term)) continue;
    if (
      !search.status &&
      (item.status === "resolved" || item.status === "dismissed")
    )
      continue;
    if (
      !filters.every(
        ([key]) => !search[key] || values(item, key).includes(search[key]),
      )
    )
      continue;
    const id = item.feature?.id ?? "";
    const group = groups.get(id);
    if (group) group.findings.push(item);
    else groups.set(id, { feature: item.feature, findings: [item] });
  }
  const sorted = [...groups.values()].sort(({ feature: a }, { feature: b }) =>
    a && b ? a.title.localeCompare(b.title) : Number(!!b) - Number(!!a),
  );
  const count = sorted.reduce(
    (total, group) => total + group.findings.length,
    0,
  );
  return (
    <WorkspaceShell
      workspace={workspace}
      active="gaps"
      title={selected?.evidence.title ?? "Gaps"}
    >
      {gapId && (
        <article
          className={`${pagePad} @container w-full max-w-6xl mx-auto motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150`}
        >
          <Link
            ref={back}
            to="/$workspaceSlug/gaps"
            params={{ workspaceSlug }}
            search={search}
            replace
            resetScroll={false}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              if (
                router.state.location.state.fromGapList &&
                router.history.canGoBack()
              ) {
                event.preventDefault();
                router.history.back();
              }
            }}
          >
            <ArrowLeftIcon className="size-4 rtl:rotate-180" /> Back to gaps
          </Link>
          {selected ? (
            <>
              <h1 className="my-4 text-xl font-semibold [overflow-wrap:anywhere]">
                {selected.evidence.title}
              </h1>
              <GapDetails gap={selected} />
            </>
          ) : query.isError ? (
            <RequestErrorAlert error={query.error} />
          ) : (
            <p role="status" className="mt-4">
              {!workspace || (query.isEnabled && query.isPending)
                ? "Loading gap…"
                : "This gap is unavailable."}
            </p>
          )}
        </article>
      )}
      <section className={pagePad} hidden={!!gapId}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className={pageTitle}>Gaps</h1>
          {query.isEnabled && (
            <div className="flex flex-wrap items-center gap-2">
              <FindGaps workspaceId={workspaceId} />
              {canScanGaps(workspace) && (
                <Link
                  to="/$workspaceSlug/gaps/scans"
                  params={{ workspaceSlug }}
                  className={cn(
                    buttonVariants({ variant: "outline", size: "sm" }),
                  )}
                >
                  Scan history
                </Link>
              )}
              {workspace?.actions.includes("product.use") &&
                !workspace.archivedAt && (
                  <ReportGapDialog
                    workspaceId={workspaceId}
                    onReported={(gap) =>
                      void navigate({
                        to: "/$workspaceSlug/gaps/$gapId",
                        params: { workspaceSlug, gapId: gap },
                        search,
                      })
                    }
                  />
                )}
            </div>
          )}
        </div>
        {!query.isEnabled ? (
          <p>Gaps are unavailable.</p>
        ) : query.isError ? (
          <RequestErrorAlert error={query.error} />
        ) : query.isPending ? (
          <p>Loading gaps…</p>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
              <InputGroup className="w-full sm:max-w-sm">
                <InputGroupAddon align="inline-start">
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  aria-label="Search gaps"
                  placeholder="Search gaps and evidence"
                  value={search.q ?? ""}
                  onChange={(event) =>
                    updateFilters({
                      ...search,
                      q: event.target.value || undefined,
                    })
                  }
                />
              </InputGroup>
              <span role="status" className="text-sm text-muted-foreground">
                {count} {count === 1 ? "gap" : "gaps"}
              </span>
              {filtered && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => updateFilters({})}
                >
                  Clear filters
                </Button>
              )}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
              {filters.map(([key, title, all]) => {
                const options = new Map<string, string>();
                if (key === "status")
                  for (const value of [
                    "open",
                    "in_progress",
                    "dismissed",
                    "resolved",
                  ])
                    options.set(value, label(value));
                for (const item of items)
                  for (const value of values(item, key))
                    options.set(
                      value,
                      key === "assignee" && item.assignee
                        ? item.assignee.name
                        : label(value),
                    );
                return (
                  <label
                    key={key}
                    className="grid min-w-0 gap-1 text-xs font-medium"
                  >
                    <span className="text-muted-foreground">{title}</span>
                    <NativeSelect
                      className="w-full min-w-0"
                      value={search[key] ?? ""}
                      onChange={(event) => {
                        updateFilters({
                          ...search,
                          [key]: event.target.value || undefined,
                        });
                      }}
                    >
                      <NativeSelectOption value="">{all}</NativeSelectOption>
                      {[...options].map(([value, text]) => (
                        <NativeSelectOption key={value} value={value}>
                          {text}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </label>
                );
              })}
            </div>
            {canEdit && selection.length > 0 && (
              <GapSelection
                key={workspaceId}
                workspaceId={workspaceId}
                selection={selection}
                items={items}
                clear={() => setSelection([])}
              />
            )}
            {!sorted.length && (
              <div className="mt-6 flex items-center gap-3 text-sm">
                {filtered
                  ? "No gaps match these filters."
                  : "No unresolved gaps."}
              </div>
            )}
            {sorted.map(({ feature, findings }) => (
              <section key={feature?.id ?? ""} className="mt-7">
                <h2 className="mb-2 text-base font-semibold [overflow-wrap:anywhere]">
                  {feature?.title ?? "Unlinked"}
                </h2>
                <div className="@container divide-y border-y">
                  {findings.map((gap) => (
                    <div
                      className="flex items-center gap-3 transition-colors hover:bg-muted/50 has-[[aria-checked=true]]:bg-primary/5 motion-reduce:transition-none"
                      key={gap.id}
                    >
                      {canEdit &&
                        (gap.status === "open" ||
                          gap.status === "in_progress") && (
                          <Checkbox
                            aria-label={`Select ${gap.evidence.title}`}
                            checked={selection.some(
                              (item) => item.id === gap.id,
                            )}
                            onCheckedChange={(checked) => {
                              const item = {
                                id: gap.id,
                                version: gap.version,
                                requestId: createUuid(),
                              };
                              setSelection((current) =>
                                checked
                                  ? [...current, item]
                                  : current.filter(
                                      (entry) => entry.id !== gap.id,
                                    ),
                              );
                            }}
                          />
                        )}
                      <Link
                        id={`gap-${gap.id}`}
                        to="/$workspaceSlug/gaps/$gapId"
                        params={{ workspaceSlug, gapId: gap.id }}
                        search={search}
                        resetScroll={false}
                        className="flex min-w-0 flex-1 items-center gap-2 py-3 text-start text-sm focus-visible:outline-2 focus-visible:outline-ring"
                        state={() => ({
                          fromGapList: true,
                          gapListScroll: window.scrollY,
                        })}
                      >
                        <span className="grid min-w-0 flex-1 grid-cols-[1fr_auto] gap-x-4 gap-y-1 [overflow-wrap:anywhere] @3xl:grid-cols-[1fr_18rem_5rem] @3xl:items-center">
                          <span className="font-semibold">
                            {gap.evidence.title}
                          </span>
                          <span className="col-span-full text-muted-foreground @3xl:col-span-1 @3xl:col-start-1">
                            {gap.reason}
                          </span>
                          <span className="col-span-full grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground @3xl:col-span-1 @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1">
                            <span>{label(gap.kind)}</span>
                            <span
                              className={
                                gap.impact === "High" ? "text-warning" : ""
                              }
                            >
                              {gap.impact} impact
                            </span>
                            <span>{gap.assignee?.name ?? "Unassigned"}</span>
                            <span>
                              {gap.designEvidence
                                ? "Penpot"
                                : gap.deliveryEvidence
                                  ? "Delivery"
                                  : gap.relatedEvidence?.code
                                    ? "Application code"
                                    : label(gap.documentType)}
                            </span>
                          </span>
                          <span className="col-start-2 row-start-1 text-end text-xs leading-5 font-medium @3xl:col-start-3 @3xl:row-span-2 @3xl:row-start-1">
                            {label(gap.status)}
                          </span>
                        </span>
                        <ChevronRightIcon className="size-4 text-muted-foreground" />
                      </Link>
                    </div>
                  ))}
                </div>
              </section>
            ))}
            {canEdit && selection.length > 0 && <div className="h-20" />}
          </>
        )}
      </section>
    </WorkspaceShell>
  );
}
