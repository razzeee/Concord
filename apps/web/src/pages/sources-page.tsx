import { SettingsSection } from "@/components/settings-section";
import { formatExactTime } from "@/lib/time";
import { omitUndefined, gitForgeConnectionSchema } from "@werkli/contracts";
import * as werkli from "@/api/generated/werkli";
import { Link } from "@tanstack/react-router";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { createUuid } from "@/lib/uuid";
import { lazy, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  CopyIcon,
  FolderGit2Icon,
  GitCommitHorizontalIcon,
  ImportIcon,
  RefreshCwIcon,
  ServerIcon,
  Trash2Icon,
  UnlinkIcon,
} from "lucide-react";
import type {
  GitForgeConnection,
  GitForgeProviderType,
  GitForgeRepositorySummary,
  RepositoryConnection,
  RepositoryKind,
} from "@werkli/contracts";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  RichCombobox,
  type RichComboboxOption,
} from "@/components/rich-combobox";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api-client";
import { gitForgeDisplayName } from "@/lib/git-forge";
import {
  pagePad,
  pageTitle,
  repositoryStatusCopy,
  RequestErrorAlert,
  WorkspaceShell,
} from "@/lib/page-primitives";
import { canImportWorkspace } from "@/lib/workspace-permissions";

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
    description: "Start here for stories, requirements, and product decisions.",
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
  const [copyFeedbackKey, setCopyFeedbackKey] = useState(0);
  useEffect(() => {
    if (!copyFeedbackKey) return;
    const timer = window.setTimeout(() => setCopyFeedbackKey(0), 1800);
    return () => window.clearTimeout(timer);
  }, [copyFeedbackKey]);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyFeedbackKey((key) => key + 1);
      toast({ title: `Copied ${label}` });
    } catch {
      toast({
        title: "Copy failed",
        description: "Select and copy the value manually.",
      });
    }
  };
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-xs"
      onClick={() => void handleCopy()}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
    >
      {copyFeedbackKey ? (
        <CheckIcon key={copyFeedbackKey} className="copy-check text-success" />
      ) : (
        <CopyIcon />
      )}
    </Button>
  );
}

export function RepositoriesPage({ workspaceId }: { workspaceId: string }) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const client = useQueryClient();
  const workspaces = werkli.useGetApiWorkspaces();
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const isArchived = Boolean(workspace?.archivedAt);
  const canManage =
    !isArchived &&
    (workspace?.actions.includes("repositories.manage") ?? false);
  const exhausted =
    werkli.useGetApiWorkspacesWorkspaceIdGitForgeExhaustedReviews(workspaceId, {
      query: { enabled: canManage, refetchInterval: 30_000 },
    });
  const repositories = werkli.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId,
    {
      query: {
        refetchInterval: (query) => {
          const data = query.state.data;
          if (!data || data.length === 0) return 30_000;
          return data.every((repo) => repo.status === "current")
            ? 30_000
            : 2_000;
        },
      },
    },
  );
  const forgejoKey =
    werkli.getGetApiWorkspacesWorkspaceIdGitForgeQueryKey(workspaceId);
  const forgejoRepositoriesKey =
    werkli.getGetApiWorkspacesWorkspaceIdGitForgeRepositoriesQueryKey(
      workspaceId,
    );
  const forgejo = werkli.useGetApiWorkspacesWorkspaceIdGitForge(workspaceId, {
    query: {
      select: (connection) => gitForgeConnectionSchema.parse(connection),
      retry: false,
    },
  });
  const accessibleRepositories =
    werkli.useGetApiWorkspacesWorkspaceIdGitForgeRepositories(workspaceId, {
      query: {
        enabled: false,
      },
    });
  const refresh = () =>
    client.invalidateQueries({
      queryKey:
        werkli.getGetApiWorkspacesWorkspaceIdRepositoriesQueryKey(workspaceId),
    });
  const save = werkli.usePutApiWorkspacesWorkspaceIdRepositoriesKind({
    mutation: {
      onSuccess: async () => {
        await refresh();
        toast({ title: "Repository connection updated" });
      },
    },
  });
  const synchronize =
    werkli.usePostApiWorkspacesWorkspaceIdRepositoriesKindSynchronize({
      mutation: {
        onSuccess: async () => {
          await refresh();
          toast({ title: "Synchronization requested" });
        },
      },
    });
  const [pendingRemoval, setPendingRemoval] =
    useState<RepositoryConnection | null>(null);
  const remove = werkli.useDeleteApiWorkspacesWorkspaceIdRepositoriesKind({
    mutation: {
      onSuccess: async () => {
        setPendingRemoval(null);
        await refresh();
        toast({ title: "Repository removed" });
      },
      onError: () => refresh(),
    },
  });
  const testForgejo = werkli.usePostApiWorkspacesWorkspaceIdGitForgeTest({
    mutation: {
      onSettled: () => client.invalidateQueries({ queryKey: forgejoKey }),
    },
  });
  const saveForgejo = werkli.usePutApiWorkspacesWorkspaceIdGitForge({
    mutation: {
      onSuccess: async (saved) => {
        const label = gitForgeDisplayName(saved.provider) ?? "Git host";
        toast({ title: `${label} connection saved` });
        await Promise.all([
          client.invalidateQueries({ queryKey: forgejoKey }),
          client.resetQueries({ queryKey: forgejoRepositoriesKey }),
          refresh(),
        ]);
      },
    },
  });
  const disconnectForgejo = werkli.useDeleteApiWorkspacesWorkspaceIdGitForge({
    mutation: {
      onSuccess: async () => {
        client.removeQueries({ queryKey: forgejoKey });
        await Promise.all([
          client.invalidateQueries({ queryKey: forgejoKey }),
          client.resetQueries({ queryKey: forgejoRepositoriesKey }),
          client.invalidateQueries({
            queryKey: werkli.getGetApiWorkspacesQueryKey(),
          }),
          refresh(),
        ]);
      },
    },
  });
  const connectForgejo =
    werkli.usePostApiWorkspacesWorkspaceIdGitForgeRepositories({
      mutation: {
        onSuccess: async (connected) => {
          const label = gitForgeDisplayName(connected.provider?.type);
          toast({
            title: label
              ? `${label} repository connected`
              : "Repository connected",
          });
          await Promise.all([
            refresh(),
            client.invalidateQueries({ queryKey: forgejoKey }),
            client.invalidateQueries({ queryKey: forgejoRepositoriesKey }),
          ]);
        },
      },
    });
  const error =
    repositories.error ?? save.error ?? synchronize.error ?? remove.error;
  const forgejoMissing =
    forgejo.error instanceof ApiError && forgejo.error.status === 404;
  const repoList = repositories.data ?? [];
  const removalChanged = Boolean(
    pendingRemoval &&
    !repoList.some(
      (repo) =>
        repo.id === pendingRemoval.id &&
        repo.generation === pendingRemoval.generation,
    ),
  );
  const entries = [
    ...repositoryKinds.map((entry) => ({
      ...entry,
      connection: repoList.find((repo) => repo.kind === entry.kind),
    })),
    ...repoList
      .filter((repo) => repo.kind === "application")
      .map((connection) => ({
        kind: connection.id,
        title: "Application repository",
        description: "Additional application code for this workspace.",
        connection,
      })),
  ];
  const [newRepositoryId, setNewRepositoryId] = useState(createUuid);
  const unconnectedRepositories = accessibleRepositories.data?.filter(
    (repo) =>
      !repoList.some((connected) =>
        [connected.provider, connected.activeRepository].some(
          (source) =>
            source &&
            source.connectionId === forgejo.data?.id &&
            source.externalRepositoryId === repo.externalRepositoryId,
        ),
      ),
  );
  const syncedCount = repoList.filter(
    (repo) => repo.status === "current",
  ).length;
  const loadAccessibleRepositories = async () => {
    await accessibleRepositories.refetch();
    await client.invalidateQueries({ queryKey: forgejoKey });
  };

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
            <Badge variant="count">
              <span
                aria-hidden
                className={`size-1.5 rounded-full ${syncedCount === entries.length ? "bg-success" : syncedCount > 0 ? "bg-warning" : "bg-muted-foreground/50"}`}
              />
              <span className="tabular-nums">
                {syncedCount}/{entries.length} synced
              </span>
            </Badge>
            {!isArchived && canImportWorkspace(workspace) && (
              <Link
                to="/$workspaceSlug/repositories/import"
                params={{ workspaceSlug }}
                className={buttonVariants({ size: "sm" })}
              >
                <ImportIcon data-icon="inline-start" className="size-3.5" />
                Import existing sources
              </Link>
            )}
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

        {canManage && exhausted.data?.length ? (
          <Alert className="mb-6">
            <AlertTitle>Story delivery updates stopped</AlertTitle>
            <AlertDescription>
              <p>
                Werkli ran out of retries. Check repository access, then
                redeliver the original signed webhook on the Git host using the
                same delivery ID.
              </p>
              <ul className="min-w-0">
                {exhausted.data.map(({ provider, deliveryId }, index) => (
                  <li key={`${provider}:${deliveryId}:${index}`}>
                    {gitForgeDisplayName(provider)}{" "}
                    <code className="break-all">{deliveryId}</code>
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
        <GitForgeSection
          workspaceId={workspaceId}
          connection={forgejo.data}
          managedRepositories={
            forgejo.isPending
              ? []
              : repoList.filter(
                  (repo) =>
                    Boolean(repo.provider) &&
                    repo.provider?.connectionId !== forgejo.data?.id,
                )
          }
          loadError={!forgejoMissing ? forgejo.error : null}
          canManage={canManage}
          loading={forgejo.isPending}
          test={testForgejo}
          save={saveForgejo}
          disconnect={disconnectForgejo}
          repositories={accessibleRepositories}
          onLoadRepositories={loadAccessibleRepositories}
        />

        {canManage && forgejo.data && repositories.isSuccess ? (
          <ExistingProject
            key={forgejo.data.updatedAt}
            connection={forgejo.data}
            sources={repoList}
            save={save}
          />
        ) : null}

        <section className="border-t border-border/80 py-8">
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <h2 className="text-body font-semibold tracking-tight text-foreground">
              Connected repositories
            </h2>
            <span className="text-xs text-muted-foreground">
              Pinned revisions govern all analysis and drafts
            </span>
          </div>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {entries.map(({ kind, title, description, connection }) => {
              const syncingThis =
                synchronize.isPending && synchronize.variables?.kind === kind;
              const removingThis =
                remove.isPending && remove.variables?.kind === kind;
              return (
                <article
                  id={kind}
                  className="flex min-w-0 scroll-mt-16 flex-col overflow-hidden rounded-lg border border-border bg-card"
                  key={kind}
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-3 border-b border-border/80 px-5 py-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
                        <h3 className="text-body font-semibold tracking-tight text-foreground">
                          {title}
                        </h3>
                      </div>
                      {connection ? (
                        <>
                          <p className="mt-1 font-mono text-sm wrap-anywhere">
                            {connection.provider?.fullName ?? connection.url}
                          </p>
                          <RepositoryDescription
                            key={`${connection.id}:${connection.url}`}
                            connection={connection}
                            fallback={description}
                            canManage={canManage}
                            refresh={refresh}
                          />
                        </>
                      ) : (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {description}
                        </p>
                      )}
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
                      <div className="flex flex-col gap-3">
                        {/* Highlighted Pinned Commit Strip */}
                        <div className="rounded-md border border-border/80 bg-muted/35 px-3.5 py-2.5">
                          <dl className="flex flex-col gap-2">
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
                                ? `${gitForgeDisplayName(connection.provider.type) ?? "Git host"}, ${connection.provider.fullName}`
                                : "Generic Git",
                            ],
                            ["Reference", connection.ref],
                            [
                              "Source time",
                              connection.sourceTimestamp
                                ? formatExactTime(connection.sourceTimestamp)
                                : "Not recorded",
                            ],
                            [
                              "Last checked",
                              connection.synchronizedAt
                                ? formatExactTime(connection.synchronizedAt)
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
                    (kind === "context" || kind === "primary_application") &&
                    forgejo.data &&
                    connection?.provider?.connectionId !== forgejo.data.id ? (
                      <GitForgeRepositoryForm
                        workspaceId={workspaceId}
                        kind={kind}
                        provider={forgejo.data.provider}
                        repositories={unconnectedRepositories}
                        loading={accessibleRepositories.isFetching}
                        connect={connectForgejo}
                        onLoadRepositories={loadAccessibleRepositories}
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
                          <RefreshCwIcon data-icon="inline-start" />
                        )}
                        Synchronize
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost-destructive"

                        disabled={remove.isPending}
                        onClick={() => setPendingRemoval(connection)}
                      >
                        {removingThis ? (
                          <Spinner data-icon="inline-start" />
                        ) : (
                          <Trash2Icon data-icon="inline-start" />
                        )}
                        Remove
                      </Button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
          {canManage && (
            <details className="mt-5 rounded-lg border p-4">
              <summary className="cursor-pointer text-sm font-medium">
                Add application repository
              </summary>
              <p className="mt-2 text-sm text-muted-foreground">
                Select a repository from your connected Git host to use it in
                Workbench. Generic Git connections are available for reference.
              </p>
              {forgejo.data && (
                <GitForgeRepositoryForm
                  workspaceId={workspaceId}
                  kind="application"
                  provider={forgejo.data.provider}
                  repositories={unconnectedRepositories}
                  loading={accessibleRepositories.isFetching}
                  connect={connectForgejo}
                  onLoadRepositories={loadAccessibleRepositories}
                />
              )}
              <RepositoryForm
                key={newRepositoryId}
                workspaceId={workspaceId}
                kind={newRepositoryId}
                connection={undefined}
                save={save}
                separated={Boolean(forgejo.data)}
                onSaved={() => setNewRepositoryId(createUuid())}
              />
            </details>
          )}
        </section>

        {/* Section: Penpot Design Studio */}
        {workspace?.capabilities.includes("design") ? (
          <SettingsSection
            title="Design studio"
            description="Connect a Penpot instance to import design snapshots and receive update webhooks."
          >
            <PenpotSettingsCard workspace={workspace} />
          </SettingsSection>
        ) : null}

        <ConfirmDialog
          open={pendingRemoval !== null}
          onOpenChange={(open) => {
            if (!open) {
              remove.reset();
              setPendingRemoval(null);
            }
          }}
          title={
            pendingRemoval
              ? `Remove ${pendingRemoval.provider?.fullName ?? pendingRemoval.url ?? "this repository"}?`
              : "Remove repository?"
          }
          description="This disconnects the repository from this workspace. The upstream Git repository itself is not deleted."
          confirmLabel="Remove repository"
          pending={remove.isPending}
          error={
            removalChanged
              ? {
                  message:
                    "The repository changed. Cancel and reopen the removal dialog.",
                }
              : remove.error
          }
          confirmDisabled={removalChanged}
          onConfirm={() => {
            if (pendingRemoval && !removalChanged) {
              remove.mutate({
                workspaceId,
                kind:
                  pendingRemoval.kind === "application"
                    ? pendingRemoval.id
                    : pendingRemoval.kind,
                params: {
                  connectionId: pendingRemoval.id,
                  generation: pendingRemoval.generation,
                },
              });
            }
          }}
        />
      </section>
    </WorkspaceShell>
  );
}

function RepositoryDescription({
  connection,
  fallback,
  canManage,
  refresh,
}: {
  connection: RepositoryConnection;
  fallback: string;
  canManage: boolean;
  refresh: () => Promise<void>;
}) {
  const [edit, setEdit] = useState<{
    previous: string | null;
    value: string;
  } | null>(null);
  const save = werkli.usePutApiWorkspacesWorkspaceIdRepositoriesKindDescription(
    {
      mutation: {
        onSuccess: async () => {
          await refresh();
          setEdit(null);
          toast({ title: "Repository description saved" });
        },
        onError: () => refresh(),
      },
    },
  );
  if (!canManage || !edit)
    return (
      <>
        <p className="mt-1 whitespace-pre-line wrap-anywhere text-xs text-muted-foreground">
          {connection.description ?? fallback}
        </p>
        {canManage && (
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              save.reset();
              setEdit({
                previous: connection.description ?? null,
                value: connection.description ?? "",
              });
            }}
          >
            {connection.description ? "Edit description" : "Add description"}
          </Button>
        )}
      </>
    );
  return (
    <form
      className="mt-3 flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({
          workspaceId: connection.workspaceId,
          kind:
            connection.kind === "application" ? connection.id : connection.kind,
          data: {
            connectionId: connection.id,
            url: connection.url,
            previousDescription: edit.previous,
            description: edit.value.trim() || null,
          },
        });
      }}
    >
      <Field>
        <FieldLabel htmlFor={`${connection.id}-description`}>
          Repository description
        </FieldLabel>
        <Textarea
          id={`${connection.id}-description`}
          autoFocus
          maxLength={500}
          placeholder="What code or documents belong here?"
          value={edit.value}
          disabled={save.isPending}
          onChange={(event) => setEdit({ ...edit, value: event.target.value })}
        />
      </Field>
      {save.error && <RequestErrorAlert error={save.error} />}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={save.isPending}>
          Save description
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={save.isPending}
          onClick={() => setEdit(null)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ExistingProject({
  connection,
  sources,
  save,
}: {
  connection: GitForgeConnection;
  sources: RepositoryConnection[];
  save: ReturnType<
    typeof werkli.usePutApiWorkspacesWorkspaceIdRepositoriesKind<ApiError>
  >;
}) {
  const { workspaceId } = connection;
  const scope = werkli.useGetApiWorkspacesWorkspaceIdGitForgeProject(
    workspaceId,
    {
      query: { enabled: false, gcTime: 0, retry: false },
    },
  );
  const [selected, setSelected] = useState<
    Partial<Record<RepositoryKind, string>>
  >({});
  const data =
    scope.isSuccess &&
    scope.data.connectionId === connection.id &&
    scope.data.generation === connection.generation
      ? scope.data
      : null;
  const steps = [
    {
      kind: "primary_application",
      label: "Application repository",
      action: "Connect application",
    },
    {
      kind: "context",
      label: "Separate context repository",
      action: "Connect context",
    },
  ] as const;
  return (
    <SettingsSection
      title="Connect an existing project"
      description="Start with public repositories. Werkli checks access with the saved token, then reads Git without it. Private repositories stay hidden."
    >
      <div className="flex flex-col gap-4 rounded-lg border bg-card p-5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Badge variant="secondary">Read only</Badge>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={scope.isFetching}
            onClick={() => void scope.refetch()}
          >
            Check public repositories
          </Button>
        </div>
        {scope.error ? <RequestErrorAlert error={scope.error} /> : null}
        {data ? (
          <>
            <p role="status">
              The credential can list {data.accessible}{" "}
              {data.accessible === 1 ? "repository" : "repositories"}.{" "}
              {data.repositories.length} available for public setup. Selecting
              fewer does not limit the token.
            </p>
            <p className="text-xs leading-5 text-muted-foreground">
              The host reports account permissions. Token scopes can be
              narrower. These connections support synchronization without
              webhooks, pushes or pull requests.
            </p>
            {steps.map(({ kind, label, action }) => {
              const source = sources.find((item) => item.kind === kind);
              const choices = data.repositories.filter(
                (repo) => !sources.some((item) => item.url === repo.url),
              );
              const choice = choices.find(
                (repo) => String(repo.externalRepositoryId) === selected[kind],
              );
              return (
                <div key={kind} className="flex flex-col gap-2 border-t pt-4">
                  {source ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">{label}</span>
                        <StatusPill tone={statusTone(source.status)}>
                          {repositoryStatusCopy[source.status]}
                        </StatusPill>
                      </div>
                      <p className="wrap-anywhere text-xs text-muted-foreground">
                        {data.repositories.some(
                          (repo) => repo.url === source.url,
                        )
                          ? `${source.url} · ${source.ref}`
                          : "Already connected outside this selection."}
                      </p>
                    </>
                  ) : (
                    <>
                      <Field>
                        <FieldLabel htmlFor={`project-${kind}`}>
                          {label}
                        </FieldLabel>
                        <NativeSelect
                          id={`project-${kind}`}
                          className="w-full"
                          value={choice?.externalRepositoryId ?? ""}
                          onChange={(event) =>
                            setSelected({
                              ...selected,
                              [kind]: event.target.value,
                            })
                          }
                        >
                          <NativeSelectOption value="">
                            Choose a repository
                          </NativeSelectOption>
                          {choices.map((repo) => (
                            <NativeSelectOption
                              key={repo.externalRepositoryId}
                              value={repo.externalRepositoryId}
                            >
                              {repo.fullName} · {repo.defaultBranch}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </Field>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground">
                          {choice
                            ? `Push ${choice.push ? "allowed" : "unavailable"}, administration ${choice.admin ? "allowed" : "unavailable"}`
                            : null}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            !choice || save.isPending || scope.isFetching
                          }
                          onClick={() =>
                            choice &&
                            save.mutate({
                              workspaceId,
                              kind,
                              data: {
                                url: choice.url,
                                ref: choice.defaultBranch,
                                project: {
                                  connectionId: data.connectionId,
                                  generation: data.generation,
                                  externalRepositoryId:
                                    choice.externalRepositoryId,
                                },
                              },
                            })
                          }
                        >
                          {action}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground">
              Use Connected repositories below to retry synchronization or
              remove a connection. Removing it keeps the repository on the host.
            </p>
          </>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function GitForgeSection({
  workspaceId,
  connection,
  managedRepositories,
  loadError,
  canManage,
  loading,
  test,
  save,
  disconnect,
  repositories,
  onLoadRepositories,
}: {
  workspaceId: string;
  connection: GitForgeConnection | undefined;
  managedRepositories: RepositoryConnection[];
  loadError: Error | null;
  canManage: boolean;
  loading: boolean;
  test: ReturnType<
    typeof werkli.usePostApiWorkspacesWorkspaceIdGitForgeTest<ApiError>
  >;
  save: ReturnType<
    typeof werkli.usePutApiWorkspacesWorkspaceIdGitForge<ApiError>
  >;
  disconnect: ReturnType<
    typeof werkli.useDeleteApiWorkspacesWorkspaceIdGitForge<ApiError>
  >;
  repositories: ReturnType<typeof useQuery<GitForgeRepositorySummary[], Error>>;
  onLoadRepositories: () => Promise<void>;
}) {
  const [providerOverride, setProviderOverride] =
    useState<GitForgeProviderType | null>(null);
  const [baseUrlOverride, setBaseUrlOverride] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [showExternalForm, setShowExternalForm] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const provider = providerOverride ?? connection?.provider ?? "forgejo";
  const baseUrl = baseUrlOverride ?? connection?.baseUrl ?? "";

  const mutationError =
    loadError ?? test.error ?? save.error ?? repositories.error;
  const hasManaged = managedRepositories.length > 0;
  const usingManaged = !connection && hasManaged;
  const formVisible = !usingManaged || showExternalForm;
  const providerLabel = gitForgeDisplayName(connection?.provider);
  const managedProviderLabel = gitForgeDisplayName(
    managedRepositories[0]?.provider?.type,
  );
  const hostTitle = providerLabel ? `${providerLabel} host` : "Git host";
  const disconnectCopy = hasManaged
    ? {
        action: "Revert to built-in",
        pending: "Reverting...",
        title: `Revert to built-in ${managedProviderLabel ?? "git host"}?`,
        suffix: ` Your workspace will return to Werkli's built-in ${managedProviderLabel ?? "git"} server.`,
        toast: `Reverted to built-in ${managedProviderLabel ?? "git host"}`,
      }
    : {
        action: "Disconnect",
        pending: "Disconnecting...",
        title: `Disconnect ${providerLabel ?? "external git host"}?`,
        suffix: "",
        toast: `${providerLabel ?? "External git host"} disconnected`,
      };

  return (
    <SettingsSection
      title={hostTitle}
      description={
        usingManaged
          ? `Repositories are hosted on Werkli's built-in ${managedProviderLabel ?? "git"} server. Connect an external git host only to import repositories hosted elsewhere.`
          : "Connect a git host account so Werkli can browse repositories and open review pull requests."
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
      <div
        id="git-host"
        className="scroll-mt-16 rounded-lg border border-border bg-card p-5"
      >
        {usingManaged && !showExternalForm ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <ServerIcon className="mt-0.5 size-4 shrink-0 text-success" />
              <div className="min-w-0 flex flex-col gap-1">
                <p className="text-sm font-medium text-foreground">
                  Using built-in {managedProviderLabel ?? "git host"} for{" "}
                  {managedRepositories
                    .map((r) => r.provider?.fullName)
                    .filter(Boolean)
                    .join(" and ")}
                  .
                </p>
                <p className="text-xs text-muted-foreground">
                  No external access token is required unless you want to bring
                  your own git host.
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
                Connect external git host
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {connection ? (
              <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-md border border-border/70 bg-muted/30 px-4 py-3 text-xs sm:grid-cols-2">
                {[
                  ["Provider", providerLabel],
                  ["Account", connection.account.username],
                  [
                    "Credential",
                    connection.credentialConfigured
                      ? "Configured"
                      : "Not configured",
                  ],
                  ["Base URL", connection.baseUrl],
                  ["Updated", formatExactTime(connection.updatedAt)],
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
                  ? "Loading git host connection..."
                  : "No external git host is connected to this workspace."}
              </p>
            ) : null}

            {canManage && formVisible ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const input = { provider, baseUrl, token };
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
                      {
                        onSuccess: () => {
                          setToken("");
                          setProviderOverride(null);
                          setBaseUrlOverride(null);
                        },
                      },
                    );
                }}
              >
                <FieldGroup>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <Field>
                      <FieldLabel htmlFor="git-forge-provider">
                        Provider
                      </FieldLabel>
                      <NativeSelect
                        id="git-forge-provider"
                        value={provider}
                        onChange={(event) => {
                          const next = event.target
                            .value as GitForgeProviderType;
                          setProviderOverride(next);
                          setBaseUrlOverride(
                            next === connection?.provider
                              ? connection.baseUrl
                              : next === "github"
                                ? "https://github.com"
                                : "",
                          );
                          setToken("");
                          test.reset();
                        }}
                        className="w-full"
                      >
                        <NativeSelectOption value="forgejo">
                          Forgejo
                        </NativeSelectOption>
                        <NativeSelectOption value="github">
                          GitHub
                        </NativeSelectOption>
                        <NativeSelectOption value="gitlab">
                          GitLab (self-hosted or gitlab.com)
                        </NativeSelectOption>
                      </NativeSelect>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="forgejo-base-url">
                        Git host base URL
                      </FieldLabel>
                      <Input
                        id="forgejo-base-url"
                        type="url"
                        value={baseUrl}
                        onChange={(event) => {
                          setBaseUrlOverride(event.target.value);
                          test.reset();
                        }}
                        placeholder={
                          provider === "github"
                            ? "https://github.com"
                            : provider === "gitlab"
                              ? "https://gitlab.example.com"
                              : "https://forgejo.example.com"
                        }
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
                  {provider === "github" ? (
                    <p className="text-xs leading-5 text-muted-foreground">
                      Use the web URL for GitHub or GitHub Enterprise Server.
                      Start with read access. Only the webhook connection below
                      needs permission to manage webhooks.
                    </p>
                  ) : provider === "gitlab" ? (
                    <p className="text-xs leading-5 text-muted-foreground">
                      Start with the <span className="font-mono">read_api</span>{" "}
                      scope. Webhooks require the{" "}
                      <span className="font-mono">api</span> scope and the
                      Maintainer role. Sub-path URLs such as{" "}
                      <span className="font-mono">
                        https://git.example.com/gitlab
                      </span>{" "}
                      are supported.
                    </p>
                  ) : null}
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
                      disabled={
                        test.isPending || save.isPending || disconnect.isPending
                      }
                    >
                      {save.isPending ? "Saving..." : "Save connection"}
                    </Button>
                    <Button
                      type="submit"
                      name="action"
                      value="test"
                      size="sm"
                      variant="outline"
                      disabled={
                        test.isPending || save.isPending || disconnect.isPending
                      }
                    >
                      {test.isPending ? "Testing..." : "Test connection"}
                    </Button>
                    {connection ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={
                          repositories.isFetching || disconnect.isPending
                        }
                        onClick={onLoadRepositories}
                      >
                        {repositories.isFetching
                          ? "Loading..."
                          : "Load accessible repositories"}
                      </Button>
                    ) : null}
                    {connection ? (
                      <Dialog
                        open={disconnectOpen}
                        onOpenChange={(open) => {
                          setDisconnectOpen(open);
                          if (!open) disconnect.reset();
                        }}
                      >
                        <DialogTrigger
                          render={
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={disconnect.isPending}
                            />
                          }
                        >
                          <UnlinkIcon className="size-3.5" />
                          {disconnectCopy.action}
                        </DialogTrigger>
                        <DialogContent className="sm:max-w-md">
                          <DialogHeader>
                            <DialogTitle>{disconnectCopy.title}</DialogTitle>
                            <DialogDescription>
                              Disconnecting removes the external connection to{" "}
                              <span className="font-mono">
                                {connection.baseUrl}
                              </span>
                              . Any repositories linked to this connection will
                              be detached, and pull-request review publication
                              mode will revert to direct publish.
                              {disconnectCopy.suffix}
                            </DialogDescription>
                          </DialogHeader>
                          {disconnect.isError ? (
                            <RequestErrorAlert error={disconnect.error} />
                          ) : null}
                          <DialogFooter>
                            <DialogClose
                              render={
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                />
                              }
                            >
                              Cancel
                            </DialogClose>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              disabled={disconnect.isPending}
                              onClick={() =>
                                disconnect.mutate(
                                  { workspaceId },
                                  {
                                    onSuccess: () => {
                                      setDisconnectOpen(false);
                                      setShowExternalForm(false);
                                      setBaseUrlOverride(null);
                                      setProviderOverride(null);
                                      setToken("");
                                      toast({
                                        title: disconnectCopy.toast,
                                      });
                                    },
                                  },
                                )
                              }
                            >
                              {disconnect.isPending
                                ? disconnectCopy.pending
                                : disconnectCopy.action}
                            </Button>
                          </DialogFooter>
                        </DialogContent>
                      </Dialog>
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
                      loaded. Select one in the repository cards below.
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

function GitForgeRepositoryForm({
  workspaceId,
  kind,
  provider,
  repositories,
  loading,
  connect,
  onLoadRepositories,
}: {
  workspaceId: string;
  kind: RepositoryConnection["kind"];
  provider?: string | null;
  repositories: GitForgeRepositorySummary[] | undefined;
  loading: boolean;
  connect: ReturnType<
    typeof werkli.usePostApiWorkspacesWorkspaceIdGitForgeRepositories<ApiError>
  >;
  onLoadRepositories: () => Promise<void>;
}) {
  const providerLabel = gitForgeDisplayName(provider) ?? "Git host";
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
              {providerLabel} repository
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
              popupLabel={`Choose a ${providerLabel} repository`}
              searchLabel={`Search ${providerLabel} repositories`}
              listLabel={`${providerLabel} repositories`}
              placeholder={
                loading
                  ? "Loading repositories…"
                  : repositories
                    ? "Choose a repository…"
                    : "Load accessible repositories above"
              }
              searchPlaceholder="Search repositories by name or branch…"
              emptyText="No matching repositories."
              clearLabel="Clear selection"
              className="w-full"
            />
          </Field>
          {repositories ? (
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={
                connect.isPending ||
                !repositories.length ||
                !validSelectedRepositoryId
              }
            >
              {connect.isPending && connect.variables?.data.kind === kind
                ? "Connecting..."
                : `Connect ${providerLabel} repository`}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => void onLoadRepositories()}
            >
              {loading ? "Loading..." : "Load repositories"}
            </Button>
          )}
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
  onSaved,
}: {
  workspaceId: string;
  kind: string;
  connection: RepositoryConnection | undefined;
  save: ReturnType<
    typeof werkli.usePutApiWorkspacesWorkspaceIdRepositoriesKind<ApiError>
  >;
  separated?: boolean;
  onSaved?: () => void;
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
        save.mutate(
          {
            workspaceId,
            kind,
            data: omitUndefined({
              url: String(data.get("url")),
              ref: String(data.get("ref")),
              credential: token
                ? { token, ...(username ? { username } : {}) }
                : undefined,
              clearCredential,
            }),
          },
          onSaved ? { onSuccess: onSaved } : undefined,
        );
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
              defaultValue={connection?.url ?? ""}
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
                onCheckedChange={(checked) =>
                  setClearCredential(checked === true)
                }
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
