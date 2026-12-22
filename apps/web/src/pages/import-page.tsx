import * as werkli from "@/api/generated/werkli";
import type { PostApiWorkspacesWorkspaceIdImportsStoriesBody } from "@/api/generated/models";
import { browserForgeUrl } from "@/lib/git-forge";
import {
  useAuthoringRepositories,
  useConfirmedAuthoringReadiness,
  WorkspaceSetupHint,
} from "@/components/workspace-readiness";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
  LoaderCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GitBranchIcon,
  ImportIcon,
  RefreshCwIcon,
  XCircleIcon,
  InfoIcon,
} from "lucide-react";
import type {
  Workspace,
  WorkspaceImportListResponse,
  WorkspaceImportRun,
  WorkspaceImportStage,
} from "@werkli/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { ApiError, isAuthoringReadinessError } from "@/lib/api-client";
import { pagePad, pageTitle, WorkspaceShell } from "@/lib/page-primitives";
import {
  canImportWorkspaceCode,
  canImportWorkspaceStories,
} from "@/lib/workspace-permissions";

type StoryProviderOption = "github" | "jira_cloud" | "jira_dc" | "gitlab";

const STAGE_LABELS: Record<WorkspaceImportStage, string> = {
  queued: "Queued",
  validating: "Validating",
  fetching: "Fetching repository",
  pushing: "Pushing branches & tags",
  updating_repository: "Updating workspace repository",
  fetching_issues: "Fetching issues",
  mapping: "Mapping to Features & Stories",
  publishing: "Publishing canonical context",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

type ImportReceipt = WorkspaceImportListResponse["imports"][number];

const PROVIDER_LABELS = {
  git: "Code",
  github: "GitHub stories",
  gitlab: "GitLab stories",
  jira: "Jira stories",
};

function inProgress(run: ImportReceipt) {
  return (
    run.status === "queued" ||
    run.status === "running" ||
    run.applicationIndexStatus === "pending" ||
    run.applicationIndexStatus === "running" ||
    run.contextIndexStatus === "pending"
  );
}

function indexNeedsAttention(run: ImportReceipt, canCode: boolean) {
  return (
    run.contextIndexStatus === "failed" ||
    run.contextIndexStatus === "unavailable" ||
    (canCode && Boolean(run.currentIndexErrorCode)) ||
    (run.applicationIndexStatus === "failed" && !run.browsableRevision)
  );
}

function importGroup(run: ImportReceipt, canCode: boolean) {
  if (inProgress(run)) return "In progress";
  if (
    run.status === "failed" ||
    run.canRecoverReview ||
    indexNeedsAttention(run, canCode)
  )
    return "Needs attention";
  return run.status === "cancelled" ? "Cancelled" : "Completed";
}

function indexStatusLabel(
  status: WorkspaceImportRun["applicationIndexStatus"],
  errorCode: string | null,
) {
  if (!status) return null;
  if (status === "completed") return "Werkli indexed the imported revision.";
  if (status === "failed") {
    return errorCode === "snapshot_too_large"
      ? "Code import succeeded. The imported snapshot exceeded the indexing limit."
      : `Code import succeeded. Indexing failed (${errorCode ?? "error"}).`;
  }
  return "Indexing code…";
}

export function ImportPageView({
  workspace,
  workspaceCheckFailed,
  refreshWorkspace,
}: {
  workspace: Workspace;
  workspaceCheckFailed: boolean;
  refreshWorkspace: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const canCode = canImportWorkspaceCode(workspace);
  const canStories = canImportWorkspaceStories(workspace);
  const repositories = useAuthoringRepositories(workspace.id, canStories);
  const context = repositories.data?.find((repo) => repo.kind === "context");
  const missing =
    repositories.isError || workspaceCheckFailed
      ? "check-failed"
      : context?.status !== "current" || !context.revision
        ? "import-context"
        : workspace.contextPublicationMode === "forge_review" &&
            !context.activeGitHostCurrent
          ? "import-forge"
          : null;

  const [sourceUrl, setSourceUrl] = useState("");
  const [codeUsername, setCodeUsername] = useState("");
  const [codeToken, setCodeToken] = useState("");
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [codeSubmitting, setCodeSubmitting] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const codeTokenRef = useRef<HTMLInputElement>(null);

  const [storyProvider, setStoryProvider] =
    useState<StoryProviderOption>("github");
  const [storyBaseUrl, setStoryBaseUrl] = useState("https://api.github.com");
  const [storyRepo, setStoryRepo] = useState("");
  const [storyProjectKey, setStoryProjectKey] = useState("");
  const [storyEmail, setStoryEmail] = useState("");
  const [storySubmitting, setStorySubmitting] = useState(false);
  const [storyError, setStoryError] = useState<string | null>(null);
  const storyTokenRef = useRef<HTMLInputElement>(null);

  const [expandedWarnings, setExpandedWarnings] = useState<
    Record<string, boolean>
  >({});

  const refreshImports = () =>
    queryClient.invalidateQueries({
      queryKey: werkli.getGetApiWorkspacesWorkspaceIdImportsQueryKey(
        workspace.id,
      ),
    });
  const cancelImport =
    werkli.usePostApiWorkspacesWorkspaceIdImportsImportIdCancel({
      mutation: {
        onSuccess: async (run) => {
          toast({
            title:
              run.status === "cancelled"
                ? "Import cancelled"
                : "Cancellation requested",
          });
          await refreshImports();
        },
        onError: async (error) => {
          toast({
            title:
              error instanceof ApiError
                ? error.message
                : "Could not cancel import",
          });
          await refreshImports();
        },
      },
    });

  const recoverReview =
    werkli.usePostApiWorkspacesWorkspaceIdImportsImportIdRecoverReview({
      mutation: {
        onSettled: refreshImports,
        onError: (error) =>
          toast({
            title:
              error instanceof ApiError
                ? error.message
                : "Could not check for the original pull request",
          }),
      },
    });

  const importsQuery = werkli.useGetApiWorkspacesWorkspaceIdImports(
    workspace.id,
    {
      query: {
        enabled: canCode || canStories,
        refetchInterval: (query) => {
          const runs = query.state.data?.imports ?? [];
          return runs.some(inProgress) ? 2_000 : 10_000;
        },
      },
    },
  );

  const preflightQuery =
    werkli.useGetApiWorkspacesWorkspaceIdImportsCodePreflight(workspace.id, {
      query: {
        enabled: canCode,
      },
    });

  const imports = importsQuery.data?.imports ?? [];
  const preflight = preflightQuery.data;
  const activeCodeRun = imports.find(
    (r) =>
      r.kind === "code" && (r.status === "queued" || r.status === "running"),
  );
  const activeStoryRun = imports.find(
    (r) =>
      r.kind === "stories" && (r.status === "queued" || r.status === "running"),
  );

  const needsReplaceConfirm = preflight?.state === "has_existing_commits";
  const { ready: storyFormReady, retry: refreshStorySetup } =
    useConfirmedAuthoringReadiness(
      canStories && !missing && importsQuery.isSuccess && !activeStoryRun,
      () =>
        Promise.all([
          refreshWorkspace(),
          repositories.refetch(),
          importsQuery.refetch(),
        ]),
    );

  async function handleCodeSubmit(event: React.FormEvent) {
    event.preventDefault();
    setCodeError(null);
    if (!sourceUrl.trim()) {
      setCodeError("Enter an https:// Git repository URL.");
      return;
    }
    if (needsReplaceConfirm && !confirmReplace) {
      setCodeError(
        "Confirm destructive replacement before overwriting existing commits.",
      );
      return;
    }
    const tokenToSend = codeToken.trim();
    setCodeToken("");
    setCodeSubmitting(true);
    try {
      await werkli.postApiWorkspacesWorkspaceIdImportsCode(
        workspace.id,
        {
          sourceUrl: sourceUrl.trim(),
          ...(codeUsername.trim() ? { username: codeUsername.trim() } : {}),
          ...(tokenToSend ? { token: tokenToSend } : {}),
          replaceExisting: needsReplaceConfirm ? confirmReplace : false,
        },
        { cache: "no-store" },
      );
      toast({ title: "Code import queued" });
      setConfirmReplace(false);
      await queryClient.invalidateQueries({
        queryKey: werkli.getGetApiWorkspacesWorkspaceIdImportsQueryKey(
          workspace.id,
        ),
      });
      await queryClient.invalidateQueries({
        queryKey:
          werkli.getGetApiWorkspacesWorkspaceIdImportsCodePreflightQueryKey(
            workspace.id,
          ),
      });
    } catch (error) {
      setCodeError(
        error instanceof ApiError
          ? error.message
          : "Could not start code import.",
      );
    } finally {
      setCodeSubmitting(false);
    }
  }

  function handleProviderChange(next: StoryProviderOption) {
    setStoryProvider(next);
    setStoryError(null);
    if (next === "github") setStoryBaseUrl("https://api.github.com");
    else if (next === "gitlab") setStoryBaseUrl("https://gitlab.com");
    else setStoryBaseUrl("");
  }

  async function handleStorySubmit(event: React.FormEvent) {
    event.preventDefault();
    setStoryError(null);
    const tokenInput = storyTokenRef.current;
    if (!storyFormReady || !tokenInput) return;
    const tokenToSend = tokenInput.value.trim();
    tokenInput.value = "";
    if (!tokenToSend) {
      setStoryError("Enter a one-time access token or API token.");
      return;
    }
    setStorySubmitting(true);
    try {
      const baseUrl = storyBaseUrl.trim();
      const input: PostApiWorkspacesWorkspaceIdImportsStoriesBody =
        storyProvider === "github"
          ? {
              provider: "github",
              ...(baseUrl ? { baseUrl } : {}),
              repository: storyRepo.trim(),
              token: tokenToSend,
            }
          : storyProvider === "jira_cloud" || storyProvider === "jira_dc"
            ? {
                provider: "jira",
                deployment:
                  storyProvider === "jira_cloud" ? "cloud" : "data_center",
                baseUrl,
                projectKey: storyProjectKey.trim(),
                ...(storyProvider === "jira_cloud"
                  ? { email: storyEmail.trim() }
                  : {}),
                token: tokenToSend,
              }
            : {
                provider: "gitlab",
                ...(baseUrl ? { baseUrl } : {}),
                project: storyProjectKey.trim(),
                token: tokenToSend,
              };
      const run = await werkli.postApiWorkspacesWorkspaceIdImportsStories(
        workspace.id,
        input,
        { cache: "no-store" },
      );
      await refreshImports();
      if (run.status === "queued") {
        toast({ title: "Story import queued" });
      } else {
        toast({
          title:
            run.status === "failed"
              ? "Check for the pull request in the original import receipt"
              : "Showing the original Story import receipt",
        });
        const receipt = document.getElementById(`import-run-${run.id}`);
        receipt?.focus();
        receipt?.scrollIntoView({ block: "nearest" });
      }
    } catch (error) {
      if (error instanceof ApiError && isAuthoringReadinessError(error)) {
        toast({ title: error.message });
        refreshStorySetup();
      } else {
        setStoryError(
          error instanceof ApiError
            ? error.message
            : "Could not start story import.",
        );
      }
    } finally {
      setStorySubmitting(false);
    }
  }

  function handleCancel(importId: string) {
    cancelImport.mutate({ workspaceId: workspace.id, importId });
  }

  function handleRetry(run: WorkspaceImportRun) {
    if (run.kind === "code") {
      setSourceUrl(run.sourceConfig.sourceUrl ?? "");
      setCodeUsername(run.sourceConfig.username ?? "");
      setCodeToken("");
      setConfirmReplace(false);
      setCodeError(null);
      void queryClient.invalidateQueries({
        queryKey:
          werkli.getGetApiWorkspacesWorkspaceIdImportsCodePreflightQueryKey(
            workspace.id,
          ),
      });
      codeTokenRef.current?.focus();
      toast({
        title:
          "Non-secret fields pre-filled. Enter a fresh one-time token if needed.",
      });
    } else {
      if (run.provider === "github") {
        setStoryProvider("github");
        setStoryBaseUrl(run.sourceConfig.baseUrl ?? "https://api.github.com");
        setStoryRepo(run.sourceConfig.repository ?? "");
      } else if (run.provider === "jira") {
        setStoryProvider(
          run.sourceConfig.deployment === "data_center"
            ? "jira_dc"
            : "jira_cloud",
        );
        setStoryBaseUrl(run.sourceConfig.baseUrl ?? "");
        setStoryProjectKey(run.sourceConfig.projectKey ?? "");
        setStoryEmail(run.sourceConfig.email ?? "");
      } else if (run.provider === "gitlab") {
        setStoryProvider("gitlab");
        setStoryBaseUrl(run.sourceConfig.baseUrl ?? "https://gitlab.com");
        setStoryProjectKey(run.sourceConfig.project ?? "");
      }
      if (storyTokenRef.current) storyTokenRef.current.value = "";
      setStoryError(null);
      storyTokenRef.current?.focus();
      toast({
        title: "Previous import details restored.",
      });
    }
  }

  const importGroups: Record<
    ReturnType<typeof importGroup>,
    ImportReceipt[]
  > = {
    "In progress": [],
    "Needs attention": [],
    Cancelled: [],
    Completed: [],
  };
  for (const run of imports) importGroups[importGroup(run, canCode)].push(run);

  const content =
    !canCode && !canStories ? (
      <div className={pagePad}>
        <h1 className={pageTitle}>Import</h1>
        <Alert className="mt-4">
          <AlertTitle>Import not available</AlertTitle>
          <AlertDescription>
            You need repository management permission to import code or product
            authoring permission to import stories.
          </AlertDescription>
        </Alert>
      </div>
    ) : (
      <div className={`${pagePad} flex flex-col gap-6`}>
        <div className="flex flex-col gap-1">
          {workspace.actions.includes("workspace.setup") && (
            <Link
              to="/$workspaceSlug/repositories"
              params={{ workspaceSlug: workspace.slug }}
              className="mb-1 w-fit text-sm text-muted-foreground hover:underline"
            >
              Back to Sources
            </Link>
          )}
          <div className="flex items-center gap-2">
            <ImportIcon className="size-5 text-muted-foreground" />
            <h1 className={pageTitle}>Import existing sources</h1>
          </div>
          <p className="text-sm text-muted-foreground">
            Run a one-time import of your existing Git repository or issue
            tracker backlog into this workspace. One-time tokens are encrypted
            only for the active run and wiped automatically on completion.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {canCode && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <FolderGit2Icon className="size-4" />
                  Import Code
                </CardTitle>
                <CardDescription>
                  Import full Git history (all branches and tags) over HTTPS
                  into this workspace&apos;s managed Forgejo application
                  repository.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {preflightQuery.isLoading ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Spinner className="size-4" /> Checking managed repository
                    status…
                  </div>
                ) : preflight && !preflight.ready ? (
                  <Alert>
                    <InfoIcon />
                    <AlertTitle>
                      Code import isn&apos;t available yet
                    </AlertTitle>
                    <AlertDescription>
                      {preflight.reason === "provisioning_disabled"
                        ? "Automatic provisioning is disabled on this deployment."
                        : preflight.reason === "provisioning_not_ready"
                          ? "The managed repository is not ready."
                          : preflight.reason === "provisioning_not_requested"
                            ? "Automatic setup was never started for this workspace."
                            : "Code import requires a managed primary application repository."}{" "}
                      {preflight.reason === "provisioning_not_ready" ? (
                        <>
                          Check workspace setup on{" "}
                          <Link
                            to="/$workspaceSlug"
                            params={{ workspaceSlug: workspace.slug }}
                            className="underline"
                          >
                            Overview
                          </Link>
                          .{" "}
                        </>
                      ) : null}
                      {preflight.reason === "provisioning_not_requested" ? (
                        <>
                          Open{" "}
                          <Link to="/" className="underline">
                            Workspaces
                          </Link>{" "}
                          and choose New workspace to create a managed workspace
                          for Git history import.{" "}
                        </>
                      ) : null}
                      To browse an existing repository, register it in{" "}
                      <Link
                        to="/$workspaceSlug/repositories"
                        params={{ workspaceSlug: workspace.slug }}
                        hash="primary_application"
                        className="underline"
                      >
                        Sources
                      </Link>
                      .
                    </AlertDescription>
                  </Alert>
                ) : preflight?.state === "has_existing_commits" ? (
                  <Alert variant="destructive">
                    <AlertTriangleIcon />
                    <AlertTitle>Existing commits detected</AlertTitle>
                    <AlertDescription>
                      Managed repository{" "}
                      <span className="font-mono">
                        {preflight.repositoryFullName}
                      </span>{" "}
                      already has non-seed commits ({preflight.branchCount}{" "}
                      branch{preflight.branchCount === 1 ? "" : "es"},{" "}
                      {preflight.tagCount} tag
                      {preflight.tagCount === 1 ? "" : "s"}). Importing will
                      overwrite and prune branches and tags not present in the
                      source.
                    </AlertDescription>
                  </Alert>
                ) : preflight?.state === "seed_only" ? (
                  <Alert>
                    <CheckCircle2Icon />
                    <AlertTitle>Ready for seed-only import</AlertTitle>
                    <AlertDescription>
                      Managed repository{" "}
                      <span className="font-mono">
                        {preflight.repositoryFullName}
                      </span>{" "}
                      contains only the initial seed commit on{" "}
                      <span className="font-mono">
                        {preflight.defaultBranch}
                      </span>
                      .
                    </AlertDescription>
                  </Alert>
                ) : null}

                <form
                  onSubmit={handleCodeSubmit}
                  className="flex flex-col gap-4"
                >
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="code-source-url">
                        External HTTPS Git URL
                      </FieldLabel>
                      <Input
                        id="code-source-url"
                        type="url"
                        placeholder="https://github.com/org/repo.git"
                        value={sourceUrl}
                        onChange={(e) => setSourceUrl(e.target.value)}
                        required
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="code-username">
                        Username (optional)
                      </FieldLabel>
                      <Input
                        id="code-username"
                        type="text"
                        placeholder="Defaults to x-access-token when token-only"
                        value={codeUsername}
                        onChange={(e) => setCodeUsername(e.target.value)}
                        autoComplete="off"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="code-token">
                        One-time access token (optional for public repos)
                      </FieldLabel>
                      <Input
                        ref={codeTokenRef}
                        id="code-token"
                        type="password"
                        placeholder="ghp_… or glpat-…"
                        value={codeToken}
                        onChange={(e) => setCodeToken(e.target.value)}
                        autoComplete="new-password"
                      />
                    </Field>
                  </FieldGroup>

                  {needsReplaceConfirm && (
                    <label className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                      <Checkbox
                        id="confirm-replace-existing"
                        checked={confirmReplace}
                        onCheckedChange={(checked) =>
                          setConfirmReplace(checked === true)
                        }
                      />
                      <span>
                        I understand this will permanently overwrite existing
                        commits and prune branches/tags in the managed Forgejo
                        repository.
                      </span>
                    </label>
                  )}

                  {codeError && (
                    <Alert variant="destructive">
                      <AlertDescription>{codeError}</AlertDescription>
                    </Alert>
                  )}

                  <Button
                    type="submit"
                    disabled={
                      codeSubmitting ||
                      Boolean(activeCodeRun) ||
                      (preflight ? !preflight.ready : false) ||
                      (needsReplaceConfirm && !confirmReplace)
                    }
                  >
                    {codeSubmitting ? (
                      <Spinner data-icon="inline-start" />
                    ) : null}
                    {activeCodeRun?.status === "queued"
                      ? "Code import queued"
                      : activeCodeRun
                        ? "Code import running…"
                        : needsReplaceConfirm
                          ? "Replace & import code"
                          : "Start code import"}
                  </Button>
                </form>
              </CardContent>
            </Card>
          )}

          {canStories && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <GitBranchIcon className="size-4" />
                  Import Stories
                </CardTitle>
                <CardDescription>
                  Bulk-import issues from GitHub, Jira (Cloud or Data Center),
                  or GitLab into canonical Features and Stories.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {repositories.isPending ||
                importsQuery.isPending ||
                (!missing &&
                  !importsQuery.isError &&
                  !activeStoryRun &&
                  !storyFormReady) ? (
                  <p role="status">Checking story import setup...</p>
                ) : missing || importsQuery.isError ? (
                  <WorkspaceSetupHint
                    workspaceId={workspace.id}
                    missing={missing ?? "check-failed"}
                    preserveTask
                    onRetry={refreshStorySetup}
                  />
                ) : activeStoryRun ? (
                  <p role="status">
                    {activeStoryRun.status === "queued"
                      ? "A story import is queued."
                      : "A story import is running."}{" "}
                    See Recent imports for progress.
                  </p>
                ) : (
                  <form
                    onSubmit={handleStorySubmit}
                    className="flex flex-col gap-4"
                  >
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor="story-provider">
                          Source tracker
                        </FieldLabel>
                        <NativeSelect
                          id="story-provider"
                          value={storyProvider}
                          onChange={(e) =>
                            handleProviderChange(
                              e.target.value as StoryProviderOption,
                            )
                          }
                        >
                          <NativeSelectOption value="github">
                            GitHub (.com or Enterprise Server)
                          </NativeSelectOption>
                          <NativeSelectOption value="jira_cloud">
                            Jira Cloud (REST API v3)
                          </NativeSelectOption>
                          <NativeSelectOption value="jira_dc">
                            Jira Data Center / Server (REST API v2)
                          </NativeSelectOption>
                          <NativeSelectOption value="gitlab">
                            GitLab (.com or Self-Managed)
                          </NativeSelectOption>
                        </NativeSelect>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="story-base-url">
                          {storyProvider === "jira_cloud"
                            ? "Atlassian site URL"
                            : storyProvider === "jira_dc"
                              ? "Jira base URL"
                              : "Base URL"}
                        </FieldLabel>
                        <Input
                          id="story-base-url"
                          type="url"
                          placeholder={
                            storyProvider === "github"
                              ? "https://api.github.com"
                              : storyProvider === "gitlab"
                                ? "https://gitlab.com"
                                : "https://your-site.atlassian.net"
                          }
                          value={storyBaseUrl}
                          onChange={(e) => setStoryBaseUrl(e.target.value)}
                          required={
                            storyProvider === "jira_cloud" ||
                            storyProvider === "jira_dc"
                          }
                        />
                      </Field>

                      {storyProvider === "github" ? (
                        <Field>
                          <FieldLabel htmlFor="story-repo">
                            Repository (owner/repo)
                          </FieldLabel>
                          <Input
                            id="story-repo"
                            type="text"
                            placeholder="acme/web-app"
                            value={storyRepo}
                            onChange={(e) => setStoryRepo(e.target.value)}
                            required
                          />
                        </Field>
                      ) : (
                        <Field>
                          <FieldLabel htmlFor="story-project">
                            {storyProvider === "gitlab"
                              ? "Project ID or path"
                              : "Project key"}
                          </FieldLabel>
                          <Input
                            id="story-project"
                            type="text"
                            placeholder={
                              storyProvider === "gitlab"
                                ? "group/project or 12345"
                                : "PROJ"
                            }
                            value={storyProjectKey}
                            onChange={(e) => setStoryProjectKey(e.target.value)}
                            required
                          />
                        </Field>
                      )}

                      {storyProvider === "jira_cloud" && (
                        <Field>
                          <FieldLabel htmlFor="story-email">
                            Atlassian account email
                          </FieldLabel>
                          <Input
                            id="story-email"
                            type="email"
                            placeholder="you@company.com"
                            value={storyEmail}
                            onChange={(e) => setStoryEmail(e.target.value)}
                            required
                          />
                        </Field>
                      )}

                      <Field>
                        <FieldLabel htmlFor="story-token">
                          One-time PAT / API token
                        </FieldLabel>
                        <Input
                          ref={storyTokenRef}
                          key={`${storyProvider}:${storyBaseUrl}`}
                          id="story-token"
                          type="password"
                          placeholder="Token is used once and wiped automatically"
                          autoComplete="new-password"
                          required
                        />
                      </Field>
                    </FieldGroup>

                    {storyError && (
                      <Alert variant="destructive">
                        <AlertDescription>{storyError}</AlertDescription>
                      </Alert>
                    )}

                    <Button type="submit" disabled={storySubmitting}>
                      {storySubmitting ? (
                        <Spinner data-icon="inline-start" />
                      ) : null}
                      Start story import
                    </Button>
                  </form>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        <section
          aria-labelledby="recent-imports"
          className="flex min-w-0 flex-col gap-4 text-sm"
        >
          <h2
            id="recent-imports"
            className="font-heading text-lg font-semibold tracking-tight"
          >
            Recent imports
          </h2>
          {importsQuery.isPending && (
            <p
              role="status"
              className="flex items-center gap-2 text-muted-foreground"
            >
              <Spinner aria-hidden /> Loading import history…
            </p>
          )}
          {importsQuery.isError && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-destructive/5 p-4">
              <p
                role="alert"
                className="flex items-start gap-2 text-destructive"
              >
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
                {imports.length
                  ? "Could not refresh recent imports. Showing the last known results."
                  : "Could not load recent imports."}
              </p>
              <Button
                size="sm"
                variant="secondary"
                disabled={importsQuery.isFetching}
                onClick={() => void importsQuery.refetch()}
              >
                <RefreshCwIcon data-icon="inline-start" />
                Retry loading imports
              </Button>
            </div>
          )}
          {importsQuery.isSuccess && !imports.length && (
            <p className="text-muted-foreground">
              No imports yet. Start an import above to track its progress here.
            </p>
          )}
          {Object.entries(importGroups).map(([group, runs]) => {
            if (!runs.length) return null;
            return (
              <div key={group} className="flex flex-col gap-2">
                <h3 className="flex items-baseline gap-2 font-semibold">
                  {group}
                  <span className="text-xs font-medium tabular-nums text-muted-foreground">
                    {runs.length}
                  </span>
                </h3>
                {runs.map(renderReceipt)}
              </div>
            );
          })}
        </section>
      </div>
    );

  function renderReceipt(run: ImportReceipt) {
    const isActive = run.status === "queued" || run.status === "running";
    const canRetry =
      run.status === "cancelled" ||
      (run.status === "failed" &&
        !run.canRecoverReview &&
        !(
          run.kind === "stories" &&
          run.errorCode === "publication_result_uncertain"
        ));
    const idxLabel =
      run.kind === "code" && run.status === "succeeded"
        ? indexStatusLabel(
            run.applicationIndexStatus,
            run.applicationIndexErrorCode,
          )
        : null;
    const warningsOpen = Boolean(expandedWarnings[run.id]);

    return (
      <article
        key={run.id}
        className="flex flex-col gap-2 rounded-md bg-card px-4 py-3 text-card-foreground [overflow-wrap:anywhere] focus:bg-accent focus:outline-none focus:[&_h4]:underline sm:flex-row sm:items-start sm:gap-4"
        id={`import-run-${run.id}`}
        aria-labelledby={`source-${run.id}`}
        tabIndex={-1}
        data-testid={`import-run-${run.id}`}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h4
              id={`source-${run.id}`}
              className="w-full font-semibold sm:w-auto"
            >
              {run.kind === "code"
                ? run.sourceConfig.sourceUrl
                : (run.sourceConfig.repository ??
                  run.sourceConfig.projectKey ??
                  run.sourceConfig.project ??
                  run.provider)}
            </h4>
            <span className="text-compact text-muted-foreground">
              {PROVIDER_LABELS[run.provider]}
            </span>
            {run.status === "failed" ? (
              <span className="inline-flex items-center gap-1 font-medium text-destructive">
                <XCircleIcon className="size-4" />
                Failed
              </span>
            ) : run.status === "cancelled" ? (
              <span className="text-muted-foreground">Cancelled</span>
            ) : isActive ? (
              <span className="inline-flex items-center gap-1 font-medium text-primary">
                {run.status === "queued" ? (
                  <ClockIcon className="size-4" />
                ) : (
                  <LoaderCircleIcon className="size-4 motion-safe:animate-spin" />
                )}
                {run.cancelRequestedAt
                  ? "Cancelling…"
                  : run.status === "queued"
                    ? "Queued"
                    : "Running"}
              </span>
            ) : inProgress(run) ? (
              <span className="inline-flex items-center gap-1 font-medium text-primary">
                <LoaderCircleIcon className="size-4 motion-safe:animate-spin" />
                Indexing
              </span>
            ) : indexNeedsAttention(run, canCode) ? (
              <span className="inline-flex items-center gap-1 font-medium text-warning">
                <AlertTriangleIcon className="size-4" />
                {run.contextIndexStatus === "unavailable"
                  ? "Index unavailable"
                  : "Indexing failed"}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-compact text-muted-foreground">
                <CheckCircle2Icon className="size-4 text-success" />
                Succeeded
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-compact text-muted-foreground empty:hidden">
            {run.status === "running" && (
              <span>
                {run.stage === "publishing" && run.summary?.reviewBranch
                  ? "Checking the pull request"
                  : STAGE_LABELS[run.stage]}
              </span>
            )}
            {run.progress.fetchedCount !== undefined && (
              <span>Fetched: {run.progress.fetchedCount}</span>
            )}
            {run.summary?.branchCount !== undefined && (
              <span>
                {run.summary.branchCount} branches, {run.summary.tagCount ?? 0}{" "}
                tags
              </span>
            )}
            {run.summary?.importedFeatureCount !== undefined && (
              <span>
                Imported {run.summary.importedFeatureCount} features,{" "}
                {run.summary.importedStoryCount ?? 0} stories
                {run.summary.skippedExistingCount
                  ? ` (${run.summary.skippedExistingCount} skipped)`
                  : ""}
              </span>
            )}
            {run.summary?.defaultBranch && (
              <span className="font-mono">
                default: {run.summary.defaultBranch}
              </span>
            )}
          </div>

          {run.status === "queued" && !run.cancelRequestedAt && (
            <p className="text-sm text-muted-foreground">
              Waiting for a worker. The import will start automatically. You can
              leave this page.
            </p>
          )}
          {(idxLabel ||
            (canCode &&
              (run.browsableRevision || run.currentIndexErrorCode))) && (
            <div className="text-compact text-muted-foreground">
              <span
                className={
                  run.applicationIndexStatus === "failed"
                    ? "font-medium text-warning"
                    : "font-medium"
                }
              >
                Initial index:{" "}
              </span>
              {idxLabel ?? "No indexing attempt recorded for this revision."}
              {run.summary?.revision && (
                <p className="mt-2">
                  Imported revision:{" "}
                  <code title={run.summary.revision}>
                    {run.summary.revision.slice(0, 8)}
                  </code>
                </p>
              )}
              {canCode && run.browsableRevision && (
                <p className="mt-2">
                  Currently indexed:{" "}
                  <code title={run.browsableRevision}>
                    {run.browsableRevision.slice(0, 8)}
                  </code>
                  .{" "}
                  <Link
                    to="/$workspaceSlug/code"
                    params={{ workspaceSlug: workspace.slug }}
                    search={{ q: "" }}
                    className="text-primary underline"
                  >
                    Browse Code
                  </Link>
                </p>
              )}
              {canCode && run.currentIndexErrorCode && (
                <p className="mt-2">
                  {run.currentIndexErrorCode === "snapshot_too_large"
                    ? "Push a smaller revision to the managed branch before synchronizing. The limits are 10,000 tracked files and 32 MiB of indexable text. "
                    : "The primary application still needs indexing. "}
                  <Link
                    to="/$workspaceSlug/repositories"
                    params={{ workspaceSlug: workspace.slug }}
                    hash="primary_application"
                    className="text-primary underline"
                  >
                    Open primary application source
                  </Link>{" "}
                  to synchronize it without repeating the import.
                </p>
              )}
            </div>
          )}

          {run.summary?.pullRequestUrl && (
            <div className="text-xs">
              <a
                href={browserForgeUrl(run.summary.pullRequestUrl)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-primary underline"
              >
                Review Pull Request #{run.summary.pullRequestNumber}
                <ExternalLinkIcon className="size-3" />
              </a>
            </div>
          )}

          {run.contextIndexStatus && (
            <p className="text-xs text-muted-foreground">
              {run.contextIndexStatus === "completed" ? (
                <>
                  Imported stories are available under{" "}
                  <Link
                    to="/$workspaceSlug/product"
                    params={{ workspaceSlug: workspace.slug }}
                    className="text-primary underline"
                  >
                    Published
                  </Link>
                  .
                </>
              ) : run.contextIndexStatus === "failed" ? (
                <>
                  The import was published, but context indexing failed.{" "}
                  {canCode ? (
                    <>
                      <Link
                        to="/$workspaceSlug/repositories"
                        params={{
                          workspaceSlug: workspace.slug,
                        }}
                        hash="context"
                        className="text-primary underline"
                      >
                        Open the context source
                      </Link>{" "}
                      and select Synchronize to retry indexing.
                    </>
                  ) : (
                    "Ask a workspace administrator to synchronize the context source."
                  )}
                </>
              ) : run.contextIndexStatus === "unavailable" ? (
                run.missingContextIds?.length ? (
                  <>
                    The current index no longer matches these imported IDs:{" "}
                    <code className="break-all">
                      {run.missingContextIds.join(", ")}
                    </code>
                    . Check the import revision for later edits or deletions.
                  </>
                ) : (
                  <>
                    Werkli could not verify this import.{" "}
                    <Link
                      to="/$workspaceSlug/repositories"
                      params={{
                        workspaceSlug: workspace.slug,
                      }}
                      hash="context"
                      className="text-primary underline"
                    >
                      Check the context source
                    </Link>
                  </>
                )
              ) : (
                "The import was published and is waiting for context indexing."
              )}
            </p>
          )}

          {run.summary?.commitSha &&
            (run.summary.publicationMode === "direct" ||
              run.contextIndexStatus === "unavailable") && (
              <div className="text-xs text-muted-foreground">
                Atomic commit:{" "}
                {run.summary.commitUrl ? (
                  <a
                    href={browserForgeUrl(run.summary.commitUrl)}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-primary underline"
                  >
                    {run.summary.commitSha.slice(0, 8)}
                  </a>
                ) : (
                  <span className="font-mono">
                    {run.summary.commitSha.slice(0, 8)}
                  </span>
                )}
              </div>
            )}

          {run.status === "failed" && (
            <div className="flex flex-col gap-1 text-compact">
              <p>
                {run.errorMessage ?? "Import failed."}{" "}
                <code className="text-xs text-muted-foreground">
                  {run.errorCode ?? "import_failed"}
                </code>
              </p>
              {run.kind === "code" && (
                <p className="text-muted-foreground">
                  {run.summary?.pushStarted
                    ? "The push may have started. Check the managed repository and confirm replacement before retrying."
                    : "Failure occurred before pushing. The managed repository was not modified."}
                </p>
              )}
            </div>
          )}

          {run.warnings.length > 0 && (
            <div className="pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={warningsOpen}
                onClick={() =>
                  setExpandedWarnings((prev) => ({
                    ...prev,
                    [run.id]: !prev[run.id],
                  }))
                }
              >
                {warningsOpen ? (
                  <ChevronDownIcon data-icon="inline-start" />
                ) : (
                  <ChevronRightIcon data-icon="inline-start" />
                )}
                <AlertTriangleIcon
                  data-icon="inline-start"
                  className="text-warning"
                />
                {run.warnings.length} warning
                {run.warnings.length === 1 ? "" : "s"}
              </Button>
              {warningsOpen && (
                <ul className="mt-2 flex flex-col gap-1 rounded-md bg-muted p-3 text-compact">
                  {run.warnings.map((w, i) => (
                    <li key={`${w.externalId}-${i}`}>
                      <span className="font-mono font-medium">
                        {w.externalId}
                      </span>{" "}
                      ({w.code}): {w.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 empty:hidden">
          {run.canCancel && (
            <Button
              size="sm"
              variant="outline"
              disabled={
                cancelImport.isPending &&
                cancelImport.variables?.importId === run.id
              }
              onClick={() => handleCancel(run.id)}
            >
              <XCircleIcon data-icon="inline-start" />
              Cancel
            </Button>
          )}
          {run.canRecoverReview && (
            <Button
              size="sm"
              variant="secondary"
              disabled={
                recoverReview.isPending &&
                recoverReview.variables?.importId === run.id
              }
              onClick={() =>
                recoverReview.mutate({
                  workspaceId: workspace.id,
                  importId: run.id,
                })
              }
            >
              <RefreshCwIcon data-icon="inline-start" />
              Check for pull request
            </Button>
          )}
          {canRetry && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => handleRetry(run)}
            >
              <RefreshCwIcon data-icon="inline-start" />
              Retry
            </Button>
          )}
        </div>
      </article>
    );
  }

  return (
    <WorkspaceShell
      workspace={workspace}
      active="repositories"
      title="Import · Sources"
    >
      {content}
    </WorkspaceShell>
  );
}
