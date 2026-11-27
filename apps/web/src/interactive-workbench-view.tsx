import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormattedMessage } from "@/formatted-message";

type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export type InteractiveThreadSummary = {
  id: string;
  workspaceId: string;
  agentProfileId: string;
  title: string;
  storyArtifactId: string | null;
  storyPath: string | null;
  branch: string;
  baseBranch: string;
  pullRequestNumber: number | null;
  pullRequestUrl: string | null;
  status: "active" | "merged" | "archived";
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
};

function browserForgejoUrl(url: string): string {
  return url.replace("http://forgejo:3000", `http://${window.location.hostname || "localhost"}:3000`);
}

export function InteractiveWorkbenchPanel({
  workspaceId,
  initialThreadId,
  canEdit,
  api,
}: {
  workspaceId: string;
  initialThreadId?: string | null;
  canEdit: boolean;
  api: ApiFn;
}) {
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(initialThreadId ?? null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const [composer, setComposer] = useState("");
  const [liveView, setLiveView] = useState<InteractiveThreadView | null>(null);
  const [mergeNotice, setMergeNotice] = useState<string | null>(null);
  const [pushNotice, setPushNotice] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const threadsKey = ["workspaces", workspaceId, "workbench", "threads"] as const;
  const threadsQuery = useQuery({
    queryKey: threadsKey,
    queryFn: () => api<InteractiveThreadSummary[]>(`/api/workspaces/${workspaceId}/workbench/threads`),
    refetchInterval: 10_000,
  });

  const threads = threadsQuery.data ?? [];
  const activeId = selectedId ?? threads[0]?.id ?? null;

  const detailKey = ["workspaces", workspaceId, "workbench", "threads", activeId] as const;
  const detailQuery = useQuery({
    queryKey: detailKey,
    queryFn: () => api<ThreadDetailResponse>(`/api/workspaces/${workspaceId}/workbench/threads/${activeId}`),
    enabled: Boolean(activeId),
    refetchInterval: (q) => (q.state.data?.view.busy ? 3_000 : false),
  });

  useEffect(() => {
    if (initialThreadId) setSelectedId(initialThreadId);
  }, [initialThreadId]);

  useEffect(() => {
    setLiveView(null);
    setMergeNotice(null);
    setPushNotice(null);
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

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [view?.items.length, view?.streamingText.length]);

  const createThread = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/workspaces/${workspaceId}/workbench/threads`, {
      method: "POST",
      body: JSON.stringify({
        ...(newTitle.trim() ? { title: newTitle.trim() } : {}),
        prompt: newPrompt.trim(),
      }),
    }),
    onSuccess: async (res) => {
      setNewTitle("");
      setNewPrompt("");
      setShowNewForm(false);
      await client.invalidateQueries({ queryKey: threadsKey });
      setSelectedId(res.id);
    },
  });

  const sendMessage = useMutation({
    mutationFn: ({ content, mode }: { content: string; mode: "steer" | "follow-up" }) =>
      api(`/api/workspaces/${workspaceId}/workbench/threads/${activeId}/messages`, {
        method: "POST",
        body: JSON.stringify({ content, mode }),
      }),
    onSuccess: async () => {
      setComposer("");
      await client.invalidateQueries({ queryKey: detailKey });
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

  const pushPr = useMutation({
    mutationFn: () => api<{ committed: boolean; headSha: string; pullRequestNumber: number; pullRequestUrl: string }>(
      `/api/workspaces/${workspaceId}/workbench/threads/${activeId}/push-pr`,
      { method: "POST", body: JSON.stringify({}) },
    ),
    onSuccess: async (res) => {
      setPushNotice(`Pushed ${res.headSha.slice(0, 8)} to PR #${res.pullRequestNumber}.`);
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
    onSuccess: async (res) => {
      setMergeNotice(
        res.contextUpdated && res.updatedStoryPath
          ? `Merged PR #${res.pullRequestNumber} and updated ${res.updatedStoryPath} in tandem.`
          : `Merged PR #${res.pullRequestNumber} in Forgejo.`,
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: threadsKey }),
        client.invalidateQueries({ queryKey: detailKey }),
        client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "pull-requests"] }),
      ]);
    },
  });

  return (
    <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[260px_minmax(0,1fr)_340px]">
      {/* Left rail: interactive worktree threads */}
      <aside className="min-w-0 space-y-3" aria-label="Interactive threads">
        {canEdit ? (
          <Button className="w-full" size="sm" onClick={() => setShowNewForm((s) => !s)}>
            {showNewForm ? "Cancel" : "+ New coding thread"}
          </Button>
        ) : null}

        {showNewForm ? (
          <Card>
            <CardContent className="space-y-3 pt-4">
              <Input
                placeholder="Thread title (optional)"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <Textarea
                rows={4}
                placeholder="Describe what to build or change in an isolated git worktree..."
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
              />
              {createThread.isError ? (
                <p className="text-xs text-destructive">{createThread.error.message}</p>
              ) : null}
              <Button
                size="sm"
                className="w-full"
                disabled={!newPrompt.trim() || createThread.isPending}
                onClick={() => createThread.mutate()}
              >
                {createThread.isPending ? "Creating worktree & starting..." : "Start thread"}
              </Button>
            </CardContent>
          </Card>
        ) : null}

        <div className="space-y-2">
          {threads.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSelectedId(t.id)}
              className={`w-full rounded-sm border p-3 text-left transition-colors ${
                t.id === activeId ? "border-primary bg-card" : "border-border hover:bg-card/60"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <Badge variant={t.status === "merged" ? "outline" : "default"} className="capitalize">
                  {t.status}
                </Badge>
                {t.pullRequestNumber ? (
                  <span className="font-mono text-[.65rem] text-primary">PR #{t.pullRequestNumber}</span>
                ) : null}
              </div>
              <p className="mt-2 line-clamp-2 text-sm font-medium">{t.title}</p>
              <p className="mt-1 truncate font-mono text-[.65rem] text-muted-foreground">{t.branch}</p>
            </button>
          ))}
          {threads.length === 0 ? (
            <p className="rounded-sm border border-dashed p-4 text-xs text-muted-foreground">
              No interactive coding threads yet. Click <strong>+ New coding thread</strong> or open a story and click <strong>Open interactive implementation</strong>.
            </p>
          ) : null}
        </div>
      </aside>

      {/* Center pane: live streaming Pi Durable conversation + steering composer */}
      <div className="min-w-0">
        {thread ? (
          <Card className="flex min-h-[640px] flex-col">
            <CardHeader className="border-b pb-4">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{thread.branch}</code>
                <span>→</span>
                <code className="font-mono">{thread.baseBranch}</code>
                {thread.storyPath ? <span className="truncate font-mono">· {thread.storyPath}</span> : null}
              </div>
              <CardTitle className="font-heading text-2xl">{thread.title}</CardTitle>
              <CardAction className="flex flex-wrap items-center gap-2">
                <Badge variant={view?.busy ? "default" : "outline"}>
                  {view?.busy ? "Running..." : thread.status === "merged" ? "Merged" : "Idle"}
                </Badge>
                {view?.busy && canEdit ? (
                  <Button size="sm" variant="destructive" disabled={abortRun.isPending} onClick={() => abortRun.mutate()}>
                    Stop
                  </Button>
                ) : null}
                {canEdit && thread.status === "active" ? (
                  <Button size="sm" variant="outline" disabled={pushPr.isPending} onClick={() => pushPr.mutate()}>
                    {pushPr.isPending ? "Pushing..." : thread.pullRequestNumber ? "Push to PR" : "Commit & Push PR"}
                  </Button>
                ) : null}
                {thread.pullRequestUrl && thread.pullRequestNumber ? (
                  <a
                    href={browserForgejoUrl(thread.pullRequestUrl)}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs text-primary underline"
                  >
                    PR #{thread.pullRequestNumber} ↗
                  </a>
                ) : null}
                {canEdit && thread.status === "active" && thread.pullRequestNumber ? (
                  <Button
                    size="sm"
                    disabled={mergePr.isPending}
                    onClick={() => mergePr.mutate(thread.pullRequestNumber!)}
                  >
                    {mergePr.isPending ? "Merging..." : "Merge PR + Context"}
                  </Button>
                ) : null}
              </CardAction>
            </CardHeader>

            <CardContent className="flex flex-1 flex-col gap-4 pt-4">
              {pushNotice ? (
                <Alert><AlertTitle>Branch pushed</AlertTitle><AlertDescription>{pushNotice}</AlertDescription></Alert>
              ) : null}
              {mergeNotice ? (
                <Alert><AlertTitle>Merged in tandem</AlertTitle><AlertDescription>{mergeNotice}</AlertDescription></Alert>
              ) : null}
              {pushPr.isError ? (
                <Alert variant="destructive"><AlertTitle>Push failed</AlertTitle><AlertDescription>{pushPr.error.message}</AlertDescription></Alert>
              ) : null}
              {mergePr.isError ? (
                <Alert variant="destructive"><AlertTitle>Merge failed</AlertTitle><AlertDescription>{mergePr.error.message}</AlertDescription></Alert>
              ) : null}
              {view?.runFailure ? (
                <Alert variant="destructive">
                  <AlertTitle>Run ended: {view.runFailure.reason}</AlertTitle>
                  {view.runFailure.detail ? <AlertDescription>{view.runFailure.detail}</AlertDescription> : null}
                </Alert>
              ) : null}

              <div className="flex-1 space-y-3 overflow-y-auto pr-1" style={{ maxHeight: "540px" }}>
                {(view?.items ?? []).map((item) => {
                  if (item.kind === "user") {
                    return (
                      <div key={item.id} className="rounded-sm border border-primary/30 bg-primary/5 p-3 text-sm">
                        <p className="mb-1 font-mono text-[.65rem] uppercase text-primary">You</p>
                        <FormattedMessage text={item.text} />
                      </div>
                    );
                  }
                  if (item.kind === "tool_call") {
                    return (
                      <details key={item.id} className="rounded-sm border bg-muted/40 px-3 py-2 text-xs">
                        <summary className="cursor-pointer font-mono text-muted-foreground">
                          Tool call: <span className="font-semibold text-foreground">{item.toolName}</span>
                        </summary>
                        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[.7rem]">
                          {item.text}
                        </pre>
                      </details>
                    );
                  }
                  if (item.kind === "tool_result") {
                    return (
                      <details key={item.id} className={`rounded-sm border px-3 py-2 text-xs ${item.isError ? "border-destructive/50 bg-destructive/5" : "bg-background"}`}>
                        <summary className="cursor-pointer font-mono text-muted-foreground">
                          Tool result ({item.toolName}){item.isError ? " — error" : ""}
                        </summary>
                        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[.7rem]">
                          {item.text || "(empty output)"}
                        </pre>
                      </details>
                    );
                  }
                  return (
                    <div key={item.id} className="rounded-sm border bg-background p-3 text-sm">
                      <p className="mb-1 font-mono text-[.65rem] uppercase text-muted-foreground">Agent</p>
                      <FormattedMessage text={item.text} />
                    </div>
                  );
                })}

                {view?.activeTools.map((tool) => (
                  <div key={tool.id} className="rounded-sm border border-primary/40 bg-muted/40 p-3 text-xs">
                    <p className="font-mono font-medium text-primary">Running tool: {tool.name} ({tool.status})...</p>
                    {tool.output ? (
                      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[.7rem]">
                        {tool.output}
                      </pre>
                    ) : null}
                  </div>
                ))}

                {view?.streamingText ? (
                  <div className="rounded-sm border border-primary/40 bg-background p-3 text-sm">
                    <p className="mb-1 font-mono text-[.65rem] uppercase text-primary">Agent (streaming...)</p>
                    <FormattedMessage text={view.streamingText} />
                  </div>
                ) : view?.busy && (view.activeTools.length === 0) ? (
                  <p role="status" className="font-mono text-xs text-muted-foreground">Thinking...</p>
                ) : null}

                <div ref={bottomRef} />
              </div>

              {canEdit && thread.status === "active" ? (
                <div className="space-y-2 border-t pt-3">
                  <Textarea
                    rows={3}
                    placeholder={view?.busy ? "Steer the agent mid-run or queue a follow-up prompt..." : "Send a follow-up instruction to iterate on this worktree..."}
                    value={composer}
                    onChange={(e) => setComposer(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && composer.trim()) {
                        e.preventDefault();
                        sendMessage.mutate({ content: composer.trim(), mode: view?.busy ? "steer" : "follow-up" });
                      }
                    }}
                  />
                  {sendMessage.isError ? (
                    <p className="text-xs text-destructive">{sendMessage.error.message}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[.68rem] text-muted-foreground">
                      {view?.queuedInputs ? `${view.queuedInputs} queued` : "Enter to send · Shift+Enter for newline"}
                    </span>
                    <div className="flex gap-2">
                      {view?.busy ? (
                        <>
                          <Button
                            size="sm"
                            disabled={!composer.trim() || sendMessage.isPending}
                            onClick={() => sendMessage.mutate({ content: composer.trim(), mode: "steer" })}
                          >
                            Steer now
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!composer.trim() || sendMessage.isPending}
                            onClick={() => sendMessage.mutate({ content: composer.trim(), mode: "follow-up" })}
                          >
                            Queue follow-up
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          disabled={!composer.trim() || sendMessage.isPending}
                          onClick={() => sendMessage.mutate({ content: composer.trim(), mode: "follow-up" })}
                        >
                          {sendMessage.isPending ? "Sending..." : "Send"}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="font-heading text-2xl">Interactive coding workbench</CardTitle>
              <CardDescription>
                Start a thread in an isolated git worktree to watch the agent read, edit, and run commands live—steer it mid-run, inspect the diff, push a PR, and merge code + context in tandem.
              </CardDescription>
            </CardHeader>
          </Card>
        )}
      </div>

      {/* Right pane: live worktree diff */}
      <aside className="min-w-0 space-y-4" aria-label="Worktree diff">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="font-heading text-xl">
              Worktree diff ({diff?.changedFiles.length ?? 0})
            </CardTitle>
            <CardDescription>
              Live file changes inside this thread's isolated git worktree.
            </CardDescription>
            {activeId ? (
              <CardAction>
                <Button size="sm" variant="ghost" onClick={() => void detailQuery.refetch()}>
                  Refresh
                </Button>
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {diff?.changedFiles.length ? (
              <ul className="space-y-1 font-mono">
                {diff.changedFiles.map((f, idx) => (
                  <li key={idx} className="flex items-center gap-2 truncate">
                    <Badge variant="outline" className="w-7 justify-center px-1 text-[.6rem]">{f.status}</Badge>
                    <span className="truncate">{f.path}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">No file edits yet.</p>
            )}
            {diff?.diff ? (
              <pre className="max-h-[460px] overflow-auto rounded-sm border bg-background p-2.5 font-mono text-[.68rem] leading-relaxed">
                {diff.diff.split("\n").map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.startsWith("+") && !line.startsWith("+++")
                        ? "bg-emerald-500/10 text-emerald-400"
                        : line.startsWith("-") && !line.startsWith("---")
                          ? "bg-rose-500/10 text-rose-400"
                          : line.startsWith("@@") || line.startsWith("diff --git")
                            ? "font-semibold text-primary"
                            : "text-muted-foreground"
                    }
                  >
                    {line}
                  </div>
                ))}
              </pre>
            ) : null}
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}
