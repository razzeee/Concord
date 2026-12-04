import * as concord from "@/api/generated/concord";
import { toast } from "@/components/ui/toast";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AssistantMarkdown } from "@/components/assistant-markdown";
import {
  ReviewFindingsBar,
  type ReviewFindingFilter,
} from "@/components/review-findings-bar";
import UnifiedDiffViewer from "@/components/unified-diff-viewer";
import { RelativeTime } from "@/components/relative-time";
import { browserForgejoUrl } from "@/lib/forgejo";
import {
  formatLineRange,
  normalizeDiffPath,
  summarizeFindingsByFile,
  type DiffReviewFinding,
  type ReviewFindingDecision,
} from "@/lib/diff-annotations";
import {
  AlertCircleIcon,
  ArrowUpIcon,
  BookOpenIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  FileDiffIcon,
  FilePenIcon,
  FileTextIcon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  Settings2Icon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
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
  AiPromptSuggestions,
  ChangedFilesTree,
  WorkspaceModelPicker,
  type SelectedModel,
} from "@/components/ai-elements";
import { NewAnalysisDialog } from "@/components/new-analysis-dialog";
import { QuestionComposer } from "@/components/question-composer";
import {
  ComposerCommandDock,
  partitionThreadCommands,
} from "@/components/composer-command-dock";
import { WorkbenchSkillComposer } from "@/components/workbench-skill-composer";
import {
  ComposerMentionMenu,
  useComposerMentions,
} from "@/components/composer-mention-menu";
import { FormattedMessage, splitInstruction } from "@/formatted-message";
import { parseInvokedSkillBlocks } from "@/lib/composer-skills";
import { sessionOptions, useWorkspace } from "@/lib/page-primitives";
import type { GetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId200CommandsItem as CommandReceipt } from "@/api/generated/models";
import { cn } from "@/lib/utils";

type InteractiveThreadView = Awaited<
  ReturnType<typeof concord.getApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId>
>["view"];
type NormalizedTranscriptItem = InteractiveThreadView["items"][number];

type PairedToolStep = {
  id: string;
  toolName: string;
  toolCallId?: string;
  argsText?: string;
  resultText?: string;
  isError: boolean;
  isMissingFile: boolean;
  label: string;
};

type GroupedTurn =
  | { kind: "user"; item: NormalizedTranscriptItem }
  | { kind: "assistant"; item: NormalizedTranscriptItem }
  | { kind: "trace"; id: string; steps: PairedToolStep[] };

function isMissingFileRead(
  toolName: string,
  isError: boolean,
  resultText?: string,
): boolean {
  return (
    toolName === "read" &&
    isError &&
    /ENOENT|no such file or directory/i.test(resultText ?? "")
  );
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

function summarizeTraceSteps(steps: PairedToolStep[]): string {
  let reads = 0;
  let edits = 0;
  let runs = 0;
  let missing = 0;
  let failures = 0;
  for (const step of steps) {
    if (step.isMissingFile) {
      missing += 1;
      continue;
    }
    if (step.isError) failures += 1;
    if (step.toolName === "read") reads += 1;
    else if (step.toolName === "write" || step.toolName === "edit") edits += 1;
    else runs += 1;
  }
  const parts: string[] = [];
  if (reads > 0) parts.push(`${reads} read`);
  if (edits > 0) parts.push(`${edits} edited`);
  if (runs > 0) parts.push(`${runs} ran`);
  if (missing > 0) parts.push(`${missing} not found`);
  if (failures > 0) parts.push(`${failures} failed`);
  const verb = edits > 0 ? "Worked through" : "Explored";
  return `${verb} ${steps.length} steps${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}

function formatToolLabel(
  toolName: string,
  argsText?: string,
  isError?: boolean,
  isMissingFile?: boolean,
): string {
  let parsed: Record<string, unknown> | null = null;
  if (argsText) {
    try {
      const v = JSON.parse(argsText);
      if (v && typeof v === "object" && !Array.isArray(v))
        parsed = v as Record<string, unknown>;
    } catch {
      /* ignore */
    }
  }
  if (isMissingFile) {
    return typeof parsed?.path === "string"
      ? `Checked ${parsed.path} (not found)`
      : "Checked file (not found)";
  }
  if (toolName === "skill" && typeof parsed?.name === "string") {
    return isError
      ? `Failed loading skill ${parsed.name}`
      : `Loaded skill ${parsed.name}`;
  }
  const verb = isError
    ? "Failed"
    : toolName === "bash" || toolName === "request_command"
      ? "Ran"
      : toolName === "read"
        ? "Read"
        : toolName === "write"
          ? "Wrote"
          : toolName === "edit"
            ? "Edited"
            : toolName === "codemode"
              ? "Ran script"
              : toolName === "subagent"
                ? "Subagent"
                : toolName === "skill"
                  ? "Loaded skill"
                  : `Ran ${toolName}`;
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
    return `${verb} ${cmd.length > 72 ? `${cmd.slice(0, 72)}...` : cmd}`;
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

function groupTranscriptItems(
  items: NormalizedTranscriptItem[],
): GroupedTurn[] {
  const groups: GroupedTurn[] = [];
  const stepByCallId = new Map<string, PairedToolStep>();

  for (const item of items) {
    if (item.kind === "tool_call") {
      const step: PairedToolStep = {
        id: item.id,
        toolName: item.toolName ?? "tool",
        toolCallId: item.toolCallId,
        argsText: item.text,
        isError: false,
        isMissingFile: false,
        label: formatToolLabel(
          item.toolName ?? "tool",
          item.text,
          false,
          false,
        ),
      };
      if (item.toolCallId) stepByCallId.set(item.toolCallId, step);
      const prev = groups[groups.length - 1];
      if (prev && prev.kind === "trace") {
        prev.steps.push(step);
      } else {
        groups.push({ kind: "trace", id: `trace-${item.id}`, steps: [step] });
      }
    } else if (item.kind === "tool_result") {
      const existing = item.toolCallId
        ? stepByCallId.get(item.toolCallId)
        : undefined;
      if (existing) {
        existing.resultText = item.text;
        existing.isError = Boolean(item.isError);
        existing.isMissingFile = isMissingFileRead(
          existing.toolName,
          existing.isError,
          item.text,
        );
        existing.label = formatToolLabel(
          existing.toolName,
          existing.argsText,
          existing.isError,
          existing.isMissingFile,
        );
      } else {
        const toolName = item.toolName ?? "tool";
        const isError = Boolean(item.isError);
        const isMissingFile = isMissingFileRead(toolName, isError, item.text);
        const step: PairedToolStep = {
          id: item.id,
          toolName,
          toolCallId: item.toolCallId,
          resultText: item.text,
          isError,
          isMissingFile,
          label: formatToolLabel(toolName, undefined, isError, isMissingFile),
        };
        const prev = groups[groups.length - 1];
        if (prev && prev.kind === "trace") {
          prev.steps.push(step);
        } else {
          groups.push({ kind: "trace", id: `trace-${item.id}`, steps: [step] });
        }
      }
    } else if (item.kind === "user") {
      groups.push({ kind: "user", item });
    } else {
      groups.push({ kind: "assistant", item });
    }
  }
  return groups;
}

export function InteractiveWorkbenchPanel({
  workspaceId,
  initialThreadId,
  initialSessionId,
  canEdit,
}: {
  workspaceId: string;
  initialThreadId?: string | null;
  initialSessionId?: string | null;
  canEdit: boolean;
}) {
  const client = useQueryClient();
  const [selection, setSelection] = useState<{
    kind: "thread" | "analysis";
    id: string;
  } | null>(
    initialThreadId
      ? { kind: "thread", id: initialThreadId }
      : initialSessionId
        ? { kind: "analysis", id: initialSessionId }
        : null,
  );
  const [composer, setComposer] = useState("");
  const [liveView, setLiveView] = useState<{
    threadId: string;
    view: InteractiveThreadView;
  } | null>(null);
  const [startingStoryId, setStartingStoryId] = useState<string | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [analysisDialogOpen, setAnalysisDialogOpen] = useState(false);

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
    concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryKey(workspaceId);
  const threadsQuery = concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreads(
    workspaceId,
    {
      query: {
        refetchInterval: 10_000,
      },
    },
  );

  const account = concord.useGetApiSession(sessionOptions);
  const { data: workspace } = useWorkspace(workspaceId);
  const sessionsKey =
    concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsQueryKey(workspaceId);
  const sessionsQuery = concord.useGetApiWorkspacesWorkspaceIdAnalysisSessions(
    workspaceId,
    {
      query: {
        refetchInterval: 10_000,
      },
    },
  );

  const threads = threadsQuery.data ?? [];
  const analysisSessions = sessionsQuery.data?.sessions ?? [];
  const isWorkbenchCommandSession = (s: (typeof analysisSessions)[number]) =>
    s.origin.kind === "task" && s.origin.taskId.startsWith("workbench:");
  const railSessions = analysisSessions.filter(
    (s) => !isWorkbenchCommandSession(s),
  );
  const effectiveSelection =
    selection ??
    (threads[0]
      ? { kind: "thread" as const, id: threads[0].id }
      : railSessions[0]
        ? { kind: "analysis" as const, id: railSessions[0].id }
        : null);
  const activeId =
    effectiveSelection?.kind === "thread" ? effectiveSelection.id : null;
  const activeAnalysisId =
    effectiveSelection?.kind === "analysis" ? effectiveSelection.id : null;

  const mentions = useComposerMentions({
    workspaceId,
    value: composer,
    onChange: setComposer,
    enabled: canEdit && Boolean(activeAnalysisId),
  });

  const detailKey =
    concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdQueryKey(
      workspaceId,
      activeId ?? "",
    );
  const detailQuery =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId(
      workspaceId,
      activeId ?? "",
      {
        query: {
          enabled: Boolean(activeId),
          refetchInterval: (q) =>
            q.state.data?.view.busy ||
            q.state.data?.commands?.some(
              (c) =>
                c.status === "waiting_for_approval" ||
                c.status === "execution_queued" ||
                c.status === "running",
            )
              ? 3_000
              : false,
        },
      },
    );

  const threadSkillsQuery =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdSkills(
      workspaceId,
      activeId ?? "",
      { query: { enabled: Boolean(activeId), staleTime: 30_000 } },
    );
  const threadSkills = threadSkillsQuery.data ?? [];

  const analysisDetailKey =
    concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdQueryKey(
      workspaceId,
      activeAnalysisId ?? "",
    );
  const analysisDetailQuery =
    concord.useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId(
      workspaceId,
      activeAnalysisId ?? "",
      {
        query: {
          enabled: Boolean(activeAnalysisId),
          refetchInterval: (q) =>
            ["queued", "running", "waiting_for_approval"].includes(
              q.state.data?.session.status ?? "",
            )
              ? 3_000
              : false,
        },
      },
    );

  const refreshAnalysis = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: analysisDetailKey }),
      client.invalidateQueries({ queryKey: detailKey }),
      client.invalidateQueries({ queryKey: sessionsKey }),
    ]);
  const approveCommand =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdApprove(
      { mutation: { onSettled: () => void refreshAnalysis() } },
    );
  const denyCommand =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdDeny(
      { mutation: { onSettled: () => void refreshAnalysis() } },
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
  ) {
    return (action === "approve" ? approveCommand : denyCommand).mutateAsync({
      workspaceId,
      sessionId: cmd.request.analysisSessionId,
      commandId: cmd.id,
      data: {
        note,
        expectedDigest: cmd.digest,
        expectedDestination: cmd.requestedDestination,
        expectedSecretName: cmd.requestedSecretName,
      },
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
    await refreshAnalysis();
  }

  useEffect(() => {
    if (initialThreadId) setSelection({ kind: "thread", id: initialThreadId });
    else if (initialSessionId)
      setSelection({ kind: "analysis", id: initialSessionId });
  }, [initialThreadId, initialSessionId]);

  const continueAnalysis =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdContinue({
      mutation: {
        onSuccess: async (res) => {
          setComposer("");
          await client.invalidateQueries({ queryKey: threadsKey });
          setSelection({ kind: "thread", id: res.id });
        },
      },
    });
  function submitContinueAnalysis({
    sessionId,
    prompt,
  }: {
    sessionId: string;
    prompt?: string;
  }) {
    continueAnalysis.mutate({
      workspaceId,
      sessionId,
      data: prompt ? { prompt } : {},
    });
  }

  const { refetch: refetchThread } = detailQuery;
  useEffect(() => {
    let streamRevision = 0;
    setLiveView(null);
    if (!activeId) return;
    const source = new EventSource(
      concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdStreamUrl(
        workspaceId,
        activeId,
      ),
      { withCredentials: true },
    );
    const handle = (event: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(event.data) as InteractiveThreadView;
        streamRevision++;
        setLiveView({ threadId: activeId, view: parsed });
        if (!parsed.busy) {
          void client.invalidateQueries({ queryKey: detailKey });
        }
      } catch {
        /* ignore */
      }
    };
    source.addEventListener("update", handle as EventListener);
    source.onerror = async () => {
      const revision = ++streamRevision;
      const result = await refetchThread();
      if (result.isSuccess && revision === streamRevision) setLiveView(null);
    };
    return () => {
      streamRevision++;
      source.close();
    };
  }, [workspaceId, activeId, refetchThread]);

  const view =
    liveView && liveView.threadId === activeId
      ? liveView.view
      : (detailQuery.data?.view ?? null);
  const thread =
    detailQuery.data?.thread ?? threads.find((t) => t.id === activeId) ?? null;
  const diff = detailQuery.data?.diff ?? null;
  const groupedTurns = groupTranscriptItems(view?.items ?? []);

  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(
    null,
  );
  const [split, setSplit] = useState(false);
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [findingFilter, setFindingFilter] =
    useState<ReviewFindingFilter>("all");
  const [showInlineFindings, setShowInlineFindings] = useState(true);
  const [showReviewSummary, setShowReviewSummary] = useState(false);
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);

  const reviewsQuery = concord.useGetApiWorkspacesWorkspaceIdRevEngineReviews(
    workspaceId,
    undefined,
    {
      query: {
        enabled: Boolean(thread?.pullRequestNumber),
      },
    },
  );
  const prReviews = (reviewsQuery.data ?? []).filter(
    (r) =>
      thread?.pullRequestNumber &&
      r.pullRequestNumber === thread.pullRequestNumber,
  );
  const latestPrReview = prReviews[0] ?? null;
  const allReviewFindings = latestPrReview?.findings ?? [];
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

  function askAgentToFixFinding(finding: DiffReviewFinding) {
    setComposer(
      `Address the ${finding.severity} review finding "${finding.title}" in ${finding.filePath} (${formatLineRange(finding.startLine, finding.endLine)}):\n${finding.body}`,
    );
    setDiffOpen(false);
  }

  const reviewPr = concord.usePostApiWorkspacesWorkspaceIdRevEngineRun({
    mutation: {
      onSuccess: async () => {
        await client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdRevEngineReviewsQueryKey(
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
    reviewPr.mutate({
      workspaceId,
      data: {
        mode: "human",
        pullRequestNumber: thread!.pullRequestNumber!,
        ...(selectedModel
          ? {
              agentProfileId: selectedModel.agentProfileId,
              model: selectedModel.model,
            }
          : {}),
      },
    });
  }

  const decideReviewFinding =
    concord.usePostApiWorkspacesWorkspaceIdRevEngineFindingsFindingIdDecision({
      mutation: {
        onSuccess: async () => {
          await client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdRevEngineReviewsQueryKey(
                workspaceId,
              ),
          });
        },
      },
    });
  function submitDecideReviewFinding({
    findingId,
    decision,
  }: {
    findingId: string;
    decision: ReviewFindingDecision;
  }) {
    decideReviewFinding.mutate({ workspaceId, findingId, data: { decision } });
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

  const startForStory = concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreads(
    {
      mutation: {
        onSuccess: async (res) => {
          await client.invalidateQueries({ queryKey: threadsKey });
          setSelection({ kind: "thread", id: res.id });
        },
        onSettled: () => setStartingStoryId(null),
      },
    },
  );
  function submitStartForStory(story: {
    id: string;
    path: string;
    title: string;
  }) {
    setStartingStoryId(story.id);
    startForStory.mutate({
      workspaceId,
      data: {
        title: `Implement: ${story.title}`,
        storyArtifactId: story.id,
        storyPath: story.path,
        prompt: `Implement the product story "${story.title}" (${story.path}) in this git worktree. Match any linked Penpot design boards and verify your changes before finishing.`,
        ...(selectedModel
          ? {
              agentProfileId: selectedModel.agentProfileId,
              model: selectedModel.model,
            }
          : {}),
      },
    });
  }

  const [settledOpen, setSettledOpen] = useState(false);

  const stories = storiesQuery.data?.artifacts ?? [];
  const isWorkingThread = (t: (typeof threads)[number]) =>
    t.status === "active";
  const isWorkingSession = (s: (typeof analysisSessions)[number]) =>
    s.status === "queued" ||
    s.status === "running" ||
    s.status === "waiting_for_approval";
  const formatBranchLabel = (branch: string) =>
    branch.replace(/^concord\/(?:impl-)?/, "");
  const formatAnalysisLabel = (s: (typeof analysisSessions)[number]) =>
    splitInstruction(s.instruction).headline;

  const bucketByStory = (
    bucketThreads: typeof threads,
    bucketSessions: typeof analysisSessions,
  ) => {
    const groups = stories
      .map((story) => {
        const storyThreads = bucketThreads.filter(
          (t) =>
            (story.id && t.storyArtifactId === story.id) ||
            t.storyPath === story.path,
        );
        const storySessions = bucketSessions.filter(
          (s) =>
            s.origin.kind === "artifact" &&
            story.id &&
            s.origin.artifactId === story.id,
        );
        return { story, threads: storyThreads, sessions: storySessions };
      })
      .filter((g) => g.threads.length > 0 || g.sessions.length > 0);
    const groupedThreadIds = new Set(
      groups.flatMap((g) => g.threads.map((t) => t.id)),
    );
    const groupedSessionIds = new Set(
      groups.flatMap((g) => g.sessions.map((s) => s.id)),
    );
    return {
      groups,
      otherThreads: bucketThreads.filter((t) => !groupedThreadIds.has(t.id)),
      otherSessions: bucketSessions.filter((s) => !groupedSessionIds.has(s.id)),
    };
  };

  const workingThreads = threads.filter(isWorkingThread);
  const workingSessions = railSessions.filter(isWorkingSession);
  const settledThreads = threads.filter((t) => !isWorkingThread(t));
  const settledSessions = railSessions.filter((s) => !isWorkingSession(s));
  const workingBucket = bucketByStory(workingThreads, workingSessions);
  const settledBucket = bucketByStory(settledThreads, settledSessions);
  const workingCount = workingThreads.length + workingSessions.length;
  const settledCount = settledThreads.length + settledSessions.length;
  const startableStories = stories.filter((s): s is typeof s & { id: string } =>
    Boolean(s.id),
  );

  const sendMessage =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdMessages({
      mutation: {
        onSuccess: async () => {
          setComposer("");
          await Promise.all([
            client.invalidateQueries({ queryKey: detailKey }),
            client.invalidateQueries({ queryKey: threadsKey }),
          ]);
        },
      },
    });
  function submitSendMessage({
    content,
    mode,
  }: {
    content: string;
    mode: "steer" | "follow-up";
  }) {
    sendMessage.mutate({
      workspaceId,
      threadId: activeId ?? "",
      data: {
        content,
        mode,
        ...(selectedModel
          ? {
              agentProfileId: selectedModel.agentProfileId,
              model: selectedModel.model,
            }
          : {}),
      },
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

  const renderThreadStatus = (
    status: string,
    isBusy: boolean,
    compact = false,
  ) => {
    const cls = compact ? "h-5 px-1.5 text-[.65rem]" : undefined;
    if (status === "merged")
      return (
        <Badge variant="outline" className={cls}>
          Merged
        </Badge>
      );
    if (status === "archived")
      return (
        <Badge variant="outline" className={cls}>
          Archived
        </Badge>
      );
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
          toast.add({
            type: "error",
            title: "Push failed",
            description: error.message,
          }),
        onSuccess: async (res) => {
          toast.add({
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

  const mergePr =
    concord.usePostApiWorkspacesWorkspaceIdPullRequestsNumberMerge({
      mutation: {
        onError: (error) =>
          toast.add({
            type: "error",
            title: "Merge failed",
            description: error.message,
          }),
        onSuccess: async (res) => {
          toast.add({
            title:
              res.contextUpdated && res.updatedStoryPath
                ? `Merged PR #${res.pullRequestNumber} and updated ${res.updatedStoryPath} in tandem.`
                : `Merged PR #${res.pullRequestNumber} in Forgejo.`,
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
  function submitMergePr(prNumber: number) {
    mergePr.mutate({
      workspaceId,
      number: String(prNumber),
      data: {
        strategy: "merge",
        deleteBranch: true,
        ...(thread?.storyPath ? { storyPath: thread.storyPath } : {}),
      },
    });
  }

  const assistantProse =
    "prose-sm max-w-none text-sm leading-relaxed text-foreground [&>:first-child]:mt-0 [&_p]:my-2.5 [&_ul]:my-2.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-medium [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[.8em] [&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:bg-muted/60 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_a]:text-primary [&_a]:underline";

  const renderThreadRow = (t: (typeof threads)[number], showTitle: boolean) => {
    const selected = activeId === t.id;
    const isBusy = selected && Boolean(view?.busy);
    const label = showTitle ? t.title : formatBranchLabel(t.branch);
    return (
      <button
        key={t.id}
        type="button"
        onClick={() => setSelection({ kind: "thread", id: t.id })}
        title={`${t.title} (${t.branch})`}
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
          selected
            ? "bg-accent font-medium text-accent-foreground"
            : "text-foreground/85 hover:bg-muted/70",
        )}
      >
        {isBusy ? (
          <Spinner className="size-3 shrink-0 text-primary" />
        ) : t.status === "merged" ? (
          <GitMergeIcon className="size-3 shrink-0 text-muted-foreground" />
        ) : t.status === "archived" ? (
          <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
        ) : (
          <span className="size-1.5 shrink-0 rounded-full bg-primary" />
        )}
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            !showTitle && "font-mono text-[11.5px]",
          )}
        >
          {label}
        </span>
        {t.pullRequestNumber ? (
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            #{t.pullRequestNumber}
          </span>
        ) : null}
        <RelativeTime
          iso={t.updatedAt}
          className="shrink-0 text-[11px] text-muted-foreground tabular-nums"
        />
      </button>
    );
  };

  const renderAnalysisRow = (s: (typeof analysisSessions)[number]) => {
    const selected = activeAnalysisId === s.id;
    const isCmd = isWorkbenchCommandSession(s);
    const label = formatAnalysisLabel(s);
    return (
      <button
        key={s.id}
        type="button"
        onClick={() => setSelection({ kind: "analysis", id: s.id })}
        title={splitInstruction(s.instruction).headline}
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
          selected
            ? "bg-accent font-medium text-accent-foreground"
            : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
        )}
      >
        {s.status === "running" || s.status === "queued" ? (
          <Spinner className="size-3 shrink-0 text-primary" />
        ) : s.status === "waiting_for_approval" ? (
          <span className="size-1.5 shrink-0 rounded-full bg-warning" />
        ) : s.status === "failed" ? (
          <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
        ) : isCmd ? (
          <TerminalIcon className="size-3 shrink-0 text-muted-foreground/75" />
        ) : (
          <CheckIcon className="size-3 shrink-0 text-muted-foreground/75" />
        )}
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            isCmd && "font-mono text-[11.5px]",
          )}
        >
          {label}
        </span>
        {s.status === "failed" ? (
          <span className="shrink-0 text-[10px] text-destructive">Failed</span>
        ) : s.status === "waiting_for_approval" ? (
          <span className="shrink-0 text-[10px] text-warning">Approval</span>
        ) : s.status === "queued" ? (
          <span className="shrink-0 text-[10px] text-muted-foreground">
            Queued
          </span>
        ) : null}
      </button>
    );
  };

  const renderBucket = (bucket: ReturnType<typeof bucketByStory>) => (
    <div className="flex flex-col gap-1.5 pt-1">
      {bucket.groups.map(
        ({ story, threads: sThreads, sessions: sSessions }) => (
          <div key={story.path} className="flex flex-col gap-0.5">
            <div className="group/story flex items-center justify-between gap-1 px-2 pt-1 pb-0.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <BookOpenIcon className="size-3 shrink-0 text-muted-foreground/80" />
                <span
                  className="truncate text-[11px] font-medium text-muted-foreground"
                  title={story.title ?? story.path}
                >
                  {story.title ?? story.path}
                </span>
              </div>
              {canEdit && story.id ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-5 shrink-0 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                  disabled={startForStory.isPending}
                  onClick={() =>
                    submitStartForStory({
                      id: story.id!,
                      path: story.path,
                      title: story.title ?? story.path,
                    })
                  }
                >
                  {startingStoryId === story.id ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <PlayIcon className="size-2.5" />
                  )}
                  Code
                </Button>
              ) : null}
            </div>
            {sThreads.map((t) => renderThreadRow(t, false))}
            {sSessions.map(renderAnalysisRow)}
          </div>
        ),
      )}

      {bucket.otherThreads.length > 0 || bucket.otherSessions.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          {bucket.groups.length > 0 ? (
            <span className="px-2 pt-1.5 pb-0.5 text-[11px] font-medium text-muted-foreground/80">
              Other
            </span>
          ) : null}
          {bucket.otherThreads.map((t) => renderThreadRow(t, true))}
          {bucket.otherSessions.map(renderAnalysisRow)}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="grid min-h-[540px] flex-1 grid-cols-1 lg:min-h-0 lg:grid-cols-[260px_minmax(0,1fr)] lg:overflow-hidden">
      {/* Left rail: edge-to-edge collapsible Working / Settled sessions */}
      <aside
        className="flex min-w-0 flex-col border-b bg-card/30 lg:overflow-hidden lg:border-r lg:border-b-0"
        aria-label="Stories and threads"
      >
        <div className="flex shrink-0 items-center justify-between gap-1 border-b px-2.5 py-2">
          <span className="text-xs font-semibold tracking-tight text-foreground">
            Workbench
          </span>
          <div className="flex items-center gap-0.5">
            {canEdit && startableStories.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      className="text-muted-foreground hover:text-foreground"
                      aria-label="Start coding thread for a story"
                      title="Start coding thread for a story"
                      disabled={startForStory.isPending}
                    />
                  }
                >
                  {startForStory.isPending ? (
                    <Spinner />
                  ) : (
                    <PlusIcon className="size-3.5" />
                  )}
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="max-h-72 w-64 overflow-y-auto"
                >
                  {startableStories.map((story) => (
                    <DropdownMenuItem
                      key={story.id}
                      onClick={() =>
                        submitStartForStory({
                          id: story.id,
                          path: story.path,
                          title: story.title ?? story.path,
                        })
                      }
                    >
                      <BookOpenIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">
                        {story.title ?? story.path}
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {canEdit ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="text-muted-foreground hover:text-foreground"
                aria-label="New analysis"
                title="New analysis"
                onClick={() => setAnalysisDialogOpen(true)}
              >
                <PlayIcon className="size-3.5" />
              </Button>
            ) : null}
            <Link
              to="/workspaces/$workspaceId/agents"
              params={{ workspaceId }}
              title="Configure agents"
              aria-label="Configure agents"
              className={cn(
                buttonVariants({ size: "icon-xs", variant: "ghost" }),
                "text-muted-foreground hover:text-foreground",
              )}
            >
              <Settings2Icon className="size-3.5" />
            </Link>
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-1.5 py-1.5">
          {startForStory.isError ? (
            <Alert variant="destructive" className="mb-1">
              <AlertDescription>{startForStory.error.message}</AlertDescription>
            </Alert>
          ) : null}

          {workingCount > 0 ? renderBucket(workingBucket) : null}

          {settledCount > 0 ? (
            <Collapsible
              open={settledOpen}
              onOpenChange={setSettledOpen}
              className={cn(workingCount > 0 && "mt-1 border-t pt-1.5")}
            >
              <CollapsibleTrigger className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
                <ChevronRightIcon
                  className={cn(
                    "size-3.5 shrink-0 transition-transform",
                    settledOpen && "rotate-90",
                  )}
                />
                <span className="flex-1 text-left">Settled</span>
                <span className="font-mono text-[11px] tabular-nums">
                  {settledCount}
                </span>
              </CollapsibleTrigger>
              <CollapsibleContent>
                {renderBucket(settledBucket)}
              </CollapsibleContent>
            </Collapsible>
          ) : null}

          {workingCount === 0 && settledCount === 0 && stories.length > 0 ? (
            <div className="flex flex-col gap-0.5 pt-1">
              <span className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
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
                  {canEdit && story.id ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-5 shrink-0 px-1.5 text-[11px]"
                      disabled={startForStory.isPending}
                      onClick={() =>
                        submitStartForStory({
                          id: story.id!,
                          path: story.path,
                          title: story.title ?? story.path,
                        })
                      }
                    >
                      {startingStoryId === story.id ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <PlayIcon className="size-2.5" />
                      )}
                      Code
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {stories.length === 0 && workingCount === 0 && settledCount === 0 ? (
            <Empty className="px-3 py-8">
              <EmptyHeader>
                <EmptyTitle>No stories yet</EmptyTitle>
                <EmptyDescription>
                  Write a story first, or start a standalone analysis session
                  here.
                </EmptyDescription>
              </EmptyHeader>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link
                  to="/workspaces/$workspaceId/modules/$module"
                  params={{ workspaceId, module: "product" }}
                  search={{}}
                  className={buttonVariants({ size: "sm" })}
                >
                  Go to Stories
                </Link>
                {canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setAnalysisDialogOpen(true)}
                  >
                    <PlayIcon data-icon="inline-start" />
                    New analysis
                  </Button>
                ) : null}
              </div>
            </Empty>
          ) : null}
        </div>
        {canEdit ? (
          <NewAnalysisDialog
            workspaceId={workspaceId}
            open={analysisDialogOpen}
            onOpenChange={setAnalysisDialogOpen}
            onCreated={(sessionId) =>
              setSelection({ kind: "analysis", id: sessionId })
            }
          />
        ) : null}
      </aside>

      {/* Center pane: flush open canvas + docked composer */}
      <div className="flex min-h-0 min-w-0 flex-col bg-background">
        {thread ? (
          <div className="flex min-h-[540px] flex-1 flex-col overflow-hidden bg-background lg:min-h-0">
            {/* Compact top bar */}
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card/60 px-4 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-sm font-semibold tracking-tight text-foreground">
                    {thread.title}
                  </h2>
                  {renderThreadStatus(thread.status, Boolean(view?.busy), true)}
                  {thread.activeModel ? (
                    <Badge
                      variant="secondary"
                      className="h-5 px-1.5 font-mono text-[.65rem]"
                    >
                      {thread.activeProvider
                        ? `${thread.activeProvider}/${thread.activeModel}`
                        : thread.activeModel}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[.7rem] text-muted-foreground">
                  <GitBranchIcon className="size-3" />
                  <span className="truncate">{thread.branch}</span>
                  <span>into</span>
                  <span>{thread.baseBranch}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant={diffOpen ? "secondary" : "ghost"}
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setDiffOpen((open) => !open)}
                >
                  <FileDiffIcon data-icon="inline-start" />
                  Diff
                  {diff?.changedFiles.length
                    ? ` (${diff.changedFiles.length})`
                    : ""}
                </Button>
                {canEdit && thread.status === "active" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs"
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
                      ? "Pushing..."
                      : thread.pullRequestNumber
                        ? "Push to PR"
                        : "Push PR"}
                  </Button>
                ) : null}
                {thread.pullRequestUrl && thread.pullRequestNumber ? (
                  <a
                    href={browserForgejoUrl(thread.pullRequestUrl)}
                    target="_blank"
                    rel="noreferrer"
                    className="px-1.5 font-mono text-xs text-primary hover:underline"
                  >
                    PR #{thread.pullRequestNumber}
                  </a>
                ) : null}
                {canEdit &&
                thread.status === "active" &&
                thread.pullRequestNumber ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      disabled={reviewPr.isPending}
                      onClick={() => {
                        if (latestPrReview) {
                          setShowInlineFindings(true);
                          const firstOpen =
                            latestPrReview.findings.find(
                              (f) => f.decision === "open",
                            ) ?? latestPrReview.findings[0];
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
                        : latestPrReview
                          ? openReviewFindings > 0
                            ? `Review (${openReviewFindings} open)`
                            : "Review passed"
                          : "Review PR"}
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      disabled={mergePr.isPending}
                      onClick={() => submitMergePr(thread.pullRequestNumber!)}
                    >
                      {mergePr.isPending ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <GitMergeIcon data-icon="inline-start" />
                      )}
                      {mergePr.isPending
                        ? "Merging..."
                        : "Merge PR and update story"}
                    </Button>
                  </>
                ) : null}
              </div>
            </header>

            <div className="flex min-h-0 flex-1 flex-col">
              {view?.runFailure ? (
                <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-4 pt-3">
                  {view?.runFailure ? (
                    <Alert variant="destructive">
                      <AlertTitle>
                        Run ended: {view.runFailure.reason}
                      </AlertTitle>
                      {view.runFailure.detail ? (
                        <AlertDescription>
                          {view.runFailure.detail}
                        </AlertDescription>
                      ) : null}
                    </Alert>
                  ) : null}
                </div>
              ) : null}

              <div className="min-h-0 flex-1">
                <MessageScrollerProvider autoScroll>
                  <MessageScroller>
                    <MessageScrollerViewport className="px-4 py-5">
                      <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-5 pb-6">
                        {groupedTurns.map((turn) => {
                          if (turn.kind === "user") {
                            const { displayText, loadedSkills } =
                              parseInvokedSkillBlocks(turn.item.text);
                            return (
                              <MessageScrollerItem
                                key={turn.item.id}
                                messageId={turn.item.id}
                                scrollAnchor
                              >
                                <Message align="end">
                                  <MessageContent className="max-w-[85%]">
                                    <Bubble
                                      variant="secondary"
                                      align="end"
                                      className="rounded-2xl px-4 py-2.5 text-sm"
                                    >
                                      <BubbleContent>
                                        {displayText ? (
                                          <FormattedMessage
                                            text={displayText}
                                          />
                                        ) : null}
                                        {loadedSkills.length > 0 ? (
                                          <div
                                            className={cn(
                                              "flex flex-wrap items-center gap-1.5",
                                              displayText && "mt-2",
                                            )}
                                          >
                                            {loadedSkills.map((sk) => (
                                              <Badge
                                                key={sk.name}
                                                variant="outline"
                                                className="h-5 gap-1 px-1.5 font-mono text-[11px]"
                                              >
                                                <BookOpenIcon className="size-3" />
                                                ${sk.name}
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
                            const hasRealError = turn.steps.some(
                              (step) => step.isError && !step.isMissingFile,
                            );
                            const renderTraceStep = (step: PairedToolStep) => {
                              const showErrorStyle =
                                step.isError && !step.isMissingFile;
                              const Icon =
                                step.toolName === "bash" ||
                                step.toolName === "request_command"
                                  ? TerminalIcon
                                  : step.toolName === "read"
                                    ? FileTextIcon
                                    : step.toolName === "write" ||
                                        step.toolName === "edit"
                                      ? FilePenIcon
                                      : step.toolName === "subagent"
                                        ? BotIcon
                                        : step.toolName === "skill"
                                          ? BookOpenIcon
                                          : WrenchIcon;
                              const cleanedResult =
                                step.resultText !== undefined
                                  ? cleanToolOutput(step.resultText) ||
                                    "(empty output)"
                                  : null;
                              const combinedOutput = [
                                step.argsText
                                  ? `$ ${step.toolName}\n${step.argsText}`
                                  : null,
                                cleanedResult,
                              ]
                                .filter(Boolean)
                                .join("\n\n---\n\n");
                              const isLongOutput =
                                combinedOutput.length > 900 ||
                                combinedOutput.split("\n").length > 24;
                              if (isLongOutput) {
                                return (
                                  <Sheet key={step.id}>
                                    <SheetTrigger>
                                      <TraceLine
                                        status={
                                          showErrorStyle ? "error" : undefined
                                        }
                                        className={`text-xs ${step.isMissingFile ? "opacity-65" : ""}`}
                                      >
                                        <TraceIcon>
                                          {showErrorStyle ? (
                                            <AlertCircleIcon />
                                          ) : (
                                            <Icon />
                                          )}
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
                                          {combinedOutput.split("\n").length}{" "}
                                          lines · {step.toolName}
                                        </SheetDescription>
                                      </SheetHeader>
                                      <CodeBlock
                                        size="sm"
                                        variant={
                                          showErrorStyle
                                            ? "destructive"
                                            : "default"
                                        }
                                        className="mx-4 mb-4 w-auto"
                                      >
                                        <CodeBlockActions>
                                          <CodeBlockCopyButton
                                            value={
                                              cleanedResult ??
                                              step.argsText ??
                                              ""
                                            }
                                          />
                                        </CodeBlockActions>
                                        <CodeBlockContent
                                          lineNumbers
                                          wrap
                                          className="max-h-[75dvh]"
                                        >
                                          {combinedOutput}
                                        </CodeBlockContent>
                                      </CodeBlock>
                                    </SheetContent>
                                  </Sheet>
                                );
                              }
                              return (
                                <TraceCollapsible key={step.id}>
                                  <TraceCollapsibleTrigger>
                                    <TraceLine
                                      status={
                                        showErrorStyle ? "error" : undefined
                                      }
                                      className={`text-xs ${step.isMissingFile ? "opacity-65" : ""}`}
                                    >
                                      <TraceIcon>
                                        {showErrorStyle ? (
                                          <AlertCircleIcon />
                                        ) : (
                                          <Icon />
                                        )}
                                      </TraceIcon>
                                      <TraceTitle>{step.label}</TraceTitle>
                                    </TraceLine>
                                  </TraceCollapsibleTrigger>
                                  <TraceCollapsibleContent>
                                    <CodeBlock
                                      size="sm"
                                      variant={
                                        showErrorStyle
                                          ? "destructive"
                                          : "default"
                                      }
                                    >
                                      <CodeBlockActions>
                                        <CodeBlockCopyButton
                                          value={
                                            cleanedResult ?? step.argsText ?? ""
                                          }
                                        />
                                      </CodeBlockActions>
                                      <CodeBlockContent
                                        wrap
                                        className="max-h-64"
                                      >
                                        {combinedOutput || "(no details)"}
                                      </CodeBlockContent>
                                    </CodeBlock>
                                  </TraceCollapsibleContent>
                                </TraceCollapsible>
                              );
                            };

                            return (
                              <MessageScrollerItem
                                key={turn.id}
                                messageId={turn.id}
                              >
                                {turn.steps.length > 2 ? (
                                  <Trace className="gap-1.5 pl-1">
                                    <TraceCollapsible
                                      defaultOpen={hasRealError}
                                    >
                                      <TraceCollapsibleTrigger>
                                        <TraceLine
                                          status={
                                            hasRealError ? "error" : undefined
                                          }
                                          className="text-xs"
                                        >
                                          <TraceIcon>
                                            {hasRealError ? (
                                              <AlertCircleIcon />
                                            ) : (
                                              <WrenchIcon />
                                            )}
                                          </TraceIcon>
                                          <TraceTitle>
                                            {summarizeTraceSteps(turn.steps)}
                                          </TraceTitle>
                                        </TraceLine>
                                      </TraceCollapsibleTrigger>
                                      <TraceCollapsibleContent>
                                        <Trace className="gap-1.5">
                                          {turn.steps.map(renderTraceStep)}
                                        </Trace>
                                      </TraceCollapsibleContent>
                                    </TraceCollapsible>
                                  </Trace>
                                ) : (
                                  <Trace className="gap-1.5 pl-1">
                                    {turn.steps.map(renderTraceStep)}
                                  </Trace>
                                )}
                              </MessageScrollerItem>
                            );
                          }

                          if (turn.item.kind === "system") {
                            return (
                              <MessageScrollerItem
                                key={turn.item.id}
                                messageId={turn.item.id}
                              >
                                <Marker variant="separator">
                                  <MarkerContent>
                                    {turn.item.text.split("\n")[0]}
                                  </MarkerContent>
                                </Marker>
                              </MessageScrollerItem>
                            );
                          }

                          return (
                            <MessageScrollerItem
                              key={turn.item.id}
                              messageId={turn.item.id}
                            >
                              <div className={assistantProse}>
                                <AssistantMarkdown>
                                  {turn.item.text}
                                </AssistantMarkdown>
                              </div>
                            </MessageScrollerItem>
                          );
                        })}

                        {view?.activeTools.length ? (
                          <MessageScrollerItem messageId="active-tools">
                            <Trace className="gap-1.5 pl-1">
                              {view.activeTools.map((tool) =>
                                tool.output ? (
                                  <TraceCollapsible key={tool.id} defaultOpen>
                                    <TraceCollapsibleTrigger>
                                      <TraceLine
                                        status="running"
                                        className="text-xs"
                                      >
                                        <TraceIcon>
                                          <TerminalIcon />
                                        </TraceIcon>
                                        <TraceTitle>
                                          Running {tool.name}
                                        </TraceTitle>
                                        <TraceDescription>
                                          {tool.status}
                                        </TraceDescription>
                                      </TraceLine>
                                    </TraceCollapsibleTrigger>
                                    <TraceCollapsibleContent>
                                      <CodeBlock size="sm">
                                        <CodeBlockContent wrap>
                                          {tool.output}
                                        </CodeBlockContent>
                                      </CodeBlock>
                                    </TraceCollapsibleContent>
                                  </TraceCollapsible>
                                ) : (
                                  <TraceLine
                                    key={tool.id}
                                    status="running"
                                    className="text-xs"
                                  >
                                    <TraceIcon>
                                      <WrenchIcon />
                                    </TraceIcon>
                                    <TraceTitle>Running {tool.name}</TraceTitle>
                                    <TraceDescription>
                                      {tool.status}
                                    </TraceDescription>
                                  </TraceLine>
                                ),
                              )}
                            </Trace>
                          </MessageScrollerItem>
                        ) : null}

                        {view?.streamingText ? (
                          <MessageScrollerItem messageId="streaming-reply">
                            <div className={assistantProse}>
                              <AssistantMarkdown streaming>
                                {view.streamingText}
                              </AssistantMarkdown>
                            </div>
                          </MessageScrollerItem>
                        ) : view?.busy && view.activeTools.length === 0 ? (
                          <MessageScrollerItem messageId="thinking-marker">
                            <Marker className="pl-1">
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
              </div>

              {(() => {
                const threadCommands = detailQuery.data?.commands ?? [];
                const showComposer = canEdit && thread.status === "active";
                if (!showComposer && threadCommands.length === 0) return null;
                const pendingQuestion = showComposer
                  ? view?.pendingQuestions?.[0]
                  : undefined;
                const hasPendingApproval =
                  partitionThreadCommands(threadCommands, Date.now())
                    .pendingApprovals.length > 0;
                const modelPicker = (
                  <WorkspaceModelPicker
                    workspaceId={workspaceId}
                    value={selectedModel}
                    onChange={setSelectedModel}
                    variant="composer"
                    disabled={sendMessage.isPending}
                  />
                );
                const messageComposer = showComposer ? (
                  <WorkbenchSkillComposer
                    key={activeId ?? "workbench"}
                    workspaceId={workspaceId}
                    value={composer}
                    onChange={setComposer}
                    skills={threadSkills}
                    busy={Boolean(view?.busy)}
                    hasPendingApproval={hasPendingApproval}
                    queuedInputs={view?.queuedInputs ?? 0}
                    isSending={sendMessage.isPending}
                    isAborting={abortRun.isPending}
                    modelPicker={modelPicker}
                    onSend={submitSendMessage}
                    onAbort={() =>
                      abortRun.mutate({ workspaceId, threadId: activeId ?? "" })
                    }
                  />
                ) : null;
                return (
                  <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2.5 px-4 pb-4 pt-2">
                    {showComposer &&
                    !view?.busy &&
                    !composer.trim() &&
                    !hasPendingApproval ? (
                      <AiPromptSuggestions
                        disabled={sendMessage.isPending}
                        suggestions={[
                          "Run tests and fix any failures",
                          "Review the current diff for edge cases",
                          "Summarize what changed so far",
                        ]}
                        onSelect={(prompt) =>
                          submitSendMessage({
                            content: prompt,
                            mode: "follow-up",
                          })
                        }
                      />
                    ) : null}
                    <div className="flex flex-col">
                      <ComposerCommandDock
                        key={thread.id}
                        workspaceId={workspaceId}
                        commands={threadCommands}
                        userId={currentUserId}
                        canManageReviews={canManageReviews}
                        canUseEngineering={canUseEngineering}
                        attached={showComposer}
                        onReview={reviewCommandReceipt}
                        onAccessRequest={requestCommandAccess}
                      />
                      {pendingQuestion ? (
                        <QuestionComposer
                          key={`${thread.id}:${pendingQuestion.taskId}`}
                          workspaceId={workspaceId}
                          threadId={thread.id}
                          pending={pendingQuestion}
                          attached={threadCommands.length > 0}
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
                    {showComposer && sendMessage.isError ? (
                      <p className="text-xs text-destructive">
                        {sendMessage.error.message}
                      </p>
                    ) : null}
                  </div>
                );
              })()}
            </div>
          </div>
        ) : activeAnalysisId && analysisDetailQuery.data ? (
          (() => {
            const s = analysisDetailQuery.data.session;
            const findings = analysisDetailQuery.data.findings;
            const commands = analysisDetailQuery.data.commands ?? [];
            const { headline, details } = splitInstruction(s.instruction);
            return (
              <div className="flex min-h-[540px] flex-1 flex-col overflow-hidden bg-background lg:min-h-0">
                <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card/60 px-4 py-2.5">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <Badge
                        variant="outline"
                        className="h-5 px-1.5 text-[.65rem]"
                      >
                        Analysis
                      </Badge>
                      <span className="font-mono text-[11px]">
                        {s.executionProvenance.model}
                      </span>
                    </div>
                    <h2 className="truncate text-sm font-semibold tracking-tight text-foreground">
                      {headline}
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={
                        s.status === "failed" ? "destructive" : "secondary"
                      }
                      className="h-5 px-1.5 text-[.65rem] capitalize"
                    >
                      {s.status.replaceAll("_", " ")}
                    </Badge>
                    <Link
                      to="/workspaces/$workspaceId/sessions/$sessionId"
                      params={{ workspaceId, sessionId: s.id }}
                      className={cn(
                        buttonVariants({ size: "sm", variant: "ghost" }),
                        "h-7 px-2 text-xs",
                      )}
                    >
                      Full session
                    </Link>
                    {canEdit ? (
                      <Button
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        disabled={continueAnalysis.isPending}
                        onClick={() =>
                          submitContinueAnalysis({ sessionId: s.id })
                        }
                      >
                        {continueAnalysis.isPending ? (
                          <Spinner data-icon="inline-start" />
                        ) : (
                          <PlayIcon data-icon="inline-start" />
                        )}
                        {continueAnalysis.isPending
                          ? "Starting worktree..."
                          : "Continue in worktree"}
                      </Button>
                    ) : null}
                  </div>
                </header>
                <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-4">
                  <div className="min-h-0 flex-1">
                    <MessageScrollerProvider autoScroll>
                      <MessageScroller>
                        <MessageScrollerViewport className="pr-2">
                          <MessageScrollerContent className="mx-auto max-w-3xl gap-4 pb-4">
                            <MessageScrollerItem
                              messageId={`${s.id}-prompt`}
                              scrollAnchor
                            >
                              <Message align="end">
                                <MessageContent>
                                  <MessageHeader>Prompt</MessageHeader>
                                  <Bubble variant="default" align="end">
                                    <BubbleContent>
                                      <FormattedMessage
                                        text={
                                          details
                                            ? `${headline}\n${details}`
                                            : headline
                                        }
                                      />
                                    </BubbleContent>
                                  </Bubble>
                                </MessageContent>
                              </Message>
                            </MessageScrollerItem>
                            {findings.map((f) => (
                              <MessageScrollerItem key={f.id} messageId={f.id}>
                                <Message align="start">
                                  <MessageContent>
                                    <MessageHeader>{f.title}</MessageHeader>
                                    <Bubble variant="muted" align="start">
                                      <BubbleContent>
                                        <FormattedMessage text={f.summary} />
                                      </BubbleContent>
                                    </Bubble>
                                  </MessageContent>
                                </Message>
                              </MessageScrollerItem>
                            ))}
                          </MessageScrollerContent>
                        </MessageScrollerViewport>
                        <MessageScrollerButton />
                      </MessageScroller>
                    </MessageScrollerProvider>
                  </div>

                  {canEdit || commands.length > 0 ? (
                    <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col">
                      <ComposerCommandDock
                        key={s.id}
                        workspaceId={workspaceId}
                        commands={commands}
                        userId={currentUserId}
                        canManageReviews={canManageReviews}
                        canUseEngineering={canUseEngineering}
                        stale={s.stale}
                        cancelled={Boolean(s.cancellation)}
                        attached={canEdit}
                        onReview={reviewCommandReceipt}
                        onAccessRequest={requestCommandAccess}
                      />
                      {canEdit ? (
                        <>
                          <div className="relative">
                            {mentions.activeMention ? (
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
                                ref={mentions.textareaRef}
                                rows={2}
                                placeholder={
                                  partitionThreadCommands(
                                    commands,
                                    Date.now(),
                                    {
                                      stale: s.stale,
                                      cancelled: Boolean(s.cancellation),
                                    },
                                  ).pendingApprovals.length > 0
                                    ? "Resolve this approval request to continue"
                                    : "Continue this analysis session directly in an interactive git worktree... (@ to mention files or symbols)"
                                }
                                value={composer}
                                onChange={(e) =>
                                  mentions.handleChange(
                                    e.target.value,
                                    e.target.selectionStart,
                                  )
                                }
                                onClick={(e) =>
                                  mentions.handleCursorSync(
                                    e.currentTarget.selectionStart,
                                  )
                                }
                                onKeyUp={mentions.handleKeyUp}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing) return;
                                  if (mentions.handleKeyDown(e)) return;
                                  if (
                                    e.key === "Enter" &&
                                    !e.shiftKey &&
                                    composer.trim()
                                  ) {
                                    e.preventDefault();
                                    submitContinueAnalysis({
                                      sessionId: s.id,
                                      prompt: composer.trim(),
                                    });
                                  }
                                }}
                              />
                              <InputGroupAddon
                                align="block-end"
                                className="justify-between"
                              >
                                <InputGroupText className="font-mono text-[.68rem]">
                                  @ mention · Spawns a git worktree carrying
                                  forward this session&apos;s findings
                                </InputGroupText>
                                <InputGroupButton
                                  variant="default"
                                  size="sm"
                                  disabled={continueAnalysis.isPending}
                                  onClick={() =>
                                    submitContinueAnalysis({
                                      sessionId: s.id,
                                      prompt: composer.trim() || undefined,
                                    })
                                  }
                                >
                                  {continueAnalysis.isPending ? (
                                    <Spinner data-icon="inline-start" />
                                  ) : (
                                    <ArrowUpIcon data-icon="inline-start" />
                                  )}
                                  {continueAnalysis.isPending
                                    ? "Continuing..."
                                    : "Continue in worktree"}
                                </InputGroupButton>
                              </InputGroupAddon>
                            </InputGroup>
                          </div>
                          {continueAnalysis.isError ? (
                            <p className="mt-1.5 text-xs text-destructive">
                              {continueAnalysis.error.message}
                            </p>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })()
        ) : (
          <Empty className="flex-1 py-20">
            <EmptyHeader>
              <EmptyTitle>Workbench</EmptyTitle>
              <EmptyDescription>
                Start a thread in an isolated git worktree to watch the agent
                read, edit, and run commands live. Steer mid-run, review the
                diff, push a PR, and merge code with the story.
              </EmptyDescription>
            </EmptyHeader>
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
              className="group absolute inset-y-0 left-0 z-20 flex w-2 -translate-x-1 cursor-col-resize items-center justify-center"
            >
              <div className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-primary/60 group-active:bg-primary" />
            </div>
            <SheetHeader className="flex shrink-0 flex-row items-center justify-between gap-4 border-b px-5 py-3.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <SheetTitle className="text-sm font-semibold">
                  Changes ({diff?.changedFiles.length ?? 0})
                </SheetTitle>
                <SheetDescription className="truncate font-mono text-xs">
                  {thread.branch} into {thread.baseBranch}
                </SheetDescription>
              </div>
              <div className="mr-8 flex shrink-0 flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs"
                  aria-label="Side-by-side diff"
                  aria-pressed={split}
                  onClick={() => setSplit(!split)}
                >
                  {split ? "Split" : "Unified"}
                </Button>
                {selectedDiffFile ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => setSelectedDiffFile(null)}
                  >
                    All files
                  </Button>
                ) : null}
                {canEdit && thread.pullRequestNumber ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs"
                    disabled={reviewPr.isPending}
                    onClick={submitReviewPr}
                  >
                    {reviewPr.isPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : null}
                    {reviewPr.isPending
                      ? "Reviewing..."
                      : latestPrReview
                        ? "Re-run review"
                        : "Run review"}
                  </Button>
                ) : null}
                {activeId ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs"
                    onClick={() => void detailQuery.refetch()}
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
                  <AlertDescription>{reviewPr.error.message}</AlertDescription>
                </Alert>
              </div>
            ) : null}

            {latestPrReview ? (
              <ReviewFindingsBar
                mergeAdvice={latestPrReview.mergeAdvice}
                summary={latestPrReview.summary}
                model={latestPrReview.model}
                verifierModel={latestPrReview.verifierModel}
                createdAt={latestPrReview.createdAt}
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
            ) : thread.pullRequestNumber ? (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-5 py-2 text-xs text-muted-foreground">
                <span>
                  No AI code review on PR #{thread.pullRequestNumber} yet.
                  Findings will appear inline in this diff.
                </span>
                {canEdit ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-[11px]"
                    disabled={reviewPr.isPending}
                    onClick={submitReviewPr}
                  >
                    {reviewPr.isPending ? "Reviewing..." : "Run code review"}
                  </Button>
                ) : null}
              </div>
            ) : null}

            <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[232px_minmax(0,1fr)]">
              <div className="overflow-y-auto border-b p-3 md:border-r md:border-b-0">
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
              <div className="min-w-0 overflow-y-auto p-4">
                {diff?.diff ? (
                  <UnifiedDiffViewer
                    split={split}
                    diff={diff.diff}
                    selectedFile={selectedDiffFile}
                    findings={filteredReviewFindings}
                    activeFindingId={activeFindingId}
                    showFindings={showInlineFindings}
                    canDecide={canEdit}
                    deciding={decideReviewFinding.isPending}
                    onDecideFinding={(findingId, decision) =>
                      submitDecideReviewFinding({ findingId, decision })
                    }
                    onSelectFinding={setActiveFindingId}
                    onAskAgent={
                      canEdit && thread.status === "active"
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
          </SheetContent>
        </Sheet>
      ) : null}
    </div>
  );
}
