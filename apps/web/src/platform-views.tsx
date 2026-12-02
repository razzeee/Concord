import { toast } from "@/components/ui/toast";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { WorkspaceModelPicker, type SelectedModel } from "@/components/ai-elements";
import { lazy } from "react";
import { RelativeTime } from "@/components/relative-time";
import { DesignImpact, type MappedFeature } from "./design-impact.js";
import { SaveImpactDraft, type ImpactDraftContext } from "./save-impact-draft.js";
import { penpotReviewTarget, renderPromptTemplate, WORKSPACE_PROMPT_DEFAULTS, type PenpotReviewObject, type WorkspacePrompt, type WorkspacePromptKey } from "@concord/contracts";
const InteractiveWorkbenchPanel = lazy(() => import("@/interactive-workbench-view").then(m => ({ default: m.InteractiveWorkbenchPanel })));
import type {
  AgentProfile,
  AgentSkill,
  AgentSkillUseCase,
  Capability,
  CreateAgentProfile,
  CreateAgentSkill,
  CreatedMcpToken,
  DiscoveredAgentModels,
  FeatureReviewPreflight,
  QueuedDraftReview,
  RetainedDraftReview,
  RequirementImpact,
  ImplementStoryResponse,
  McpToken,
  PenpotSnapshotHistory,
  RevEngineFinding,
  RevEngineReview,
  Workspace,
} from "@concord/contracts";
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js";
import { Badge } from "./components/ui/badge.js";
import { Button, buttonVariants } from "./components/ui/button.js";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "./components/ui/card.js";
import { Checkbox } from "./components/ui/checkbox.js";
import { Field, FieldGroup, FieldLabel } from "./components/ui/field.js";
import { Input } from "./components/ui/input.js";
import { NativeSelect, NativeSelectOption } from "./components/ui/native-select.js";
import { Separator } from "./components/ui/separator.js";
import { Textarea } from "./components/ui/textarea.js";

type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

function impactEvidenceLinks(workspaceId: string, report: RequirementImpact) {
  const root = `${window.location.origin}/workspaces/${workspaceId}`;
  return {
    context: (path: string, revision: string) => `${root}/context-evidence?${new URLSearchParams({ connectionId: report.contextConnectionId, revision, path })}`,
    code: (ref: RequirementImpact["features"][number]["references"][number]) => report.codeSource
      ? `${root}/code/file?${new URLSearchParams({ connectionId: report.codeSource.connectionId, sourceGeneration: String(report.codeSource.sourceGeneration), path: ref.path, revision: ref.revision })}#L${ref.line}` : undefined,
  };
}

function Citation({ href, children }: { href: string; children: React.ReactNode }) {
  return <a className="break-all underline" href={href} target="_blank" rel="noreferrer">{children}</a>;
}

function requirementImpactMarkdown(report: RequirementImpact, links: ReturnType<typeof impactEvidenceLinks>) {
  const excerpt = (text: string) => text.split("\n").map(line => `    ${line}`).join("\n");
  const sections = [`## Changed meaning\n\n${report.change.explanation}`];
  for (const [label, version, passage] of [["Before", report.before, report.change.beforeExcerpt], ["After", report.after, report.change.afterExcerpt]] as const) {
    sections.push(`${label} evidence: ${version.path} @ ${version.revision}\n\n${passage ? excerpt(passage) : "No changed passage."}`);
    sections.push(`[Open ${label.toLowerCase()} evidence](${links.context(version.path, version.revision)})`);
    if (version.text.trim() !== passage) sections.push(`## Full ${label.toLowerCase()} revision\n\n${version.path} @ ${version.revision}\n\n${excerpt(version.text)}`);
  }
  for (const artifact of [...report.features, ...report.relatedArtifacts]) {
    sections.push(`### ${artifact.text}\n\n${artifact.path} @ ${artifact.revision}\n\n${artifact.edge.source} ${artifact.edge.relationship} ${artifact.edge.target}`);
    sections.push(`[Open cited artifact](${links.context(artifact.path, artifact.revision)}) · [Open recorded relationship](${links.context(artifact.edge.source, artifact.revision)})`);
    if ("references" in artifact) {
      for (const ref of artifact.references) {
        sections.push(`${ref.testFile ? "Test" : "Code"}: ${ref.path}:${ref.line}${ref.symbol ? ` · ${ref.symbol}` : ""} @ ${ref.revision}\n\n${excerpt(ref.text)}`);
        if (links.code(ref)) sections.push(`[Open cited line](${links.code(ref)})`);
      }
    }
  }
  for (const item of report.deletedArtifacts) {
    sections.push(`### Deleted: ${item.stableId} · ${item.path}\n\nPresent at ${item.before}; absent at ${item.after}.\n\nBefore: ${item.edge.source} ${item.edge.relationship} ${item.edge.target}`);
    sections.push(`[Inspect before](${links.context(item.path, item.before)}) · [Inspect after](${links.context(item.path, item.after)}) · [Open recorded relationship](${links.context(item.edge.source, item.before)})`);
  }
  sections.push(`## Coverage and uncertainty\n\nApplication revision: ${report.codeRevision ?? "unavailable"}\n\n${report.notes.join("\n\n")}`);
  return sections.join("\n\n");
}

export function RequirementImpactCard({ workspaceId, stableId, owners, workspace, api }: { workspaceId: string; stableId: string; owners: string[]; workspace: Workspace; api: ApiFn }) {
  const url = `/api/workspaces/${workspaceId}/requirements/${encodeURIComponent(stableId)}`;
  const revisions = useQuery({ queryKey: [url, "revisions"], queryFn: () => api<string[]>(`${url}/revisions`) });
  const [before, setBefore] = useState("");
  const [after, setAfter] = useState("");
  const report = useMutation({ mutationFn: () => api<RequirementImpact>(`${url}/impact`, { method: "POST", body: JSON.stringify({ before, after }) }) });
  const links = report.data && impactEvidenceLinks(workspaceId, report.data);
  return <Card><CardHeader><CardTitle>Requirement impact</CardTitle>
    <CardDescription>Compare two recorded versions and trace the relationships through features, decisions, plans and acceptance evidence.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      {revisions.isError ? <p role="alert">{revisions.error.message}</p> : revisions.isLoading ? <p>Loading revisions…</p>
        : (revisions.data?.length ?? 0) < 2 ? <p>Two indexed requirement revisions are needed for comparison.</p> : <>
          {(["Before", "After"] as const).map(label => <label className="block" key={label}>{label} revision
            <NativeSelect className="w-full" value={label === "Before" ? before : after} onChange={event => {
              report.reset();
              (label === "Before" ? setBefore : setAfter)(event.target.value);
            }}><NativeSelectOption value="">Select revision</NativeSelectOption>
              {revisions.data?.map(revision => <NativeSelectOption key={revision} value={revision}>{revision}</NativeSelectOption>)}</NativeSelect>
          </label>)}
          <Button type="button" disabled={!before || !after || before === after || report.isPending} onClick={() => report.mutate()}>Compare requirement revisions</Button>
        </>}
      {report.isError ? <p role="alert">{report.error.message}</p> : report.data && links && <section aria-label="Requirement impact report" className="space-y-4">
        <section aria-label="Changed meaning" className="space-y-2">
          <h3 className="font-semibold">Changed meaning</h3>
          <p>{report.data.change.explanation}</p>
          {(["Before", "After"] as const).map(label => {
            const version = label === "Before" ? report.data.before : report.data.after;
            const quote = label === "Before" ? report.data.change.beforeExcerpt : report.data.change.afterExcerpt;
            return <div role="group" aria-label={`${label} evidence`} key={label}>
              <p>{label} evidence: <Citation href={links.context(version.path, version.revision)}>{version.path} @ {version.revision}</Citation></p>
              {quote ? <blockquote className="whitespace-pre-wrap">{quote}</blockquote> : <p>No changed passage.</p>}
            </div>;
          })}
        </section>
        <details><summary>Full requirement revisions</summary>
        {(["before", "after"] as const).map(key => <div key={key}><h4 className="capitalize">{key}</h4>
          <code className="break-all">{report.data[key].path} @ {report.data[key].revision}</code>
          <pre className="whitespace-pre-wrap">{report.data[key].text}</pre></div>)}</details>
        <h3 className="font-semibold">Affected features and application references</h3>
        {report.data.features.map(feature => <div key={`${feature.path}:${feature.relationship}`} className="space-y-1">
          <p>{feature.text} · <Citation href={links.context(feature.path, feature.revision)}>{feature.path} @ {feature.revision}</Citation></p>
          <Citation href={links.context(feature.edge.source, feature.revision)}>{feature.edge.source} {feature.edge.relationship} {feature.edge.target}</Citation>
          {feature.references.map((ref, index) => <details key={index}><summary className="cursor-pointer break-all">{ref.testFile ? "Test" : "Code"}: {ref.path}:{ref.line}{ref.symbol && ` · ${ref.symbol}`} @ {ref.revision}</summary>
            <pre className="whitespace-pre-wrap">{ref.text}</pre>{links.code(ref) && <Citation href={links.code(ref)!}>Open {ref.path}:{ref.line}</Citation>}</details>)}
        </div>)}
        {report.data.relatedArtifacts.length > 0 && <h3 className="font-semibold">Decisions, plans and acceptance evidence</h3>}
        {report.data.relatedArtifacts.map(item => <div key={item.path} className="space-y-1">
          <p>{item.text} · <Citation href={links.context(item.path, item.revision)}>{item.path} @ {item.revision}</Citation></p>
          <Citation href={links.context(item.edge.source, item.revision)}>{item.edge.source} {item.edge.relationship} {item.edge.target}</Citation>
        </div>)}
        {report.data.deletedArtifacts.length > 0 && <h3 className="font-semibold">Deleted artifacts</h3>}
        {report.data.deletedArtifacts.map(item => <div key={item.path} className="space-y-1 break-all">
          <p>Deleted: {item.stableId} · {item.path}</p>
          <p><Citation href={links.context(item.path, item.before)}>Present at {item.before}</Citation>; <Citation href={links.context(item.path, item.after)}>absent at {item.after}</Citation>.</p>
          <p>Before: <Citation href={links.context(item.edge.source, item.before)}>{item.edge.source} {item.edge.relationship} {item.edge.target}</Citation></p>
        </div>)}
        <h3 className="font-semibold">Coverage and uncertainty</h3>
        {report.data.notes.map(note => <p key={note}>{note}</p>)}
        {workspace.actions.includes("delivery.use") && <SaveImpactDraft context={{ workspaceId, owners, capabilities: workspace.capabilities, api }}
          target={stableId} title={`Requirement impact: ${stableId}`} markdown={() => requirementImpactMarkdown(report.data, links)} />}
      </section>}
    </CardContent></Card>;
}

type WorkspacePullRequest = {
  number: number;
  title: string;
  body: string;
  state: string;
  headRef: string;
  headSha: string | null;
  baseRef: string;
  url: string;
  createdAt: string;
  updatedAt: string;
};

type WorkspacePullRequestList = {
  repositoryFullName: string | null;
  repositoryUrl: string | null;
  pullRequests: WorkspacePullRequest[];
};

function browserForgejoUrl(url: string): string {
  return url.replace("http://forgejo:3000", `http://${window.location.hostname || "localhost"}:3000`);
}

const eyebrow = "text-xs font-medium text-muted-foreground";
const pagePad = "min-w-0 px-5 py-6 sm:px-8 sm:py-7 pb-20";

function severityVariant(severity: RevEngineFinding["severity"]) {
  if (severity === "critical" || severity === "high") return "destructive" as const;
  if (severity === "medium") return "default" as const;
  return "outline" as const;
}


// ==================== 1. LIVE MULTI-SESSION AGENT WORKBENCH (ISSUE 28 + 29) ====================

export function AgentWorkbenchView({ workspace, workspaceId, api }: { workspace: Workspace | undefined; workspaceId: string; api: ApiFn }) {
  const initialThreadId = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("thread") : null;
  const initialSessionId = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("session") : null;

  return (
    <section className={pagePad}>
      <h1 className="sr-only">Workbench</h1>
      <div className="mb-3 flex items-center justify-end">
        <Link to="/workspaces/$workspaceId/agents" params={{ workspaceId }} className={buttonVariants({ size: "sm", variant: "ghost" })}>
          Configure agents
        </Link>
      </div>

      <InteractiveWorkbenchPanel
        workspaceId={workspaceId}
        initialThreadId={initialThreadId}
        initialSessionId={initialSessionId}
        canEdit={Boolean(workspace?.actions.includes("engineering.use"))}
        api={api}
      />
    </section>
  );
}


// ==================== 2. WORKSPACE BOT & USER-SPECIFIC AGENTS + MCP (ISSUE 26 + 27) ====================

export function WorkspaceAgentsView({ workspace, workspaceId, api }: { workspace: Workspace | undefined; workspaceId: string; api: ApiFn }) {
  const client = useQueryClient();
  const [scope, setScope] = useState<"workspace_bot" | "user_agent">("user_agent");
  const [mcpStatus, setMcpStatus] = useState<string | null>(null);
  const [newTokenSecret, setNewTokenSecret] = useState<string | null>(null);
  const [endpointUrl, setEndpointUrl] = useState("https://openrouter.ai/api/v1");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [providerInput, setProviderInput] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [discoveredModels, setDiscoveredModels] = useState<Array<{ id: string; name: string }>>([]);
  const [skillUseCases, setSkillUseCases] = useState<AgentSkillUseCase[]>(["po", "implementation", "review"]);
  const [skillMode, setSkillMode] = useState<"import" | "bulk" | "manual">("bulk");
  const [skillSyncMsg, setSkillSyncMsg] = useState<string | null>(null);
  const [bulkRef, setBulkRef] = useState("");
  const [bulkSubpath, setBulkSubpath] = useState("");
  const [bulkFilter, setBulkFilter] = useState("");
  const [discoveredRepo, setDiscoveredRepo] = useState<{
    source: string;
    ref: string;
    subpath: string;
    skills: Array<{ skillPath: string; slug: string; directory: string; alreadyImported: boolean }>;
  } | null>(null);
  const [selectedBulkPaths, setSelectedBulkPaths] = useState<string[]>([]);
  const [bulkResultMsg, setBulkResultMsg] = useState<string | null>(null);
  const agentsKey = ["workspaces", workspaceId, "agents"] as const;
  const mcpTokensKey = ["workspaces", workspaceId, "mcp", "tokens"] as const;
  const skillsKey = ["workspaces", workspaceId, "skills"] as const;
  const agentsQuery = useQuery({
    queryKey: agentsKey,
    queryFn: () => api<AgentProfile[]>(`/api/workspaces/${workspaceId}/agents`),
  });
  const skillsQuery = useQuery({
    queryKey: skillsKey,
    queryFn: () => api<AgentSkill[]>(`/api/workspaces/${workspaceId}/skills`),
  });
  const createSkill = useMutation({
    mutationFn: (input: CreateAgentSkill) => api<AgentSkill>(`/api/workspaces/${workspaceId}/skills`, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: skillsKey }); },
  });
  const importSkill = useMutation({
    mutationFn: (input: { reference: string; skillPath?: string; useCases: AgentSkillUseCase[] }) =>
      api<AgentSkill>(`/api/workspaces/${workspaceId}/skills/import`, { method: "POST", body: JSON.stringify({ ...input, enabled: true }) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: skillsKey }); },
  });
  const discoverSkills = useMutation({
    mutationFn: (input: { reference: string; subpath?: string }) =>
      api<{
        source: string;
        ref: string;
        subpath: string;
        skills: Array<{ skillPath: string; slug: string; directory: string; alreadyImported: boolean }>;
      }>(`/api/workspaces/${workspaceId}/skills/discover`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: (res) => {
      setDiscoveredRepo(res);
      setSelectedBulkPaths(res.skills.map((s) => s.skillPath));
      setBulkFilter("");
      setBulkResultMsg(null);
    },
  });
  const importSkillsBulk = useMutation({
    mutationFn: (input: { reference: string; subpath?: string; skillPaths?: string[]; useCases: AgentSkillUseCase[] }) =>
      api<{
        source: string;
        ref: string;
        total: number;
        created: number;
        updated: number;
        unchanged: number;
        failed: Array<{ skillPath: string; reason: string }>;
      }>(`/api/workspaces/${workspaceId}/skills/import-bulk`, {
        method: "POST",
        body: JSON.stringify({ ...input, enabled: true }),
      }),
    onSuccess: async (res) => {
      setBulkResultMsg(
        `Imported from ${res.source}: ${res.created} added, ${res.updated} updated, ${res.unchanged} unchanged${res.failed.length ? `, ${res.failed.length} failed` : ""}.`,
      );
      setDiscoveredRepo(null);
      setSelectedBulkPaths([]);
      await client.invalidateQueries({ queryKey: skillsKey });
    },
  });
  const refreshSkill = useMutation({
    mutationFn: (id: string) => api<{ updated: boolean; skill: AgentSkill }>(`/api/workspaces/${workspaceId}/skills/${id}/refresh`, { method: "POST", body: "{}" }),
    onSuccess: async (res) => {
      setSkillSyncMsg(res.updated ? `Updated "${res.skill.name}" to latest upstream hash.` : `"${res.skill.name}" is already up to date.`);
      await client.invalidateQueries({ queryKey: skillsKey });
    },
  });
  const syncSkillsLock = useMutation({
    mutationFn: () => api<{ created: number; updated: number; unchanged: number; failed: Array<{ name: string; reason: string }> }>(`/api/workspaces/${workspaceId}/skills/sync-lock`, {
      method: "POST",
      body: JSON.stringify({ useCases: skillUseCases }),
    }),
    onSuccess: async (res) => {
      setSkillSyncMsg(`Synced skills-lock.json: ${res.created} added, ${res.updated} updated, ${res.unchanged} unchanged${res.failed.length ? `, ${res.failed.length} failed` : ""}.`);
      await client.invalidateQueries({ queryKey: skillsKey });
    },
  });
  const downloadSkillsLock = async () => {
    const lock = await api<unknown>(`/api/workspaces/${workspaceId}/skills/lockfile`);
    const blob = new Blob([JSON.stringify(lock, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "skills-lock.json";
    a.click();
    URL.revokeObjectURL(url);
  };
  const toggleSkill = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api<AgentSkill>(`/api/workspaces/${workspaceId}/skills/${id}`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: skillsKey }); },
  });
  const deleteSkill = useMutation({
    mutationFn: (id: string) => api(`/api/workspaces/${workspaceId}/skills/${id}`, { method: "DELETE" }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: skillsKey }); },
  });
  const discoverModels = useMutation({
    mutationFn: () => api<DiscoveredAgentModels>(`/api/workspaces/${workspaceId}/agents/discover`, {
      method: "POST",
      body: JSON.stringify({
        baseUrl: endpointUrl.trim() || null,
        credential: apiKeyInput.trim() || null,
      }),
    }),
    onSuccess: (res) => {
      setProviderInput(res.provider);
      setEndpointUrl(res.baseUrl);
      setDiscoveredModels(res.models);
      if (res.models.length > 0 && !res.models.some((m) => m.id === modelInput)) {
        setModelInput(res.models[0]!.id);
      }
    },
  });
  const mcpTokensQuery = useQuery({
    queryKey: mcpTokensKey,
    queryFn: () => api<McpToken[]>(`/api/workspaces/${workspaceId}/mcp/tokens`),
  });
  const createMcpToken = useMutation({
    mutationFn: (name: string) => api<CreatedMcpToken>(`/api/workspaces/${workspaceId}/mcp/tokens`, { method: "POST", body: JSON.stringify({ name }) }),
    onSuccess: async (created) => {
      setNewTokenSecret(created.secret);
      await client.invalidateQueries({ queryKey: mcpTokensKey });
    },
  });
  const revokeMcpToken = useMutation({
    mutationFn: (tokenId: string) => api(`/api/workspaces/${workspaceId}/mcp/tokens/${tokenId}`, { method: "DELETE" }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: mcpTokensKey }); },
  });

  const createAgent = useMutation({
    mutationFn: (input: CreateAgentProfile) => api<AgentProfile>(`/api/workspaces/${workspaceId}/agents`, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: agentsKey }); },
  });

  const toggleAgent = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api<AgentProfile>(`/api/workspaces/${workspaceId}/agents/${id}`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: agentsKey }); },
  });

  const deleteAgent = useMutation({
    mutationFn: (id: string) => api(`/api/workspaces/${workspaceId}/agents/${id}`, { method: "DELETE" }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: agentsKey }); },
  });

  const testMcp = async () => {
    setMcpStatus("Testing MCP handshake...");
    try {
      const res = await api<{ result?: { serverInfo?: { name: string; version: string } } }>(`/api/workspaces/${workspaceId}/mcp`, {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      setMcpStatus(`Connected: ${res.result?.serverInfo?.name ?? "concord-mcp"} v${res.result?.serverInfo?.version ?? "0.1.0"}`);
    } catch (err) {
      setMcpStatus(`Failed: ${err instanceof Error ? err.message : "unknown error"}`);
    }
  };

  const isOwner = workspace?.role === "owner";
  const bots = (agentsQuery.data ?? []).filter((a) => a.scope === "workspace_bot");
  const personal = (agentsQuery.data ?? []).filter((a) => a.scope === "user_agent");
  const mcpUrl = `${window.location.origin}/api/workspaces/${workspaceId}/mcp`;

  return (
    <section className={pagePad}>
      <h1 className="sr-only">Agents &amp; skills</h1>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-2">
        {/* Connect AI provider */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold tracking-tight">Connect AI provider</CardTitle>
            <CardDescription>Connect an AI provider once and choose from all of its models when running workflows. Owners can add shared workspace providers; members can add personal ones. Keys are encrypted.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const data = new FormData(form);
                const cred = apiKeyInput.trim();
                const baseUrl = endpointUrl.trim();
                const resolvedProvider = providerInput.trim() || "openai-compatible";
                const resolvedModel = modelInput.trim();
                createAgent.mutate(
                  {
                    scope,
                    name: String(data.get("name")),
                    provider: resolvedProvider,
                    model: resolvedModel,
                    ...(baseUrl ? { baseUrl } : {}),
                    ...(cred ? { credential: cred } : {}),
                    enabled: true,
                    allowedCapabilities: (workspace?.capabilities ?? ["core"]) as Capability[],
                  },
                  {
                    onSuccess: () => {
                      form.reset();
                      setApiKeyInput("");
                    },
                  },
                );
              }}
            >
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="agent-scope">Agent type</FieldLabel>
                  <NativeSelect id="agent-scope" value={scope} onChange={(e) => setScope(e.target.value as "workspace_bot" | "user_agent")}>
                    <NativeSelectOption value="user_agent">Personal agent (private to you)</NativeSelectOption>
                    {isOwner ? <NativeSelectOption value="workspace_bot">Workspace bot (shared project agent)</NativeSelectOption> : null}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="agent-name">Name</FieldLabel>
                  <Input id="agent-name" name="name" placeholder={scope === "workspace_bot" ? "Concord Workspace Bot" : "My Coding Agent"} required />
                </Field>
                <Field>
                  <FieldLabel htmlFor="agent-base-url">Endpoint URL</FieldLabel>
                  <Input id="agent-base-url" name="baseUrl" type="url" value={endpointUrl} onChange={(e) => setEndpointUrl(e.target.value)} placeholder="https://openrouter.ai/api/v1" required />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {[
                      ["OpenRouter", "https://openrouter.ai/api/v1"],
                      ["OpenAI", "https://api.openai.com/v1"],
                      ["Anthropic", "https://api.anthropic.com"],
                      ["Ollama", "http://host.docker.internal:11434/v1"],
                    ].map(([label, url]) => (
                      <Button key={label} type="button" size="sm" variant="outline" onClick={() => setEndpointUrl(url!)}>
                        {label}
                      </Button>
                    ))}
                  </div>
                </Field>
                <Field>
                  <FieldLabel htmlFor="agent-credential">API key</FieldLabel>
                  <Input id="agent-credential" name="credential" type="password" value={apiKeyInput} onChange={(e) => setApiKeyInput(e.target.value)} placeholder="sk-... (optional for local endpoints)" />
                </Field>
                <div className="flex flex-wrap items-center gap-3">
                  <Button type="button" variant="outline" size="sm" disabled={discoverModels.isPending || !endpointUrl.trim()} onClick={() => discoverModels.mutate()}>
                    {discoverModels.isPending ? "Discovering..." : "Discover provider & models"}
                  </Button>
                  {discoveredModels.length > 0 ? (
                    <span className="font-mono text-xs text-muted-foreground">Detected {providerInput} · {discoveredModels.length} models</span>
                  ) : null}
                </div>
                {discoverModels.isError ? (
                  <Alert variant="destructive"><AlertTitle>Discovery failed</AlertTitle><AlertDescription>{discoverModels.error.message}</AlertDescription></Alert>
                ) : null}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="agent-provider">Provider (auto-detected)</FieldLabel>
                    <Input id="agent-provider" name="provider" value={providerInput} onChange={(e) => setProviderInput(e.target.value)} placeholder="Discover or enter provider" required />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="agent-model">Default model</FieldLabel>
                    {discoveredModels.length > 0 ? (
                      <NativeSelect id="agent-model" value={modelInput} onChange={(e) => setModelInput(e.target.value)}>
                        {discoveredModels.map((m) => (
                          <NativeSelectOption key={m.id} value={m.id}>{m.name === m.id ? m.id : `${m.name} (${m.id})`}</NativeSelectOption>
                        ))}
                      </NativeSelect>
                    ) : (
                      <Input id="agent-model" name="model" value={modelInput} onChange={(e) => setModelInput(e.target.value)} placeholder="Default model ID" required />
                    )}
                  </Field>
                </div>
                {createAgent.isError ? (
                  <Alert variant="destructive"><AlertTitle>Error</AlertTitle><AlertDescription>{createAgent.error.message}</AlertDescription></Alert>
                ) : null}
                <Button type="submit" disabled={createAgent.isPending} className="w-fit">
                  {createAgent.isPending ? "Saving..." : "Save provider"}
                </Button>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>

        {/* Concord MCP Server card */}
        <Card>
          <CardHeader>
                        <CardTitle className="text-base font-semibold tracking-tight">Workspace MCP server</CardTitle>
            <CardDescription>Lets external coding agents read this workspace's documents, code, sessions and reviews.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="rounded-sm border bg-muted/40 p-3">
              <p className="text-xs font-medium text-muted-foreground">Endpoint URL</p>
              <code className="mt-1 block break-all font-mono text-xs text-primary">{mcpUrl}</code>
            </div>
            <div>
              <p className={`${eyebrow} mb-2`}>Exposed tools</p>
              <div className="flex flex-wrap gap-1.5">
                {["workspace_overview", "search_artifacts", "get_artifact", "search_code", "list_sessions", "list_rev_engine_reviews", "list_skills", "start_analysis_session", "record_rev_engine_review", "decide_rev_engine_finding"].map((tool) => (
                  <Badge key={tool} variant="outline" className="rounded-sm font-mono text-[.68rem]">{tool}</Badge>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <Button variant="outline" size="sm" onClick={() => void testMcp()}>Test MCP handshake</Button>
              {mcpStatus ? <span className="font-mono text-xs text-muted-foreground">{mcpStatus}</span> : null}
            </div>
            <Separator />
            <div className="space-y-3">
              <p className={eyebrow}>Personal MCP Bearer Tokens</p>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const name = String(new FormData(form).get("tokenName") ?? "").trim();
                  if (name) createMcpToken.mutate(name, { onSuccess: () => form.reset() });
                }}
              >
                <Input name="tokenName" placeholder="Claude Code / Codex laptop" required />
                <Button type="submit" size="sm" disabled={createMcpToken.isPending}>
                  {createMcpToken.isPending ? "Creating..." : "Create token"}
                </Button>
              </form>
              {newTokenSecret ? (
                <Alert>
                  <AlertTitle>Copy this MCP token now (shown once)</AlertTitle>
                  <AlertDescription>
                    <code className="mt-1 block break-all font-mono text-xs">{newTokenSecret}</code>
                    <p className="mt-2 text-xs text-muted-foreground">Send as <code>Authorization: Bearer {newTokenSecret.slice(0, 18)}…</code> to the endpoint above.</p>
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="space-y-1.5">
                {(mcpTokensQuery.data ?? []).map((tok) => (
                  <div key={tok.id} className="flex items-center justify-between gap-2 rounded-sm border px-3 py-2 text-xs">
                    <div>
                      <span className="font-medium">{tok.name}</span>
                      <span className="ml-2 font-mono text-muted-foreground">{tok.tokenPrefix}…</span>
                    </div>
                    {tok.revokedAt ? (
                      <Badge variant="outline">Revoked</Badge>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => revokeMcpToken.mutate(tok.id)}>Revoke</Button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Configured profiles */}
      <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-2">
        <section>
          <h2 className="border-b pb-2 text-base font-semibold tracking-tight">Workspace bot agents ({bots.length})</h2>
          <div className="mt-4 space-y-3">
            {bots.map((agent) => (
              <Card key={agent.id} >
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">{agent.name}</CardTitle>
                  <CardDescription className="font-mono text-xs">{agent.provider}, {agent.model}</CardDescription>
                  <CardAction className="flex items-center gap-2">
                    <Badge variant={agent.enabled ? "default" : "outline"}>{agent.enabled ? "Enabled" : "Disabled"}</Badge>
                    {agent.hasCredential ? <Badge variant="outline">Key set</Badge> : null}
                  </CardAction>
                </CardHeader>
                {isOwner ? (
                  <CardContent className="flex gap-2 pt-2">
                    <Button size="sm" variant="outline" onClick={() => toggleAgent.mutate({ id: agent.id, enabled: !agent.enabled })}>
                      {agent.enabled ? "Disable" : "Enable"}
                    </Button>
                    <Button size="sm" variant="destructive" onClick={() => deleteAgent.mutate(agent.id)}>Delete</Button>
                  </CardContent>
                ) : null}
              </Card>
            ))}
            {bots.length === 0 ? <p className="text-sm text-muted-foreground">No workspace bot configured yet.</p> : null}
          </div>
        </section>

        <section>
          <h2 className="border-b pb-2 text-base font-semibold tracking-tight">My personal agents ({personal.length})</h2>
          <div className="mt-4 space-y-3">
            {personal.map((agent) => (
              <Card key={agent.id} >
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">{agent.name}</CardTitle>
                  <CardDescription className="font-mono text-xs">{agent.provider}, {agent.model}</CardDescription>
                  <CardAction className="flex items-center gap-2">
                    <Badge variant={agent.enabled ? "default" : "outline"}>{agent.enabled ? "Enabled" : "Disabled"}</Badge>
                    {agent.hasCredential ? <Badge variant="outline">Key set</Badge> : null}
                  </CardAction>
                </CardHeader>
                <CardContent className="flex gap-2 pt-2">
                  <Button size="sm" variant="outline" onClick={() => toggleAgent.mutate({ id: agent.id, enabled: !agent.enabled })}>
                    {agent.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => deleteAgent.mutate(agent.id)}>Delete</Button>
                </CardContent>
              </Card>
            ))}
            {personal.length === 0 ? <p className="text-sm text-muted-foreground">No personal agent configured yet. Personal keys are private to your account.</p> : null}
          </div>
        </section>
      </div>

      {/* Workspace Agent Skills */}
      <div className="mt-12 grid grid-cols-1 gap-8 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold tracking-tight">Add agent skill</CardTitle>
            <CardDescription>Import an entire skill repository in bulk, a single skills.sh / GitHub skill, or write custom Markdown instructions.</CardDescription>
            <CardAction className="flex flex-wrap gap-1.5">
              <Button type="button" size="sm" variant={skillMode === "bulk" ? "default" : "outline"} onClick={() => setSkillMode("bulk")}>Bulk repo</Button>
              <Button type="button" size="sm" variant={skillMode === "import" ? "default" : "outline"} onClick={() => setSkillMode("import")}>Single skill</Button>
              <Button type="button" size="sm" variant={skillMode === "manual" ? "default" : "outline"} onClick={() => setSkillMode("manual")}>Manual</Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            {skillMode === "bulk" ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const ref = bulkRef.trim();
                  if (!ref || skillUseCases.length === 0) return;
                  importSkillsBulk.mutate({
                    reference: ref,
                    ...(bulkSubpath.trim() ? { subpath: bulkSubpath.trim() } : {}),
                    ...(discoveredRepo ? { skillPaths: selectedBulkPaths } : {}),
                    useCases: skillUseCases,
                  });
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="bulk-skill-reference">GitHub repository or skills.sh URL</FieldLabel>
                    <div className="flex flex-wrap gap-2">
                      <Input
                        id="bulk-skill-reference"
                        className="min-w-56 flex-1"
                        value={bulkRef}
                        onChange={(e) => {
                          setBulkRef(e.target.value);
                          setDiscoveredRepo(null);
                          setSelectedBulkPaths([]);
                        }}
                        placeholder="owner/repo or https://github.com/owner/repo"
                        required
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!bulkRef.trim() || discoverSkills.isPending}
                        onClick={() =>
                          discoverSkills.mutate({
                            reference: bulkRef.trim(),
                            ...(bulkSubpath.trim() ? { subpath: bulkSubpath.trim() } : {}),
                          })
                        }
                      >
                        {discoverSkills.isPending ? "Scanning..." : "Scan repo"}
                      </Button>
                    </div>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="bulk-skill-subpath">Subpath filter (optional)</FieldLabel>
                    <Input
                      id="bulk-skill-subpath"
                      value={bulkSubpath}
                      onChange={(e) => {
                        setBulkSubpath(e.target.value);
                        setDiscoveredRepo(null);
                        setSelectedBulkPaths([]);
                      }}
                      placeholder="e.g. skills or plugins/pstack/skills"
                    />
                  </Field>

                  {discoveredRepo ? (
                    <div className="space-y-2.5 rounded-sm border bg-muted/20 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium">
                          Found {discoveredRepo.skills.length} skill{discoveredRepo.skills.length === 1 ? "" : "s"} in <code className="font-mono">{discoveredRepo.source}</code> ({selectedBulkPaths.length} selected)
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          <Button type="button" size="xs" variant="outline" onClick={() => setSelectedBulkPaths(discoveredRepo.skills.map((s) => s.skillPath))}>
                            All
                          </Button>
                          <Button type="button" size="xs" variant="outline" onClick={() => setSelectedBulkPaths(discoveredRepo.skills.filter((s) => !s.alreadyImported).map((s) => s.skillPath))}>
                            New only
                          </Button>
                          <Button type="button" size="xs" variant="ghost" onClick={() => setSelectedBulkPaths([])}>
                            None
                          </Button>
                        </div>
                      </div>
                      {discoveredRepo.skills.length > 8 ? (
                        <Input
                          value={bulkFilter}
                          onChange={(e) => setBulkFilter(e.target.value)}
                          placeholder="Filter discovered skills..."
                          className="h-8 text-xs"
                        />
                      ) : null}
                      {discoveredRepo.skills.length === 0 ? (
                        <p className="text-xs text-muted-foreground">No SKILL.md files found at that path.</p>
                      ) : (
                        <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                          {discoveredRepo.skills
                            .filter((item) => !bulkFilter.trim() || item.slug.toLowerCase().includes(bulkFilter.trim().toLowerCase()) || item.skillPath.toLowerCase().includes(bulkFilter.trim().toLowerCase()))
                            .map((item) => {
                              const checked = selectedBulkPaths.includes(item.skillPath);
                              return (
                                <label key={item.skillPath} className="flex items-center justify-between gap-2 rounded-sm px-1.5 py-1 text-xs hover:bg-muted/50">
                                  <span className="flex min-w-0 items-center gap-2">
                                    <Checkbox
                                      checked={checked}
                                      onCheckedChange={(next) =>
                                        setSelectedBulkPaths((cur) => next ? [...new Set([...cur, item.skillPath])] : cur.filter((p) => p !== item.skillPath))
                                      }
                                    />
                                    <span className="truncate font-mono font-medium">{item.slug}</span>
                                    <span className="truncate text-muted-foreground">{item.directory}</span>
                                  </span>
                                  {item.alreadyImported ? <Badge variant="outline" className="shrink-0 text-[.65rem]">Added</Badge> : null}
                                </label>
                              );
                            })}
                        </div>
                      )}
                    </div>
                  ) : null}

                  <Field>
                    <FieldLabel>Applies to use cases</FieldLabel>
                    <div className="mt-1 flex flex-wrap gap-4">
                      {([
                        ["po", "PO / Stories"],
                        ["implementation", "Implementation"],
                        ["review", "Code review"],
                        ["analysis", "Analysis"],
                        ["design", "Design"],
                      ] as const).map(([value, label]) => (
                        <label key={value} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={skillUseCases.includes(value)}
                            onCheckedChange={(checked) =>
                              setSkillUseCases((current) => checked ? [...new Set([...current, value])] : current.filter((item) => item !== value))
                            }
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  </Field>
                  {discoverSkills.isError ? (
                    <Alert variant="destructive"><AlertTitle>Scan failed</AlertTitle><AlertDescription>{discoverSkills.error.message}</AlertDescription></Alert>
                  ) : null}
                  {importSkillsBulk.isError ? (
                    <Alert variant="destructive"><AlertTitle>Bulk import failed</AlertTitle><AlertDescription>{importSkillsBulk.error.message}</AlertDescription></Alert>
                  ) : null}
                  {bulkResultMsg ? (
                    <Alert><AlertTitle>Bulk import complete</AlertTitle><AlertDescription>{bulkResultMsg}</AlertDescription></Alert>
                  ) : null}
                  <Button
                    type="submit"
                    disabled={
                      importSkillsBulk.isPending
                      || skillUseCases.length === 0
                      || !bulkRef.trim()
                      || (discoveredRepo !== null && selectedBulkPaths.length === 0)
                    }
                    className="w-fit"
                  >
                    {importSkillsBulk.isPending
                      ? "Importing skills..."
                      : discoveredRepo
                        ? `Import ${selectedBulkPaths.length} selected skill${selectedBulkPaths.length === 1 ? "" : "s"}`
                        : "Import all skills from repo"}
                  </Button>
                </FieldGroup>
              </form>
            ) : skillMode === "import" ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (skillUseCases.length === 0) return;
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  const sp = String(data.get("skillPath") ?? "").trim();
                  importSkill.mutate(
                    {
                      reference: String(data.get("skillReference")),
                      ...(sp ? { skillPath: sp } : {}),
                      useCases: skillUseCases,
                    },
                    { onSuccess: () => form.reset() },
                  );
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="skill-reference">skills.sh URL, GitHub repo, or raw SKILL.md URL</FieldLabel>
                    <Input id="skill-reference" name="skillReference" placeholder="https://skills.sh/mattpocock/skills/code-review" required />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="skill-path">Skill path (optional, e.g. skills/engineering/code-review/SKILL.md)</FieldLabel>
                    <Input id="skill-path" name="skillPath" placeholder="Leave blank to auto-resolve SKILL.md" />
                  </Field>
                  <Field>
                    <FieldLabel>Applies to use cases</FieldLabel>
                    <div className="mt-1 flex flex-wrap gap-4">
                      {([
                        ["po", "PO / Stories"],
                        ["implementation", "Implementation"],
                        ["review", "Code review"],
                        ["analysis", "Analysis"],
                        ["design", "Design"],
                      ] as const).map(([value, label]) => (
                        <label key={value} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={skillUseCases.includes(value)}
                            onCheckedChange={(checked) =>
                              setSkillUseCases((current) => checked ? [...new Set([...current, value])] : current.filter((item) => item !== value))
                            }
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  </Field>
                  {importSkill.isError ? (
                    <Alert variant="destructive"><AlertTitle>Import failed</AlertTitle><AlertDescription>{importSkill.error.message}</AlertDescription></Alert>
                  ) : null}
                  <Button type="submit" disabled={importSkill.isPending || skillUseCases.length === 0} className="w-fit">
                    {importSkill.isPending ? "Importing..." : "Import skill"}
                  </Button>
                </FieldGroup>
              </form>
            ) : (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (skillUseCases.length === 0) return;
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  createSkill.mutate(
                    {
                      name: String(data.get("skillName")),
                      description: String(data.get("skillDescription") ?? ""),
                      instructions: String(data.get("skillInstructions")),
                      useCases: skillUseCases,
                      enabled: true,
                    },
                    { onSuccess: () => form.reset() },
                  );
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="skill-name">Skill name</FieldLabel>
                    <Input id="skill-name" name="skillName" placeholder="Acceptance Criteria & Security Standards" required />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="skill-description">Short description</FieldLabel>
                    <Input id="skill-description" name="skillDescription" placeholder="When and why agents should apply this skill" />
                  </Field>
                  <Field>
                    <FieldLabel>Applies to use cases</FieldLabel>
                    <div className="mt-1 flex flex-wrap gap-4">
                      {([
                        ["po", "PO / Stories"],
                        ["implementation", "Implementation"],
                        ["review", "Code review"],
                        ["analysis", "Analysis"],
                        ["design", "Design"],
                      ] as const).map(([value, label]) => (
                        <label key={value} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={skillUseCases.includes(value)}
                            onCheckedChange={(checked) =>
                              setSkillUseCases((current) => checked ? [...new Set([...current, value])] : current.filter((item) => item !== value))
                            }
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="skill-instructions">Instructions (Markdown)</FieldLabel>
                    <Textarea id="skill-instructions" name="skillInstructions" rows={5} placeholder="- Every story must include observable failure-mode acceptance criteria.&#10;- Validate all inputs with Zod schemas." required />
                  </Field>
                  {createSkill.isError ? (
                    <Alert variant="destructive"><AlertTitle>Error</AlertTitle><AlertDescription>{createSkill.error.message}</AlertDescription></Alert>
                  ) : null}
                  <Button type="submit" disabled={createSkill.isPending || skillUseCases.length === 0} className="w-fit">
                    {createSkill.isPending ? "Saving skill..." : "Save skill"}
                  </Button>
                </FieldGroup>
              </form>
            )}
          </CardContent>
        </Card>

        <section>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
            <h2 className="text-base font-semibold tracking-tight">Configured skills ({skillsQuery.data?.length ?? 0})</h2>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={syncSkillsLock.isPending} onClick={() => syncSkillsLock.mutate()}>
                {syncSkillsLock.isPending ? "Syncing..." : "Sync repo skills-lock.json"}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void downloadSkillsLock()}>
                Export skills-lock.json
              </Button>
            </div>
          </div>
          {skillSyncMsg ? <p className="mt-2 font-mono text-xs text-muted-foreground">{skillSyncMsg}</p> : null}
          {syncSkillsLock.isError ? (
            <Alert variant="destructive" className="mt-3"><AlertTitle>Lockfile sync failed</AlertTitle><AlertDescription>{syncSkillsLock.error.message}</AlertDescription></Alert>
          ) : null}
          <div className="mt-4 space-y-3">
            {(skillsQuery.data ?? []).map((skill) => (
              <Card key={skill.id}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">{skill.name}</CardTitle>
                  {skill.description ? <CardDescription>{skill.description}</CardDescription> : null}
                  <CardAction>
                    <Badge variant={skill.enabled ? "default" : "outline"}>{skill.enabled ? "Enabled" : "Disabled"}</Badge>
                  </CardAction>
                </CardHeader>
                <CardContent className="space-y-3 pt-2">
                  <div className="flex flex-wrap gap-1.5">
                    {skill.useCases.map((uc) => (
                      <Badge key={uc} variant="outline" className="font-mono text-[.68rem] uppercase">{uc}</Badge>
                    ))}
                    {skill.source ? (
                      <Badge variant="outline" className="font-mono text-[.65rem]">
                        {skill.source}{skill.computedHash ? ` · ${skill.computedHash.slice(0, 8)}` : ""}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">{skill.instructions}</p>
                  <div className="flex flex-wrap gap-2">
                    {skill.source && skill.sourceType !== "manual" ? (
                      <Button size="sm" variant="outline" disabled={refreshSkill.isPending} onClick={() => refreshSkill.mutate(skill.id)}>
                        Check for update
                      </Button>
                    ) : null}
                    <Button size="sm" variant="outline" onClick={() => toggleSkill.mutate({ id: skill.id, enabled: !skill.enabled })}>
                      {skill.enabled ? "Disable" : "Enable"}
                    </Button>
                    <Button size="sm" variant="destructive" onClick={() => deleteSkill.mutate(skill.id)}>Delete</Button>
                  </div>
                </CardContent>
              </Card>
            ))}
            {(skillsQuery.data?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground">No workspace skills configured yet. Import from skills.sh, sync from skills-lock.json, or add custom Markdown skills.</p>
            ) : null}
          </div>
        </section>
      </div>

      {/* Workspace Workflow Prompts */}
      <WorkspaceWorkflowPromptsSection workspaceId={workspaceId} api={api} />
    </section>
  );
}

function WorkspaceWorkflowPromptsSection({ workspaceId, api }: { workspaceId: string; api: ApiFn }) {
  const client = useQueryClient();
  const promptsKey = ["workspaces", workspaceId, "prompts"] as const;
  const promptsQuery = useQuery({
    queryKey: promptsKey,
    queryFn: () => api<WorkspacePrompt[]>(`/api/workspaces/${workspaceId}/prompts`),
  });
  const [drafts, setDrafts] = useState<Partial<Record<WorkspacePromptKey, string>>>({});
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const savePrompt = useMutation({
    mutationFn: ({ key, content }: { key: WorkspacePromptKey; content: string }) =>
      api<WorkspacePrompt>(`/api/workspaces/${workspaceId}/prompts/${key}`, {
        method: "PUT",
        body: JSON.stringify({ content }),
      }),
    onSuccess: async (saved) => {
      setDrafts((cur) => {
        const next = { ...cur };
        delete next[saved.key];
        return next;
      });
      setStatusMessage(`Saved "${saved.label}" prompt for this workspace.`);
      await client.invalidateQueries({ queryKey: promptsKey });
    },
  });

  const resetPrompt = useMutation({
    mutationFn: (key: WorkspacePromptKey) =>
      api<WorkspacePrompt>(`/api/workspaces/${workspaceId}/prompts/${key}`, { method: "DELETE" }),
    onSuccess: async (reset) => {
      setDrafts((cur) => {
        const next = { ...cur };
        delete next[reset.key];
        return next;
      });
      setStatusMessage(`Reset "${reset.label}" prompt to built-in default.`);
      await client.invalidateQueries({ queryKey: promptsKey });
    },
  });

  const prompts = promptsQuery.data ?? [];

  return (
    <section className="mt-12 space-y-4">
      <div className="border-b pb-2">
        <h2 className="text-base font-semibold tracking-tight">Workflow prompts ({prompts.length})</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Customize the default prompts used across this workspace for Implement now, Story review, Code review, and Penpot mockups.
        </p>
      </div>
      {statusMessage ? (
        <Alert>
          <AlertDescription>{statusMessage}</AlertDescription>
        </Alert>
      ) : null}
      {savePrompt.isError || resetPrompt.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Prompt update failed</AlertTitle>
          <AlertDescription>{savePrompt.error?.message ?? resetPrompt.error?.message}</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {prompts.map((item) => {
          const currentValue = drafts[item.key] ?? item.content;
          const isDirty = drafts[item.key] !== undefined && drafts[item.key] !== item.content;
          return (
            <Card key={item.key}>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">{item.label}</CardTitle>
                  <div className="flex items-center gap-1.5">
                    {item.isCustomized ? <Badge variant="default">Customized</Badge> : <Badge variant="outline">Default</Badge>}
                  </div>
                </div>
                <CardDescription>{item.description}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {item.variables.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span>Variables:</span>
                    {item.variables.map((v) => (
                      <code key={v} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[.7rem] text-foreground">{`{{${v}}}`}</code>
                    ))}
                  </div>
                ) : null}
                <Textarea
                  aria-label={`${item.label} prompt`}
                  rows={4}
                  value={currentValue}
                  onChange={(e) => setDrafts((cur) => ({ ...cur, [item.key]: e.target.value }))}
                  className="font-mono text-xs"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!isDirty || !currentValue.trim() || savePrompt.isPending}
                    onClick={() => savePrompt.mutate({ key: item.key, content: currentValue.trim() })}
                  >
                    {savePrompt.isPending && savePrompt.variables?.key === item.key ? "Saving..." : "Save prompt"}
                  </Button>
                  {item.isCustomized ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={resetPrompt.isPending}
                      onClick={() => resetPrompt.mutate(item.key)}
                    >
                      Reset to default
                    </Button>
                  ) : null}
                  {isDirty ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setDrafts((cur) => {
                          const next = { ...cur };
                          delete next[item.key];
                          return next;
                        })
                      }
                    >
                      Discard
                    </Button>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

// ==================== 3. AGENTSVIEW SESSION INTELLIGENCE (ISSUE 30) ====================

export function AgentsViewAnalyticsView({ workspaceId, api }: { workspaceId: string; api: ApiFn }) {
  const agentsViewUrl = `http://${typeof window !== "undefined" ? window.location.hostname || "localhost" : "localhost"}:8090`;
  const [syncState, setSyncState] = useState<string | null>(null);

  useEffect(() => {
    void api<{ synced: number }>(`/api/workspaces/${workspaceId}/agentsview/sync`, { method: "POST", body: "{}" })
      .then((res) => setSyncState(`Synced ${res.synced} workspace sessions into AgentsView`))
      .catch(() => {});
  }, [workspaceId, api]);

  return (
    <section className={`${pagePad} flex flex-col gap-3`}>
      <h1 className="sr-only">AgentsView</h1>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {syncState ?? "Syncing workspace sessions..."}
        </p>
        <a href={agentsViewUrl} target="_blank" rel="noreferrer" className={buttonVariants({ size: "sm", variant: "outline" })}>
          Open in new tab
        </a>
      </div>

      <div className="overflow-hidden rounded-lg border bg-background">
        <iframe
          title="AgentsView"
          src={agentsViewUrl}
          className="h-[calc(100dvh-9.5rem)] min-h-[640px] w-full border-0 bg-background"
        />
      </div>
    </section>
  );
}

// ==================== 4. STORY DRAFT AI REVIEW WITH REPO CONTEXT ====================

export function DraftAiReviewCard({ workspaceId, draftId, draftUpdatedAt, api, addFinding, addDesignLink, dirty, kind = "story" }: { kind?: "story" | "feature"; workspaceId: string; draftId: string; draftUpdatedAt: string; api: ApiFn; addFinding?: (area: string, text: string) => void; addDesignLink?: (path: string) => void; dirty: boolean }) {
  const queryClient = useQueryClient();
  const reviewKey = ["workspaces", workspaceId, "drafts", draftId, "ai-review"];
  const reviewUrl = `/api/workspaces/${workspaceId}/drafts/${draftId}/ai-review`;
  const retained = useQuery({
    queryKey: reviewKey,
    queryFn: () => api<RetainedDraftReview>(reviewUrl),
    refetchInterval: query => ["queued", "running"].includes(query.state.data?.session?.status ?? "") ? 1000 : false,
  });
  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(null);
  const agentsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "agents"],
    queryFn: () => api<AgentProfile[]>(`/api/workspaces/${workspaceId}/agents`),
  });
  const enabledAgents = (agentsQuery.data ?? []).filter((a) => a.enabled && a.allowedCapabilities.includes("product"));
  const [reviewKind, setReviewKind] = useState<"validation" | "impact">("validation");
  const selection = { ...(selectedModel ? { agentProfileId: selectedModel.agentProfileId, model: selectedModel.model } : {}),
    ...(kind === "feature" ? { reviewKind } : {}) };
  const preflight = useQuery({
    queryKey: [...reviewKey, "preflight", draftUpdatedAt, selection],
    queryFn: () => api<FeatureReviewPreflight>(`${reviewUrl}/preflight`, { method: "POST", body: JSON.stringify(selection) }),
    enabled: kind === "feature" && enabledAgents.length > 0 && !dirty,
    retry: false,
  });
  const reviewMutation = useMutation({
    mutationFn: () => api<QueuedDraftReview>(reviewUrl, {
      method: "POST",
      body: JSON.stringify({ ...selection, preflightDigest: kind === "feature" ? preflight.data?.digest : undefined }),
    }),
    onSuccess: (report) => queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "drafts", report.draftId, "ai-review"] }),
    onError: () => { if (kind === "feature") void preflight.refetch(); },
  });
  const result = retained.data?.report;
  const session = retained.data?.session;
  const active = session?.status === "queued" || session?.status === "running";
  const sessionAction = useMutation({
    mutationFn: (action: "cancel" | "retry") => api(`/api/workspaces/${workspaceId}/analysis-sessions/${session!.id}/${action}`, { method: "POST", body: "{}" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: reviewKey }),
  });
  const isStale = Boolean(result && result.draftUpdatedAt !== draftUpdatedAt);

  return (
    <Card className="mt-6">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold tracking-tight">AI {kind === "feature" ? "feature proposal" : "story"} review</CardTitle>
        <CardDescription>Review your saved draft against the workspace's codebase and existing product context for feasibility and recommendations.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {enabledAgents.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <WorkspaceModelPicker
              workspaceId={workspaceId}
              api={api}
              value={selectedModel}
              onChange={setSelectedModel}
              disabled={reviewMutation.isPending}
              allowedAgentIds={enabledAgents.map(agent => agent.id)}
            />
            {kind === "feature" && <label>Review type <select value={reviewKind} onChange={event => setReviewKind(event.target.value === "impact" ? "impact" : "validation")}>
              <option value="validation">Feature validation</option><option value="impact">Change impact</option>
            </select></label>}
            {kind === "feature" && !dirty ? <section className="basis-full text-sm" aria-label="Feature review sources">
              <h3 className="font-medium">Sources for this review</h3>
              {preflight.isError ? <p role="alert">{preflight.error.message} <Button type="button" variant="outline" size="sm" onClick={() => void preflight.refetch()}>Refresh sources</Button></p>
                : !preflight.data ? <p role="status">Checking available evidence…</p>
                : <dl className="grid gap-1 break-words">
                  <dt>Saved feature</dt><dd className="break-all">Base {preflight.data.baseRevision} · SHA-256 {preflight.data.contentHash}</dd>
                  <dt>Model</dt><dd>{preflight.data.provider}/{preflight.data.model}</dd>
                  {(["context", "code"] as const).map(kind => <div key={kind}>
                    <dt>{kind === "code" ? "Application code" : "Product context"}</dt>
                    <dd className="break-all">{preflight.data[kind].revision && `${preflight.data[kind].revision} (${preflight.data[kind].excerpts} ${preflight.data[kind].excerpts === 1 ? "excerpt" : "excerpts"})`} {preflight.data[kind].note}</dd>
                  </div>)}
                  <dt>Penpot designs</dt>
                  {preflight.data.designs.map(pin => <dd className="break-all" key={pin.snapshotId}>{pin.name}: revision {pin.revision}, snapshot {pin.snapshotId}</dd>)}
                  {preflight.data.designNotes.map((note, index) => <dd key={index}>{note}</dd>)}
                </dl>}
            </section> : null}
            <Button type="button" variant="outline" size="sm" disabled={reviewMutation.isPending || active || dirty || (kind === "feature" && (!preflight.data || preflight.isFetching || preflight.isError))} onClick={() => reviewMutation.mutate()}>
              {reviewMutation.isPending ? "Reviewing draft..." : "Review with AI"}
            </Button>
            {dirty ? <p className="text-xs text-muted-foreground">Save your changes before requesting a review.</p> : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No enabled agent has Product access. Configure a workspace bot or personal agent in{" "}
            <Link to="/workspaces/$workspaceId/agents" params={{ workspaceId }} className="text-primary underline">Agents &amp; MCP</Link>.
          </p>
        )}

        {session && session.status !== "completed" ? <div className="flex items-center gap-2">
          <span role="status">Review {session.status}{session.error ? `: ${session.error}` : ""}</span>
          {active ? <Button variant="outline" size="sm" disabled={sessionAction.isPending} onClick={() => sessionAction.mutate("cancel")}>Cancel review</Button> : null}
          {session.retryable ? <Button variant="outline" size="sm" disabled={sessionAction.isPending} onClick={() => sessionAction.mutate("retry")}>Retry review</Button> : null}
        </div> : null}
        {sessionAction.isError ? <Alert variant="destructive"><AlertTitle>Could not update review</AlertTitle><AlertDescription>{sessionAction.error.message}</AlertDescription></Alert> : null}
        {retained.isError ? <Alert variant="destructive"><AlertTitle>Could not load the saved review</AlertTitle><AlertDescription>{retained.error.message}</AlertDescription></Alert> : null}
        {reviewMutation.isError ? (
          <Alert variant="destructive"><AlertTitle>Review failed</AlertTitle><AlertDescription>{reviewMutation.error.message}</AlertDescription></Alert>
        ) : null}

        {result ? (
          <div className="space-y-4 border-t pt-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {result.reviewKind && <strong>{result.reviewKind === "impact" ? "Change impact report" : "Feature validation report"}</strong>}
              <Badge variant={result.feasibility === "high_risk" ? "destructive" : result.feasibility === "ready" ? "default" : "outline"}>
                {result.feasibility.replaceAll("_", " ")}
              </Badge>
              <span className="font-mono text-xs text-muted-foreground">
                {result.provider}/{result.model}
                {result.codeRevision ? ` · code ${result.codeRevision.slice(0, 8)}` : " · no code supplied"}
              </span>
            </div>
            {isStale ? (
              <p className="text-xs text-muted-foreground">This draft was saved again after this review ran. Re-run to review the latest version.</p>
            ) : null}
            {retained.data?.sourcesChanged ? <p className="text-xs text-muted-foreground">The indexed sources have changed or are no longer current. Run a new review before applying these findings.</p> : null}
            <details className="text-xs text-muted-foreground">
              <summary>Review inputs</summary>
              <dl className="mt-2 grid gap-1 break-all">
                <dt>Session</dt><dd>{result.sessionId}</dd>
                {result.evidence ? <>
                  <dt>Adapter</dt><dd>{result.evidence.adapter}</dd>
                  {result.evidence.parentFeature && <div role="group" aria-label="Reviewed parent feature">
                    <dt>Parent feature</dt><dd>{result.evidence.parentFeature.target}</dd>
                    {result.evidence.parentFeature.path ? <dd>
                      <code>{result.evidence.parentFeature.path} @ {result.contextRevision}</code>
                      <pre className="whitespace-pre-wrap">{result.evidence.parentFeature.excerpt}</pre>
                    </dd> : <dd>Parent feature unavailable in the authorized context revision.</dd>}
                  </div>}
                  <dt>Supplied evidence</dt><dd>{result.evidence.codeFilesSupplied} code excerpts, {result.evidence.contextArtifactsSupplied} context artifacts, {result.evidence.designSnapshotIds.length} design snapshots</dd>
                  {result.evidence.contextExcerpts?.map(excerpt => <dd key={excerpt.path}><details><summary>{excerpt.path}</summary><pre className="whitespace-pre-wrap">{excerpt.content}</pre></details></dd>)}
                  {result.evidence.designSnapshotIds.map(id => <dd key={id}>{id}</dd>)}
                </> : null}
                <dt>Completed</dt><dd>{new Date(result.completedAt).toLocaleString()}</dd>
                <dt>Saved draft SHA-256</dt><dd>{result.draftContentHash}</dd>
                <dt>Draft base revision</dt><dd>{result.baseRevision}</dd>
                <dt>Context revision</dt><dd>{result.contextRevision ?? "No context indexed"}</dd>
                <dt>Code revision</dt><dd>{result.codeRevision ?? "No code supplied"}</dd>
              </dl>
            </details>
            <p className="leading-relaxed">{result.summary}</p>
            {result.storyRisks && <section aria-label="Story risks">
              <h3 className={eyebrow}>Risks</h3>
              {result.storyRisks.length ? result.storyRisks.map((risk, index) => <div key={index}>
                <p>{risk.detail}</p><blockquote>{risk.draftQuote}</blockquote><small className="break-all">Saved story · {result.draftContentHash}</small>
              </div>) : <p>No risks identified from the supplied evidence.</p>}
            </section>}
            {result.storyUnknowns && <section aria-label="Unresolved story questions">
              <h3 className={eyebrow}>What remains unknown</h3>
              {result.storyUnknowns.length ? result.storyUnknowns.map((item, index) => <div key={index}>
                <p>{item.question}</p><small>{item.coverageNote}</small>
              </div>) : <p>No unresolved questions attributed to a coverage gap.</p>}
            </section>}
            {result.storyCodeImpact && result.codeRevision && <section aria-label="Affected story symbols">
              <h3 className={eyebrow}>Affected symbols</h3>
              {result.storyCodeImpact.symbols.length ? <ul>{result.storyCodeImpact.symbols.map((symbol, index) =>
                <li key={index}><a className="break-all underline" href={`/workspaces/${workspaceId}/code/file?${new URLSearchParams({
                  connectionId: result.storyCodeImpact!.connectionId, sourceGeneration: String(result.storyCodeImpact!.sourceGeneration),
                  revision: result.codeRevision!, path: symbol.path,
                })}#L${symbol.line}`}>{symbol.name} · {symbol.path}:{symbol.line}</a><p>{symbol.reason}</p></li>)}</ul> : <p>No affected indexed symbols identified.</p>}
            </section>}
            {result.storyDesignConflicts?.map(({ detail, draftQuote, object }, index) => <section key={index} aria-label="Design conflict">
              <h3 className={eyebrow}>Design conflict · AI finding</h3><p>{detail}</p>
              <blockquote>{draftQuote}</blockquote><small className="break-all">Saved story · {result.draftContentHash}</small>
              <p>Human-confirmed mapping · artifact {object.artifactRevision ?? "revision unknown"}</p>
              <a className="break-all underline" href={`/workspaces/${workspaceId}/design-evidence?${new URLSearchParams({
                source: object.sourceId, snapshot: object.snapshotId, object: object.objectId,
              })}`}>{object.name} · snapshot {object.snapshotId} · object {object.objectId}</a>
            </section>)}
            {result.storyFindings?.map((finding, index) => <section key={index} aria-label={finding.kind === "acceptance_gap" ? "Acceptance criteria gap" : "Requirement conflict"}>
              <h3 className={eyebrow}>{finding.kind === "acceptance_gap" ? "Acceptance criteria gap" : "Requirement conflict"} · AI finding</h3>
              <p>{finding.detail}</p>
              <blockquote>{finding.draftQuote}</blockquote><small className="break-all">Saved story · {result.draftContentHash}</small>
              {finding.requirement && <><blockquote>{finding.requirement.quote}</blockquote><small className="break-all">{finding.requirement.path} @ {result.contextRevision}</small></>}
              {finding.kind === "acceptance_gap" && <Button type="button" variant="outline" size="sm"
                disabled={!addFinding || isStale || retained.data?.sourcesChanged}
                onClick={() => addFinding?.("acceptance_criteria", finding.detail)}>Add to acceptance criteria</Button>}
            </section>)}
            {kind === "story" && Boolean(result.evidence?.coverageNotes?.length) && <section aria-label="Story evidence coverage">
              <h3 className={eyebrow}>Evidence coverage</h3>
              {result.evidence?.coverageNotes?.map(note => <p key={note}>{note}</p>)}
            </section>}
            {result.assessment && <section aria-label="Feature assessment" className="flex flex-col gap-3">
              <h3 className={eyebrow}>Affected symbols</h3>
              {result.assessment.affectedSymbols.length ? <ul>{result.assessment.affectedSymbols.map((symbol, index) =>
                <li key={index}><code>{symbol.path}:{symbol.line} · {symbol.name}</code></li>)}</ul> : <p>No affected indexed symbols identified.</p>}
              {([["Requirement or design gaps", result.assessment.gaps], ["Risks", result.assessment.risks], ["Uncertainty", [result.assessment.uncertainty]]] as const).map(([title, findings]) =>
                <div key={title}><h3 className={eyebrow}>{title}</h3>
                  {findings.length ? <ul>{findings.map((finding, index) => <li key={index}>{finding.detail}
                    <p className="break-all text-xs text-muted-foreground">Sources: {finding.sources.join(", ")}</p></li>)}</ul> : <p>None identified in the supplied evidence.</p>}
                </div>)}
              <h3 className={eyebrow}>Evidence coverage</h3>
              {result.evidence && <p>{result.evidence.codeFilesSupplied} code excerpts, {result.evidence.contextArtifactsSupplied} context artifacts, {result.evidence.designSnapshotIds.length} design snapshots</p>}
              {result.evidence?.coverageNotes?.map((note, index) => <p key={index}>{note}</p>)}
              {result.evidence?.citedExcerpts.map(file => <details key={file.path}><summary>{file.path}</summary>
                <pre className="whitespace-pre-wrap break-all">{file.content}</pre></details>)}
            </section>}
            {addDesignLink && result.suggestedDesignLinks?.length ? <section className="flex flex-col gap-2">
              <h3 className={eyebrow}>Suggested design links</h3>
              {result.suggestedDesignLinks.map(link => <div key={link.target} className="rounded-sm border p-3 text-xs">
                <code>{link.target}</code><p className="my-2">{link.reason}</p>
                <Button type="button" size="sm" variant="outline" disabled={isStale || retained.data?.sourcesChanged}
                  onClick={() => addDesignLink(`/${link.target}`)}>Add design link to draft</Button>
              </div>)}
            </section> : null}

            {addDesignLink && result.suggestedPenpotObjects?.map(object => <section key={`${object.snapshotId}:${object.objectId}`} className="space-y-2 rounded-sm border p-3 text-sm">
              <h3 className="font-medium">Suggested Penpot {object.kind}: {object.name}</h3>
              <p>{object.reason}</p><p className="break-all">Object {object.objectId} · revision {object.revision} · snapshot {object.snapshotId}</p>
              <Button type="button" size="sm" variant="outline" disabled={isStale || retained.data?.sourcesChanged}
                onClick={() => addDesignLink(penpotReviewTarget(result.sessionId, object))}>Add Penpot object to draft</Button>
            </section>)}
            {result.recommendations.length > 0 ? (
              <div className="space-y-2">
                <p className={eyebrow}>Recommendations ({result.recommendations.length})</p>
                {result.recommendations.map((rec, i) => (
                  <div key={i} className="rounded-sm border p-3 text-xs">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{rec.area.replaceAll("_", " ")}</Badge>
                      <span className="font-medium text-sm">{rec.title}</span>
                    </div>
                    <p className="mt-1.5 text-muted-foreground">{rec.detail}</p>
                    <Button type="button" variant="outline" size="sm" className="mt-2" disabled={!addFinding || isStale || retained.data?.sourcesChanged}
                      onClick={() => addFinding?.(rec.area, `${rec.title}: ${rec.detail}`)}>Add to {kind === "feature" ? "proposal" : rec.area === "acceptance_criteria" ? "acceptance criteria" : "description"}</Button>
                  </div>
                ))}
              </div>
            ) : null}

            {result.affectedFiles.length > 0 ? (
              <div className="space-y-1.5">
                <p className={eyebrow}>Affected repo files</p>
                <ul className="space-y-1 text-xs">
                  {result.affectedFiles.map((f, i) => (
                    <li key={i} className="rounded-sm bg-muted/50 px-2.5 py-1.5">
                      <code className="font-mono text-primary">{f.path}</code>: <span className="text-muted-foreground">{f.reason}</span>
                      {result.evidence?.citedExcerpts.filter(excerpt => excerpt.path === f.path).map(excerpt => <details key={excerpt.path} className="mt-2">
                        <summary>Inspect reviewed excerpt</summary><pre className="mt-1 whitespace-pre-wrap break-all">{excerpt.content}</pre>
                      </details>)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {result.questions.length > 0 ? (
              <div className="space-y-1">
                <p className={eyebrow}>Open questions</p>
                <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                  {result.questions.map((q, i) => <li key={i}>{q}</li>)}
                </ul>
              </div>
            ) : null}

            <p className="text-[.7rem] text-muted-foreground">Advisory review only. Your draft is not modified automatically.</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ==================== 5. IN-APP STORY IMPLEMENTATION (BRANCH + FORGEJO PR) ====================

export function ImplementStoryCard({ workspaceId, artifactId, path, title, api }: { workspaceId: string; artifactId: string; path: string; title: string; api: ApiFn }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(null);
  const [extraInstruction, setExtraInstruction] = useState("");
  const agentsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "agents"],
    queryFn: () => api<AgentProfile[]>(`/api/workspaces/${workspaceId}/agents`),
  });
  const prsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "pull-requests"],
    queryFn: () => api<WorkspacePullRequestList>(`/api/workspaces/${workspaceId}/pull-requests`),
  });
  const promptsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "prompts"],
    queryFn: () => api<WorkspacePrompt[]>(`/api/workspaces/${workspaceId}/prompts`),
    staleTime: 60_000,
  });
  const enabledAgents = (agentsQuery.data ?? []).filter((a) => a.enabled);
  const startInteractiveMutation = useMutation({
    mutationFn: () => {
      const workbenchTemplate =
        promptsQuery.data?.find((p) => p.key === "implement_workbench")?.content
        ?? WORKSPACE_PROMPT_DEFAULTS.implement_workbench.defaultContent;
      const basePrompt = renderPromptTemplate(workbenchTemplate, { title, path });
      return api<{ id: string }>(`/api/workspaces/${workspaceId}/workbench/threads`, {
        method: "POST",
        body: JSON.stringify({
          title: `Implement: ${title}`,
          storyArtifactId: artifactId,
          storyPath: path,
          prompt: [
            basePrompt,
            ...(extraInstruction.trim() ? [`Additional guidance: ${extraInstruction.trim()}`] : []),
          ].join("\n\n"),
          ...(selectedModel ? { agentProfileId: selectedModel.agentProfileId, model: selectedModel.model } : {}),
        }),
      });
    },
    onSuccess: (res) => {
      void navigate({ to: "/workspaces/$workspaceId/workbench", params: { workspaceId }, search: { thread: res.id } as Record<string, string> });
    },
  });
  const implementMutation = useMutation({
    mutationFn: () => api<ImplementStoryResponse>(`/api/workspaces/${workspaceId}/stories/implement`, {
      method: "POST",
      body: JSON.stringify({
        artifactId,
        path,
        ...(extraInstruction.trim() ? { instruction: extraInstruction.trim() } : {}),
        ...(selectedModel ? { agentProfileId: selectedModel.agentProfileId, model: selectedModel.model } : {}),
      }),
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "pull-requests"] });
    },
  });
  const result = implementMutation.data;
  const relatedPrs = (prsQuery.data?.pullRequests ?? []).filter(
    (pr) => pr.body.includes(path) || pr.headRef.includes(artifactId.slice(0, 16).toLowerCase()),
  );
  const displayPrs = relatedPrs.length > 0 ? relatedPrs : (prsQuery.data?.pullRequests ?? []).slice(0, 5);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold tracking-tight">Implementation &amp; pull requests</CardTitle>
        <CardDescription>Start an interactive coding thread in a worktree or generate a one-shot pull request for "{title}".</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {enabledAgents.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={extraInstruction}
                onChange={(e) => setExtraInstruction(e.target.value)}
                placeholder="Optional guidance (target module, test style, constraints)..."
                className="min-w-[220px] flex-1"
              />
              <WorkspaceModelPicker
                workspaceId={workspaceId}
                api={api}
                value={selectedModel}
                onChange={setSelectedModel}
                disabled={startInteractiveMutation.isPending || implementMutation.isPending}
              />
              <Button type="button" size="sm" disabled={startInteractiveMutation.isPending} onClick={() => startInteractiveMutation.mutate()}>
                {startInteractiveMutation.isPending ? "Creating worktree..." : "Start coding in worktree"}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={implementMutation.isPending} onClick={() => implementMutation.mutate()}>
                {implementMutation.isPending ? "Opening PR..." : "One-shot PR"}
              </Button>
            </div>
            {startInteractiveMutation.isError ? (
              <p className="text-xs text-destructive">{startInteractiveMutation.error.message}</p>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Configure an enabled workspace bot or personal agent in{" "}
            <Link to="/workspaces/$workspaceId/agents" params={{ workspaceId }} className="text-primary underline">Agents &amp; MCP</Link>{" "}
            to generate implementation pull requests.
          </p>
        )}

        {implementMutation.isError ? (
          <Alert variant="destructive"><AlertTitle>Implementation failed</AlertTitle><AlertDescription>{implementMutation.error.message}</AlertDescription></Alert>
        ) : null}

        {result ? (
          <div className="space-y-3 border-t pt-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge>PR #{result.pullRequestNumber} opened</Badge>
              <span className="font-mono text-xs text-muted-foreground">{result.branch} into {result.baseBranch}</span>
            </div>
            <p>{result.summary}</p>
            <div>
              <p className={`${eyebrow} mb-1.5`}>Changed files ({result.changedFiles.length})</p>
              <ul className="space-y-1 text-xs">
                {result.changedFiles.map((f) => (
                  <li key={f.path} className="flex items-center gap-2 font-mono">
                    <Badge variant="outline">{f.action}</Badge>
                    <span>{f.path}</span>
                  </li>
                ))}
              </ul>
            </div>
            <a
              href={browserForgejoUrl(result.pullRequestUrl)}
              target="_blank"
              rel="noreferrer"
              className="inline-block text-sm text-primary underline"
            >
              Open PR #{result.pullRequestNumber} in Forgejo
            </a>
          </div>
        ) : null}

        {displayPrs.length > 0 ? (
          <div className="space-y-2 border-t pt-4 text-xs">
            <p className={eyebrow}>{relatedPrs.length > 0 ? "Linked pull requests" : "Recent repository pull requests"}</p>
            {displayPrs.map((pr) => (
              <div key={pr.number} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border px-3 py-2">
                <div className="min-w-0">
                  <a href={browserForgejoUrl(pr.url)} target="_blank" rel="noreferrer" className="font-medium text-primary underline">
                    PR #{pr.number}: {pr.title}
                  </a>
                  <p className="font-mono text-[.65rem] text-muted-foreground">{pr.headRef} into {pr.baseRef}</p>
                </div>
                <Badge variant={pr.state === "open" ? "default" : "outline"} className="capitalize">{pr.state}</Badge>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ==================== 6. STORY <-> PENPOT DESIGN LINKS ====================

type StoryDesignLinkItem = {
  id: string;
  storyArtifactId: string;
  penpotSourceId: string;
  penpotObjectId: string;
  objectKind: "file" | "board" | "flow" | "component";
  objectName: string;
  sourceUrl: string;
  pinnedSnapshotId: string | null;
  currentSnapshotId: string | null;
  stale: boolean;
  unavailable: boolean;
  artifactRevision: string | null;
};

type AvailablePenpotObject = {
  penpotSourceId: string;
  sourceName: string;
  penpotObjectId: string;
  objectKind: "file" | "board" | "flow" | "component";
  objectName: string;
  sourceUrl: string;
  currentSnapshotId: string;
};

function browserPenpotUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === "penpot-frontend" && parsed.port === "8080") {
      parsed.hostname = window.location.hostname || "localhost";
      parsed.port = "9090";
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return rawUrl;
  }
}

function MappingHistory({ workspaceId, sourceId, objectId, pinned, current, api, feature }: {
  workspaceId: string; sourceId: string; objectId: string; pinned: string | null; current: string | null; api: ApiFn;
  feature?: MappedFeature;
}) {
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: ["workspaces", workspaceId, "penpot", sourceId, "snapshots"],
    enabled: open,
    queryFn: () => api<PenpotSnapshotHistory>(`/api/workspaces/${workspaceId}/penpot/sources/${sourceId}/snapshots`),
  });
  return <>
    <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>Snapshot history</Button>
    {open && <div className="space-y-2 text-xs">
      {history.isPending ? <p>Loading snapshots...</p> : history.isError ? <p role="alert">{history.error.message}</p> : history.data.snapshots.map(snapshot => {
        const object = snapshot.objects.find(item => item.id === objectId);
        return <p key={snapshot.id} className="break-all">
          {snapshot.id === pinned ? "Pinned · " : ""}{snapshot.id === current ? "Current · " : ""}
          {object?.name ?? "Object absent"} · revision {snapshot.sourceRevision} · {new Date(snapshot.createdAt).toLocaleString()}
        </p>;
      })}
      {feature && history.isSuccess && <DesignImpact feature={feature} sourceId={sourceId} objectId={objectId} history={history.data} />}
    </div>}
  </>;
}

export function StoryDesignLinksCard({
  workspaceId,
  storyArtifactId,
  artifactRevision,
  connectionId,
  featurePath,
  draftContext,
  canEdit,
  api,
}: {
  workspaceId: string;
  storyArtifactId: string;
  artifactRevision: string;
  connectionId: string;
  featurePath?: string;
  draftContext?: ImpactDraftContext;
  canEdit: boolean;
  api: ApiFn;
}) {
  const client = useQueryClient();
  const [selectedKey, setSelectedKey] = useState("");
  const [mockupPrompt, setMockupPrompt] = useState("");
  const [replaceBoardId, setReplaceBoardId] = useState("");
  const [lastMockup, setLastMockup] = useState<{
    boardId: string;
    boardName: string;
    sourceUrl: string;
    shapeCount: number;
    generator: { mode: "explicit" | "ai" | "wireframe"; provider?: string; model?: string };
  } | null>(null);
  const queryKey = ["workspaces", workspaceId, "stories", storyArtifactId, "design-links"] as const;
  const linksQuery = useQuery({
    queryKey,
    queryFn: () => api<{ reviewedMappings: (PenpotReviewObject & { target: string; artifactRevision: string; currentSnapshotId: string | null; unavailable: boolean; stale: boolean })[]; links: StoryDesignLinkItem[]; availableObjects: AvailablePenpotObject[] }>(
      `/api/workspaces/${workspaceId}/stories/${encodeURIComponent(storyArtifactId)}/design-links`,
    ),
  });

  const generateMockupMutation = useMutation({
    mutationFn: () =>
      api<{
        boardId: string;
        boardName: string;
        sourceUrl: string;
        shapeCount: number;
        generator: { mode: "explicit" | "ai" | "wireframe"; provider?: string; model?: string };
      }>(`/api/workspaces/${workspaceId}/stories/${encodeURIComponent(storyArtifactId)}/penpot-mockup`, {
        method: "POST",
        body: JSON.stringify({
          instruction: mockupPrompt.trim() || undefined,
          replaceBoardId: replaceBoardId || undefined,
        }),
      }),
    onSuccess: async (result) => {
      setLastMockup(result);
      setMockupPrompt("");
      setReplaceBoardId(result.boardId);
      await client.invalidateQueries({ queryKey });
    },
  });

  const linkMutation = useMutation({
    mutationFn: ({ penpotSourceId, penpotObjectId, currentSnapshotId }: AvailablePenpotObject) =>
      api(`/api/workspaces/${workspaceId}/stories/${encodeURIComponent(storyArtifactId)}/design-links`, {
        method: "POST",
        body: JSON.stringify({ penpotSourceId, penpotObjectId, snapshotId: currentSnapshotId, artifactRevision }),
      }),
    onSuccess: async () => {
      setSelectedKey("");
      await client.invalidateQueries({ queryKey });
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: (linkId: string) =>
      api(`/api/workspaces/${workspaceId}/stories/${encodeURIComponent(storyArtifactId)}/design-links/${linkId}`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey });
    },
  });

  const links = linksQuery.data?.links ?? [];
  const reviewed = linksQuery.data?.reviewedMappings ?? [];
  const available = linksQuery.data?.availableObjects ?? [];
  const linkedIds = new Set(links.map((l) => `${l.penpotSourceId}:${l.penpotObjectId}`));
  for (const pin of reviewed) linkedIds.add(`${pin.sourceId}:${pin.objectId}`);
  const unlinked = available.filter((obj) => !linkedIds.has(`${obj.penpotSourceId}:${obj.penpotObjectId}`));
  const selectedObject = unlinked.find(obj => `${obj.penpotSourceId}:${obj.penpotObjectId}:${obj.currentSnapshotId}` === selectedKey);

  const linkedBoards = links.filter((l) => l.objectKind === "board" && !l.unavailable);

  if (linksQuery.isError) return <Alert variant="destructive"><AlertTitle>Could not load design mappings</AlertTitle><AlertDescription>{linksQuery.error.message}</AlertDescription></Alert>;
  if (!canEdit && available.length === 0 && links.length === 0 && !reviewed.length) return null;

  return (
    <Card className="bg-card">
      <CardHeader className="border-b pb-4">
        <CardTitle className="text-base font-semibold tracking-tight">Linked Penpot designs</CardTitle>
        <CardDescription>
          Confirm which Penpot objects represent this artifact. Each mapping records the artifact revision and the design snapshot you selected.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-5">
        {reviewed.map(pin => <div role="group" aria-label={`Mapping: ${pin.name}`} className="space-y-1 rounded-sm border p-3 text-sm" key={pin.target}>
          <strong>{pin.name}</strong> · {pin.kind} · proposed by agent, published through draft
          <p className="break-all">Object {pin.objectId} · revision {pin.revision} · snapshot {pin.snapshotId}</p>
          <p className="break-all">Artifact revision {pin.artifactRevision}</p>
          {pin.unavailable ? "Design unavailable" : pin.stale ? "Revision changed" : null}
          <MappingHistory workspaceId={workspaceId} sourceId={pin.sourceId} objectId={pin.objectId} pinned={pin.snapshotId} current={pin.currentSnapshotId} api={api}
            feature={featurePath ? { id: storyArtifactId, path: featurePath, revision: pin.artifactRevision, workspaceId, connectionId, draftContext } : undefined} />
        </div>)}
        {links.length > 0 ? (
          <div className="space-y-2.5">
            {links.map((link) => (
              <div key={link.id} role="group" aria-label={`Mapping: ${link.objectName}`} className="flex flex-wrap items-center justify-between gap-3 rounded-sm border p-3 text-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="capitalize">{link.objectKind}</Badge>
                    <a href={browserPenpotUrl(link.sourceUrl)} target="_blank" rel="noreferrer" className="font-medium text-primary underline">
                      {link.objectName}
                    </a>
                    {link.unavailable ? <Badge variant="destructive">Design unavailable</Badge> : link.stale ? <Badge variant="outline">Revision changed</Badge> : null}
                  </div>
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    Confirmed mapping · artifact {link.artifactRevision?.slice(0, 8) ?? "revision unknown"} · design {link.pinnedSnapshotId?.slice(0, 8) ?? "snapshot unavailable"}
                  </p>
                  <MappingHistory workspaceId={workspaceId} sourceId={link.penpotSourceId} objectId={link.penpotObjectId} pinned={link.pinnedSnapshotId} current={link.currentSnapshotId} api={api}
                    feature={featurePath ? { id: storyArtifactId, path: featurePath, revision: link.artifactRevision, workspaceId, connectionId, draftContext } : undefined} />
                </div>
                {canEdit ? (
                  <div className="flex items-center gap-2">
                    {link.stale && !link.unavailable ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={linkMutation.isPending}
                        onClick={() => {
                          const object = available.find(obj => obj.penpotSourceId === link.penpotSourceId && obj.penpotObjectId === link.penpotObjectId);
                          if (object) linkMutation.mutate(object);
                        }}
                      >
                        Re-pin latest
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={unlinkMutation.isPending}
                      onClick={() => unlinkMutation.mutate(link.id)}
                    >
                      Unlink
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : !reviewed.length && (
          <p className="text-sm text-muted-foreground">No design objects mapped to this artifact.</p>
        )}

        {canEdit ? (
          <div className="space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium">Generate or iterate mockup in Penpot</p>
                <p className="text-xs text-muted-foreground">
                  Creates an editable Penpot board from this story, syncs the snapshot, and links it here. Also available via Concord MCP (<code className="font-mono">create_penpot_mockup</code>).
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-2.5">
              <Field className="min-w-64 flex-1">
                <FieldLabel htmlFor="story-penpot-mockup-prompt">Design or iteration prompt (optional)</FieldLabel>
                <Input
                  id="story-penpot-mockup-prompt"
                  value={mockupPrompt}
                  onChange={(e) => setMockupPrompt(e.target.value)}
                  placeholder={linkedBoards.length > 0 ? "e.g. Add a move counter, timer, and scramble button at the top" : "e.g. Clean desktop layout with interactive canvas and controls sidebar"}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !generateMockupMutation.isPending) {
                      e.preventDefault();
                      generateMockupMutation.mutate();
                    }
                  }}
                />
              </Field>
              {linkedBoards.length > 0 ? (
                <Field className="min-w-48">
                  <FieldLabel htmlFor="story-penpot-mockup-target">Target board</FieldLabel>
                  <NativeSelect
                    id="story-penpot-mockup-target"
                    value={replaceBoardId}
                    onChange={(e) => setReplaceBoardId(e.target.value)}
                  >
                    <NativeSelectOption value="">New board (side-by-side)</NativeSelectOption>
                    {linkedBoards.map((board) => (
                      <NativeSelectOption key={board.id} value={board.penpotObjectId}>
                        Replace: {board.objectName}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              ) : null}
              <Button
                size="sm"
                disabled={generateMockupMutation.isPending}
                onClick={() => generateMockupMutation.mutate()}
              >
                {generateMockupMutation.isPending
                  ? "Generating..."
                  : replaceBoardId
                    ? "Iterate in Penpot"
                    : "Generate mockup"}
              </Button>
            </div>
            {lastMockup ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border bg-muted/40 px-3 py-2 text-xs">
                <span>
                  Created <strong>{lastMockup.boardName}</strong> ({lastMockup.shapeCount} editable elements
                  {lastMockup.generator.mode === "ai" && lastMockup.generator.model ? ` · ${lastMockup.generator.model}` : lastMockup.generator.mode === "wireframe" ? " · starter wireframe" : ""}).
                </span>
                <a
                  href={browserPenpotUrl(lastMockup.sourceUrl)}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-primary underline"
                >
                  Open in Penpot
                </a>
              </div>
            ) : null}
            {generateMockupMutation.isError ? (
              <Alert variant="destructive">
                <AlertTitle>Could not generate Penpot mockup</AlertTitle>
                <AlertDescription>{generateMockupMutation.error.message}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}

        {canEdit && unlinked.length > 0 ? (
          <div className="flex flex-wrap items-end gap-3 border-t pt-4">
            <Field className="min-w-60 flex-1">
              <FieldLabel htmlFor="story-penpot-select">Attach Penpot board or component</FieldLabel>
              <NativeSelect
                id="story-penpot-select"
                value={selectedKey}
                onChange={(e) => setSelectedKey(e.target.value)}
              >
                <NativeSelectOption value="">Select a Penpot object...</NativeSelectOption>
                {unlinked.map((obj) => (
                  <NativeSelectOption key={`${obj.penpotSourceId}:${obj.penpotObjectId}`} value={`${obj.penpotSourceId}:${obj.penpotObjectId}:${obj.currentSnapshotId}`}>
                    [{obj.objectKind}] {obj.objectName} ({obj.sourceName})
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Button
              size="sm"
              disabled={!selectedObject || linkMutation.isPending}
              onClick={() => { if (selectedObject) linkMutation.mutate(selectedObject); }}
            >
              {linkMutation.isPending ? "Linking..." : "Link design"}
            </Button>
          </div>
        ) : null}
        {linkMutation.isError || unlinkMutation.isError ? <Alert variant="destructive"><AlertTitle>Mapping not changed</AlertTitle><AlertDescription>{linkMutation.error?.message ?? unlinkMutation.error?.message}</AlertDescription></Alert> : null}
      </CardContent>
    </Card>
  );
}

// ==================== 7. DELIVERY HUB (PRS & ATTACHED CODE REVIEWS) ====================

export function DeliveryHubView({ workspaceId, api }: { workspaceId: string; api: ApiFn }) {
  const client = useQueryClient();
  const [reviewingPr, setReviewingPr] = useState<number | null>(null);
  const [mergingPr, setMergingPr] = useState<number | null>(null);
  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(null);

  const storiesQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "delivery", "stories"],
    queryFn: () => api<{ artifacts: Array<{ id: string | null; path: string; title: string | null; status: string | null }> }>(`/api/workspaces/${workspaceId}/artifacts?type=story`),
    retry: false,
  });
  const prsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "pull-requests"],
    queryFn: () => api<WorkspacePullRequestList>(`/api/workspaces/${workspaceId}/pull-requests`),
    refetchInterval: 15_000,
  });
  const reviewsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "rev-engine", "reviews", "all"],
    queryFn: () => api<RevEngineReview[]>(`/api/workspaces/${workspaceId}/rev-engine/reviews`),
  });
  const reviewPrMutation = useMutation({
    mutationFn: (pullRequestNumber: number) => {
      setReviewingPr(pullRequestNumber);
      return api<RevEngineReview>(`/api/workspaces/${workspaceId}/rev-engine/run`, {
        method: "POST",
        body: JSON.stringify({
          mode: "human",
          pullRequestNumber,
          ...(selectedModel ? { agentProfileId: selectedModel.agentProfileId, model: selectedModel.model } : {}),
        }),
      });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "rev-engine"] });
    },
    onSettled: () => setReviewingPr(null),
  });
  const decideFindingMutation = useMutation({
    mutationFn: ({ findingId, decision }: { findingId: string; decision: "fixed" | "dismissed" | "open" }) =>
      api(`/api/workspaces/${workspaceId}/rev-engine/findings/${findingId}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "rev-engine"] });
    },
  });
  const mergePrMutation = useMutation({
    mutationFn: (pullRequestNumber: number) => {
      setMergingPr(pullRequestNumber);

      return api<{ merged: boolean; pullRequestNumber: number; contextUpdated: boolean; updatedStoryPath: string | null }>(
        `/api/workspaces/${workspaceId}/pull-requests/${pullRequestNumber}/merge`,
        { method: "POST", body: JSON.stringify({ strategy: "merge", deleteBranch: true }) },
      );
    },
    onError: error => toast.add({ type: "error", title: "Merge failed", description: error.message }),
    onSuccess: async (res) => {
      toast.add({ title: res.contextUpdated && res.updatedStoryPath
          ? `Merged PR #${res.pullRequestNumber} and updated ${res.updatedStoryPath} in tandem.`
          : `Merged PR #${res.pullRequestNumber} in Forgejo.` });
      await Promise.all([
        client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "pull-requests"] }),
        client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "workbench", "threads"] }),
      ]);
    },
    onSettled: () => setMergingPr(null),
  });
  const prs = prsQuery.data?.pullRequests ?? [];
  const reviews = reviewsQuery.data ?? [];
  const stories = storiesQuery.data?.artifacts ?? [];

  const reviewsByPr = new Map<number, RevEngineReview[]>();
  const unattachedReviews: RevEngineReview[] = [];
  const knownPrNumbers = new Set(prs.map((p) => p.number));
  for (const review of reviews) {
    if (review.pullRequestNumber && knownPrNumbers.has(review.pullRequestNumber)) {
      const list = reviewsByPr.get(review.pullRequestNumber) ?? [];
      list.push(review);
      reviewsByPr.set(review.pullRequestNumber, list);
    } else {
      unattachedReviews.push(review);
    }
  }

  const prGroups = stories
    .map((story) => ({
      story,
      prs: prs.filter(
        (pr) =>
          pr.body.includes(story.path)
          || (story.id ? pr.headRef.toLowerCase().includes(story.id.slice(0, 16).toLowerCase()) : false),
      ),
    }))
    .filter((g) => g.prs.length > 0);
  const groupedPrNumbers = new Set(prGroups.flatMap((g) => g.prs.map((p) => p.number)));
  const ungroupedPrs = prs.filter((pr) => !groupedPrNumbers.has(pr.number));

  const renderReviewBlock = (review: RevEngineReview) => {
    const openCount = review.findings.filter((f) => f.decision === "open").length;
    const fixedCount = review.findings.filter((f) => f.decision === "fixed").length;
    return (
      <div key={review.id} className="flex flex-col gap-2.5 rounded-md border bg-muted/30 p-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={openCount > 0 ? "destructive" : "secondary"}>
              {openCount > 0 ? `${openCount} open` : "No open findings"}
            </Badge>
            {fixedCount > 0 ? <Badge variant="outline">{fixedCount} fixed</Badge> : null}
            <span className="font-mono text-xs text-muted-foreground">{review.model}</span>
          </div>
          <RelativeTime iso={review.createdAt} className="text-xs text-muted-foreground" />
        </div>
        <p className="font-medium leading-snug">{review.mergeAdvice}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{review.summary}</p>
        {review.findings.length > 0 ? (
          <details className="pt-1">
            <summary className="cursor-pointer text-xs font-medium text-primary hover:underline">
              Show {review.findings.length} review {review.findings.length === 1 ? "finding" : "findings"}
            </summary>
            <div className="mt-2.5 flex flex-col gap-2">
              {review.findings.map((finding) => (
                <div key={finding.id} className="flex flex-col gap-1.5 rounded-md border bg-card p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={severityVariant(finding.severity)} className="capitalize">{finding.severity}</Badge>
                      <span className="font-medium text-foreground">{finding.title}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline" className="capitalize">{finding.decision}</Badge>
                      {finding.decision === "open" ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-xs"
                            disabled={decideFindingMutation.isPending}
                            onClick={() => decideFindingMutation.mutate({ findingId: finding.id, decision: "fixed" })}
                          >
                            Mark fixed
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-xs"
                            disabled={decideFindingMutation.isPending}
                            onClick={() => decideFindingMutation.mutate({ findingId: finding.id, decision: "dismissed" })}
                          >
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
          </details>
        ) : null}
      </div>
    );
  };

  const renderPrRow = (pr: WorkspacePullRequest) => {
    const attached = reviewsByPr.get(pr.number) ?? [];
    const latestReview = attached[0] ?? null;
    return (
      <div key={pr.number} className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <a href={browserForgejoUrl(pr.url)} target="_blank" rel="noreferrer" className="font-semibold text-foreground hover:text-primary hover:underline">
                #{pr.number} {pr.title}
              </a>
              <Badge variant={pr.state === "open" ? "default" : "outline"} className="capitalize">{pr.state}</Badge>
            </div>
            <p className="mt-1 font-mono text-xs text-muted-foreground">{pr.headRef} into {pr.baseRef}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {pr.state === "open" ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={reviewPrMutation.isPending}
                  onClick={() => reviewPrMutation.mutate(pr.number)}
                >
                  {reviewingPr === pr.number ? "Reviewing..." : latestReview ? "Re-run review" : "Review PR"}
                </Button>
                <Button
                  size="sm"
                  disabled={mergePrMutation.isPending}
                  onClick={() => mergePrMutation.mutate(pr.number)}
                >
                  {mergingPr === pr.number ? "Merging..." : "Merge PR and update story"}
                </Button>
              </>
            ) : null}
          </div>
        </div>
        {latestReview ? (
          <div className="flex flex-col gap-2">
            {renderReviewBlock(latestReview)}
            {attached.length > 1 ? (
              <details className="text-xs">
                <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                  {attached.length - 1} earlier {attached.length - 1 === 1 ? "review" : "reviews"}
                </summary>
                <div className="mt-2 flex flex-col gap-2">
                  {attached.slice(1).map(renderReviewBlock)}
                </div>
              </details>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No AI code review on this pull request yet.</p>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-8">
      <Card>
        <CardHeader className="border-b pb-4">
          <CardTitle className="text-base font-semibold tracking-tight">Pull requests &amp; reviews ({prs.length})</CardTitle>
          <CardDescription>
            {prsQuery.data?.repositoryFullName
              ? `Repository: ${prsQuery.data.repositoryFullName}`
              : "Connect a Forgejo application repository in Sources to track pull requests."}
          </CardDescription>
          <CardAction className="flex flex-wrap items-center gap-2">
            <WorkspaceModelPicker
              workspaceId={workspaceId}
              api={api}
              value={selectedModel}
              onChange={setSelectedModel}
              disabled={reviewPrMutation.isPending}
            />
            <Link to="/workspaces/$workspaceId/workbench" params={{ workspaceId }} className={buttonVariants({ size: "sm", variant: "outline" })}>
              Open workbench
            </Link>
            {prsQuery.data?.repositoryUrl ? (
              <a href={browserForgejoUrl(`${prsQuery.data.repositoryUrl}/pulls`)} target="_blank" rel="noreferrer" className={buttonVariants({ size: "sm", variant: "ghost" })}>
                Open in Forgejo
              </a>
            ) : null}
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-6 pt-5">
          {reviewPrMutation.isError ? (
            <Alert variant="destructive"><AlertTitle>Code review failed</AlertTitle><AlertDescription>{reviewPrMutation.error.message}</AlertDescription></Alert>
          ) : null}
          {prGroups.map(({ story, prs: storyPrs }) => (
            <div key={story.path} className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2 border-b pb-2">
                <span className="text-sm font-semibold text-foreground">{story.title ?? story.path}</span>
                {story.status ? <Badge variant="secondary" className="capitalize">{story.status}</Badge> : null}
              </div>
              <div className="flex flex-col gap-3">
                {storyPrs.map(renderPrRow)}
              </div>
            </div>
          ))}
          {ungroupedPrs.length > 0 ? (
            <div className="flex flex-col gap-3">
              {prGroups.length > 0 ? <span className="text-xs font-medium text-muted-foreground">Other pull requests</span> : null}
              {ungroupedPrs.map(renderPrRow)}
            </div>
          ) : null}
          {prs.length === 0 ? <p className="text-sm text-muted-foreground">No pull requests yet. Open a story and start coding in a worktree.</p> : null}
        </CardContent>
      </Card>

      {unattachedReviews.length > 0 ? (
        <Card>
          <CardHeader className="border-b pb-4">
            <CardTitle className="text-base font-semibold tracking-tight">Other code reviews ({unattachedReviews.length})</CardTitle>
            <CardDescription>Reviews recorded outside an open pull request.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 pt-4">
            {unattachedReviews.map(renderReviewBlock)}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
