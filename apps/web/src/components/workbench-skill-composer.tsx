import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpIcon, BookOpenIcon, SquareIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import {
  ComposerMentionMenu,
  useComposerMentions,
} from "@/components/composer-mention-menu";
import {
  buildComposerMenuItems,
  detectComposerTrigger,
  replaceComposerTrigger,
  type ComposerMenuItem,
  type ComposerSkill,
} from "@/lib/composer-skills";
import { cn } from "@/lib/utils";

export function ComposerSkillMenu({
  items,
  highlightedIndex,
  onHighlight,
  onSelect,
}: {
  items: readonly ComposerMenuItem[];
  highlightedIndex: number;
  onHighlight: (index: number) => void;
  onSelect: (item: ComposerMenuItem) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(
      "[data-highlighted='true']",
    );
    active?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex, items.length]);

  return (
    <div
      role="listbox"
      aria-label="Skills"
      className="absolute inset-x-0 bottom-full z-30 mb-1.5 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-md"
    >
      <div className="flex items-center justify-between border-b bg-muted/40 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
        <span>Skills</span>
        <span className="font-mono text-[10px]">
          ↑↓ navigate · Enter/Tab select · Esc close
        </span>
      </div>
      <div ref={listRef} className="max-h-60 overflow-y-auto p-1">
        {items.length === 0 ? (
          <div className="px-2.5 py-4 text-center text-xs text-muted-foreground">
            No matching skills
          </div>
        ) : (
          items.map((item, idx) => {
            const highlighted = idx === highlightedIndex;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={highlighted}
                data-highlighted={highlighted ? "true" : undefined}
                onMouseEnter={() => onHighlight(idx)}
                onMouseDown={(e) => {
                  // Keep focus in the composer textarea when clicking an option.
                  e.preventDefault();
                  onSelect(item);
                }}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                  highlighted
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-muted/70",
                )}
              >
                <span className="mt-0.5 shrink-0 text-muted-foreground">
                  <BookOpenIcon className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono font-medium text-foreground">
                      {item.label}
                    </span>
                    {item.skill.name.toLowerCase() !==
                    item.skill.id.toLowerCase() ? (
                      <span className="truncate text-[11px] text-muted-foreground">
                        {item.skill.name}
                      </span>
                    ) : null}
                  </span>
                  {item.description ? (
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {item.description}
                    </span>
                  ) : null}
                </span>
                <Badge
                  variant="outline"
                  className="mt-0.5 h-4 shrink-0 px-1.5 text-[10px] capitalize"
                >
                  {item.skill.source}
                </Badge>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

export function WorkbenchSkillComposer({
  workspaceId,
  value,
  onChange,
  skills,
  busy,
  hasPendingApproval,
  queuedInputs,
  isSending,
  isAborting,
  modelPicker,
  onSend,
  onAbort,
}: {
  workspaceId: string;
  value: string;
  onChange: (next: string) => void;
  skills: readonly ComposerSkill[];
  busy: boolean;
  hasPendingApproval: boolean;
  queuedInputs: number;
  isSending: boolean;
  isAborting: boolean;
  modelPicker: ReactNode;
  onSend: (input: { content: string; mode: "steer" | "follow-up" }) => void;
  onAbort: () => void;
}) {
  const [cursor, setCursor] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(
    null,
  );
  const [menuHighlight, setMenuHighlight] = useState(0);

  const rawTrigger = detectComposerTrigger(value, cursor);
  const triggerKey = rawTrigger
    ? `${rawTrigger.kind}:${rawTrigger.rangeStart}`
    : null;
  const activeTrigger =
    rawTrigger && triggerKey !== dismissedTriggerKey ? rawTrigger : null;
  const menuItems = activeTrigger
    ? buildComposerMenuItems(activeTrigger, skills)
    : [];
  const showSkillMenu =
    activeTrigger !== null &&
    (activeTrigger.kind === "skill" || menuItems.length > 0);
  const clampedHighlight =
    menuItems.length > 0 ? Math.min(menuHighlight, menuItems.length - 1) : 0;

  const mentions = useComposerMentions({
    workspaceId,
    value,
    onChange,
    enabled: !showSkillMenu,
    cursor,
    onCursorChange: setCursor,
  });
  const textareaRef = mentions.textareaRef;

  const focusAt = (cursorPos: number) => {
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(cursorPos, cursorPos);
    });
  };

  const selectMenuItem = (item: ComposerMenuItem) => {
    if (!activeTrigger) return;
    const replaced = replaceComposerTrigger(
      value,
      activeTrigger,
      `$${item.skill.id} `,
    );
    onChange(replaced.text);
    setCursor(replaced.cursor);
    setDismissedTriggerKey(null);
    setMenuHighlight(0);
    focusAt(replaced.cursor);
  };

  const openSkillPicker = () => {
    const el = textareaRef.current;
    const pos = el ? (el.selectionStart ?? value.length) : value.length;
    const needsSpace = pos > 0 && !/\s/.test(value[pos - 1]!);
    const insertion = needsSpace ? " $" : "$";
    const nextText = `${value.slice(0, pos)}${insertion}${value.slice(pos)}`;
    const nextCursor = pos + insertion.length;
    onChange(nextText);
    setCursor(nextCursor);
    setDismissedTriggerKey(null);
    setMenuHighlight(0);
    focusAt(nextCursor);
  };

  const submit = (mode: "steer" | "follow-up") => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setDismissedTriggerKey(null);
    setCursor(0);
    setMenuHighlight(0);
    onSend({ content: trimmed, mode });
  };

  return (
    <div className="relative">
      {showSkillMenu ? (
        <ComposerSkillMenu
          items={menuItems}
          highlightedIndex={clampedHighlight}
          onHighlight={setMenuHighlight}
          onSelect={selectMenuItem}
        />
      ) : mentions.activeMention ? (
        <ComposerMentionMenu
          items={mentions.items}
          activeIndex={mentions.activeIndex}
          isFetching={mentions.isFetching}
          query={mentions.activeMention.query}
          onHover={mentions.setActiveIndex}
          onSelect={mentions.select}
        />
      ) : null}
      <InputGroup className="rounded-xl bg-card shadow-xs">
        <InputGroupTextarea
          ref={textareaRef}
          rows={2}
          placeholder={
            hasPendingApproval
              ? "Resolve this approval request to continue"
              : busy
                ? "Steer the agent, type / or $ for skills, @ for files/symbols, or press Stop..."
                : "Ask a follow-up, type / or $ for skills, or @ to mention files/symbols..."
          }
          value={value}
          onChange={(e) => {
            const nextValue = e.target.value;
            const nextCursor = e.target.selectionStart ?? nextValue.length;
            const nextTrigger = detectComposerTrigger(nextValue, nextCursor);
            const nextKey = nextTrigger
              ? `${nextTrigger.kind}:${nextTrigger.rangeStart}`
              : null;
            if (
              dismissedTriggerKey !== null &&
              nextKey !== dismissedTriggerKey
            ) {
              setDismissedTriggerKey(null);
            }
            mentions.handleChange(nextValue, nextCursor);
            setCursor(nextCursor);
            setMenuHighlight(0);
          }}
          onClick={(e) => {
            setCursor(e.currentTarget.selectionStart ?? value.length);
          }}
          onKeyUp={(e) => {
            if (
              !showSkillMenu &&
              !mentions.activeMention &&
              (e.key === "ArrowUp" || e.key === "ArrowDown")
            ) {
              setCursor(e.currentTarget.selectionStart ?? value.length);
              return;
            }
            mentions.handleKeyUp(e);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (showSkillMenu) {
              if (e.key === "ArrowDown" && menuItems.length > 0) {
                e.preventDefault();
                setMenuHighlight((prev) => (prev + 1) % menuItems.length);
                return;
              }
              if (e.key === "ArrowUp" && menuItems.length > 0) {
                e.preventDefault();
                setMenuHighlight(
                  (prev) => (prev - 1 + menuItems.length) % menuItems.length,
                );
                return;
              }
              if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                e.preventDefault();
                if (menuItems.length > 0) {
                  selectMenuItem(menuItems[clampedHighlight]!);
                }
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedTriggerKey(triggerKey);
                return;
              }
            } else if (mentions.handleKeyDown(e)) {
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && value.trim()) {
              e.preventDefault();
              submit(busy ? "steer" : "follow-up");
            }
          }}
        />
        <InputGroupAddon
          align="block-end"
          className="flex-wrap justify-between gap-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            {modelPicker}
            {skills.length > 0 ? (
              <InputGroupButton
                type="button"
                size="sm"
                variant="ghost"
                disabled={isSending}
                onClick={openSkillPicker}
                aria-label="Insert skill"
                title="Invoke a skill ($ or /)"
                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                <BookOpenIcon className="size-3.5" />
                Skills
                <span className="font-mono text-[10px] opacity-70">
                  {skills.length}
                </span>
              </InputGroupButton>
            ) : null}
            <InputGroupText className="font-mono text-[.68rem]">
              {queuedInputs
                ? `${queuedInputs} queued`
                : hasPendingApproval && !value.trim()
                  ? "Approval needed"
                  : busy
                    ? value.trim()
                      ? "Enter to steer"
                      : "Running"
                    : "Enter to send"}
            </InputGroupText>
          </div>
          <div className="flex items-center gap-1.5">
            {busy && value.trim() ? (
              <InputGroupButton
                variant="ghost"
                size="sm"
                disabled={isSending}
                onClick={() => submit("follow-up")}
              >
                Queue
              </InputGroupButton>
            ) : null}
            {busy && !value.trim() ? (
              <InputGroupButton
                variant="destructive"
                size="icon-sm"
                className="rounded-full"
                aria-label="Stop run"
                disabled={isAborting}
                onClick={onAbort}
              >
                <SquareIcon className="size-3.5" />
              </InputGroupButton>
            ) : (
              <InputGroupButton
                variant="default"
                size="icon-sm"
                className="rounded-full"
                aria-label={busy ? "Steer agent" : "Send message"}
                disabled={!value.trim() || isSending}
                onClick={() => submit(busy ? "steer" : "follow-up")}
              >
                {isSending ? <Spinner /> : <ArrowUpIcon className="size-4" />}
              </InputGroupButton>
            )}
          </div>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
