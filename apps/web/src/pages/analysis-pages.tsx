import * as concord from "@/api/generated/concord";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AiUsagePanel } from "./ai-usage";
import { Link, useNavigate } from "@tanstack/react-router";
import type {
  AnalysisSession,
  AnalysisSessionEvent,
  AnalysisSessionFinding,
  Capability,
  Session,
} from "@concord/contracts";
import { ArrowLeftIcon, BookOpenIcon, PlayIcon } from "lucide-react";
import { AiSourcesTrace } from "@/components/ai-elements";
import { RichCombobox, type RichComboboxOption } from "@/components/rich-combobox";
import { RelativeTime } from "@/components/relative-time";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { CommandReceiptCard } from "@/command-receipts";
import { FormattedMessage, splitInstruction } from "@/formatted-message";
import { artifactNavigationSearch } from "@/lib/artifact-navigation";
import {
  ErrorAlert,
  eyebrow,
  ledgerCount,
  ledgerHead,
  PageHeading,
  pagePad,
  pageTitle,
  pin,
  RequestErrorAlert,
  sectionTitle,
  sessionOptions,
  useWorkspace,
  WorkspaceShell,
} from "@/lib/page-primitives";


const analysisStatusVariant = (status: AnalysisSession["status"]) =>
  status === "failed" ? ("destructive" as const) : status === "completed" ? ("default" as const) : ("outline" as const);
const analysisStatusLabel = (status: AnalysisSession["status"]) =>
  status[0]!.toUpperCase() + status.slice(1).replaceAll("_", " ");

function TimelineRevision({ time, title, description, code, muted = false }: { time: React.ReactNode; title: string; description: string; code?: string; muted?: boolean }) {
  return (
    <article className={`group/revision grid grid-cols-[4.5rem_1fr] sm:grid-cols-[5.5rem_1fr] ${muted ? "text-muted-foreground" : ""}`}>
      <span className="pt-1 text-sm text-muted-foreground">{time}</span>
      <div className="relative border-l pb-9 pl-6 group-last/revision:border-l-transparent group-last/revision:pb-0 sm:pl-8">
        <span aria-hidden className={`absolute top-2 -left-[5px] size-[9px] rounded-full ring-4 ring-background ${muted ? "border border-input bg-background" : "bg-primary"}`} />
        <h3 className="text-[1.0625rem] leading-7 font-semibold">{title}</h3>
        <FormattedMessage text={description} className="mt-1 max-w-[68ch] text-sm text-muted-foreground" />
        {code ? <p className="mt-2 text-xs text-muted-foreground tabular-nums">{code}</p> : null}
      </div>
    </article>
  );
}

function deriveTaskReference(instruction: string): string {
  const slug = instruction
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug ? `task-${slug}` : `task-${crypto.randomUUID().slice(0, 8)}`;
}

export function SessionsPage({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate();
  const { data: workspace } = useWorkspace(workspaceId);
  const client = useQueryClient();
  const [selectedCapabilities, setSelectedCapabilities] = useState<Capability[]>([]);
  const [originKind, setOriginKind] = useState<"task" | "artifact">("task");
  const [selectedArtifactId, setSelectedArtifactId] = useState<string>("");
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [agentProfileId, setAgentProfileId] = useState<string>("");
  const [showWorkbenchCommands, setShowWorkbenchCommands] = useState(false);
  const optionalCapabilities = workspace?.capabilities.filter((capability) => capability !== "core") ?? [];
  useEffect(() => setSelectedCapabilities(optionalCapabilities), [workspaceId, workspace?.capabilities]);
  const canStart = workspace?.actions.includes("engineering.use") ?? false;
  const sessionsKey = concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsQueryKey(workspaceId);
  const sessions = concord.useGetApiWorkspacesWorkspaceIdAnalysisSessions(workspaceId);
  const agentProfiles = concord.useGetApiWorkspacesWorkspaceIdAgents(workspaceId);
  const artifactsQuery = concord.useGetApiWorkspacesWorkspaceIdArtifacts(workspaceId, undefined, {
    query: { enabled: canStart && originKind === "artifact", retry: false },
  });
  const enabledAgents = (agentProfiles.data ?? []).filter((a) => a.enabled);
  const artifactOptions: RichComboboxOption[] = (artifactsQuery.data?.artifacts ?? [])
    .filter((artifact): artifact is typeof artifact & { id: string } => Boolean(artifact.id))
    .map((artifact) => ({
      value: artifact.id,
      label: artifact.title ?? artifact.id,
      badge: artifact.type ?? undefined,
      subtitle: artifact.id,
      keywords: [artifact.id, artifact.title, artifact.path, artifact.type].filter(Boolean).join(" "),
    }));
  const start = concord.usePostApiWorkspacesWorkspaceIdAnalysisSessions({ mutation: {
    onSuccess: async ({ session }) => {
      await client.invalidateQueries({ queryKey: sessionsKey });
      await navigate({ to: "/workspaces/$workspaceId/sessions/$sessionId", params: { workspaceId, sessionId: session.id } });
    },
  } });
  const allSessions = sessions.data?.sessions ?? [];
  const isWorkbenchCommandSession = (session: AnalysisSession) =>
    session.origin.kind === "task" && session.origin.taskId.startsWith("workbench:");
  const workbenchCommandCount = allSessions.filter(isWorkbenchCommandSession).length;
  const visibleSessions = showWorkbenchCommands
    ? allSessions
    : allSessions.filter((session) => !isWorkbenchCommandSession(session));
  return (
    <WorkspaceShell workspace={workspace} active="sessions">
      <section className={pagePad}>
        <PageHeading>Analysis sessions</PageHeading>
        {canStart ? (
          <Card className="mt-8 bg-card">
            <CardHeader>
              <CardTitle className="text-lg font-semibold tracking-tight">Start task analysis</CardTitle>
              <CardDescription>Analyze a task with an agent against a fixed snapshot of every source.</CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  const instruction = String(data.get("instruction")).trim();
                  if (originKind === "artifact") {
                    if (!selectedArtifactId) {
                      setReferenceError("Choose an indexed artifact to analyze.");
                      return;
                    }
                    setReferenceError(null);
                    start.mutate({
                      workspaceId,
                      data: {
                        origin: { kind: "artifact", artifactId: selectedArtifactId },
                        instruction,
                        capabilities: ["core", ...selectedCapabilities],
                        ...(agentProfileId ? { agentProfileId } : {}),
                      },
                    });
                    return;
                  }
                  setReferenceError(null);
                  const rawRef = String(data.get("originReference") ?? "").trim();
                  const taskId = rawRef || deriveTaskReference(instruction);
                  start.mutate({
                    workspaceId,
                    data: {
                      origin: { kind: "task", taskId },
                      instruction,
                      capabilities: ["core", ...selectedCapabilities],
                      ...(agentProfileId ? { agentProfileId } : {}),
                    },
                  });
                }}
              >
                <FieldGroup>
                  <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-[180px_minmax(0,1fr)]">
                    <Field>
                      <FieldLabel htmlFor="analysis-origin-kind">Origin type</FieldLabel>
                      <NativeSelect
                        id="analysis-origin-kind"
                        value={originKind}
                        onChange={(event) => {
                          setOriginKind(event.target.value as "task" | "artifact");
                          setReferenceError(null);
                        }}
                      >
                        <NativeSelectOption value="task">Task</NativeSelectOption>
                        <NativeSelectOption value="artifact">Artifact</NativeSelectOption>
                      </NativeSelect>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="analysis-origin-reference">
                        {originKind === "task" ? "Task reference (optional)" : "Artifact"}
                      </FieldLabel>
                      {originKind === "task" ? (
                        <Input
                          id="analysis-origin-reference"
                          name="originReference"
                          placeholder="Optional — e.g. task-13 or JIRA-42"
                          maxLength={255}
                        />
                      ) : (
                        <RichCombobox
                          id="analysis-origin-reference"
                          value={selectedArtifactId}
                          onValueChange={(value) => {
                            setSelectedArtifactId(value);
                            setReferenceError(null);
                          }}
                          options={artifactOptions}
                          compact
                          popupLabel="Choose an artifact"
                          searchLabel="Search artifacts"
                          listLabel="Workspace artifacts"
                          placeholder={artifactsQuery.isPending ? "Loading artifacts…" : "Choose an indexed artifact…"}
                          searchPlaceholder="Search by title, ID, or path…"
                          emptyText="No indexed artifacts found."
                          aria-invalid={Boolean(referenceError)}
                          className="w-full"
                        />
                      )}
                      {referenceError ? <p role="alert" className="text-xs text-destructive">{referenceError}</p> : null}
                    </Field>
                  </FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="analysis-agent-profile">Agent profile</FieldLabel>
                    <RichCombobox
                      id="analysis-agent-profile"
                      value={agentProfileId}
                      onValueChange={setAgentProfileId}
                      options={[
                        {
                          value: "",
                          label: "Deterministic demo analyst",
                          badge: "Built-in",
                        },
                        ...enabledAgents.map((agent): RichComboboxOption => ({
                          value: agent.id,
                          label: agent.name,
                          badge: agent.scope === "workspace_bot" ? "Workspace bot" : "Personal",
                          subtitle: `${agent.provider}/${agent.model}`,
                          keywords: [agent.provider, agent.model, agent.scope].filter(Boolean).join(" "),
                        })),
                      ]}
                      popupLabel="Choose an agent profile"
                      searchLabel="Search agent profiles"
                      listLabel="Agent profiles"
                      placeholder="Deterministic demo analyst (built-in)"
                      searchPlaceholder="Search by name, scope, or model…"
                      emptyText="No matching agent profiles."
                      className="w-full"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="analysis-instruction">Instruction</FieldLabel>
                    <Textarea
                      id="analysis-instruction"
                      name="instruction"
                      rows={6}
                      className="min-h-32"
                      placeholder="Describe what to investigate or validate against the pinned sources"
                      required
                      maxLength={20_000}
                    />
                  </Field>
                  <FieldSet className="border p-4">
                    <FieldLegend>Enabled capabilities</FieldLegend>
                    <FieldGroup className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <Field orientation="horizontal" data-disabled>
                        <Checkbox id="analysis-capability-core" checked disabled />
                        <FieldLabel htmlFor="analysis-capability-core">Core</FieldLabel>
                      </Field>
                      {optionalCapabilities.map((capability) => (
                        <Field orientation="horizontal" key={capability}>
                          <Checkbox
                            id={`analysis-capability-${capability}`}
                            checked={selectedCapabilities.includes(capability)}
                            onCheckedChange={(checked) =>
                              setSelectedCapabilities((current) => (checked ? [...current, capability] : current.filter((item) => item !== capability)))
                            }
                          />
                          <FieldLabel className="capitalize" htmlFor={`analysis-capability-${capability}`}>{capability}</FieldLabel>
                        </Field>
                      ))}
                    </FieldGroup>
                  </FieldSet>
                  {start.isError ? <RequestErrorAlert error={start.error} /> : null}
                  <Button className="w-fit" type="submit" disabled={start.isPending}>{start.isPending ? "Starting..." : "Start analysis"}</Button>
                </FieldGroup>
              </form>
            </CardContent>
          </Card>
        ) : null}
        {sessions.isError ? <div className="mt-6"><RequestErrorAlert error={sessions.error} /></div> : null}
        <section className="mt-12" aria-labelledby="session-ledger-heading">
          <div className={ledgerHead}>
            <h2 id="session-ledger-heading" className={sectionTitle}>Session ledger</h2>
            <div className="flex flex-wrap items-center gap-3">
              {workbenchCommandCount > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setShowWorkbenchCommands((v) => !v)}
                >
                  {showWorkbenchCommands
                    ? `Hide Workbench commands (${workbenchCommandCount})`
                    : `Show Workbench commands (${workbenchCommandCount})`}
                </Button>
              ) : null}
              <span className={ledgerCount}>{visibleSessions.length} recorded</span>
            </div>
          </div>
          {visibleSessions.map((session) => (
            <Link
              key={session.id}
              to="/workspaces/$workspaceId/sessions/$sessionId"
              params={{ workspaceId, sessionId: session.id }}
              className="grid min-w-0 grid-cols-1 gap-4 border-b px-2 py-5 no-underline hover:bg-card/60 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
            >
              <div className="min-w-0">
                <p className="text-sm text-muted-foreground capitalize">{session.origin.kind}</p>
                <h3 className="wrap-anywhere text-base font-semibold tracking-tight">{session.origin.kind === "task" ? session.origin.taskId : session.origin.artifactId}</h3>
                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{session.instruction}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                <Badge variant={analysisStatusVariant(session.status)}>{analysisStatusLabel(session.status)}</Badge>
                {session.stale ? <Badge variant="outline">Stale inputs</Badge> : null}
                <RelativeTime className="w-full font-mono text-[.67rem] text-muted-foreground sm:text-right" iso={session.createdAt} />
              </div>
            </Link>
          ))}
          {visibleSessions.length === 0 ? (
            <Empty className="rounded-none border-0 py-12">
              <EmptyHeader>
                <EmptyTitle className={sectionTitle}>No analysis sessions</EmptyTitle>
                <EmptyDescription>Start a task analysis to see results here.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}
        </section>
      </section>
    </WorkspaceShell>
  );
}

function SessionJobInspection({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
  const [open, setOpen] = useState(false);
  const inspection = concord.useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdDiagnostics(workspaceId, sessionId, { query: {
    enabled: open,
  } });
  return (
    <details className="mt-5" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Inspect job attempts</summary>
      {inspection.error && <RequestErrorAlert error={inspection.error} />}
      {open && inspection.isPending && <p role="status">Loading job attempts...</p>}
      {inspection.data && (
        <section aria-label="Job diagnostics" className="mt-4 grid gap-4 break-words">
          {inspection.data.attempts.map((attempt) => (
            <div key={attempt.operationId}>
              <h3>Attempt {attempt.attemptNumber}: {attempt.status}</h3>
              <dl>
                <ReceiptRow term="Job" value={attempt.jobId ?? "Not dispatched"} />
                <ReceiptRow term="Operation" value={attempt.operationId} />
                <ReceiptRow term="Checkpoint" value={attempt.checkpoint ? `${attempt.checkpoint.phase} (version ${attempt.checkpoint.version})` : "No checkpoint recorded"} />
                {attempt.checkpoint && <ReceiptRow term="Request hash" value={attempt.checkpoint.requestHash} />}
                {attempt.errorCode && <ReceiptRow term="Error" value={[attempt.errorCode, attempt.errorMessage].filter(Boolean).join(": ")} />}
              </dl>
            </div>
          ))}
          <div>
            <h3>Session audit events</h3>
            <ol>
              {inspection.data.audit.map((event, index) => (
                <li key={index} className="text-sm">
                  {event.at} · {event.action}: {event.outcome} · {event.actorId ?? "System"} · {event.requestId}
                  {event.attemptNumber && <p>Attempt {event.attemptNumber}</p>}
                  {event.reason && <p>Reason: {event.reason}</p>}
                </li>
              ))}
            </ol>
          </div>
        </section>
      )}
    </details>
  );
}

export function AnalysisSessionPage({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
  const navigate = useNavigate();
  const { data: workspace } = useWorkspace(workspaceId);
  const client = useQueryClient();
  const account = concord.useGetApiSession(sessionOptions);
  const detailKey = concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdQueryKey(workspaceId, sessionId);
  const [cancellationNote, setCancellationNote] = useState("");
  const [redriveReason, setRedriveReason] = useState("");
  useEffect(() => { setCancellationNote(""); setRedriveReason(""); }, [sessionId]);
  const detail = concord.useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId(workspaceId, sessionId, { query: {
    refetchInterval: (query) => {
      const status = query.state.data?.session.status;
      return status && ["queued", "running", "waiting_for_approval"].includes(status) ? 2_000 : false;
    },
  } });
  const [events, setEvents] = useState<AnalysisSessionEvent[]>([]);
  useEffect(() => setEvents([]), [sessionId]);
  useEffect(() => {
    if (!detail.data) return;
    setEvents((current) => mergeAnalysisEvents(current, detail.data.events));
  }, [detail.data]);
  useEffect(() => {
    if (!detail.isSuccess) return;
    const source = new EventSource(concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdEventsUrl(workspaceId, sessionId), { withCredentials: true });
    const receive = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as AnalysisSessionEvent;
      setEvents((current) => mergeAnalysisEvents(current, [event]));
      if (event.type === "lifecycle") void client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "ai-usage"] });
      void client.invalidateQueries({ queryKey: detailKey });
      void client.invalidateQueries({ queryKey: concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsQueryKey(workspaceId), exact: true });
    };
    for (const type of ["lifecycle", "progress", "conversation", "finding", "failure"]) source.addEventListener(type, receive as EventListener);
    source.onerror = () => { void concord.getApiSession().catch(() => { client.clear(); window.location.assign("/login"); }); };
    return () => source.close();
  }, [client, detail.isSuccess, sessionId, workspaceId]);
  const refreshSession = () => Promise.all([
    client.invalidateQueries({ queryKey: detailKey }),
    client.invalidateQueries({ queryKey: concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsQueryKey(workspaceId), exact: true }),
  ]);
  const cancel = concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCancel({ mutation: { onSuccess: refreshSession } });
  const retry = concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdRetry({ mutation: { onSuccess: refreshSession } });
  const transition = cancel.submittedAt > retry.submittedAt ? cancel : retry;
  const current = detail.data?.session;
  const restart = concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdRestart({ mutation: {
    onSuccess: ({ session }) => navigate({ to: "/workspaces/$workspaceId/sessions/$sessionId", params: { workspaceId, sessionId: session.id } }),
  } });
  const refreshDetail = () => client.invalidateQueries({ queryKey: detailKey });
  const approve = concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdApprove({ mutation: { onSettled: refreshDetail } });
  const deny = concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdDeny({ mutation: { onSettled: refreshDetail } });
  const origin = current?.origin.kind === "task" ? current.origin.taskId : current?.origin.artifactId;
  const originArtifactPath = current?.origin.kind === "artifact" && current.origin.artifactId.startsWith("story-")
    ? `context/product/stories/${current.origin.artifactId}.md`
    : null;
  const contextSource = current?.sources.find((s) => s.kind === "context" && s.availability === "available");
  const contextRevision = contextSource && contextSource.availability === "available" ? contextSource.revision : "";
  const parsedInstruction = current ? splitInstruction(current.instruction) : null;
  const findings = detail.data?.findings ?? [];
  const latestProgress = events.find((ev) => ev.type === "progress" || ev.type === "lifecycle");
  const isActive = Boolean(current && ["queued", "running", "waiting_for_approval"].includes(current.status));
  const continueInWorktree = concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdContinue({ mutation: {
    onSuccess: (res) => {
      void navigate({ to: "/workspaces/$workspaceId/workbench", params: { workspaceId }, search: { thread: res.id } as Record<string, string> });
    },
  } });

  return (
    <WorkspaceShell workspace={workspace} active="sessions" title={parsedInstruction?.headline ?? origin}>
      <section className={`${pagePad} max-w-6xl`}>
        <nav aria-label="Breadcrumb" className="mb-6 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Link to="/workspaces/$workspaceId/sessions" params={{ workspaceId }} className="inline-flex items-center gap-1 hover:text-foreground">
            <ArrowLeftIcon className="size-3.5" />
            All sessions
          </Link>
          {originArtifactPath ? (
            <>
              <span aria-hidden>/</span>
              <Link
                to="/workspaces/$workspaceId/artifact"
                params={{ workspaceId }}
                search={artifactNavigationSearch(originArtifactPath, contextRevision, { product: true })}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <BookOpenIcon className="size-3.5" />
                Open source story
              </Link>
            </>
          ) : null}
        </nav>

        {detail.isError ? <RequestErrorAlert error={detail.error} /> : null}
        {current ? (
          <div className="flex flex-col gap-6">
            <header className="flex flex-col gap-4 border-b pb-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2" role="status" aria-label="Analysis status">
                    <Badge variant={analysisStatusVariant(current.status)}>
                      {isActive ? <Spinner data-icon="inline-start" /> : null}
                      {analysisStatusLabel(current.status)}
                    </Badge>
                    <Badge variant="outline" className="font-mono text-xs">
                      {current.executionProvenance.provider}/{current.executionProvenance.model}
                    </Badge>
                    {current.attemptCount > 1 ? <Badge variant="secondary">Attempt {current.attemptCount}</Badge> : null}
                    {current.stale ? <Badge variant="destructive">Stale inputs</Badge> : null}
                  </div>
                  <h1 className={`${pageTitle} break-words`}>{parsedInstruction?.headline || origin}</h1>
                  {parsedInstruction?.details ? (
                    <FormattedMessage text={parsedInstruction.details} className="max-w-3xl text-sm leading-6 text-muted-foreground" />
                  ) : null}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {workspace?.actions.includes("engineering.use") && current.status === "completed" ? (
                    <Button size="sm" disabled={continueInWorktree.isPending} onClick={() => continueInWorktree.mutate({ workspaceId, sessionId, data: {} })}>
                      {continueInWorktree.isPending ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                      {continueInWorktree.isPending ? "Starting worktree..." : "Continue in worktree"}
                    </Button>
                  ) : null}
                  {workspace?.actions.includes("engineering.use") && isActive && !current.cancellation ? (
                    <div className="flex flex-wrap items-end gap-2">
                      <Field className="w-auto">
                        <FieldLabel htmlFor="analysis-cancellation-note">Cancellation reason (optional)</FieldLabel>
                        <Input id="analysis-cancellation-note" value={cancellationNote} maxLength={1000} onChange={(event) => setCancellationNote(event.target.value)} />
                      </Field>
                      <Button size="sm" variant="outline" disabled={transition.isPending} onClick={() => cancel.mutate({ workspaceId, sessionId, data: { reason: cancellationNote.trim() || undefined } })}>
                        Cancel analysis
                      </Button>
                    </div>
                  ) : null}
                  {account.data?.user.isAdministrator && workspace?.actions.includes("engineering.use") && current.status === "failed" && current.error?.code === "pi_durable_dispatch_unconfirmed" && (
                    <Button size="sm" disabled={restart.isPending} onClick={() => restart.mutate({ workspaceId, sessionId, data: {} })}>Start new session from recorded inputs</Button>
                  )}
                  {workspace?.actions.includes("engineering.use") && current.status === "failed" && current.error?.retryable ? (
                    <div className="flex flex-wrap items-end gap-2">
                      {account.data?.user.isAdministrator && (
                        <Field className="w-auto">
                          <FieldLabel htmlFor="analysis-redrive-reason">Redrive reason</FieldLabel>
                          <Input id="analysis-redrive-reason" value={redriveReason} required maxLength={1000} onChange={(event) => setRedriveReason(event.target.value)} />
                        </Field>
                      )}
                      <Button size="sm" disabled={!account.data || transition.isPending || (account.data.user.isAdministrator && !redriveReason.trim())} onClick={() => retry.mutate({ workspaceId, sessionId, data: account.data?.user.isAdministrator ? { reason: redriveReason.trim(), expectedAttemptNumber: current.attemptCount } : {} })}>
                        Retry analysis
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            </header>

            {transition.isError ? <RequestErrorAlert error={transition.error} /> : null}
            {restart.isError ? <RequestErrorAlert error={restart.error} /> : null}
            {continueInWorktree.isError ? <RequestErrorAlert error={continueInWorktree.error} /> : null}
            {current.stale ? (
              <Alert role="status">
                <AlertTitle>Pinned inputs are stale</AlertTitle>
                <AlertDescription>Sources have changed since this ran. Findings below refer to the pinned revisions in Pinned inputs.</AlertDescription>
              </Alert>
            ) : null}
            {current.cancellation ? (
              <Alert>
                <AlertTitle>Cancellation recorded</AlertTitle>
                <AlertDescription>{current.cancellation.reason ?? "No reason was provided."} Requested {new Date(current.cancellation.requestedAt).toLocaleString()}.</AlertDescription>
              </Alert>
            ) : null}
            {current.error ? (
              <Alert variant="destructive">
                <AlertTitle>{current.error.code}</AlertTitle>
                <AlertDescription>{current.error.message}{current.error.retryable ? " This failure can be retried." : " This failure is not retryable."}</AlertDescription>
              </Alert>
            ) : null}

            {detail.data?.commands.length ? (
              <section className="flex min-w-0 flex-col gap-4" aria-label="Command receipts">
                {detail.data.commands.map((receipt) => (
                  <CommandReceiptCard
                    key={receipt.id}
                    receipt={receipt}
                    userId={account.data?.user.id ?? ""}
                    canReview={Boolean(
                      account.data && (
                        workspace?.actions.includes("reviews.manage")
                        || (!receipt.requestedDestination && !receipt.requestedSecretName && account.data.user.id === receipt.requestedByUserId && workspace?.actions.includes("engineering.use"))
                      ),
                    )}
                    stale={current.stale}
                    cancelled={Boolean(current.cancellation)}
                    onReview={(commandId, action, note) => (action === "approve" ? approve : deny).mutateAsync({ workspaceId, sessionId, commandId, data: { note, expectedDigest: receipt.digest, expectedDestination: receipt.requestedDestination, expectedSecretName: receipt.requestedSecretName } })}
                    onAccessRequest={async (scope) => {
                      if ("destination" in scope) {
                        await concord.postApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdDestination(workspaceId, sessionId, receipt.id, { ...scope, expectedDigest: receipt.digest });
                      } else {
                        await concord.postApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCommandsCommandIdSecret(workspaceId, sessionId, receipt.id, { ...scope, expectedDigest: receipt.digest });
                      }
                      await client.invalidateQueries({ queryKey: detailKey });
                    }}
                  />
                ))}
              </section>
            ) : null}

            <Tabs defaultValue="findings" className="flex flex-col gap-5">
              <TabsList className="max-w-full overflow-x-auto">
                <TabsTrigger value="findings">
                  Findings
                  <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{findings.length}</Badge>
                </TabsTrigger>
                <TabsTrigger value="activity">
                  Activity
                  <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{events.length}</Badge>
                </TabsTrigger>
                <TabsTrigger value="inputs">
                  Pinned inputs
                  <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{current.sources.length}</Badge>
                </TabsTrigger>
                <TabsTrigger value="usage">Usage</TabsTrigger>
              </TabsList>

              <TabsContent value="usage">
                <AiUsagePanel workspaceId={workspaceId} runId={sessionId} active={isActive} />
              </TabsContent>

              <TabsContent value="findings" className="mt-0 flex flex-col gap-5">
                {isActive && findings.length === 0 ? (
                  <Card>
                    <CardContent className="flex items-start gap-3 py-6">
                      <Spinner className="mt-0.5 shrink-0" />
                      <div className="flex flex-col gap-1">
                        <p className="text-sm font-medium text-foreground">
                          {latestProgress && "message" in latestProgress ? latestProgress.message : "Analyzing pinned sources..."}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Findings will appear here automatically as they are recorded.
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ) : null}

                {findings.length > 0 ? (
                  <div className="flex min-w-0 flex-col gap-5">
                    {findings.map((finding) => (
                      <AnalysisFindingCard key={finding.id} workspaceId={workspaceId} session={current} finding={finding} />
                    ))}
                  </div>
                ) : !isActive ? (
                  <Empty className="border py-12">
                    <EmptyHeader>
                      <EmptyTitle>No findings recorded</EmptyTitle>
                      <EmptyDescription>This analysis finished without recording structured findings. Check the Activity tab for the full transcript.</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : null}
              </TabsContent>

              <TabsContent value="activity" className="mt-0">
                <Card>
                  <CardHeader className="border-b pb-4">
                    <CardTitle className="text-base font-semibold">Activity replay</CardTitle>
                    <CardDescription>Live lifecycle, progress, and conversation events for this analysis run.</CardDescription>
                  </CardHeader>
                  <CardContent className="pt-6">
                    <div className="max-w-4xl">
                      {events.map((event) => <AnalysisEventRevision event={event} key={event.id} />)}
                      {events.length === 0 ? <TimelineRevision time="Now" title="Loading replay" description="Loading events..." /> : null}
                      {account.data?.user.isAdministrator && <SessionJobInspection key={sessionId} workspaceId={workspaceId} sessionId={sessionId} />}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="inputs" className="mt-0 flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="font-mono">
                    {current.executionProvenance.agent} ({current.executionProvenance.provider}/{current.executionProvenance.model}) via {current.executionProvenance.adapter}
                  </span>
                  {origin ? <span className="font-mono">Origin: {origin}</span> : null}
                </div>
                <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-2">
                  {current.sources.map((source) => (
                    <Card key={source.kind} className="min-w-0">
                      <CardHeader>
                        <CardTitle className="text-base font-semibold tracking-tight capitalize">{source.kind}</CardTitle>
                        <CardAction>
                          <Badge variant={source.availability === "available" ? "default" : "outline"}>{source.availability}</Badge>
                        </CardAction>
                      </CardHeader>
                      <CardContent>
                        {source.availability === "available" ? (
                          <dl className="text-xs">
                            <ReceiptRow term="Pinned revision" value={source.revision} accent />
                            <ReceiptRow term="Snapshot" value={source.snapshotId} />
                            <ReceiptRow term="Connection" value={source.connectionId} />
                            <ReceiptRow term="Source generation" value={String(source.sourceGeneration)} />
                          </dl>
                        ) : (
                          <>
                            <p className="text-sm leading-6 text-muted-foreground">{source.reason}</p>
                            {source.revision ? (
                              <dl className="mt-4 text-xs">
                                <ReceiptRow term="Last known revision" value={source.revision} />
                                <ReceiptRow term="Connection" value={source.connectionId!} />
                                <ReceiptRow term="Source generation" value={String(source.sourceGeneration)} />
                              </dl>
                            ) : (
                              <p className="mt-4 font-mono text-xs text-muted-foreground">No source provenance was available.</p>
                            )}
                          </>
                        )}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </TabsContent>
            </Tabs>
          </div>
        ) : <p role="status" className="text-sm text-muted-foreground">Loading analysis receipt...</p>}
      </section>
    </WorkspaceShell>
  );
}

function mergeAnalysisEvents(current: AnalysisSessionEvent[], incoming: AnalysisSessionEvent[]) {
  const byId = new Map(current.map((event) => [event.id, event]));
  for (const event of incoming) byId.set(event.id, event);
  return [...byId.values()].toSorted((left, right) => right.sequence - left.sequence || right.id - left.id);
}

function ReceiptRow({ term, value, accent = false }: { term: string; value: string; accent?: boolean }) {
  return <div className="border-b py-3 last:border-b-0"><dt className="text-muted-foreground">{term}</dt><dd className="wrap-anywhere">{accent ? <span className={pin}>{value}</span> : <span className="font-mono">{value}</span>}</dd></div>;
}

function AnalysisEventRevision({ event }: { event: AnalysisSessionEvent }) {
  const title = event.type === "lifecycle" ? event.status : event.type === "conversation" ? `${event.role} message` : event.type === "finding" ? "Finding recorded" : event.type;
  const description = event.type === "finding" ? event.finding.title : event.message;
  return <TimelineRevision time={<RelativeTime iso={event.createdAt} />} title={title[0]!.toUpperCase() + title.slice(1)} description={description} code={`event ${event.id} · sequence ${event.sequence}${event.attemptNumber ? ` · attempt ${event.attemptNumber}` : ""}`} />;
}

export function AnalysisFindingCard({ workspaceId, session, finding }: { workspaceId: string; session: AnalysisSession; finding: AnalysisSessionFinding }) {
  const uncertaintyVariant = finding.uncertainty === "high" ? "destructive" : finding.uncertainty === "medium" ? "secondary" : "outline";
  return (
    <Card className="min-w-0 bg-card">
      <CardHeader className="border-b pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle className="text-base font-semibold tracking-tight leading-snug">{finding.title}</CardTitle>
          <div className="flex shrink-0 flex-wrap gap-1.5">
            <Badge variant="outline" className="capitalize">Coverage: {finding.evidenceCoverage.level}</Badge>
            <Badge variant={uncertaintyVariant} className="capitalize">Uncertainty: {finding.uncertainty}</Badge>
          </div>
        </div>
        <div className="pt-2">
          <FormattedMessage text={finding.summary} className="max-w-[76ch] text-sm leading-6 text-foreground/90" />
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5 pt-4">
        {finding.evidenceReferences.length > 0 ? (
          <section aria-label="Evidence references" className="flex flex-col gap-2">
            <AiSourcesTrace
              sources={finding.evidenceReferences}
              workspaceId={workspaceId}
              sessionId={session.id}
              codeAvailable={Boolean(session.sources.find((item) => item.kind === "code" && item.availability === "available"))}
              defaultOpen
            />
            {finding.evidenceCoverage.unavailableSources.map((source) => (
              <p key={source.source} className="text-xs text-muted-foreground">
                <strong className="capitalize">{source.source} unavailable:</strong> {source.reason}
              </p>
            ))}
          </section>
        ) : null}

        {finding.relationships.length > 0 ? (
          <section aria-label="Finding relationships" className="flex flex-col gap-2 border-t pt-4">
            <h4 className="text-xs font-semibold text-muted-foreground">Relationships</h4>
            <ul className="flex flex-wrap gap-2">
              {finding.relationships.map((relationship, index) => (
                <li key={`${relationship.source}-${relationship.target}-${index}`} className="flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 text-xs">
                  <Badge variant="outline" className="font-mono text-[.62rem]">{relationship.type}</Badge>
                  <span className="font-mono text-muted-foreground">{relationship.source}</span>
                  <span aria-hidden className="text-muted-foreground">→</span>
                  <span className="font-mono text-foreground">{relationship.target}</span>
                  <span className="text-muted-foreground">{relationship.provenance === "human_confirmed" ? "Human-confirmed" : "Agent-discovered"}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function AnalysisEvidencePage({
  workspaceId,
  sessionId,
  search,
}: {
  workspaceId: string;
  sessionId: string;
  search: { source: "context" | "code"; reference: string };
}) {
  const { data: workspace } = useWorkspace(workspaceId);
  const evidence = concord.useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdEvidence(workspaceId, sessionId, search, { query: {
    enabled: Boolean(search.reference),
  } });
  const title = evidence.data?.source === "context" ? evidence.data.metadata.title ?? evidence.data.metadata.path : evidence.data?.metadata.path;
  return (
    <WorkspaceShell workspace={workspace} active="sessions">
      <section className={pagePad}>
        <Link to="/workspaces/$workspaceId/sessions/$sessionId" params={{ workspaceId, sessionId }} className="mb-8 inline-block text-xs">← Analysis receipt</Link>
        {!search.reference ? <ErrorAlert message="This link has no target." /> : evidence.isError ? <RequestErrorAlert error={evidence.error} /> : null}
        {search.reference ? (
          evidence.data ? (
            <>
              <p className={`${eyebrow} mb-3`}>Pinned {evidence.data.source} evidence</p>
              <h1 className={`${pageTitle} wrap-anywhere pb-8`}>{title}</h1>
              <Separator />
              <dl className="my-8 grid min-w-0 grid-cols-1 gap-4 text-xs sm:grid-cols-2">
                <ReceiptRow term="Reference" value={evidence.data.reference} />
                <ReceiptRow term="Pinned revision" value={evidence.data.revision} accent />
              </dl>
              <pre className="max-w-full overflow-x-auto bg-secondary p-5 text-xs">
                <code aria-label="Pinned evidence content" className="block w-max min-w-full whitespace-pre font-mono">{evidence.data.content}</code>
              </pre>
            </>
          ) : evidence.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading pinned evidence...</p> : null
        ) : null}
      </section>
    </WorkspaceShell>
  );
}
