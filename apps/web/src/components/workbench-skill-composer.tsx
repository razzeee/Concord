import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircleIcon,
  ArrowUpIcon,
  BookOpenIcon,
  FileIcon,
  LightbulbIcon,
  Minimize2Icon,
  PaperclipIcon,
  RotateCcwIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/components/ui/attachment";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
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
  extractClipboardFiles,
  formatWorkbenchAttachmentSize,
  maybeCreateLargePasteFile,
  type StagedWorkbenchFile,
} from "@/lib/workbench-files";
import { type StagedWorkbenchImage } from "@/lib/workbench-images";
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
      <div className="flex items-center justify-between border-b bg-muted/40 px-2.5 py-1.5 text-2xs font-medium text-muted-foreground">
        <span>{hasCommands ? "Commands & Skills" : "Skills"}</span>
        <span className="font-mono text-3xs">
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
                tabIndex={-1}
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
                      <span className="truncate text-2xs text-muted-foreground">
                        {item.skill.name}
                      </span>
                    ) : null}
                  </span>
                  {item.description ? (
                    <span className="mt-0.5 block truncate text-2xs text-muted-foreground">
                      {item.description}
                    </span>
                  ) : null}
                </span>
                <Badge
                  variant="outline"
                  className="mt-0.5 h-4 shrink-0 px-1.5 text-3xs capitalize"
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
  threadId,
  value,
  onChange,
  images,
  files = [],
  onAddFiles,
  onRemoveImage,
  onRemoveFile,
  onRetryFile,
  attachmentError,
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
  threadId?: string;
  value: string;
  onChange: (next: string) => void;
  images: readonly StagedWorkbenchImage[];
  files?: readonly StagedWorkbenchFile[];
  onAddFiles: (files: File[]) => void;
  onRemoveImage: (id: string) => void;
  onRemoveFile?: (id: string) => void;
  onRetryFile?: (id: string) => void;
  attachmentError?: string | null;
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
  const [focused, setFocused] = useState(false);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(
    null,
  );
  const [menuHighlight, setMenuHighlight] = useState(0);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const hasUploadingFiles = files.some((f) => f.status === "uploading");
  const hasFailedFiles = files.some((f) => f.status === "error");
  const hasReadyFiles = files.some((f) => f.status === "ready");
  const hasAttachments = images.length > 0 || files.length > 0;
  const hasDraft = Boolean(
    value.trim() || images.length > 0 || files.length > 0,
  );
  const canSubmit =
    Boolean(value.trim() || images.length > 0 || hasReadyFiles) &&
    !hasUploadingFiles &&
    !hasFailedFiles;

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
    onCompact && !hasAttachments && parseCompactCommand(value),
  );
  const isSubmitting = isSending || isCompacting;

  const mentions = useComposerMentions({
    workspaceId,
    threadId,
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

  const submit = (mode: "steer" | "follow-up") => {
    if (isSubmitting || !canSubmit) return;
    const trimmed = value.trim();
    if (!trimmed && images.length === 0 && !hasReadyFiles) return;
    setDismissedTriggerKey(null);
    setCursor(0);
    setMenuHighlight(0);
    const compact =
      onCompact && !hasAttachments ? parseCompactCommand(trimmed) : null;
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
        multiple
        className="hidden"
        aria-label="Attach files"
        onChange={(e) => {
          const picked = e.currentTarget.files
            ? Array.from(e.currentTarget.files)
            : [];
          if (picked.length > 0) onAddFiles(picked);
          e.currentTarget.value = "";
        }}
      />
      {focused && showSkillMenu ? (
        <ComposerSkillMenu
          items={menuItems}
          highlightedIndex={clampedHighlight}
          onHighlight={setMenuHighlight}
          onSelect={selectMenuItem}
        />
      ) : focused && mentions.activeMention ? (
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
          "rounded-xl bg-card shadow-xs transition-shadow has-disabled:bg-card has-disabled:opacity-100 dark:has-disabled:bg-input/30",
          dragActive && "ring-2 ring-primary/60",
        )}
      >
        {hasAttachments ? (
          <InputGroupAddon
            align="block-start"
            className="max-h-32 w-full min-w-0 overflow-y-auto px-3 pt-2.5 pb-1"
          >
            <AttachmentGroup className="w-full gap-2 py-0">
              {images.map((img, idx) => (
                <Attachment
                  key={img.id}
                  size="xs"
                  state={isSending ? "uploading" : "done"}
                  className="max-w-52"
                >
                  <AttachmentTrigger
                    onClick={() => setPreviewIndex(idx)}
                    aria-label={`Preview ${img.name}`}
                    className="cursor-zoom-in"
                  />
                  <AttachmentMedia variant="image">
                    <img src={img.previewUrl} alt={img.name} />
                  </AttachmentMedia>
                  <AttachmentContent>
                    <AttachmentTitle>{img.name}</AttachmentTitle>
                  </AttachmentContent>
                  <AttachmentActions>
                    <AttachmentAction
                      type="button"
                      disabled={isSending}
                      onClick={() => onRemoveImage(img.id)}
                      aria-label={`Remove ${img.name}`}
                    >
                      <XIcon />
                    </AttachmentAction>
                  </AttachmentActions>
                </Attachment>
              ))}
              {files.map((file) => (
                <Attachment
                  key={file.id}
                  size="xs"
                  state={
                    file.status === "uploading"
                      ? "uploading"
                      : file.status === "error"
                        ? "error"
                        : "done"
                  }
                  className="max-w-64"
                >
                  <AttachmentMedia variant="icon">
                    {file.status === "uploading" ? (
                      <Spinner />
                    ) : file.status === "error" ? (
                      <AlertCircleIcon />
                    ) : (
                      <FileIcon />
                    )}
                  </AttachmentMedia>
                  <AttachmentContent>
                    <AttachmentTitle>{file.name}</AttachmentTitle>
                    <AttachmentDescription>
                      {file.status === "uploading"
                        ? `Uploading ${file.progress}%`
                        : file.status === "error"
                          ? file.error || "Upload failed"
                          : formatWorkbenchAttachmentSize(file.sizeBytes)}
                    </AttachmentDescription>
                  </AttachmentContent>
                  <AttachmentActions>
                    {file.status === "error" && onRetryFile ? (
                      <AttachmentAction
                        type="button"
                        disabled={isSending}
                        onClick={() => onRetryFile(file.id)}
                        aria-label={`Retry uploading ${file.name}`}
                      >
                        <RotateCcwIcon />
                      </AttachmentAction>
                    ) : null}
                    {onRemoveFile ? (
                      <AttachmentAction
                        type="button"
                        disabled={isSending}
                        onClick={() => onRemoveFile(file.id)}
                        aria-label={`Remove ${file.name}`}
                      >
                        <XIcon />
                      </AttachmentAction>
                    ) : null}
                  </AttachmentActions>
                </Attachment>
              ))}
            </AttachmentGroup>
          </InputGroupAddon>
        ) : null}
        <InputGroupTextarea
          ref={textareaRef}
          aria-label="Message the agent"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className="max-h-[25dvh] overflow-y-auto max-lg:[@media(max-height:36rem)]:max-h-16"
          rows={2}
          placeholder={
            hasPendingApproval
              ? "Resolve this approval request to continue"
              : busy
                ? "Steer the agent. Use / or $ for skills and @ for files."
                : "Ask a follow-up. Use / or $ for skills and @ for files."
          }
          value={value}
          onPaste={(e) => {
            if (isSending) return;
            const pastedFiles = extractClipboardFiles(e.clipboardData);
            if (pastedFiles.length > 0) {
              const hasText = Boolean(e.clipboardData?.getData("text/plain"));
              if (!hasText) e.preventDefault();
              onAddFiles(pastedFiles);
              return;
            }
            const pastedText = e.clipboardData?.getData("text/plain");
            if (pastedText) {
              const largeFile = maybeCreateLargePasteFile(pastedText);
              if (largeFile) {
                e.preventDefault();
                onAddFiles([largeFile]);
              }
            }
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
              if (e.key === "Tab" && (e.shiftKey || !menuItems.length)) return;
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
            if (e.key === "Enter" && !e.shiftKey && canSubmit && !isSending) {
              e.preventDefault();
              submit(busy ? "steer" : "follow-up");
            }
          }}
        />
        <InputGroupAddon align="block-end" className="justify-between gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-y-1 sm:gap-x-1">
            <div className="grid min-w-0 grid-cols-1 empty:hidden max-sm:max-w-1/2">
              {modelPicker}
            </div>
            {permissionModePicker}
            <Tooltip>
              <TooltipTrigger
                render={
                  <InputGroupButton
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isSending}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Attach files"
                    className="text-xs text-muted-foreground hover:text-foreground"
                  />
                }
              >
                <PaperclipIcon className="size-3.5" />
                <span className="hidden sm:inline">Attach</span>
                {images.length + files.length > 0 ? (
                  <span className="font-mono text-3xs opacity-70">
                    {images.length + files.length}
                  </span>
                ) : null}
              </TooltipTrigger>
              <TooltipContent>
                Attach, paste or drop files up to 50 MB each
              </TooltipContent>
            </Tooltip>
            {!busy && !hasDraft && !hasPendingApproval && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <InputGroupButton
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={isSending}
                      aria-label="Suggested prompts"
                      title="Suggested prompts"
                    />
                  }
                >
                  <LightbulbIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start">
                  {[
                    "Run tests and fix any failures",
                    "Review the current diff for edge cases",
                    "Summarize what changed so far",
                  ].map((content) => (
                    <DropdownMenuItem
                      key={content}
                      onSelect={() => onSend({ content, mode: "follow-up" })}
                    >
                      {content}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <InputGroupText className="wrap-anywhere text-xs">
              {dragActive ? (
                "Drop files to attach"
              ) : hasUploadingFiles ? (
                "Uploading files..."
              ) : hasFailedFiles ? (
                "Retry or remove failed uploads"
              ) : isCompactDraft ? (
                "Enter to compact"
              ) : queuedInputs ? (
                `${queuedInputs} queued`
              ) : hasPendingApproval && !hasDraft ? (
                "Approval needed"
              ) : busy ? (
                canSubmit ? (
                  "Enter to steer"
                ) : (
                  "Running"
                )
              ) : (
                <span className="hidden sm:inline">Enter to send</span>
              )}
            </InputGroupText>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {busy && canSubmit && !isCompactDraft ? (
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
                disabled={!canSubmit || isSubmitting}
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
      {attachmentError ? (
        <p className="mt-1.5 text-xs text-destructive" role="alert">
          {attachmentError}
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
