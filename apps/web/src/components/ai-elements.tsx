import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileCodeIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  SparklesIcon,
  WrapTextIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block";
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

type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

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
export function useWorkspaceModels(workspaceId: string, api: ApiFn) {
  return useQuery({
    queryKey: ["workspaces", workspaceId, "agents", "models"],
    queryFn: () => api<ProviderModelCatalog[]>(`/api/workspaces/${workspaceId}/agents/models`),
    staleTime: 5 * 60_000,
  });
}

/**
 * AI Elements: Model Selector (built on shadcn DropdownMenu).
 * Lets users pick any discovered model from their connected providers — no manual model overrides.
 */
export function WorkspaceModelPicker({
  workspaceId,
  api,
  value,
  onChange,
  variant = "button",
  disabled,
}: {
  workspaceId: string;
  api: ApiFn;
  value: SelectedModel | null;
  onChange: (next: SelectedModel) => void;
  variant?: "composer" | "button";
  disabled?: boolean;
}) {
  const catalogQuery = useWorkspaceModels(workspaceId, api);
  const providers = catalogQuery.data ?? [];

  const resolved: SelectedModel | null = React.useMemo(() => {
    if (value?.agentProfileId && value?.model) return value;
    const first = providers[0];
    if (!first) return null;
    const model = first.defaultModel || first.models[0]?.id || "";
    return model ? { agentProfileId: first.agentId, model } : null;
  }, [value, providers]);

  if (providers.length === 0) return null;

  const encodedValue = resolved ? `${resolved.agentProfileId}::${resolved.model}` : "";
  const activeProvider = providers.find((p) => p.agentId === resolved?.agentProfileId) ?? providers[0];
  const activeModelObj = activeProvider?.models.find((m) => m.id === resolved?.model);
  const displayLabel = activeModelObj?.name || resolved?.model || activeProvider?.defaultModel || "Select model";

  const triggerElement = variant === "composer" ? (
    <InputGroupButton
      size="sm"
      variant="ghost"
      disabled={disabled}
      aria-label={`Model: ${displayLabel}`}
      className="h-7 max-w-[240px] gap-1.5 px-2 font-mono text-xs text-muted-foreground hover:text-foreground"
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
        <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{displayLabel}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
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
                  <span className="font-mono text-[.65rem] font-normal text-muted-foreground">{provider.provider}</span>
                </DropdownMenuLabel>
                {provider.models.map((m) => (
                  <DropdownMenuRadioItem
                    key={`${provider.agentId}::${m.id}`}
                    value={`${provider.agentId}::${m.id}`}
                    closeOnClick
                  >
                    <div className="flex w-full min-w-0 items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs">{m.name || m.id}</span>
                      {m.id === provider.defaultModel ? (
                        <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[.6rem]">default</Badge>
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
      <Badge variant="outline" className="h-4 shrink-0 px-1 font-mono text-[.6rem]">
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
 * shadcn CodeBlock Diff Viewer.
 * Splits a unified git diff into per-file CodeBlocks with added/removed line variants, +N/-M stats, wrap toggle, and copy.
 */
type ParsedFileDiff = {
  path: string;
  raw: string;
  additions: number;
  deletions: number;
  lines: Array<{ variant: "default" | "added" | "removed" | "highlighted"; text: string }>;
};

function parseUnifiedDiff(diffText: string): ParsedFileDiff[] {
  if (!diffText.trim()) return [];
  const chunks = diffText.split(/(?=^diff --git )/m).map((c) => c.trim()).filter(Boolean);
  return chunks.map((chunk) => {
    const rawLines = chunk.split("\n");
    const headerMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLines[0] ?? "");
    const path = headerMatch?.[2] ?? headerMatch?.[1] ?? "diff";
    let additions = 0;
    let deletions = 0;
    const lines: ParsedFileDiff["lines"] = [];

    for (const line of rawLines) {
      if (line.startsWith("diff --git ") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("new file")) {
        continue;
      }
      if (line.startsWith("@@")) {
        lines.push({ variant: "highlighted", text: line });
      } else if (line.startsWith("+")) {
        additions++;
        lines.push({ variant: "added", text: line.slice(1) });
      } else if (line.startsWith("-")) {
        deletions++;
        lines.push({ variant: "removed", text: line.slice(1) });
      } else {
        lines.push({ variant: "default", text: line.startsWith(" ") ? line.slice(1) : line });
      }
    }

    return { path, raw: chunk, additions, deletions, lines };
  });
}

export function UnifiedDiffViewer({
  diff,
  selectedFile,
}: {
  diff: string;
  selectedFile: string | null;
}) {
  const [wrap, setWrap] = React.useState(false);
  const parsed = React.useMemo(() => parseUnifiedDiff(diff), [diff]);
  const visible = selectedFile
    ? parsed.filter((f) => f.path === selectedFile || f.path.endsWith(`/${selectedFile}`))
    : parsed;

  if (visible.length === 0) {
    return <p className="py-8 text-center text-xs text-muted-foreground">No diff lines to display.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      {visible.map((file) => (
        <CodeBlock key={file.path} size="sm" className="bg-card">
          <CodeBlockHeader className="border-b pb-2">
            <CodeBlockTitle className="flex items-center gap-2 font-mono text-xs">
              <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{file.path}</span>
              <span className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[.68rem]">
                {file.additions > 0 ? <span className="text-[var(--success)]">+{file.additions}</span> : null}
                {file.deletions > 0 ? <span className="text-destructive">-{file.deletions}</span> : null}
              </span>
            </CodeBlockTitle>
            <CodeBlockActions>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Wrap lines"
                aria-pressed={wrap}
                onClick={() => setWrap((w) => !w)}
              >
                <WrapTextIcon />
              </Button>
              <CodeBlockCopyButton value={file.raw} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent wrap={wrap} className="max-h-[60dvh] text-xs">
            {file.lines.map((line, index) => (
              <CodeBlockLine key={index} variant={line.variant}>
                {line.text}
              </CodeBlockLine>
            ))}
          </CodeBlockContent>
        </CodeBlock>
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
