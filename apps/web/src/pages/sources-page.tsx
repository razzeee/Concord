import { forgejoConnectionSchema } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { lazy, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  CopyIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import type {
  ForgejoConnection,
  ForgejoRepositorySummary,
  RepositoryConnection,
  RepositoryKind,
  Workspace,
} from "@concord/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  RichCombobox,
  type RichComboboxOption,
} from "@/components/rich-combobox";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api-client";
import {
  pagePad,
  pageTitle,
  repositoryStatusCopy,
  RequestErrorAlert,
  WorkspaceShell,
} from "@/lib/page-primitives";

const PenpotSettingsCard = lazy(() =>
  import("@/penpot").then((m) => ({ default: m.PenpotSettingsCard })),
);

const repositoryKinds: {
  kind: RepositoryKind;
  title: string;
  description: string;
}[] = [
  {
    kind: "context",
    title: "Context repository",
    description: "Stories, decisions, and design notes.",
  },
  {
    kind: "primary_application",
    title: "Primary application",
    description: "The application code your team ships.",
  },
];

type StatusTone = "healthy" | "warning" | "error" | "neutral";

function statusTone(
  status: RepositoryConnection["status"] | "empty" | "managed",
): StatusTone {
  if (status === "current" || status === "managed") return "healthy";
  if (status === "stale") return "warning";
  if (status === "unavailable") return "error";
  return "neutral";
}

function StatusPill({
  tone,
  children,
}: {
  tone: StatusTone;
  children: React.ReactNode;
}) {
  const styles: Record<StatusTone, string> = {
    healthy: "border-success/25 bg-success/10 text-success",
    warning: "border-warning/30 bg-warning/10 text-warning",
    error: "border-destructive/30 bg-destructive/10 text-destructive",
    neutral: "border-border bg-muted/70 text-muted-foreground",
  };
  const dot: Record<StatusTone, string> = {
    healthy: "bg-success",
    warning: "bg-warning",
    error: "bg-destructive",
    neutral: "bg-muted-foreground/60",
  };
  return (
    <span
      role="status"
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${styles[tone]}`}
    >
      <span aria-hidden className={`size-1.5 rounded-full ${dot[tone]}`} />
      {children}
    </span>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.add({ title: `Copied ${label}` });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.add({
        title: "Copy failed",
        description: "Select and copy the value manually.",
      });
    }
  };
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      onClick={() => void handleCopy()}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      className="text-muted-foreground hover:text-foreground"
    >
      {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
    </Button>
  );
}

function SettingsSection({
  title,
  description,
  badge,
  children,
}: {
  title: string;
  description: string;
  badge?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="grid grid-cols-1 gap-5 border-t border-border/80 py-8 lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-10">
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[0.9375rem] font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {badge}
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

export function RepositoriesPage({ workspaceId }: { workspaceId: string }) {
  const client = useQueryClient();
  const workspaces = concord.useGetApiWorkspaces();
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const isArchived = Boolean(workspace?.archivedAt);
  const canManage =
    !isArchived &&
    (workspace?.actions.includes("repositories.manage") ?? false);
  const repositories = concord.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId,
    {
      query: {
        refetchInterval: 2_000,
      },
    },
  );
  const forgejoKey =
    concord.getGetApiWorkspacesWorkspaceIdForgejoQueryKey(workspaceId);
  const forgejoRepositoriesKey =
    concord.getGetApiWorkspacesWorkspaceIdForgejoRepositoriesQueryKey(
      workspaceId,
    );
  const forgejo = concord.useGetApiWorkspacesWorkspaceIdForgejo(workspaceId, {
    query: {
      select: (connection) => forgejoConnectionSchema.parse(connection),
      retry: false,
    },
  });
  const accessibleRepositories =
    concord.useGetApiWorkspacesWorkspaceIdForgejoRepositories(workspaceId, {
      query: {
        enabled: false,
      },
    });
  const refresh = () =>
    client.invalidateQueries({
      queryKey:
        concord.getGetApiWorkspacesWorkspaceIdRepositoriesQueryKey(workspaceId),
    });
  const save = concord.usePutApiWorkspacesWorkspaceIdRepositoriesKind({
    mutation: {
      onSuccess: async () => {
        await refresh();
        toast.add({ title: "Repository connection updated" });
      },
    },
  });
  const synchronize =
    concord.usePostApiWorkspacesWorkspaceIdRepositoriesKindSynchronize({
      mutation: {
        onSuccess: async () => {
          await refresh();
          toast.add({ title: "Synchronization requested" });
        },
      },
    });
  const remove = concord.useDeleteApiWorkspacesWorkspaceIdRepositoriesKind({
    mutation: {
      onSuccess: async () => {
        await refresh();
        toast.add({ title: "Repository removed" });
      },
    },
  });
  const testForgejo = concord.usePostApiWorkspacesWorkspaceIdForgejoTest({
    mutation: {
      onSettled: () => client.invalidateQueries({ queryKey: forgejoKey }),
    },
  });
  const saveForgejo = concord.usePutApiWorkspacesWorkspaceIdForgejo({
    mutation: {
      onSuccess: async () => {
        toast.add({ title: "Forgejo connection saved" });
        await Promise.all([
          client.invalidateQueries({ queryKey: forgejoKey }),
          client.resetQueries({ queryKey: forgejoRepositoriesKey }),
          refresh(),
        ]);
      },
    },
  });
  const connectForgejo =
    concord.usePostApiWorkspacesWorkspaceIdForgejoRepositories({
      mutation: {
        onSuccess: async () => {
          toast.add({ title: "Forgejo repository connected" });
          await Promise.all([
            refresh(),
            client.invalidateQueries({ queryKey: forgejoKey }),
            client.invalidateQueries({ queryKey: forgejoRepositoriesKey }),
          ]);
        },
      },
    });
  const savePublicationMode = concord.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async () => {
        toast.add({ title: "Publication policy saved" });
        await client.invalidateQueries({
          queryKey: concord.getGetApiWorkspacesQueryKey(),
        });
      },
    },
  });

  const error =
    repositories.error ?? save.error ?? synchronize.error ?? remove.error;
  const forgejoMissing =
    forgejo.error instanceof ApiError && forgejo.error.status === 404;
  const repoList = repositories.data ?? [];
  const syncedCount = repoList.filter(
    (repo) => repo.status === "current",
  ).length;
  const currentMode = workspace?.contextPublicationMode ?? "direct";

  return (
    <WorkspaceShell workspace={workspace} active="repositories">
      <section className={`${pagePad} max-w-6xl`}>
        {/* Page Header */}
        <header className="flex flex-col gap-4 pb-7 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className={pageTitle}>Sources</h1>
            <p className="mt-1.5 max-w-[66ch] text-sm leading-6 text-muted-foreground">
              Each operation pins a recorded commit, even if its branch moves
              later. Automatically provisioned repositories are platform-owned
              and stay in place if replaced or removed.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pt-1">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground">
              <span
                aria-hidden
                className={`size-1.5 rounded-full ${syncedCount === repositoryKinds.length ? "bg-success" : syncedCount > 0 ? "bg-warning" : "bg-muted-foreground/50"}`}
              />
              <span className="tabular-nums">
                {syncedCount}/{repositoryKinds.length} synced
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground">
              <GitBranchIcon className="size-3.5" />
              {currentMode === "forgejo_review"
                ? "Forgejo review"
                : "Direct publish"}
            </span>
          </div>
        </header>

        {isArchived ? (
          <div className="mb-6">
            <Alert>
              <AlertTitle>This workspace is archived</AlertTitle>
              <AlertDescription>
                Sources, publication policy, and command access policy are
                read-only while this workspace is archived.
              </AlertDescription>
            </Alert>
          </div>
        ) : null}

        {error ? (
          <div className="mb-6">
            <RequestErrorAlert error={error} />
          </div>
        ) : null}

        {/* Hero Section: Connected Repositories */}
        <div className="mb-8">
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <h2 className="text-[0.9375rem] font-semibold tracking-tight text-foreground">
              Connected repositories
            </h2>
            <span className="text-xs text-muted-foreground">
              Pinned revisions govern all analysis and drafts
            </span>
          </div>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {repositoryKinds.map(({ kind, title, description }) => {
              const connection = repoList.find((item) => item.kind === kind);
              const syncingThis =
                synchronize.isPending && synchronize.variables?.kind === kind;
              const removingThis =
                remove.isPending && remove.variables?.kind === kind;
              return (
                <article
                  className="repository-card flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card"
                  key={kind}
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-3 border-b border-border/80 px-5 py-4">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
                        <h3 className="text-[0.9375rem] font-semibold tracking-tight text-foreground">
                          {title}
                        </h3>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {description}
                      </p>
                    </div>
                    <StatusPill
                      tone={statusTone(connection?.status ?? "empty")}
                    >
                      {connection
                        ? repositoryStatusCopy[connection.status]
                        : "Not connected"}
                    </StatusPill>
                  </div>

                  {/* Pinned Revision Ledger */}
                  <div className="flex-1 px-5 py-4">
                    {connection ? (
                      <div className="space-y-3">
                        {/* Highlighted Pinned Commit Strip */}
                        <div className="rounded-md border border-border/80 bg-muted/35 px-3.5 py-2.5">
                          <dl className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                                <GitCommitHorizontalIcon className="size-3.5 text-pin" />
                                Pinned revision
                              </dt>
                              <div className="flex min-w-0 items-center gap-1">
                                <dd
                                  className={`min-w-0 wrap-anywhere text-xs ${
                                    connection.revision
                                      ? "rounded border-l-2 border-pin bg-pin-surface px-2 py-0.5 font-mono text-pin"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  {connection.revision ??
                                    "Pending first synchronization"}
                                </dd>
                                {connection.revision ? (
                                  <CopyButton
                                    value={connection.revision}
                                    label="pinned revision"
                                  />
                                ) : null}
                              </div>
                            </div>
                          </dl>
                        </div>

                        {/* Metadata Grid */}
                        <dl className="divide-y divide-border/60 text-xs">
                          {[
                            ["Repository", connection.url],
                            [
                              "Provider",
                              connection.provider
                                ? `Forgejo, ${connection.provider.fullName}`
                                : "Generic Git",
                            ],
                            ["Reference", connection.ref],
                            [
                              "Source time",
                              connection.sourceTimestamp
                                ? new Date(
                                    connection.sourceTimestamp,
                                  ).toLocaleString()
                                : "Not recorded",
                            ],
                            [
                              "Last checked",
                              connection.synchronizedAt
                                ? new Date(
                                    connection.synchronizedAt,
                                  ).toLocaleString()
                                : "Not yet",
                            ],
                            ["Error code", connection.errorCode],
                          ]
                            .filter(([, value]) => value !== null)
                            .map(([term, value]) => (
                              <div
                                key={term}
                                className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[110px_minmax(0,1fr)] sm:items-baseline"
                              >
                                <dt className="text-muted-foreground">
                                  {term}
                                </dt>
                                <dd
                                  className={`min-w-0 wrap-anywhere ${
                                    term === "Error code"
                                      ? "font-mono text-destructive"
                                      : term === "Reference" ||
                                          term === "Repository"
                                        ? "font-mono text-foreground"
                                        : "text-foreground"
                                  }`}
                                >
                                  {value}
                                </dd>
                              </div>
                            ))}
                        </dl>
                      </div>
                    ) : (
                      <div className="rounded-md border border-dashed border-border bg-muted/20 px-4 py-5 text-sm text-muted-foreground">
                        Register this source below to verify access and pin its
                        first commit.
                      </div>
                    )}

                    {/* Connection Forms */}
                    {canManage &&
                    forgejo.data &&
                    connection?.provider?.connectionId !== forgejo.data.id ? (
                      <ForgejoRepositoryForm
                        workspaceId={workspaceId}
                        kind={kind}
                        repositories={accessibleRepositories.data}
                        loading={accessibleRepositories.isFetching}
                        connect={connectForgejo}
                      />
                    ) : null}

                    {canManage ? (
                      <RepositoryForm
                        workspaceId={workspaceId}
                        kind={kind}
                        connection={connection}
                        save={save}
                        separated={Boolean(
                          forgejo.data &&
                          connection?.provider?.connectionId !==
                            forgejo.data.id,
                        )}
                      />
                    ) : null}
                  </div>

                  {/* Card Footer Actions */}
                  {canManage && connection ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-muted/25 px-5 py-3">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={synchronize.isPending}
                        onClick={() =>
                          synchronize.mutate({ workspaceId, kind })
                        }
                      >
                        {syncingThis ? (
                          <Spinner data-icon="inline-start" />
                        ) : (
                          <RefreshCwIcon className="size-3.5" />
                        )}
                        Synchronize
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        disabled={remove.isPending}
                        onClick={() => remove.mutate({ workspaceId, kind })}
                      >
                        {removingThis ? (
                          <Spinner data-icon="inline-start" />
                        ) : (
                          <Trash2Icon className="size-3.5" />
                        )}
                        Remove
                      </Button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </div>

        {/* Section: Forgejo Host */}
        <ForgejoSection
          workspaceId={workspaceId}
          connection={forgejo.data}
          managedRepositories={repoList.filter(
            (repo) => repo.provider?.type === "forgejo",
          )}
          loadError={!forgejoMissing ? forgejo.error : null}
          canManage={canManage}
          loading={forgejo.isPending}
          test={testForgejo}
          save={saveForgejo}
          repositories={accessibleRepositories}
          onLoadRepositories={async () => {
            await accessibleRepositories.refetch();
            await client.invalidateQueries({ queryKey: forgejoKey });
          }}
        />

        {/* Section: Draft Publication Policy */}
        <PublicationPolicySection
          workspaceId={workspaceId}
          workspace={workspace}
          forgejo={forgejo.data}
          contextRepository={repoList.find((item) => item.kind === "context")}
          save={savePublicationMode}
        />

        {/* Section: Command Access Policy */}
        {workspace?.actions.includes("workspace.setup") ? (
          <CommandAccessPolicySection
            key={workspaceId}
            workspaceId={workspaceId}
            isArchived={isArchived}
          />
        ) : null}

        {/* Section: Penpot Design Studio */}
        {workspace?.capabilities.includes("design") ? (
          <SettingsSection
            title="Design studio"
            description="Connect a Penpot instance to import design snapshots and receive update webhooks."
          >
            <PenpotSettingsCard workspace={workspace} />
          </SettingsSection>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}

function ForgejoSection({
  workspaceId,
  connection,
  managedRepositories,
  loadError,
  canManage,
  loading,
  test,
  save,
  repositories,
  onLoadRepositories,
}: {
  workspaceId: string;
  connection: ForgejoConnection | undefined;
  managedRepositories: RepositoryConnection[];
  loadError: Error | null;
  canManage: boolean;
  loading: boolean;
  test: ReturnType<
    typeof concord.usePostApiWorkspacesWorkspaceIdForgejoTest<ApiError>
  >;
  save: ReturnType<
    typeof concord.usePutApiWorkspacesWorkspaceIdForgejo<ApiError>
  >;
  repositories: ReturnType<typeof useQuery<ForgejoRepositorySummary[], Error>>;
  onLoadRepositories: () => Promise<void>;
}) {
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [showExternalForm, setShowExternalForm] = useState(false);
  useEffect(() => {
    if (connection) setBaseUrl(connection.baseUrl);
  }, [connection]);

  const mutationError =
    loadError ?? test.error ?? save.error ?? repositories.error;
  const usingManaged = !connection && managedRepositories.length > 0;
  const formVisible = !usingManaged || showExternalForm;

  return (
    <SettingsSection
      title="Forgejo host"
      description={
        usingManaged
          ? "Repositories are hosted on Concord's built-in Forgejo server. Connect an external server only to import repositories hosted elsewhere."
          : "Connect a Forgejo account so Concord can browse repositories and open review pull requests."
      }
      badge={
        <StatusPill
          tone={
            usingManaged ? "healthy" : statusTone(connection?.status ?? "empty")
          }
        >
          {connection
            ? repositoryStatusCopy[connection.status]
            : usingManaged
              ? "Managed (built-in)"
              : "Not connected"}
        </StatusPill>
      }
    >
      <div className="rounded-lg border border-border bg-card p-5">
        {usingManaged && !showExternalForm ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <ServerIcon className="mt-0.5 size-4 shrink-0 text-success" />
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium text-foreground">
                  Using built-in Forgejo for{" "}
                  {managedRepositories
                    .map((r) => r.provider?.fullName)
                    .filter(Boolean)
                    .join(" and ")}
                  .
                </p>
                <p className="text-xs text-muted-foreground">
                  No external access token is required unless you want to bring
                  your own Forgejo server.
                </p>
              </div>
            </div>
            {canManage ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowExternalForm(true)}
              >
                Connect external Forgejo
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-5">
            {connection ? (
              <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-md border border-border/70 bg-muted/30 px-4 py-3 text-xs sm:grid-cols-2">
                {[
                  ["Account", connection.account.username],
                  [
                    "Credential",
                    connection.credentialConfigured
                      ? "Configured"
                      : "Not configured",
                  ],
                  ["Base URL", connection.baseUrl],
                  ["Updated", new Date(connection.updatedAt).toLocaleString()],
                  ["Error code", connection.errorCode],
                ]
                  .filter(([, value]) => value !== null)
                  .map(([term, value]) => (
                    <div key={term} className="min-w-0">
                      <dt className="text-muted-foreground">{term}</dt>
                      <dd
                        className={`mt-0.5 wrap-anywhere font-medium ${
                          term === "Error code"
                            ? "font-mono text-destructive"
                            : term === "Base URL"
                              ? "font-mono text-foreground"
                              : "text-foreground"
                        }`}
                      >
                        {value}
                      </dd>
                    </div>
                  ))}
              </dl>
            ) : !usingManaged ? (
              <p className="text-sm text-muted-foreground">
                {loading
                  ? "Loading Forgejo connection..."
                  : "No Forgejo account is connected to this workspace."}
              </p>
            ) : null}

            {canManage && formVisible ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const input = { baseUrl, token };
                  const submitter = (event.nativeEvent as SubmitEvent)
                    .submitter;
                  const action =
                    submitter instanceof HTMLButtonElement
                      ? submitter.value
                      : "save";
                  if (action === "test")
                    test.mutate({ workspaceId, data: input });
                  else
                    save.mutate(
                      { workspaceId, data: input },
                      { onSuccess: () => setToken("") },
                    );
                }}
              >
                <FieldGroup>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="forgejo-base-url">
                        Forgejo base URL
                      </FieldLabel>
                      <Input
                        id="forgejo-base-url"
                        type="url"
                        value={baseUrl}
                        onChange={(event) => {
                          setBaseUrl(event.target.value);
                          test.reset();
                        }}
                        placeholder="https://forgejo.example.com"
                        required
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="forgejo-token">
                        {connection ? "New access token" : "Access token"}
                      </FieldLabel>
                      <Input
                        id="forgejo-token"
                        type="password"
                        value={token}
                        onChange={(event) => {
                          setToken(event.target.value);
                          test.reset();
                        }}
                        autoComplete="new-password"
                        required
                      />
                    </Field>
                  </div>
                  {test.data ? (
                    <p
                      role="status"
                      className="text-sm font-medium text-success"
                    >
                      Connection succeeded for {test.data.username}.
                    </p>
                  ) : null}
                  {mutationError ? (
                    <RequestErrorAlert error={mutationError} />
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button
                      type="submit"
                      name="action"
                      value="save"
                      size="sm"
                      disabled={test.isPending || save.isPending}
                    >
                      {save.isPending ? "Saving..." : "Save connection"}
                    </Button>
                    <Button
                      type="submit"
                      name="action"
                      value="test"
                      size="sm"
                      variant="outline"
                      disabled={test.isPending || save.isPending}
                    >
                      {test.isPending ? "Testing..." : "Test connection"}
                    </Button>
                    {connection ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={repositories.isFetching}
                        onClick={onLoadRepositories}
                      >
                        {repositories.isFetching
                          ? "Loading..."
                          : "Load accessible repositories"}
                      </Button>
                    ) : null}
                    {usingManaged ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setShowExternalForm(false)}
                      >
                        Cancel
                      </Button>
                    ) : null}
                  </div>
                  {repositories.isSuccess ? (
                    <p role="status" className="text-xs text-muted-foreground">
                      {repositories.data.length} accessible{" "}
                      {repositories.data.length === 1
                        ? "repository"
                        : "repositories"}{" "}
                      loaded. Select one in the repository cards above.
                    </p>
                  ) : null}
                </FieldGroup>
              </form>
            ) : null}
          </div>
        )}
      </div>
    </SettingsSection>
  );
}

function PublicationPolicySection({
  workspaceId,
  workspace,
  forgejo,
  contextRepository,
  save,
}: {
  workspaceId: string;
  workspace: Workspace | undefined;
  forgejo: ForgejoConnection | undefined;
  contextRepository: RepositoryConnection | undefined;
  save: ReturnType<typeof concord.usePatchApiWorkspacesWorkspaceId<ApiError>>;
}) {
  const reviewAvailable =
    forgejo?.status === "current" &&
    contextRepository?.status === "current" &&
    Boolean(contextRepository.revision) &&
    contextRepository.provider?.connectionId === forgejo.id;
  const currentMode = workspace?.contextPublicationMode ?? "direct";
  const isArchived = Boolean(workspace?.archivedAt);
  const canChange =
    !isArchived && Boolean(workspace?.actions.includes("workspace.setup"));

  return (
    <SettingsSection
      title="Draft publication"
      description="Control whether validated context drafts commit straight to the branch or require a merged Forgejo pull request."
      badge={
        <StatusPill
          tone={currentMode === "forgejo_review" ? "healthy" : "neutral"}
        >
          {currentMode === "forgejo_review" ? "Review" : "Direct"}
        </StatusPill>
      }
    >
      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-foreground">
            {currentMode === "forgejo_review"
              ? "Forgejo review required"
              : "Direct publication"}
          </h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {currentMode === "forgejo_review"
              ? "Validated drafts create a branch and pull request. Context becomes authoritative only after Forgejo reports the merge."
              : "Checked drafts are committed straight to the context repository."}
          </p>
        </div>
        {canChange ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate({
                workspaceId,
                data: {
                  contextPublicationMode: String(
                    new FormData(event.currentTarget).get(
                      "contextPublicationMode",
                    ),
                  ) as Workspace["contextPublicationMode"],
                },
              });
            }}
            className="space-y-2.5"
          >
            <div className="flex flex-wrap items-end gap-3">
              <Field className="w-full sm:w-72">
                <FieldLabel
                  htmlFor="context-publication-mode"
                  className="text-xs text-muted-foreground"
                >
                  How drafts are published
                </FieldLabel>
                <NativeSelect
                  id="context-publication-mode"
                  name="contextPublicationMode"
                  defaultValue={currentMode}
                  key={currentMode}
                  className="w-full"
                >
                  <NativeSelectOption value="direct">
                    Publish directly
                  </NativeSelectOption>
                  <NativeSelectOption
                    value="forgejo_review"
                    disabled={!reviewAvailable}
                  >
                    Require Forgejo review
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving..." : "Save policy"}
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              {reviewAvailable
                ? "Forgejo review is available for the connected context repository."
                : "Connect the context repository through Forgejo to enable pull-request review."}
            </p>
            {save.isError ? (
              <div className="mt-3">
                <RequestErrorAlert error={save.error} />
              </div>
            ) : null}
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">
            {isArchived
              ? "Publication policy cannot be changed while this workspace is archived."
              : "Only a workspace admin can change this policy."}
          </p>
        )}
      </div>
    </SettingsSection>
  );
}

function CommandAccessPolicySection({
  workspaceId,
  isArchived,
}: {
  workspaceId: string;
  isArchived: boolean;
}) {
  const client = useQueryClient();
  const key =
    concord.getGetApiWorkspacesWorkspaceIdCommandAccessPolicyQueryKey(
      workspaceId,
    );
  const policy =
    concord.useGetApiWorkspacesWorkspaceIdCommandAccessPolicy(workspaceId);
  const save = concord.usePutApiWorkspacesWorkspaceIdCommandAccessPolicy({
    mutation: {
      onSuccess: (data) => {
        client.setQueryData(key, data);
        toast.add({ title: "Command access policy saved" });
      },
    },
  });

  const destCount = policy.data?.destinations.length ?? 0;
  const secretCount = policy.data?.secretNames.length ?? 0;

  return (
    <SettingsSection
      title="Command access policy"
      description="Allow-list the HTTPS origins and secret names that commands may request. Listing an entry does not automatically grant access."
      badge={
        policy.data ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[0.7rem] font-medium text-muted-foreground tabular-nums">
            <ShieldCheckIcon className="size-3" />
            {destCount + secretCount} rules
          </span>
        ) : null
      }
    >
      <div className="rounded-lg border border-border bg-card p-5">
        {policy.data ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const lines = (name: string) =>
                String(form.get(name))
                  .split("\n")
                  .map((line) => line.trim())
                  .filter(Boolean);
              save.mutate({
                workspaceId,
                data: {
                  destinations: lines("destinations"),
                  secretNames: lines("secretNames"),
                },
              });
            }}
          >
            <FieldGroup>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="command-destinations">
                    HTTPS origins (one per line)
                  </FieldLabel>
                  <Textarea
                    id="command-destinations"
                    name="destinations"
                    rows={4}
                    disabled={isArchived}
                    defaultValue={policy.data.destinations.join("\n")}
                    placeholder="https://packages.example.org"
                    className="font-mono text-xs"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="command-secrets">
                    Secret names (one per line, never values)
                  </FieldLabel>
                  <Textarea
                    id="command-secrets"
                    name="secretNames"
                    rows={4}
                    disabled={isArchived}
                    defaultValue={policy.data.secretNames.join("\n")}
                    placeholder="PACKAGE_READ_TOKEN"
                    className="font-mono text-xs"
                  />
                </Field>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-xs text-muted-foreground">
                  {isArchived
                    ? "Restore this workspace in Settings to edit command access policy."
                    : "Leave a list empty to disallow all requests of that kind."}
                </p>
                {!isArchived ? (
                  <Button type="submit" size="sm" disabled={save.isPending}>
                    {save.isPending
                      ? "Saving..."
                      : "Save command access policy"}
                  </Button>
                ) : null}
              </div>
            </FieldGroup>
          </form>
        ) : null}
        {policy.error || save.error ? (
          <div className="mt-4">
            <RequestErrorAlert error={(policy.error ?? save.error)!} />
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function ForgejoRepositoryForm({
  workspaceId,
  kind,
  repositories,
  loading,
  connect,
}: {
  workspaceId: string;
  kind: RepositoryKind;
  repositories: ForgejoRepositorySummary[] | undefined;
  loading: boolean;
  connect: ReturnType<
    typeof concord.usePostApiWorkspacesWorkspaceIdForgejoRepositories<ApiError>
  >;
}) {
  const [selectedRepositoryId, setSelectedRepositoryId] = useState("");
  const validSelectedRepositoryId = repositories?.some(
    (repository) =>
      String(repository.externalRepositoryId) === selectedRepositoryId,
  )
    ? selectedRepositoryId
    : "";

  return (
    <form
      className="mt-4 border-t border-border/70 pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!validSelectedRepositoryId) return;
        connect.mutate({
          workspaceId,
          data: {
            kind,
            externalRepositoryId: Number(validSelectedRepositoryId),
          },
        });
      }}
    >
      <FieldGroup>
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Field>
            <FieldLabel htmlFor={`${kind}-forgejo-repository`}>
              Forgejo repository
            </FieldLabel>
            <RichCombobox
              id={`${kind}-forgejo-repository`}
              value={validSelectedRepositoryId}
              onValueChange={setSelectedRepositoryId}
              disabled={loading || !repositories?.length}
              options={(repositories ?? []).map(
                (repository): RichComboboxOption => ({
                  value: String(repository.externalRepositoryId),
                  label: repository.fullName,
                  badge: repository.defaultBranch,
                  keywords: [repository.fullName, repository.defaultBranch]
                    .filter(Boolean)
                    .join(" "),
                }),
              )}
              popupLabel="Choose a Forgejo repository"
              searchLabel="Search Forgejo repositories"
              listLabel="Forgejo repositories"
              placeholder={
                loading
                  ? "Loading repositories…"
                  : repositories
                    ? "Choose a repository…"
                    : "Load accessible repositories below"
              }
              searchPlaceholder="Search repositories by name or branch…"
              emptyText="No matching repositories."
              clearLabel="Clear selection"
              className="w-full"
            />
          </Field>
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={
              connect.isPending ||
              !repositories?.length ||
              !validSelectedRepositoryId
            }
          >
            {connect.isPending && connect.variables?.data.kind === kind
              ? "Connecting..."
              : "Connect Forgejo repository"}
          </Button>
        </div>
        {connect.isError && connect.variables?.data.kind === kind ? (
          <RequestErrorAlert error={connect.error} />
        ) : null}
      </FieldGroup>
    </form>
  );
}

function RepositoryForm({
  workspaceId,
  kind,
  connection,
  save,
  separated = false,
}: {
  workspaceId: string;
  kind: RepositoryKind;
  connection: RepositoryConnection | undefined;
  save: ReturnType<
    typeof concord.usePutApiWorkspacesWorkspaceIdRepositoriesKind<ApiError>
  >;
  separated?: boolean;
}) {
  const [clearCredential, setClearCredential] = useState(false);
  return (
    <form
      className="mt-4 border-t border-border/70 pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const token = String(data.get("token") ?? "");
        const username = String(data.get("username") ?? "");
        save.mutate({
          workspaceId,
          kind,
          data: {
            url: String(data.get("url")),
            ref: String(data.get("ref")),
            credential: token
              ? { token, ...(username ? { username } : {}) }
              : undefined,
            clearCredential,
          },
        });
      }}
    >
      <FieldGroup className="gap-3.5">
        {separated ? (
          <p className="text-xs font-medium text-muted-foreground">
            Or connect generic Git
          </p>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_116px]">
          <Field>
            <FieldLabel
              htmlFor={`${kind}-url`}
              className="text-xs text-muted-foreground"
            >
              Repository URL
            </FieldLabel>
            <Input
              id={`${kind}-url`}
              name="url"
              defaultValue={connection?.url}
              placeholder="https://git.example/team/repository.git"
              className="h-8 font-mono text-xs"
              required
            />
          </Field>
          <Field>
            <FieldLabel
              htmlFor={`${kind}-ref`}
              className="text-xs text-muted-foreground"
            >
              Reference
            </FieldLabel>
            <Input
              id={`${kind}-ref`}
              name="ref"
              defaultValue={connection?.ref ?? "main"}
              className="h-8 font-mono text-xs"
              required
            />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel
              htmlFor={`${kind}-username`}
              className="text-xs text-muted-foreground"
            >
              Username, optional
            </FieldLabel>
            <Input
              id={`${kind}-username`}
              name="username"
              autoComplete="username"
              className="h-8 text-xs"
            />
          </Field>
          <Field>
            <FieldLabel
              htmlFor={`${kind}-token`}
              className="text-xs text-muted-foreground"
            >
              {connection ? "New token, optional" : "Access token, optional"}
            </FieldLabel>
            <Input
              id={`${kind}-token`}
              name="token"
              type="password"
              autoComplete="new-password"
              className="h-8 text-xs"
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          {connection ? (
            <Field orientation="horizontal" className="w-auto">
              <Checkbox
                id={`${kind}-clear-credential`}
                checked={clearCredential}
                onCheckedChange={setClearCredential}
              />
              <FieldLabel
                htmlFor={`${kind}-clear-credential`}
                className="text-xs font-normal text-muted-foreground"
              >
                Remove stored credential
              </FieldLabel>
            </Field>
          ) : (
            <span />
          )}
          <Button type="submit" size="sm" disabled={save.isPending}>
            {save.isPending && save.variables?.kind === kind
              ? "Saving..."
              : connection
                ? "Update connection"
                : "Register source"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
