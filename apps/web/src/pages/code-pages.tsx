import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { applicationSymbolKindSchema, codeSearchScopeSchema } from "@concord/contracts";
import type { ApplicationFileDetail, CodeSearchCollection } from "@concord/contracts";
import { ArrowLeftIcon, FileTextIcon, GitBranchIcon, SearchIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { FieldGroup } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ApiError, api } from "@/lib/api-client";
import { ErrorAlert, pagePad, RequestErrorAlert, SourceNotice, workspaceFor, WorkspaceShell } from "@/lib/page-primitives";

const codeScopes = codeSearchScopeSchema.options;
const applicationSymbolKinds = applicationSymbolKindSchema.options;

function normalizedSearchValues(value: unknown) {
  const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return [...new Set(values.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))].sort();
}

function normalizedEnumValues<T extends string>(value: unknown, available: readonly T[]) {
  return normalizedSearchValues(value).filter((item): item is T => available.includes(item as T));
}

function codeFileSearch(result: { connectionId: string; sourceGeneration: number; revision: string; path: string }) {
  return { connectionId: result.connectionId, sourceGeneration: result.sourceGeneration, revision: result.revision, path: result.path };
}

function formatByteCount(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type CodeSearchParams = {
  q: string;
  scope: (typeof codeScopes)[number];
  symbolKind: Array<(typeof applicationSymbolKinds)[number]>;
};

export function CodePage({ workspaceId, search }: { workspaceId: string; search: CodeSearchParams }) {
  const navigate = useNavigate();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const [selectedKinds, setSelectedKinds] = useState<string[]>(search.symbolKind);
  useEffect(() => setSelectedKinds(search.symbolKind), [search.symbolKind]);
  const code = useQuery({
    queryKey: ["workspaces", workspaceId, "code", search.q, search.scope, search.symbolKind],
    queryFn: () => {
      const query = new URLSearchParams();
      if (search.q) query.set("q", search.q);
      query.set("scope", search.scope);
      search.symbolKind.forEach((kind) => query.append("symbolKind", kind));
      return api<CodeSearchCollection>(`/api/workspaces/${workspaceId}/code?${query}`);
    },
    refetchInterval: (query) => (query.state.status === "error" || query.state.data?.indexStatus === "current" ? false : 2_000),
  });
  const hasFilters = Boolean(search.q || search.scope !== "all" || search.symbolKind.length);
  const notIndexed = code.isError && code.error instanceof ApiError && code.error.code === "application_not_indexed";
  const isHealthy = code.data?.indexStatus === "current" && code.data?.sourceStatus === "current";
  const showFiles = search.scope !== "symbols";
  const showSymbols = search.scope !== "files";

  return (
    <WorkspaceShell workspace={workspace} active="code">
      <section className={`${pagePad} flex max-w-6xl flex-col gap-5`}>
        <h1 className="sr-only">Code</h1>
        {code.data ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{code.data.repository.fullName ?? "Primary application"}</span>
            <span className="inline-flex items-center gap-1 font-mono">
              <GitBranchIcon className="size-3" />
              {code.data.repository.ref}
            </span>
            <code className="font-mono">{code.data.indexedRevision.slice(0, 7)}</code>
            <Badge variant="secondary" className="tabular-nums">{code.data.coverage.indexedFileCount} indexed</Badge>
            {code.data.coverage.excludedFileCount > 0 ? (
              <Badge variant="outline" className="tabular-nums">{code.data.coverage.excludedFileCount} excluded</Badge>
            ) : null}
          </div>
        ) : null}

        <form
          aria-label="Search and filter code"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void navigate({
              to: "/workspaces/$workspaceId/code",
              params: { workspaceId },
              search: {
                q: String(data.get("q") ?? "").trim(),
                scope: codeSearchScopeSchema.safeParse(data.get("scope")).data ?? "all",
                symbolKind: normalizedEnumValues(selectedKinds, applicationSymbolKinds),
              },
            });
          }}
        >
          <FieldGroup key={JSON.stringify(search)} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <InputGroup className="min-w-[240px] flex-1">
                <InputGroupAddon align="inline-start">
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput id="code-search" name="q" type="search" aria-label="Search code" defaultValue={search.q} maxLength={200} placeholder="Search paths, source, or symbols..." />
              </InputGroup>
              <NativeSelect id="code-scope" name="scope" aria-label="Scope" defaultValue={search.scope} className="w-36">
                {codeScopes.map((scope) => <NativeSelectOption key={scope} value={scope}>{scope[0]?.toUpperCase()}{scope.slice(1)}</NativeSelectOption>)}
              </NativeSelect>
              <Button type="submit" size="sm">Apply</Button>
              {hasFilters ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => void navigate({ to: "/workspaces/$workspaceId/code", params: { workspaceId }, search: { q: "", scope: "all", symbolKind: [] } })}>
                  <XIcon data-icon="inline-start" />
                  Clear
                </Button>
              ) : null}
            </div>
            {showSymbols ? (
              <ToggleGroup multiple variant="outline" size="sm" aria-label="Symbol kinds" value={selectedKinds} onValueChange={setSelectedKinds} className="flex-wrap justify-start">
                {applicationSymbolKinds.map((kind) => (
                  <ToggleGroupItem key={kind} value={kind}>{kind.replace("_", " ")}</ToggleGroupItem>
                ))}
              </ToggleGroup>
            ) : null}
          </FieldGroup>
        </form>

        {notIndexed ? (
          <Empty className="border py-14">
            <EmptyHeader>
              <EmptyTitle>No application repository indexed yet</EmptyTitle>
              <EmptyDescription>Connect a primary application repository in Connected sources (or wait a moment if indexing just started) to browse files and symbols here.</EmptyDescription>
            </EmptyHeader>
            <Link to="/workspaces/$workspaceId/repositories" params={{ workspaceId }} className={buttonVariants({ size: "sm" })}>
              Open Connected sources
            </Link>
          </Empty>
        ) : code.isError ? <RequestErrorAlert error={code.error} /> : null}
        {code.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading application index...</p> : null}

        {code.data ? (
          <div className="flex flex-col gap-6">
            {!isHealthy ? (
              <SourceNotice sourceStatus={code.data.sourceStatus} errorCode={code.data.sourceErrorCode} indexedRevision={code.data.indexedRevision} sourceRevision={code.data.sourceRevision} indexStatus={code.data.indexStatus} subject="application" />
            ) : null}

            {showFiles ? (
              <Card>
                <CardHeader className="border-b py-3">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle id="file-results-heading" className="text-sm font-semibold">Files</CardTitle>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      {code.data.files.length < code.data.fileMatchCount ? `${code.data.files.length} of ${code.data.fileMatchCount}` : code.data.files.length}
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="p-0">
                  {code.data.files.length ? (
                    <ul className="divide-y">
                      {code.data.files.map((file) => (
                        <li key={file.path}>
                          <Link
                            to="/workspaces/$workspaceId/code/file"
                            params={{ workspaceId }}
                            search={codeFileSearch(file)}
                            className="flex items-center justify-between gap-4 px-4 py-3 text-sm no-underline transition-colors hover:bg-muted/50"
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                              <span className="truncate font-mono text-xs font-medium text-foreground">{file.path}</span>
                            </span>
                            <span className="flex shrink-0 items-center gap-2">
                              {file.language ? <Badge variant="outline" className="font-mono text-[.65rem]">{file.language}</Badge> : null}
                              <span className="font-mono text-xs text-muted-foreground tabular-nums">{formatByteCount(file.byteCount)}</span>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="px-4 py-8 text-sm text-muted-foreground">No files match these filters.</p>
                  )}
                </CardContent>
              </Card>
            ) : null}

            {showSymbols && (code.data.symbols.length > 0 || search.scope === "symbols" || search.symbolKind.length > 0 || Boolean(search.q)) ? (
              <Card>
                <CardHeader className="border-b py-3">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle id="symbol-results-heading" className="text-sm font-semibold">Symbols</CardTitle>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      {code.data.symbols.length < code.data.symbolMatchCount ? `${code.data.symbols.length} of ${code.data.symbolMatchCount}` : code.data.symbols.length}
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="p-0">
                  {code.data.symbols.length ? (
                    <ul className="divide-y">
                      {code.data.symbols.map((symbol) => (
                        <li key={`${symbol.path}:${symbol.kind}:${symbol.name}:${symbol.startLine}:${symbol.startColumn}`}>
                          <Link
                            to="/workspaces/$workspaceId/code/file"
                            params={{ workspaceId }}
                            search={codeFileSearch(symbol)}
                            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm no-underline transition-colors hover:bg-muted/50"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <Badge variant="secondary" className="shrink-0 font-mono text-[.65rem]">{symbol.kind}</Badge>
                              <span className="truncate font-mono text-xs font-semibold text-foreground">{symbol.name}</span>
                              <span className="truncate font-mono text-xs text-muted-foreground">{symbol.path}</span>
                            </div>
                            <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">L{symbol.startLine}:{symbol.startColumn}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="px-4 py-8 text-sm text-muted-foreground">No symbols match these filters.</p>
                  )}
                </CardContent>
              </Card>
            ) : null}
          </div>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}

export type CodeFileSearchParams = {
  connectionId: string;
  sourceGeneration: number;
  revision: string;
  path: string;
};

export function CodeFilePage({ workspaceId, search }: { workspaceId: string; search: CodeFileSearchParams }) {
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const validSearch = Boolean(search.connectionId && search.sourceGeneration > 0 && search.revision && search.path);
  const detail = useQuery({
    queryKey: ["workspaces", workspaceId, "code", "file", search.connectionId, search.sourceGeneration, search.revision, search.path],
    queryFn: () => {
      const query = new URLSearchParams({ ...search, sourceGeneration: String(search.sourceGeneration) });
      return api<ApplicationFileDetail>(`/api/workspaces/${workspaceId}/code/file?${query}`);
    },
    enabled: validSearch,
  });

  const file = detail.data;
  const isHealthy = file?.indexStatus === "current" && file?.sourceStatus === "current";
  const lineCount = file ? (file.content ? file.content.replace(/\n$/, "").split("\n").length : 0) : 0;
  const hasSymbols = Boolean(file && file.symbols.length > 0);

  return (
    <WorkspaceShell workspace={workspace} active="code" title={file?.path ?? search.path}>
      <section className={`${pagePad} flex max-w-6xl flex-col gap-5`}>
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Link to="/workspaces/$workspaceId/code" params={{ workspaceId }} search={{ q: "", scope: "all", symbolKind: [] }} className="inline-flex items-center gap-1 hover:text-foreground">
            <ArrowLeftIcon className="size-3.5" />
            All code
          </Link>
          {file?.repository.fullName ? (
            <>
              <span aria-hidden>/</span>
              <span className="truncate font-medium text-foreground">{file.repository.fullName}</span>
            </>
          ) : null}
        </nav>

        {!validSearch ? <ErrorAlert message="This file link is broken." /> : null}
        {detail.isError ? <RequestErrorAlert error={detail.error} /> : null}

        {file ? (
          <>
            <header className="flex flex-wrap items-baseline justify-between gap-3">
              <h1 className="min-w-0 break-all font-mono text-xl font-semibold tracking-tight text-foreground sm:text-2xl">{file.path}</h1>
              <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {file.language ? <Badge variant="secondary" className="font-mono">{file.language}</Badge> : null}
                <span className="inline-flex items-center gap-1 font-mono">
                  <GitBranchIcon className="size-3" />
                  {file.repository.ref}
                </span>
                <code className="font-mono">{file.indexedRevision.slice(0, 7)}</code>
                <span className="tabular-nums">{lineCount} {lineCount === 1 ? "line" : "lines"}</span>
                <span className="tabular-nums">{formatByteCount(file.byteCount)}</span>
              </div>
            </header>

            {!isHealthy ? (
              <SourceNotice sourceStatus={file.sourceStatus} errorCode={file.sourceErrorCode} indexedRevision={file.indexedRevision} sourceRevision={file.sourceRevision} indexStatus={file.indexStatus} subject="application" />
            ) : null}

            <div className={hasSymbols ? "grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_260px]" : "min-w-0"}>
              <section className="min-w-0" aria-labelledby="source-code-heading">
                <h2 id="source-code-heading" className="sr-only">Source</h2>
                <CodeBlock className="bg-card">
                  <CodeBlockHeader className="border-b pb-2.5">
                    <CodeBlockTitle className="font-mono text-xs text-muted-foreground">{file.path}</CodeBlockTitle>
                    <CodeBlockActions>
                      <CodeBlockCopyButton value={file.content} />
                    </CodeBlockActions>
                  </CodeBlockHeader>
                  <CodeBlockContent aria-label="Source code" lineNumbers lineAnchors className="max-h-[75dvh] text-xs">
                    {file.content}
                  </CodeBlockContent>
                </CodeBlock>
              </section>

              {hasSymbols ? (
                <aside className="min-w-0 xl:sticky xl:top-6 xl:self-start" aria-labelledby="file-symbols-heading">
                  <Card>
                    <CardHeader className="border-b py-3">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle id="file-symbols-heading" className="text-sm font-semibold">Symbols</CardTitle>
                        <Badge variant="secondary" className="tabular-nums">{file.symbols.length}</Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="p-0">
                      <ul className="max-h-[68dvh] divide-y overflow-auto">
                        {file.symbols.map((symbol) => (
                          <li key={`${symbol.kind}:${symbol.name}:${symbol.startLine}:${symbol.startColumn}`} className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                            <div className="flex min-w-0 flex-col gap-0.5">
                              <span className="truncate font-mono font-medium text-foreground">{symbol.name}</span>
                              <span className="text-[.68rem] text-muted-foreground">{symbol.kind}</span>
                            </div>
                            <span className="shrink-0 font-mono text-[.68rem] text-muted-foreground tabular-nums">L{symbol.startLine}</span>
                          </li>
                        ))}
                      </ul>
                    </CardContent>
                  </Card>
                </aside>
              ) : null}
            </div>
          </>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}
