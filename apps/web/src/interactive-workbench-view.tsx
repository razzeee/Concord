import { toast } from "@/components/ui/toast";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AssistantMarkdown } from "@/components/assistant-markdown";
import UnifiedDiffViewer from "@/components/unified-diff-viewer";
import { RelativeTime } from "@/components/relative-time";
import type { AnalysisSession, AnalysisSessionEvent, AnalysisSessionFinding, ArtifactCollection, CommandReceipt, RevEngineReview } from "@concord/contracts";
import {
  AlertCircleIcon,
  ArrowUpIcon,
  BookOpenIcon,
  BotIcon,
  ChevronRightIcon,
  FileDiffIcon,
  FilePenIcon,
  FileTextIcon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageContent, MessageHeader } from "@/components/ui/message";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { AiPromptSuggestions, ChangedFilesTree, WorkspaceModelPicker, type SelectedModel } from "@/components/ai-elements";
import { FormattedMessage, splitInstruction } from "@/formatted-message";
import { cn } from "@/lib/utils";

type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export type InteractiveThreadSummary = {
  id: string;
  workspaceId: string;
  agentProfileId: string;
  activeProvider?: string | null;
  activeModel?: string | null;
  modelOverride?: string | null;
  title: string;
  storyArtifactId: string | null;
  storyPath: string | null;
  branch: string;
  baseBranch: string;
  pullRequestNumber: number | null;
  pullRequestUrl: string | null;
  status: "active" | "merged" | "archived";
  createdBy?: { id: string; name: string; email: string };
  createdAt: string;
  updatedAt: string;
};

type NormalizedTranscriptItem = {
  id: string;
  kind: "user" | "assistant" | "tool_call" | "tool_result" | "system";
  text: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  timestamp?: string;
};

type InteractiveThreadView = {
  busy: boolean;
  streamingText: string;
  activeTools: Array<{ id: string; name: string; status: string; output?: string }>;
  queuedInputs: number;
  runFailure?: { reason: string; detail?: string } | null;
  items: NormalizedTranscriptItem[];
};

type ThreadDetailResponse = {
  thread: InteractiveThreadSummary;
  view: InteractiveThreadView;
  diff: {
    changedFiles: Array<{ status: string; path: string }>;
    diff: string;
    headSha: string | null;
  };
  commands?: CommandReceipt[];
};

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

function isMissingFileRead(toolName: string, isError: boolean, resultText?: string): boolean {
  return toolName === "read" && isError && /ENOENT|no such file or directory/i.test(resultText ?? "");
}

function cleanToolOutput(raw: string): string {
  return raw
    .replace(/^<harness>\s*\n?/gm, "")
    .replace(/\n?<\/harness>\s*$/gm, "")
    .replace(/\/var\/lib\/concord-worktrees\/[a-f0-9-]+\/worktrees\/[a-f0-9-]+\//gi, "./")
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

function formatToolLabel(toolName: string, argsText?: string, isError?: boolean, isMissingFile?: boolean): string {
  let parsed: Record<string, unknown> | null = null;
  if (argsText) {
    try {
      const v = JSON.parse(argsText);
      if (v && typeof v === "object" && !Array.isArray(v)) parsed = v as Record<string, unknown>;
    } catch { /* ignore */ }
  }
  if (isMissingFile) {
    return typeof parsed?.path === "string" ? `Checked ${parsed.path} (not found)` : "Checked file (not found)";
  }
  const verb = isError ? "Failed" : toolName === "bash" || toolName === "request_command" ? "Ran" : toolName === "read" ? "Read" : toolName === "write" ? "Wrote" : toolName === "edit" ? "Edited" : toolName === "codemode" ? "Ran script" : toolName === "subagent" ? "Subagent" : `Ran ${toolName}`;
  if (toolName === "bash" && typeof parsed?.command === "string") {
    const cmd = parsed.command.replace(/\s+/g, " ").trim();
    return `${verb} ${cmd.length > 72 ? `${cmd.slice(0, 72)}...` : cmd}`;
  }
  if (toolName === "request_command" && typeof parsed?.executable === "string") {
    const args = Array.isArray(parsed.arguments) ? parsed.arguments.map(String) : [];
    const cmd = [parsed.executable, ...args].join(" ").replace(/\s+/g, " ").trim();
    return `${verb} ${cmd.length > 72 ? `${cmd.slice(0, 72)}...` : cmd}`;
  }
  if ((toolName === "read" || toolName === "write" || toolName === "edit") && typeof parsed?.path === "string") {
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

function groupTranscriptItems(items: NormalizedTranscriptItem[]): GroupedTurn[] {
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
        label: formatToolLabel(item.toolName ?? "tool", item.text, false, false),
      };
      if (item.toolCallId) stepByCallId.set(item.toolCallId, step);
      const prev = groups[groups.length - 1];
      if (prev && prev.kind === "trace") {
        prev.steps.push(step);
      } else {
        groups.push({ kind: "trace", id: `trace-${item.id}`, steps: [step] });
      }
    } else if (item.kind === "tool_result") {
      const existing = item.toolCallId ? stepByCallId.get(item.toolCallId) : undefined;
      if (existing) {
        existing.resultText = item.text;
        existing.isError = Boolean(item.isError);
        existing.isMissingFile = isMissingFileRead(existing.toolName, existing.isError, item.text);
        existing.label = formatToolLabel(existing.toolName, existing.argsText, existing.isError, existing.isMissingFile);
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

function browserForgejoUrl(url: string): string {
  return url.replace("http://forgejo:3000", `http://${window.location.hostname || "localhost"}:3000`);
}

export function InteractiveWorkbenchPanel({
  workspaceId,
  initialThreadId,
  initialSessionId,
  canEdit,
  api,
}: {
  workspaceId: string;
  initialThreadId?: string | null;
  initialSessionId?: string | null;
  canEdit: boolean;
  api: ApiFn;
}) {
  const client = useQueryClient();
  const [selection, setSelection] = useState<{ kind: "thread" | "analysis"; id: string } | null>(
    initialThreadId
      ? { kind: "thread", id: initialThreadId }
      : initialSessionId
        ? { kind: "analysis", id: initialSessionId }
        : null,
  );
  const [composer, setComposer] = useState("");
  const [liveView, setLiveView] = useState<InteractiveThreadView | null>(null);
  const [startingStoryId, setStartingStoryId] = useState<string | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);

  const storiesQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "workbench", "stories"],
    queryFn: () => api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts?type=story`),
    retry: false,
  });

  const threadsKey = ["workspaces", workspaceId, "workbench", "threads"] as const;
  const threadsQuery = useQuery({
    queryKey: threadsKey,
    queryFn: () => api<InteractiveThreadSummary[]>(`/api/workspaces/${workspaceId}/workbench/threads`),
    refetchInterval: 10_000,
  });

  const sessionsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "analysis-sessions"],
    queryFn: () => api<{ sessions: AnalysisSession[] }>(`/api/workspaces/${workspaceId}/analysis-sessions`),
    refetchInterval: 10_000,
  });

  const threads = threadsQuery.data ?? [];
  const analysisSessions = sessionsQuery.data?.sessions ?? [];
  const effectiveSelection = selection
    ?? (threads[0] ? { kind: "thread" as const, id: threads[0].id } : analysisSessions[0] ? { kind: "analysis" as const, id: analysisSessions[0].id } : null);
  const activeId = effectiveSelection?.kind === "thread" ? effectiveSelection.id : null;
  const activeAnalysisId = effectiveSelection?.kind === "analysis" ? effectiveSelection.id : null;

  const detailKey = ["workspaces", workspaceId, "workbench", "threads", activeId] as const;
  const detailQuery = useQuery({
    queryKey: detailKey,
    queryFn: () => api<ThreadDetailResponse>(`/api/workspaces/${workspaceId}/workbench/threads/${activeId}`),
    enabled: Boolean(activeId),
    refetchInterval: (q) => (q.state.data?.view.busy ? 3_000 : false),
  });

  const analysisDetailQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "analysis-sessions", activeAnalysisId],
    queryFn: () => api<{ session: AnalysisSession; findings: AnalysisSessionFinding[]; events: AnalysisSessionEvent[] }>(
      `/api/workspaces/${workspaceId}/analysis-sessions/${activeAnalysisId}`,
    ),
    enabled: Boolean(activeAnalysisId),
  });

  useEffect(() => {
    if (initialThreadId) setSelection({ kind: "thread", id: initialThreadId });
    else if (initialSessionId) setSelection({ kind: "analysis", id: initialSessionId });
  }, [initialThreadId, initialSessionId]);


  const continueAnalysis = useMutation({
    mutationFn: ({ sessionId, prompt }: { sessionId: string; prompt?: string }) =>
      api<{ id: string }>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/continue`, {
        method: "POST",
        body: JSON.stringify(prompt ? { prompt } : {}),
      }),
    onSuccess: async (res) => {
      setComposer("");
      await client.invalidateQueries({ queryKey: threadsKey });
      setSelection({ kind: "thread", id: res.id });
    },
  });

  useEffect(() => {
    setLiveView(null);
    if (!activeId) return;
    const source = new EventSource(`/api/workspaces/${workspaceId}/workbench/threads/${activeId}/stream`, { withCredentials: true });
    const handle = (event: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(event.data) as InteractiveThreadView;
        setLiveView(parsed);
        if (!parsed.busy) {
          void client.invalidateQueries({ queryKey: detailKey });
        }
      } catch { /* ignore */ }
    };
    source.addEventListener("update", handle as EventListener);
    return () => source.close();
  }, [workspaceId, activeId]);

  const view = liveView ?? detailQuery.data?.view ?? null;
  const thread = detailQuery.data?.thread ?? threads.find((t) => t.id === activeId) ?? null;
  const diff = detailQuery.data?.diff ?? null;
  const groupedTurns = groupTranscriptItems(view?.items ?? []);

  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(null);
  const [split, setSplit] = useState(false);
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [sheetTab, setSheetTab] = useState<"diff" | "review">("diff");

  const reviewsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "rev-engine", "reviews", "all"],
    queryFn: () => api<RevEngineReview[]>(`/api/workspaces/${workspaceId}/rev-engine/reviews`),
    enabled: Boolean(thread?.pullRequestNumber),
  });
  const prReviews = (reviewsQuery.data ?? []).filter((r) => thread?.pullRequestNumber && r.pullRequestNumber === thread.pullRequestNumber);
  const latestPrReview = prReviews[0] ?? null;
  const openReviewFindings = latestPrReview ? latestPrReview.findings.filter((f) => f.decision === "open").length : 0;

  const reviewPr = useMutation({
    mutationFn: () => api<RevEngineReview>(`/api/workspaces/${workspaceId}/rev-engine/run`, {
      method: "POST",
      body: JSON.stringify({
        mode: "human",
        pullRequestNumber: thread!.pullRequestNumber!,
        ...(selectedModel ? { agentProfileId: selectedModel.agentProfileId, model: selectedModel.model } : {}),
      }),
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "rev-engine"] });
      setSheetTab("review");
      setDiffOpen(true);
    },
  });

  const decideReviewFinding = useMutation({
    mutationFn: ({ findingId, decision }: { findingId: string; decision: "fixed" | "dismissed" }) =>
      api(`/api/workspaces/${workspaceId}/rev-engine/findings/${findingId}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "rev-engine"] });
    },
  });
  const [diffSheetWidth, setDiffSheetWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem("concord.diffSheetWidth"));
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
      const next = Math.min(maxWidth, Math.max(520, Math.round(window.innerWidth - e.clientX)));
      setDiffSheetWidth(next);
    };
    const onUp = () => {
      setResizingDiff(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      try {
        window.localStorage.setItem("concord.diffSheetWidth", String(diffSheetWidth));
      } catch { /* ignore */ }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  useEffect(() => {
    if (resizingDiff) return;
    try {
      window.localStorage.setItem("concord.diffSheetWidth", String(diffSheetWidth));
    } catch { /* ignore */ }
  }, [diffSheetWidth, resizingDiff]);

  useEffect(() => {
    if (thread?.agentProfileId && thread?.activeModel) {
      setSelectedModel({ agentProfileId: thread.agentProfileId, model: thread.activeModel });
    } else {
      setSelectedModel(null);
    }
    setSelectedDiffFile(null);
  }, [thread?.id, thread?.agentProfileId, thread?.activeModel]);

  const startForStory = useMutation({
    mutationFn: (story: { id: string; path: string; title: string }) => {
      setStartingStoryId(story.id);
      return api<{ id: string }>(`/api/workspaces/${workspaceId}/workbench/threads`, {
        method: "POST",
        body: JSON.stringify({
          title: `Implement: ${story.title}`,
          storyArtifactId: story.id,
          storyPath: story.path,
          prompt: `Implement the product story "${story.title}" (${story.path}) in this git worktree. Match any linked Penpot design boards and verify your changes before finishing.`,
          ...(selectedModel ? { agentProfileId: selectedModel.agentProfileId, model: selectedModel.model } : {}),
        }),
      });
    },
    onSuccess: async (res) => {
      await client.invalidateQueries({ queryKey: threadsKey });
      setSelection({ kind: "thread", id: res.id });
    },
    onSettled: () => setStartingStoryId(null),
  });

  const stories = storiesQuery.data?.artifacts ?? [];
  const storyGroups = stories.map((story) => {
    const storyThreads = threads.filter(
      (t) => (story.id && t.storyArtifactId === story.id) || t.storyPath === story.path,
    );
    const storySessions = analysisSessions.filter(
      (s) => s.origin.kind === "artifact" && story.id && s.origin.artifactId === story.id,
    );
    return { story, threads: storyThreads, sessions: storySessions };
  });
  const groupedThreadIds = new Set(storyGroups.flatMap((g) => g.threads.map((t) => t.id)));
  const groupedSessionIds = new Set(storyGroups.flatMap((g) => g.sessions.map((s) => s.id)));
  const ungroupedThreads = threads.filter((t) => !groupedThreadIds.has(t.id));
  const ungroupedSessions = analysisSessions.filter((s) => !groupedSessionIds.has(s.id));

  const sendMessage = useMutation({
    mutationFn: ({ content, mode }: { content: string; mode: "steer" | "follow-up" }) =>
      api(`/api/workspaces/${workspaceId}/workbench/threads/${activeId}/messages`, {
        method: "POST",
        body: JSON.stringify({
          content,
          mode,
          ...(selectedModel ? { agentProfileId: selectedModel.agentProfileId, model: selectedModel.model } : {}),
        }),
      }),
    onSuccess: async () => {
      setComposer("");
      await Promise.all([
        client.invalidateQueries({ queryKey: detailKey }),
        client.invalidateQueries({ queryKey: threadsKey }),
      ]);
    },
  });

  const abortRun = useMutation({
    mutationFn: () => api(`/api/workspaces/${workspaceId}/workbench/threads/${activeId}/abort`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: detailKey });
    },
  });

  const renderThreadStatus = (status: InteractiveThreadSummary["status"], isBusy: boolean, compact = false) => {
    const cls = compact ? "h-5 px-1.5 text-[.65rem]" : undefined;
    if (status === "merged") return <Badge variant="outline" className={cls}>Merged</Badge>;
    if (status === "archived") return <Badge variant="outline" className={cls}>Archived</Badge>;
    if (isBusy) {
      return (
        <Badge variant="default" className={cls}>
          <Spinner data-icon="inline-start" />
          Running
        </Badge>
      );
    }
    return <Badge variant="secondary" className={cls}>Open</Badge>;
  };

  const pushPr = useMutation({
    mutationFn: () => api<{ committed: boolean; headSha: string; pullRequestNumber: number; pullRequestUrl: string }>(
      `/api/workspaces/${workspaceId}/workbench/threads/${activeId}/push-pr`,
      { method: "POST", body: JSON.stringify({}) },
    ),
    onError: error => toast.add({ type: "error", title: "Push failed", description: error.message }),
    onSuccess: async (res) => {
      toast.add({ title: `Pushed ${res.headSha.slice(0, 8)} to PR #${res.pullRequestNumber}.` });
      await Promise.all([
        client.invalidateQueries({ queryKey: threadsKey }),
        client.invalidateQueries({ queryKey: detailKey }),
        client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "pull-requests"] }),
      ]);
    },
  });

  const mergePr = useMutation({
    mutationFn: (prNumber: number) => api<{ merged: boolean; pullRequestNumber: number; contextUpdated: boolean; updatedStoryPath: string | null }>(
      `/api/workspaces/${workspaceId}/pull-requests/${prNumber}/merge`,
      {
        method: "POST",
        body: JSON.stringify({
          strategy: "merge",
          deleteBranch: true,
          ...(thread?.storyPath ? { storyPath: thread.storyPath } : {}),
        }),
      },
    ),
    onError: error => toast.add({ type: "error", title: "Merge failed", description: error.message }),
    onSuccess: async (res) => {
      toast.add({ title: res.contextUpdated && res.updatedStoryPath
          ? `Merged PR #${res.pullRequestNumber} and updated ${res.updatedStoryPath} in tandem.`
          : `Merged PR #${res.pullRequestNumber} in Forgejo.` });
      await Promise.all([
        client.invalidateQueries({ queryKey: threadsKey }),
        client.invalidateQueries({ queryKey: detailKey }),
        client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "pull-requests"] }),
      ]);
    },
  });

  const assistantProse = "prose-sm max-w-none text-sm leading-relaxed text-foreground [&>:first-child]:mt-0 [&_p]:my-2.5 [&_ul]:my-2.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-medium [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[.8em] [&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:bg-muted/60 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_a]:text-primary [&_a]:underline";

  return (
    <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
      {/* Left rail: work grouped by story */}
      <aside className="flex min-w-0 flex-col gap-4" aria-label="Stories and threads">
        {startForStory.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{startForStory.error.message}</AlertDescription>
          </Alert>
        ) : null}

        {storyGroups.map(({ story, threads: sThreads, sessions: sSessions }) => (
          <div key={story.path} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <BookOpenIcon className="size-3.5 shrink-0 text-primary" />
                <span className="truncate text-xs font-semibold text-foreground" title={story.title ?? story.path}>
                  {story.title ?? story.path}
                </span>
              </div>
              {canEdit && story.id ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[.7rem]"
                  disabled={startForStory.isPending}
                  onClick={() => startForStory.mutate({ id: story.id!, path: story.path, title: story.title ?? story.path })}
                >
                  {startingStoryId === story.id ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                  Code
                </Button>
              ) : null}
            </div>

            {sThreads.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelection({ kind: "thread", id: t.id })}
                className={cn(
                  "w-full rounded-md border p-2.5 text-left transition-colors",
                  activeId === t.id ? "border-primary bg-card" : "border-border hover:bg-card/60",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  {renderThreadStatus(t.status, activeId === t.id && Boolean(view?.busy))}
                  <RelativeTime iso={t.updatedAt} className="text-xs text-muted-foreground" />
                  {t.pullRequestNumber ? (
                    <Badge variant="secondary" className="font-mono text-[.65rem]">PR #{t.pullRequestNumber}</Badge>
                  ) : null}
                </div>
                <p className="mt-1.5 truncate font-mono text-[.68rem] text-muted-foreground">{t.branch}</p>
                {t.createdBy ? (
                  <div className="mt-2 flex items-center gap-1.5 text-[.68rem] text-muted-foreground">
                    <Avatar className="size-4">
                      <AvatarFallback className="bg-primary/10 text-[.55rem] font-semibold text-primary">
                        {t.createdBy.name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    <span className="truncate">{t.createdBy.name}</span>
                  </div>
                ) : null}
              </button>
            ))}

            {sSessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelection({ kind: "analysis", id: s.id })}
                className={cn(
                  "w-full rounded-md border p-2.5 text-left transition-colors",
                  activeAnalysisId === s.id ? "border-primary bg-card" : "border-border hover:bg-card/60",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="outline">Analysis</Badge>
                  <Badge variant={s.status === "failed" ? "destructive" : "secondary"} className="text-[.65rem] capitalize">
                    {s.status.replaceAll("_", " ")}
                  </Badge>
                </div>
                <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">{splitInstruction(s.instruction).headline}</p>
              </button>
            ))}

            {sThreads.length === 0 && sSessions.length === 0 ? (
              <p className="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">
                No agent runs yet.
              </p>
            ) : null}
          </div>
        ))}

        {ungroupedThreads.length > 0 || ungroupedSessions.length > 0 ? (
          <div className="flex flex-col gap-2 border-t pt-3">
            <span className="px-1 text-xs font-medium text-muted-foreground">Other sessions</span>
            {ungroupedThreads.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelection({ kind: "thread", id: t.id })}
                className={cn(
                  "w-full rounded-md border p-2.5 text-left transition-colors",
                  activeId === t.id ? "border-primary bg-card" : "border-border hover:bg-card/60",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  {renderThreadStatus(t.status, activeId === t.id && Boolean(view?.busy))}
                  <RelativeTime iso={t.updatedAt} className="text-xs text-muted-foreground" />
                  {t.pullRequestNumber ? (
                    <Badge variant="secondary" className="font-mono text-[.65rem]">PR #{t.pullRequestNumber}</Badge>
                  ) : null}
                </div>
                <p className="mt-1.5 line-clamp-2 text-xs font-medium">{t.title}</p>
                <p className="mt-0.5 truncate font-mono text-[.65rem] text-muted-foreground">{t.branch}</p>
              </button>
            ))}
            {ungroupedSessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelection({ kind: "analysis", id: s.id })}
                className={cn(
                  "w-full rounded-md border p-2.5 text-left transition-colors",
                  activeAnalysisId === s.id ? "border-primary bg-card" : "border-border hover:bg-card/60",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="outline">Analysis</Badge>
                  <Badge variant={s.status === "failed" ? "destructive" : "secondary"} className="text-[.65rem] capitalize">
                    {s.status.replaceAll("_", " ")}
                  </Badge>
                </div>
                <p className="mt-1.5 line-clamp-2 text-xs font-medium">{splitInstruction(s.instruction).headline}</p>
              </button>
            ))}
          </div>
        ) : null}

        {storyGroups.length === 0 && ungroupedThreads.length === 0 && ungroupedSessions.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>No stories yet</EmptyTitle>
              <EmptyDescription>Write a story first, then start coding from it here.</EmptyDescription>
            </EmptyHeader>
            <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} search={{}} className={buttonVariants({ size: "sm" })}>
              Go to Stories
            </Link>
          </Empty>
        ) : null}
      </aside>

      {/* Center pane: T3 Code-style open canvas + docked composer */}
      <div className="min-w-0">
        {thread ? (
          <div className="flex h-[calc(100dvh-11.5rem)] min-h-[600px] flex-col overflow-hidden rounded-lg border bg-background">
            {/* Compact top bar */}
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card/60 px-4 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-sm font-semibold tracking-tight text-foreground">{thread.title}</h2>
                  {renderThreadStatus(thread.status, Boolean(view?.busy), true)}
                  {thread.activeModel ? (
                    <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[.65rem]">
                      {thread.activeProvider ? `${thread.activeProvider}/${thread.activeModel}` : thread.activeModel}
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
                  Diff{diff?.changedFiles.length ? ` (${diff.changedFiles.length})` : ""}
                </Button>
                {canEdit && thread.status === "active" ? (
                  <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" disabled={pushPr.isPending} onClick={() => pushPr.mutate()}>
                    {pushPr.isPending ? <Spinner data-icon="inline-start" /> : <GitPullRequestIcon data-icon="inline-start" />}
                    {pushPr.isPending ? "Pushing..." : thread.pullRequestNumber ? "Push to PR" : "Push PR"}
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
                {canEdit && thread.status === "active" && thread.pullRequestNumber ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      disabled={reviewPr.isPending}
                      onClick={() => {
                        if (latestPrReview) {
                          setSheetTab("review");
                          setDiffOpen(true);
                        } else {
                          reviewPr.mutate();
                        }
                      }}
                    >
                      {reviewPr.isPending ? <Spinner data-icon="inline-start" /> : null}
                      {reviewPr.isPending
                        ? "Reviewing..."
                        : latestPrReview
                          ? openReviewFindings > 0 ? `Review (${openReviewFindings} open)` : "Review passed"
                          : "Review PR"}
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      disabled={mergePr.isPending}
                      onClick={() => mergePr.mutate(thread.pullRequestNumber!)}
                    >
                      {mergePr.isPending ? <Spinner data-icon="inline-start" /> : <GitMergeIcon data-icon="inline-start" />}
                      {mergePr.isPending ? "Merging..." : "Merge PR and update story"}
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
                      <AlertTitle>Run ended: {view.runFailure.reason}</AlertTitle>
                      {view.runFailure.detail ? <AlertDescription>{view.runFailure.detail}</AlertDescription> : null}
                    </Alert>
                  ) : null}
                </div>
              ) : null}

              {detailQuery.data?.commands && detailQuery.data.commands.length > 0 ? (
                <div className="flex shrink-0 flex-col gap-2 border-b bg-muted/20 px-4 py-2.5">
                  {detailQuery.data.commands.map((cmd) => (
                    <div key={cmd.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs">
                      <div className="flex min-w-0 items-center gap-2">
                        <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <code className="truncate font-mono text-foreground">
                          {[cmd.request.command.executable, ...cmd.request.command.arguments].join(" ")}
                        </code>
                        <Badge variant={cmd.status === "waiting_for_approval" ? "default" : cmd.status === "failed" || cmd.status === "policy_denied" || cmd.status === "review_denied" ? "destructive" : "secondary"} className="capitalize">
                          {cmd.status.replaceAll("_", " ")}
                        </Badge>
                      </div>
                      <Link
                        to="/workspaces/$workspaceId/sessions/$sessionId"
                        params={{ workspaceId, sessionId: cmd.request.analysisSessionId }}
                        className={buttonVariants({ size: "sm", variant: cmd.status === "waiting_for_approval" ? "default" : "outline" })}
                      >
                        {cmd.status === "waiting_for_approval" ? "Review & approve" : "View receipt"}
                      </Link>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="min-h-0 flex-1">
                <MessageScrollerProvider autoScroll>
                  <MessageScroller>
                    <MessageScrollerViewport className="px-4 py-5">
                      <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-5 pb-6">
                        {groupedTurns.map((turn) => {
                          if (turn.kind === "user") {
                            return (
                              <MessageScrollerItem key={turn.item.id} messageId={turn.item.id} scrollAnchor>
                                <Message align="end">
                                  <MessageContent className="max-w-[85%]">
                                    <Bubble variant="secondary" align="end" className="rounded-2xl px-4 py-2.5 text-sm">
                                      <BubbleContent>
                                        <FormattedMessage text={turn.item.text} />
                                      </BubbleContent>
                                    </Bubble>
                                  </MessageContent>
                                </Message>
                              </MessageScrollerItem>
                            );
                          }

                          if (turn.kind === "trace") {
                            const hasRealError = turn.steps.some((step) => step.isError && !step.isMissingFile);
                            const renderTraceStep = (step: PairedToolStep) => {
                              const showErrorStyle = step.isError && !step.isMissingFile;
                              const Icon = step.toolName === "bash" || step.toolName === "request_command"
                                ? TerminalIcon
                                : step.toolName === "read"
                                  ? FileTextIcon
                                  : step.toolName === "write" || step.toolName === "edit"
                                    ? FilePenIcon
                                    : step.toolName === "subagent"
                                      ? BotIcon
                                      : WrenchIcon;
                              const cleanedResult = step.resultText !== undefined ? cleanToolOutput(step.resultText) || "(empty output)" : null;
                              const combinedOutput = [
                                step.argsText ? `$ ${step.toolName}\n${step.argsText}` : null,
                                cleanedResult,
                              ].filter(Boolean).join("\n\n---\n\n");
                              const isLongOutput = combinedOutput.length > 900 || combinedOutput.split("\n").length > 24;
                              if (isLongOutput) {
                                return (
                                  <Sheet key={step.id}>
                                    <SheetTrigger>
                                      <TraceLine status={showErrorStyle ? "error" : undefined} className={`text-xs ${step.isMissingFile ? "opacity-65" : ""}`}>
                                        <TraceIcon>
                                          {showErrorStyle ? <AlertCircleIcon /> : <Icon />}
                                        </TraceIcon>
                                        <TraceTitle>{step.label}</TraceTitle>
                                        <TraceIcon>
                                          <ChevronRightIcon />
                                        </TraceIcon>
                                      </TraceLine>
                                    </SheetTrigger>
                                    <SheetContent className="data-[side=right]:w-[90vw] data-[side=right]:sm:max-w-2xl">
                                      <SheetHeader>
                                        <SheetTitle className="font-mono text-sm">{step.label}</SheetTitle>
                                        <SheetDescription>
                                          {combinedOutput.split("\n").length} lines · {step.toolName}
                                        </SheetDescription>
                                      </SheetHeader>
                                      <CodeBlock size="sm" variant={showErrorStyle ? "destructive" : "default"} className="mx-4 mb-4 w-auto">
                                        <CodeBlockActions>
                                          <CodeBlockCopyButton value={cleanedResult ?? step.argsText ?? ""} />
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
                                <TraceCollapsible key={step.id}>
                                  <TraceCollapsibleTrigger>
                                    <TraceLine status={showErrorStyle ? "error" : undefined} className={`text-xs ${step.isMissingFile ? "opacity-65" : ""}`}>
                                      <TraceIcon>
                                        {showErrorStyle ? <AlertCircleIcon /> : <Icon />}
                                      </TraceIcon>
                                      <TraceTitle>{step.label}</TraceTitle>
                                    </TraceLine>
                                  </TraceCollapsibleTrigger>
                                  <TraceCollapsibleContent>
                                    <CodeBlock size="sm" variant={showErrorStyle ? "destructive" : "default"}>
                                      <CodeBlockActions>
                                        <CodeBlockCopyButton value={cleanedResult ?? step.argsText ?? ""} />
                                      </CodeBlockActions>
                                      <CodeBlockContent wrap className="max-h-64">{combinedOutput || "(no details)"}</CodeBlockContent>
                                    </CodeBlock>
                                  </TraceCollapsibleContent>
                                </TraceCollapsible>
                              );
                            };

                            return (
                              <MessageScrollerItem key={turn.id} messageId={turn.id}>
                                {turn.steps.length > 2 ? (
                                  <Trace className="gap-1.5 pl-1">
                                    <TraceCollapsible defaultOpen={hasRealError}>
                                      <TraceCollapsibleTrigger>
                                        <TraceLine status={hasRealError ? "error" : undefined} className="text-xs">
                                          <TraceIcon>
                                            {hasRealError ? <AlertCircleIcon /> : <WrenchIcon />}
                                          </TraceIcon>
                                          <TraceTitle>{summarizeTraceSteps(turn.steps)}</TraceTitle>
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
                              <MessageScrollerItem key={turn.item.id} messageId={turn.item.id}>
                                <Marker variant="separator">
                                  <MarkerContent>{turn.item.text.split("\n")[0]}</MarkerContent>
                                </Marker>
                              </MessageScrollerItem>
                            );
                          }

                          return (
                            <MessageScrollerItem key={turn.item.id} messageId={turn.item.id}>
                              <div className={assistantProse}>
                                <AssistantMarkdown>{turn.item.text}</AssistantMarkdown>
                              </div>
                            </MessageScrollerItem>
                          );
                        })}

                        {view?.activeTools.length ? (
                          <MessageScrollerItem messageId="active-tools">
                            <Trace className="gap-1.5 pl-1">
                              {view.activeTools.map((tool) => (
                                tool.output ? (
                                  <TraceCollapsible key={tool.id} defaultOpen>
                                    <TraceCollapsibleTrigger>
                                      <TraceLine status="running" className="text-xs">
                                        <TraceIcon><TerminalIcon /></TraceIcon>
                                        <TraceTitle>Running {tool.name}</TraceTitle>
                                        <TraceDescription>{tool.status}</TraceDescription>
                                      </TraceLine>
                                    </TraceCollapsibleTrigger>
                                    <TraceCollapsibleContent>
                                      <CodeBlock size="sm">
                                        <CodeBlockContent wrap>{tool.output}</CodeBlockContent>
                                      </CodeBlock>
                                    </TraceCollapsibleContent>
                                  </TraceCollapsible>
                                ) : (
                                  <TraceLine key={tool.id} status="running" className="text-xs">
                                    <TraceIcon><WrenchIcon /></TraceIcon>
                                    <TraceTitle>Running {tool.name}</TraceTitle>
                                    <TraceDescription>{tool.status}</TraceDescription>
                                  </TraceLine>
                                )
                              ))}
                            </Trace>
                          </MessageScrollerItem>
                        ) : null}

                        {view?.streamingText ? (
                          <MessageScrollerItem messageId="streaming-reply">
                            <div className={assistantProse}>
                              <AssistantMarkdown streaming>{view.streamingText}</AssistantMarkdown>
                            </div>
                          </MessageScrollerItem>
                        ) : view?.busy && view.activeTools.length === 0 ? (
                          <MessageScrollerItem messageId="thinking-marker">
                            <Marker className="pl-1">
                              <MarkerIcon><Spinner /></MarkerIcon>
                              <MarkerContent className="shimmer text-xs">Thinking…</MarkerContent>
                            </Marker>
                          </MessageScrollerItem>
                        ) : null}
                      </MessageScrollerContent>
                    </MessageScrollerViewport>
                    <MessageScrollerButton />
                  </MessageScroller>
                </MessageScrollerProvider>
              </div>

              {canEdit && thread.status === "active" ? (
                <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2.5 px-4 pb-4 pt-2">
                  {!view?.busy && !composer.trim() ? (
                    <AiPromptSuggestions
                      disabled={sendMessage.isPending}
                      suggestions={[
                        "Run tests and fix any failures",
                        "Review the current diff for edge cases",
                        "Summarize what changed so far",
                      ]}
                      onSelect={(prompt) => sendMessage.mutate({ content: prompt, mode: "follow-up" })}
                    />
                  ) : null}
                  <InputGroup className="rounded-xl bg-card shadow-xs">
                    <InputGroupTextarea
                      rows={2}
                      placeholder={view?.busy ? "Steer the agent or press Stop to interrupt..." : "Ask a follow-up or request changes in this worktree..."}
                      value={composer}
                      onChange={(e) => setComposer(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && composer.trim()) {
                          e.preventDefault();
                          sendMessage.mutate({ content: composer.trim(), mode: view?.busy ? "steer" : "follow-up" });
                        }
                      }}
                    />
                    <InputGroupAddon align="block-end" className="flex-wrap justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <WorkspaceModelPicker
                          workspaceId={workspaceId}
                          api={api}
                          value={selectedModel}
                          onChange={setSelectedModel}
                          variant="composer"
                          disabled={sendMessage.isPending}
                        />
                        <InputGroupText className="font-mono text-[.68rem]">
                          {view?.queuedInputs
                            ? `${view.queuedInputs} queued`
                            : view?.busy
                              ? composer.trim() ? "Enter to steer" : "Running"
                              : "Enter to send"}
                        </InputGroupText>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {view?.busy && composer.trim() ? (
                          <InputGroupButton
                            variant="ghost"
                            size="sm"
                            disabled={sendMessage.isPending}
                            onClick={() => sendMessage.mutate({ content: composer.trim(), mode: "follow-up" })}
                          >
                            Queue
                          </InputGroupButton>
                        ) : null}
                        {view?.busy && !composer.trim() ? (
                          <InputGroupButton
                            variant="destructive"
                            size="icon-sm"
                            className="rounded-full"
                            aria-label="Stop run"
                            disabled={abortRun.isPending}
                            onClick={() => abortRun.mutate()}
                          >
                            <SquareIcon className="size-3.5" />
                          </InputGroupButton>
                        ) : (
                          <InputGroupButton
                            variant="default"
                            size="icon-sm"
                            className="rounded-full"
                            aria-label={view?.busy ? "Steer agent" : "Send message"}
                            disabled={!composer.trim() || sendMessage.isPending}
                            onClick={() => sendMessage.mutate({ content: composer.trim(), mode: view?.busy ? "steer" : "follow-up" })}
                          >
                            {sendMessage.isPending ? <Spinner /> : <ArrowUpIcon className="size-4" />}
                          </InputGroupButton>
                        )}
                      </div>
                    </InputGroupAddon>
                  </InputGroup>
                  {sendMessage.isError ? (
                    <p className="text-xs text-destructive">{sendMessage.error.message}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : activeAnalysisId && analysisDetailQuery.data ? (() => {
          const s = analysisDetailQuery.data.session;
          const findings = analysisDetailQuery.data.findings;
          const { headline, details } = splitInstruction(s.instruction);
          return (
            <Card className="flex h-[700px] flex-col">
              <CardHeader className="shrink-0 border-b pb-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant="outline">Analysis session</Badge>
                  <span className="font-mono">{s.executionProvenance.model}</span>
                </div>
                <CardTitle className="text-lg font-semibold tracking-tight">{headline}</CardTitle>
                <CardAction className="flex flex-wrap items-center gap-2">
                  <Badge variant={s.status === "failed" ? "destructive" : "secondary"} className="capitalize">
                    {s.status.replaceAll("_", " ")}
                  </Badge>
                  {canEdit ? (
                    <Button
                      size="sm"
                      disabled={continueAnalysis.isPending}
                      onClick={() => continueAnalysis.mutate({ sessionId: s.id })}
                    >
                      {continueAnalysis.isPending ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                      {continueAnalysis.isPending ? "Starting worktree..." : "Continue in worktree"}
                    </Button>
                  ) : null}
                </CardAction>
              </CardHeader>
              <CardContent className="flex min-h-0 flex-1 flex-col gap-3 pt-4">
                <div className="min-h-0 flex-1">
                  <MessageScrollerProvider autoScroll>
                    <MessageScroller>
                      <MessageScrollerViewport className="pr-2">
                        <MessageScrollerContent className="gap-4 pb-4">
                          <MessageScrollerItem messageId={`${s.id}-prompt`} scrollAnchor>
                            <Message align="end">
                              <MessageContent>
                                <MessageHeader>Prompt</MessageHeader>
                                <Bubble variant="default" align="end">
                                  <BubbleContent>
                                    <FormattedMessage text={details ? `${headline}\n${details}` : headline} />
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

                {canEdit ? (
                  <div className="shrink-0">
                    <InputGroup>
                      <InputGroupTextarea
                        rows={3}
                        placeholder="Continue this analysis session directly in an interactive git worktree..."
                        value={composer}
                        onChange={(e) => setComposer(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && composer.trim()) {
                            e.preventDefault();
                            continueAnalysis.mutate({ sessionId: s.id, prompt: composer.trim() });
                          }
                        }}
                      />
                      <InputGroupAddon align="block-end" className="justify-between">
                        <InputGroupText className="font-mono text-[.68rem]">
                          Spawns a git worktree carrying forward this session&apos;s findings
                        </InputGroupText>
                        <InputGroupButton
                          variant="default"
                          size="sm"
                          disabled={continueAnalysis.isPending}
                          onClick={() => continueAnalysis.mutate({ sessionId: s.id, prompt: composer.trim() || undefined })}
                        >
                          {continueAnalysis.isPending ? <Spinner data-icon="inline-start" /> : <ArrowUpIcon data-icon="inline-start" />}
                          {continueAnalysis.isPending ? "Continuing..." : "Continue in worktree"}
                        </InputGroupButton>
                      </InputGroupAddon>
                    </InputGroup>
                    {continueAnalysis.isError ? (
                      <p className="mt-1.5 text-xs text-destructive">{continueAnalysis.error.message}</p>
                    ) : null}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          );
        })() : (
          <Empty className="border py-20">
            <EmptyHeader>
              <EmptyTitle>Workbench</EmptyTitle>
              <EmptyDescription>
                Start a thread in an isolated git worktree to watch the agent read, edit, and run commands live. Steer mid-run, review the diff, push a PR, and merge code with the story.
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
              <div className="mr-8 flex shrink-0 items-center gap-2">
                {thread.pullRequestNumber ? (
                  <Tabs value={sheetTab} onValueChange={(v) => setSheetTab(v as "diff" | "review")}>
                    <TabsList className="h-7">
                      <TabsTrigger value="diff" className="h-6 px-2.5 text-xs">Diff</TabsTrigger>
                      <TabsTrigger value="review" className="h-6 px-2.5 text-xs">
                        Code review{latestPrReview ? ` (${openReviewFindings})` : ""}
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>
                ) : null}
                {sheetTab === "diff" ? (
                  <>
                    <Button size="sm" variant="outline" aria-label="Side-by-side diff" aria-pressed={split} onClick={() => setSplit(!split)}>{split ? "Split" : "Unified"}</Button>
                    {selectedDiffFile ? (
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setSelectedDiffFile(null)}>
                        All files
                      </Button>
                    ) : null}
                    {activeId ? (
                      <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={() => void detailQuery.refetch()}>
                        <RefreshCwIcon data-icon="inline-start" />
                        Refresh
                      </Button>
                    ) : null}
                  </>
                ) : canEdit && thread.pullRequestNumber ? (
                  <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" disabled={reviewPr.isPending} onClick={() => reviewPr.mutate()}>
                    {reviewPr.isPending ? <Spinner data-icon="inline-start" /> : null}
                    {reviewPr.isPending ? "Reviewing..." : latestPrReview ? "Re-run review" : "Run review"}
                  </Button>
                ) : null}
              </div>
            </SheetHeader>
            {sheetTab === "review" && thread.pullRequestNumber ? (
              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
                {reviewPr.isError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Code review failed</AlertTitle>
                    <AlertDescription>{reviewPr.error.message}</AlertDescription>
                  </Alert>
                ) : null}
                {latestPrReview ? (
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-4">
                      <div className="flex flex-col gap-1">
                        <p className="text-sm font-semibold">{latestPrReview.mergeAdvice}</p>
                        <p className="text-xs leading-relaxed text-muted-foreground">{latestPrReview.summary}</p>
                      </div>
                      <Badge variant={openReviewFindings > 0 ? "destructive" : "secondary"}>
                        {openReviewFindings > 0 ? `${openReviewFindings} open` : "No open findings"}
                      </Badge>
                    </div>
                    {latestPrReview.findings.length > 0 ? (
                      <div className="flex flex-col gap-2.5">
                        {latestPrReview.findings.map((finding) => (
                          <div key={finding.id} className="flex flex-col gap-2 rounded-lg border bg-card p-3.5 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant={finding.severity === "critical" || finding.severity === "high" ? "destructive" : "outline"} className="capitalize">
                                  {finding.severity}
                                </Badge>
                                <span className="font-semibold text-foreground">{finding.title}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Badge variant="outline" className="capitalize">{finding.decision}</Badge>
                                {canEdit && finding.decision === "open" ? (
                                  <>
                                    <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={decideReviewFinding.isPending} onClick={() => decideReviewFinding.mutate({ findingId: finding.id, decision: "fixed" })}>
                                      Mark fixed
                                    </Button>
                                    <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={decideReviewFinding.isPending} onClick={() => decideReviewFinding.mutate({ findingId: finding.id, decision: "dismissed" })}>
                                      Dismiss
                                    </Button>
                                  </>
                                ) : null}
                              </div>
                            </div>
                            <code className="font-mono text-[.7rem] text-muted-foreground">
                              {finding.filePath}:{finding.startLine}{finding.endLine !== finding.startLine ? `-${finding.endLine}` : ""}
                            </code>
                            <p className="leading-relaxed text-muted-foreground">{finding.body}</p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">No findings reported in this review.</p>
                    )}
                  </div>
                ) : (
                  <Empty className="border py-12">
                    <EmptyHeader>
                      <EmptyTitle>No code review on PR #{thread.pullRequestNumber} yet</EmptyTitle>
                      <EmptyDescription>Run an AI code review to check this pull request before merging.</EmptyDescription>
                    </EmptyHeader>
                    {canEdit ? (
                      <Button size="sm" disabled={reviewPr.isPending} onClick={() => reviewPr.mutate()}>
                        {reviewPr.isPending ? "Reviewing..." : "Run code review"}
                      </Button>
                    ) : null}
                  </Empty>
                )}
              </div>
            ) : (
              <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[210px_minmax(0,1fr)]">
                <div className="overflow-y-auto border-b p-3 md:border-r md:border-b-0">
                  {diff?.changedFiles.length ? (
                    <ChangedFilesTree
                      files={diff.changedFiles}
                      selectedPath={selectedDiffFile}
                      onSelect={setSelectedDiffFile}
                    />
                  ) : (
                    <p className="px-2 py-4 text-xs text-muted-foreground">No file edits yet.</p>
                  )}
                </div>
                <div className="min-w-0 overflow-y-auto p-4">
                  {diff?.diff ? (
                    <UnifiedDiffViewer split={split} diff={diff.diff} selectedFile={selectedDiffFile} />
                  ) : (
                    <p className="py-12 text-center text-xs text-muted-foreground">No diff recorded yet.</p>
                  )}
                </div>
              </div>
            )}
          </SheetContent>
        </Sheet>
      ) : null}
    </div>
  );
}
