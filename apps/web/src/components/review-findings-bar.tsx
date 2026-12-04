import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
} from "lucide-react";
import { RelativeTime } from "@/components/relative-time";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ReviewFindingFilter = "all" | "open" | "resolved";

export function ReviewFindingsBar({
  mergeAdvice,
  summary,
  model,
  verifierModel,
  createdAt,
  totalCount,
  openCount,
  resolvedCount,
  filteredCount,
  activeIndex,
  filter,
  showInline,
  showSummary,
  onFilterChange,
  onStep,
  onToggleInline,
  onToggleSummary,
  className,
}: {
  mergeAdvice: string;
  summary: string;
  model: string;
  verifierModel?: string | null;
  createdAt: string;
  totalCount: number;
  openCount: number;
  resolvedCount: number;
  filteredCount: number;
  activeIndex: number;
  filter: ReviewFindingFilter;
  showInline: boolean;
  showSummary: boolean;
  onFilterChange: (filter: ReviewFindingFilter) => void;
  onStep: (delta: number) => void;
  onToggleInline: () => void;
  onToggleSummary: () => void;
  className?: string;
}) {
  return (
    <div className={cn("shrink-0 border-b bg-muted/35 px-5 py-2.5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <span
              className={cn(
                "size-2 rounded-full",
                openCount > 0 ? "bg-destructive" : "bg-success",
              )}
              aria-hidden="true"
            />
            {mergeAdvice}
          </span>
          {totalCount > 0 ? (
            <div className="flex items-center gap-1">
              {(
                [
                  { key: "all", label: `All (${totalCount})` },
                  { key: "open", label: `Open (${openCount})` },
                  { key: "resolved", label: `Resolved (${resolvedCount})` },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.key}
                  type="button"
                  onClick={() => onFilterChange(pill.key)}
                  className={cn(
                    "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums",
                    filter === pill.key
                      ? "border-foreground/20 bg-foreground text-background"
                      : "border-border/80 bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {filteredCount > 0 ? (
            <div className="inline-flex items-center rounded-md border border-border/80 bg-card p-0.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 w-6 p-0"
                onClick={() => onStep(-1)}
                aria-label="Previous review finding"
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <span className="px-1.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                {activeIndex === -1 ? 1 : activeIndex + 1} / {filteredCount}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 w-6 p-0"
                onClick={() => onStep(1)}
                aria-label="Next review finding"
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </div>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            aria-pressed={showInline}
            onClick={onToggleInline}
          >
            {showInline ? (
              <EyeOffIcon className="size-3.5" />
            ) : (
              <EyeIcon className="size-3.5" />
            )}
            {showInline ? "Hide inline" : "Show inline"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            aria-expanded={showSummary}
            onClick={onToggleSummary}
          >
            Summary
            <ChevronDownIcon
              className={cn(
                "size-3.5 transition-transform",
                showSummary && "rotate-180",
              )}
            />
          </Button>
        </div>
      </div>

      {showSummary ? (
        <div className="mt-2.5 flex flex-col gap-1.5 border-t border-border/70 pt-2.5 text-xs">
          <p className="max-w-[78ch] leading-relaxed text-foreground/85">
            {summary}
          </p>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted-foreground">
            <span>{model}</span>
            {verifierModel ? <span>verifier {verifierModel}</span> : null}
            <RelativeTime iso={createdAt} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
