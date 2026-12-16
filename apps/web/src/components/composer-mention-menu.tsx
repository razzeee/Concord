import { omitUndefined } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { CodeMentionItem } from "@concord/contracts";
import { Code2Icon, FileTextIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  applyMention,
  findActiveMention,
  mentionKey,
} from "./composer-mentions";

export function useComposerMentions({
  workspaceId,
  threadId,
  value,
  onChange,
  enabled,
  cursor: controlledCursor,
  onCursorChange,
}: {
  workspaceId: string;
  threadId?: string | undefined;
  value: string;
  onChange: (next: string) => void;
  enabled: boolean;
  cursor?: number;
  onCursorChange?: (cursor: number) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [uncontrolledCursor, setUncontrolledCursor] = useState(0);
  const cursor = controlledCursor ?? uncontrolledCursor;
  const setCursor = (next: number) => {
    if (onCursorChange) {
      onCursorChange(next);
    } else {
      setUncontrolledCursor(next);
    }
  };
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const rawMention = enabled ? findActiveMention(value, cursor) : null;
  const activeMention =
    rawMention && rawMention.start !== dismissedStart ? rawMention : null;

  const query = concord.useGetApiWorkspacesWorkspaceIdCodeMentions(
    workspaceId,
    omitUndefined({
      q: activeMention?.query || undefined,
      limit: "12",
      threadId,
    }),
    {
      query: {
        enabled: Boolean(activeMention),
        placeholderData: (prev) => prev,
        staleTime: 15_000,
      },
    },
  );

  const items = query.data?.items ?? [];
  const clampedIndex =
    items.length > 0 ? Math.min(activeIndex, items.length - 1) : 0;

  function select(item: CodeMentionItem) {
    if (!activeMention) return;
    const next = applyMention(value, activeMention, item);
    onChange(next.value);
    setCursor(next.cursor);
    setDismissedStart(null);
    setActiveIndex(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.cursor, next.cursor);
      }
    });
  }

  function handleChange(nextValue: string, selectionStart: number | null) {
    const nextCursor = selectionStart ?? nextValue.length;
    onChange(nextValue);
    setCursor(nextCursor);
    const nextMention = findActiveMention(nextValue, nextCursor);
    if (dismissedStart !== null && nextMention?.start !== dismissedStart) {
      setDismissedStart(null);
    }
    setActiveIndex(0);
  }

  function handleCursorSync(selectionStart: number | null) {
    setCursor(selectionStart ?? value.length);
  }

  const MENTION_NAV_KEYS = new Set([
    "ArrowDown",
    "ArrowUp",
    "Enter",
    "Tab",
    "Escape",
  ]);

  function handleKeyUp(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (MENTION_NAV_KEYS.has(event.key)) return;
    handleCursorSync(event.currentTarget.selectionStart);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!activeMention || event.nativeEvent.isComposing) return false;
    if (event.key === "ArrowDown" && items.length > 0) {
      event.preventDefault();
      setActiveIndex((i) => (i + 1) % items.length);
      return true;
    }
    if (event.key === "ArrowUp" && items.length > 0) {
      event.preventDefault();
      setActiveIndex((i) => (i - 1 + items.length) % items.length);
      return true;
    }
    if (event.key === "Tab" && !items.length) return false;
    if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
      event.preventDefault();
      if (items.length > 0) {
        select(items[clampedIndex]!);
      }
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissedStart(activeMention.start);
      return true;
    }
    return false;
  }

  return {
    textareaRef,
    activeMention,
    items,
    activeIndex: clampedIndex,
    isFetching: query.isFetching,
    setActiveIndex,
    select,
    handleChange,
    handleCursorSync,
    handleKeyUp,
    handleKeyDown,
  };
}

export function ComposerMentionMenu({
  items,
  activeIndex,
  isFetching,
  query,
  onHover,
  onSelect,
}: {
  items: CodeMentionItem[];
  activeIndex: number;
  isFetching: boolean;
  query: string;
  onHover: (index: number) => void;
  onSelect: (item: CodeMentionItem) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(
      "[data-highlighted='true']",
    );
    active?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label="Files and symbols"
      className="absolute right-0 bottom-full left-0 z-30 mb-1.5 max-h-64 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
    >
      {items.length > 0 ? (
        items.map((item, index) => {
          const selected = index === activeIndex;
          return (
            <button
              key={mentionKey(item)}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={selected}
              data-highlighted={selected ? "true" : undefined}
              onMouseEnter={() => onHover(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                onSelect(item);
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                selected
                  ? "bg-accent text-accent-foreground"
                  : "hover:bg-muted/70",
              )}
            >
              {item.kind === "file" ? (
                <>
                  <span className="flex min-w-0 items-center gap-2">
                    <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono text-xs">
                      {item.path}
                    </span>
                  </span>
                  {item.language ? (
                    <Badge variant="outline" className="shrink-0 font-mono">
                      {item.language}
                    </Badge>
                  ) : null}
                </>
              ) : (
                <>
                  <span className="flex min-w-0 items-center gap-2">
                    <Code2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono text-xs font-medium">
                      {item.name}
                    </span>
                    <Badge variant="outline" className="shrink-0 font-mono">
                      {item.symbolKind.replaceAll("_", " ")}
                    </Badge>
                  </span>
                  <span className="shrink-0 truncate font-mono text-2xs text-muted-foreground tabular-nums">
                    {item.path}:{item.startLine}
                  </span>
                </>
              )}
            </button>
          );
        })
      ) : (
        <p className="px-2.5 py-2 text-xs text-muted-foreground">
          {isFetching
            ? "Searching indexed files and symbols..."
            : query
              ? `No indexed files or symbols match "${query}".`
              : "No indexed files or symbols available yet."}
        </p>
      )}
    </div>
  );
}
