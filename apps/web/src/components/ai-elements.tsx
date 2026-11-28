import * as React from "react";
import { Link } from "@tanstack/react-router";
import type { AgentProfile } from "@concord/contracts";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileCodeIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
import { Input } from "@/components/ui/input";
import { InputGroupButton } from "@/components/ui/input-group";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { cn } from "@/lib/utils";

/**
 * AI Elements: Model Selector (built on shadcn DropdownMenu + InputGroupButton).
 * Groups enabled workspace agents by provider and supports an optional custom model override.
 */
export function ModelSelectorMenu({
  agents,
  selectedAgentId,
  modelOverride,
  onSelectAgent,
  onChangeModelOverride,
  disabled,
}: {
  agents: AgentProfile[];
  selectedAgentId: string;
  modelOverride: string;
  onSelectAgent: (agentId: string) => void;
  onChangeModelOverride: (model: string) => void;
  disabled?: boolean;
}) {
  const [customOpen, setCustomOpen] = React.useState(false);
  const currentAgent = agents.find((a) => a.id === selectedAgentId) ?? agents[0];
  const displayLabel = modelOverride.trim() || currentAgent?.model || currentAgent?.name || "Select model";

  const byProvider = React.useMemo(() => {
    const groups = new Map<string, AgentProfile[]>();
    for (const agent of agents) {
      const list = groups.get(agent.provider) ?? [];
      list.push(agent);
      groups.set(agent.provider, list);
    }
    return [...groups.entries()];
  }, [agents]);

  if (agents.length === 0) return null;

  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <InputGroupButton
              size="sm"
              variant="ghost"
              disabled={disabled}
              aria-label={`Model: ${displayLabel}`}
              className="h-7 max-w-[220px] gap-1.5 px-2 font-mono text-xs text-muted-foreground hover:text-foreground"
            />
          }
        >
          <SparklesIcon className="size-3.5 shrink-0" />
          <span className="truncate">{displayLabel}</span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuRadioGroup
            value={currentAgent?.id ?? ""}
            onValueChange={(value) => {
              onSelectAgent(value);
              onChangeModelOverride("");
            }}
          >
            {byProvider.map(([provider, list], index) => (
              <React.Fragment key={provider}>
                {index > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="capitalize">{provider}</DropdownMenuLabel>
                  {list.map((agent) => (
                    <DropdownMenuRadioItem key={agent.id} value={agent.id} closeOnClick>
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-xs font-medium">{agent.name}</span>
                        <span className="truncate font-mono text-[.68rem] text-muted-foreground">{agent.model}</span>
                      </div>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuGroup>
              </React.Fragment>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {customOpen || modelOverride.trim() ? (
        <Input
          aria-label="Custom model ID override"
          value={modelOverride}
          onChange={(e) => onChangeModelOverride(e.target.value)}
          onBlur={() => {
            if (!modelOverride.trim()) setCustomOpen(false);
          }}
          placeholder="Custom model ID..."
          className="h-7 w-40 font-mono text-xs"
        />
      ) : (
        <InputGroupButton
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Override model ID"
          title="Override model ID"
          onClick={() => setCustomOpen(true)}
          className="text-muted-foreground hover:text-foreground"
        >
          <SlidersHorizontalIcon className="size-3.5" />
        </InputGroupButton>
      )}
    </div>
  );
}

/**
 * AI Elements: File Tree (built on shadcn Collapsible + Button).
 * Renders changed files as an expandable folder tree with git status markers.
 */
type FileTreeNode =
  | { type: "file"; name: string; path: string; status: string }
  | { type: "folder"; name: string; path: string; children: FileTreeNode[] };

function buildFileTree(files: Array<{ status: string; path: string }>): FileTreeNode[] {
  type FolderMap = Map<string, { node: Extract<FileTreeNode, { type: "folder" }>; childFolders: FolderMap }>;
  const rootFolders: FolderMap = new Map();
  const rootFiles: Extract<FileTreeNode, { type: "file" }>[] = [];

  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    if (parts.length <= 1) {
      rootFiles.push({ type: "file", name: file.path, path: file.path, status: file.status });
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
      .map((n) => (n.type === "folder" ? { ...n, children: sortNodes(n.children) } : n))
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

  return sortNodes([...Array.from(rootFolders.values(), (e) => e.node), ...rootFiles]);
}

function FileTreeItem({
  node,
  selectedPath,
  onSelect,
}: {
  node: FileTreeNode;
  selectedPath: string | null;
  onSelect: (path: string | null) => void;
}) {
  if (node.type === "folder") {
    return (
      <Collapsible defaultOpen>
        <CollapsibleTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-full justify-start gap-1.5 px-2 font-mono text-xs font-normal text-muted-foreground hover:text-foreground"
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
              <FileTreeItem key={child.path} node={child} selectedPath={selectedPath} onSelect={onSelect} />
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  const isSelected = selectedPath === node.path;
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
      <Badge variant="outline" className="h-4 px-1 font-mono text-[.6rem] shrink-0">
        {node.status}
      </Badge>
    </Button>
  );
}

export function ChangedFilesTree({
  files,
  selectedPath,
  onSelect,
}: {
  files: Array<{ status: string; path: string }>;
  selectedPath: string | null;
  onSelect: (path: string | null) => void;
}) {
  const tree = React.useMemo(() => buildFileTree(files), [files]);
  if (files.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5">
      {tree.map((node) => (
        <FileTreeItem key={node.path} node={node} selectedPath={selectedPath} onSelect={onSelect} />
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
  disabled,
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

/**
 * AI Elements: Sources (built on shadcn Trace + TraceCollapsible).
 * Displays evidence sources cleanly as a collapsible trace list.
 */
export function AiSourcesTrace({
  sources,
  workspaceId,
  sessionId,
  codeAvailable,
  defaultOpen = true,
}: {
  sources: Array<{ source: "context" | "code"; reference: string; revision: string }>;
  workspaceId: string;
  sessionId: string;
  codeAvailable: boolean;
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
              Used {sources.length} {sources.length === 1 ? "source" : "sources"}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace className="gap-1">
            {sources.map((item, index) => {
              const Icon = item.source === "code" ? FileCodeIcon : FileTextIcon;
              const disabledLink = item.source === "code" && !codeAvailable;
              if (disabledLink) {
                return (
                  <TraceLine key={`${item.source}-${item.reference}-${index}`} className="text-xs">
                    <TraceIcon><Icon /></TraceIcon>
                    <TraceTitle className="font-mono">{item.reference}</TraceTitle>
                  </TraceLine>
                );
              }
              return (
                <Link
                  key={`${item.source}-${item.reference}-${index}`}
                  to="/workspaces/$workspaceId/sessions/$sessionId/evidence"
                  params={{ workspaceId, sessionId }}
                  search={{ source: item.source, reference: item.reference }}
                  className="no-underline"
                >
                  <TraceLine className="text-xs">
                    <TraceIcon><Icon /></TraceIcon>
                    <TraceTitle className="font-mono">
                      {item.reference}
                      <span className="ml-2 text-muted-foreground">({item.revision.slice(0, 7)})</span>
                    </TraceTitle>
                    <TraceIcon><ArrowUpRightIcon /></TraceIcon>
                  </TraceLine>
                </Link>
              );
            })}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
