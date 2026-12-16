import { formatExactTime } from "@/lib/time";
import * as concord from "@/api/generated/concord";
import { toast } from "@/components/ui/toast";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { omitUndefined, type PatchWorkbenchThread } from "@concord/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import {
  useWorkbenchReadiness,
  WorkspaceSetupHint,
} from "@/components/workspace-readiness";
import { isUuid, useWorkspaceSlug } from "@/lib/workspace-route";
import { createUuid } from "@/lib/uuid";
import { ApiError } from "@/lib/api-client";
import {
  clearFindingSend,
  FindingSendPendingError,
  findingSendKey,
  findingSendLifetimeMs,
  readFindingSend,
  writeFindingSend,
} from "@/lib/finding-request-retry";
import { AssistantMarkdown } from "@/components/assistant-markdown";
import {
  WorkbenchActiveToolsTrace,
  WorkbenchRetryBackoffBanner,
} from "@/components/workbench-live-activity";
import {
  ReviewFindingsBar,
  type ReviewFindingFilter,
} from "@/components/review-findings-bar";
import UnifiedDiffViewer from "@/components/unified-diff-viewer";
import { FindingDecision } from "@/components/finding-decision";
import {
  FindingWorkbench,
  type FindingRequest,
} from "@/components/finding-workbench";
import {
  FindingRecheck,
  type FindingRecheckTarget,
} from "@/components/finding-recheck";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RelativeTime } from "@/components/relative-time";
import { browserForgeUrl } from "@/lib/git-forge";
import { ForgeIssueLinks } from "./forge-issue-links";
import { WorkbenchPrStack } from "./workbench-pr-stack";
import {
  formatFindingFixPrompt,
  findingForDiff,
  normalizeDiffPath,
  summarizeFindingsByFile,
  type DiffReviewFinding,
} from "@/lib/diff-annotations";
import {
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  Code2Icon,
  DownloadIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FileIcon,
  FilePenIcon,
  FileTextIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitForkIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  HelpCircleIcon,
  ImagesIcon,
  MessageSquarePlusIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  Settings2Icon,
  ShieldIcon,
  TerminalIcon,
  Trash2Icon,
  WifiOffIcon,
  WrenchIcon,
  XIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "@/components/ui/avatar";
import { WorkspaceAvatarImage } from "@/components/workspace-avatar-image";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Attachment,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTrigger,
} from "@/components/ui/attachment";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import {
  Message,
  MessageContent,
  MessageHeader,
} from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import {
  AiContextUsage,
  ChangedFilesTree,
  WorkspaceModelPicker,
  type SelectedModel,
} from "@/components/ai-elements";
import {
  NewThreadDialog,
  threadStoryPin,
  type ThreadStory,
} from "@/components/new-thread-dialog";
import { QuestionComposer } from "@/components/question-composer";
import {
  ComposerCommandDock,
  partitionThreadCommands,
  useCommandExpiryClock,
} from "@/components/composer-command-dock";
import {
  WorkbenchPermissionModePicker,
  formatWorkbenchPermissionMode,
} from "@/components/workbench-permission-mode-picker";
import { WorkbenchSkillComposer } from "@/components/workbench-skill-composer";
import { PreviewDialog } from "@/components/workbench-preview";
import { EvidenceDialog } from "@/components/workbench-evidence";
import {
  WorkbenchImageLightbox,
  type LightboxImageItem,
} from "@/components/workbench-image-lightbox";
import { FormattedMessage } from "@/formatted-message";
import { parseMentionContextBlocks } from "@/components/composer-mentions";
import { parseInvokedSkillBlocks } from "@/lib/composer-skills";
import { formatWorkbenchAttachmentSize } from "@/lib/workbench-files";
import { useWorkbenchAttachments } from "@/lib/use-workbench-attachments";
import { hasDraggedFiles } from "@/lib/workbench-images";
import { useWorkbenchTranscript } from "@/lib/use-workbench-transcript";
import { canReadTranscript } from "@/lib/workbench-transcript";
import { sessionOptions, useWorkspace } from "@/lib/page-primitives";
import { ReviewMergeButton } from "./merge-receipt";
import {
  getWorkbenchThreadUnreadState,
  markWorkbenchThreadSeen,
  createThreadSearch,
  readWorkbenchSeenState,
  writeWorkbenchSeenState,
  type ThreadSeenState,
  type ThreadUnreadStatus,
} from "@/lib/workbench-rail";
import type { GetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId200CommandsItem as CommandReceipt } from "@/api/generated/models";
import { cn } from "@/lib/utils";

type InteractiveThreadResponse = Awaited<
  ReturnType<typeof concord.getApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId>
>;
type InteractiveThreadView = InteractiveThreadResponse["view"];
type WorkbenchThreadViewer = InteractiveThreadResponse["viewers"][number];
type NormalizedTranscriptItem = InteractiveThreadView["items"][number];

type PairedToolStep = {
  id: string;
  toolName: string;
  failed?: boolean;
  argsText?: string;
  resultText?: string;
  label: string;
};

type TraceStep = PairedToolStep | { id: string; thought: string };

type GroupedTurn =
  | { kind: "user"; item: NormalizedTranscriptItem }
  | { kind: "assistant"; item: NormalizedTranscriptItem }
  | { kind: "trace"; id: string; steps: TraceStep[] };

function formatThreadAge(iso: string) {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(iso)) / 60000),
  );
  if (minutes === 0) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

function initialsFor(name: string, email?: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
  }
  const source = parts[0] || email || "U";
  return source.slice(0, 2).toUpperCase();
}

function UserAvatar({
  workspaceId,
  user,
  avatarUrl,
}: {
  workspaceId: string;
  user: { id: string; name: string; email?: string };
  avatarUrl?: string | null | undefined;
}) {
  return (
    <Avatar size="sm" className="size-4">
      <WorkspaceAvatarImage
        workspaceId={workspaceId}
        identity={user.id}
        avatarUrl={avatarUrl}
      />
      <AvatarFallback className="bg-primary/10 text-4xs font-semibold text-primary">
        {initialsFor(user.name, user.email)}
      </AvatarFallback>
    </Avatar>
  );
}

function CoViewerPresenceStack({
  workspaceId,
  viewers,
  currentUserId,
  currentAvatarUrl,
}: {
  workspaceId: string;
  viewers: readonly WorkbenchThreadViewer[];
  currentUserId: string;
  currentAvatarUrl?: string | null | undefined;
}) {
  if (!currentUserId) return null;
  const coViewers = viewers.filter((v) => v.id !== currentUserId);
  if (coViewers.length === 0) return null;
  const selfViewer = viewers.find((v) => v.id === currentUserId) ?? null;
  const visible = coViewers.slice(0, 3);
  const overflow = coViewers.length - visible.length;
  const summaryNames = coViewers.map((v) => v.name).join(", ");
  const label =
    coViewers.length === 1
      ? `${coViewers[0]!.name} is also viewing this thread`
      : `${coViewers.length} teammates also viewing: ${summaryNames}`;

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  aria-label={label}
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border bg-background/80 px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                />
              }
            />
          }
        >
          <span
            className="size-1.5 shrink-0 rounded-full bg-success"
            aria-hidden="true"
          />
          <AvatarGroup>
            {visible.map((viewer) => (
              <Avatar key={viewer.id} size="sm">
                <WorkspaceAvatarImage
                  workspaceId={workspaceId}
                  identity={viewer.id}
                />
                <AvatarFallback>
                  {initialsFor(viewer.name, viewer.email)}
                </AvatarFallback>
              </Avatar>
            ))}
            {overflow > 0 ? (
              <AvatarGroupCount>+{overflow}</AvatarGroupCount>
            ) : null}
          </AvatarGroup>
          <span className="hidden pr-0.5 text-2xs font-medium tabular-nums sm:inline">
            {coViewers.length} viewing
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-64">
        <PopoverHeader>
          <PopoverTitle>Viewing this thread ({viewers.length})</PopoverTitle>
        </PopoverHeader>
        <ItemGroup>
          {coViewers.map((viewer) => (
            <Item key={viewer.id} size="xs">
              <ItemMedia>
                <Avatar size="sm">
                  <WorkspaceAvatarImage
                    workspaceId={workspaceId}
                    identity={viewer.id}
                  />
                  <AvatarFallback>
                    {initialsFor(viewer.name, viewer.email)}
                  </AvatarFallback>
                </Avatar>
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>{viewer.name}</ItemTitle>
                {viewer.email ? (
                  <ItemDescription className="truncate">
                    {viewer.email}
                  </ItemDescription>
                ) : null}
              </ItemContent>
              <span
                className="size-1.5 shrink-0 rounded-full bg-success"
                aria-hidden="true"
              />
            </Item>
          ))}
          {selfViewer ? (
            <>
              <ItemSeparator />
              <Item size="xs" variant="muted">
                <ItemMedia>
                  <UserAvatar
                    workspaceId={workspaceId}
                    user={selfViewer}
                    avatarUrl={currentAvatarUrl}
                  />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle>{selfViewer.name} (you)</ItemTitle>
                </ItemContent>
              </Item>
            </>
          ) : null}
        </ItemGroup>
      </PopoverContent>
    </Popover>
  );
}

function TranscriptSkeleton({
  label,
  withHeader = false,
}: {
  label: string;
  withHeader?: boolean;
}) {
  const body = (
    <div
      className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-6"
      aria-label={withHeader ? undefined : label}
    >
      <div className="flex flex-col items-end gap-1.5">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-14 w-2/3 rounded-2xl" />
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
      </div>
    </div>
  );
  if (!withHeader) return body;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      aria-label={label}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b bg-card/60 px-4 py-3">
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-52" />
          <Skeleton className="h-3 w-72" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-16" />
          <Skeleton className="h-7 w-20" />
        </div>
      </header>
      {body}
    </div>
  );
}

function formatRunFailureTitle(
  failure: NonNullable<InteractiveThreadView["runFailure"]>,
): string {
  if (failure.reason === "history_only") return "Read-only history";
  switch (failure.kind) {
    case "context_limit":
      return "Context window limit reached";
    case "no_model":
      return "Selected model is unavailable";
    case "transient":
      return "Provider error. Ready to retry.";
    case "turn_limit":
      return "Turn limit reached";
    case "aborted":
      return "Run stopped";
    default:
      return `Run ended: ${failure.reason}`;
  }
}

function RetryActionButton({
  mode,
  label,
  pendingLabel,
  variant = "outline",
  showIcon = true,
  isPending,
  retryingMode,
  onRetry,
}: {
  mode: "retry" | "compact";
  label: string;
  pendingLabel?: string;
  variant?: "outline" | "ghost";
  showIcon?: boolean;
  isPending: boolean;
  retryingMode: "retry" | "compact" | null;
  onRetry: (mode: "retry" | "compact") => void;
}) {
  const isThisPending = retryingMode === mode;
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      disabled={isPending}
      onClick={() => onRetry(mode)}
    >
      {isThisPending ? (
        <Spinner data-icon="inline-start" />
      ) : showIcon ? (
        <RefreshCwIcon data-icon="inline-start" />
      ) : null}
      {isThisPending && pendingLabel ? pendingLabel : label}
    </Button>
  );
}

function LoadErrorAlert({
  title,
  message,
  onRetry,
  centered = false,
}: {
  title: string;
  message: string;
  onRetry: () => void;
  centered?: boolean;
}) {
  const alert = (
    <Alert variant="destructive" className={centered ? "max-w-lg" : undefined}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span>{message}</span>
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          <RefreshCwIcon data-icon="inline-start" />
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
  if (centered) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">{alert}</div>
    );
  }
  return alert;
}

function cleanToolOutput(raw: string): string {
  return raw
    .replace(/^<harness>\s*\n?/gm, "")
    .replace(/\n?<\/harness>\s*$/gm, "")
    .replace(
      /\/var\/lib\/concord-worktrees\/[a-f0-9-]+\/worktrees\/[a-f0-9-]+\//gi,
      "./",
    )
    .trim();
}

const TOOL_META: Record<string, { verb: string; icon: typeof WrenchIcon }> = {
  read: { verb: "Read", icon: FileTextIcon },
  grep: { verb: "Searched", icon: SearchIcon },
  find: { verb: "Found", icon: SearchIcon },
  ls: { verb: "Listed", icon: FolderOpenIcon },
  write: { verb: "Wrote", icon: FilePenIcon },
  edit: { verb: "Edited", icon: FilePenIcon },
  bash: { verb: "Ran", icon: TerminalIcon },
  request_command: { verb: "Requested command", icon: TerminalIcon },
  codemode: { verb: "Ran script", icon: WrenchIcon },
  subagent: { verb: "Subagent", icon: BotIcon },
  skill: { verb: "Loaded skill", icon: BookOpenIcon },
  workspace_context: { verb: "Context", icon: BookOpenIcon },
};

function toolArguments(argsText?: string): Record<string, unknown> | null {
  if (argsText) {
    try {
      const v = JSON.parse(argsText);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {}
  }
  return null;
}

function formatToolLabel(
  toolName: string,
  argsText?: string,
  isError?: boolean,
): string {
  const parsed = toolArguments(argsText);
  if (toolName === "skill" && typeof parsed?.name === "string") {
    return isError
      ? `Failed loading skill ${parsed.name}`
      : `Loaded skill ${parsed.name}`;
  }
  const verb = isError
    ? "Failed"
    : (TOOL_META[toolName]?.verb ?? `Ran ${toolName}`);
  if (toolName === "grep" && typeof parsed?.pattern === "string") {
    const p = parsed.pattern.replace(/\s+/g, " ").trim();
    const loc = typeof parsed.path === "string" ? ` in ${parsed.path}` : "";
    return `${verb} "${p.length > 48 ? `${p.slice(0, 48)}...` : p}"${loc}`;
  }
  if (toolName === "find") {
    const pat = typeof parsed?.pattern === "string" ? parsed.pattern : "*";
    const loc = typeof parsed?.path === "string" ? ` in ${parsed.path}` : "";
    return `${verb} ${pat}${loc}`;
  }
  if (toolName === "ls") {
    return `${verb} ${typeof parsed?.path === "string" ? parsed.path : "."}`;
  }
  if (toolName === "bash" && typeof parsed?.command === "string") {
    const cmd = parsed.command.replace(/\s+/g, " ").trim();
    return `${verb} ${cmd.length > 72 ? `${cmd.slice(0, 72)}...` : cmd}`;
  }
  if (
    toolName === "request_command" &&
    typeof parsed?.executable === "string"
  ) {
    const args = Array.isArray(parsed.arguments)
      ? parsed.arguments.map(String)
      : [];
    const cmd = [parsed.executable, ...args]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    return `${isError ? "Failed" : "Requested"} ${cmd.length > 72 ? `${cmd.slice(0, 72)}...` : cmd}`;
  }
  if (
    (toolName === "read" || toolName === "write" || toolName === "edit") &&
    typeof parsed?.path === "string"
  ) {
    return `${verb} ${parsed.path}`;
  }
  if (toolName === "subagent" && typeof parsed?.task === "string") {
    const t = parsed.task.replace(/\s+/g, " ").trim();
    return `${verb}: ${t.length > 64 ? `${t.slice(0, 64)}...` : t}`;
  }
  if (isError) {
    return toolName === "codemode" ? "Failed script" : `Failed ${toolName}`;
  }
  return verb;
}

function formatToolResultLabel(
  item: NormalizedTranscriptItem,
  toolName: string,
  argsText?: string,
): string {
  const label = formatToolLabel(toolName, argsText);
  const text = item.text ?? "";
  if (
    toolName === "read" &&
    item.isError &&
    /ENOENT|no such file or directory/i.test(text)
  ) {
    return `${label.replace(/^Read\b/, "Checked")} · File not found`;
  }
  if (toolName === "grep" && text.trim() === "No matches found.") {
    return `${label} · No matches`;
  }
  if (toolName === "find" && text.trim() === "No matching files found.") {
    return `${label} · No matching files`;
  }
  if (toolName === "request_command") {
    const result =
      /^commandId: [^\n]+\r?\nstatus: (\w+)(?:\r?\nexitCode: (\d+))?/.exec(
        text,
      );
    switch (result?.[1]) {
      case "completed":
        if (!item.isError) return `${label} · Completed`;
        break;
      case "failed":
        if (result[2]) return `${label} · Exited with code ${result[2]}`;
        break;
      case "policy_denied":
        return `${label} · Policy denied`;
      case "review_denied":
        return `${label} · Approval denied`;
      case "review_expired":
        return `${label} · Approval expired`;
      case "timed_out":
        return `${label} · Timed out`;
      case "cancelled":
        return `${label} · Cancelled`;
      case "stale":
        return `${label} · Stale`;
    }
  }
  return item.isError ? formatToolLabel(toolName, argsText, true) : label;
}

function groupTranscriptItems(
  items: NormalizedTranscriptItem[],
): GroupedTurn[] {
  const groups: GroupedTurn[] = [];
  const stepByCallId = new Map<string, PairedToolStep>();
  function appendStep(step: TraceStep) {
    const previous = groups.at(-1);
    if (previous?.kind === "trace") previous.steps.push(step);
    else groups.push({ kind: "trace", id: `trace-${step.id}`, steps: [step] });
  }
  const answeredCalls = new Set(
    items.flatMap((item) =>
      item.kind === "question" && item.toolCallId ? [item.toolCallId] : [],
    ),
  );

  for (const item of items) {
    if (item.kind === "tool_call") {
      if (item.toolCallId && answeredCalls.has(item.toolCallId)) continue;
      const step: PairedToolStep = {
        id: item.id,
        toolName: item.toolName ?? "tool",
        argsText: item.text,
        label: formatToolLabel(item.toolName ?? "tool", item.text),
      };
      if (item.toolCallId) stepByCallId.set(item.toolCallId, step);
      appendStep(step);
    } else if (item.kind === "tool_result") {
      const existing = item.toolCallId
        ? stepByCallId.get(item.toolCallId)
        : undefined;
      if (existing) {
        existing.resultText = item.text;
        existing.failed = Boolean(item.isError);
        existing.label = formatToolResultLabel(
          item,
          existing.toolName,
          existing.argsText,
        );
      } else {
        const toolName = item.toolName ?? "tool";
        appendStep({
          id: item.id,
          toolName,
          failed: Boolean(item.isError),
          resultText: item.text,
          label: formatToolResultLabel(item, toolName),
        });
      }
    } else if (item.kind === "user") {
      groups.push({ kind: "user", item });
    } else if (item.kind === "thinking") {
      appendStep({ id: item.id, thought: item.text });
    } else {
      groups.push({ kind: "assistant", item });
    }
  }
  return groups;
}

function summarizeTools(tools: PairedToolStep[]) {
  if (!tools.length) return "Thought process";
  if (tools.length === 1) return tools[0]!.label;
  const reads = new Set<string>();
  const changes = new Set<string>();
  let commands = 0;
  let requests = 0;
  let searches = 0;
  let other = 0;
  for (const tool of tools) {
    const { toolName } = tool;
    if (toolName === "request_command") {
      requests++;
      continue;
    }
    if (tool.failed) continue;
    if (toolName === "read" || toolName === "edit" || toolName === "write") {
      const path = toolArguments(tool.argsText)?.path;
      if (typeof path === "string") {
        (toolName === "read" ? reads : changes).add(path);
      } else other++;
    } else if (toolName === "bash") commands++;
    else if (toolName === "grep" || toolName === "find" || toolName === "ls")
      searches++;
    else other++;
  }
  const labels = [];
  if (reads.size)
    labels.push(`read ${reads.size} ${reads.size === 1 ? "file" : "files"}`);
  if (changes.size)
    labels.push(
      `changed ${changes.size} ${changes.size === 1 ? "file" : "files"}`,
    );
  if (commands)
    labels.push(`ran ${commands} ${commands === 1 ? "command" : "commands"}`);
  if (requests)
    labels.push(
      `requested ${requests} ${requests === 1 ? "command" : "commands"}`,
    );
  if (searches)
    labels.push(`ran ${searches} ${searches === 1 ? "search" : "searches"}`);
  if (other) labels.push(`used ${other} ${other === 1 ? "tool" : "tools"}`);
  if (!labels.length) return "Tool calls";
  const summary = new Intl.ListFormat("en").format(labels);
  return summary.charAt(0).toUpperCase() + summary.slice(1);
}

type LiveTools = Pick<InteractiveThreadView, "activeTools" | "nestedTools">;

function WorkbenchToolTrace({
  id,
  steps,
  live,
}: {
  id: string;
  steps: TraceStep[];
  live?: LiveTools | undefined;
}) {
  const [groupOpen, setGroupOpen] = useState(false);
  const [openSteps, setOpenSteps] = useState(
    () => new Map<string, "inline" | "sheet">(),
  );
  const { summary, failures, lastTool } = useMemo(() => {
    const tools = steps.filter((step) => "toolName" in step);
    return {
      summary: summarizeTools(tools),
      failures: tools.filter((step) => step.failed).length,
      lastTool: tools.at(-1),
    };
  }, [steps]);
  const active =
    live?.nestedTools?.findLast((tool) => tool.status === "running") ??
    live?.activeTools.findLast((tool) => tool.status === "running") ??
    live?.activeTools.at(-1) ??
    live?.nestedTools?.at(-1);
  const grouped =
    steps.length + (live?.activeTools.length ?? 0) > 1 ||
    Boolean(live?.nestedTools?.length);
  const toolName = active?.name ?? lastTool?.toolName;
  const Icon = toolName ? (TOOL_META[toolName]?.icon ?? WrenchIcon) : BrainIcon;

  const renderTraceStep = (step: TraceStep) => {
    if ("thought" in step) {
      const lineCount = step.thought.split("\n").length;
      return (
        <TraceCollapsible
          key={step.id}
          onOpenChange={(open) => {
            if (open) setGroupOpen(true);
          }}
        >
          <TraceCollapsibleTrigger>
            <TraceLine className="text-xs">
              <TraceIcon>
                <BrainIcon />
              </TraceIcon>
              <TraceTitle>Thought process</TraceTitle>
              <TraceDescription>
                {lineCount === 1
                  ? `${step.thought.length} chars`
                  : `${lineCount} lines`}
              </TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
              {step.thought}
            </div>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      );
    }
    const Icon = TOOL_META[step.toolName]?.icon ?? WrenchIcon;
    const cleanedResult =
      step.resultText !== undefined
        ? cleanToolOutput(step.resultText) || "(empty output)"
        : null;
    const combinedOutput = [
      step.argsText ? `$ ${step.toolName}\n${step.argsText}` : null,
      cleanedResult,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n");
    const isLongOutput =
      combinedOutput.length > 900 || combinedOutput.split("\n").length > 24;
    const openAs = openSteps.get(step.id);
    const presentation = openAs ?? (isLongOutput ? "sheet" : "inline");
    const setStepOpen = (open: boolean) => {
      if (open) setGroupOpen(true);
      setOpenSteps((previous) => {
        const next = new Map(previous);
        if (open) next.set(step.id, presentation);
        else next.delete(step.id);
        return next;
      });
    };
    if (presentation === "sheet") {
      return (
        <Sheet
          key={step.id}
          open={openAs !== undefined}
          onOpenChange={setStepOpen}
        >
          <SheetTrigger>
            <TraceLine className="text-xs">
              <TraceIcon>
                <Icon />
              </TraceIcon>
              <TraceTitle>{step.label}</TraceTitle>
              <TraceIcon>
                <ChevronRightIcon />
              </TraceIcon>
            </TraceLine>
          </SheetTrigger>
          <SheetContent className="data-[side=right]:w-[90vw] data-[side=right]:sm:max-w-2xl">
            <SheetHeader>
              <SheetTitle className="font-mono text-sm">
                {step.label}
              </SheetTitle>
              <SheetDescription>
                {combinedOutput.split("\n").length} lines · {step.toolName}
              </SheetDescription>
            </SheetHeader>
            <CodeBlock size="sm" className="mx-4 mb-4 w-auto">
              <CodeBlockActions>
                <CodeBlockCopyButton
                  value={cleanedResult ?? step.argsText ?? ""}
                />
              </CodeBlockActions>
              <CodeBlockContent lineNumbers wrap className="max-h-[75dvh]">
                {combinedOutput}
              </CodeBlockContent>
            </CodeBlock>
          </SheetContent>
        </Sheet>
      );
    }
    return (
      <TraceCollapsible
        key={step.id}
        open={openAs !== undefined}
        onOpenChange={setStepOpen}
      >
        <TraceCollapsibleTrigger>
          <TraceLine className="text-xs">
            <TraceIcon>
              <Icon />
            </TraceIcon>
            <TraceTitle>{step.label}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <CodeBlock size="sm">
            <CodeBlockActions>
              <CodeBlockCopyButton
                value={cleanedResult ?? step.argsText ?? ""}
              />
            </CodeBlockActions>
            <CodeBlockContent wrap className="max-h-64">
              {combinedOutput || "(no details)"}
            </CodeBlockContent>
          </CodeBlock>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  };

  return (
    <MessageScrollerItem messageId={id}>
      <Trace className="gap-1.5 ps-1">
        <TraceCollapsible
          open={!grouped || groupOpen}
          onOpenChange={setGroupOpen}
        >
          {grouped ? (
            <TraceCollapsibleTrigger>
              <TraceLine
                className="min-h-6 text-xs"
                status={active?.status === "running" ? "running" : undefined}
              >
                <TraceIcon>
                  <Icon />
                </TraceIcon>
                <TraceTitle>
                  {active ? `${active.name} · ${active.status}` : summary}
                </TraceTitle>
                {failures > 0 ? (
                  <TraceDescription>{failures} failed</TraceDescription>
                ) : null}
              </TraceLine>
            </TraceCollapsibleTrigger>
          ) : null}
          <TraceCollapsibleContent
            className={grouped ? "" : "m-0 border-0 p-0"}
          >
            <Trace className="gap-1.5">
              {(!grouped || groupOpen) && steps.map(renderTraceStep)}
              {active && live ? (
                <WorkbenchActiveToolsTrace
                  activeTools={live.activeTools}
                  nestedTools={live.nestedTools}
                />
              ) : null}
            </Trace>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </MessageScrollerItem>
  );
}

export type WorkbenchRouteSearch = {
  thread?: string;
  message?: string | undefined;
  draft?: string | undefined;
  findingDraft?: string | undefined;
  findingRequest?: FindingRequest | undefined;
  newThread?: "1" | undefined;
  title?: string | undefined;
};

export type SelectWorkbenchThread = (
  selection: { id: string; number?: number | undefined } | null,
  opts?: { replace?: boolean },
) => void;

type RailThread = Awaited<
  ReturnType<typeof concord.getApiWorkspacesWorkspaceIdWorkbenchThreads>
>[number];

function revealSelectedThread(row: HTMLButtonElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

const ThreadRow = memo(function ThreadRow({
  thread: t,
  selected,
  isBusy,
  pendingQuestions,
  pendingApprovals,
  unreadReason,
  age,
  onSelect,
}: {
  thread: RailThread;
  selected: boolean;
  isBusy: boolean;
  pendingQuestions: number;
  pendingApprovals: number;
  unreadReason: ThreadUnreadStatus["reason"];
  age: string;
  onSelect: (thread: RailThread) => void;
}) {
  const formatBranchLabel = (branch: string) =>
    branch.replace(/^concord\/(?:impl-)?/, "");
  const statusHints = [
    unreadReason
      ? unreadReason === "blocked"
        ? "Needs attention"
        : "New activity"
      : null,
    isBusy ? "Running" : null,
    pendingApprovals > 0
      ? `${pendingApprovals} pending ${pendingApprovals === 1 ? "approval" : "approvals"}`
      : null,
    pendingQuestions > 0
      ? `${pendingQuestions} pending ${pendingQuestions === 1 ? "question" : "questions"}`
      : null,
  ].filter(Boolean);
  return (
    <button
      ref={selected ? revealSelectedThread : undefined}
      aria-current={selected ? "page" : undefined}
      type="button"
      onClick={() => onSelect(t)}
      title={`${t.title} (${t.branch})${statusHints.length ? ` · ${statusHints.join(", ")}` : ""}`}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-2 text-start text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring",
        selected
          ? "bg-accent font-medium text-accent-foreground"
          : unreadReason
            ? "font-medium text-foreground hover:bg-muted/70"
            : "text-foreground/85 hover:bg-muted/70",
      )}
    >
      {isBusy ? (
        <Spinner
          className="size-3 shrink-0 text-primary"
          aria-label="Running"
        />
      ) : t.status === "merged" ? (
        <GitMergeIcon className="size-3 shrink-0 text-muted-foreground" />
      ) : t.status === "settled" ? (
        <CircleCheckIcon className="size-3 shrink-0 text-muted-foreground" />
      ) : (
        <span className="size-1.5 shrink-0 rounded-full bg-primary" />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="line-clamp-2 wrap-anywhere">{t.title}</span>
        <span className="flex items-baseline justify-between gap-2 text-2xs font-normal text-muted-foreground">
          <span className="truncate font-mono">
            {formatBranchLabel(t.branch)}
          </span>
          <time
            dateTime={t.updatedAt}
            title={formatExactTime(t.updatedAt)}
            className="shrink-0 tabular-nums"
          >
            {age}
          </time>
        </span>
      </span>
      {unreadReason ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full ring-2",
                  unreadReason === "blocked"
                    ? "bg-warning ring-warning/25"
                    : "bg-primary ring-primary/20",
                )}
                aria-label={
                  unreadReason === "blocked"
                    ? "Needs attention"
                    : "Unread activity"
                }
              />
            }
          />
          <TooltipContent>
            {unreadReason === "blocked"
              ? "New question or approval"
              : "New activity"}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {t.scheduleId || t.scheduleRunId ? (
        <Badge variant="outline" className="h-4 shrink-0 px-1 text-3xs">
          Scheduled
        </Badge>
      ) : null}
      {pendingApprovals > 0 ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge
                variant="outline"
                className="h-4 shrink-0 gap-0.5 border-warning/40 bg-warning/10 px-1 text-3xs font-medium text-warning tabular-nums"
                aria-label={`${pendingApprovals} pending command ${pendingApprovals === 1 ? "approval" : "approvals"}`}
              />
            }
          >
            <ShieldIcon className="size-2.5" aria-hidden="true" />
            {pendingApprovals}
          </TooltipTrigger>
          <TooltipContent>
            {pendingApprovals} pending command{" "}
            {pendingApprovals === 1 ? "approval" : "approvals"}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {pendingQuestions > 0 ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge
                variant="outline"
                className="h-4 shrink-0 gap-0.5 border-primary/40 bg-primary/10 px-1 text-3xs font-medium text-primary tabular-nums"
                aria-label={`${pendingQuestions} pending ${pendingQuestions === 1 ? "question" : "questions"}`}
              />
            }
          >
            <HelpCircleIcon className="size-2.5" aria-hidden="true" />
            {pendingQuestions}
          </TooltipTrigger>
          <TooltipContent>
            {pendingQuestions} pending{" "}
            {pendingQuestions === 1 ? "question" : "questions"}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {t.pullRequestNumber ? (
        <span className="shrink-0 font-mono text-3xs text-muted-foreground">
          #{t.pullRequestNumber}
        </span>
      ) : null}
    </button>
  );
});

export function InteractiveWorkbenchPanel({
  workspaceId,
  search,
  onSelect,
  onClearDraft,
  canEdit,
  canManageSchedules = false,
}: {
  workspaceId: string;
  search: WorkbenchRouteSearch;
  onSelect: SelectWorkbenchThread;
  onClearDraft: () => void;
  canEdit: boolean;
  canManageSchedules?: boolean;
}) {
  const client = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const coding = useWorkbenchReadiness(workspaceId, true, canEdit);
  const storyFilters = useLocation({
    select: (location) => location.state.storyFilters,
  });
  const explicitSelection = search.thread ? { id: search.thread } : null;
  const [composer, setComposer] = useState("");
  const [composerFinding, setComposerFinding] = useState<FindingRequest | null>(
    null,
  );
  const [threadDragActive, setThreadDragActive] = useState(false);
  const [transcriptLightbox, setTranscriptLightbox] = useState<{
    images: LightboxImageItem[];
    index: number;
  } | null>(null);
  const threadDragDepthRef = useRef(0);
  const [retryingMode, setRetryingMode] = useState<"retry" | "compact" | null>(
    null,
  );
  const [pendingQuestionSelection, setPendingQuestionSelection] = useState<{
    threadId: string;
    taskId: string;
  } | null>(null);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [threadDetailsOpen, setThreadDetailsOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [reviewDialog, setReviewDialog] = useState<{
    threadId: string;
    kind: "evidence" | "pullRequests";
  }>();
  const reviewDialogFromMenu = useRef(false);
  const threadActionsRef = useRef<HTMLButtonElement>(null);
  function openReviewDialog(
    threadId: string,
    kind: "evidence" | "pullRequests",
    fromMenu: boolean,
  ) {
    reviewDialogFromMenu.current = fromMenu;
    setReviewDialog({ threadId, kind });
  }
  const [newThreadDialogOpen, setNewThreadDialogOpen] = useState(false);
  const [newThreadSeed, setNewThreadSeed] = useState<{
    story?: ThreadStory;
    title: string;
    prompt: string;
  }>({ title: "", prompt: "" });
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [resetHandoff, setResetHandoff] = useState("");

  const openNewThreadDialog = (
    seed: { title: string; prompt: string } = { title: "", prompt: "" },
  ) => {
    setNewThreadSeed(seed);
    setNewThreadDialogOpen(true);
  };
  const [scheduledOnly, setScheduledOnly] = useState(false);
  const [railSearch, setRailSearch] = useState("");

  const storiesQuery = concord.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    { type: "story" },
    {
      query: {
        retry: false,
      },
    },
  );

  const threadsKey =
    concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryKey(
      workspaceId,
      scheduledOnly ? { scheduled: "true" } : undefined,
    );
  const threadsQuery = concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreads(
    workspaceId,
    scheduledOnly ? { scheduled: "true" } : undefined,
    {
      query: {
        refetchInterval: 10_000,
      },
    },
  );

  const account = concord.useGetApiSession(sessionOptions);
  const { data: workspace } = useWorkspace(workspaceId);

  const threads = threadsQuery.data ?? [];
  const railThreads = useMemo(() => {
    const readableParents = new Set(
      threads.filter(canReadTranscript).map(({ id }) => id),
    );
    return threads.filter(
      (thread) =>
        !thread.parentThreadId || !readableParents.has(thread.parentThreadId),
    );
  }, [threads]);
  const defaultThread =
    railThreads.find((t) => t.status === "active") ??
    railThreads.find((t) => t.status === "merged") ??
    railThreads[0];
  const effectiveSelection = explicitSelection ?? defaultThread;
  const rawActiveId = effectiveSelection?.id ?? null;
  const matchedThread = rawActiveId
    ? threads.find(
        (t) => t.id === rawActiveId || String(t.number) === rawActiveId,
      )
    : undefined;

  const detailTargetId = matchedThread?.id ?? rawActiveId ?? "";
  const profileRestriction = matchedThread?.profileRestriction;
  const transcriptReadable = !matchedThread || canReadTranscript(matchedThread);
  const detailKey = useMemo(
    () =>
      concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdQueryKey(
        workspaceId,
        detailTargetId,
      ),
    [workspaceId, detailTargetId],
  );
  const detailQuery =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId(
      workspaceId,
      detailTargetId,
      {
        query: {
          enabled: Boolean(detailTargetId) && transcriptReadable,
          refetchOnMount: "always",
          staleTime: 0,
          refetchInterval: (q) =>
            q.state.data?.thread.profileRestriction === "private" ||
            q.state.data?.tasks?.some(
              (task) =>
                task.state !== "Completed" && task.state !== "Cancelled",
            ) ||
            q.state.data?.view.busy ||
            q.state.data?.view.compacting ||
            q.state.data?.commands?.some(
              (c) =>
                c.status === "waiting_for_approval" ||
                c.status === "execution_queued" ||
                c.status === "running",
            )
              ? 3_000
              : q.state.data?.tasks?.length
                ? 15000
                : false,
        },
      },
    );
  const activeId =
    matchedThread?.id ??
    detailQuery.data?.thread.id ??
    (rawActiveId && isUuid(rawActiveId) ? rawActiveId : null);
  const profileUnavailable = Boolean(
    !transcriptReadable ||
    (detailQuery.isError &&
      detailQuery.error.code === "agent_profile_required"),
  );
  const accessibleDetail = profileUnavailable ? undefined : detailQuery.data;
  const personalHandoff =
    profileRestriction === "private" ||
    accessibleDetail?.thread.profileRestriction === "private";
  const historyOnly =
    accessibleDetail?.view.runFailure?.reason === "history_only";
  const showPersonalHandoff =
    personalHandoff &&
    canEdit &&
    accessibleDetail?.canSwitchPersonalAgent &&
    !historyOnly;
  const linkedMessageId = search.message?.split(".")[0];
  const [messageLink, setMessageLink] = useState<{
    entryId: string;
    url: string;
  }>();
  const linkedMessageQuery =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdEntriesEntryId(
      workspaceId,
      activeId ?? "",
      search.message ?? "",
      {
        query: {
          enabled: Boolean(
            activeId &&
            linkedMessageId &&
            !historyOnly &&
            accessibleDetail &&
            !detailQuery.isError,
          ),
          retry: false,
          gcTime: 0,
        },
      },
    );
  const linkedMessagePage =
    !linkedMessageQuery.isError && !profileUnavailable
      ? linkedMessageQuery.data
      : undefined;
  const scrollToLinkedMessage = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      const frame = requestAnimationFrame(() => {
        element.scrollIntoView({ block: "center" });
        element.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    },
    [],
  );
  function linkedMessageProps(entryId: string) {
    if (entryId !== linkedMessageId) return {};
    return {
      ref: scrollToLinkedMessage,
      role: "region",
      "aria-label": "Linked message",
      tabIndex: -1,
      className: "rounded-lg bg-accent/50 ring-2 ring-ring",
    };
  }
  async function copyMessageLink(entryId: string) {
    const url = new URL(window.location.pathname, window.location.origin);
    url.searchParams.set(
      "message",
      linkedMessagePage?.linkId ?? search.message ?? entryId,
    );
    try {
      await navigator.clipboard.writeText(url.href);
      toast.success("Message link copied");
      setMessageLink(undefined);
    } catch {
      setMessageLink({ entryId, url: url.href });
    }
  }
  const replacementProfiles = concord.useGetApiWorkspacesWorkspaceIdAgents(
    workspaceId,
    {
      query: {
        enabled: Boolean(
          showPersonalHandoff || (canEdit && profileRestriction === "disabled"),
        ),
      },
    },
  );
  const availableProfiles = replacementProfiles.data?.filter(
    (profile) =>
      profile.enabled && (!personalHandoff || profile.scope === "user_agent"),
  );

  const threadSkillsQuery =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdSkills(
      workspaceId,
      activeId ?? "",
      { query: { enabled: Boolean(activeId), staleTime: 30_000 } },
    );
  const threadSkills = threadSkillsQuery.data ?? [];

  const refreshThreadDetail = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: detailKey }),
      client.invalidateQueries({ queryKey: threadsKey }),
    ]);
  const cancelWait =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdWaitsWatchIdCancel(
      { mutation: { onSettled: () => void refreshThreadDetail() } },
    );
  const stopCommandWait =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdCommandsCommandIdCancelWait(
      { mutation: { onSettled: refreshThreadDetail } },
    );
  const cancelCommand =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCancel({
      mutation: { onSettled: refreshThreadDetail },
    });
  const approveCommand =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdApprove(
      { mutation: { onSettled: () => void refreshThreadDetail() } },
    );
  const denyCommand =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdDeny(
      { mutation: { onSettled: () => void refreshThreadDetail() } },
    );
  const revokeCommandGrant =
    concord.useDeleteApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdCommandGrantsGrantId(
      { mutation: { onSettled: () => void refreshThreadDetail() } },
    );

  const currentUserId = account.data?.user.id ?? "";
  const canManageReviews = Boolean(
    workspace?.actions.includes("reviews.manage"),
  );
  const canUseEngineering = Boolean(
    workspace?.actions.includes("engineering.use"),
  );

  async function reviewCommandReceipt(
    cmd: CommandReceipt,
    action: "approve" | "deny",
    note: string,
    options?: { alwaysAllow?: boolean },
  ) {
    return (action === "approve" ? approveCommand : denyCommand).mutateAsync({
      workspaceId,
      sessionId: cmd.request.analysisSessionId,
      commandId: cmd.id,
      data: omitUndefined({
        note,
        expectedDigest: cmd.digest,
        expectedDestination: cmd.requestedDestination,
        expectedSecretName: cmd.requestedSecretName,
        ...(action === "approve" && options?.alwaysAllow
          ? { alwaysAllow: true }
          : {}),
      }),
    });
  }

  async function requestCommandAccess(
    cmd: CommandReceipt,
    scope: { destination: string } | { secretName: string },
  ) {
    if ("destination" in scope) {
      await concord.postApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdDestination(
        workspaceId,
        cmd.request.analysisSessionId,
        cmd.id,
        { ...scope, expectedDigest: cmd.digest },
      );
    } else {
      await concord.postApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdSecret(
        workspaceId,
        cmd.request.analysisSessionId,
        cmd.id,
        { ...scope, expectedDigest: cmd.digest },
      );
    }
    await refreshThreadDetail();
  }

  const {
    view,
    viewers: threadViewers,
    transcript: mergedTranscript,
    liveActivity: liveTranscriptActivity,
    streamState,
    streamError,
    reconnect,
    loadingEarlier,
    loadEarlierError: activeLoadEarlierError,
    loadEarlier: handleLoadEarlier,
  } = useWorkbenchTranscript({
    workspaceId,
    threadId: activeId,
    profileUnavailable: profileUnavailable || historyOnly,
    detail: accessibleDetail,
    detailUpdatedAt: detailQuery.dataUpdatedAt,
    detailKey,
    threadsKey,
    linkedMessage:
      !historyOnly && linkedMessageId && search.message
        ? { key: search.message, page: linkedMessagePage }
        : undefined,
  });
  const thread = accessibleDetail?.thread ?? matchedThread ?? null;
  const parentThread = thread?.parentThreadId
    ? threads.find(
        (candidate) =>
          candidate.id === thread.parentThreadId &&
          canReadTranscript(candidate),
      )
    : undefined;
  const canAccessProfile = Boolean(accessibleDetail) && !personalHandoff;
  const canManageRun =
    canEdit && (canAccessProfile || profileRestriction === "disabled");
  const canEditRun = canEdit && canAccessProfile && !historyOnly;
  const handoffStatus = !showPersonalHandoff
    ? null
    : view?.busy || view?.compacting || view?.pendingQuestions.length
      ? "busy"
      : replacementProfiles.isError
        ? "error"
        : replacementProfiles.isPending
          ? "loading"
          : availableProfiles?.length
            ? "ready"
            : "empty";
  const handoffMessages = {
    busy: "Wait for the current run to finish before switching agents.",
    error: "Could not load your personal agents.",
    loading: "Loading your personal agents...",
    empty: "Set up a personal agent to continue this thread.",
    ready: "Choose your personal agent to continue this thread.",
  };
  const canSwitchProfile =
    (canManageRun && profileRestriction === "disabled") ||
    handoffStatus === "ready";
  const canPush =
    canEditRun &&
    thread?.status === "active" &&
    thread.pullRequestClosed !== null &&
    !thread.pullRequestClosed &&
    (!thread.pullRequestNumber ||
      (detailQuery.isSuccess && detailQuery.isFetchedAfterMount));
  const diff = accessibleDetail?.diff ?? null;
  const threadCommands = accessibleDetail?.commands ?? [];
  const [inspectCommandId, setInspectCommandId] = useState<string | null>(null);
  const tasks = detailQuery.isError ? [] : (accessibleDetail?.tasks ?? []);
  const childTasks = tasks.filter(
    (task) => task.kind === "child" && task.threadNumber !== undefined,
  );
  const sharedTasks = tasks.filter(
    (task) => task.kind !== "child" || task.threadNumber === undefined,
  );
  const unresolved = sharedTasks.filter(
    (task) => task.state !== "Completed" && task.state !== "Cancelled",
  ).length;
  const approvalNow = useCommandExpiryClock(threadCommands);
  const activePendingApprovalCount = useMemo(
    () =>
      partitionThreadCommands(threadCommands, approvalNow).pendingApprovals
        .length,
    [threadCommands, approvalNow],
  );
  const groupedTurns = useMemo(
    () => groupTranscriptItems(mergedTranscript.items),
    [mergedTranscript.items],
  );

  const seenKey = currentUserId ? `${currentUserId}:${workspaceId}` : "";
  const [seenStore, setSeenStore] = useState<{
    key: string;
    state: ThreadSeenState;
  }>(() => ({
    key: "",
    state: readWorkbenchSeenState(null, "", ""),
  }));
  const seenState = useMemo(() => {
    if (!seenKey) return readWorkbenchSeenState(null, "", "");
    if (seenStore.key === seenKey) return seenStore.state;
    return readWorkbenchSeenState(
      typeof window !== "undefined" ? window.localStorage : null,
      currentUserId,
      workspaceId,
    );
  }, [seenKey, seenStore, currentUserId, workspaceId]);

  useEffect(() => {
    if (!seenKey || typeof window === "undefined") return;
    const loaded = readWorkbenchSeenState(
      window.localStorage,
      currentUserId,
      workspaceId,
    );
    writeWorkbenchSeenState(
      window.localStorage,
      currentUserId,
      workspaceId,
      loaded,
    );
    setSeenStore({ key: seenKey, state: loaded });
  }, [seenKey, currentUserId, workspaceId]);

  const activeThreadUpdatedAt = thread?.updatedAt ?? null;
  const activePendingQuestionCount =
    view?.pendingQuestions.length ?? thread?.pendingQuestionCount ?? 0;
  const activeApprovalCountForSeen = detailQuery.data
    ? activePendingApprovalCount
    : (thread?.pendingApprovalCount ?? 0);

  const markThreadSeenNow = useCallback(
    (target: {
      id: string;
      updatedAt: string;
      pendingQuestionCount: number;
      pendingApprovalCount: number;
    }) => {
      if (!seenKey) return;
      setSeenStore((prev) => {
        const base =
          prev.key === seenKey
            ? prev.state
            : readWorkbenchSeenState(
                typeof window !== "undefined" ? window.localStorage : null,
                currentUserId,
                workspaceId,
              );
        const next = markWorkbenchThreadSeen(base, target);
        if (next === base && prev.key === seenKey) return prev;
        if (typeof window !== "undefined") {
          writeWorkbenchSeenState(
            window.localStorage,
            currentUserId,
            workspaceId,
            next,
          );
        }
        return { key: seenKey, state: next };
      });
    },
    [seenKey, currentUserId, workspaceId],
  );

  useEffect(() => {
    if (!activeId || !activeThreadUpdatedAt) return;
    markThreadSeenNow({
      id: activeId,
      updatedAt: activeThreadUpdatedAt,
      pendingQuestionCount: activePendingQuestionCount,
      pendingApprovalCount: activeApprovalCountForSeen,
    });
  }, [
    markThreadSeenNow,
    activeId,
    activeThreadUpdatedAt,
    activePendingQuestionCount,
    activeApprovalCountForSeen,
  ]);

  useEffect(() => {
    if (explicitSelection || search.newThread === "1" || !effectiveSelection) {
      return;
    }
    onSelect(effectiveSelection, { replace: true });
  }, [explicitSelection, search.newThread, effectiveSelection, onSelect]);

  useEffect(() => {
    if (search.newThread === "1" && canEdit) {
      openNewThreadDialog({
        title: search.title ?? "",
        prompt: search.draft ?? "",
      });
      onClearDraft();
      return;
    }
    const draft = search.findingDraft ?? search.draft;
    if (!draft) return;
    if (search.thread) {
      if (!thread) return;
      if (thread.status === "active") {
        setComposer(draft);
        setComposerFinding(search.findingRequest ?? null);
      } else if (search.findingDraft) {
        toast({
          title: "This thread is no longer active.",
          description: "Return to Delivery to choose another thread.",
        });
      } else if (canEdit) {
        openNewThreadDialog({ title: thread.title, prompt: draft });
      }
      onClearDraft();
      return;
    }
    setComposer(draft);
    setComposerFinding(null);
    onClearDraft();
  }, [
    search.draft,
    search.findingDraft,
    search.findingRequest,
    search.newThread,
    search.title,
    search.thread,
    thread,
    canEdit,
    onClearDraft,
  ]);

  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(
    null,
  );
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [findingFilter, setFindingFilter] =
    useState<ReviewFindingFilter>("all");
  const [showInlineFindings, setShowInlineFindings] = useState(true);
  const [showReviewSummary, setShowReviewSummary] = useState(false);
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);

  const connectionId = thread?.applicationConnectionId ?? undefined;
  const threadSource = omitUndefined({
    connectionId,
    sourceGeneration: connectionId
      ? (thread?.applicationSourceGeneration ?? 1)
      : undefined,
  });
  const remotePrs = concord.useGetApiWorkspacesWorkspaceIdPullRequests(
    workspaceId,
    omitUndefined({
      ...threadSource,
      include: thread?.pullRequestNumber ?? undefined,
    }),
    {
      query: {
        enabled: Boolean(connectionId && thread?.pullRequestUrl),
        refetchInterval: 15000,
      },
    },
  );
  const knownRepositoryKind =
    remotePrs.data?.repositoryKind ??
    coding.applications.find((repo) => repo.id === threadSource.connectionId)
      ?.kind;
  const repositoryKind = knownRepositoryKind ?? "primary_application";
  const canOpenEvidence =
    canEditRun && thread?.status === "active" && repositoryKind !== "context";
  const evidence =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreviewEvidence(
      workspaceId,
      thread?.id ?? "",
      {
        query: {
          enabled: canOpenEvidence,
          retry: false,
          select: (items) => items.length > 0,
        },
      },
    );
  const hasEvidence = !evidence.isError && evidence.data === true;
  const canOpenPrStack =
    canEditRun &&
    canUseEngineering &&
    connectionId &&
    workspace?.actions.includes("delivery.use");
  const linkedPullRequests = canOpenPrStack
    ? (accessibleDetail?.linkedPullRequests ?? [])
    : [];
  const primaryPullRequestStatus =
    thread?.status === "merged"
      ? `Merged${thread.mergeRevision ? ` at ${thread.mergeRevision.slice(0, 8)}` : ""}`
      : thread?.pullRequestClosed
        ? "Closed without merge"
        : thread?.pullRequestClosed === null
          ? "Status unavailable"
          : null;
  const primaryPullRequest =
    thread?.pullRequestUrl && thread.pullRequestNumber
      ? {
          number: thread.pullRequestNumber,
          url: thread.pullRequestUrl,
          status: primaryPullRequestStatus,
        }
      : undefined;
  const pullRequestCount =
    linkedPullRequests.length +
    Number(
      primaryPullRequest !== undefined &&
        !linkedPullRequests.some(
          (pr) => pr.number === primaryPullRequest.number,
        ),
    );
  const singlePullRequest = primaryPullRequest ?? linkedPullRequests[0];
  const reviewsQuery = concord.useGetApiWorkspacesWorkspaceIdCodeReviews(
    workspaceId,
    omitUndefined({
      ...threadSource,
      repositoryKind: connectionId
        ? knownRepositoryKind
        : "primary_application",
      unversionedOnly: connectionId ? undefined : ("true" as const),
      pullRequestNumber: thread?.pullRequestNumber ?? undefined,
      pullRequestUrl: thread?.pullRequestUrl ?? undefined,
    }),
    {
      query: {
        enabled: Boolean(thread?.pullRequestNumber && thread.pullRequestUrl),
        retry: false,
        refetchInterval: 5000,
      },
    },
  );
  const prReviews = reviewsQuery.data ?? [];
  const remotePr = remotePrs.data?.pullRequests.find(
    (pr) =>
      pr.number === thread?.pullRequestNumber &&
      pr.url === thread?.pullRequestUrl,
  );
  const sourceAvailable =
    !!remotePr &&
    !remotePrs.isError &&
    !!connectionId &&
    remotePrs.data?.connectionId === connectionId &&
    remotePrs.data?.sourceGeneration === threadSource.sourceGeneration;
  const pushedHead = sourceAvailable ? remotePr.headSha : undefined;
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const selectedPrReview =
    prReviews.find((review) => review.id === selectedReviewId) ??
    prReviews[0] ??
    null;
  const allReviewFindings = useMemo(
    () =>
      selectedPrReview?.findings.map((finding) =>
        findingForDiff(
          finding,
          selectedPrReview,
          diff?.hasUncommittedChanges === false ? diff : undefined,
        ),
      ) ?? [],
    [selectedPrReview, diff],
  );
  const openReviewFindings = allReviewFindings.filter(
    (f) => f.decision === "open",
  ).length;
  const resolvedReviewFindings = allReviewFindings.length - openReviewFindings;

  const filteredReviewFindings = useMemo(() => {
    if (findingFilter === "open")
      return allReviewFindings.filter((f) => f.decision === "open");
    if (findingFilter === "resolved")
      return allReviewFindings.filter((f) => f.decision !== "open");
    return allReviewFindings;
  }, [allReviewFindings, findingFilter]);

  const fileFindingCounts = useMemo(
    () => summarizeFindingsByFile(allReviewFindings),
    [allReviewFindings],
  );

  const activeFindingIndex = activeFindingId
    ? filteredReviewFindings.findIndex((f) => f.id === activeFindingId)
    : -1;

  function focusReviewFinding(finding: DiffReviewFinding) {
    setShowInlineFindings(true);
    setActiveFindingId(finding.id);
    if (
      selectedDiffFile &&
      normalizeDiffPath(selectedDiffFile) !==
        normalizeDiffPath(finding.filePath)
    ) {
      const matchingDiffFile = diff?.changedFiles.find(
        (file) =>
          normalizeDiffPath(file.path) === normalizeDiffPath(finding.filePath),
      );
      setSelectedDiffFile(matchingDiffFile ? matchingDiffFile.path : null);
    }
  }

  function stepReviewFinding(delta: number) {
    if (!filteredReviewFindings.length) return;
    const nextIdx =
      activeFindingIndex === -1
        ? delta > 0
          ? 0
          : filteredReviewFindings.length - 1
        : (activeFindingIndex + delta + filteredReviewFindings.length) %
          filteredReviewFindings.length;
    focusReviewFinding(filteredReviewFindings[nextIdx]!);
  }

  const findingComposerCheck = useMutation({
    mutationFn: ({ findingId, head }: { findingId: string; head: string }) =>
      concord.getApiWorkspacesWorkspaceIdCodeReviewsFindingsFindingId(
        workspaceId,
        findingId,
        { head },
      ),
  });

  async function askAgentToFixFinding(finding: DiffReviewFinding) {
    if (
      !pushedHead ||
      !selectedPrReview?.connectionId ||
      !thread ||
      findingComposerCheck.isPending
    )
      return;
    const targetThread = thread;
    const head = pushedHead;
    try {
      const eligibility = await findingComposerCheck.mutateAsync({
        findingId: finding.id,
        head,
      });
      if (composerScope.current.threadId !== targetThread.id) return;
      const current = eligibility.review.findings[0];
      if (
        !current ||
        current.decision !== "open" ||
        (current.decisionHistory?.length ?? 0) !==
          (finding.decisionHistory?.length ?? 0)
      ) {
        toast({
          type: "error",
          title: "The finding changed. Refresh the review before sending.",
        });
        return;
      }
      if (
        !eligibility.threads.some(
          ({ number }) => number === targetThread.number,
        )
      ) {
        toast({
          type: "error",
          title:
            "This thread is no longer eligible. Choose a thread in Delivery.",
        });
        return;
      }
    } catch (error) {
      toast({
        type: "error",
        title: "Could not check the thread",
        description: error instanceof Error ? error.message : undefined,
      });
      return;
    }
    setComposer(formatFindingFixPrompt(finding));
    setComposerFinding({
      findingId: finding.id,
      expectedHeadRevision: head,
      expectedDecisionVersion: finding.decisionHistory?.length ?? 0,
    });
    setDiffOpen(false);
  }

  const reviewPr = concord.usePostApiWorkspacesWorkspaceIdCodeReviewsRun({
    mutation: {
      onSuccess: async (review) => {
        setSelectedReviewId(review.id);
        await client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdCodeReviewsQueryKey(
              workspaceId,
            ),
        });
        setFindingFilter("open");
        setShowInlineFindings(true);
        setDiffOpen(true);
      },
    },
  });
  function submitReviewPr() {
    sendReview();
  }
  function sendReview(recheck?: FindingRecheckTarget) {
    if (!sourceAvailable) return;
    reviewPr.mutate({
      workspaceId,
      data: omitUndefined({
        mode: "human",
        pullRequestNumber: thread!.pullRequestNumber!,
        repositoryKind,
        ...threadSource,
        expectedPullRequestUrl: thread?.pullRequestUrl ?? undefined,
        ...recheck,
      }),
    });
  }

  const [diffSheetWidth, setDiffSheetWidth] = useState<number>(() => {
    try {
      const saved = Number(
        window.localStorage.getItem("concord.diffSheetWidth"),
      );
      return Number.isFinite(saved) && saved >= 520 ? saved : 980;
    } catch {
      return 980;
    }
  });
  const [resizingDiff, setResizingDiff] = useState(false);

  const startResizeDiff = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    setResizingDiff(true);
    const onMove = (e: PointerEvent) => {
      const maxWidth = Math.max(600, Math.floor(window.innerWidth * 0.96));
      const next = Math.min(
        maxWidth,
        Math.max(520, Math.round(window.innerWidth - e.clientX)),
      );
      setDiffSheetWidth(next);
    };
    const onUp = () => {
      setResizingDiff(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      try {
        window.localStorage.setItem(
          "concord.diffSheetWidth",
          String(diffSheetWidth),
        );
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  useEffect(() => {
    if (resizingDiff) return;
    try {
      window.localStorage.setItem(
        "concord.diffSheetWidth",
        String(diffSheetWidth),
      );
    } catch {
      /* ignore */
    }
  }, [diffSheetWidth, resizingDiff]);

  useEffect(() => {
    if (thread?.agentProfileId && thread?.activeModel) {
      setSelectedModel({
        agentProfileId: thread.agentProfileId,
        model: thread.activeModel,
      });
    } else {
      setSelectedModel(null);
    }
    setSelectedDiffFile(null);
  }, [thread?.id, thread?.agentProfileId, thread?.activeModel]);

  function submitStartForStory(story: (typeof stories)[number]) {
    const snapshot = storiesQuery.data;
    if (!snapshot) return;
    const title = story.title ?? story.path;
    setNewThreadSeed(
      omitUndefined({
        title: `Implement: ${title}`,
        prompt: `Implement the product story "${title}" (${story.path}) in this git worktree. Match any linked Penpot design boards and verify your changes before finishing.`,
        story: threadStoryPin(story, snapshot.indexedRevision),
      }),
    );
    setNewThreadDialogOpen(true);
  }

  const updateThread =
    concord.usePatchApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId({
      mutation: {
        onError: (error) => {
          if (error.code === "thread_changed") void refreshThreadDetail();
          toast({
            type: "error",
            title: "Could not update thread",
            description: error.message,
          });
        },
        onSuccess: async (updated, variables) => {
          await Promise.all([
            client.invalidateQueries({ queryKey: threadsKey }),
            client.invalidateQueries({ queryKey: detailKey }),
          ]);
          if (variables.data.title !== undefined) {
            setRenameDialogOpen(false);
            toast({ title: `Renamed thread to "${updated.title}".` });
          } else if (variables.data.permissionMode !== undefined) {
            toast({
              title: `Switched to ${formatWorkbenchPermissionMode(updated.permissionMode)} mode.`,
            });
          }
        },
      },
    });

  const deleteThread =
    concord.useDeleteApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId({
      mutation: {
        onError: (error) =>
          toast({
            type: "error",
            title: "Could not delete thread",
            description: error.message,
          }),
        onSuccess: async () => {
          setDeleteDialogOpen(false);
          setDiffOpen(false);
          toast({ title: "Thread deleted." });
          await client.invalidateQueries({ queryKey: threadsKey });
          onSelect(null, { replace: true });
        },
      },
    });

  const setThreadStatus = (
    threadId: string,
    status: NonNullable<PatchWorkbenchThread["status"]>,
  ) => {
    updateThread.mutate(
      { workspaceId, threadId, data: { status } },
      {
        onSuccess: () => {
          if (status === "settled") setSettledOpen(true);
          toast({
            title:
              status === "settled" ? "Thread settled." : "Thread reopened.",
          });
        },
      },
    );
  };

  const [settledOpen, setSettledOpen] = useState<boolean>();

  const stories = storiesQuery.data?.artifacts ?? [];
  const isWorkingThread = (t: (typeof threads)[number]) =>
    t.status === "active";

  const bucketByStory = (bucketThreads: typeof threads) => {
    const groups = stories
      .map((story) => {
        const storyThreads = bucketThreads.filter(
          (t) =>
            (story.id && t.storyArtifactId === story.id) ||
            t.storyPath === story.path,
        );
        return { story, threads: storyThreads };
      })
      .filter((g) => g.threads.length > 0);
    const groupedThreadIds = new Set(
      groups.flatMap((g) => g.threads.map((t) => t.id)),
    );
    return {
      groups,
      otherThreads: bucketThreads.filter((t) => !groupedThreadIds.has(t.id)),
    };
  };

  const hasRailSearch = railSearch.trim().length > 0;
  const searchThreads = useMemo(
    () => (hasRailSearch ? createThreadSearch(railThreads, stories) : null),
    [hasRailSearch, railThreads, stories],
  );
  const matches = useMemo(
    () => searchThreads?.(railSearch) ?? railThreads,
    [searchThreads, railSearch, railThreads],
  );
  const filteredThreads = scheduledOnly
    ? matches.filter((t) => Boolean(t.scheduleId || t.scheduleRunId))
    : matches;
  const workingThreads = filteredThreads.filter(isWorkingThread);
  const settledThreads = filteredThreads.filter((t) => !isWorkingThread(t));
  const workingBucket = bucketByStory(workingThreads);
  const settledBucket = bucketByStory(settledThreads);
  const workingCount = workingThreads.length;
  const settledCount = settledThreads.length;
  const settledSectionOpen =
    hasRailSearch ||
    (settledOpen ?? settledThreads.some((t) => t.id === activeId));
  const selectThread = useCallback(
    (thread: RailThread) => {
      markThreadSeenNow(thread);
      onSelect({ id: thread.id, number: thread.number });
      setMobileRailOpen(false);
    },
    [markThreadSeenNow, onSelect],
  );
  const unreadThreadCount = useMemo(
    () =>
      railThreads.reduce(
        (count, t) =>
          count +
          (getWorkbenchThreadUnreadState(t, seenState, activeId === t.id).unread
            ? 1
            : 0),
        0,
      ),
    [railThreads, seenState, activeId],
  );
  const startableStories = stories.filter((s): s is typeof s & { id: string } =>
    Boolean(s.id && s.authoritative),
  );

  const pendingSend = useRef<{ draft: string; requestId: string } | null>(null);
  const composerScope = useRef({
    threadId: activeId,
    composer,
    finding: composerFinding,
  });
  composerScope.current = {
    threadId: activeId,
    composer,
    finding: composerFinding,
  };
  const [restoredSend, setRestoredSend] = useState<
    | (NonNullable<Awaited<ReturnType<typeof readFindingSend>>> & {
        key: string | null;
        workspaceId: string;
        threadId: string;
        userId: string;
      })
    | null
  >(null);
  const retryFindingSend =
    restoredSend?.workspaceId === workspaceId &&
    restoredSend.threadId === activeId &&
    restoredSend?.userId === currentUserId
      ? restoredSend
      : null;
  const recoveryScope = `${workspaceId}:${currentUserId}:${activeId}`;
  const [loadedRecoveryScope, setLoadedRecoveryScope] = useState<string | null>(
    null,
  );
  useEffect(() => {
    if (!activeId || !currentUserId || !canEditRun) return;
    const key = findingSendKey(workspaceId, currentUserId, activeId);
    if (!key) {
      setLoadedRecoveryScope(recoveryScope);
      return;
    }
    let active = true;
    void readFindingSend(key)
      .then((saved) => {
        if (active && saved)
          setRestoredSend({
            ...saved,
            key,
            workspaceId,
            threadId: activeId,
            userId: currentUserId,
          });
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoadedRecoveryScope(recoveryScope);
      });
    return () => {
      active = false;
    };
  }, [activeId, canEditRun, currentUserId, recoveryScope, workspaceId]);
  const sendMessage =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdMessages({
      mutation: {
        retry: (count, error) =>
          count === 0 &&
          (error instanceof TypeError ||
            error instanceof SyntaxError ||
            error.status >= 500),
        onMutate: async ({ data, threadId }) => {
          if (!data.finding || !data.requestId || !currentUserId) return;
          attachments.protectUploadsForRetry(data.attachmentIds ?? []);
          const draft = composerScope.current;
          const expiresAt =
            retryFindingSend?.data.requestId === data.requestId
              ? retryFindingSend.expiresAt
              : Date.now() + findingSendLifetimeMs;
          const currentAttachments = retryFindingSend
            ? attachments.collectForSend()
            : null;
          const preserveComposer =
            retryFindingSend?.data.requestId === data.requestId &&
            (JSON.stringify(composerFinding) !== JSON.stringify(data.finding) ||
              composer.trim() !== data.content ||
              !currentAttachments ||
              JSON.stringify(currentAttachments.attachmentIds) !==
                JSON.stringify(data.attachmentIds ?? []) ||
              JSON.stringify(currentAttachments.images) !==
                JSON.stringify(data.images ?? []));
          const key = findingSendKey(workspaceId, currentUserId, threadId);
          const saved = {
            data: { ...data, finding: data.finding, requestId: data.requestId },
            expiresAt,
          };
          let stored = false;
          try {
            if (!key) throw new Error("Finding request storage is unavailable");
            await writeFindingSend(key, saved);
            stored = true;
          } catch (error) {
            if (error instanceof FindingSendPendingError) {
              const saved =
                key && (await readFindingSend(key).catch(() => null));
              if (saved)
                setRestoredSend({
                  ...saved,
                  key,
                  workspaceId,
                  threadId,
                  userId: currentUserId,
                });
              throw error;
            }
            toast({
              type: "error",
              title: "Keep this tab open to retry the finding request.",
            });
          }
          return { preserveComposer, draft, saved, stored };
        },
        onSuccess: async (_data, variables, attempt) => {
          if (variables.data.finding && currentUserId) {
            attachments.releaseRetryUploads(variables.data.attachmentIds ?? []);
            const key = findingSendKey(
              workspaceId,
              currentUserId,
              variables.threadId,
            );
            if (key && variables.data.requestId)
              await clearFindingSend(key, variables.data.requestId).catch(
                () => undefined,
              );
            setRestoredSend((saved) =>
              saved?.data.requestId === variables.data.requestId ? null : saved,
            );
          }
          if (pendingSend.current?.requestId === variables.data.requestId)
            pendingSend.current = null;
          const currentDraft = composerScope.current;
          if (
            !attempt ||
            (!attempt.preserveComposer &&
              currentDraft.threadId === variables.threadId &&
              currentDraft.composer === attempt.draft.composer &&
              currentDraft.finding === attempt.draft.finding)
          ) {
            setComposer("");
            setComposerFinding(null);
            attachments.clearAfterSend(variables.threadId);
            if (linkedMessageId && thread?.id === variables.threadId) {
              onSelect(
                { id: thread.id, number: thread.number },
                { replace: true },
              );
            }
          }
          await Promise.all([
            client.invalidateQueries({ queryKey: detailKey }),
            client.invalidateQueries({ queryKey: threadsKey }),
            ...(variables.data.finding
              ? [
                  client.invalidateQueries({
                    queryKey:
                      concord.getGetApiWorkspacesWorkspaceIdCodeReviewsFindingsFindingIdQueryKey(
                        workspaceId,
                        variables.data.finding.findingId,
                      ),
                  }),
                ]
              : []),
          ]);
        },
        onError: async (error, { data, threadId }, attempt) => {
          if (!data.finding || !data.requestId || !currentUserId) return;
          const key = findingSendKey(workspaceId, currentUserId, threadId);
          const saved =
            attempt?.stored && key
              ? await readFindingSend(key).catch(() => attempt.saved)
              : attempt?.saved;
          if (saved?.data.requestId === data.requestId)
            setRestoredSend({
              ...saved,
              key,
              workspaceId,
              threadId,
              userId: currentUserId,
            });
          if (error instanceof ApiError && error.status === 409)
            await Promise.all([reviewsQuery.refetch(), remotePrs.refetch()]);
        },
      },
    });

  function discardFindingRetry(retry: NonNullable<typeof retryFindingSend>) {
    attachments.releaseRetryUploads(retry.data.attachmentIds ?? []);
    setRestoredSend((saved) =>
      saved?.data.requestId === retry.data.requestId ? null : saved,
    );
    if (pendingSend.current?.requestId === retry.data.requestId)
      pendingSend.current = null;
    sendMessage.reset();
    if (retry.key)
      void clearFindingSend(retry.key, retry.data.requestId).catch(
        () => undefined,
      );
  }

  const attachments = useWorkbenchAttachments({
    workspaceId,
    activeThreadId: activeId,
    isSending: sendMessage.isPending,
    onDraftMutated: () => {
      if (sendMessage.isError) sendMessage.reset();
    },
  });

  const addComposerFiles = (incomingFiles: File[]) => {
    threadDragDepthRef.current = 0;
    setThreadDragActive(false);
    void attachments.addFiles(incomingFiles);
  };

  const canDropAttachments = (dataTransfer: DataTransfer | null | undefined) =>
    Boolean(
      canEditRun &&
      thread?.status === "active" &&
      !sendMessage.isPending &&
      hasDraggedFiles(dataTransfer),
    );

  function submitSendMessage({
    content,
    mode,
  }: {
    content: string;
    mode: "steer" | "follow-up";
  }) {
    if (composerFinding && loadedRecoveryScope !== recoveryScope) {
      toast({
        title:
          "Concord is checking for an interrupted finding request. Try again.",
      });
      return;
    }
    if (composerFinding && retryFindingSend) {
      toast({
        type: "error",
        title: "Retry or discard the interrupted finding request first.",
      });
      return;
    }
    const collected = attachments.collectForSend();
    if (!collected) return;
    const { images, attachmentIds } = collected;
    const data = {
      ...(content ? { content } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      mode,
      ...(composerFinding ? { finding: composerFinding } : {}),
      ...(selectedModel
        ? {
            agentProfileId: selectedModel.agentProfileId,
            model: selectedModel.model,
          }
        : {}),
    };
    const draft = JSON.stringify([
      activeId,
      content,
      mode,
      selectedModel?.agentProfileId,
      selectedModel?.model,
      collected.imageIds,
      attachmentIds,
      composerFinding,
    ]);
    if (pendingSend.current?.draft !== draft) {
      pendingSend.current = { draft, requestId: createUuid() };
    }
    sendMessage.mutate({
      workspaceId,
      threadId: activeId ?? "",
      data: { ...data, requestId: pendingSend.current.requestId },
    });
  }

  const abortRun =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdAbort({
      mutation: {
        onSuccess: async () => {
          await client.invalidateQueries({ queryKey: detailKey });
        },
      },
    });

  const compactThread =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdCompact({
      mutation: {
        onError: (error) =>
          toast({
            type: "error",
            title: "Could not compact context",
            description: error.message,
          }),
        onSuccess: async () => {
          setComposer("");
          setComposerFinding(null);
          toast({ title: "Compacting conversation context..." });
          await client.invalidateQueries({ queryKey: detailKey });
        },
      },
    });

  const resetThread =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdReset({
      mutation: {
        onError: (error) =>
          toast({
            type: "error",
            title: "Could not reset context",
            description: error.message,
          }),
        onSuccess: async () => {
          setResetDialogOpen(false);
          setResetHandoff("");
          toast({ title: "Context reset" });
          await Promise.all([
            client.invalidateQueries({ queryKey: detailKey }),
            client.invalidateQueries({ queryKey: threadsKey }),
          ]);
        },
      },
    });

  useEffect(() => {
    if (!canEditRun || !thread || thread.status !== "active") return;
    function onResetCommand() {
      setResetHandoff("");
      setResetDialogOpen(true);
    }
    window.addEventListener("concord:workbench-reset-context", onResetCommand);
    return () =>
      window.removeEventListener(
        "concord:workbench-reset-context",
        onResetCommand,
      );
  }, [canEditRun, thread]);

  const retryThread =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdRetry({
      mutation: {
        onError: (error) =>
          toast({
            type: "error",
            title: "Retry failed",
            description: error.message,
          }),
        onSuccess: async (res) => {
          toast({
            title: res.compacted
              ? "Compacting context and resuming run."
              : "Resumed run.",
          });
          await Promise.all([
            client.invalidateQueries({ queryKey: detailKey }),
            client.invalidateQueries({ queryKey: threadsKey }),
          ]);
        },
        onSettled: () => setRetryingMode(null),
      },
    });

  function submitRetryThread(mode: "retry" | "compact") {
    if (!activeId) return;
    setRetryingMode(mode);
    retryThread.mutate({
      workspaceId,
      threadId: activeId,
      data: {
        compact: mode === "compact",
        ...(selectedModel
          ? {
              agentProfileId: selectedModel.agentProfileId,
              model: selectedModel.model,
            }
          : {}),
      },
    });
  }
  const renderThreadStatus = (status: string, isBusy: boolean) => {
    const cls = "h-5 px-1.5 text-2xs";
    if (status === "merged" || status === "settled")
      return (
        <Badge variant="outline" className={cls}>
          {status === "merged" ? "Merged" : "Settled"}
        </Badge>
      );
    if (activePendingQuestionCount || activePendingApprovalCount) {
      return (
        <Badge
          variant="outline"
          className={cn(cls, "border-warning/40 text-warning")}
        >
          {activePendingQuestionCount ? "Awaiting answer" : "Awaiting approval"}
        </Badge>
      );
    }
    if (isBusy) {
      return (
        <Badge variant="default" className={cls}>
          <Spinner data-icon="inline-start" />
          Running
        </Badge>
      );
    }
    return (
      <Badge variant="secondary" className={cls}>
        Open
      </Badge>
    );
  };

  const pushPr =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPushPr({
      mutation: {
        onError: (error) =>
          toast({
            type: "error",
            title: "Push failed",
            description: error.message,
          }),
        onSuccess: async (res) => {
          toast({
            title: `Pushed ${res.headSha.slice(0, 8)} to PR #${res.pullRequestNumber}.`,
          });
          await Promise.all([
            client.invalidateQueries({ queryKey: threadsKey }),
            client.invalidateQueries({ queryKey: detailKey }),
            client.invalidateQueries({
              queryKey:
                concord.getGetApiWorkspacesWorkspaceIdPullRequestsQueryKey(
                  workspaceId,
                ),
            }),
          ]);
        },
      },
    });

  const assistantProse =
    "max-w-none text-sm leading-relaxed text-foreground sm:text-body [&>:first-child]:mt-0 [&_p]:my-2.5 [&_ul]:my-2.5 [&_ul]:list-disc [&_ul]:ps-5 [&_ol]:my-2.5 [&_ol]:list-decimal [&_ol]:ps-5 [&_li]:my-0.5 [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:font-semibold [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-compact [&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:bg-muted/60 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_a]:text-primary [&_a]:underline";

  const renderThreadRow = (t: (typeof threads)[number]) => {
    const selected = activeId === t.id;
    const isBusy = selected ? Boolean(view?.busy ?? t.busy) : Boolean(t.busy);
    const pendingQuestions = selected
      ? (view?.pendingQuestions.length ?? t.pendingQuestionCount)
      : t.pendingQuestionCount;
    const pendingApprovals = selected
      ? detailQuery.data
        ? activePendingApprovalCount
        : t.pendingApprovalCount
      : t.pendingApprovalCount;
    return (
      <ThreadRow
        key={t.id}
        thread={t}
        selected={selected}
        isBusy={isBusy}
        pendingQuestions={pendingQuestions}
        pendingApprovals={pendingApprovals}
        unreadReason={
          getWorkbenchThreadUnreadState(t, seenState, selected).reason
        }
        age={formatThreadAge(t.updatedAt)}
        onSelect={selectThread}
      />
    );
  };

  const renderBucket = (bucket: ReturnType<typeof bucketByStory>) => (
    <div className="flex flex-col gap-1.5 pt-1">
      {bucket.groups.map(({ story, threads: sThreads }) => (
        <div key={story.path} className="flex flex-col gap-0.5">
          <div className="group/story flex items-center justify-between gap-1 px-2 pt-1 pb-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <BookOpenIcon className="size-3 shrink-0 text-muted-foreground/80" />
              <span
                className="truncate text-2xs font-medium text-muted-foreground"
                title={story.title ?? story.path}
              >
                {story.title ?? story.path}
              </span>
            </div>
            {canEdit && story.id && story.authoritative ? (
              <Button
                size="xxs"
                variant="ghost-muted"

                onClick={() => submitStartForStory(story)}
              >
                <PlayIcon data-icon="inline-start" />
                Code
              </Button>
            ) : null}
          </div>
          {sThreads.map(renderThreadRow)}
        </div>
      ))}

      {bucket.otherThreads.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          {bucket.groups.length > 0 ? (
            <span className="px-2 pt-1.5 pb-0.5 text-2xs font-medium text-muted-foreground/80">
              Other
            </span>
          ) : null}
          {bucket.otherThreads.map(renderThreadRow)}
        </div>
      ) : null}
    </div>
  );

  const showMobileRailBody = mobileRailOpen || !effectiveSelection;
  const totalRailItems = workingCount + settledCount;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] overflow-hidden [contain:size] lg:grid-cols-[17rem_minmax(0,1fr)] lg:grid-rows-1">
      <aside
        className="flex min-w-0 flex-col border-b bg-card/30 lg:overflow-hidden lg:border-e lg:border-b-0"
        aria-label="Stories and threads"
      >
        <div className="flex shrink-0 items-center justify-between gap-1 border-b px-2.5 py-1 lg:py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="hidden text-xs font-semibold tracking-tight text-foreground lg:inline">
              Workbench
            </span>
            <button
              type="button"
              onClick={() => setMobileRailOpen((open) => !open)}
              aria-expanded={showMobileRailBody}
              className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-xs font-semibold tracking-tight text-foreground hover:bg-muted/60 lg:hidden"
            >
              <ChevronRightIcon
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground transition-transform",
                  showMobileRailBody && "rotate-90",
                )}
              />
              <span>Workbench</span>
              {totalRailItems > 0 ? (
                <span className="font-mono text-2xs font-normal text-muted-foreground tabular-nums">
                  ({totalRailItems})
                </span>
              ) : null}
              {unreadThreadCount > 0 ? (
                <span
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-3xs font-medium text-primary-foreground tabular-nums"
                  aria-label={`${unreadThreadCount} unread ${unreadThreadCount === 1 ? "thread" : "threads"}`}
                >
                  {unreadThreadCount}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              aria-pressed={scheduledOnly}
              onClick={() => setScheduledOnly((v) => !v)}
              className={cn(
                "rounded-md border px-1.5 py-1 text-xs font-medium transition-colors",
                scheduledOnly
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              Scheduled
            </button>
          </div>
          <div className="flex items-center gap-0.5">
            {canEdit ? (
              startableStories.length > 0 ? (
                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <DropdownMenuTrigger
                          render={
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted"

                              aria-label="New coding thread"
                            />
                          }
                        />
                      }
                    >
                      <PlusIcon className="size-3.5" />
                    </TooltipTrigger>
                    <TooltipContent>New coding thread</TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent
                    align="end"
                    className="max-h-72 w-64 overflow-y-auto"
                  >
                    <DropdownMenuItem onSelect={() => openNewThreadDialog()}>
                      <MessageSquarePlusIcon className="size-3.5 shrink-0 text-primary" />
                      <span>New thread…</span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>Start from story</DropdownMenuLabel>
                      {startableStories.map((story) => (
                        <DropdownMenuItem
                          key={story.id}
                          onSelect={() => submitStartForStory(story)}
                        >
                          <BookOpenIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate">
                            {story.title ?? story.path}
                          </span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"

                        aria-label="New coding thread"
                        onClick={() => openNewThreadDialog()}
                      />
                    }
                  >
                    <PlusIcon className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipContent>New coding thread</TooltipContent>
                </Tooltip>
              )
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label="Configure agents"

                    render={
                      <Link
                        to="/$workspaceSlug/agents"
                        params={{ workspaceSlug }}
                      />
                    }
                  />
                }
              >
                <Settings2Icon className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent>Configure agents</TooltipContent>
            </Tooltip>
          </div>
        </div>

        <div
          className={cn(
            showMobileRailBody
              ? "flex max-h-[40dvh] lg:max-h-none"
              : "hidden lg:flex",
            "min-h-0 flex-1 flex-col overflow-hidden",
          )}
        >
          <div className="shrink-0 border-b px-2 py-1.5">
            <InputGroup>
              <InputGroupAddon align="inline-start">
                <SearchIcon className="size-3.5" aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                type="text"
                value={railSearch}
                onChange={(e) => setRailSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && railSearch) {
                    e.preventDefault();
                    setRailSearch("");
                  }
                }}
                placeholder="Filter threads…"
                aria-label="Filter threads by title, branch, or story"
              />
              {railSearch ? (
                <InputGroupAddon align="inline-end">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <InputGroupButton
                          size="icon-xs"
                          aria-label="Clear filter"
                          onClick={() => setRailSearch("")}
                        />
                      }
                    >
                      <XIcon className="size-3" />
                    </TooltipTrigger>
                    <TooltipContent>Clear filter</TooltipContent>
                  </Tooltip>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
            <Link
              to="/$workspaceSlug/workbench/search"
              params={{ workspaceSlug }}
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "mt-1 w-full justify-start",
              )}
            >
              <SearchIcon data-icon="inline-start" />
              Search messages
            </Link>
          </div>

          <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-1.5 py-1.5">
            {workingCount > 0 ? renderBucket(workingBucket) : null}

            {settledCount > 0 ? (
              <Collapsible
                open={settledSectionOpen}
                onOpenChange={setSettledOpen}
                className={cn(workingCount > 0 && "mt-1 border-t pt-1.5")}
              >
                <CollapsibleTrigger className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
                  <ChevronRightIcon
                    className={cn(
                      "size-3.5 shrink-0 transition-transform",
                      settledSectionOpen && "rotate-90",
                    )}
                  />
                  <span className="flex-1 text-left">Settled</span>
                  <span className="font-mono text-2xs tabular-nums">
                    {settledCount}
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  {renderBucket(settledBucket)}
                </CollapsibleContent>
              </Collapsible>
            ) : null}

            {hasRailSearch && totalRailItems === 0 ? (
              <Empty className="px-3 py-6">
                <EmptyHeader>
                  <EmptyTitle className="text-xs">
                    No matching threads
                  </EmptyTitle>
                  <EmptyDescription className="text-xs">
                    No threads match &ldquo;{railSearch.trim()}&rdquo;
                    {scheduledOnly ? " in scheduled runs" : ""}.
                  </EmptyDescription>
                </EmptyHeader>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setRailSearch("")}
                  >
                    Clear filter
                  </Button>
                  {scheduledOnly ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setScheduledOnly(false)}
                    >
                      Show all
                    </Button>
                  ) : null}
                </div>
              </Empty>
            ) : null}

            {canEdit && coding.missing ? (
              <div className="px-3 pb-2">
                <WorkspaceSetupHint
                  workspaceId={workspaceId}
                  missing={coding.missing}
                  onRetry={coding.retry}
                />
              </div>
            ) : null}
            {!hasRailSearch && scheduledOnly && totalRailItems === 0 ? (
              <Empty className="px-3 py-6">
                <EmptyHeader>
                  <EmptyTitle className="text-xs">
                    No scheduled threads
                  </EmptyTitle>
                  <EmptyDescription className="text-xs">
                    Scheduled agent runs will appear here once they start.
                  </EmptyDescription>
                </EmptyHeader>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setScheduledOnly(false)}
                >
                  Show all threads
                </Button>
              </Empty>
            ) : null}

            {!hasRailSearch &&
            !scheduledOnly &&
            totalRailItems === 0 &&
            stories.length > 0 ? (
              <div className="flex flex-col gap-0.5 pt-1">
                <span className="px-2 pb-1 text-2xs font-medium text-muted-foreground">
                  Stories
                </span>
                {stories.map((story) => (
                  <div
                    key={story.path}
                    className="flex items-center justify-between gap-1 rounded-md px-2 py-1 hover:bg-muted/60"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <BookOpenIcon className="size-3 shrink-0 text-muted-foreground" />
                      <span
                        className="truncate text-xs text-foreground"
                        title={story.title ?? story.path}
                      >
                        {story.title ?? story.path}
                      </span>
                    </div>
                    {canEdit && story.id && story.authoritative ? (
                      <Button
                        size="xxs"
                        variant="ghost"

                        onClick={() => submitStartForStory(story)}
                      >
                        <PlayIcon data-icon="inline-start" />
                        Code
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {!hasRailSearch &&
            !scheduledOnly &&
            stories.length === 0 &&
            totalRailItems === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                No threads yet.
              </p>
            ) : null}
          </div>
        </div>
        {canEdit ? (
          <NewThreadDialog
            workspaceId={workspaceId}
            open={newThreadDialogOpen}
            onOpenChange={setNewThreadDialogOpen}
            initialTitle={newThreadSeed.title}
            initialPrompt={newThreadSeed.prompt}
            story={newThreadSeed.story}
            onCreated={(created) =>
              onSelect({ id: created.id, number: created.number })
            }
          />
        ) : null}
      </aside>

      <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto bg-background">
        {thread ? (
          <div className="flex min-h-0 flex-1 flex-col bg-background">
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b bg-card/60 px-4 py-1 lg:py-2">
              <div className="flex min-w-0 flex-col gap-0.5 max-lg:w-full">
                {parentThread ? (
                  <Link
                    to="/$workspaceSlug/workbench/$threadNumber"
                    params={{
                      workspaceSlug,
                      threadNumber: String(parentThread.number),
                    }}
                    className="flex w-fit max-w-full items-center gap-1.5 rounded-sm text-xs text-muted-foreground hover:text-primary hover:underline focus-visible:outline-ring"
                  >
                    <GitForkIcon className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">
                      Parent: {parentThread.title}
                    </span>
                  </Link>
                ) : null}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h2
                    className={cn(
                      "min-w-0 wrap-anywhere text-base font-semibold tracking-tight text-foreground max-lg:flex-1 max-lg:leading-5 lg:line-clamp-2",
                      !threadDetailsOpen &&
                        "max-lg:line-clamp-2 max-lg:[@media(max-height:36rem)]:line-clamp-1",
                    )}
                  >
                    {thread.title}
                  </h2>
                  {renderThreadStatus(thread.status, Boolean(view?.busy))}
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    className="lg:hidden"
                    aria-label="Thread details"
                    aria-expanded={threadDetailsOpen}
                    onClick={() => setThreadDetailsOpen((open) => !open)}
                  >
                    <ChevronRightIcon
                      className={threadDetailsOpen ? "-rotate-90" : "rotate-90"}
                    />
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-compact text-foreground/80">
                  <div
                    className={cn(
                      "contents",
                      !threadDetailsOpen && "max-lg:hidden",
                    )}
                  >
                    {thread.activeModel ? (
                      <Badge
                        variant="secondary"
                        className="h-5 px-1.5 font-mono text-3xs"
                      >
                        {thread.activeProvider
                          ? `${thread.activeProvider}/${thread.activeModel}`
                          : thread.activeModel}
                      </Badge>
                    ) : null}
                    {view?.contextUsage ? (
                      <AiContextUsage usage={view.contextUsage} />
                    ) : null}
                    {thread.applicationRepositoryUrl &&
                      coding.applications.some(
                        (repo) => repo.kind === "application",
                      ) && (
                        <span
                          className="min-w-0 truncate font-mono"
                          title={thread.applicationRepositoryUrl}
                        >
                          {thread.applicationRepositoryUrl}
                        </span>
                      )}
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-mono">
                      <GitBranchIcon className="size-3 shrink-0" />
                      <span className="truncate">{thread.branch}</span>
                      <span>into</span>
                      <span>{thread.baseBranch}</span>
                    </span>
                    {thread.createdBy ? (
                      <span
                        className="inline-flex items-center gap-1 text-muted-foreground"
                        title={
                          thread.createdBy.email
                            ? `Started by ${thread.createdBy.name} (${thread.createdBy.email})`
                            : `Started by ${thread.createdBy.name}`
                        }
                      >
                        <span aria-hidden="true">·</span>
                        <UserAvatar
                          workspaceId={workspaceId}
                          user={thread.createdBy}
                          avatarUrl={
                            thread.createdBy.id === currentUserId
                              ? (account.data?.user.avatarUrl ?? null)
                              : undefined
                          }
                        />
                        <span className="truncate">
                          {thread.createdBy.name}
                        </span>
                      </span>
                    ) : null}
                  </div>
                  {thread.storyPath ? (
                    <Link
                      to="/$workspaceSlug/artifacts/$"
                      params={{ workspaceSlug, _splat: thread.storyPath }}
                      state={{ returnToThread: thread.number, storyFilters }}
                      search={omitUndefined({
                        product: true,
                        ...storyFilters,
                        rev: thread.storyRevision ?? undefined,
                      })}
                      className="font-medium text-primary hover:underline"
                    >
                      {thread.storyRevision
                        ? `Story at ${thread.storyRevision.slice(0, 7)}`
                        : "Published story"}
                    </Link>
                  ) : null}
                  {!detailQuery.isPending &&
                  !(canEditRun && thread.status === "active") ? (
                    <Badge
                      variant={
                        thread.permissionMode === "full_access"
                          ? "secondary"
                          : "outline"
                      }
                      className="h-4 px-1.5 text-3xs"
                    >
                      {formatWorkbenchPermissionMode(thread.permissionMode)}
                    </Badge>
                  ) : null}
                </div>
              </div>

              <div
                className={cn(
                  "flex flex-wrap items-center gap-1.5",
                  canEdit &&
                    thread.status === "active" &&
                    detailQuery.isPending &&
                    "max-sm:basis-68",
                )}
              >
                <CoViewerPresenceStack
                  workspaceId={workspaceId}
                  viewers={threadViewers}
                  currentUserId={currentUserId}
                  currentAvatarUrl={account.data?.user.avatarUrl ?? null}
                />
                <Button
                  size="compact"
                  variant={diffOpen ? "secondary" : "ghost"}

                  onClick={() => setDiffOpen((open) => !open)}
                >
                  <FileDiffIcon data-icon="inline-start" />
                  Diff
                  {diff?.changedFiles.length
                    ? ` (${diff.changedFiles.length})`
                    : ""}
                </Button>
                {canOpenEvidence && (
                  <>
                    <PreviewDialog
                      key={`preview-${thread.id}`}
                      workspaceId={workspaceId}
                      threadId={thread.id}
                    />
                    <EvidenceDialog
                      key={`evidence-${thread.id}`}
                      workspaceId={workspaceId}
                      threadId={thread.id}
                      showTrigger={hasEvidence}
                      open={
                        reviewDialog?.threadId === thread.id &&
                        reviewDialog.kind === "evidence"
                      }
                      onOpenChange={(open) =>
                        open
                          ? openReviewDialog(thread.id, "evidence", false)
                          : setReviewDialog(undefined)
                      }
                      finalFocus={() =>
                        reviewDialogFromMenu.current || !hasEvidence
                          ? threadActionsRef.current
                          : null
                      }
                    />
                  </>
                )}
                {canPush &&
                (thread.reviewHandoff
                  ? thread.reviewPushAvailable
                  : repositoryKind !== "context") ? (
                  <Button
                    size="compact"
                    variant="outline"

                    disabled={pushPr.isPending}
                    onClick={() =>
                      pushPr.mutate({
                        workspaceId,
                        threadId: activeId ?? "",
                        data: {},
                      })
                    }
                  >
                    {pushPr.isPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <GitPullRequestIcon data-icon="inline-start" />
                    )}
                    {pushPr.isPending
                      ? thread.pullRequestNumber
                        ? "Pushing..."
                        : "Preparing PR..."
                      : thread.pullRequestNumber
                        ? "Push to PR"
                        : "Push PR"}
                  </Button>
                ) : null}
                {sourceAvailable &&
                thread.pullRequestNumber &&
                workspace?.capabilities.includes("delivery") ? (
                  <Link
                    to="/$workspaceSlug/delivery"
                    params={{ workspaceSlug }}
                    search={omitUndefined({
                      pr: thread.pullRequestNumber,
                      prUrl: thread.pullRequestUrl ?? undefined,
                      repositoryKind: knownRepositoryKind,
                      ...threadSource,
                    })}
                    state={{ storyFilters }}
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                    })}
                  >
                    {pullRequestCount === 1 && primaryPullRequest
                      ? "View in Delivery"
                      : `View PR #${thread.pullRequestNumber} in Delivery`}
                  </Link>
                ) : null}
                {thread.scheduleId ? (
                  <Link
                    to="/$workspaceSlug/schedules"
                    params={{ workspaceSlug }}
                    search={{
                      scheduleId: thread.scheduleId,
                      ...(thread.scheduleRunId
                        ? { runId: thread.scheduleRunId }
                        : {}),
                    }}
                    className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <span>
                      Scheduled: {thread.scheduleName ?? "View schedule"}
                    </span>
                  </Link>
                ) : null}
                {workspace?.actions.includes("delivery.use") && (
                  <ForgeIssueLinks
                    workspaceId={workspaceId}
                    selection={{ kind: "thread", id: thread.id }}
                  />
                )}
                {canOpenPrStack && (
                  <WorkbenchPrStack
                    key={`pr-stack-${thread.id}`}
                    workspaceId={workspaceId}
                    threadId={thread.id}
                    active={thread.status === "active"}
                    open={
                      reviewDialog?.threadId === thread.id &&
                      reviewDialog.kind === "pullRequests"
                    }
                    onOpenChange={(open) =>
                      open
                        ? openReviewDialog(thread.id, "pullRequests", false)
                        : setReviewDialog(undefined)
                    }
                    triggerLabel={
                      pullRequestCount > 1
                        ? `${pullRequestCount} linked PRs`
                        : undefined
                    }
                    primaryPullRequest={primaryPullRequest}
                    finalFocus={() =>
                      reviewDialogFromMenu.current || pullRequestCount < 2
                        ? threadActionsRef.current
                        : null
                    }
                  />
                )}
                {pullRequestCount === 1 && singlePullRequest ? (
                  <a
                    href={browserForgeUrl(singlePullRequest.url)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-1.5 font-mono text-xs text-primary hover:underline"
                  >
                    PR #{singlePullRequest.number}
                    {primaryPullRequest?.status &&
                      ` · ${primaryPullRequest.status}`}
                    <ExternalLinkIcon aria-hidden="true" className="size-3" />
                  </a>
                ) : null}
                {sourceAvailable && canPush && thread.pullRequestNumber ? (
                  <Button
                    size="compact"
                    variant="outline"

                    disabled={reviewsQuery.isPending || reviewPr.isPending}
                    onClick={() => {
                      if (reviewsQuery.isError) {
                        setDiffOpen(true);
                      } else if (selectedPrReview) {
                        setShowInlineFindings(true);
                        const firstOpen =
                          selectedPrReview.findings.find(
                            (f) => f.decision === "open",
                          ) ?? selectedPrReview.findings[0];
                        if (firstOpen) focusReviewFinding(firstOpen);
                        setDiffOpen(true);
                      } else {
                        submitReviewPr();
                      }
                    }}
                  >
                    {reviewPr.isPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : null}
                    {reviewPr.isPending
                      ? "Reviewing..."
                      : reviewsQuery.isError
                        ? "Review history unavailable"
                        : selectedPrReview
                          ? `${openReviewFindings} open ${openReviewFindings === 1 ? "finding" : "findings"} at ${selectedPrReview.headRevision.slice(0, 8)}`
                          : "Review with AI"}
                  </Button>
                ) : null}
                {sourceAvailable &&
                  repositoryKind !== "context" &&
                  !thread.reviewHandoff &&
                  thread?.pullRequestNumber &&
                  thread.pullRequestUrl &&
                  !remotePr?.mergeReceipt &&
                  !remotePr?.unverifiedMergeReceipt &&
                  (canPush || (canEditRun && remotePr?.state === "merged")) && (
                    <ReviewMergeButton
                      recordHostMerge={remotePr?.state === "merged"}
                      key={`merge-${thread.id}`}
                      threadId={thread.id}
                      workspaceId={workspaceId}
                      number={thread.pullRequestNumber}
                      url={thread.pullRequestUrl}
                      head={pushedHead}
                      connectionId={remotePrs.data?.connectionId}
                      sourceGeneration={remotePrs.data?.sourceGeneration}
                    />
                  )}
                {canManageRun && thread.status === "settled" ? (
                  <Button
                    type="button"
                    size="compact"
                    variant="outline"

                    disabled={updateThread.isPending}
                    onClick={() => setThreadStatus(thread.id, "active")}
                  >
                    <RotateCcwIcon data-icon="inline-start" />
                    Reopen
                  </Button>
                ) : null}
                {canEdit ? (
                  <DropdownMenu>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <DropdownMenuTrigger
                            render={
                              <Button
                                ref={threadActionsRef}
                                type="button"
                                size="icon-sm"
                                variant="ghost-muted"
                                aria-label="Thread actions"
                              />
                            }
                          />
                        }
                      >
                        <MoreHorizontalIcon className="size-4" />
                      </TooltipTrigger>
                      <TooltipContent>Thread actions</TooltipContent>
                    </Tooltip>
                    <DropdownMenuContent align="end" className="w-48">
                      {canOpenEvidence && !hasEvidence && (
                        <DropdownMenuItem
                          onSelect={() =>
                            openReviewDialog(thread.id, "evidence", true)
                          }
                        >
                          <ImagesIcon />
                          Evidence
                        </DropdownMenuItem>
                      )}
                      {canOpenPrStack && pullRequestCount < 2 && (
                        <DropdownMenuItem
                          onSelect={() =>
                            openReviewDialog(thread.id, "pullRequests", true)
                          }
                        >
                          <GitPullRequestIcon />
                          Linked pull requests
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        onSelect={() => {
                          setRenameValue(thread.title);
                          setRenameDialogOpen(true);
                        }}
                      >
                        <PencilIcon className="size-3.5" />
                        Rename thread
                      </DropdownMenuItem>
                      {canEditRun && thread.status === "active" ? (
                        <DropdownMenuItem
                          disabled={resetThread.isPending}
                          onSelect={() => {
                            setResetHandoff("");
                            setResetDialogOpen(true);
                          }}
                        >
                          <RotateCcwIcon className="size-3.5" />
                          Reset context
                        </DropdownMenuItem>
                      ) : null}
                      {canManageRun && thread.status === "active" ? (
                        <DropdownMenuItem
                          disabled={
                            updateThread.isPending ||
                            view?.busy ||
                            view?.compacting ||
                            Boolean(view?.pendingQuestions.length)
                          }
                          onSelect={() => setThreadStatus(thread.id, "settled")}
                        >
                          <CircleCheckIcon className="size-3.5" />
                          Mark as settled
                        </DropdownMenuItem>
                      ) : canManageRun && thread.status === "settled" ? (
                        <DropdownMenuItem
                          disabled={updateThread.isPending}
                          onSelect={() => setThreadStatus(thread.id, "active")}
                        >
                          <RotateCcwIcon className="size-3.5" />
                          Reopen thread
                        </DropdownMenuItem>
                      ) : null}
                      {canManageRun && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => setDeleteDialogOpen(true)}
                          >
                            <Trash2Icon className="size-3.5" />
                            Delete thread
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            </header>

            {(profileUnavailable || showPersonalHandoff) && (
              <Alert>
                <AlertTitle>
                  {handoffStatus
                    ? handoffMessages[handoffStatus]
                    : profileRestriction === "disabled"
                      ? "This thread uses a disabled agent profile."
                      : "The agent profile for this thread is unavailable."}
                </AlertTitle>
                {handoffStatus === "error" && (
                  <AlertDescription>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void replacementProfiles.refetch()}
                    >
                      Try again
                    </Button>
                  </AlertDescription>
                )}
                {canSwitchProfile && (
                  <AlertDescription>
                    <DropdownMenu key={thread.agentProfileId}>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={
                              !availableProfiles?.length ||
                              updateThread.isPending
                            }
                          />
                        }
                      >
                        Switch agent profile
                      </DropdownMenuTrigger>
                      <DropdownMenuContent>
                        {availableProfiles?.map((profile) => (
                          <DropdownMenuItem
                            key={profile.id}
                            onSelect={() =>
                              updateThread.mutate({
                                workspaceId,
                                threadId: thread.id,
                                data: {
                                  agentProfileId: profile.id,
                                  expectedAgentProfileId: thread.agentProfileId,
                                },
                              })
                            }
                          >
                            {profile.name}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </AlertDescription>
                )}
              </Alert>
            )}

            <div
              className="relative flex min-h-32 flex-1 flex-col"
              onDragEnter={(e) => {
                if (!canDropAttachments(e.dataTransfer)) return;
                e.preventDefault();
                threadDragDepthRef.current += 1;
                setThreadDragActive(true);
              }}
              onDragOver={(e) => {
                if (!canDropAttachments(e.dataTransfer)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
              }}
              onDragLeave={(e) => {
                if (!hasDraggedFiles(e.dataTransfer)) return;
                e.preventDefault();
                threadDragDepthRef.current = Math.max(
                  0,
                  threadDragDepthRef.current - 1,
                );
                if (threadDragDepthRef.current === 0)
                  setThreadDragActive(false);
              }}
              onDrop={(e) => {
                if (!canDropAttachments(e.dataTransfer)) return;
                e.preventDefault();
                threadDragDepthRef.current = 0;
                setThreadDragActive(false);
                const files = Array.from(e.dataTransfer.files);
                if (files.length > 0) void addComposerFiles(files);
              }}
            >
              {threadDragActive ? (
                <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-primary/60 bg-background/80 backdrop-blur-[2px]">
                  <span className="rounded-full bg-card px-4 py-1.5 text-sm font-medium text-foreground shadow-sm ring-1 ring-border">
                    Drop files or images to attach
                  </span>
                </div>
              ) : null}
              <div className="max-h-[42%] shrink-0 overflow-y-auto">
                {childTasks.length > 0 ? (
                  <section
                    className="border-b px-4 py-2"
                    aria-label="Child threads"
                  >
                    <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                      Child threads
                    </h3>
                    <ul className="border-s border-border ps-2">
                      {childTasks.map((task) => (
                        <li key={task.id}>
                          <Link
                            to="/$workspaceSlug/workbench/$threadNumber"
                            params={{
                              workspaceSlug,
                              threadNumber: String(task.threadNumber),
                            }}
                            className="group flex items-start gap-2 rounded-md px-2 py-2 text-start hover:bg-accent/70 focus-visible:outline-2 focus-visible:outline-ring sm:items-center"
                          >
                            <GitForkIcon
                              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground sm:mt-0"
                              aria-hidden
                            />
                            <span className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]">
                              <span className="block font-medium group-hover:text-primary">
                                {task.title}
                              </span>
                              <span className="flex flex-wrap gap-x-2 text-muted-foreground">
                                <span>{task.owner}</span>
                                {task.answeredBy ? (
                                  <span>Answered by {task.answeredBy}</span>
                                ) : null}
                                {task.detail ? (
                                  <span>{task.detail}</span>
                                ) : null}
                                <RelativeTime iso={task.updatedAt} />
                              </span>
                            </span>
                            <Badge
                              variant={
                                task.state === "Running" ? "default" : "outline"
                              }
                              className={cn(
                                "shrink-0 text-2xs",
                                task.state === "Blocked" ||
                                  task.state === "Waiting for input"
                                  ? "border-warning/40 text-warning"
                                  : undefined,
                              )}
                            >
                              {task.state}
                            </Badge>
                            <ChevronRightIcon
                              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground sm:mt-0"
                              aria-hidden
                            />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
                {sharedTasks.length > 0 && (
                  <details
                    key={activeId}
                    className="border-b bg-background text-xs"
                  >
                    <summary className="sticky top-0 cursor-pointer bg-background px-4 py-2 font-medium focus-visible:outline-offset-[-2px]">
                      Shared tasks{" "}
                      <span
                        className="ms-2 text-muted-foreground"
                        aria-live="polite"
                      >
                        {unresolved
                          ? `${unresolved} unresolved`
                          : `${sharedTasks.length} resolved`}
                      </span>
                    </summary>
                    <ul
                      aria-label="Shared tasks"
                      className="divide-y border-t bg-muted/30 px-4"
                    >
                      {sharedTasks.map((task) => {
                        const kind = {
                          Run: "Run",
                          child: "Child",
                          command: "Command",
                          watch: "Watch",
                        }[task.kind];
                        const title = `${kind}${task.threadNumber ? ` #${task.threadNumber}` : ""}: ${task.title}`;
                        const command =
                          task.kind === "command" &&
                          threadCommands.some(
                            (command) => command.id === task.id,
                          );
                        const evidence = task.pullRequestUrl
                          ? browserForgeUrl(task.pullRequestUrl)
                          : task.sessionId
                            ? concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdUrl(
                                workspaceId,
                                task.sessionId,
                              )
                            : undefined;
                        return (
                          <li
                            key={`${task.kind}:${task.id}`}
                            className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 [overflow-wrap:anywhere]"
                          >
                            <span className="w-32 shrink-0 font-medium">
                              {task.state}
                            </span>
                            <div className="min-w-0 flex-1 basis-40">
                              {task.threadNumber ? (
                                <Link
                                  className="text-primary underline underline-offset-2"
                                  to="/$workspaceSlug/workbench/$threadNumber"
                                  params={{
                                    workspaceSlug,
                                    threadNumber: String(task.threadNumber),
                                  }}
                                >
                                  {title}
                                </Link>
                              ) : command ? (
                                <button
                                  type="button"
                                  className="cursor-pointer text-start text-primary underline underline-offset-2"
                                  onClick={() => setInspectCommandId(task.id)}
                                >
                                  {title}
                                </button>
                              ) : evidence ? (
                                <a
                                  className="text-primary underline underline-offset-2"
                                  href={evidence}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {title}
                                </a>
                              ) : (
                                title
                              )}
                              <div className="mt-1 flex flex-wrap gap-x-3 text-muted-foreground">
                                <span>Owner: {task.owner}</span>
                                {task.answeredBy && (
                                  <span>Answered by {task.answeredBy}</span>
                                )}
                                {task.detail && <span>{task.detail}</span>}
                              </div>
                            </div>
                            <time
                              className="text-muted-foreground"
                              dateTime={task.updatedAt}
                            >
                              {formatExactTime(task.updatedAt)}
                            </time>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                )}
                {accessibleDetail?.activeWaits?.length ? (
                  <div className="divide-y border-b bg-muted/40 px-4 text-xs">
                    {accessibleDetail.activeWaits.map((wait) => (
                      <div
                        key={wait.id}
                        role="group"
                        aria-label={
                          wait.childNumber
                            ? `Wait for thread #${wait.childNumber}`
                            : wait.label
                        }
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 [overflow-wrap:anywhere]"
                      >
                        <span>
                          {wait.outcome
                            ? null
                            : wait.deliveryStatus
                              ? "Notification for"
                              : "Waiting for"}{" "}
                          {wait.childNumber ? (
                            <Link
                              className="text-primary underline underline-offset-2"
                              to="/$workspaceSlug/workbench/$threadNumber"
                              params={{
                                workspaceSlug,
                                threadNumber: String(wait.childNumber),
                              }}
                            >
                              thread #{wait.childNumber}
                              {wait.childTitle && `: ${wait.childTitle}`}
                            </Link>
                          ) : (
                            wait.label
                          )}{" "}
                          {wait.outcome ? (
                            <span className="font-medium">
                              {wait.outcome}
                              {wait.cancelledBy && ` by ${wait.cancelledBy}`}
                            </span>
                          ) : wait.deliveryStatus === "delivering" ? (
                            "is being delivered."
                          ) : wait.deliveryStatus === "missing_journal" ? (
                            "needs the missing thread journal. Restore it before the deadline. Concord retries automatically until then."
                          ) : wait.deliveryStatus === "failed" ? (
                            "failed. Start a new wait."
                          ) : (
                            <>
                              {wait.deliveryStatus === "retrying"
                                ? "will retry until"
                                : "until"}{" "}
                              <time dateTime={wait.deadline}>
                                {new Date(wait.deadline).toLocaleString()}
                              </time>
                            </>
                          )}
                        </span>
                        {wait.purpose && <span>Purpose: {wait.purpose}</span>}
                        <span className="text-muted-foreground">
                          Owner: {wait.actorName}
                        </span>
                        {(wait.outcome ||
                          (wait.deliveryStatus &&
                            wait.deliveryStatus !== "retrying")) && (
                          <span className="text-muted-foreground">
                            Deadline:{" "}
                            <time dateTime={wait.deadline}>
                              {new Date(wait.deadline).toLocaleString()}
                            </time>
                          </span>
                        )}
                        {canUseEngineering &&
                          canAccessProfile &&
                          !wait.outcome &&
                          (!wait.deliveryStatus ||
                            wait.deliveryStatus === "retrying") && (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={cancelWait.isPending}
                              onClick={() =>
                                cancelWait.mutate({
                                  workspaceId,
                                  threadId: accessibleDetail.thread.id,
                                  watchId: wait.id,
                                })
                              }
                            >
                              Cancel wait
                            </Button>
                          )}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
              {(cancelWait.isError || cancelWait.data?.cancelled === false) &&
                cancelWait.variables?.threadId ===
                  accessibleDetail?.thread.id && (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 border-b px-4 py-1 text-xs"
                  >
                    {cancelWait.isError
                      ? "Could not cancel this wait. Try again."
                      : "The wait changed before you could cancel it."}
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => cancelWait.reset()}
                    >
                      Dismiss
                    </Button>
                  </div>
                )}
              {streamState === "reconnecting" || streamState === "error" ? (
                <div
                  role={streamState === "error" ? "alert" : "status"}
                  aria-live="polite"
                  className={cn(
                    "flex shrink-0 items-center justify-between gap-2 border-b px-4 py-1.5 text-xs text-foreground",
                    streamState === "error"
                      ? "border-destructive/30 bg-destructive/10"
                      : "border-warning/30 bg-warning/10",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <WifiOffIcon
                      className={cn(
                        "size-3.5 shrink-0",
                        streamState === "error"
                          ? "text-destructive"
                          : "text-warning",
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {streamError ??
                        (streamState === "error"
                          ? "Live updates disconnected."
                          : "Live updates disconnected, reconnecting...")}
                    </span>
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="shrink-0"
                    onClick={reconnect}
                  >
                    <RefreshCwIcon data-icon="inline-start" />
                    {streamState === "error" ? "Reconnect" : "Refresh"}
                  </Button>
                </div>
              ) : null}

              {view?.compacting ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
                >
                  <Spinner className="size-3.5 shrink-0" />
                  <span>Compacting conversation context...</span>
                </div>
              ) : null}

              {view?.runFailure ||
              view?.compactionFailure ||
              (view && detailQuery.isError) ? (
                <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-4 pt-3">
                  {view?.runFailure ? (
                    <Alert variant="destructive">
                      <AlertTitle>
                        {formatRunFailureTitle(view.runFailure)}
                      </AlertTitle>
                      <AlertDescription className="flex flex-col gap-2">
                        {view.runFailure.detail ? (
                          <span>{view.runFailure.detail}</span>
                        ) : null}
                        {canEditRun &&
                        thread.status === "active" &&
                        !view.busy &&
                        !view.compacting &&
                        view.runFailure.retryable !== false ? (
                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {view.runFailure.kind === "context_limit" ||
                            view.runFailure.canCompactAndRetry ? (
                              <>
                                <RetryActionButton
                                  mode="compact"
                                  label="Compact & retry"
                                  pendingLabel="Compacting & retrying..."
                                  isPending={retryThread.isPending}
                                  retryingMode={retryingMode}
                                  onRetry={submitRetryThread}
                                />
                                <RetryActionButton
                                  mode="retry"
                                  label="Retry without compacting"
                                  variant="ghost"
                                  showIcon={false}
                                  isPending={retryThread.isPending}
                                  retryingMode={retryingMode}
                                  onRetry={submitRetryThread}
                                />
                              </>
                            ) : (
                              <>
                                <RetryActionButton
                                  mode="retry"
                                  label="Retry"
                                  pendingLabel="Retrying..."
                                  isPending={retryThread.isPending}
                                  retryingMode={retryingMode}
                                  onRetry={submitRetryThread}
                                />
                                {view.runFailure.kind === "model_error" ? (
                                  <RetryActionButton
                                    mode="compact"
                                    label="Compact & retry"
                                    variant="ghost"
                                    showIcon={false}
                                    isPending={retryThread.isPending}
                                    retryingMode={retryingMode}
                                    onRetry={submitRetryThread}
                                  />
                                ) : null}
                              </>
                            )}
                          </div>
                        ) : null}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {view?.compactionFailure ? (
                    <Alert variant="destructive">
                      <AlertTitle>Context compaction failed</AlertTitle>
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                        <span>{view.compactionFailure.error}</span>
                        {!view?.runFailure &&
                        canEditRun &&
                        thread.status === "active" &&
                        !view.busy &&
                        !view.compacting ? (
                          <RetryActionButton
                            mode="compact"
                            label="Compact & retry"
                            pendingLabel="Compacting & retrying..."
                            isPending={retryThread.isPending}
                            retryingMode={retryingMode}
                            onRetry={submitRetryThread}
                          />
                        ) : null}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {view && detailQuery.isError ? (
                    <LoadErrorAlert
                      title="Failed to refresh thread"
                      message={detailQuery.error.message}
                      onRetry={() => void detailQuery.refetch()}
                    />
                  ) : null}
                </div>
              ) : null}

              <div className="min-h-16 flex-1 lg:min-h-32">
                {profileUnavailable ? null : !view && detailQuery.isPending ? (
                  <TranscriptSkeleton label="Loading transcript" />
                ) : !view && detailQuery.isError ? (
                  <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-8">
                    <LoadErrorAlert
                      title="Failed to load thread"
                      message={detailQuery.error.message}
                      onRetry={() => void detailQuery.refetch()}
                    />
                  </div>
                ) : linkedMessageId && linkedMessageQuery.isError ? (
                  <LoadErrorAlert
                    centered
                    title="Could not open linked message"
                    message={linkedMessageQuery.error.message}
                    onRetry={() => void linkedMessageQuery.refetch()}
                  />
                ) : linkedMessageId && !linkedMessagePage ? (
                  <TranscriptSkeleton label="Loading linked message" />
                ) : (
                  <MessageScrollerProvider
                    key={`${thread.id}:${search.message ?? ""}`}
                    autoScroll={!linkedMessageId}
                  >
                    <MessageScroller>
                      <MessageScrollerViewport
                        aria-label="Thread messages"
                        className="px-4 py-2 lg:py-4"
                      >
                        <MessageScrollerContent className="mx-auto w-full max-w-[46rem] gap-2 wrap-anywhere lg:gap-4 lg:pb-2">
                          {linkedMessageId ? (
                            <div className="flex flex-wrap justify-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  void copyMessageLink(linkedMessageId)
                                }
                              >
                                Copy message link
                              </Button>
                              <Link
                                to="/$workspaceSlug/workbench/$threadNumber"
                                params={{
                                  workspaceSlug,
                                  threadNumber: String(thread.number),
                                }}
                                replace
                                className={buttonVariants({
                                  size: "sm",
                                  variant: "outline",
                                })}
                              >
                                Jump to latest
                              </Link>
                              {messageLink?.entryId === linkedMessageId ? (
                                <Input
                                  aria-label="Message link"
                                  className="w-full"
                                  value={messageLink.url}
                                  readOnly
                                  onFocus={(event) =>
                                    event.currentTarget.select()
                                  }
                                />
                              ) : null}
                            </div>
                          ) : null}
                          {mergedTranscript.hasEarlier ? (
                            <div className="flex flex-col items-center gap-2 pb-1">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={loadingEarlier}
                                onClick={handleLoadEarlier}
                                className="w-full sm:w-auto"
                              >
                                {loadingEarlier
                                  ? "Loading earlier…"
                                  : "Load earlier"}
                              </Button>
                              {activeLoadEarlierError ? (
                                <p
                                  role="alert"
                                  className="text-center text-xs text-destructive"
                                >
                                  {activeLoadEarlierError}
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                          {groupedTurns.map((turn) => {
                            if (turn.kind === "user") {
                              const mentionParsed = parseMentionContextBlocks(
                                turn.item.submittedText === undefined
                                  ? turn.item.text
                                  : turn.item.text.slice(
                                      turn.item.submittedText.length,
                                    ),
                              );
                              const skillParsed = parseInvokedSkillBlocks(
                                mentionParsed.displayText,
                              );
                              const displayText =
                                turn.item.submittedText ??
                                skillParsed.displayText;
                              const loadedSkills = skillParsed.loadedSkills;
                              const loadedMentions =
                                mentionParsed.loadedMentions;
                              const author = turn.item.author;
                              const turnImages = (turn.item.images ?? []).map(
                                (img, idx) => ({
                                  src: concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdEntriesEntryIdImagesImageIndexUrl(
                                    workspaceId,
                                    thread.id,
                                    turn.item.id,
                                    String(img.index),
                                  ),
                                  alt: `Attached image ${idx + 1}`,
                                }),
                              );
                              const turnAttachments = (
                                turn.item.attachments ?? []
                              ).map((att) => ({
                                ...att,
                                href: concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdAttachmentsAttachmentIdUrl(
                                  workspaceId,
                                  thread.id,
                                  att.id,
                                ),
                              }));
                              return (
                                <MessageScrollerItem
                                  key={turn.item.id}
                                  messageId={turn.item.id}
                                  {...linkedMessageProps(turn.item.id)}
                                >
                                  <Message align="end">
                                    <MessageContent className="max-w-[85%] gap-1">
                                      {author ? (
                                        <MessageHeader className="gap-1.5 px-1">
                                          <UserAvatar
                                            workspaceId={workspaceId}
                                            user={author}
                                            avatarUrl={
                                              author.id === currentUserId
                                                ? (account.data?.user
                                                    .avatarUrl ?? null)
                                                : undefined
                                            }
                                          />
                                          <span className="truncate">
                                            {author.name}
                                          </span>
                                          {turn.item.timestamp ? (
                                            <RelativeTime
                                              iso={turn.item.timestamp}
                                              className="text-2xs font-normal text-muted-foreground/80"
                                            />
                                          ) : null}
                                        </MessageHeader>
                                      ) : null}
                                      <Bubble
                                        variant="secondary"
                                        align="end"
                                        className="rounded-2xl px-4 py-2.5 text-sm"
                                      >
                                        <BubbleContent>
                                          {turnImages.length > 0 ? (
                                            <AttachmentGroup
                                              className={cn(
                                                "gap-2 py-0",
                                                (displayText ||
                                                  turnAttachments.length > 0) &&
                                                  "mb-2",
                                              )}
                                            >
                                              {turnImages.map((img, idx) => (
                                                <Attachment
                                                  key={`${turn.item.id}-img-${idx}`}
                                                  orientation="vertical"
                                                  className="w-36"
                                                >
                                                  <AttachmentTrigger
                                                    onClick={() =>
                                                      setTranscriptLightbox({
                                                        images: turnImages,
                                                        index: idx,
                                                      })
                                                    }
                                                    aria-label={`View ${img.alt}`}
                                                    className="cursor-zoom-in"
                                                  />
                                                  <AttachmentMedia variant="image">
                                                    <img
                                                      src={img.src}
                                                      alt={img.alt}
                                                      loading="lazy"
                                                    />
                                                  </AttachmentMedia>
                                                </Attachment>
                                              ))}
                                            </AttachmentGroup>
                                          ) : null}
                                          {turnAttachments.length > 0 ? (
                                            <div
                                              className={cn(
                                                "flex flex-wrap gap-1.5",
                                                displayText && "mb-2",
                                              )}
                                            >
                                              {turnAttachments.map((att) => (
                                                <a
                                                  key={`${turn.item.id}-file-${att.id}`}
                                                  href={att.href}
                                                  download={att.name}
                                                  className="inline-flex max-w-64 items-center gap-2 rounded-lg border bg-background/70 px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-background"
                                                >
                                                  <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                                  <span className="min-w-0 flex-1 truncate font-medium">
                                                    {att.name}
                                                  </span>
                                                  <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                                                    {formatWorkbenchAttachmentSize(
                                                      att.sizeBytes,
                                                    )}
                                                  </span>
                                                  <DownloadIcon className="size-3 shrink-0 text-muted-foreground" />
                                                </a>
                                              ))}
                                            </div>
                                          ) : null}
                                          {displayText ? (
                                            <FormattedMessage
                                              text={displayText}
                                              linkUrls
                                            />
                                          ) : null}
                                          {turn.item.findingId && (
                                            <Link
                                              to="/$workspaceSlug/delivery"
                                              params={{ workspaceSlug }}
                                              search={{
                                                finding: turn.item.findingId,
                                              }}
                                              className="text-xs text-primary underline"
                                            >
                                              Open review finding
                                            </Link>
                                          )}
                                          {loadedSkills.length > 0 ||
                                          loadedMentions.length > 0 ? (
                                            <div
                                              className={cn(
                                                "flex flex-wrap items-center gap-1.5",
                                                (displayText ||
                                                  turnImages.length > 0) &&
                                                  "mt-2",
                                              )}
                                            >
                                              {loadedSkills.map((sk) => (
                                                <Badge
                                                  key={`skill:${sk.name}`}
                                                  variant="outline"
                                                  className="h-5 gap-1 px-1.5 font-mono text-2xs"
                                                >
                                                  <BookOpenIcon className="size-3" />
                                                  ${sk.name}
                                                </Badge>
                                              ))}
                                              {loadedMentions.map((m) => (
                                                <Badge
                                                  key={`mention:${m.kind}:${m.path}:${m.name ?? ""}:${m.line ?? ""}`}
                                                  variant="outline"
                                                  title={
                                                    m.lines
                                                      ? `${m.path} (lines ${m.lines})`
                                                      : m.path
                                                  }
                                                  className="h-5 max-w-[260px] gap-1 px-1.5 font-mono text-2xs"
                                                >
                                                  {m.kind === "symbol" ? (
                                                    <Code2Icon className="size-3 shrink-0" />
                                                  ) : (
                                                    <FileTextIcon className="size-3 shrink-0" />
                                                  )}
                                                  <span className="truncate">
                                                    {m.kind === "symbol" &&
                                                    m.name
                                                      ? `@${m.name}${m.line ? `:${m.line}` : ""}`
                                                      : `@${m.path}${m.line ? `:${m.line}` : ""}`}
                                                  </span>
                                                </Badge>
                                              ))}
                                            </div>
                                          ) : null}
                                        </BubbleContent>
                                      </Bubble>
                                    </MessageContent>
                                  </Message>
                                </MessageScrollerItem>
                              );
                            }

                            if (turn.kind === "trace") {
                              return (
                                <WorkbenchToolTrace
                                  key={turn.id}
                                  id={turn.id}
                                  steps={turn.steps}
                                  live={
                                    turn === groupedTurns.at(-1)
                                      ? (liveTranscriptActivity ?? undefined)
                                      : undefined
                                  }
                                />
                              );
                            }

                            if (turn.item.kind === "system") {
                              const [heading, ...rest] =
                                turn.item.text.split("\n");
                              const detail = rest.join("\n").trim();
                              const isResetWithHandoff =
                                heading === "Context reset" &&
                                detail.length > 0;
                              return (
                                <MessageScrollerItem
                                  key={turn.item.id}
                                  messageId={turn.item.id}
                                >
                                  <Marker variant="separator">
                                    <MarkerContent>{heading}</MarkerContent>
                                  </Marker>
                                  {isResetWithHandoff ? (
                                    <div className="mx-auto mt-1.5 max-w-2xl rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs whitespace-pre-wrap text-muted-foreground">
                                      <span className="font-medium text-foreground">
                                        Handoff:{" "}
                                      </span>
                                      {detail}
                                    </div>
                                  ) : null}
                                </MessageScrollerItem>
                              );
                            }

                            if (turn.item.kind === "question") {
                              const author = turn.item.author;
                              const delegation = turn.item.delegation;
                              return (
                                <MessageScrollerItem
                                  key={turn.item.id}
                                  messageId={turn.item.id}
                                  {...linkedMessageProps(turn.item.id)}
                                >
                                  <Message>
                                    <MessageContent className="gap-2">
                                      <MessageHeader className="gap-1.5">
                                        {delegation
                                          ? `${delegation.parentProfileName} answered for ${delegation.initiator.name}`
                                          : `${author?.name ?? "Participant"} answered`}
                                        {turn.item.timestamp ? (
                                          <RelativeTime
                                            iso={turn.item.timestamp}
                                          />
                                        ) : null}
                                      </MessageHeader>
                                      <Bubble variant="secondary">
                                        <BubbleContent className="flex flex-col gap-3">
                                          {delegation ? (
                                            <Link
                                              to="/$workspaceSlug/workbench/$threadNumber"
                                              params={{
                                                workspaceSlug,
                                                threadNumber: String(
                                                  delegation.parentNumber,
                                                ),
                                              }}
                                              search={{
                                                message: delegation.source,
                                              }}
                                              preload={false}
                                              className="text-xs underline"
                                            >
                                              Source in thread{" "}
                                              {delegation.parentNumber}
                                            </Link>
                                          ) : null}
                                          {turn.item.questionAnswers?.map(
                                            ({ prompt, answer }, index) => (
                                              <dl
                                                key={index}
                                                className="grid gap-1"
                                              >
                                                <dt className="text-xs font-medium text-muted-foreground">
                                                  Question
                                                </dt>
                                                <dd className="whitespace-pre-wrap">
                                                  {prompt}
                                                </dd>
                                                <dt className="text-xs font-medium text-muted-foreground">
                                                  Answer
                                                </dt>
                                                <dd className="whitespace-pre-wrap">
                                                  {answer}
                                                </dd>
                                              </dl>
                                            ),
                                          )}
                                        </BubbleContent>
                                      </Bubble>
                                    </MessageContent>
                                  </Message>
                                </MessageScrollerItem>
                              );
                            }

                            return (
                              <MessageScrollerItem
                                key={turn.item.id}
                                messageId={turn.item.id}
                                {...linkedMessageProps(turn.item.id)}
                              >
                                <div className={assistantProse}>
                                  <AssistantMarkdown>
                                    {turn.item.text}
                                  </AssistantMarkdown>
                                </div>
                              </MessageScrollerItem>
                            );
                          })}

                          {groupedTurns.at(-1)?.kind !== "trace" &&
                          (liveTranscriptActivity?.activeTools.length ||
                            liveTranscriptActivity?.nestedTools?.length) ? (
                            <WorkbenchToolTrace
                              id="active-tools"
                              steps={[]}
                              live={liveTranscriptActivity}
                            />
                          ) : null}

                          {liveTranscriptActivity?.retry ? (
                            <MessageScrollerItem messageId="generation-retry">
                              <WorkbenchRetryBackoffBanner
                                retry={liveTranscriptActivity.retry}
                              />
                            </MessageScrollerItem>
                          ) : null}

                          {liveTranscriptActivity?.streamingText ? (
                            <MessageScrollerItem messageId="streaming-reply">
                              <div className={assistantProse}>
                                <AssistantMarkdown streaming>
                                  {liveTranscriptActivity.streamingText}
                                </AssistantMarkdown>
                              </div>
                            </MessageScrollerItem>
                          ) : liveTranscriptActivity?.busy &&
                            liveTranscriptActivity.activeTools.length === 0 &&
                            !activePendingQuestionCount &&
                            !activePendingApprovalCount &&
                            !liveTranscriptActivity.retry ? (
                            <MessageScrollerItem messageId="thinking-marker">
                              <Marker className="ps-1">
                                <MarkerIcon>
                                  <Spinner />
                                </MarkerIcon>
                                <MarkerContent className="shimmer text-xs">
                                  Thinking…
                                </MarkerContent>
                              </Marker>
                            </MessageScrollerItem>
                          ) : null}
                        </MessageScrollerContent>
                      </MessageScrollerViewport>
                      <MessageScrollerButton />
                    </MessageScroller>
                  </MessageScrollerProvider>
                )}
              </div>

              {(() => {
                const isScheduledThread = Boolean(
                  thread.scheduleId || thread.scheduleRunId,
                );
                const showComposer = canEditRun && thread.status === "active";
                const canAnswerQuestion =
                  canAccessProfile &&
                  thread.status === "active" &&
                  (canEdit || (isScheduledThread && canManageSchedules));
                const pendingQuestions = canAnswerQuestion
                  ? (view?.pendingQuestions ?? [])
                  : [];
                const activeQuestionTaskId =
                  pendingQuestionSelection?.threadId === thread.id
                    ? pendingQuestionSelection.taskId
                    : null;
                const activeQuestionIndex = activeQuestionTaskId
                  ? Math.max(
                      0,
                      pendingQuestions.findIndex(
                        (q) => q.taskId === activeQuestionTaskId,
                      ),
                    )
                  : 0;
                const pendingQuestion = pendingQuestions[activeQuestionIndex];
                if (
                  !showComposer &&
                  !pendingQuestion &&
                  !(canEditRun && retryFindingSend) &&
                  threadCommands.length === 0
                )
                  return null;
                const stepPendingQuestion = (delta: -1 | 1) => {
                  const nextIdx =
                    (activeQuestionIndex + delta + pendingQuestions.length) %
                    pendingQuestions.length;
                  const nextTaskId = pendingQuestions[nextIdx]?.taskId;
                  setPendingQuestionSelection(
                    nextTaskId
                      ? { threadId: thread.id, taskId: nextTaskId }
                      : null,
                  );
                };
                const hasPendingApproval = activePendingApprovalCount > 0;
                const modelPicker = (
                  <WorkspaceModelPicker
                    workspaceId={workspaceId}
                    value={selectedModel}
                    onChange={setSelectedModel}
                    variant="composer"
                    disabled={sendMessage.isPending}
                  />
                );
                const permissionModePicker = (
                  <WorkbenchPermissionModePicker
                    value={thread.permissionMode}
                    variant="composer"
                    disabled={!canUseEngineering || thread.status !== "active"}
                    pending={updateThread.isPending}
                    onChange={(nextMode) =>
                      updateThread.mutate({
                        workspaceId,
                        threadId: thread.id,
                        data: { permissionMode: nextMode },
                      })
                    }
                  />
                );
                const messageComposer = showComposer ? (
                  <WorkbenchSkillComposer
                    key={activeId ?? "workbench"}
                    workspaceId={workspaceId}
                    threadId={thread.id}
                    value={composer}
                    onChange={setComposer}
                    images={attachments.images}
                    files={attachments.files}
                    onAddFiles={addComposerFiles}
                    onRemoveImage={attachments.removeImage}
                    onRemoveFile={attachments.removeFile}
                    onRetryFile={attachments.retryFile}
                    attachmentError={attachments.error}
                    dragActive={threadDragActive}
                    skills={threadSkills}
                    busy={Boolean(view?.busy)}
                    hasPendingApproval={hasPendingApproval}
                    queuedInputs={view?.queuedInputs ?? 0}
                    isSending={sendMessage.isPending}
                    isAborting={abortRun.isPending}
                    isCompacting={compactThread.isPending}
                    modelPicker={modelPicker}
                    permissionModePicker={permissionModePicker}
                    onSend={submitSendMessage}
                    onAbort={() =>
                      abortRun.mutate({ workspaceId, threadId: activeId ?? "" })
                    }
                    onCompact={(instructions) =>
                      compactThread.mutate({
                        workspaceId,
                        threadId: activeId ?? "",
                        data: instructions ? { instructions } : {},
                      })
                    }
                  />
                ) : null;
                return (
                  <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2.5 px-3 pt-1 pb-2 sm:px-4 sm:pt-2 sm:pb-4">
                    <div className="flex flex-col">
                      <ComposerCommandDock
                        key={thread.id}
                        inspectCommandId={inspectCommandId}
                        setInspectCommandId={setInspectCommandId}
                        commands={threadCommands}
                        commandGrants={detailQuery.data?.commandGrants ?? []}
                        userId={currentUserId}
                        canManageReviews={
                          canManageReviews &&
                          canAccessProfile &&
                          accessibleDetail?.canApproveCommands !== false
                        }
                        canUseEngineering={
                          canUseEngineering && canAccessProfile
                        }
                        canAlwaysAllow={
                          canAccessProfile && thread.status === "active"
                        }
                        canRevokeGrants={
                          canAccessProfile &&
                          (canUseEngineering || canManageReviews) &&
                          thread.status === "active"
                        }
                        permissionMode={thread.permissionMode}
                        attached={showComposer}
                        onReview={reviewCommandReceipt}
                        onCancel={(cmd, target) =>
                          target === "wait"
                            ? stopCommandWait.mutateAsync({
                                workspaceId,
                                threadId: thread.id,
                                commandId: cmd.id,
                              })
                            : cancelCommand.mutateAsync({
                                workspaceId,
                                sessionId: cmd.request.analysisSessionId,
                                data: {},
                              })
                        }
                        onPrivateDecision={(cmd, decision) =>
                          concord
                            .postApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPrivateRequestsCommandId(
                              workspaceId,
                              cmd.privateRequest!.threadId,
                              cmd.id,
                              {
                                sessionId: cmd.request.analysisSessionId,
                                expectedDigest: cmd.digest,
                                ...decision,
                              },
                              { cache: "no-store", redirect: "error" },
                            )
                            .finally(() => void refreshThreadDetail())
                        }
                        onRevokeGrant={(grantId) =>
                          revokeCommandGrant.mutateAsync({
                            workspaceId,
                            threadId: thread.id,
                            grantId,
                          })
                        }
                        onApproveAndAllowThread={
                          canEditRun && thread.status === "active"
                            ? () =>
                                updateThread.mutateAsync({
                                  workspaceId,
                                  threadId: thread.id,
                                  data: { permissionMode: "full_access" },
                                })
                            : undefined
                        }
                        onAccessRequest={requestCommandAccess}
                      />
                      {pendingQuestion ? (
                        <QuestionComposer
                          key={`${thread.id}:${pendingQuestion.taskId}`}
                          workspaceId={workspaceId}
                          threadId={thread.id}
                          pending={pendingQuestion}
                          canDelegate={
                            !!thread.hasClarificationSource &&
                            thread.createdBy?.id === currentUserId
                          }
                          attached={
                            threadCommands.length > 0 ||
                            (detailQuery.data?.commandGrants?.length ?? 0) > 0
                          }
                          queue={
                            pendingQuestions.length > 1
                              ? {
                                  index: activeQuestionIndex,
                                  total: pendingQuestions.length,
                                  onPrev: () => stepPendingQuestion(-1),
                                  onNext: () => stepPendingQuestion(1),
                                }
                              : undefined
                          }
                          modelPicker={modelPicker}
                          queuedInputs={view?.queuedInputs ?? 0}
                          refresh={() => {
                            void detailQuery.refetch();
                          }}
                          stop={() =>
                            abortRun.mutate({
                              workspaceId,
                              threadId: thread.id,
                            })
                          }
                        >
                          {messageComposer}
                        </QuestionComposer>
                      ) : (
                        messageComposer
                      )}
                    </div>
                    {showComposer && composerFinding && (
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <Link
                          to="/$workspaceSlug/delivery"
                          params={{ workspaceSlug }}
                          search={{ finding: composerFinding.findingId }}
                          className="text-primary underline"
                        >
                          Linked review finding
                        </Link>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={sendMessage.isPending}
                          onClick={() => {
                            setComposer("");
                            setComposerFinding(null);
                            for (const image of attachments.images)
                              attachments.removeImage(image.id);
                            for (const file of attachments.files)
                              attachments.removeFile(file.id);
                            pendingSend.current = null;
                            sendMessage.reset();
                          }}
                        >
                          Cancel finding request
                        </Button>
                      </div>
                    )}
                    {canEditRun && retryFindingSend && (
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span>Interrupted finding request</span>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={sendMessage.isPending}
                          onClick={() => {
                            if (retryFindingSend.expiresAt <= Date.now()) {
                              discardFindingRetry(retryFindingSend);
                              toast({
                                type: "error",
                                title:
                                  "This retry expired. Open the finding to check for a sent request.",
                              });
                              return;
                            }
                            sendMessage.mutate({
                              workspaceId,
                              threadId: retryFindingSend.threadId,
                              data: retryFindingSend.data,
                            });
                          }}
                        >
                          Retry finding request
                        </Button>
                        {retryFindingSend.data.content && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(
                                  retryFindingSend.data.content ?? "",
                                );
                                toast({
                                  title: "You copied the request text.",
                                });
                              } catch {
                                toast({
                                  type: "error",
                                  title:
                                    "Concord could not copy the request text.",
                                });
                              }
                            }}
                          >
                            Copy request text
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={sendMessage.isPending}
                          onClick={() => discardFindingRetry(retryFindingSend)}
                        >
                          Discard retry
                        </Button>
                      </div>
                    )}
                    {(showComposer || canEditRun) && sendMessage.isError ? (
                      <p className="text-xs text-destructive">
                        {sendMessage.error.message}
                      </p>
                    ) : null}
                  </div>
                );
              })()}
            </div>
          </div>
        ) : detailTargetId && detailQuery.isPending ? (
          <TranscriptSkeleton label="Loading thread" withHeader />
        ) : detailTargetId && detailQuery.isError ? (
          <LoadErrorAlert
            title={
              linkedMessageId
                ? "Could not open linked message"
                : "Failed to load thread"
            }
            message={detailQuery.error.message}
            onRetry={() => void detailQuery.refetch()}
            centered
          />
        ) : threadsQuery.isPending ? (
          <TranscriptSkeleton label="Loading workbench" withHeader />
        ) : (
          <Empty className="flex-1 py-20">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SquareTerminalIcon />
              </EmptyMedia>
              <EmptyTitle>
                {threads.length === 0 ? "No threads yet" : "Select a thread"}
              </EmptyTitle>
              <EmptyDescription>
                {threads.length
                  ? "Open a thread to read the conversation and review changes."
                  : "Each thread has its own working copy. Follow the agent's progress and review changes here."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent orientation="horizontal">
              {canEdit ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => openNewThreadDialog()}
                >
                  <MessageSquarePlusIcon data-icon="inline-start" />
                  New thread
                </Button>
              ) : null}
              <Link
                to="/$workspaceSlug/product"
                params={{ workspaceSlug }}
                search={{}}
                className={buttonVariants({ size: "sm", variant: "outline" })}
              >
                Start from a story
              </Link>
            </EmptyContent>
          </Empty>
        )}
      </div>

      {/* Slide-over Resizable Diff Sheet: file tree + shadcn CodeBlock diff viewer */}
      {thread ? (
        <Sheet open={diffOpen} onOpenChange={setDiffOpen}>
          <SheetContent
            style={{ width: `min(${diffSheetWidth}px, 96vw)` }}
            className={cn(
              "flex flex-col gap-0 p-0 data-[side=right]:w-auto data-[side=right]:sm:max-w-none",
              resizingDiff && "select-none transition-none",
            )}
          >
            {/* Left-edge drag handle for resizing */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize diff panel"
              onPointerDown={startResizeDiff}
              className="group absolute inset-y-0 left-0 z-20 hidden w-2 -translate-x-1 cursor-col-resize items-center justify-center sm:flex"
            >
              <div className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-primary/60 group-active:bg-primary" />
            </div>
            <SheetHeader className="flex shrink-0 flex-col items-start gap-2.5 border-b px-4 py-3 pr-12 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5 sm:py-3.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <SheetTitle className="text-sm font-semibold">
                  {profileUnavailable
                    ? "Changes"
                    : `Changes (${diff?.changedFiles.length ?? 0})`}
                </SheetTitle>
                <SheetDescription className="truncate font-mono text-xs">
                  {thread.branch} into {thread.baseBranch}
                </SheetDescription>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedDiffFile ? (
                  <Button
                    size="compact"
                    variant="ghost"

                    onClick={() => setSelectedDiffFile(null)}
                  >
                    All files
                  </Button>
                ) : null}
                {canEdit && thread.pullRequestNumber ? (
                  <Button
                    size="compact"
                    variant="outline"

                    disabled={!sourceAvailable || reviewPr.isPending}
                    title={
                      sourceAvailable
                        ? undefined
                        : "Concord could not verify this pull request in the thread's repository."
                    }
                    onClick={submitReviewPr}
                  >
                    {reviewPr.isPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : null}
                    {reviewPr.isPending
                      ? "Reviewing..."
                      : selectedPrReview
                        ? "Repeat AI review"
                        : "Review with AI"}
                  </Button>
                ) : null}
                {activeId ? (
                  <Button
                    size="compact"
                    variant="outline"

                    onClick={() => {
                      void detailQuery.refetch();
                      if (thread.pullRequestUrl && prReviews.length)
                        void remotePrs.refetch();
                    }}
                  >
                    <RefreshCwIcon data-icon="inline-start" />
                    Refresh
                  </Button>
                ) : null}
              </div>
            </SheetHeader>

            {reviewPr.isError ? (
              <div className="shrink-0 border-b px-5 py-3">
                <Alert variant="destructive">
                  <AlertTitle>Code review failed</AlertTitle>
                  <AlertDescription>
                    {reviewPr.error.message}
                    {canEdit &&
                    reviewPr.error.code === "review_context_not_indexed" &&
                    sourceAvailable &&
                    reviewPr.error.requestId &&
                    reviewPr.variables.workspaceId === workspaceId &&
                    reviewPr.variables.data?.pullRequestNumber ===
                      thread.pullRequestNumber &&
                    reviewPr.variables.data?.expectedPullRequestUrl ===
                      thread.pullRequestUrl ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          reviewPr.mutate({
                            workspaceId,
                            data: omitUndefined({
                              ...reviewPr.variables.data,
                              retryRequestId: reviewPr.error.requestId,
                            }),
                          })
                        }
                      >
                        Retry with original revisions
                      </Button>
                    ) : null}
                  </AlertDescription>
                </Alert>
              </div>
            ) : null}

            {reviewsQuery.isError && (
              <LoadErrorAlert
                title="Could not load review history"
                message={reviewsQuery.error.message}
                onRetry={() => void reviewsQuery.refetch()}
              />
            )}
            {prReviews.length > 1 && (
              <NativeSelect
                aria-label="Review findings"
                size="sm"
                value={selectedPrReview?.id}
                onChange={(event) => {
                  setSelectedReviewId(event.target.value);
                  setActiveFindingId(null);
                  setSelectedDiffFile(null);
                }}
              >
                {prReviews.map((review) => (
                  <NativeSelectOption key={review.id} value={review.id}>
                    Review at {review.headRevision.slice(0, 8)} ·{" "}
                    {formatExactTime(review.createdAt)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
            {selectedPrReview ? (
              <ReviewFindingsBar
                mergeAdvice={selectedPrReview.mergeAdvice}
                summary={selectedPrReview.summary}
                model={selectedPrReview.model}
                verifierModel={selectedPrReview.verifierModel}
                createdAt={selectedPrReview.createdAt}
                totalCount={allReviewFindings.length}
                openCount={openReviewFindings}
                resolvedCount={resolvedReviewFindings}
                filteredCount={filteredReviewFindings.length}
                activeIndex={activeFindingIndex}
                filter={findingFilter}
                showInline={showInlineFindings}
                showSummary={showReviewSummary}
                onFilterChange={(next) => {
                  setFindingFilter(next);
                  setActiveFindingId(null);
                }}
                onStep={stepReviewFinding}
                onToggleInline={() => setShowInlineFindings((v) => !v)}
                onToggleSummary={() => setShowReviewSummary((v) => !v)}
              />
            ) : thread.pullRequestNumber && reviewsQuery.isSuccess ? (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-5 py-2 text-xs text-muted-foreground">
                <span>
                  No AI code review on PR #{thread.pullRequestNumber} yet.
                  Findings will appear inline in this diff.
                </span>
              </div>
            ) : null}

            {profileUnavailable ? (
              <p className="p-5 text-sm text-muted-foreground">
                The diff is unavailable for this agent profile.
              </p>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:grid md:grid-cols-[232px_minmax(0,1fr)]">
                <div className="max-h-44 shrink-0 overflow-y-auto border-b p-3 md:max-h-none md:border-r md:border-b-0">
                  {diff?.changedFiles.length ? (
                    <ChangedFilesTree
                      files={diff.changedFiles}
                      selectedPath={selectedDiffFile}
                      onSelect={setSelectedDiffFile}
                      findingCounts={fileFindingCounts}
                    />
                  ) : (
                    <p className="px-2 py-4 text-xs text-muted-foreground">
                      No file edits yet.
                    </p>
                  )}
                </div>
                <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3 md:p-4">
                  {diff?.diff || filteredReviewFindings.length ? (
                    <UnifiedDiffViewer
                      diff={diff?.diff ?? ""}
                      selectedFile={selectedDiffFile}
                      findings={filteredReviewFindings}
                      activeFindingId={activeFindingId}
                      showFindings={showInlineFindings}
                      onSelectFinding={setActiveFindingId}
                      renderFindingActions={(finding) => (
                        <>
                          {selectedPrReview?.connectionId && (
                            <FindingWorkbench
                              workspaceId={workspaceId}
                              finding={finding}
                            />
                          )}
                          {finding.decision === "open" &&
                            canEdit &&
                            sourceAvailable &&
                            selectedPrReview && (
                              <FindingRecheck
                                review={selectedPrReview}
                                repositoryKind={repositoryKind}
                                head={pushedHead}
                                disabled={reviewPr.isPending}
                                onRecheck={(head) =>
                                  sendReview({
                                    recheckReviewId: selectedPrReview.id,
                                    recheckFindingId: finding.id,
                                    expectedHeadRevision: head,
                                  })
                                }
                              />
                            )}
                          <FindingDecision
                            workspaceId={workspaceId}
                            finding={finding}
                            canDecide={canManageReviews || canUseEngineering}
                          />
                        </>
                      )}
                      onAskAgent={
                        canEditRun &&
                        thread.status === "active" &&
                        remotePr?.state === "open" &&
                        pushedHead &&
                        selectedPrReview?.connectionId
                          ? askAgentToFixFinding
                          : undefined
                      }
                    />
                  ) : (
                    <p className="py-12 text-center text-xs text-muted-foreground">
                      No diff recorded yet.
                    </p>
                  )}
                </div>
              </div>
            )}
          </SheetContent>
        </Sheet>
      ) : null}

      {canEdit && thread ? (
        <>
          <Dialog open={renameDialogOpen} onOpenChange={setRenameDialogOpen}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Rename thread</DialogTitle>
                <DialogDescription>
                  Update the display title for this Workbench thread.
                </DialogDescription>
              </DialogHeader>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const nextTitle = renameValue.trim();
                  if (!nextTitle) return;
                  updateThread.mutate({
                    workspaceId,
                    threadId: thread.id,
                    data: { title: nextTitle },
                  });
                }}
              >
                <Field>
                  <FieldLabel htmlFor="workbench-rename-thread-input">
                    Title
                  </FieldLabel>
                  <Input
                    id="workbench-rename-thread-input"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    maxLength={120}
                    required
                    autoFocus
                  />
                </Field>
                <DialogFooter className="mt-4">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setRenameDialogOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={updateThread.isPending || !renameValue.trim()}
                  >
                    {updateThread.isPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : null}
                    Save
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <Dialog
            open={canEditRun && resetDialogOpen}
            onOpenChange={setResetDialogOpen}
          >
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Reset context</DialogTitle>
                <DialogDescription>
                  Start a fresh model context window in this thread. Earlier
                  messages stay visible in the transcript, and you can include
                  an optional handoff note for the agent.
                </DialogDescription>
              </DialogHeader>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const trimmed = resetHandoff.trim();
                  resetThread.mutate({
                    workspaceId,
                    threadId: thread.id,
                    data: trimmed ? { handoff: trimmed } : {},
                  });
                }}
              >
                <Field>
                  <FieldLabel htmlFor="workbench-reset-handoff-input">
                    Handoff note (optional)
                  </FieldLabel>
                  <Textarea
                    id="workbench-reset-handoff-input"
                    value={resetHandoff}
                    onChange={(e) => setResetHandoff(e.target.value)}
                    placeholder="Carry key context or next steps into the fresh context window…"
                    maxLength={4000}
                    rows={4}
                    autoFocus
                  />
                </Field>
                <DialogFooter className="mt-4">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setResetDialogOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" disabled={resetThread.isPending}>
                    {resetThread.isPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : null}
                    Reset context
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <Dialog
            open={canManageRun && deleteDialogOpen}
            onOpenChange={setDeleteDialogOpen}
          >
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Delete thread?</DialogTitle>
                <DialogDescription>
                  This permanently deletes &ldquo;{thread.title}&rdquo;, its
                  conversation history, and its local Git worktree. Remote
                  branches and pull requests on your Git forge are not affected.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter className="mt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setDeleteDialogOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={deleteThread.isPending}
                  onClick={() =>
                    deleteThread.mutate({
                      workspaceId,
                      threadId: thread.id,
                    })
                  }
                >
                  {deleteThread.isPending ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Trash2Icon data-icon="inline-start" />
                  )}
                  {deleteThread.isPending ? "Deleting..." : "Delete thread"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      ) : null}

      <WorkbenchImageLightbox
        images={transcriptLightbox?.images ?? []}
        index={transcriptLightbox?.index ?? null}
        onIndexChange={(nextIndex) =>
          setTranscriptLightbox((prev) =>
            prev ? { ...prev, index: nextIndex } : null,
          )
        }
        onClose={() => setTranscriptLightbox(null)}
      />
    </div>
  );
}
