import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { parsePatchFiles } from "@pierre/diffs";
import { FindingEvidence } from "@/components/finding-evidence";
import { AskAgentToFixButton } from "@/components/ask-agent-to-fix-button";
import {
  FileDiff,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  type SelectedLineRange,
} from "@pierre/diffs/react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  MinusCircleIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { CodeBlockCopyButton } from "@/components/ui/code-block";
import {
  anchorFindingToFileDiff,
  compareSeverity,
  findingMatchesFile,
  formatLineRange,
  normalizeDiffPath,
  type AnchoredDiffFinding,
  type DiffReviewFinding,
  type ReviewFindingDecision,
  type ReviewFindingSeverity,
} from "@/lib/diff-annotations";
import { cn } from "@/lib/utils";

export type { DiffReviewFinding, ReviewFindingDecision, ReviewFindingSeverity };

function subscribeTheme(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

const SEVERITY_STYLE: Record<
  ReviewFindingSeverity,
  { rail: string; dot: string; label: string; badge: string }
> = {
  critical: {
    rail: "bg-destructive",
    dot: "bg-destructive",
    label: "Critical",
    badge: "text-destructive bg-destructive/10 border-destructive/25",
  },
  high: {
    rail: "bg-destructive/85",
    dot: "bg-destructive/85",
    label: "High",
    badge: "text-destructive bg-destructive/10 border-destructive/20",
  },
  medium: {
    rail: "bg-warning",
    dot: "bg-warning",
    label: "Medium",
    badge: "text-warning bg-warning/10 border-warning/25",
  },
  low: {
    rail: "bg-primary/75",
    dot: "bg-primary/75",
    label: "Low",
    badge: "text-primary bg-primary/10 border-primary/20",
  },
};

interface AnnotationGroup {
  items: AnchoredDiffFinding[];
}

function InlineDiffFindingCard({
  item,
  isActive,
  canDecide,
  deciding = false,
  onSelect,
  onDecide,
  onAskAgent,
  renderFindingActions,
}: {
  item: AnchoredDiffFinding;
  isActive: boolean;
  canDecide?: boolean;
  deciding?: boolean;
  onSelect?: ((findingId: string) => void) | undefined;
  onDecide?:
    ((findingId: string, decision: ReviewFindingDecision) => void) | undefined;
  onAskAgent?: ((finding: DiffReviewFinding) => void) | undefined;
  renderFindingActions?:
    ((finding: DiffReviewFinding) => ReactNode) | undefined;
}) {
  const { finding, outsideHunk } = item;
  const isResolved = finding.decision !== "open";
  const [expanded, setExpanded] = useState(!isResolved);
  const style = SEVERITY_STYLE[finding.severity];

  // Auto-expand when navigated to via the finding stepper.
  const isExpanded = !isResolved || expanded || isActive;

  if (isResolved && !isExpanded) {
    return (
      <div
        data-finding-id={finding.id}
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/75 bg-muted/45 px-3 py-1.5 font-sans text-xs text-muted-foreground transition-colors",
          isActive && "ring-2 ring-primary/45",
        )}
      >
        <button
          type="button"
          onClick={() => {
            setExpanded(true);
            onSelect?.(finding.id);
          }}
          className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-foreground"
        >
          <ChevronRightIcon className="size-3.5 shrink-0" />
          {finding.decision === "fixed" ? (
            <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
          ) : (
            <MinusCircleIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="shrink-0 font-medium capitalize text-foreground/75">
            {finding.decision}
          </span>
          <span className="truncate line-through decoration-muted-foreground/50">
            {finding.title}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {formatLineRange(finding.startLine, finding.endLine)}
          </span>
        </button>
        {canDecide && onDecide ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            disabled={deciding}
            onClick={() => onDecide(finding.id, "open")}
          >
            <RotateCcwIcon className="size-3" />
            Reopen
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-finding-id={finding.id}
      onClick={() => onSelect?.(finding.id)}
      className={cn(
        "relative overflow-hidden rounded-md border bg-card font-sans text-card-foreground transition-shadow",
        isActive
          ? "border-primary/55 ring-1 ring-primary/30 shadow-xs"
          : "border-border/85",
        isResolved && "opacity-85",
      )}
    >
      <div
        className={cn(
          "absolute inset-y-0 left-0 w-[3px]",
          isResolved ? "bg-muted-foreground/40" : style.rail,
        )}
        aria-hidden="true"
      />
      <div className="flex flex-col gap-2 py-2.5 pr-3.5 pl-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-sm border px-1.5 py-0.5 text-[11px] font-medium leading-none",
                isResolved
                  ? "border-border bg-muted text-muted-foreground"
                  : style.badge,
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  isResolved ? "bg-muted-foreground/60" : style.dot,
                )}
                aria-hidden="true"
              />
              {style.label}
            </span>
            <span className="text-[13px] font-semibold leading-snug text-foreground">
              {finding.title}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {formatLineRange(finding.startLine, finding.endLine)}
            </span>
            {outsideHunk ? (
              <span className="rounded-sm bg-muted px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">
                {!finding.citationVerified || !finding.citation
                  ? "Unverified location"
                  : "Outside diff hunk"}
              </span>
            ) : null}
            {isResolved ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-[11px] text-muted-foreground"
                onClick={(event) => {
                  event.stopPropagation();
                  setExpanded(false);
                }}
                aria-label="Collapse resolved finding"
              >
                <ChevronDownIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </div>

        <p className="max-w-[74ch] whitespace-pre-wrap text-[13px] leading-[1.55] text-foreground/85">
          {finding.body}
        </p>
        <FindingEvidence
          verificationReason={finding.verificationReason}
          {...(finding.verifiersConfirmed !== undefined
            ? { verifiersConfirmed: finding.verifiersConfirmed }
            : {})}
          citation={outsideHunk ? finding.citation : null}
          rechecks={finding.rechecks}
        />

        <div
          className="mt-0.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/55 pt-2"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            {finding.verifiersConfirmed && finding.verifiersConfirmed > 0 ? (
              <span className="inline-flex items-center gap-1">
                <ShieldCheckIcon className="size-3 text-success" />
                {finding.citationVerified == null
                  ? "Reported confirmations:"
                  : "Verified by"}{" "}
                {finding.verifiersConfirmed}{" "}
                {finding.citationVerified != null &&
                  (finding.verifiersConfirmed === 1 ? "pass" : "passes")}
              </span>
            ) : (
              <span>AI code review</span>
            )}
            {isResolved ? (
              <span className="inline-flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 font-medium capitalize text-muted-foreground">
                {finding.decision === "fixed" ? (
                  <CheckCircle2Icon className="size-3 text-success" />
                ) : (
                  <MinusCircleIcon className="size-3" />
                )}
                {finding.decision}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {isResolved ? (
              canDecide && onDecide ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 gap-1 px-2 text-[11px]"
                  disabled={deciding}
                  onClick={() => onDecide(finding.id, "open")}
                >
                  <RotateCcwIcon className="size-3" />
                  Reopen
                </Button>
              ) : null
            ) : (
              <>
                {renderFindingActions?.(finding)}
                {onAskAgent ? (
                  <AskAgentToFixButton onClick={() => onAskAgent(finding)} />
                ) : null}
                {canDecide && onDecide ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px] text-foreground hover:bg-success/10 hover:text-success"
                      disabled={deciding}
                      onClick={() => onDecide(finding.id, "fixed")}
                    >
                      Mark fixed
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                      disabled={deciding}
                      onClick={() => onDecide(finding.id, "dismissed")}
                    >
                      Dismiss
                    </Button>
                  </>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function UnifiedDiffViewer({
  diff,
  selectedFile,
  split = false,
  findings,
  activeFindingId,
  showFindings = true,
  canDecide = false,
  deciding = false,
  onDecideFinding,
  onSelectFinding,
  onAskAgent,
  renderFindingActions,
}: {
  diff: string;
  selectedFile?: string | null;
  split?: boolean;
  findings?: DiffReviewFinding[];
  activeFindingId?: string | null;
  showFindings?: boolean;
  canDecide?: boolean;
  deciding?: boolean;
  onDecideFinding?: (
    findingId: string,
    decision: ReviewFindingDecision,
  ) => void;
  onSelectFinding?: (findingId: string) => void;
  onAskAgent?: ((finding: DiffReviewFinding) => void) | undefined;
  renderFindingActions?:
    ((finding: DiffReviewFinding) => ReactNode) | undefined;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const files = useMemo(() => {
    try {
      return parsePatchFiles(diff).flatMap((patch) => patch.files);
    } catch {
      return [];
    }
  }, [diff]);
  const dark = useSyncExternalStore(subscribeTheme, () =>
    document.documentElement.classList.contains("dark"),
  );
  const [wrap, setWrap] = useState(false);

  const normalizedSelectedFile = selectedFile
    ? normalizeDiffPath(selectedFile)
    : null;
  const visible = normalizedSelectedFile
    ? files.filter(
        (file) =>
          normalizeDiffPath(file.name) === normalizedSelectedFile ||
          (file.prevName
            ? normalizeDiffPath(file.prevName) === normalizedSelectedFile
            : false),
      )
    : files;

  const { byFile, unmatchedFindings } = useMemo(() => {
    const fileMap = new Map<
      string,
      {
        annotations: DiffLineAnnotation<AnnotationGroup>[];
        anchored: AnchoredDiffFinding[];
      }
    >();
    if (!showFindings || !findings?.length) {
      return { byFile: fileMap, unmatchedFindings: [] as DiffReviewFinding[] };
    }

    const matchedIds = new Set<string>();
    for (const file of files) {
      const fileFindings = findings
        .filter((finding) => findingMatchesFile(finding, file))
        .sort(
          (a, b) =>
            a.startLine - b.startLine ||
            compareSeverity(a.severity, b.severity),
        );

      const anchoredList = fileFindings.map((finding) => {
        matchedIds.add(finding.id);
        return anchorFindingToFileDiff(finding, file);
      });

      const grouped = new Map<
        string,
        {
          side: "additions" | "deletions";
          lineNumber: number;
          items: AnchoredDiffFinding[];
        }
      >();
      for (const anchored of anchoredList) {
        const key = `${anchored.side}:${anchored.lineNumber}`;
        const bucket = grouped.get(key);
        if (bucket) {
          bucket.items.push(anchored);
        } else {
          grouped.set(key, {
            side: anchored.side,
            lineNumber: anchored.lineNumber,
            items: [anchored],
          });
        }
      }

      const annotations: DiffLineAnnotation<AnnotationGroup>[] = Array.from(
        grouped.values(),
      ).map((bucket) => ({
        side: bucket.side,
        lineNumber: bucket.lineNumber,
        metadata: { items: bucket.items },
      }));

      fileMap.set(file.name, { annotations, anchored: anchoredList });
    }

    const unmatched = findings.filter((finding) => !matchedIds.has(finding.id));
    return { byFile: fileMap, unmatchedFindings: unmatched };
  }, [files, findings, showFindings]);

  useEffect(() => {
    if (!activeFindingId || !containerRef.current) return;
    const escaped =
      typeof CSS !== "undefined" && CSS.escape
        ? CSS.escape(activeFindingId)
        : activeFindingId;
    const target = containerRef.current.querySelector<HTMLElement>(
      `[data-finding-id="${escaped}"]`,
    );
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeFindingId, selectedFile]);

  if (!visible.length && (selectedFile || !unmatchedFindings.length)) {
    return (
      <pre className="overflow-auto whitespace-pre-wrap text-xs">
        {diff || "No byte changes."}
      </pre>
    );
  }

  return (
    <div ref={containerRef} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 items-center justify-end gap-2">
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}
        >
          Wrap lines
        </Button>
        <CodeBlockCopyButton value={diff} aria-label="Copy patch" />
      </div>

      {!selectedFile && showFindings && unmatchedFindings.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border/80 bg-muted/30 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Findings on files outside this diff ({unmatchedFindings.length})
            </span>
          </div>
          <div className="flex flex-col gap-2">
            {unmatchedFindings.map((finding) => (
              <div key={finding.id} className="flex flex-col gap-1">
                <code className="font-mono text-[11px] text-muted-foreground">
                  {finding.filePath}
                </code>
                <InlineDiffFindingCard
                  item={{
                    finding,
                    side: "additions",
                    lineNumber: 0,
                    outsideHunk: true,
                  }}
                  isActive={activeFindingId === finding.id}
                  canDecide={canDecide}
                  deciding={deciding}
                  onSelect={onSelectFinding}
                  onDecide={onDecideFinding}
                  onAskAgent={onAskAgent}
                  renderFindingActions={renderFindingActions}
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {visible.map((file) => {
        const entry = byFile.get(file.name);
        const fileAnnotations = entry?.annotations;
        const anchoredList = entry?.anchored ?? [];
        const activeAnchored = activeFindingId
          ? anchoredList.find(
              (item) =>
                item.finding.id === activeFindingId && !item.outsideHunk,
            )
          : undefined;
        const selectedLines: SelectedLineRange | null = activeAnchored
          ? {
              start: activeAnchored.finding.startLine,
              end: Math.max(
                activeAnchored.finding.startLine,
                activeAnchored.finding.endLine,
              ),
              side: activeAnchored.side,
              endSide: activeAnchored.side,
            }
          : null;

        const openCount = anchoredList.filter(
          (item) => item.finding.decision === "open",
        ).length;
        const resolvedCount = anchoredList.length - openCount;
        const highestOpen = anchoredList
          .filter((item) => item.finding.decision === "open")
          .sort((a, b) =>
            compareSeverity(a.finding.severity, b.finding.severity),
          )[0]?.finding.severity;

        return (
          <FileDiff<AnnotationGroup>
            key={file.name}
            fileDiff={file}
            {...(fileAnnotations?.length
              ? { lineAnnotations: fileAnnotations }
              : {})}
            selectedLines={selectedLines}
            options={{
              diffStyle: split ? "split" : "unified",
              lineDiffType: "word",
              diffIndicators: "classic",
              themeType: dark ? "dark" : "light",
              overflow: wrap ? "wrap" : "scroll",
            }}
            {...(anchoredList.length > 0
              ? {
                  renderHeaderMetadata: (_fileDiff: FileDiffMetadata) => (
                    <div className="flex items-center gap-1.5 font-sans">
                      {openCount > 0 && highestOpen ? (
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums",
                            SEVERITY_STYLE[highestOpen].badge,
                          )}
                        >
                          <span
                            className={cn(
                              "size-1.5 rounded-full",
                              SEVERITY_STYLE[highestOpen].dot,
                            )}
                            aria-hidden="true"
                          />
                          {openCount} {openCount === 1 ? "finding" : "findings"}
                        </span>
                      ) : resolvedCount > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-sm border border-border bg-muted px-1.5 py-0.5 text-[11px] font-medium leading-none text-muted-foreground tabular-nums">
                          <CheckCircle2Icon className="size-3 text-success" />
                          {resolvedCount} resolved
                        </span>
                      ) : null}
                    </div>
                  ),
                }
              : {})}
            {...(fileAnnotations?.length
              ? {
                  renderAnnotation: (annotation) => {
                    const items = annotation.metadata?.items;
                    if (!items?.length) return null;
                    return (
                      <div className="sticky left-0 flex w-full max-w-[min(100%,calc(100vw-5.5rem))] flex-col gap-2 border-y border-border/70 bg-muted/25 px-3 py-2.5 md:max-w-full">
                        {items.map((item) => (
                          <InlineDiffFindingCard
                            key={item.finding.id}
                            item={item}
                            isActive={activeFindingId === item.finding.id}
                            canDecide={canDecide}
                            deciding={deciding}
                            onSelect={onSelectFinding}
                            onDecide={onDecideFinding}
                            onAskAgent={onAskAgent}
                            renderFindingActions={renderFindingActions}
                          />
                        ))}
                      </div>
                    );
                  },
                }
              : {})}
          />
        );
      })}
    </div>
  );
}
