import {
  omitUndefined,
  WORKSPACE_PROMPT_DEFINITIONS,
} from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { browserForgeUrl } from "@/lib/git-forge";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  BarChart3Icon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FileCode2Icon,
  KeyRoundIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
  Trash2Icon,
  UserIcon,
  XIcon,
} from "lucide-react";
import type {
  AgentProfile,
  AgentSkill,
  AgentSkillUseCase,
  Capability,
  McpToken,
  UpdateAgentProfile,
  Workspace,
  WorkspacePrompt,
  WorkspacePromptKey,
} from "@concord/contracts";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { WorkspaceAccessTokensSection } from "@/components/workspace-access-tokens-section";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  RichCombobox,
  type RichComboboxOption,
} from "@/components/rich-combobox";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { pagePad, pageTitle, RequestErrorAlert } from "@/lib/page-primitives";
import { isAgentsTab, type AgentsTab } from "@/lib/workspace-route";
import { AgentsViewSection, AiUsagePanel } from "./ai-usage";

const USE_CASES: readonly { value: AgentSkillUseCase; label: string }[] = [
  { value: "po", label: "PO / Stories" },
  { value: "implementation", label: "Implementation" },
  { value: "review", label: "Code review" },
  { value: "analysis", label: "Analysis" },
  { value: "design", label: "Design" },
];

const USE_CASE_LABEL: Record<AgentSkillUseCase, string> = {
  po: "PO / Stories",
  implementation: "Implementation",
  review: "Code review",
  analysis: "Analysis",
  design: "Design",
};

const ENDPOINT_PRESETS: readonly { label: string; url: string }[] = [
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { label: "OpenAI", url: "https://api.openai.com/v1" },
  { label: "Anthropic", url: "https://api.anthropic.com" },
  { label: "Ollama", url: "http://host.docker.internal:11434/v1" },
];

const BUILT_IN_PROVIDERS = new Set([
  "openrouter",
  "openai",
  "anthropic",
  "ollama",
]);

const MCP_TOOLS = [
  "workspace_overview",
  "search_artifacts",
  "get_artifact",
  "search_code",
  "list_code_reviews",
  "list_skills",
  "list_agent_profiles",
  "record_code_review",
  "list_penpot_designs",
  "create_penpot_mockup",
  "list_workbench_threads",
  "get_workbench_thread",
  "start_workbench_thread",
  "send_workbench_message",
  "wait_for_workbench_thread",
  "abort_workbench_thread",
] as const;

function errorToast(title: string) {
  return (error: { message: string }) => {
    toast({
      type: "error",
      title,
      description: error.message,
    });
  };
}

function StatusDotPill({
  active,
  activeLabel = "Enabled",
  inactiveLabel = "Disabled",
}: {
  active: boolean;
  activeLabel?: string;
  inactiveLabel?: string;
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[0.7rem] font-medium whitespace-nowrap ${
        active
          ? "border-success/25 bg-success/10 text-success"
          : "border-border bg-muted/60 text-muted-foreground"
      }`}
    >
      <span
        aria-hidden
        className={`size-1.5 rounded-full ${active ? "bg-success" : "bg-muted-foreground/50"}`}
      />
      {active ? activeLabel : inactiveLabel}
    </span>
  );
}

function CopyTextButton({
  value,
  label,
  text,
  onCopyError,
}: {
  value: string;
  label: string;
  text?: string;
  onCopyError?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast({ title: `Copied ${label}` });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onCopyError?.();
      toast({
        title: "Copy failed",
        description: "Select and copy the value manually.",
      });
    }
  };
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => void copy()}
      aria-label={`Copy ${label}`}
    >
      {copied ? (
        <CheckIcon className="size-3.5 text-success" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
      {text ? (copied ? "Copied" : text) : null}
    </Button>
  );
}

function UseCaseSelector({
  selected,
  onChange,
}: {
  selected: AgentSkillUseCase[];
  onChange: (next: AgentSkillUseCase[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {USE_CASES.map(({ value, label }) => {
        const active = selected.includes(value);
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            onClick={() =>
              onChange(
                active
                  ? selected.filter((item) => item !== value)
                  : [...selected, value],
              )
            }
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              active
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            }`}
          >
            <span
              aria-hidden
              className={`inline-flex size-3.5 items-center justify-center rounded-[3px] border ${
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-input bg-background"
              }`}
            >
              {active ? <CheckIcon className="size-2.5" /> : null}
            </span>
            {label}
          </button>
        );
      })}
    </div>
  );
}

export function WorkspaceAgentsView({
  workspace,
  workspaceId,
  activeTab,
  onTabChange,
}: {
  workspace: Workspace | undefined;
  workspaceId: string;
  activeTab: AgentsTab;
  onTabChange: (tab: AgentsTab) => void;
}) {
  const agentsQuery = concord.useGetApiWorkspacesWorkspaceIdAgents(workspaceId);
  const skillsQuery = concord.useGetApiWorkspacesWorkspaceIdSkills(workspaceId);
  const promptsQuery =
    concord.useGetApiWorkspacesWorkspaceIdPrompts(workspaceId);

  const activeProvidersCount = (agentsQuery.data ?? []).filter(
    (a) => a.enabled,
  ).length;
  const totalProvidersCount = agentsQuery.data?.length ?? 0;
  const totalSkillsCount = skillsQuery.data?.length ?? 0;
  const customizedPromptsCount = (promptsQuery.data ?? []).filter(
    (p) => p.isCustomized,
  ).length;
  const isArchived = Boolean(workspace?.archivedAt);
  const canManageBots =
    !isArchived && Boolean(workspace?.actions.includes("workspace.setup"));
  const canManagePersonalAgents =
    !isArchived &&
    Boolean(
      workspace?.actions.includes("engineering.use") ||
      workspace?.actions.includes("product.use"),
    );
  const canManageAiAssets = canManageBots || canManagePersonalAgents;
  const hash = useLocation({ select: (location) => location.hash });
  useEffect(() => {
    if (
      activeTab === "connections" &&
      (hash === "mcp-server" || hash === "workbench-clients")
    ) {
      document.getElementById(hash)?.scrollIntoView();
    }
  }, [activeTab, hash]);

  return (
    <section className={`${pagePad} max-w-6xl`}>
      {/* Page Header */}
      <header className="flex flex-col gap-4 pb-6 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className={pageTitle}>Agents &amp; skills</h1>
          <p className="mt-1.5 max-w-[66ch] text-sm leading-6 text-muted-foreground">
            Manage AI providers, usage, reusable workspace skills, workflow
            prompts, and connections to external clients.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs sm:pt-1">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground">
            <span
              aria-hidden
              className={`size-1.5 rounded-full ${activeProvidersCount > 0 ? "bg-success" : "bg-muted-foreground/50"}`}
            />
            <span className="tabular-nums">
              {activeProvidersCount} active provider
              {activeProvidersCount === 1 ? "" : "s"}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-muted-foreground tabular-nums">
            <SparklesIcon className="size-3.5" />
            {totalSkillsCount} skill{totalSkillsCount === 1 ? "" : "s"}
          </span>
        </div>
      </header>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (isAgentsTab(value)) {
            onTabChange(value);
          }
        }}
        className="gap-6"
      >
        <div className="border-b border-border/80">
          <TabsList
            variant="line"
            className="h-auto w-full justify-start gap-2 overflow-x-auto p-0 sm:gap-6"
          >
            <TabsTrigger
              value="providers"
              className="flex-none rounded-none px-1 pb-3 pt-1 text-sm after:bottom-0! after:bg-primary!"
            >
              <BotIcon className="size-4" />
              <span>Providers</span>
              <span className="rounded-full bg-muted px-1.5 py-0.25 text-[0.7rem] font-medium text-muted-foreground tabular-nums">
                {totalProvidersCount}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="usage"
              className="flex-none rounded-none px-1 pb-3 pt-1 text-sm after:bottom-0! after:bg-primary!"
            >
              <BarChart3Icon className="size-4" />
              <span>Usage</span>
            </TabsTrigger>
            <TabsTrigger
              value="skills"
              className="flex-none rounded-none px-1 pb-3 pt-1 text-sm after:bottom-0! after:bg-primary!"
            >
              <SparklesIcon className="size-4" />
              <span>Skills</span>
              <span className="rounded-full bg-muted px-1.5 py-0.25 text-[0.7rem] font-medium text-muted-foreground tabular-nums">
                {totalSkillsCount}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="prompts"
              className="flex-none rounded-none px-1 pb-3 pt-1 text-sm after:bottom-0! after:bg-primary!"
            >
              <FileCode2Icon className="size-4" />
              <span>Workflow prompts</span>
              {customizedPromptsCount > 0 ? (
                <span className="rounded-full bg-pin-surface px-1.5 py-0.25 text-[0.7rem] font-medium text-pin tabular-nums">
                  {customizedPromptsCount} edited
                </span>
              ) : (
                <span className="rounded-full bg-muted px-1.5 py-0.25 text-[0.7rem] font-medium text-muted-foreground tabular-nums">
                  {promptsQuery.data?.length ??
                    WORKSPACE_PROMPT_DEFINITIONS.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="connections"
              className="flex-none rounded-none px-1 pb-3 pt-1 text-sm after:bottom-0! after:bg-primary!"
            >
              <PlugIcon className="size-4" />
              <span>Connections</span>
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="providers">
          <ProvidersTab
            workspace={workspace}
            workspaceId={workspaceId}
            agents={agentsQuery.data ?? []}
            loading={agentsQuery.isPending}
            isArchived={isArchived}
            canManageBots={canManageBots}
            canManagePersonalAgents={canManagePersonalAgents}
          />
        </TabsContent>

        <TabsContent value="usage" className="space-y-8">
          <AiUsagePanel
            workspaceId={workspaceId}
            canViewWorkspace={workspace?.actions.includes("workspace.setup")}
          />
          <AgentsViewSection
            key={workspaceId}
            workspaceId={workspaceId}
            isArchived={isArchived}
          />
        </TabsContent>

        <TabsContent value="skills">
          <SkillsTab
            workspaceId={workspaceId}
            skills={skillsQuery.data ?? []}
            loading={skillsQuery.isPending}
            canManage={canManageAiAssets}
            isArchived={isArchived}
          />
        </TabsContent>

        <TabsContent value="prompts">
          <WorkflowPromptsTab
            workspaceId={workspaceId}
            prompts={promptsQuery.data ?? []}
            loading={promptsQuery.isPending}
            canManage={canManageAiAssets}
            isArchived={isArchived}
          />
        </TabsContent>

        <TabsContent value="connections" className="space-y-8">
          <WorkspaceAccessTokensSection
            key={workspaceId}
            workspaceId={workspaceId}
            canManageMembers={
              workspace?.actions.includes("members.manage") ?? false
            }
            isArchived={isArchived}
          />
          <McpServerSection workspaceId={workspaceId} isArchived={isArchived} />
        </TabsContent>
      </Tabs>
    </section>
  );
}

/* ==================== TAB 1: PROVIDERS ==================== */

type DiscoveredModel = { id: string; name: string };

type ProviderConnectionState = {
  endpointUrl: string;
  setEndpointUrl: (value: string) => void;
  apiKeyInput: string;
  setApiKeyInput: (value: string) => void;
  clearCredential: boolean;
  setClearCredential: (value: boolean) => void;
  providerInput: string;
  setProviderInput: (value: string) => void;
  modelInput: string;
  setModelInput: (value: string) => void;
  discoveredModels: DiscoveredModel[];
  setDiscoveredModels: (models: DiscoveredModel[]) => void;
  normalized: () => {
    baseUrl: string | null;
    provider: string;
    model: string;
    credential: string | null | undefined;
  };
  resetAfterSave: () => void;
};

function useProviderConnectionState(initial: {
  endpointUrl: string;
  provider: string;
  model: string;
}): ProviderConnectionState {
  const [endpointUrl, setEndpointUrl] = useState(initial.endpointUrl);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [clearCredential, setClearCredential] = useState(false);
  const [providerInput, setProviderInput] = useState(initial.provider);
  const [modelInput, setModelInput] = useState(initial.model);
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModel[]>(
    [],
  );

  return {
    endpointUrl,
    setEndpointUrl,
    apiKeyInput,
    setApiKeyInput,
    clearCredential,
    setClearCredential,
    providerInput,
    setProviderInput,
    modelInput,
    setModelInput,
    discoveredModels,
    setDiscoveredModels,
    normalized: () => {
      const trimmedCred = apiKeyInput.trim();
      return {
        baseUrl: endpointUrl.trim() || null,
        provider: providerInput.trim() || "openai-compatible",
        model: modelInput.trim(),
        credential: trimmedCred
          ? trimmedCred
          : clearCredential
            ? null
            : undefined,
      };
    },
    resetAfterSave: () => {
      setApiKeyInput("");
      setClearCredential(false);
      setDiscoveredModels([]);
    },
  };
}

function ProvidersTab({
  workspace,
  workspaceId,
  agents,
  loading,
  isArchived,
  canManageBots,
  canManagePersonalAgents,
}: {
  workspace: Workspace | undefined;
  workspaceId: string;
  agents: AgentProfile[];
  loading: boolean;
  isArchived: boolean;
  canManageBots: boolean;
  canManagePersonalAgents: boolean;
}) {
  const client = useQueryClient();
  const agentsKey =
    concord.getGetApiWorkspacesWorkspaceIdAgentsQueryKey(workspaceId);
  const agentsModelsKey =
    concord.getGetApiWorkspacesWorkspaceIdAgentsModelsQueryKey(workspaceId);
  const invalidateAgents = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: agentsKey }),
      client.invalidateQueries({ queryKey: agentsModelsKey }),
    ]);
  };
  const canManageProviders = canManageBots || canManagePersonalAgents;

  const [composerOpen, setComposerOpen] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const editingAgent = agents.find((a) => a.id === editingAgentId) ?? null;
  const [scope, setScope] = useState<"workspace_bot" | "user_agent">(
    "user_agent",
  );
  const effectiveScope: "workspace_bot" | "user_agent" =
    scope === "workspace_bot" && !canManageBots && canManagePersonalAgents
      ? "user_agent"
      : scope === "user_agent" && !canManagePersonalAgents && canManageBots
        ? "workspace_bot"
        : scope;
  const connection = useProviderConnectionState({
    endpointUrl: "https://openrouter.ai/api/v1",
    provider: "",
    model: "",
  });

  const createAgent = concord.usePostApiWorkspacesWorkspaceIdAgents({
    mutation: {
      onSuccess: async () => {
        toast({ title: "AI provider saved" });
        setComposerOpen(false);
        await invalidateAgents();
      },
    },
  });

  const [pendingDeleteAgent, setPendingDeleteAgent] =
    useState<AgentProfile | null>(null);

  const toggleAgent = concord.usePatchApiWorkspacesWorkspaceIdAgentsAgentId({
    mutation: {
      onError: errorToast("Could not update provider"),
      onSuccess: async () => {
        await invalidateAgents();
      },
    },
  });
  function submitToggleAgent({
    id,
    enabled,
  }: {
    id: string;
    enabled: boolean;
  }) {
    toggleAgent.mutate({ workspaceId, agentId: id, data: { enabled } });
  }

  const deleteAgent = concord.useDeleteApiWorkspacesWorkspaceIdAgentsAgentId({
    mutation: {
      onError: errorToast("Could not remove provider"),
      onSuccess: async () => {
        setPendingDeleteAgent(null);
        toast({ title: "Provider removed" });
        await invalidateAgents();
      },
    },
  });

  const bots = agents.filter((a) => a.scope === "workspace_bot");
  const personal = agents.filter((a) => a.scope === "user_agent");
  const showForm =
    canManageProviders && (composerOpen || (!loading && agents.length === 0));

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[0.9375rem] font-semibold tracking-tight text-foreground">
            AI model providers
          </h2>
          <p className="text-xs text-muted-foreground">
            Connect an endpoint once and choose from its models across
            workflows. API keys are encrypted at rest.
          </p>
        </div>
        {canManageProviders && agents.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant={showForm ? "outline" : "default"}
            onClick={() => setComposerOpen((open) => !open)}
          >
            {showForm ? (
              <XIcon className="size-3.5" />
            ) : (
              <PlusIcon className="size-3.5" />
            )}
            {showForm ? "Close form" : "Connect provider"}
          </Button>
        ) : null}
      </div>

      {!canManageProviders ? (
        <p className="text-xs text-muted-foreground">
          {isArchived
            ? "Providers are read-only while this workspace is archived."
            : "Your workspace role has read-only access to AI providers."}
        </p>
      ) : null}

      {showForm ? (
        <div className="rounded-lg border border-border bg-card p-5">
          <div className="mb-4 flex items-center justify-between gap-3 border-b border-border/70 pb-3.5">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Connect AI provider
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Admins can add shared workspace bots; members can add private
                personal agents.
              </p>
            </div>
            {agents.length > 0 ? (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Close form"
                onClick={() => setComposerOpen(false)}
              >
                <XIcon className="size-4" />
              </Button>
            ) : null}
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              const normalized = connection.normalized();
              createAgent.mutate(
                {
                  workspaceId,
                  data: {
                    scope: effectiveScope,
                    name: String(data.get("name")),
                    provider: normalized.provider,
                    model: normalized.model,
                    ...(normalized.baseUrl
                      ? { baseUrl: normalized.baseUrl }
                      : {}),
                    ...(typeof normalized.credential === "string"
                      ? { credential: normalized.credential }
                      : {}),
                    enabled: true,
                    allowedCapabilities: (workspace?.capabilities ?? [
                      "core",
                    ]) as Capability[],
                  },
                },
                {
                  onSuccess: () => {
                    form.reset();
                    connection.resetAfterSave();
                  },
                },
              );
            }}
          >
            <FieldGroup className="gap-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="agent-scope">Agent type</FieldLabel>
                  <NativeSelect
                    id="agent-scope"
                    value={effectiveScope}
                    onChange={(e) =>
                      setScope(e.target.value as "workspace_bot" | "user_agent")
                    }
                  >
                    {canManagePersonalAgents ? (
                      <NativeSelectOption value="user_agent">
                        Personal agent (private to you)
                      </NativeSelectOption>
                    ) : null}
                    {canManageBots ? (
                      <NativeSelectOption value="workspace_bot">
                        Workspace bot (shared project agent)
                      </NativeSelectOption>
                    ) : null}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="agent-name">Name</FieldLabel>
                  <Input
                    id="agent-name"
                    name="name"
                    placeholder={
                      effectiveScope === "workspace_bot"
                        ? "Concord Workspace Bot"
                        : "My Coding Agent"
                    }
                    required
                  />
                </Field>
              </div>

              <ProviderConnectionFields
                workspaceId={workspaceId}
                idPrefix="agent"
                layout="wide"
                connection={connection}
                baseUrlRequired
                providerLabel="Provider (auto-detected)"
                discoverHint="Probe the endpoint to auto-fill provider and available models, or enter them manually below."
              />

              {createAgent.isError ? (
                <Alert variant="destructive">
                  <AlertTitle>Could not save provider</AlertTitle>
                  <AlertDescription>
                    {createAgent.error.message}
                  </AlertDescription>
                </Alert>
              ) : null}

              <div className="flex justify-end gap-2 pt-1">
                {agents.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setComposerOpen(false)}
                  >
                    Cancel
                  </Button>
                ) : null}
                <Button
                  type="submit"
                  size="sm"
                  disabled={createAgent.isPending}
                >
                  {createAgent.isPending ? "Saving..." : "Save provider"}
                </Button>
              </div>
            </FieldGroup>
          </form>
        </div>
      ) : null}

      {/* Configured Provider Ledgers */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <ProviderLedger
          title="Workspace bots"
          subtitle="Shared across members in this workspace."
          icon={<BotIcon className="size-4 text-muted-foreground" />}
          items={bots}
          canEdit={canManageBots}
          emptyText="No workspace bot configured yet."
          onEdit={(agent) => setEditingAgentId(agent.id)}
          onToggle={(id, enabled) => submitToggleAgent({ id, enabled })}
          onDelete={(agent) => setPendingDeleteAgent(agent)}
          busy={toggleAgent.isPending || deleteAgent.isPending}
        />
        <ProviderLedger
          title="My personal agents"
          subtitle="Private credentials visible only to your account."
          icon={<UserIcon className="size-4 text-muted-foreground" />}
          items={personal}
          canEdit={canManagePersonalAgents}
          emptyText="No personal agent configured yet."
          onEdit={(agent) => setEditingAgentId(agent.id)}
          onToggle={(id, enabled) => submitToggleAgent({ id, enabled })}
          onDelete={(agent) => setPendingDeleteAgent(agent)}
          busy={toggleAgent.isPending || deleteAgent.isPending}
        />
      </div>

      <EditAgentDialog
        workspaceId={workspaceId}
        agent={editingAgent}
        onClose={() => setEditingAgentId(null)}
        onSaved={invalidateAgents}
      />

      <ConfirmDialog
        open={pendingDeleteAgent !== null}
        onOpenChange={(open) => {
          if (!open) {
            deleteAgent.reset();
            setPendingDeleteAgent(null);
          }
        }}
        title="Delete AI provider?"
        description={
          pendingDeleteAgent
            ? `Remove "${pendingDeleteAgent.name}" (${pendingDeleteAgent.provider} / ${pendingDeleteAgent.model}) and its stored API key from this workspace?`
            : ""
        }
        confirmLabel="Delete provider"
        pending={deleteAgent.isPending}
        error={deleteAgent.error}
        onConfirm={() => {
          if (pendingDeleteAgent) {
            deleteAgent.mutate({
              workspaceId,
              agentId: pendingDeleteAgent.id,
            });
          }
        }}
      />
    </div>
  );
}

function EditAgentDialog({
  workspaceId,
  agent,
  onClose,
  onSaved,
}: {
  workspaceId: string;
  agent: AgentProfile | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  return (
    <Dialog
      open={Boolean(agent)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        {agent ? (
          <EditAgentForm
            key={agent.id}
            workspaceId={workspaceId}
            agent={agent}
            onClose={onClose}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ProviderConnectionFields({
  workspaceId,
  idPrefix,
  layout,
  connection,
  savedAgent,
  baseUrlRequired = false,
  providerLabel = "Provider",
  discoverHint,
}: {
  workspaceId: string;
  idPrefix: string;
  layout: "wide" | "stacked";
  connection: ProviderConnectionState;
  savedAgent?: Pick<AgentProfile, "id" | "baseUrl" | "hasCredential">;
  baseUrlRequired?: boolean;
  providerLabel?: string;
  discoverHint: string;
}) {
  const {
    endpointUrl,
    setEndpointUrl,
    apiKeyInput,
    setApiKeyInput,
    clearCredential,
    setClearCredential,
    providerInput,
    setProviderInput,
    modelInput,
    setModelInput,
    discoveredModels,
    setDiscoveredModels,
  } = connection;
  const hasSavedCredential = Boolean(savedAgent?.hasCredential);
  const discoverAgentId =
    savedAgent && !apiKeyInput.trim() && !clearCredential
      ? savedAgent.id
      : null;

  const discoverModels = concord.usePostApiWorkspacesWorkspaceIdAgentsDiscover({
    mutation: {
      onSuccess: (res) => {
        setProviderInput(res.provider);
        setEndpointUrl(res.baseUrl);
        setDiscoveredModels(res.models);
        if (
          res.models.length > 0 &&
          !res.models.some((m) => m.id === modelInput)
        ) {
          setModelInput(res.models[0]!.id);
        }
        toast({
          title: `Detected ${res.provider} (${res.models.length} models)`,
        });
      },
    },
  });

  const endpointField = (
    <Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldLabel htmlFor={`${idPrefix}-base-url`}>Endpoint URL</FieldLabel>
        <div className="flex flex-wrap gap-1">
          {ENDPOINT_PRESETS.map(({ label, url }) => {
            const active = endpointUrl.trim() === url;
            return (
              <button
                key={label}
                type="button"
                onClick={() => setEndpointUrl(url)}
                className={`rounded border px-2 py-0.5 text-[0.7rem] font-medium transition-colors ${
                  active
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
      <Input
        id={`${idPrefix}-base-url`}
        name="baseUrl"
        type="url"
        value={endpointUrl}
        onChange={(e) => setEndpointUrl(e.target.value)}
        placeholder="https://openrouter.ai/api/v1"
        className="font-mono text-xs"
        required={baseUrlRequired}
      />
    </Field>
  );

  const credentialField = (
    <Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldLabel htmlFor={`${idPrefix}-credential`}>API key</FieldLabel>
        {hasSavedCredential ? (
          clearCredential ? (
            <button
              type="button"
              onClick={() => setClearCredential(false)}
              className="text-xs font-medium text-primary hover:underline"
            >
              Keep saved key
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setClearCredential(true);
                setApiKeyInput("");
              }}
              className="text-xs text-muted-foreground hover:text-destructive"
            >
              Remove saved key
            </button>
          )
        ) : null}
      </div>
      <Input
        id={`${idPrefix}-credential`}
        name="credential"
        type="password"
        value={apiKeyInput}
        onChange={(e) => {
          setApiKeyInput(e.target.value);
          if (e.target.value.trim()) {
            setClearCredential(false);
          }
        }}
        placeholder={
          hasSavedCredential && !clearCredential
            ? "Leave blank to keep saved key"
            : "sk-... (optional for local endpoints)"
        }
      />
      {hasSavedCredential && clearCredential ? (
        <p className="text-xs text-destructive">
          Saved API key will be removed when you save.
        </p>
      ) : null}
    </Field>
  );

  const canDiscover = Boolean(endpointUrl.trim() || providerInput.trim());

  return (
    <>
      {layout === "wide" ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          {endpointField}
          {credentialField}
        </div>
      ) : (
        <>
          {endpointField}
          {credentialField}
        </>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-md border border-border/70 bg-muted/25 px-3.5 py-2.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={discoverModels.isPending || !canDiscover}
          onClick={() => {
            const trimmedBaseUrl = endpointUrl.trim();
            const trimmedProvider = providerInput.trim();
            const keepConfiguredProvider =
              Boolean(trimmedProvider) &&
              (!trimmedBaseUrl ||
                (savedAgent !== undefined &&
                  trimmedBaseUrl === (savedAgent.baseUrl ?? "").trim()));
            discoverModels.mutate({
              workspaceId,
              data: {
                ...(discoverAgentId ? { agentId: discoverAgentId } : {}),
                baseUrl: trimmedBaseUrl || null,
                provider: keepConfiguredProvider ? trimmedProvider : null,
                credential: apiKeyInput.trim() || null,
              },
            });
          }}
        >
          {discoverModels.isPending ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <PlugIcon className="size-3.5" />
          )}
          {discoverModels.isPending
            ? "Discovering..."
            : "Discover provider & models"}
        </Button>
        {discoveredModels.length > 0 ? (
          <span className="font-mono text-xs text-success">
            Detected {providerInput} ({discoveredModels.length} models)
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">{discoverHint}</span>
        )}
      </div>

      {discoverModels.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Discovery failed</AlertTitle>
          <AlertDescription>{discoverModels.error.message}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-provider`}>
            {providerLabel}
          </FieldLabel>
          <Input
            id={`${idPrefix}-provider`}
            name="provider"
            value={providerInput}
            onChange={(e) => setProviderInput(e.target.value)}
            placeholder="e.g. openrouter, openai, anthropic"
            className="font-mono text-xs"
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-model`}>Default model</FieldLabel>
          {discoveredModels.length > 0 ? (
            <RichCombobox
              id={`${idPrefix}-model`}
              value={modelInput}
              onValueChange={setModelInput}
              options={discoveredModels.map((m): RichComboboxOption => ({
                value: m.id,
                label: m.name || m.id,
                subtitle: m.name && m.name !== m.id ? m.id : undefined,
                keywords: m.id,
              }))}
              popupLabel="Choose a default model"
              searchLabel="Search models"
              listLabel="Discovered models"
              placeholder="Select a model…"
              searchPlaceholder="Search by model name or ID…"
              emptyText="No matching models."
              className="w-full"
            />
          ) : (
            <Input
              id={`${idPrefix}-model`}
              name="model"
              value={modelInput}
              onChange={(e) => setModelInput(e.target.value)}
              placeholder="Default model ID"
              className="font-mono text-xs"
              required
            />
          )}
        </Field>
      </div>
    </>
  );
}

function EditAgentForm({
  workspaceId,
  agent,
  onClose,
  onSaved,
}: {
  workspaceId: string;
  agent: AgentProfile;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [nameInput, setNameInput] = useState(agent.name);
  const connection = useProviderConnectionState({
    endpointUrl: agent.baseUrl ?? "",
    provider: agent.provider,
    model: agent.model,
  });

  const updateAgent = concord.usePatchApiWorkspacesWorkspaceIdAgentsAgentId({
    mutation: {
      onSuccess: async () => {
        toast({ title: "AI provider updated" });
        await onSaved();
        onClose();
      },
    },
  });

  const requiresBaseUrl = !BUILT_IN_PROVIDERS.has(
    connection.providerInput.trim().toLowerCase(),
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Edit{" "}
          {agent.scope === "workspace_bot" ? "workspace bot" : "personal agent"}
        </DialogTitle>
        <DialogDescription>
          Update the endpoint, model, or credentials for {agent.name}.
        </DialogDescription>
      </DialogHeader>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          const normalized = connection.normalized();
          const data: UpdateAgentProfile = {
            name: nameInput.trim(),
            provider: normalized.provider,
            model: normalized.model,
            baseUrl: normalized.baseUrl,
            ...(normalized.credential !== undefined
              ? { credential: normalized.credential }
              : {}),
          };
          updateAgent.mutate({
            workspaceId,
            agentId: agent.id,
            data: omitUndefined(data),
          });
        }}
      >
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="edit-agent-name">Name</FieldLabel>
            <Input
              id="edit-agent-name"
              name="name"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder={
                agent.scope === "workspace_bot"
                  ? "Concord Workspace Bot"
                  : "My Coding Agent"
              }
              required
            />
          </Field>

          <ProviderConnectionFields
            workspaceId={workspaceId}
            idPrefix="edit-agent"
            layout="stacked"
            connection={connection}
            savedAgent={agent}
            baseUrlRequired={requiresBaseUrl}
            discoverHint="Probe the endpoint to refresh available models, or edit fields directly below."
          />

          {updateAgent.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not update provider</AlertTitle>
              <AlertDescription>{updateAgent.error.message}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter className="mt-2">
            <Button
              type="button"
              variant="outline"
              disabled={updateAgent.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                updateAgent.isPending ||
                !nameInput.trim() ||
                !connection.providerInput.trim() ||
                !connection.modelInput.trim() ||
                (requiresBaseUrl && !connection.endpointUrl.trim())
              }
            >
              {updateAgent.isPending ? "Saving..." : "Save changes"}
            </Button>
          </DialogFooter>
        </FieldGroup>
      </form>
    </>
  );
}

function ProviderLedger({
  title,
  subtitle,
  icon,
  items,
  canEdit,
  emptyText,
  onEdit,
  onToggle,
  onDelete,
  busy,
}: {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  items: AgentProfile[];
  canEdit: boolean;
  emptyText: string;
  onEdit: (agent: AgentProfile) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onDelete: (agent: AgentProfile) => void;
  busy: boolean;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border/80 px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          {icon}
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            <p className="text-xs text-muted-foreground">{subtitle}</p>
          </div>
        </div>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
          {items.length}
        </span>
      </div>
      {items.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-muted-foreground">
          {emptyText}
        </div>
      ) : (
        <ul className="divide-y divide-border/70">
          {items.map((agent) => (
            <li
              key={agent.id}
              className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium text-foreground">
                    {agent.name}
                  </span>
                  <StatusDotPill active={agent.enabled} />
                  {agent.hasCredential ? (
                    <span className="inline-flex items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[0.68rem] text-muted-foreground">
                      <KeyRoundIcon className="size-2.5" />
                      Key set
                    </span>
                  ) : null}
                </div>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {agent.provider} / {agent.model}
                </p>
              </div>
              {canEdit ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    aria-label={`Edit ${agent.name}`}
                    onClick={() => onEdit(agent)}
                  >
                    <PencilIcon className="size-3.5" />
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onToggle(agent.id, !agent.enabled)}
                  >
                    {agent.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    aria-label={`Delete ${agent.name}`}
                    title={`Delete ${agent.name}`}
                    disabled={busy}
                    onClick={() => onDelete(agent)}
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ==================== TAB 2: SKILLS ==================== */

function SkillsTab({
  workspaceId,
  skills,
  loading,
  canManage,
  isArchived,
}: {
  workspaceId: string;
  skills: AgentSkill[];
  loading: boolean;
  canManage: boolean;
  isArchived: boolean;
}) {
  const client = useQueryClient();
  const skillsKey =
    concord.getGetApiWorkspacesWorkspaceIdSkillsQueryKey(workspaceId);
  const [reviewPages, setReviewPages] = useState<number[]>([]);
  const before = reviewPages.at(-1);
  const reviews = concord.useGetApiWorkspacesWorkspaceIdSkillsReviews(
    workspaceId,
    before ? { before } : undefined,
  );
  const reviewStates = {
    open: "Awaiting review",
    closed: "Closed without merging",
    merged: "Merged on the Git host",
    synchronized: "At the synchronized context revision",
    unavailable: "Could not verify review status",
  };

  const [addOpen, setAddOpen] = useState(false);
  const [skillMode, setSkillMode] = useState<"bulk" | "import" | "manual">(
    "bulk",
  );
  const [skillUseCases, setSkillUseCases] = useState<AgentSkillUseCase[]>([
    "po",
    "implementation",
    "review",
  ]);
  const [skillSyncMsg, setSkillSyncMsg] = useState<string | null>(null);
  type BulkResult = Awaited<
    ReturnType<
      | typeof concord.postApiWorkspacesWorkspaceIdSkillsImportBulk
      | typeof concord.postApiWorkspacesWorkspaceIdSkillsSyncLock
    >
  >;
  const [skillReview, setSkillReview] = useState<{
    url: string;
    bulk?: BulkResult;
  } | null>(null);
  function submittedForReview(
    result: unknown,
    bulk?: BulkResult,
  ): result is { reviewUrl: string } {
    if (
      !result ||
      typeof result !== "object" ||
      !("reviewUrl" in result) ||
      typeof result.reviewUrl !== "string"
    )
      return false;
    setSkillReview({ url: result.reviewUrl, ...(bulk && { bulk }) });
    setReviewPages([]);
    void client.invalidateQueries({
      queryKey:
        concord.getGetApiWorkspacesWorkspaceIdSkillsReviewsQueryKey(
          workspaceId,
        ),
    });
    toast({ title: "Skill changes submitted for review" });
    return true;
  }
  const [searchQuery, setSearchQuery] = useState("");
  const [useCaseFilter, setUseCaseFilter] = useState<AgentSkillUseCase | "all">(
    "all",
  );
  const [expandedSkillIds, setExpandedSkillIds] = useState<
    Record<string, boolean>
  >({});

  // Bulk import state
  const [bulkRef, setBulkRef] = useState("");
  const [bulkSubpath, setBulkSubpath] = useState("");
  const [bulkFilter, setBulkFilter] = useState("");
  const [discoveredRepo, setDiscoveredRepo] = useState<{
    source: string;
    ref: string;
    subpath: string;
    skills: Array<{
      skillPath: string;
      slug: string;
      directory: string;
      alreadyImported: boolean;
    }>;
  } | null>(null);
  const [selectedBulkPaths, setSelectedBulkPaths] = useState<string[]>([]);
  const [bulkResultMsg, setBulkResultMsg] = useState<string | null>(null);

  const createSkill = concord.usePostApiWorkspacesWorkspaceIdSkills({
    mutation: {
      onSuccess: async (result) => {
        setAddOpen(false);
        if (submittedForReview(result)) return;
        toast({ title: "Skill saved" });
        await client.invalidateQueries({ queryKey: skillsKey });
      },
    },
  });

  const importSkill = concord.usePostApiWorkspacesWorkspaceIdSkillsImport({
    mutation: {
      onSuccess: async (result) => {
        setAddOpen(false);
        if (submittedForReview(result)) return;
        toast({ title: "Skill imported" });
        await client.invalidateQueries({ queryKey: skillsKey });
      },
    },
  });

  const discoverSkills = concord.usePostApiWorkspacesWorkspaceIdSkillsDiscover({
    mutation: {
      onSuccess: (res) => {
        setDiscoveredRepo(res);
        setSelectedBulkPaths(res.skills.map((s) => s.skillPath));
        setBulkFilter("");
        setBulkResultMsg(null);
      },
    },
  });

  const importSkillsBulk =
    concord.usePostApiWorkspacesWorkspaceIdSkillsImportBulk({
      mutation: {
        onSuccess: async (res) => {
          if (submittedForReview(res, res)) {
            setDiscoveredRepo(null);
            return;
          }
          setBulkResultMsg(
            `Imported from ${res.source}: ${res.created} added, ${res.updated} updated, ${res.unchanged} unchanged${res.failed.length ? `, ${res.failed.length} failed` : ""}.`,
          );
          setDiscoveredRepo(null);
          setSelectedBulkPaths([]);
          await client.invalidateQueries({ queryKey: skillsKey });
        },
      },
    });

  const refreshSkill =
    concord.usePostApiWorkspacesWorkspaceIdSkillsSkillIdRefresh({
      mutation: {
        onError: errorToast("Could not update skill"),
        onSuccess: async (res) => {
          if (submittedForReview(res)) return;
          const msg = res.updated
            ? `Updated "${res.skill.name}" to latest upstream hash.`
            : `"${res.skill.name}" is already up to date.`;
          setSkillSyncMsg(msg);
          toast({ title: msg });
          await client.invalidateQueries({ queryKey: skillsKey });
        },
      },
    });

  const syncSkillsLock = concord.usePostApiWorkspacesWorkspaceIdSkillsSyncLock({
    mutation: {
      onSuccess: async (res) => {
        if (submittedForReview(res, res)) return;
        const msg = `Synced skills-lock.json: ${res.created} added, ${res.updated} updated, ${res.unchanged} unchanged${res.failed.length ? `, ${res.failed.length} failed` : ""}.`;
        setSkillSyncMsg(msg);
        toast({ title: "Lockfile synced" });
        await client.invalidateQueries({ queryKey: skillsKey });
      },
    },
  });

  const [editingSkill, setEditingSkill] = useState<AgentSkill | null>(null);
  const [pendingDeleteSkill, setPendingDeleteSkill] =
    useState<AgentSkill | null>(null);

  const toggleSkill = concord.usePatchApiWorkspacesWorkspaceIdSkillsSkillId({
    mutation: {
      onError: errorToast("Could not update skill"),
      onSuccess: async (result) => {
        if (submittedForReview(result)) return;
        await client.invalidateQueries({ queryKey: skillsKey });
      },
    },
  });
  function submitToggleSkill(skill: AgentSkill) {
    toggleSkill.mutate({
      workspaceId,
      skillId: skill.id,
      data: {
        enabled: !skill.enabled,
        ...(skill.contentHash && { expectedContentHash: skill.contentHash }),
      },
    });
  }

  const updateSkill = concord.usePatchApiWorkspacesWorkspaceIdSkillsSkillId({
    mutation: {
      onSuccess: async (result) => {
        setEditingSkill(null);
        if (submittedForReview(result)) return;
        toast({ title: "Skill updated" });
        await client.invalidateQueries({ queryKey: skillsKey });
      },
    },
  });

  const deleteSkill = concord.useDeleteApiWorkspacesWorkspaceIdSkillsSkillId({
    mutation: {
      onError: errorToast("Could not delete skill"),
      onSuccess: async (result) => {
        setPendingDeleteSkill(null);
        if (submittedForReview(result)) return;
        toast({ title: "Skill deleted" });
        await client.invalidateQueries({ queryKey: skillsKey });
      },
    },
  });

  const downloadSkillsLock = async () => {
    try {
      const lock =
        await concord.getApiWorkspacesWorkspaceIdSkillsLockfile(workspaceId);
      const blob = new Blob([JSON.stringify(lock, null, 2) + "\n"], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "skills-lock.json";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({
        type: "error",
        title: "Could not export lockfile",
        description:
          err instanceof Error ? err.message : "Failed to download lockfile.",
      });
    }
  };

  const filteredSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return skills.filter((skill) => {
      if (useCaseFilter !== "all" && !skill.useCases.includes(useCaseFilter))
        return false;
      if (!q) return true;
      return (
        skill.name.toLowerCase().includes(q) ||
        (skill.description ?? "").toLowerCase().includes(q) ||
        (skill.source ?? "").toLowerCase().includes(q)
      );
    });
  }, [skills, searchQuery, useCaseFilter]);

  const showAddForm =
    canManage && (addOpen || (!loading && skills.length === 0));

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[0.9375rem] font-semibold tracking-tight text-foreground">
            Workspace skills
          </h2>
          <p className="text-xs text-muted-foreground">
            Save shared skills in the context repository. Runs also read skills
            from the repository they use.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManage ? (
            <Button
              size="sm"
              variant="outline"
              disabled={syncSkillsLock.isPending}
              onClick={() =>
                syncSkillsLock.mutate({
                  workspaceId,
                  data: { useCases: skillUseCases },
                })
              }
            >
              {syncSkillsLock.isPending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RefreshCwIcon className="size-3.5" />
              )}
              Sync lockfile
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void downloadSkillsLock()}
          >
            <DownloadIcon className="size-3.5" />
            Export lockfile
          </Button>
          {canManage && skills.length > 0 ? (
            <Button
              size="sm"
              variant={showAddForm ? "outline" : "default"}
              onClick={() => setAddOpen((v) => !v)}
            >
              {showAddForm ? (
                <XIcon className="size-3.5" />
              ) : (
                <PlusIcon className="size-3.5" />
              )}
              {showAddForm ? "Close" : "Add skill"}
            </Button>
          ) : null}
        </div>
      </div>

      {!canManage ? (
        <p className="text-xs text-muted-foreground">
          {isArchived
            ? "Workspace skills are read-only while this workspace is archived."
            : "Your workspace role has read-only access to workspace skills."}
        </p>
      ) : null}

      {skillReview ? (
        <Alert>
          <AlertTitle>Skill changes submitted for review</AlertTitle>
          <AlertDescription>
            {skillReview.bulk ? (
              <>
                <p>
                  Proposed changes: {skillReview.bulk.created} added,{" "}
                  {skillReview.bulk.updated} updated,{" "}
                  {skillReview.bulk.unchanged} unchanged,{" "}
                  {skillReview.bulk.failed.length} failed.
                </p>
                {skillReview.bulk.failed.length > 0 ? (
                  <ul>
                    {skillReview.bulk.failed.map((failure) => {
                      const entry =
                        "skillPath" in failure
                          ? failure.skillPath
                          : failure.name;
                      return (
                        <li key={entry}>
                          {entry}: {failure.reason}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </>
            ) : null}
            <a className="underline" href={browserForgeUrl(skillReview.url)}>
              Open the pull request
            </a>
            . Runs use the changes after merge and synchronization.
          </AlertDescription>
        </Alert>
      ) : null}
      {reviews.isError ? (
        <Alert>
          <AlertTitle>Could not load skill reviews</AlertTitle>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void reviews.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : reviews.data?.reviews?.length || before || reviews.data?.next ? (
        <section className="space-y-2 rounded-md border p-4 text-sm">
          <div className="flex items-center justify-between">
            <h3 className="font-medium">Skill reviews</h3>
            <Button
              size="sm"
              variant="ghost"
              disabled={reviews.isFetching}
              onClick={() => {
                void reviews.refetch();
                void client.invalidateQueries({ queryKey: skillsKey });
              }}
            >
              Refresh
            </Button>
          </div>
          {reviews.data?.reviews.map((review) => (
            <p key={review.url} className="flex flex-wrap gap-2">
              <a className="underline" href={browserForgeUrl(review.url)}>
                Review #{review.number}
              </a>
              {reviewStates[review.state]}
            </p>
          ))}
          {before && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReviewPages(reviewPages.slice(0, -1))}
            >
              Newer reviews
            </Button>
          )}
          {reviews.data?.next && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setReviewPages([...reviewPages, reviews.data.next!])
              }
            >
              Older reviews
            </Button>
          )}
        </section>
      ) : null}
      {skillSyncMsg ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/35 px-3.5 py-2 text-xs text-foreground">
          <span className="font-mono">{skillSyncMsg}</span>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            aria-label="Dismiss message"
            onClick={() => setSkillSyncMsg(null)}
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}

      {syncSkillsLock.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Lockfile sync failed</AlertTitle>
          <AlertDescription>{syncSkillsLock.error.message}</AlertDescription>
        </Alert>
      ) : null}

      {/* Add Skill Drawer */}
      {showAddForm ? (
        <div className="rounded-lg border border-border bg-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3.5">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Add agent skill
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Import a repository of skills, a single skills.sh or GitHub URL,
                or write custom Markdown.
              </p>
            </div>
            <div className="inline-flex rounded-md border border-border bg-muted/50 p-0.5">
              {(
                [
                  ["bulk", "Bulk repo"],
                  ["import", "Single skill"],
                  ["manual", "Manual"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setSkillMode(mode)}
                  className={`rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors ${
                    skillMode === mode
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {skillMode === "bulk" ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const ref = bulkRef.trim();
                if (!ref || skillUseCases.length === 0) return;
                importSkillsBulk.mutate({
                  workspaceId,
                  data: {
                    reference: ref,
                    ...(bulkSubpath.trim()
                      ? { subpath: bulkSubpath.trim() }
                      : {}),
                    ...(discoveredRepo
                      ? { skillPaths: selectedBulkPaths }
                      : {}),
                    useCases: skillUseCases,
                    enabled: true,
                  },
                });
              }}
            >
              <FieldGroup className="gap-4">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                  <Field>
                    <FieldLabel htmlFor="bulk-skill-reference">
                      GitHub repository or skills.sh URL
                    </FieldLabel>
                    <div className="flex gap-2">
                      <Input
                        id="bulk-skill-reference"
                        className="min-w-0 flex-1 font-mono text-xs"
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
                            workspaceId,
                            data: {
                              reference: bulkRef.trim(),
                              ...(bulkSubpath.trim()
                                ? { subpath: bulkSubpath.trim() }
                                : {}),
                            },
                          })
                        }
                      >
                        {discoverSkills.isPending ? "Scanning..." : "Scan repo"}
                      </Button>
                    </div>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="bulk-skill-subpath">
                      Subpath filter (optional)
                    </FieldLabel>
                    <Input
                      id="bulk-skill-subpath"
                      value={bulkSubpath}
                      onChange={(e) => {
                        setBulkSubpath(e.target.value);
                        setDiscoveredRepo(null);
                        setSelectedBulkPaths([]);
                      }}
                      placeholder="e.g. skills or plugins/pstack/skills"
                      className="font-mono text-xs"
                    />
                  </Field>
                </div>

                {discoveredRepo ? (
                  <div className="space-y-2.5 rounded-md border border-border bg-muted/25 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-foreground">
                        Found {discoveredRepo.skills.length} skill
                        {discoveredRepo.skills.length === 1 ? "" : "s"} in{" "}
                        <code className="font-mono">
                          {discoveredRepo.source}
                        </code>{" "}
                        <span className="text-muted-foreground">
                          ({selectedBulkPaths.length} selected)
                        </span>
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            setSelectedBulkPaths(
                              discoveredRepo.skills.map((s) => s.skillPath),
                            )
                          }
                        >
                          All
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            setSelectedBulkPaths(
                              discoveredRepo.skills
                                .filter((s) => !s.alreadyImported)
                                .map((s) => s.skillPath),
                            )
                          }
                        >
                          New only
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setSelectedBulkPaths([])}
                        >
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
                      <p className="text-xs text-muted-foreground">
                        No SKILL.md files found at that path.
                      </p>
                    ) : (
                      <div className="max-h-56 divide-y divide-border/50 overflow-y-auto rounded border border-border/70 bg-background">
                        {discoveredRepo.skills
                          .filter(
                            (item) =>
                              !bulkFilter.trim() ||
                              item.slug
                                .toLowerCase()
                                .includes(bulkFilter.trim().toLowerCase()) ||
                              item.skillPath
                                .toLowerCase()
                                .includes(bulkFilter.trim().toLowerCase()),
                          )
                          .map((item) => {
                            const checked = selectedBulkPaths.includes(
                              item.skillPath,
                            );
                            return (
                              <label
                                key={item.skillPath}
                                className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-muted/40"
                              >
                                <span className="flex min-w-0 items-center gap-2.5">
                                  <Checkbox
                                    checked={checked}
                                    onCheckedChange={(next) =>
                                      setSelectedBulkPaths((cur) =>
                                        next
                                          ? [
                                              ...new Set([
                                                ...cur,
                                                item.skillPath,
                                              ]),
                                            ]
                                          : cur.filter(
                                              (p) => p !== item.skillPath,
                                            ),
                                      )
                                    }
                                  />
                                  <span className="truncate font-mono font-medium text-foreground">
                                    {item.slug}
                                  </span>
                                  <span className="truncate text-muted-foreground">
                                    {item.directory}
                                  </span>
                                </span>
                                {item.alreadyImported ? (
                                  <span className="shrink-0 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[0.65rem] text-muted-foreground">
                                    Added
                                  </span>
                                ) : null}
                              </label>
                            );
                          })}
                      </div>
                    )}
                  </div>
                ) : null}

                <Field>
                  <FieldLabel>Applies to use cases</FieldLabel>
                  <UseCaseSelector
                    selected={skillUseCases}
                    onChange={setSkillUseCases}
                  />
                </Field>

                {discoverSkills.isError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Scan failed</AlertTitle>
                    <AlertDescription>
                      {discoverSkills.error.message}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {importSkillsBulk.isError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Bulk import failed</AlertTitle>
                    <AlertDescription>
                      {importSkillsBulk.error.message}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {bulkResultMsg ? (
                  <Alert>
                    <AlertTitle>Bulk import complete</AlertTitle>
                    <AlertDescription>{bulkResultMsg}</AlertDescription>
                  </Alert>
                ) : null}

                <div className="flex justify-end gap-2">
                  {skills.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setAddOpen(false)}
                    >
                      Cancel
                    </Button>
                  ) : null}
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      importSkillsBulk.isPending ||
                      skillUseCases.length === 0 ||
                      !bulkRef.trim() ||
                      (discoveredRepo !== null &&
                        selectedBulkPaths.length === 0)
                    }
                  >
                    {importSkillsBulk.isPending
                      ? "Importing skills..."
                      : discoveredRepo
                        ? `Import ${selectedBulkPaths.length} selected skill${selectedBulkPaths.length === 1 ? "" : "s"}`
                        : "Import all skills from repo"}
                  </Button>
                </div>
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
                    workspaceId,
                    data: {
                      reference: String(data.get("skillReference")),
                      ...(sp ? { skillPath: sp } : {}),
                      useCases: skillUseCases,
                      enabled: true,
                    },
                  },
                  { onSuccess: () => form.reset() },
                );
              }}
            >
              <FieldGroup className="gap-4">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                  <Field>
                    <FieldLabel htmlFor="skill-reference">
                      skills.sh URL, GitHub repo, or raw SKILL.md URL
                    </FieldLabel>
                    <Input
                      id="skill-reference"
                      name="skillReference"
                      placeholder="https://skills.sh/mattpocock/skills/code-review"
                      className="font-mono text-xs"
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="skill-path">
                      Skill path (optional)
                    </FieldLabel>
                    <Input
                      id="skill-path"
                      name="skillPath"
                      placeholder="Leave blank to auto-resolve SKILL.md"
                      className="font-mono text-xs"
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel>Applies to use cases</FieldLabel>
                  <UseCaseSelector
                    selected={skillUseCases}
                    onChange={setSkillUseCases}
                  />
                </Field>
                {importSkill.isError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Import failed</AlertTitle>
                    <AlertDescription>
                      {importSkill.error.message}
                    </AlertDescription>
                  </Alert>
                ) : null}
                <div className="flex justify-end gap-2">
                  {skills.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setAddOpen(false)}
                    >
                      Cancel
                    </Button>
                  ) : null}
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      importSkill.isPending || skillUseCases.length === 0
                    }
                  >
                    {importSkill.isPending ? "Importing..." : "Import skill"}
                  </Button>
                </div>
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
                    workspaceId,
                    data: {
                      name: String(data.get("skillName")),
                      description: String(data.get("skillDescription") ?? ""),
                      instructions: String(data.get("skillInstructions")),
                      useCases: skillUseCases,
                      enabled: true,
                    },
                  },
                  { onSuccess: () => form.reset() },
                );
              }}
            >
              <FieldGroup className="gap-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="skill-name">Skill name</FieldLabel>
                    <Input
                      id="skill-name"
                      name="skillName"
                      placeholder="Acceptance Criteria & Security Standards"
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="skill-description">
                      Short description
                    </FieldLabel>
                    <Input
                      id="skill-description"
                      name="skillDescription"
                      placeholder="When and why agents should apply this skill"
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel>Applies to use cases</FieldLabel>
                  <UseCaseSelector
                    selected={skillUseCases}
                    onChange={setSkillUseCases}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="skill-instructions">
                    Instructions (Markdown)
                  </FieldLabel>
                  <Textarea
                    id="skill-instructions"
                    name="skillInstructions"
                    rows={6}
                    className="font-mono text-xs leading-5"
                    placeholder="- Every story must include observable failure-mode acceptance criteria.&#10;- Validate all inputs with Zod schemas."
                    required
                  />
                </Field>
                {createSkill.isError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Error</AlertTitle>
                    <AlertDescription>
                      {createSkill.error.message}
                    </AlertDescription>
                  </Alert>
                ) : null}
                <div className="flex justify-end gap-2">
                  {skills.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setAddOpen(false)}
                    >
                      Cancel
                    </Button>
                  ) : null}
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      createSkill.isPending || skillUseCases.length === 0
                    }
                  >
                    {createSkill.isPending ? "Saving skill..." : "Save skill"}
                  </Button>
                </div>
              </FieldGroup>
            </form>
          )}
        </div>
      ) : null}

      {/* Filter & Search Bar */}
      {skills.length > 0 ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-xs">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter skills..."
              aria-label="Filter skills"
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setUseCaseFilter("all")}
              className={`inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium transition-colors ${
                useCaseFilter === "all"
                  ? "bg-foreground text-background"
                  : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              All ({skills.length})
            </button>
            {USE_CASES.map(({ value, label }) => {
              const count = skills.filter((s) =>
                s.useCases.includes(value),
              ).length;
              if (count === 0) return null;
              const active = useCaseFilter === value;
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => setUseCaseFilter(active ? "all" : value)}
                  className={`inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium transition-colors ${
                    active
                      ? "bg-foreground text-background"
                      : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {label} ({count})
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Skills Ledger */}
      {skills.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-muted/20 px-6 py-10 text-center">
          <p className="text-sm font-medium text-foreground">
            No workspace skills configured yet
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {canManage
              ? "Import a repository above, sync from skills-lock.json, or author custom Markdown guidelines."
              : "No reusable skills have been added to this workspace."}
          </p>
        </div>
      ) : filteredSkills.length === 0 ? (
        <div className="rounded-lg border border-border bg-card px-6 py-8 text-center text-sm text-muted-foreground">
          No skills match the current filter.
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <ul className="divide-y divide-border/80">
            {filteredSkills.map((skill) => {
              const expanded = Boolean(expandedSkillIds[skill.id]);
              return (
                <li key={skill.id} className="px-5 py-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          {skill.name}
                        </h3>
                        <StatusDotPill active={skill.enabled} />
                        {skill.source ? (
                          <span className="inline-flex items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">
                            {skill.source}
                            {skill.computedHash ? (
                              <span className="text-pin">
                                #{skill.computedHash.slice(0, 7)}
                              </span>
                            ) : null}
                          </span>
                        ) : null}
                      </div>
                      {skill.description ? (
                        <p className="max-w-[72ch] text-xs leading-5 text-muted-foreground">
                          {skill.description}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {skill.useCases.map((uc) => (
                          <span
                            key={uc}
                            className="rounded bg-secondary px-2 py-0.5 text-[0.7rem] font-medium text-secondary-foreground"
                          >
                            {USE_CASE_LABEL[uc] ?? uc}
                          </span>
                        ))}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSkillIds((cur) => ({
                              ...cur,
                              [skill.id]: !cur[skill.id],
                            }))
                          }
                          className="ml-1 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                        >
                          {expanded ? (
                            <ChevronDownIcon className="size-3.5" />
                          ) : (
                            <ChevronRightIcon className="size-3.5" />
                          )}
                          {expanded
                            ? "Hide instructions"
                            : "Preview instructions"}
                        </button>
                      </div>
                    </div>

                    {canManage ? (
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {skill.source && skill.sourceType !== "manual" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={refreshSkill.isPending}
                            onClick={() =>
                              refreshSkill.mutate({
                                workspaceId,
                                skillId: skill.id,
                              })
                            }
                          >
                            <RefreshCwIcon className="size-3.5" />
                            Update
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={updateSkill.isPending}
                            onClick={() => setEditingSkill(skill)}
                          >
                            <PencilIcon className="size-3.5" />
                            Edit
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={toggleSkill.isPending}
                          onClick={() => submitToggleSkill(skill)}
                        >
                          {skill.enabled ? "Disable" : "Enable"}
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          aria-label={`Delete ${skill.name}`}
                          title={`Delete ${skill.name}`}
                          disabled={deleteSkill.isPending}
                          onClick={() => setPendingDeleteSkill(skill)}
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {expanded ? (
                    <pre className="mt-3 max-h-72 overflow-auto rounded-md border border-border/80 bg-muted/35 p-3.5 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground">
                      {skill.instructions}
                    </pre>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <EditSkillDialog
        key={editingSkill?.id ?? "none"}
        skill={editingSkill}
        pending={updateSkill.isPending}
        error={updateSkill.error}
        onClose={() => {
          updateSkill.reset();
          setEditingSkill(null);
        }}
        onSave={(data) => {
          if (!editingSkill) return;
          updateSkill.mutate({
            workspaceId,
            skillId: editingSkill.id,
            data: {
              ...data,
              ...(editingSkill.contentHash && {
                expectedContentHash: editingSkill.contentHash,
              }),
            },
          });
        }}
      />

      <ConfirmDialog
        open={pendingDeleteSkill !== null}
        onOpenChange={(open) => {
          if (!open) {
            deleteSkill.reset();
            setPendingDeleteSkill(null);
          }
        }}
        title="Delete skill?"
        description={
          pendingDeleteSkill
            ? `Permanently delete "${pendingDeleteSkill.name}" from this workspace?`
            : ""
        }
        confirmLabel="Delete skill"
        pending={deleteSkill.isPending}
        error={deleteSkill.error}
        onConfirm={() => {
          if (pendingDeleteSkill) {
            deleteSkill.mutate({
              workspaceId,
              skillId: pendingDeleteSkill.id,
              ...(pendingDeleteSkill.contentHash && {
                params: { expectedContentHash: pendingDeleteSkill.contentHash },
              }),
            });
          }
        }}
      />
    </div>
  );
}

function EditSkillDialog({
  skill,
  pending,
  error,
  onClose,
  onSave,
}: {
  skill: AgentSkill | null;
  pending: boolean;
  error: Error | null;
  onClose: () => void;
  onSave: (
    data: concord.PatchApiWorkspacesWorkspaceIdSkillsSkillIdMutationBody,
  ) => void;
}) {
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [useCases, setUseCases] = useState<AgentSkillUseCase[]>(
    skill?.useCases ?? ["po"],
  );
  const [instructions, setInstructions] = useState(skill?.instructions ?? "");

  return (
    <Dialog
      open={skill !== null}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>Edit manual skill</DialogTitle>
          <DialogDescription>
            Update the skill metadata, target use cases, and Markdown
            instructions.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            onSave({
              name: name.trim(),
              description: description.trim(),
              useCases: useCases.length ? useCases : ["po"],
              instructions,
            });
          }}
        >
          {error ? (
            <Alert variant="destructive">
              <AlertTitle>Could not update skill</AlertTitle>
              <AlertDescription>{error.message}</AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup className="gap-3.5">
            <Field>
              <FieldLabel htmlFor="edit-skill-name">Name</FieldLabel>
              <Input
                id="edit-skill-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="edit-skill-description">
                Description (optional)
              </FieldLabel>
              <Input
                id="edit-skill-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>Use cases</FieldLabel>
              <UseCaseSelector selected={useCases} onChange={setUseCases} />
            </Field>
            <Field>
              <FieldLabel htmlFor="edit-skill-instructions">
                Instructions (Markdown)
              </FieldLabel>
              <Textarea
                id="edit-skill-instructions"
                required
                rows={10}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                className="font-mono text-xs"
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={pending || !name.trim() || !instructions.trim()}
            >
              {pending ? "Saving..." : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== TAB 3: WORKFLOW PROMPTS (MASTER-DETAIL) ==================== */

function WorkflowPromptsTab({
  workspaceId,
  prompts,
  loading,
  canManage,
  isArchived,
}: {
  workspaceId: string;
  prompts: WorkspacePrompt[];
  loading: boolean;
  canManage: boolean;
  isArchived: boolean;
}) {
  const client = useQueryClient();
  const promptsKey =
    concord.getGetApiWorkspacesWorkspaceIdPromptsQueryKey(workspaceId);
  const [selectedKey, setSelectedKey] = useState<WorkspacePromptKey | null>(
    null,
  );
  const [drafts, setDrafts] = useState<
    Partial<Record<WorkspacePromptKey, string>>
  >({});
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const savePrompt = concord.usePutApiWorkspacesWorkspaceIdPromptsPromptKey({
    mutation: {
      onSuccess: async (saved) => {
        setDrafts((cur) => {
          const next = { ...cur };
          delete next[saved.key];
          return next;
        });
        toast({ title: `Saved "${saved.label}" prompt` });
        await client.invalidateQueries({ queryKey: promptsKey });
      },
    },
  });
  function submitSavePrompt({
    key,
    content,
  }: {
    key: WorkspacePromptKey;
    content: string;
  }) {
    savePrompt.mutate({ workspaceId, promptKey: key, data: { content } });
  }

  const resetPrompt = concord.useDeleteApiWorkspacesWorkspaceIdPromptsPromptKey(
    {
      mutation: {
        onSuccess: async (reset) => {
          setDrafts((cur) => {
            const next = { ...cur };
            delete next[reset.key];
            return next;
          });
          toast({ title: `Reset "${reset.label}" to built-in default` });
          await client.invalidateQueries({ queryKey: promptsKey });
        },
      },
    },
  );

  const activePrompt =
    prompts.find((p) => p.key === selectedKey) ?? prompts[0] ?? null;

  const insertVariable = (variable: string) => {
    if (!activePrompt) return;
    const token = `{{${variable}}}`;
    const el = textareaRef.current;
    const current = drafts[activePrompt.key] ?? activePrompt.content;
    if (el) {
      const start = el.selectionStart ?? current.length;
      const end = el.selectionEnd ?? current.length;
      const next = current.slice(0, start) + token + current.slice(end);
      setDrafts((cur) => ({ ...cur, [activePrompt.key]: next }));
      window.requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    } else {
      setDrafts((cur) => ({
        ...cur,
        [activePrompt.key]: `${current}${token}`,
      }));
    }
  };

  if (loading && prompts.length === 0) {
    return (
      <div className="py-8 text-sm text-muted-foreground">
        Loading workflow prompts...
      </div>
    );
  }

  if (!activePrompt) {
    return (
      <div className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
        No workflow prompts available for this workspace.
      </div>
    );
  }

  const currentValue = drafts[activePrompt.key] ?? activePrompt.content;
  const isDirty =
    drafts[activePrompt.key] !== undefined &&
    drafts[activePrompt.key] !== activePrompt.content;
  const lineCount = currentValue.split("\n").length;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-[0.9375rem] font-semibold tracking-tight text-foreground">
          Workflow prompts
        </h2>
        <p className="text-xs text-muted-foreground">
          Customize the default instructions used for Implement now, Story
          review, Code review, and Penpot mockups.
        </p>
      </div>

      {savePrompt.isError || resetPrompt.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Prompt update failed</AlertTitle>
          <AlertDescription>
            {savePrompt.error?.message ?? resetPrompt.error?.message}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 overflow-hidden rounded-lg border border-border bg-card lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Master List */}
        <nav
          aria-label="Workflow prompts"
          className="border-b border-border/80 bg-muted/20 lg:border-b-0 lg:border-r"
        >
          <ul className="flex overflow-x-auto lg:flex-col lg:divide-y lg:divide-border/60">
            {prompts.map((item) => {
              const selected = item.key === activePrompt.key;
              const dirty =
                drafts[item.key] !== undefined &&
                drafts[item.key] !== item.content;
              return (
                <li key={item.key} className="shrink-0 lg:shrink">
                  <button
                    type="button"
                    onClick={() => setSelectedKey(item.key)}
                    className={`flex w-full flex-col gap-1 px-4 py-3.5 text-left transition-colors ${
                      selected
                        ? "bg-card text-foreground shadow-[inset_2px_0_0_var(--primary)]"
                        : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {item.label}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {dirty ? (
                          <span
                            title="Unsaved changes"
                            className="size-2 rounded-full bg-warning"
                          />
                        ) : null}
                        <span
                          className={`rounded px-1.5 py-0.5 text-[0.65rem] font-medium ${
                            item.isCustomized
                              ? "bg-pin-surface text-pin"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {item.isCustomized ? "Customized" : "Default"}
                        </span>
                      </div>
                    </div>
                    <p className="hidden line-clamp-2 text-xs leading-4 text-muted-foreground lg:block">
                      {item.description}
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Detail Editor */}
        <div className="flex min-w-0 flex-col">
          <div className="border-b border-border/80 px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold tracking-tight text-foreground">
                {activePrompt.label}
              </h3>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                  activePrompt.isCustomized
                    ? "border-pin/30 bg-pin-surface text-pin"
                    : "border-border bg-muted/60 text-muted-foreground"
                }`}
              >
                {activePrompt.isCustomized ? "Customized" : "Built-in default"}
              </span>
            </div>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {activePrompt.description}
            </p>
            {canManage && activePrompt.variables.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted-foreground">Insert variable:</span>
                {activePrompt.variables.map((v) => (
                  <button
                    key={v}
                    type="button"
                    disabled={isArchived}
                    onClick={() => insertVariable(v)}
                    title={`Insert {{${v}}} at cursor`}
                    className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[0.7rem] text-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary disabled:pointer-events-none disabled:opacity-50"
                  >
                    {`{{${v}}}`}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex-1 p-5">
            <Textarea
              ref={textareaRef}
              aria-label={`${activePrompt.label} prompt`}
              rows={14}
              readOnly={!canManage}
              value={currentValue}
              onChange={(e) => {
                if (!canManage) return;
                setDrafts((cur) => ({
                  ...cur,
                  [activePrompt.key]: e.target.value,
                }));
              }}
              className="min-h-[280px] resize-y font-mono text-xs leading-6"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/80 bg-muted/20 px-5 py-3">
            <span className="font-mono text-[0.7rem] text-muted-foreground tabular-nums">
              {lineCount} {lineCount === 1 ? "line" : "lines"},{" "}
              {currentValue.length} chars
              {canManage && isDirty ? " (unsaved)" : ""}
            </span>
            {canManage ? (
              <div className="flex flex-wrap items-center gap-2">
                {activePrompt.isCustomized ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={resetPrompt.isPending}
                    onClick={() =>
                      resetPrompt.mutate({
                        workspaceId,
                        promptKey: activePrompt.key,
                      })
                    }
                  >
                    <RotateCcwIcon className="size-3.5" />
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
                        delete next[activePrompt.key];
                        return next;
                      })
                    }
                  >
                    Discard
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    !isDirty || !currentValue.trim() || savePrompt.isPending
                  }
                  onClick={() =>
                    submitSavePrompt({
                      key: activePrompt.key,
                      content: currentValue.trim(),
                    })
                  }
                >
                  {savePrompt.isPending &&
                  savePrompt.variables?.promptKey === activePrompt.key
                    ? "Saving..."
                    : "Save prompt"}
                </Button>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">
                {isArchived
                  ? "Read-only while this workspace is archived."
                  : "Read-only for your workspace role."}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function McpServerSection({
  workspaceId,
  isArchived,
}: {
  workspaceId: string;
  isArchived: boolean;
}) {
  const client = useQueryClient();
  const mcpTokensKey =
    concord.getGetApiWorkspacesWorkspaceIdMcpTokensQueryKey(workspaceId);
  const tokensQuery =
    concord.useGetApiWorkspacesWorkspaceIdMcpTokens(workspaceId);
  const tokens = tokensQuery.data;
  const mcpUrl = new URL(
    concord.getPostApiWorkspacesWorkspaceIdMcpUrl(workspaceId),
    window.location.origin,
  ).href;

  const [mcpStatus, setMcpStatus] = useState<{
    state: "idle" | "testing" | "ok" | "error";
    message: string;
  }>({
    state: "idle",
    message: "",
  });
  const session = concord.useGetApiSession();
  const isImpersonating = Boolean(session.data?.impersonation);
  const agentInstructions = [
    `Add a remote Model Context Protocol server named "concord" to this client. Use this endpoint: ${mcpUrl}`,
    "Send my personal Bearer token in the Authorization header as Bearer <token>. Read the token from the client's secret store or the CONCORD_MCP_TOKEN environment variable.",
    isArchived || isImpersonating
      ? "Token creation is unavailable in this session. If I have no token, pause setup."
      : "If I need a token, tell me to open Agents & skills, select Connections, and create one under Personal Bearer tokens.",
    "Show me how to set the token locally. Keep it out of chat and version control.",
    "Connect to the server and list its tools to verify the setup.",
  ].join("\n\n");
  const [newTokenSecret, setNewTokenSecret] = useState<string | null>(null);
  const [showSnippet, setShowSnippet] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);

  const createMcpToken = concord.usePostApiWorkspacesWorkspaceIdMcpTokens({
    mutation: {
      onSuccess: async (created) => {
        setNewTokenSecret(created.secret);
        toast({ title: "MCP token created" });
        await client.invalidateQueries({ queryKey: mcpTokensKey });
      },
    },
  });

  const [pendingRevokeToken, setPendingRevokeToken] = useState<McpToken | null>(
    null,
  );

  const revokeMcpToken =
    concord.useDeleteApiWorkspacesWorkspaceIdMcpTokensTokenId({
      mutation: {
        onError: errorToast("Could not revoke MCP token"),
        onSuccess: async () => {
          setPendingRevokeToken(null);
          toast({ title: "MCP token revoked" });
          await client.invalidateQueries({ queryKey: mcpTokensKey });
        },
      },
    });

  const testMcp = async () => {
    setMcpStatus({ state: "testing", message: "Testing MCP handshake..." });
    try {
      const res = await concord.postApiWorkspacesWorkspaceIdMcp(workspaceId, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {},
      });
      const result = res?.result as
        { serverInfo?: { name?: string; version?: string } } | undefined;
      setMcpStatus({
        state: "ok",
        message: `Connected: ${result?.serverInfo?.name ?? "concord-mcp"} v${result?.serverInfo?.version ?? "0.1.0"}`,
      });
    } catch (err) {
      setMcpStatus({
        state: "error",
        message: `Failed: ${err instanceof Error ? err.message : "unknown error"}`,
      });
    }
  };

  const clientSnippet = JSON.stringify(
    {
      mcpServers: {
        concord: {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${newTokenSecret ?? "<YOUR_MCP_TOKEN>"}`,
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
      {/* Left: Server Endpoint & Tools */}
      <section
        id="mcp-server"
        className="flex flex-col overflow-hidden rounded-lg border border-border bg-card"
      >
        <div className="border-b border-border/80 px-5 py-4">
          <h2 className="text-[0.9375rem] font-semibold tracking-tight text-foreground">
            MCP server
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Expose this workspace&apos;s documents, code index, sessions,
            reviews, and Workbench threads to external coding agents and
            Concord&apos;s own Workbench.
          </p>
        </div>

        <div className="flex-1 space-y-5 p-5">
          {/* Endpoint URL */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">
              Endpoint URL
            </p>
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted/35 p-2.5 pl-3">
              <code className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">
                {mcpUrl}
              </code>
              <CopyTextButton
                value={mcpUrl}
                label="MCP endpoint URL"
                text="Copy"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <CopyTextButton
              value={agentInstructions}
              label="agent instructions"
              text="Copy agent instructions"
              onCopyError={() => setShowInstructions(true)}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={mcpStatus.state === "testing"}
              onClick={() => void testMcp()}
            >
              {mcpStatus.state === "testing" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <PlugIcon className="size-3.5" />
              )}
              Test MCP handshake
            </Button>
            {mcpStatus.message ? (
              <span
                role="status"
                className={`font-mono text-xs ${
                  mcpStatus.state === "ok"
                    ? "text-success"
                    : mcpStatus.state === "error"
                      ? "text-destructive"
                      : "text-muted-foreground"
                }`}
              >
                {mcpStatus.message}
              </span>
            ) : null}
          </div>

          {showInstructions ? (
            <div className="flex flex-col items-start gap-2">
              <Textarea
                aria-label="Agent instructions"
                readOnly
                value={agentInstructions}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowInstructions(false)}
              >
                Hide instructions
              </Button>
            </div>
          ) : null}

          {/* Exposed Tools */}
          <div className="space-y-2.5 border-t border-border/70 pt-4">
            <div className="flex items-baseline justify-between">
              <p className="text-xs font-medium text-muted-foreground">
                Exposed tools
              </p>
              <span className="text-xs text-muted-foreground tabular-nums">
                {MCP_TOOLS.length} tools
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MCP_TOOLS.map((tool) => (
                <code
                  key={tool}
                  className="rounded border border-border/80 bg-muted/40 px-2 py-0.5 font-mono text-[0.7rem] text-foreground"
                >
                  {tool}
                </code>
              ))}
            </div>
          </div>

          {/* Collapsible Client Config */}
          <div className="border-t border-border/70 pt-4">
            <button
              type="button"
              onClick={() => setShowSnippet((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {showSnippet ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
              Client configuration JSON
            </button>
            {showSnippet ? (
              <div className="mt-2.5 space-y-2">
                <pre className="overflow-auto rounded-md border border-border/80 bg-muted/35 p-3 font-mono text-[0.7rem] leading-5 text-foreground">
                  {clientSnippet}
                </pre>
                <CopyTextButton
                  value={clientSnippet}
                  label="MCP client config"
                  text="Copy JSON"
                />
              </div>
            ) : null}
          </div>
        </div>
      </section>

      {/* Right: Personal Bearer Tokens */}
      <section className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
        <div className="border-b border-border/80 px-5 py-4">
          <h2 className="flex items-center gap-2 text-[0.9375rem] font-semibold tracking-tight text-foreground">
            Personal Bearer tokens
            {tokens && (
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {tokens.filter((token) => !token.revokedAt).length} active
              </span>
            )}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Authenticate external clients like Claude Code or Codex with your
            workspace permissions.
          </p>
        </div>

        <div className="flex-1 space-y-5 p-5">
          {isArchived ? (
            <p className="text-xs text-muted-foreground">
              MCP tokens cannot be created or revoked while this workspace is
              archived.
            </p>
          ) : isImpersonating ? (
            <p className="text-xs text-muted-foreground">
              Personal MCP token management is disabled while impersonating
              another user.
            </p>
          ) : (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const name = String(
                  new FormData(form).get("tokenName") ?? "",
                ).trim();
                if (name)
                  createMcpToken.mutate(
                    { workspaceId, data: { name } },
                    { onSuccess: () => form.reset() },
                  );
              }}
            >
              <Input
                name="tokenName"
                aria-label="Token label"
                placeholder="e.g. Claude Code on MacBook"
                required
                className="h-8 flex-1 text-xs"
              />
              <Button
                type="submit"
                size="sm"
                disabled={createMcpToken.isPending}
              >
                {createMcpToken.isPending ? "Creating..." : "Create token"}
              </Button>
            </form>
          )}

          {createMcpToken.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not create token</AlertTitle>
              <AlertDescription>
                {createMcpToken.error.message}
              </AlertDescription>
            </Alert>
          ) : null}

          {newTokenSecret ? (
            <div className="space-y-2.5 rounded-md border border-pin/35 bg-pin-surface/60 p-3.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-foreground">
                    Copy this token now (shown once)
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Send as{" "}
                    <code className="font-mono">
                      Authorization: Bearer &lt;token&gt;
                    </code>
                    .
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss token"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setNewTokenSecret(null)}
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2 rounded border border-border bg-background p-2">
                <code className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">
                  {newTokenSecret}
                </code>
                <CopyTextButton
                  value={newTokenSecret}
                  label="MCP token"
                  text="Copy"
                />
              </div>
            </div>
          ) : null}

          {tokensQuery.isError ? (
            <RequestErrorAlert error={tokensQuery.error} />
          ) : !tokens ? (
            <p className="text-xs text-muted-foreground">Loading tokens...</p>
          ) : tokens.length === 0 ? (
            <div className="rounded-md border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground">
              No personal MCP tokens created yet.
            </div>
          ) : (
            <ul className="divide-y divide-border/70 overflow-hidden rounded-md border border-border/80">
              {tokens.map((tok) => (
                <li
                  key={tok.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-foreground">
                        {tok.name}
                      </span>
                      <StatusDotPill
                        active={!tok.revokedAt}
                        activeLabel="Active"
                        inactiveLabel="Revoked"
                      />
                    </div>
                    <p className="font-mono text-[0.7rem] text-muted-foreground">
                      {tok.tokenPrefix}…
                    </p>
                  </div>
                  {!isArchived && !tok.revokedAt && !isImpersonating ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      disabled={revokeMcpToken.isPending}
                      onClick={() => setPendingRevokeToken(tok)}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={pendingRevokeToken !== null}
        onOpenChange={(open) => {
          if (!open) {
            revokeMcpToken.reset();
            setPendingRevokeToken(null);
          }
        }}
        title="Revoke MCP token?"
        description={
          pendingRevokeToken
            ? `Revoking "${pendingRevokeToken.name}" (${pendingRevokeToken.tokenPrefix}…) immediately disconnects any external MCP client using it.`
            : ""
        }
        confirmLabel="Revoke token"
        pending={revokeMcpToken.isPending}
        error={revokeMcpToken.error}
        onConfirm={() => {
          if (pendingRevokeToken) {
            revokeMcpToken.mutate({
              workspaceId,
              tokenId: pendingRevokeToken.id,
            });
          }
        }}
      />
    </div>
  );
}
