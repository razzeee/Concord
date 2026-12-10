import { useEffect, useMemo, useRef, useState } from "react";
import remarkGfm from "remark-gfm";
import { Streamdown } from "streamdown";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
  FileWarningIcon,
  LayersIcon,
  PencilLineIcon,
  PlusIcon,
  SparklesIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  buildStoryInlineFindings,
  parseStoryBlocks,
  type StoryAiReport,
  type StoryFindingCategory,
  type StoryInlineFinding,
  type StorySectionKey,
  type StoryTextBlock,
} from "@/lib/story-annotations";
import { cn } from "@/lib/utils";

type FilterKey = "all" | "gaps" | "conflicts" | "risks" | "recommendations";

const CATEGORY_STYLE: Record<
  StoryFindingCategory,
  {
    rail: string;
    dot: string;
    badge: string;
    mark: string;
    markActive: string;
    label: string;
  }
> = {
  requirement_conflict: {
    rail: "bg-destructive",
    dot: "bg-destructive",
    badge: "border-destructive/25 bg-destructive/10 text-destructive",
    mark: "bg-destructive/12 border-b-2 border-destructive/65 text-foreground",
    markActive:
      "bg-destructive/22 border-b-2 border-destructive text-foreground",
    label: "Requirement conflict",
  },
  design_conflict: {
    rail: "bg-destructive/85",
    dot: "bg-destructive/85",
    badge: "border-destructive/25 bg-destructive/10 text-destructive",
    mark: "bg-destructive/10 border-b-2 border-destructive/60 text-foreground",
    markActive:
      "bg-destructive/20 border-b-2 border-destructive text-foreground",
    label: "Design conflict",
  },
  risk: {
    rail: "bg-warning",
    dot: "bg-warning",
    badge: "border-warning/30 bg-warning/10 text-warning",
    mark: "bg-warning/14 border-b-2 border-warning/70 text-foreground",
    markActive: "bg-warning/25 border-b-2 border-warning text-foreground",
    label: "Risk",
  },
  acceptance_gap: {
    rail: "bg-primary",
    dot: "bg-primary",
    badge: "border-primary/25 bg-primary/10 text-primary",
    mark: "bg-primary/10 border-b-2 border-primary/60 text-foreground",
    markActive: "bg-primary/20 border-b-2 border-primary text-foreground",
    label: "Acceptance criteria gap",
  },
  recommendation: {
    rail: "bg-primary/70",
    dot: "bg-primary/70",
    badge: "border-border bg-secondary text-secondary-foreground",
    mark: "bg-primary/10 border-b-2 border-primary/50 text-foreground",
    markActive: "bg-primary/20 border-b-2 border-primary text-foreground",
    label: "Suggestion",
  },
};

function matchesFilter(
  finding: StoryInlineFinding,
  filter: FilterKey,
): boolean {
  if (filter === "all") return true;
  if (filter === "gaps") return finding.category === "acceptance_gap";
  if (filter === "conflicts")
    return (
      finding.category === "requirement_conflict" ||
      finding.category === "design_conflict"
    );
  if (filter === "risks") return finding.category === "risk";
  if (filter === "recommendations")
    return finding.category === "recommendation";
  return true;
}

function HighlightedBlockText({
  block,
  findings,
  indexById,
  activeFindingId,
  onSelectFinding,
}: {
  block: StoryTextBlock;
  findings: StoryInlineFinding[];
  indexById: Map<string, number>;
  activeFindingId: string | null;
  onSelectFinding: (id: string) => void;
}) {
  // Merge overlapping quote spans into unified proof-marked segments so every
  // anchored finding in the block displays its inline pin.
  const rawRanges = findings
    .filter((f) => f.match !== null)
    .map((f) => ({
      finding: f,
      start: f.match!.start,
      end: f.match!.end,
    }))
    .sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));

  const merged: Array<{
    start: number;
    end: number;
    findings: StoryInlineFinding[];
  }> = [];
  for (const range of rawRanges) {
    const last = merged[merged.length - 1];
    if (last && range.start < last.end) {
      last.end = Math.max(last.end, range.end);
      last.findings.push(range.finding);
    } else {
      merged.push({
        start: range.start,
        end: range.end,
        findings: [range.finding],
      });
    }
  }

  const segments: Array<
    | { kind: "plain"; text: string }
    | { kind: "mark"; text: string; findings: StoryInlineFinding[] }
  > = [];
  let cursor = 0;

  for (const group of merged) {
    if (group.start > cursor) {
      segments.push({
        kind: "plain",
        text: block.text.slice(cursor, group.start),
      });
    }
    segments.push({
      kind: "mark",
      text: block.text.slice(group.start, group.end),
      findings: group.findings,
    });
    cursor = group.end;
  }
  if (cursor < block.text.length) {
    segments.push({ kind: "plain", text: block.text.slice(cursor) });
  }

  return (
    <span className="leading-[1.7] text-foreground">
      {segments.map((seg, idx) => {
        if (seg.kind === "plain") {
          return <span key={idx}>{seg.text}</span>;
        }
        const activeInGroup = seg.findings.find(
          (f) => f.id === activeFindingId,
        );
        const primary = activeInGroup ?? seg.findings[0]!;
        const style = CATEGORY_STYLE[primary.category];
        const isActive = Boolean(activeInGroup);
        return (
          <mark
            key={seg.findings.map((f) => f.id).join("+")}
            onClick={() => onSelectFinding(primary.id)}
            className={cn(
              "cursor-pointer rounded-[2px] px-0.5 py-px transition-colors",
              isActive ? style.markActive : style.mark,
            )}
          >
            {seg.text}
            <span className="ml-1 inline-flex items-center gap-0.5 align-baseline">
              {seg.findings.map((f) => {
                const ordinal = indexById.get(f.id);
                if (ordinal === undefined) return null;
                const fActive = activeFindingId === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelectFinding(f.id);
                    }}
                    aria-label={`Jump to finding ${ordinal + 1}`}
                    className={cn(
                      "inline-flex size-4 -translate-y-0.5 items-center justify-center rounded-full text-[10px] font-semibold leading-none tabular-nums transition-colors",
                      fActive
                        ? "bg-foreground text-background"
                        : "bg-card text-foreground ring-1 ring-border hover:bg-accent",
                    )}
                  >
                    {ordinal + 1}
                  </button>
                );
              })}
            </span>
          </mark>
        );
      })}
    </span>
  );
}

function InlineStoryFindingCard({
  workspaceId,
  finding,
  ordinal,
  isActive,
  disabled,
  applied,
  onSelect,
  onApply,
  onFocusInEditor,
}: {
  workspaceId: string;
  finding: StoryInlineFinding;
  ordinal?: number | undefined;
  isActive: boolean;
  disabled: boolean;
  applied: boolean;
  onSelect: (id: string) => void;
  onApply?: (finding: StoryInlineFinding) => void;
  onFocusInEditor?:
    ((section: StorySectionKey, quote: string) => void) | undefined;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const style = CATEGORY_STYLE[finding.category];
  const isRisk = finding.category === "risk";

  const CategoryIcon =
    finding.category === "risk"
      ? AlertTriangleIcon
      : finding.category === "design_conflict"
        ? LayersIcon
        : finding.category === "requirement_conflict"
          ? FileWarningIcon
          : SparklesIcon;

  const inner = (
    <div
      data-story-finding-id={finding.id}
      onClick={() => onSelect(finding.id)}
      className={cn(
        "relative overflow-hidden rounded-md border bg-card text-card-foreground transition-shadow",
        isActive
          ? "border-primary/55 ring-1 ring-primary/30 shadow-xs"
          : "border-border/85",
      )}
    >
      {!isRisk ? <h5 className="sr-only">{style.label} · AI finding</h5> : null}
      <div
        className={cn("absolute inset-y-0 left-0 w-[3px]", style.rail)}
        aria-hidden="true"
      />
      <div className="flex flex-col gap-2 py-2.5 pr-3.5 pl-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-sm border px-1.5 py-0.5 text-[11px] font-medium leading-none",
                style.badge,
              )}
            >
              <CategoryIcon className="size-3 shrink-0" />
              {style.label}
            </span>
            {finding.category === "recommendation" ? (
              <span className="text-[13px] font-semibold leading-snug text-foreground">
                {finding.title}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <span>AI finding</span>
            {ordinal !== undefined ? (
              <span className="font-mono text-[10.5px] tabular-nums">
                #{ordinal + 1}
              </span>
            ) : null}
          </div>
        </div>

        <p className="max-w-[70ch] text-[13px] leading-[1.55] text-foreground/90">
          {finding.detail}
        </p>

        {finding.draftQuote ? (
          <blockquote className="border-l-2 border-border pl-2.5 text-xs italic leading-relaxed text-muted-foreground">
            {finding.draftQuote}
          </blockquote>
        ) : null}

        {finding.requirement ? (
          <div className="flex flex-col gap-1 rounded-sm border border-border/70 bg-muted/40 px-2.5 py-2 text-xs">
            <blockquote className="leading-relaxed text-foreground/85">
              {finding.requirement.quote}
            </blockquote>
            <small className="break-all font-mono text-[10.5px] text-muted-foreground">
              {finding.requirement.path} @ {finding.contextRevision}
            </small>
          </div>
        ) : null}

        {finding.designObject ? (
          <div className="flex flex-col gap-1 rounded-sm border border-border/70 bg-muted/40 px-2.5 py-2 text-xs">
            <span className="text-[11px] text-muted-foreground">
              Human-confirmed mapping · artifact{" "}
              {finding.designObject.artifactRevision ?? "revision unknown"}
            </span>
            <a
              className="break-all font-mono text-[11px] text-primary underline underline-offset-4"
              href={`/${workspaceSlug}/design-evidence?${new URLSearchParams({
                source: finding.designObject.sourceId,
                snapshot: finding.designObject.snapshotId,
                object: finding.designObject.objectId,
              })}`}
            >
              {finding.designObject.name} · snapshot{" "}
              {finding.designObject.snapshotId} · object{" "}
              {finding.designObject.objectId}
            </a>
          </div>
        ) : null}

        {finding.draftQuote || (finding.addAction && onApply) ? (
          <div
            className="mt-0.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/55 pt-2"
            onClick={(event) => event.stopPropagation()}
          >
            {finding.draftQuote ? (
              <small
                title={`Saved story · ${finding.draftContentHash}`}
                className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground/65"
              >
                Saved story · {finding.draftContentHash}
              </small>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                Advisory suggestion
              </span>
            )}
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {finding.draftQuote && onFocusInEditor ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 shrink-0 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  onClick={() =>
                    onFocusInEditor(finding.targetSection, finding.draftQuote!)
                  }
                >
                  <PencilLineIcon className="size-3" />
                  Edit passage
                </Button>
              ) : null}
              {finding.addAction && onApply ? (
                <Button
                  type="button"
                  variant={applied ? "secondary" : "outline"}
                  size="sm"
                  className="h-6 shrink-0 gap-1 px-2 text-[11px]"
                  disabled={disabled}
                  onClick={() => onApply(finding)}
                >
                  {applied ? (
                    <CheckIcon className="size-3 text-success" />
                  ) : (
                    <PlusIcon className="size-3" />
                  )}
                  {applied ? "Added" : finding.addAction.label}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );

  // Preserve E2E semantic region contract (`region` named "Acceptance criteria gap",
  // "Requirement conflict", "Design conflict", or "Story risks").
  if (isRisk) {
    return inner;
  }
  return <section aria-label={finding.regionLabel}>{inner}</section>;
}

export function AnnotatedStoryPreview({
  workspaceId,
  title,
  description,
  acceptanceCriteria,
  report,
  isStale = false,
  sourcesChanged = false,
  addFinding,
  activeFindingId: controlledActiveFindingId,
  onSelectFinding,
  onFocusInEditor,
  markdownClassName,
}: {
  workspaceId: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  report?: StoryAiReport | null;
  isStale?: boolean;
  sourcesChanged?: boolean;
  addFinding?: ((area: string, text: string) => void) | undefined;
  activeFindingId?: string | null | undefined;
  onSelectFinding?: ((id: string | null) => void) | undefined;
  onFocusInEditor?:
    ((section: StorySectionKey, quote: string) => void) | undefined;
  markdownClassName?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [showInline, setShowInline] = useState(true);
  const [internalActiveFindingId, setInternalActiveFindingId] = useState<
    string | null
  >(null);
  const [appliedIds, setAppliedIds] = useState<Set<string>>(() => new Set());

  const activeFindingId =
    controlledActiveFindingId !== undefined
      ? controlledActiveFindingId
      : internalActiveFindingId;
  const setActiveFindingId = (id: string | null) => {
    if (onSelectFinding) onSelectFinding(id);
    else setInternalActiveFindingId(id);
  };
  const marksVisible = showInline || Boolean(activeFindingId);

  const descriptionBlocks = useMemo(
    () => parseStoryBlocks(description, "description"),
    [description],
  );
  const criteriaBlocks = useMemo(
    () => parseStoryBlocks(acceptanceCriteria, "acceptance_criteria"),
    [acceptanceCriteria],
  );

  const allFindings = useMemo(() => {
    if (!report) return [];
    return buildStoryInlineFindings(report, descriptionBlocks, criteriaBlocks);
  }, [report, descriptionBlocks, criteriaBlocks]);

  const effectiveFilter = useMemo<FilterKey>(() => {
    if (!activeFindingId || filter === "all") return filter;
    const activeFinding = allFindings.find(
      (item) => item.id === activeFindingId,
    );
    if (activeFinding && !matchesFilter(activeFinding, filter)) return "all";
    return filter;
  }, [activeFindingId, allFindings, filter]);

  const visibleFindings = useMemo(
    () => allFindings.filter((item) => matchesFilter(item, effectiveFilter)),
    [allFindings, effectiveFilter],
  );

  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    visibleFindings.forEach((f, idx) => map.set(f.id, idx));
    return map;
  }, [visibleFindings]);

  const counts = useMemo(() => {
    let gaps = 0;
    let conflicts = 0;
    let risks = 0;
    let recommendations = 0;
    for (const item of allFindings) {
      if (item.category === "acceptance_gap") gaps += 1;
      else if (
        item.category === "requirement_conflict" ||
        item.category === "design_conflict"
      )
        conflicts += 1;
      else if (item.category === "risk") risks += 1;
      else if (item.category === "recommendation") recommendations += 1;
    }
    return { gaps, conflicts, risks, recommendations };
  }, [allFindings]);

  const activeIndex = activeFindingId
    ? visibleFindings.findIndex((f) => f.id === activeFindingId)
    : -1;

  function stepFinding(delta: number) {
    if (!visibleFindings.length) return;
    if (!showInline) setShowInline(true);
    const nextIdx =
      activeIndex === -1
        ? delta > 0
          ? 0
          : visibleFindings.length - 1
        : (activeIndex + delta + visibleFindings.length) %
          visibleFindings.length;
    setActiveFindingId(visibleFindings[nextIdx]!.id);
  }

  useEffect(() => {
    if (!activeFindingId || !containerRef.current) return;
    const escaped =
      typeof CSS !== "undefined" && CSS.escape
        ? CSS.escape(activeFindingId)
        : activeFindingId;
    const target = containerRef.current.querySelector<HTMLElement>(
      `[data-story-finding-id="${escaped}"]`,
    );
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeFindingId]);

  const appliedKey = (findingId: string) =>
    `${report?.sessionId ?? ""}:${findingId}`;

  function handleApply(finding: StoryInlineFinding) {
    if (!finding.addAction || !addFinding) return;
    addFinding(finding.addAction.area, finding.addAction.text);
    setAppliedIds((prev) => new Set(prev).add(appliedKey(finding.id)));
  }

  const actionsDisabled = !addFinding || isStale || sourcesChanged;

  function renderFindingsList(items: StoryInlineFinding[]) {
    if (!items.length) return null;
    const riskItems = items.filter((item) => item.category === "risk");
    const nonRiskItems = items.filter((item) => item.category !== "risk");

    return (
      <div className="my-2.5 flex flex-col gap-2">
        {nonRiskItems.map((finding) => (
          <InlineStoryFindingCard
            key={finding.id}
            workspaceId={workspaceId}
            finding={finding}
            ordinal={indexById.get(finding.id)}
            isActive={activeFindingId === finding.id}
            disabled={actionsDisabled}
            applied={appliedIds.has(appliedKey(finding.id))}
            onSelect={setActiveFindingId}
            onApply={handleApply}
            onFocusInEditor={onFocusInEditor}
          />
        ))}
        {riskItems.length > 0 ? (
          <section aria-label="Story risks" className="flex flex-col gap-2">
            {riskItems.map((finding) => (
              <InlineStoryFindingCard
                key={finding.id}
                workspaceId={workspaceId}
                finding={finding}
                ordinal={indexById.get(finding.id)}
                isActive={activeFindingId === finding.id}
                disabled={actionsDisabled}
                applied={appliedIds.has(appliedKey(finding.id))}
                onSelect={setActiveFindingId}
                onApply={handleApply}
                onFocusInEditor={onFocusInEditor}
              />
            ))}
          </section>
        ) : null}
      </div>
    );
  }

  function renderSection(
    section: StorySectionKey,
    blocks: StoryTextBlock[],
    emptyCopy: string,
  ) {
    const sectionFindings = marksVisible
      ? visibleFindings.filter((f) => f.targetSection === section)
      : [];
    const unanchored = sectionFindings.filter((f) => !f.match);

    if (!blocks.length) {
      return (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">{emptyCopy}</p>
          {renderFindingsList(unanchored)}
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-2.5">
        {blocks.map((block) => {
          const blockFindings = sectionFindings.filter(
            (f) =>
              f.match &&
              f.match.section === section &&
              f.match.blockIndex === block.index,
          );
          const hasMarks = blockFindings.length > 0;

          return (
            <div key={`${section}-${block.index}`} className="flex flex-col">
              {hasMarks ? (
                block.kind === "list_item" ? (
                  <div className="flex items-start gap-2.5 text-sm">
                    <span
                      className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/70"
                      aria-hidden="true"
                    />
                    <HighlightedBlockText
                      block={block}
                      findings={blockFindings}
                      indexById={indexById}
                      activeFindingId={activeFindingId}
                      onSelectFinding={setActiveFindingId}
                    />
                  </div>
                ) : (
                  <p className="text-sm">
                    <HighlightedBlockText
                      block={block}
                      findings={blockFindings}
                      indexById={indexById}
                      activeFindingId={activeFindingId}
                      onSelectFinding={setActiveFindingId}
                    />
                  </p>
                )
              ) : (
                <div className={cn("text-sm", markdownClassName)}>
                  <Streamdown
                    mode="static"
                    remarkPlugins={[remarkGfm]}
                    components={{ img: () => null }}
                  >
                    {block.raw}
                  </Streamdown>
                </div>
              )}
              {hasMarks ? (
                <div className={cn(block.kind === "list_item" && "sm:ml-4")}>
                  {renderFindingsList(blockFindings)}
                </div>
              ) : null}
            </div>
          );
        })}
        {renderFindingsList(unanchored)}
      </div>
    );
  }

  const feasibilityLabel = report?.feasibility
    ? report.feasibility === "high_risk"
      ? "High risk"
      : report.feasibility === "ready"
        ? "Ready"
        : "Needs clarification"
    : null;

  const feasibilityDot =
    report?.feasibility === "high_risk"
      ? "bg-destructive"
      : report?.feasibility === "ready"
        ? "bg-success"
        : "bg-warning";

  return (
    <div
      ref={containerRef}
      className="overflow-hidden rounded-lg border bg-card"
    >
      {report && allFindings.length > 0 ? (
        <div className="flex flex-col gap-2.5 border-b border-border/80 bg-muted/35 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {feasibilityLabel ? (
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                  <span
                    className={cn("size-2 rounded-full", feasibilityDot)}
                    aria-hidden="true"
                  />
                  {feasibilityLabel}
                </span>
              ) : null}
              <span className="text-muted-foreground">
                {allFindings.length} AI{" "}
                {allFindings.length === 1 ? "finding" : "findings"} inline
              </span>
            </div>

            <div className="flex items-center gap-1">
              <div className="inline-flex items-center rounded-md border border-border/80 bg-card p-0.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 w-6 p-0"
                  disabled={!visibleFindings.length}
                  onClick={() => stepFinding(-1)}
                  aria-label="Previous story finding"
                >
                  <ChevronLeftIcon className="size-3.5" />
                </Button>
                <span className="px-1.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                  {visibleFindings.length
                    ? `${activeIndex === -1 ? 1 : activeIndex + 1} / ${visibleFindings.length}`
                    : "0 / 0"}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 w-6 p-0"
                  disabled={!visibleFindings.length}
                  onClick={() => stepFinding(1)}
                  aria-label="Next story finding"
                >
                  <ChevronRightIcon className="size-3.5" />
                </Button>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                aria-pressed={marksVisible}
                onClick={() => {
                  if (marksVisible) {
                    setShowInline(false);
                    setActiveFindingId(null);
                  } else {
                    setShowInline(true);
                  }
                }}
              >
                {marksVisible ? (
                  <EyeOffIcon className="size-3.5" />
                ) : (
                  <EyeIcon className="size-3.5" />
                )}
                {marksVisible ? "Hide marks" : "Show marks"}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                {
                  key: "all",
                  label: `All (${allFindings.length})`,
                  show: true,
                },
                {
                  key: "conflicts",
                  label: `Conflicts (${counts.conflicts})`,
                  show: counts.conflicts > 0,
                },
                {
                  key: "gaps",
                  label: `Gaps (${counts.gaps})`,
                  show: counts.gaps > 0,
                },
                {
                  key: "risks",
                  label: `Risks (${counts.risks})`,
                  show: counts.risks > 0,
                },
                {
                  key: "recommendations",
                  label: `Suggestions (${counts.recommendations})`,
                  show: counts.recommendations > 0,
                },
              ] as const
            )
              .filter((pill) => pill.show)
              .map((pill) => (
                <button
                  key={pill.key}
                  type="button"
                  onClick={() => {
                    setFilter(pill.key);
                    setActiveFindingId(null);
                  }}
                  className={cn(
                    "rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors",
                    effectiveFilter === pill.key
                      ? "border-foreground/20 bg-foreground text-background"
                      : "border-border/80 bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  {pill.label}
                </button>
              ))}
          </div>

          {isStale ? (
            <p className="text-[11.5px] text-warning">
              Draft changed after this review ran. Re-run AI review before
              applying findings.
            </p>
          ) : sourcesChanged ? (
            <p className="text-[11.5px] text-warning">
              Indexed sources changed. Re-run AI review before applying
              findings.
            </p>
          ) : null}
        </div>
      ) : null}

      <article className="flex flex-col gap-5 p-5 sm:p-6">
        <h3 className="text-lg font-semibold tracking-tight text-foreground">
          {title || "Untitled story"}
        </h3>

        <div className="flex flex-col gap-2">
          <h4 className="text-xs font-semibold text-muted-foreground">
            Description
          </h4>
          {renderSection(
            "description",
            descriptionBlocks,
            "No description yet.",
          )}
        </div>

        <div className="flex flex-col gap-2 border-t border-border/70 pt-4">
          <h4 className="text-xs font-semibold text-muted-foreground">
            Acceptance criteria
          </h4>
          {renderSection(
            "acceptance_criteria",
            criteriaBlocks,
            "No acceptance criteria yet.",
          )}
        </div>
      </article>
    </div>
  );
}
