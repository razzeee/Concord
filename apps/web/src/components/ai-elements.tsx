import type { AnalysisSessionEvidenceReference } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import type { InteractiveContextUsage } from "@concord/contracts";
import * as React from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileCodeIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  SparklesIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { InputGroupButton } from "@/components/ui/input-group";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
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
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import type { FileFindingSummary } from "@/lib/diff-annotations";
import { cn } from "@/lib/utils";

export type ProviderModelCatalog = {
  agentId: string;
  name: string;
  provider: string;
  defaultModel: string;
  models: Array<{ id: string; name: string }>;
};

export type SelectedModel = {
  agentProfileId: string;
  model: string;
};

/**
 * Shared hook to fetch discovered models for all connected providers in a workspace.
 */
export function useWorkspaceModels(workspaceId: string, enabled = true) {
  return concord.useGetApiWorkspacesWorkspaceIdAgentsModels(workspaceId, {
    query: {
      staleTime: (query) => (query.state.data?.length ? 5 * 60_000 : 0),
      enabled,
    },
  });
}

/**
 * AI Elements: Model Selector (built on shadcn DropdownMenu).
 * Lets users pick any discovered model from their connected providers — no manual model overrides.
 */
export function WorkspaceModelPicker({
  workspaceId,
  value,
  onChange,
  variant = "button",
  disabled = false,
  allowedAgentIds,
}: {
  workspaceId: string;
  value: SelectedModel | null;
  onChange: (next: SelectedModel) => void;
  variant?: "composer" | "button";
  disabled?: boolean;
  allowedAgentIds?: string[];
}) {
  const catalogQuery = useWorkspaceModels(workspaceId);
  const providers = (catalogQuery.data ?? []).filter(
    (provider) =>
      !allowedAgentIds || allowedAgentIds.includes(provider.agentId),
  );

  const resolved: SelectedModel | null = React.useMemo(() => {
    if (value?.agentProfileId && value?.model) return value;
    const first = providers[0];
    if (!first) return null;
    const model = first.defaultModel || first.models[0]?.id || "";
    return model ? { agentProfileId: first.agentId, model } : null;
  }, [value, providers]);

  if (providers.length === 0) return null;

  const encodedValue = resolved
    ? `${resolved.agentProfileId}::${resolved.model}`
    : "";
  const activeProvider =
    providers.find((p) => p.agentId === resolved?.agentProfileId) ??
    providers[0];
  const activeModelObj = activeProvider?.models.find(
    (m) => m.id === resolved?.model,
  );
  const displayLabel =
    activeModelObj?.name ||
    resolved?.model ||
    activeProvider?.defaultModel ||
    "Select model";

  const triggerElement =
    variant === "composer" ? (
      <InputGroupButton
        size="sm"
        variant="ghost"
        disabled={disabled}
        aria-label={`Model: ${displayLabel}`}
        className="h-7 max-w-[240px] gap-1.5 px-2 font-mono text-xs text-muted-foreground hover:text-foreground max-sm:gap-0.5 max-sm:px-1"
      />
    ) : (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled}
        aria-label={`Model: ${displayLabel}`}
        className="h-8 max-w-[240px] gap-1.5 font-mono text-xs font-normal"
      />
    );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={triggerElement}>
        <SparklesIcon className="hidden size-3.5 shrink-0 text-muted-foreground sm:block" />
        <span className="truncate">{displayLabel}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-80 w-72 overflow-y-auto"
      >
        <DropdownMenuRadioGroup
          value={encodedValue}
          onValueChange={(nextEncoded) => {
            const sep = nextEncoded.indexOf("::");
            if (sep <= 0) return;
            const agentProfileId = nextEncoded.slice(0, sep);
            const model = nextEncoded.slice(sep + 2);
            onChange({ agentProfileId, model });
          }}
        >
          {providers.map((provider, index) => (
            <React.Fragment key={provider.agentId}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuGroup>
                <DropdownMenuLabel className="flex items-center justify-between gap-2">
                  <span className="truncate">{provider.name}</span>
                  <span className="font-mono text-3xs font-normal text-muted-foreground">
                    {provider.provider}
                  </span>
                </DropdownMenuLabel>
                {provider.models.map((m) => (
                  <DropdownMenuRadioItem
                    key={`${provider.agentId}::${m.id}`}
                    value={`${provider.agentId}::${m.id}`}
                    closeOnSelect
                  >
                    <div className="flex w-full min-w-0 items-center justify-between gap-2">
                      <span className="wrap-anywhere font-mono text-xs">
                        {m.name || m.id}
                      </span>
                      {m.id === provider.defaultModel ? (
                        <Badge
                          variant="secondary"
                          className="h-4 shrink-0 px-1 text-3xs"
                        >
                          default
                        </Badge>
                      ) : null}
                    </div>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuGroup>
            </React.Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * AI Elements: File Tree (built on shadcn Collapsible + Button).
 * Renders changed files as an expandable folder tree with git status markers.
 */
type FileTreeNode =
  | { type: "file"; name: string; path: string; status: string }
  | { type: "folder"; name: string; path: string; children: FileTreeNode[] };

function buildFileTree(
  files: Array<{ status: string; path: string }>,
): FileTreeNode[] {
  type FolderMap = Map<
    string,
    { node: Extract<FileTreeNode, { type: "folder" }>; childFolders: FolderMap }
  >;
  const rootFolders: FolderMap = new Map();
  const rootFiles: Extract<FileTreeNode, { type: "file" }>[] = [];

  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    if (parts.length <= 1) {
      rootFiles.push({
        type: "file",
        name: file.path,
        path: file.path,
        status: file.status,
      });
      continue;
    }
    let currentMap = rootFolders;
    let currentFolder: Extract<FileTreeNode, { type: "folder" }> | null = null;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      const folderPath = parts.slice(0, i + 1).join("/");
      let entry = currentMap.get(seg);
      if (!entry) {
        entry = {
          node: { type: "folder", name: seg, path: folderPath, children: [] },
          childFolders: new Map(),
        };
        currentMap.set(seg, entry);
        if (currentFolder) currentFolder.children.push(entry.node);
      }
      currentFolder = entry.node;
      currentMap = entry.childFolders;
    }
    if (currentFolder) {
      currentFolder.children.push({
        type: "file",
        name: parts[parts.length - 1]!,
        path: file.path,
        status: file.status,
      });
    }
  }

  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] =>
    nodes
      .map((n) =>
        n.type === "folder" ? { ...n, children: sortNodes(n.children) } : n,
      )
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

  return sortNodes([
    ...Array.from(rootFolders.values(), (e) => e.node),
    ...rootFiles,
  ]);
}

function FileTreeItem({
  node,
  selectedPath,
  onSelect,
  findingCounts,
  seenPaths,
}: {
  node: FileTreeNode;
  selectedPath: string | null;
  onSelect: (path: string | null) => void;
  findingCounts?: Map<string, FileFindingSummary> | undefined;
  seenPaths?: ReadonlySet<string> | undefined;
}) {
  if (node.type === "folder") {
    return (
      <Collapsible defaultOpen>
        <CollapsibleTrigger
          render={
            <Button
              variant="ghost-muted"
              size="sm"
              className="h-7 w-full justify-start gap-1.5 px-2 font-mono text-xs font-normal"
            />
          }
        >
          <ChevronRightIcon className="size-3 shrink-0 transition-transform group-data-panel-open/button:rotate-90" />
          <FolderIcon className="size-3.5 shrink-0" />
          <span className="truncate">{node.name}</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="ml-3.5 flex flex-col border-l border-border/60 pl-1.5">
            {node.children.map((child) => (
              <FileTreeItem
                key={child.path}
                node={child}
                selectedPath={selectedPath}
                onSelect={onSelect}
                findingCounts={findingCounts}
                seenPaths={seenPaths}
              />
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  const isSelected = selectedPath === node.path;
  const normalizedPath = node.path.replace(/^(?:[ab]\/|\.?\/)+/, "");
  const summary = findingCounts?.get(normalizedPath);
  const pillClass =
    summary && summary.open > 0
      ? summary.highestSeverity === "critical" ||
        summary.highestSeverity === "high"
        ? "border-destructive/30 bg-destructive/12 text-destructive"
        : summary.highestSeverity === "medium"
          ? "border-warning/30 bg-warning/12 text-warning"
          : "border-primary/25 bg-primary/10 text-primary"
      : "border-border bg-muted text-muted-foreground";

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-current={isSelected ? "true" : undefined}
      onClick={() => onSelect(isSelected ? null : node.path)}
      className={cn(
        "h-7 w-full justify-between gap-2 px-2 font-mono text-xs font-normal",
        isSelected && "bg-accent text-accent-foreground",
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{node.name}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {seenPaths?.has(node.path) ? (
          <CheckIcon
            role="img"
            aria-label="Seen"
            className="size-3.5 text-success"
          />
        ) : null}
        {summary && summary.total > 0 ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  className={cn(
                    "inline-flex h-4 min-w-4 items-center justify-center rounded-sm border px-1 font-sans text-3xs font-semibold leading-none tabular-nums",
                    pillClass,
                  )}
                />
              }
            >
              {summary.open > 0 ? summary.open : "✓"}
            </TooltipTrigger>
            <TooltipContent>
              {summary.open} open of {summary.total} review{" "}
              {summary.total === 1 ? "finding" : "findings"}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <Badge
          variant="outline"
          className="h-4 shrink-0 px-1 font-mono text-3xs"
        >
          {node.status}
        </Badge>
      </span>
    </Button>
  );
}

export function ChangedFilesTree({
  files,
  selectedPath,
  onSelect,
  findingCounts,
  seenPaths,
}: {
  files: Array<{ status: string; path: string }>;
  selectedPath: string | null;
  onSelect: (path: string | null) => void;
  findingCounts?: Map<string, FileFindingSummary>;
  seenPaths?: ReadonlySet<string>;
}) {
  const tree = React.useMemo(() => buildFileTree(files), [files]);
  if (files.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5">
      {tree.map((node) => (
        <FileTreeItem
          key={node.path}
          node={node}
          selectedPath={selectedPath}
          onSelect={onSelect}
          findingCounts={findingCounts}
          seenPaths={seenPaths}
        />
      ))}
    </div>
  );
}

/**
 * AI Elements: Suggestion chips (one-click follow-up prompts).
 */
export function AiPromptSuggestions({
  suggestions,
  onSelect,
  disabled = false,
}: {
  suggestions: string[];
  onSelect: (prompt: string) => void;
  disabled?: boolean;
}) {
  if (suggestions.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {suggestions.map((suggestion) => (
        <Button
          key={suggestion}
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => onSelect(suggestion)}
          className="h-7 rounded-full px-3 text-xs font-normal text-muted-foreground hover:text-foreground"
        >
          {suggestion}
        </Button>
      ))}
    </div>
  );
}

export function AiSourcesTrace({
  sources,
  defaultOpen = true,
}: {
  sources: AnalysisSessionEvidenceReference[];
  defaultOpen?: boolean;
}) {
  if (sources.length === 0) return null;
  return (
    <Trace>
      <TraceCollapsible defaultOpen={defaultOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine className="text-xs">
            <TraceIcon>
              <FileTextIcon />
            </TraceIcon>
            <TraceTitle>
              Used {sources.length}{" "}
              {sources.length === 1 ? "source" : "sources"}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace className="gap-1">
            {sources.map((item, index) => {
              const Icon = item.source === "code" ? FileCodeIcon : FileTextIcon;
              return (
                <TraceLine
                  key={`${item.source}-${item.reference}-${index}`}
                  className="text-xs"
                >
                  <TraceIcon>
                    <Icon />
                  </TraceIcon>
                  <TraceTitle className="whitespace-normal wrap-anywhere font-mono">
                    {item.reference}
                    <span className="ml-2 text-muted-foreground">
                      ({item.revision.slice(0, 7)})
                    </span>
                  </TraceTitle>
                </TraceLine>
              );
            })}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return String(tokens);
}

export function AiContextUsage({ usage }: { usage: InteractiveContextUsage }) {
  const clamped = Math.max(0, Math.min(100, usage.percent));
  const rounded = Math.round(clamped);
  const tone =
    clamped >= 90 ? "destructive" : clamped >= 75 ? "warning" : "default";

  return (
    <HoverCard>
      <HoverCardTrigger
        render={
          <Badge
            variant="outline"
            render={
              <div
                role="status"
                tabIndex={0}
                aria-label={`Context usage ${rounded}%`}
              />
            }
            className="cursor-default gap-1.5 font-mono tabular-nums"
          />
        }
      >
        <Progress
          value={clamped}
          size="sm"
          tone={tone}
          aria-hidden="true"
          className="w-10"
        />
        <span>
          {formatCompactTokens(usage.tokens)} /{" "}
          {formatCompactTokens(usage.contextWindow)}
        </span>
        <span className="opacity-75">{rounded}%</span>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-72">
        <div className="flex flex-col gap-3">
          <Progress value={clamped} size="sm" tone={tone}>
            <ProgressLabel>Context window</ProgressLabel>
            <ProgressValue>{() => `${rounded}%`}</ProgressValue>
          </Progress>
          <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
            <span>Used tokens</span>
            <span className="font-mono text-foreground">
              {usage.tokens.toLocaleString()} /{" "}
              {usage.contextWindow.toLocaleString()}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Use <code className="font-mono text-foreground">/compact</code> in
            the composer to summarize earlier context and free up window space.
          </p>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
