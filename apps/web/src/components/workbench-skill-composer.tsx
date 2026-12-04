import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpIcon,
  BookOpenIcon,
  ImagePlusIcon,
  Minimize2Icon,
  SquareIcon,
  XIcon,
} from "lucide-react";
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
import { WorkbenchImageLightbox } from "@/components/workbench-image-lightbox";
import {
  buildComposerMenuItems,
  detectComposerTrigger,
  parseCompactCommand,
  replaceComposerTrigger,
  type ComposerMenuItem,
  type ComposerSkill,
} from "@/lib/composer-skills";
import {
  extractClipboardImageFiles,
  WORKBENCH_IMAGE_ACCEPT,
  type StagedWorkbenchImage,
} from "@/lib/workbench-images";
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
  const hasCommands = items.some((item) => item.kind === "command");

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(
      "[data-highlighted='true']",
    );
    active?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex, items.length]);

  return (
    <div
      role="listbox"
      aria-label={hasCommands ? "Commands and skills" : "Skills"}
      className="absolute inset-x-0 bottom-full z-30 mb-1.5 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-md"
    >
      <div className="flex items-center justify-between border-b bg-muted/40 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
        <span>{hasCommands ? "Commands & Skills" : "Skills"}</span>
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
                  {item.kind === "command" ? (
                    <Minimize2Icon className="size-3.5" />
                  ) : (
                    <BookOpenIcon className="size-3.5" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono font-medium text-foreground">
                      {item.label}
                    </span>
                    {item.kind === "skill" &&
                    item.skill.name.toLowerCase() !==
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
                  {item.kind === "command" ? "Command" : item.skill.source}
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
  images,
  onAddImages,
  onRemoveImage,
  imageError,
  dragActive = false,
  skills,
  busy,
  hasPendingApproval,
  queuedInputs,
  isSending,
  isAborting,
  isCompacting = false,
  modelPicker,
  permissionModePicker,
  onSend,
  onAbort,
  onCompact,
}: {
  workspaceId: string;
  value: string;
  onChange: (next: string) => void;
  images: readonly StagedWorkbenchImage[];
  onAddImages: (files: File[]) => void;
  onRemoveImage: (id: string) => void;
  imageError?: string | null;
  dragActive?: boolean;
  skills: readonly ComposerSkill[];
  busy: boolean;
  hasPendingApproval: boolean;
  queuedInputs: number;
  isSending: boolean;
  isAborting: boolean;
  isCompacting?: boolean;
  modelPicker: ReactNode;
  permissionModePicker?: ReactNode;
  onSend: (input: { content: string; mode: "steer" | "follow-up" }) => void;
  onAbort: () => void;
  onCompact?: (instructions?: string) => void;
}) {
  const [cursor, setCursor] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(
    null,
  );
  const [menuHighlight, setMenuHighlight] = useState(0);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const hasDraft = Boolean(value.trim() || images.length > 0);

  const rawTrigger = detectComposerTrigger(value, cursor);
  const triggerKey = rawTrigger
    ? `${rawTrigger.kind}:${rawTrigger.rangeStart}`
    : null;
  const activeTrigger =
    rawTrigger && triggerKey !== dismissedTriggerKey ? rawTrigger : null;
  const menuItems = activeTrigger
    ? buildComposerMenuItems(activeTrigger, skills, {
        enableCompact: Boolean(onCompact),
      })
    : [];
  const showSkillMenu =
    activeTrigger !== null &&
    (activeTrigger.kind === "skill" || menuItems.length > 0);
  const clampedHighlight =
    menuItems.length > 0 ? Math.min(menuHighlight, menuItems.length - 1) : 0;
  const isCompactDraft = Boolean(
    onCompact && images.length === 0 && parseCompactCommand(value),
  );
  const isSubmitting = isSending || isCompacting;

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
    const replacement =
      item.kind === "command" ? `/${item.command} ` : `$${item.skill.id} `;
    const replaced = replaceComposerTrigger(value, activeTrigger, replacement);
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
    if (isSubmitting) return;
    const trimmed = value.trim();
    if (!trimmed && images.length === 0) return;
    setDismissedTriggerKey(null);
    setCursor(0);
    setMenuHighlight(0);
    const compact =
      onCompact && images.length === 0 ? parseCompactCommand(trimmed) : null;
    if (compact && onCompact) {
      onCompact(compact.instructions);
      return;
    }
    onSend({ content: trimmed, mode });
  };

  return (
    <div className="relative">
      <input
        ref={fileInputRef}
        type="file"
        accept={WORKBENCH_IMAGE_ACCEPT}
        multiple
        className="hidden"
        aria-label="Attach images"
        onChange={(e) => {
          const files = e.currentTarget.files
            ? Array.from(e.currentTarget.files)
            : [];
          if (files.length > 0) onAddImages(files);
          e.currentTarget.value = "";
        }}
      />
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
      <InputGroup
        className={cn(
          "rounded-xl bg-card shadow-xs transition-shadow",
          dragActive && "ring-2 ring-primary/60",
        )}
      >
        {images.length > 0 ? (
          <InputGroupAddon
            align="block-start"
            className="flex flex-wrap gap-2 px-3 pt-2.5 pb-1"
          >
            {images.map((img, idx) => (
              <div
                key={img.id}
                className="group relative size-16 shrink-0 overflow-hidden rounded-lg border bg-muted/40"
              >
                <button
                  type="button"
                  onClick={() => setPreviewIndex(idx)}
                  aria-label={`Preview ${img.name}`}
                  className="block size-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <img
                    src={img.previewUrl}
                    alt={img.name}
                    className="size-full object-cover"
                  />
                </button>
                <button
                  type="button"
                  disabled={isSending}
                  onClick={() => onRemoveImage(img.id)}
                  aria-label={`Remove ${img.name}`}
                  className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-background/90 text-foreground shadow-xs ring-1 ring-border opacity-90 transition-opacity hover:bg-background focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            ))}
          </InputGroupAddon>
        ) : null}
        <InputGroupTextarea
          ref={textareaRef}
          rows={2}
          placeholder={
            hasPendingApproval
              ? "Resolve this approval request to continue"
              : busy
                ? "Steer the agent, paste/drop images, type / or $ for skills, @ for files..."
                : "Ask a follow-up, paste or drop images, type / or $ for skills, or @ for files..."
          }
          value={value}
          onPaste={(e) => {
            if (isSending) return;
            const pastedImages = extractClipboardImageFiles(e.clipboardData);
            if (pastedImages.length === 0) return;
            const hasText = Boolean(e.clipboardData?.getData("text/plain"));
            if (!hasText) e.preventDefault();
            onAddImages(pastedImages);
          }}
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
                const selectedItem = menuItems[clampedHighlight];
                if (selectedItem) {
                  if (
                    e.key === "Enter" &&
                    selectedItem.kind === "command" &&
                    isCompactDraft
                  ) {
                    submit("follow-up");
                  } else {
                    selectMenuItem(selectedItem);
                  }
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
            if (e.key === "Enter" && !e.shiftKey && hasDraft && !isSending) {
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
            {permissionModePicker}
            <InputGroupButton
              type="button"
              size="sm"
              variant="ghost"
              disabled={isSending}
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach image"
              title="Attach images (PNG, JPEG, WebP, GIF)"
              className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <ImagePlusIcon className="size-3.5" />
              <span className="hidden sm:inline">Image</span>
              {images.length > 0 ? (
                <span className="font-mono text-[10px] opacity-70">
                  {images.length}
                </span>
              ) : null}
            </InputGroupButton>
            {skills.length > 0 ? (
              <InputGroupButton
                type="button"
                size="sm"
                variant="ghost"
                disabled={isSubmitting}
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
              {dragActive
                ? "Drop images to attach"
                : isCompactDraft
                  ? "Enter to compact"
                  : queuedInputs
                    ? `${queuedInputs} queued`
                    : hasPendingApproval && !hasDraft
                      ? "Approval needed"
                      : busy
                        ? hasDraft
                          ? "Enter to steer"
                          : "Running"
                        : "Enter to send"}
            </InputGroupText>
          </div>
          <div className="flex items-center gap-1.5">
            {busy && hasDraft && !isCompactDraft ? (
              <InputGroupButton
                variant="ghost"
                size="sm"
                disabled={isSubmitting}
                onClick={() => submit("follow-up")}
              >
                Queue
              </InputGroupButton>
            ) : null}
            {busy && !hasDraft ? (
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
                aria-label={
                  isCompactDraft
                    ? "Compact context"
                    : busy
                      ? "Steer agent"
                      : "Send message"
                }
                disabled={!hasDraft || isSubmitting}
                onClick={() => submit(busy ? "steer" : "follow-up")}
              >
                {isSubmitting ? (
                  <Spinner />
                ) : (
                  <ArrowUpIcon className="size-4" />
                )}
              </InputGroupButton>
            )}
          </div>
        </InputGroupAddon>
      </InputGroup>
      {imageError ? (
        <p className="mt-1.5 text-xs text-destructive" role="alert">
          {imageError}
        </p>
      ) : null}
      <WorkbenchImageLightbox
        images={images.map((img) => ({ src: img.previewUrl, alt: img.name }))}
        index={previewIndex}
        onIndexChange={setPreviewIndex}
        onClose={() => setPreviewIndex(null)}
      />
    </div>
  );
}
