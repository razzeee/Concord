import { useNavigate, useSearch } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeftIcon, ChevronRightIcon } from "lucide-react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import * as concord from "@/api/generated/concord";
import { FindGaps } from "@/components/find-gaps";
import { GapActions, ReportGapDialog } from "@/components/gap-triage";
import { GapRemedies } from "@/components/gap-remedies";
import { GapSelection, type SelectedGap } from "@/components/gap-selection";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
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
import { SourceLink } from "@/penpot";

type Gap = concord.GetApiWorkspacesWorkspaceIdGapsQueryResult["items"][number];

export function useGaps(
  workspace: ReturnType<typeof useWorkspace>["data"],
  refetchInterval = 30_000,
) {
  return concord.useGetApiWorkspacesWorkspaceIdGaps(workspace?.id ?? "", {
    query: {
      enabled: Boolean(
        workspace?.capabilities.includes("product") && !workspace.inheritedOnly,
      ),
      refetchInterval,
      retry: false,
    },
  });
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
type Search = Partial<Record<Filter | "gap", string>>;

export function gapSearch(raw: Record<string, unknown>): Search {
  const search: Search = {};
  for (const [key] of filters)
    if (typeof raw[key] === "string") search[key] = raw[key];
  if (typeof raw.gap === "string") search.gap = raw.gap;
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

const narrow = window.matchMedia("(width < 640px)");
function watchWidth(update: () => void) {
  narrow.addEventListener("change", update);
  return () => narrow.removeEventListener("change", update);
}

function GapDetails({ gap }: { gap: Gap }) {
  const { workspaceId } = useWorkspaceRoute();
  const design = gap.designEvidence;
  const citations: Gap["relatedEvidence"][] = [
    gap.evidence,
    gap.relatedEvidence,
  ];
  return (
    <div className="grid min-w-0 gap-5 text-sm [overflow-wrap:anywhere]">
      <div>
        <p aria-live="polite" className="mb-2 text-xs text-muted-foreground">
          {label(gap.kind)} · {label(gap.status)} ·{" "}
          {gap.assignee?.name ?? "Unassigned"}
        </p>
        <p>{gap.reason}</p>
      </div>
      <section className="grid gap-2">
        <h2 className="font-semibold">{gap.impact} impact</h2>
        <p>{gap.impactReason}</p>
        <p className="text-muted-foreground">{gap.uncertainty}</p>
      </section>
      <section className="grid gap-3">
        <h2 className="font-semibold">
          {gap.relatedEvidence?.code
            ? "Published context and application code"
            : "Published evidence"}
        </h2>
        {citations.map(
          (citation) =>
            citation && (
              <blockquote
                className="grid gap-1 border-s-2 ps-3"
                key={citation.path}
              >
                <p className="font-medium">{citation.title}</p>
                {citation.code ? (
                  <code className="whitespace-pre-wrap">{citation.quote}</code>
                ) : citation.quote !== citation.title ? (
                  <p>{citation.quote}</p>
                ) : null}
                <code className="text-xs text-muted-foreground">
                  {citation.path}
                  {citation.code && `:${citation.code.line}`}
                  <br />
                  {citation.revision}
                </code>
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
              <code className="text-xs text-muted-foreground">
                {record.revision}
              </code>
            </div>
          ))}
        </section>
      )}
      {gap.proposal && (
        <section>
          <h2 className="mb-1 font-semibold">Linked work</h2>
          <a className="text-primary underline" href={gap.proposal.href}>
            {label(gap.proposal.kind)} #{gap.proposal.draftNumber}
          </a>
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
          <code className="text-xs text-muted-foreground">
            {gap.verification.revision}
          </code>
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
  const { workspaceId } = useWorkspaceRoute();
  const { data: workspace } = useWorkspace(workspaceId);
  const query = useGaps(workspace, 3000);
  const [selection, setSelection] = useState<SelectedGap[]>([]);
  const canEdit =
    workspace?.actions.includes("product.use") && !workspace.archivedAt;
  const search = useSearch({ from: "/app/$workspaceSlug/gaps" });
  const navigate = useNavigate({ from: "/$workspaceSlug/gaps" });
  const items =
    query.isEnabled && !query.isError ? (query.data?.items ?? []) : [];
  const selected = items.find((item) => item.id === search.gap);
  const mobile = useSyncExternalStore(watchWidth, () => narrow.matches);
  const origin = useRef<{ button: HTMLButtonElement; scroll: number } | null>(
    null,
  );
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (search.gap && selected?.id && mobile) {
      window.scrollTo(0, 0);
      back.current?.focus({ preventScroll: true });
    } else if (!search.gap && origin.current) {
      window.scrollTo(0, origin.current.scroll);
      origin.current.button.focus({ preventScroll: true });
      origin.current = null;
    }
  }, [search.gap, selected?.id, mobile]);
  function close() {
    if (origin.current) window.history.back();
    else {
      const { gap: _gap, ...filters } = search;
      void navigate({ search: filters, replace: true });
    }
  }
  const groups = new Map<
    string,
    { feature: Gap["feature"]; findings: Gap[] }
  >();
  for (const item of items) {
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
  return (
    <WorkspaceShell workspace={workspace} active="gaps" title="Gaps">
      {selected && mobile && (
        <article className={pagePad}>
          <Button ref={back} variant="ghost" size="sm" onClick={close}>
            <ArrowLeftIcon data-icon="inline-start" /> Back to gaps
          </Button>
          <h1 className="my-4 text-xl font-semibold [overflow-wrap:anywhere]">
            {selected.evidence.title}
          </h1>
          <GapDetails gap={selected} />
        </article>
      )}
      <section className={pagePad} hidden={!!selected && mobile}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className={pageTitle}>Gaps</h1>
          {query.isEnabled && (
            <div className="flex items-center gap-2">
              <FindGaps workspaceId={workspaceId} />
              {workspace?.actions.includes("product.use") &&
                !workspace.archivedAt && (
                  <ReportGapDialog
                    workspaceId={workspaceId}
                    onReported={(gap) =>
                      void navigate({ search: { ...search, gap } })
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
            <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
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
                        setSelection([]);
                        void navigate({
                          search: {
                            ...search,
                            [key]: event.target.value || undefined,
                          },
                          replace: true,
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
                {items.length ? (
                  <>
                    No gaps match these filters.
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void navigate({ search: {}, replace: true })
                      }
                    >
                      Clear filters
                    </Button>
                  </>
                ) : (
                  "No unresolved gaps."
                )}
              </div>
            )}
            {sorted.map(({ feature, findings }) => (
              <section key={feature?.id ?? ""} className="mt-7">
                <h2 className="mb-2 text-base font-semibold [overflow-wrap:anywhere]">
                  {feature?.title ?? "Unlinked"}
                </h2>
                <div className="divide-y border-y">
                  {findings.map((gap) => (
                    <div className="flex items-center gap-3" key={gap.id}>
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
                                requestId: crypto.randomUUID(),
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
                      <button
                        type="button"
                        className="flex w-full items-center gap-3 py-3 text-start text-sm hover:bg-muted/50 focus-visible:outline-ring"
                        onClick={(event) => {
                          origin.current = {
                            button: event.currentTarget,
                            scroll: window.scrollY,
                          };
                          void navigate({
                            search: { ...search, gap: gap.id },
                            resetScroll: false,
                          });
                        }}
                      >
                        <span className="grid min-w-0 flex-1 gap-1 [overflow-wrap:anywhere]">
                          <span className="font-medium">
                            {gap.evidence.title}
                          </span>
                          <span className="text-muted-foreground">
                            {gap.reason}
                          </span>
                          <span className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
                            <span>{label(gap.kind)}</span>
                            <span
                              className={
                                gap.impact === "High" ? "text-warning" : ""
                              }
                            >
                              {gap.impact} impact
                            </span>
                            <span>{gap.assignee?.name ?? "Unassigned"}</span>
                          </span>
                        </span>
                        <span className="text-xs font-medium">
                          {label(gap.status)}
                        </span>
                        <ChevronRightIcon className="size-4 text-muted-foreground" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            ))}
            {canEdit && selection.length > 0 && <div className="h-20" />}
          </>
        )}
      </section>
      {!mobile && selected && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          <SheetContent className="overflow-y-auto p-6 data-[side=right]:sm:max-w-lg">
            <SheetTitle className="pe-8 [overflow-wrap:anywhere]">
              {selected.evidence.title}
            </SheetTitle>
            <GapDetails gap={selected} />
          </SheetContent>
        </Sheet>
      )}
    </WorkspaceShell>
  );
}
