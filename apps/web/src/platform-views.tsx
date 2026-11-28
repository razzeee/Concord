import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { FormattedMessage, splitInstruction } from "@/formatted-message";
import { InteractiveWorkbenchPanel } from "@/interactive-workbench-view";
import type {
  AgentProfile,
  AgentSkill,
  AgentSkillUseCase,
  AgentsViewAnalytics,
  AgentsViewSearchHit,
  AnalysisSession,
  AnalysisSessionEvent,
  AnalysisSessionFinding,
  Capability,
  CommandReceipt,
  CreateAgentProfile,
  CreateAgentSkill,
  CreateAnalysisSessionRequest,
  CreatedMcpToken,
  DiscoveredAgentModels,
  DraftAiReviewResponse,
  ImplementStoryResponse,
  McpToken,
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
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs.js";
import { Textarea } from "./components/ui/textarea.js";

type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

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
const pageTitle = "text-2xl sm:text-[1.75rem] font-semibold tracking-tight leading-tight";
const pagePad = "min-w-0 px-5 py-6 sm:px-8 sm:py-7 pb-20";

function severityVariant(severity: RevEngineFinding["severity"]) {
  if (severity === "critical" || severity === "high") return "destructive" as const;
  if (severity === "medium") return "default" as const;
  return "outline" as const;
}

function statusVariant(status: AnalysisSession["status"]) {
  if (status === "failed") return "destructive" as const;
  if (status === "completed") return "default" as const;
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
  const [skillMode, setSkillMode] = useState<"import" | "manual">("import");
  const [skillSyncMsg, setSkillSyncMsg] = useState<string | null>(null);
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
        {/* Add agent profile */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold tracking-tight">Add AI agent profile</CardTitle>
            <CardDescription>Owners can add a shared workspace bot. Anyone can add a personal agent only they can use. Keys are encrypted and never shown again.</CardDescription>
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
                    <FieldLabel htmlFor="agent-model">Model</FieldLabel>
                    {discoveredModels.length > 0 ? (
                      <NativeSelect id="agent-model" value={modelInput} onChange={(e) => setModelInput(e.target.value)}>
                        {discoveredModels.map((m) => (
                          <NativeSelectOption key={m.id} value={m.id}>{m.name === m.id ? m.id : `${m.name} (${m.id})`}</NativeSelectOption>
                        ))}
                      </NativeSelect>
                    ) : (
                      <Input id="agent-model" name="model" value={modelInput} onChange={(e) => setModelInput(e.target.value)} placeholder="Discover or enter model ID" required />
                    )}
                  </Field>
                </div>
                {createAgent.isError ? (
                  <Alert variant="destructive"><AlertTitle>Error</AlertTitle><AlertDescription>{createAgent.error.message}</AlertDescription></Alert>
                ) : null}
                <Button type="submit" disabled={createAgent.isPending} className="w-fit">
                  {createAgent.isPending ? "Saving..." : "Save agent profile"}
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
            <CardDescription>Import skills from skills.sh / GitHub (tracked with SHA-256 hashes for updates) or write custom Markdown instructions.</CardDescription>
            <CardAction className="flex gap-1.5">
              <Button type="button" size="sm" variant={skillMode === "import" ? "default" : "outline"} onClick={() => setSkillMode("import")}>skills.sh / GitHub</Button>
              <Button type="button" size="sm" variant={skillMode === "manual" ? "default" : "outline"} onClick={() => setSkillMode("manual")}>Manual</Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            {skillMode === "import" ? (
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

export function DraftAiReviewCard({ workspaceId, draftId, draftUpdatedAt, api }: { workspaceId: string; draftId: string; draftUpdatedAt: string; api: ApiFn }) {
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [modelOverride, setModelOverride] = useState("");
  const agentsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "agents"],
    queryFn: () => api<AgentProfile[]>(`/api/workspaces/${workspaceId}/agents`),
  });
  const enabledAgents = (agentsQuery.data ?? []).filter((a) => a.enabled);
  const reviewMutation = useMutation({
    mutationFn: () => api<DraftAiReviewResponse>(`/api/workspaces/${workspaceId}/drafts/${draftId}/ai-review`, {
      method: "POST",
      body: JSON.stringify({
        ...(selectedAgentId ? { agentProfileId: selectedAgentId } : {}),
        ...(modelOverride.trim() ? { model: modelOverride.trim() } : {}),
      }),
    }),
  });
  const result = reviewMutation.data;
  const isStale = Boolean(result && result.draftUpdatedAt !== draftUpdatedAt);

  return (
    <Card className="mt-6">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold tracking-tight">AI story review</CardTitle>
        <CardDescription>Review your saved draft against the workspace's codebase and existing product context for feasibility and recommendations.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {enabledAgents.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect value={selectedAgentId} onChange={(e) => { setSelectedAgentId(e.target.value); setModelOverride(""); }} className="min-w-[180px] flex-1">
              <NativeSelectOption value="">Default workspace agent ({enabledAgents[0]!.name})</NativeSelectOption>
              {enabledAgents.map((a) => (
                <NativeSelectOption key={a.id} value={a.id}>{a.name} ({a.provider}/{a.model})</NativeSelectOption>
              ))}
            </NativeSelect>
            <Input
              aria-label="Model override for AI story review"
              value={modelOverride}
              onChange={(e) => setModelOverride(e.target.value)}
              placeholder="Model override..."
              className="w-40 font-mono text-xs"
            />
            <Button type="button" variant="outline" disabled={reviewMutation.isPending} onClick={() => reviewMutation.mutate()}>
              {reviewMutation.isPending ? "Reviewing draft..." : "Review with AI"}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No enabled AI agent configured yet. Add a workspace bot or personal agent in{" "}
            <Link to="/workspaces/$workspaceId/agents" params={{ workspaceId }} className="text-primary underline">Agents &amp; MCP</Link>.
          </p>
        )}

        {reviewMutation.isError ? (
          <Alert variant="destructive"><AlertTitle>Review failed</AlertTitle><AlertDescription>{reviewMutation.error.message}</AlertDescription></Alert>
        ) : null}

        {result ? (
          <div className="space-y-4 border-t pt-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant={result.feasibility === "high_risk" ? "destructive" : result.feasibility === "ready" ? "default" : "outline"}>
                {result.feasibility.replaceAll("_", " ")}
              </Badge>
              <span className="font-mono text-xs text-muted-foreground">
                {result.provider}/{result.model}
                {result.codeRevision ? ` · code ${result.codeRevision.slice(0, 8)}` : " · no code indexed"}
              </span>
            </div>
            {isStale ? (
              <p className="text-xs text-muted-foreground">This draft was saved again after this review ran. Re-run to review the latest version.</p>
            ) : null}
            <p className="leading-relaxed">{result.summary}</p>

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
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [modelOverride, setModelOverride] = useState("");
  const [extraInstruction, setExtraInstruction] = useState("");
  const agentsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "agents"],
    queryFn: () => api<AgentProfile[]>(`/api/workspaces/${workspaceId}/agents`),
  });
  const prsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "pull-requests"],
    queryFn: () => api<WorkspacePullRequestList>(`/api/workspaces/${workspaceId}/pull-requests`),
  });
  const enabledAgents = (agentsQuery.data ?? []).filter((a) => a.enabled);
  const startInteractiveMutation = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/workspaces/${workspaceId}/workbench/threads`, {
      method: "POST",
      body: JSON.stringify({
        title: `Implement: ${title}`,
        storyArtifactId: artifactId,
        storyPath: path,
        prompt: [
          `Implement the product story "${title}" (${path}) in this git worktree.`,
          "Match any linked Penpot design boards and verify your changes before finishing.",
          ...(extraInstruction.trim() ? [`Additional guidance: ${extraInstruction.trim()}`] : []),
        ].join("\n\n"),
        ...(selectedAgentId ? { agentProfileId: selectedAgentId } : {}),
        ...(modelOverride.trim() ? { model: modelOverride.trim() } : {}),
      }),
    }),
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
        ...(selectedAgentId ? { agentProfileId: selectedAgentId } : {}),
        ...(modelOverride.trim() ? { model: modelOverride.trim() } : {}),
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
              <NativeSelect value={selectedAgentId} onChange={(e) => { setSelectedAgentId(e.target.value); setModelOverride(""); }} className="min-w-[200px] flex-1">
                <NativeSelectOption value="">Default agent ({enabledAgents[0]!.name} · {enabledAgents[0]!.model})</NativeSelectOption>
                {enabledAgents.map((a) => (
                  <NativeSelectOption key={a.id} value={a.id}>{a.name} ({a.provider}/{a.model})</NativeSelectOption>
                ))}
              </NativeSelect>
              <Input
                aria-label="Model override for implementation run"
                value={modelOverride}
                onChange={(e) => setModelOverride(e.target.value)}
                placeholder="Model override..."
                className="w-44 font-mono text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={extraInstruction}
                onChange={(e) => setExtraInstruction(e.target.value)}
                placeholder="Optional guidance (target module, test style, constraints)..."
                className="min-w-[220px] flex-1"
              />
              <Button type="button" disabled={startInteractiveMutation.isPending} onClick={() => startInteractiveMutation.mutate()}>
                {startInteractiveMutation.isPending ? "Creating worktree..." : "Start coding in worktree"}
              </Button>
              <Button type="button" variant="outline" disabled={implementMutation.isPending} onClick={() => implementMutation.mutate()}>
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

export function StoryDesignLinksCard({
  workspaceId,
  storyArtifactId,
  canEdit,
  api,
}: {
  workspaceId: string;
  storyArtifactId: string;
  canEdit: boolean;
  api: ApiFn;
}) {
  const client = useQueryClient();
  const [selectedKey, setSelectedKey] = useState("");
  const queryKey = ["workspaces", workspaceId, "stories", storyArtifactId, "design-links"] as const;
  const linksQuery = useQuery({
    queryKey,
    queryFn: () => api<{ links: StoryDesignLinkItem[]; availableObjects: AvailablePenpotObject[] }>(
      `/api/workspaces/${workspaceId}/stories/${encodeURIComponent(storyArtifactId)}/design-links`,
    ),
  });

  const linkMutation = useMutation({
    mutationFn: ({ penpotSourceId, penpotObjectId }: { penpotSourceId: string; penpotObjectId: string }) =>
      api(`/api/workspaces/${workspaceId}/stories/${encodeURIComponent(storyArtifactId)}/design-links`, {
        method: "POST",
        body: JSON.stringify({ penpotSourceId, penpotObjectId }),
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
  const available = linksQuery.data?.availableObjects ?? [];
  const linkedIds = new Set(links.map((l) => `${l.penpotSourceId}:${l.penpotObjectId}`));
  const unlinked = available.filter((obj) => !linkedIds.has(`${obj.penpotSourceId}:${obj.penpotObjectId}`));

  if (available.length === 0 && links.length === 0) return null;

  return (
    <Card className="bg-card">
      <CardHeader className="border-b pb-4">
        <CardTitle className="text-base font-semibold tracking-tight">Linked Penpot designs</CardTitle>
        <CardDescription>
          Attach Penpot boards or components to this story. Linked boards are pinned to a snapshot and automatically included in AI reviews, analysis sessions, and implementation PRs.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-5">
        {links.length > 0 ? (
          <div className="space-y-2.5">
            {links.map((link) => (
              <div key={link.id} className="flex flex-wrap items-center justify-between gap-3 rounded-sm border p-3 text-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="capitalize">{link.objectKind}</Badge>
                    <a href={browserPenpotUrl(link.sourceUrl)} target="_blank" rel="noreferrer" className="font-medium text-primary underline">
                      {link.objectName}
                    </a>
                    {link.stale ? <Badge variant="destructive">Design updated since pinned</Badge> : null}
                  </div>
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    Pinned snapshot: {link.pinnedSnapshotId?.slice(0, 8) ?? "latest"}
                  </p>
                </div>
                {canEdit ? (
                  <div className="flex items-center gap-2">
                    {link.stale ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={linkMutation.isPending}
                        onClick={() => linkMutation.mutate({ penpotSourceId: link.penpotSourceId, penpotObjectId: link.penpotObjectId })}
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
        ) : (
          <p className="text-sm text-muted-foreground">No Penpot boards explicitly linked yet (workspace Penpot boards are still provided as general design context).</p>
        )}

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
                  <NativeSelectOption key={`${obj.penpotSourceId}:${obj.penpotObjectId}`} value={`${obj.penpotSourceId}:${obj.penpotObjectId}`}>
                    [{obj.objectKind}] {obj.objectName} ({obj.sourceName})
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Button
              size="sm"
              disabled={!selectedKey || linkMutation.isPending}
              onClick={() => {
                const [penpotSourceId, penpotObjectId] = selectedKey.split(":");
                if (penpotSourceId && penpotObjectId) {
                  linkMutation.mutate({ penpotSourceId, penpotObjectId });
                }
              }}
            >
              {linkMutation.isPending ? "Linking..." : "Link design"}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ==================== 7. DELIVERY HUB (PRS & ATTACHED CODE REVIEWS) ====================

export function DeliveryHubView({ workspaceId, api }: { workspaceId: string; api: ApiFn }) {
  const client = useQueryClient();
  const [reviewingPr, setReviewingPr] = useState<number | null>(null);
  const [mergingPr, setMergingPr] = useState<number | null>(null);
  const [mergeResult, setMergeResult] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [modelOverride, setModelOverride] = useState("");

  const agentsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "agents"],
    queryFn: () => api<AgentProfile[]>(`/api/workspaces/${workspaceId}/agents`),
  });
  const enabledAgents = (agentsQuery.data ?? []).filter((a) => a.enabled);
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
          ...(selectedAgentId ? { agentProfileId: selectedAgentId } : {}),
          ...(modelOverride.trim() ? { model: modelOverride.trim() } : {}),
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
      setMergeResult(null);
      return api<{ merged: boolean; pullRequestNumber: number; contextUpdated: boolean; updatedStoryPath: string | null }>(
        `/api/workspaces/${workspaceId}/pull-requests/${pullRequestNumber}/merge`,
        { method: "POST", body: JSON.stringify({ strategy: "merge", deleteBranch: true }) },
      );
    },
    onSuccess: async (res) => {
      setMergeResult(
        res.contextUpdated && res.updatedStoryPath
          ? `Merged PR #${res.pullRequestNumber} and updated ${res.updatedStoryPath} in tandem.`
          : `Merged PR #${res.pullRequestNumber} in Forgejo.`,
      );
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
          <span className="text-xs text-muted-foreground">{new Date(review.createdAt).toLocaleString()}</span>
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
            {enabledAgents.length > 0 ? (
              <>
                <NativeSelect
                  aria-label="Review agent"
                  value={selectedAgentId}
                  onChange={(e) => { setSelectedAgentId(e.target.value); setModelOverride(""); }}
                  className="h-8 max-w-[180px] text-xs"
                >
                  <NativeSelectOption value="">Default ({enabledAgents[0]!.name})</NativeSelectOption>
                  {enabledAgents.map((a) => (
                    <NativeSelectOption key={a.id} value={a.id}>{a.name} ({a.model})</NativeSelectOption>
                  ))}
                </NativeSelect>
                <Input
                  aria-label="Review model override"
                  value={modelOverride}
                  onChange={(e) => setModelOverride(e.target.value)}
                  placeholder="Model override..."
                  className="h-8 w-36 font-mono text-xs"
                />
              </>
            ) : null}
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
          {mergeResult ? (
            <Alert><AlertTitle>PR merged in tandem</AlertTitle><AlertDescription>{mergeResult}</AlertDescription></Alert>
          ) : null}
          {mergePrMutation.isError ? (
            <Alert variant="destructive"><AlertTitle>PR merge failed</AlertTitle><AlertDescription>{mergePrMutation.error.message}</AlertDescription></Alert>
          ) : null}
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
