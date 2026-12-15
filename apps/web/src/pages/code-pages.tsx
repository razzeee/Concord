import {
  codeQueryParams,
  type CodeSearchParams,
  type CodeRevision,
} from "@/lib/code-navigation";
import * as concord from "@/api/generated/concord";
import { Fragment, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  useWorkbenchReadiness,
  WorkspaceSetupHint,
} from "@/components/workspace-readiness";
import {
  FolderIcon,
  FileTextIcon,
  GitBranchIcon,
  SearchIcon,
  TerminalSquareIcon,
  XIcon,
} from "lucide-react";
import type { BundledLanguage, ThemedToken } from "shiki";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { isNotIndexedError } from "@/lib/api-client";
import {
  ErrorAlert,
  PageHeading,
  pagePad,
  RequestErrorAlert,
  SourceNotice,
  useWorkspace,
  WorkspaceShell,
} from "@/lib/page-primitives";
import { SourcesRequiredEmpty } from "@/components/sources-required-empty";
import { useWorkspaceSlug } from "@/lib/workspace-route";

function formatByteCount(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const EXTENSION_TO_SHIKI_LANG: Record<string, BundledLanguage> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "jsonc",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  less: "less",
  md: "markdown",
  mdx: "mdx",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  xml: "xml",
  svg: "xml",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  sql: "sql",
  graphql: "graphql",
  gql: "graphql",
  vue: "vue",
  svelte: "svelte",
  astro: "astro",
  prisma: "prisma",
  dockerfile: "dockerfile",
  nginx: "nginx",
  conf: "nginx",
  ini: "ini",
  env: "dotenv",
};

function resolveShikiLanguage(
  path: string,
  language?: string | null,
): BundledLanguage | "text" {
  const lowerPath = path.toLowerCase();
  const baseName = lowerPath.split("/").pop() ?? "";
  if (baseName === "dockerfile" || baseName.startsWith("dockerfile."))
    return "dockerfile";
  if (baseName === "makefile") return "makefile";
  const ext = baseName.includes(".") ? (baseName.split(".").pop() ?? "") : "";
  if (ext && EXTENSION_TO_SHIKI_LANG[ext]) return EXTENSION_TO_SHIKI_LANG[ext]!;
  if (language) {
    const normalized = language.toLowerCase().trim();
    if (EXTENSION_TO_SHIKI_LANG[normalized])
      return EXTENSION_TO_SHIKI_LANG[normalized]!;
    if (
      [
        "typescript",
        "javascript",
        "tsx",
        "jsx",
        "json",
        "html",
        "css",
        "markdown",
        "yaml",
        "python",
        "rust",
        "go",
        "bash",
        "sql",
        "dockerfile",
      ].includes(normalized)
    ) {
      return normalized as BundledLanguage;
    }
  }
  return "text";
}

function useIsDarkTheme() {
  const [isDark, setIsDark] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => setIsDark(root.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return isDark;
}

function useShikiTokens(
  code: string | undefined,
  path: string | undefined,
  language: string | null | undefined,
) {
  const isDark = useIsDarkTheme();
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null);

  useEffect(() => {
    if (!code || !path) {
      setTokens(null);
      return;
    }
    let cancelled = false;
    const lang = resolveShikiLanguage(path, language);
    const theme = isDark ? "github-dark" : "github-light";
    const normalized = code.replace(/\n$/, "");

    void import("shiki")
      .then(({ codeToTokens }) => codeToTokens(normalized, { lang, theme }))
      .then((result) => {
        if (!cancelled) setTokens(result.tokens);
      })
      .catch(() => {
        if (!cancelled) setTokens(null);
      });

    return () => {
      cancelled = true;
    };
  }, [code, path, language, isDark]);

  return tokens;
}

function CodeBreadcrumb({
  workspaceSlug,
  path,
  revision,
  rootLabel = "Files",
}: {
  workspaceSlug: string;
  path: string;
  revision: CodeRevision;
  rootLabel?: string;
}) {
  const segments = path ? path.split("/") : [];
  return (
    <nav
      aria-label="Repository path"
      className="flex flex-wrap items-center gap-2 text-sm"
    >
      <Link
        to="/$workspaceSlug/code"
        params={{ workspaceSlug }}
        search={{ q: "", ...revision }}
        className="hover:underline"
      >
        {rootLabel}
      </Link>
      {segments.map((segment, i) => (
        <Fragment key={i}>
          <span aria-hidden className="text-muted-foreground">
            /
          </span>
          {i === segments.length - 1 ? (
            <span aria-current="page" className="break-all font-medium">
              {segment}
            </span>
          ) : (
            <Link
              to="/$workspaceSlug/code/tree/$"
              params={{
                workspaceSlug,
                _splat: segments.slice(0, i + 1).join("/"),
              }}
              search={{ q: "", ...revision }}
              className="break-all hover:underline"
            >
              {segment}
            </Link>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

export function CodePage({
  workspaceId,
  directory = "",
  search,
}: {
  workspaceId: string;
  directory?: string;
  search: CodeSearchParams;
}) {
  const navigate = useNavigate();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  const code = concord.useGetApiWorkspacesWorkspaceIdCode(
    workspaceId,
    codeQueryParams(search, directory),
    {
      query: {
        refetchInterval: (query) =>
          search.rev ||
          query.state.status === "error" ||
          query.state.data?.indexStatus === "current"
            ? false
            : 2_000,
      },
    },
  );
  const hasFilters = Boolean(search.q);
  const changeSearch = (q: string) => {
    const nextSearch = { ...search, q };
    return directory
      ? navigate({
          to: "/$workspaceSlug/code/tree/$",
          params: { workspaceSlug, _splat: directory },
          search: nextSearch,
        })
      : navigate({
          to: "/$workspaceSlug/code",
          params: { workspaceSlug },
          search: nextSearch,
        });
  };
  const revision = code.data
    ? {
        connectionId: code.data.repository.connectionId,
        sourceGeneration: code.data.sourceGeneration,
        rev: code.data.indexedRevision,
      }
    : {};
  const folders = code.data?.folders ?? [];
  const notIndexed = isNotIndexedError(code.error);
  const isHealthy =
    code.data?.indexStatus === "current" &&
    code.data?.sourceStatus === "current";

  return (
    <WorkspaceShell workspace={workspace} active="code">
      <section className={`${pagePad} flex max-w-6xl flex-col gap-5`}>
        <PageHeading description="Browse and search the indexed application repository.">
          Code
        </PageHeading>
        {code.data ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {code.data.repository.fullName ?? "Primary application"}
            </span>
            <span className="inline-flex items-center gap-1 font-mono">
              <GitBranchIcon className="size-3" />
              {code.data.repository.ref}
            </span>
            <code className="font-mono">
              {code.data.indexedRevision.slice(0, 7)}
            </code>
            <Badge variant="secondary" className="tabular-nums">
              {code.data.coverage.indexedFileCount} indexed
            </Badge>
            {code.data.coverage.excludedFileCount > 0 ? (
              <Badge variant="outline" className="tabular-nums">
                {code.data.coverage.excludedFileCount} excluded
              </Badge>
            ) : null}
          </div>
        ) : null}

        <form
          aria-label="Search code files"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void changeSearch(String(data.get("q") ?? "").trim());
          }}
        >
          <FieldGroup key={search.q} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <InputGroup className="min-w-[240px] flex-1">
                <InputGroupAddon align="inline-start">
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  id="code-search"
                  name="q"
                  type="search"
                  aria-label="Search code"
                  defaultValue={search.q}
                  maxLength={200}
                  placeholder="Search file paths or source..."
                />
              </InputGroup>
              <Button type="submit" size="sm">
                Apply
              </Button>
              {hasFilters ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void changeSearch("")}
                >
                  <XIcon data-icon="inline-start" />
                  Clear
                </Button>
              ) : null}
            </div>
          </FieldGroup>
        </form>

        {notIndexed && !search.rev ? (
          <SourcesRequiredEmpty
            title="No application code yet"
            description="Files appear here once the primary application repository is connected and indexed."
          />
        ) : code.isError ? (
          <RequestErrorAlert error={code.error} />
        ) : null}
        {code.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading application index...
          </p>
        ) : null}

        {code.data ? (
          <div className="flex flex-col gap-6">
            {!isHealthy ? (
              <SourceNotice
                sourceStatus={code.data.sourceStatus}
                errorCode={code.data.sourceErrorCode}
                indexedRevision={code.data.indexedRevision}
                sourceRevision={code.data.sourceRevision}
                indexStatus={code.data.indexStatus}
                pinned={Boolean(search.rev)}
                subject="application"
              />
            ) : null}

            <Card>
              <CardHeader className="border-b py-3">
                <div className="flex items-center justify-between gap-2">
                  {hasFilters ? (
                    <CardTitle
                      id="file-results-heading"
                      className="text-sm font-semibold"
                    >
                      Search results
                    </CardTitle>
                  ) : (
                    <CodeBreadcrumb
                      workspaceSlug={workspaceSlug}
                      path={directory}
                      revision={revision}
                    />
                  )}
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {code.data.files.length < code.data.fileMatchCount
                      ? `${code.data.files.length} of ${code.data.fileMatchCount}`
                      : code.data.files.length + folders.length}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                {code.data.files.length || folders.length ? (
                  <ul className="divide-y">
                    {folders.map((folder) => (
                      <li key={folder}>
                        <Link
                          to="/$workspaceSlug/code/tree/$"
                          params={{ workspaceSlug, _splat: folder }}
                          search={{ ...revision, q: "" }}
                          className="flex items-center gap-2.5 px-4 py-3 text-sm hover:bg-muted/50"
                        >
                          <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate font-mono text-xs font-medium">
                            {folder.split("/").at(-1)}
                          </span>
                        </Link>
                      </li>
                    ))}
                    {code.data.files.map((file) => (
                      <li key={file.path}>
                        <Link
                          to="/$workspaceSlug/code/blob/$"
                          params={{ workspaceSlug, _splat: file.path }}
                          search={revision}
                          className="flex items-center justify-between gap-4 px-4 py-3 text-sm no-underline transition-colors hover:bg-muted/50"
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate font-mono text-xs font-medium text-foreground">
                              {hasFilters
                                ? file.path
                                : file.path.split("/").at(-1)}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-2">
                            {file.language ? (
                              <Badge
                                variant="outline"
                                className="font-mono text-3xs"
                              >
                                {file.language}
                              </Badge>
                            ) : null}
                            <span className="font-mono text-xs text-muted-foreground tabular-nums">
                              {formatByteCount(file.byteCount)}
                            </span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-4 py-8 text-sm text-muted-foreground">
                    {hasFilters
                      ? "No files match these filters."
                      : "No indexed files in this folder."}
                  </p>
                )}
              </CardContent>
            </Card>
          </div>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}

export function CodeFilePage({
  workspaceId,
  path,
  search,
}: {
  workspaceId: string;
  path: string;
  search: CodeRevision;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  const needsContext =
    !search.connectionId || !search.sourceGeneration || !search.rev;
  const codeIndex = concord.useGetApiWorkspacesWorkspaceIdCode(
    workspaceId,
    {},
    { query: { enabled: needsContext } },
  );
  const resolvedConnectionId =
    search.connectionId || codeIndex.data?.repository.connectionId || "";
  const resolvedSourceGeneration =
    search.sourceGeneration || codeIndex.data?.sourceGeneration || 0;
  const resolvedRevision = search.rev || codeIndex.data?.indexedRevision || "";
  const validSearch = Boolean(
    resolvedConnectionId &&
    resolvedSourceGeneration > 0 &&
    resolvedRevision &&
    path,
  );
  const detail = concord.useGetApiWorkspacesWorkspaceIdCodeFile(
    workspaceId,
    {
      connectionId: resolvedConnectionId,
      sourceGeneration: String(resolvedSourceGeneration),
      revision: resolvedRevision,
      path,
    },
    {
      query: {
        enabled: validSearch,
      },
    },
  );

  const file = detail.data;
  const isHealthy =
    file?.indexStatus === "current" && file?.sourceStatus === "current";
  const lineCount = file
    ? file.content
      ? file.content.replace(/\n$/, "").split("\n").length
      : 0
    : 0;
  const highlightedLines = useShikiTokens(
    file?.content,
    file?.path,
    file?.language,
  );
  const canUseEngineering = Boolean(
    workspace?.actions.includes("engineering.use"),
  );
  const [threadDialogOpen, setThreadDialogOpen] = useState(false);
  const readiness = useWorkbenchReadiness(
    workspaceId,
    canUseEngineering && threadDialogOpen,
    true,
    resolvedConnectionId,
  );
  const [threadTitle, setThreadTitle] = useState("");
  const [threadPrompt, setThreadPrompt] = useState("");

  const startThread = concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreads({
    mutation: {
      onError: (error) => {
        if (error.code === "application_revision_changed")
          void client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdRepositoriesQueryKey(
                workspaceId,
              ),
          });
      },
      onSuccess: async (res) => {
        await client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryKey(
              workspaceId,
            ),
        });
        setThreadDialogOpen(false);
        await navigate({
          to: "/$workspaceSlug/workbench/$threadNumber",
          params: { workspaceSlug, threadNumber: String(res.number) },
        });
      },
    },
  });

  function openThreadDialog() {
    if (!file) return;
    setThreadTitle(`Work on ${file.path}`);
    setThreadPrompt(
      `Inspect \`${file.path}\` and help me understand or modify it.`,
    );
    startThread.reset();
    setThreadDialogOpen(true);
  }

  return (
    <WorkspaceShell
      workspace={workspace}
      active="code"
      title={file?.path ?? path}
    >
      <section className={`${pagePad} flex min-w-0 flex-col gap-5`}>
        <CodeBreadcrumb
          workspaceSlug={workspaceSlug}
          path={path}
          rootLabel={file?.repository.fullName ?? "Files"}
          revision={
            validSearch
              ? {
                  connectionId: resolvedConnectionId,
                  sourceGeneration: resolvedSourceGeneration,
                  rev: resolvedRevision,
                }
              : {}
          }
        />

        {!validSearch ? (
          <ErrorAlert message="This file link is broken." />
        ) : null}
        {detail.isError ? <RequestErrorAlert error={detail.error} /> : null}

        {file ? (
          <>
            <header className="flex flex-wrap items-baseline justify-between gap-3">
              <h1 className="min-w-0 break-all font-mono text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
                {file.path}
              </h1>
              <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {file.language ? (
                  <Badge variant="secondary" className="font-mono">
                    {file.language}
                  </Badge>
                ) : null}
                <span className="inline-flex items-center gap-1 font-mono">
                  <GitBranchIcon className="size-3" />
                  {file.repository.ref}
                </span>
                <code className="font-mono">
                  {file.indexedRevision.slice(0, 7)}
                </code>
                <span className="tabular-nums">
                  {lineCount} {lineCount === 1 ? "line" : "lines"}
                </span>
                <span className="tabular-nums">
                  {formatByteCount(file.byteCount)}
                </span>
                {canUseEngineering ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={openThreadDialog}
                  >
                    <TerminalSquareIcon data-icon="inline-start" />
                    Start Workbench thread
                  </Button>
                ) : null}
              </div>
            </header>

            {canUseEngineering ? (
              <Dialog
                open={threadDialogOpen}
                onOpenChange={setThreadDialogOpen}
              >
                <DialogContent className="sm:max-w-lg">
                  <DialogHeader>
                    <DialogTitle>Start Workbench thread</DialogTitle>
                    <DialogDescription>
                      Start at <code>{file.indexedRevision.slice(0, 7)}</code>.
                      The prompt suggests <code>{file.path}</code>.
                    </DialogDescription>
                  </DialogHeader>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const prompt = threadPrompt.trim();
                      if (!prompt || readiness.checking || readiness.missing)
                        return;
                      startThread.mutate({
                        workspaceId,
                        data: {
                          title: threadTitle.trim() || `Work on ${file.path}`,
                          prompt,
                          repositoryId: resolvedConnectionId,
                          sourceGeneration: resolvedSourceGeneration,
                          expectedRevision: file.indexedRevision,
                        },
                      });
                    }}
                  >
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor="code-thread-title">
                          Thread title
                        </FieldLabel>
                        <Input
                          id="code-thread-title"
                          value={threadTitle}
                          onChange={(e) => setThreadTitle(e.target.value)}
                          maxLength={200}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="code-thread-prompt">
                          Prompt
                        </FieldLabel>
                        <Textarea
                          id="code-thread-prompt"
                          value={threadPrompt}
                          onChange={(e) => setThreadPrompt(e.target.value)}
                          rows={4}
                          className="min-h-24"
                          required
                          maxLength={20_000}
                        />
                      </Field>
                      {readiness.missing ? (
                        <WorkspaceSetupHint
                          workspaceId={workspaceId}
                          missing={readiness.missing}
                          onRetry={readiness.retry}
                          preserveTask
                        />
                      ) : null}
                      {startThread.isError ? (
                        <RequestErrorAlert error={startThread.error} />
                      ) : null}
                      {startThread.error?.code ===
                        "application_revision_changed" &&
                        readiness.application?.revision &&
                        readiness.application.sourceGeneration ===
                          resolvedSourceGeneration && (
                          <Link
                            to="/$workspaceSlug/code"
                            params={{ workspaceSlug }}
                            search={{
                              connectionId: resolvedConnectionId,
                              sourceGeneration: resolvedSourceGeneration,
                              q: "",
                            }}
                            className="text-sm underline"
                          >
                            Browse the current revision
                          </Link>
                        )}
                      <DialogFooter className="mt-2">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setThreadDialogOpen(false)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="submit"
                          disabled={
                            startThread.isPending ||
                            !threadPrompt.trim() ||
                            readiness.checking ||
                            Boolean(readiness.missing)
                          }
                        >
                          {startThread.isPending ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <TerminalSquareIcon data-icon="inline-start" />
                          )}
                          {startThread.isPending
                            ? "Starting..."
                            : "Start thread"}
                        </Button>
                      </DialogFooter>
                    </FieldGroup>
                  </form>
                </DialogContent>
              </Dialog>
            ) : null}

            {!isHealthy ? (
              <SourceNotice
                sourceStatus={file.sourceStatus}
                errorCode={file.sourceErrorCode}
                indexedRevision={file.indexedRevision}
                sourceRevision={file.sourceRevision}
                indexStatus={file.indexStatus}
                pinned={Boolean(search.rev)}
                subject="application"
              />
            ) : null}

            <section className="min-w-0" aria-labelledby="source-code-heading">
              <h2 id="source-code-heading" className="sr-only">
                Source
              </h2>
              <CodeBlock className="bg-card">
                <CodeBlockHeader className="border-b pb-2.5">
                  <CodeBlockTitle className="font-mono text-xs text-muted-foreground">
                    {file.path}
                  </CodeBlockTitle>
                  <CodeBlockActions>
                    <CodeBlockCopyButton value={file.content} />
                  </CodeBlockActions>
                </CodeBlockHeader>
                <CodeBlockContent
                  aria-label="Source code"
                  lineNumbers
                  lineAnchors
                  className="overflow-x-auto overflow-y-visible text-xs"
                >
                  {highlightedLines
                    ? highlightedLines.map((line, index) => (
                        <CodeBlockLine key={index} id={`L${index + 1}`}>
                          {line.length === 0
                            ? "\n"
                            : line.map((token, tokenIndex) => (
                                <span
                                  key={tokenIndex}
                                  style={{
                                    color: token.color,
                                    fontStyle:
                                      token.fontStyle && token.fontStyle & 1
                                        ? "italic"
                                        : undefined,
                                    fontWeight:
                                      token.fontStyle && token.fontStyle & 2
                                        ? 600
                                        : undefined,
                                    textDecoration:
                                      token.fontStyle && token.fontStyle & 4
                                        ? "underline"
                                        : undefined,
                                  }}
                                >
                                  {token.content}
                                </span>
                              ))}
                        </CodeBlockLine>
                      ))
                    : file.content}
                </CodeBlockContent>
              </CodeBlock>
            </section>
          </>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}
