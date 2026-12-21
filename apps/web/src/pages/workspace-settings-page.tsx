import { SettingsSection } from "@/components/settings-section";
import {
  gitForgeConnectionSchema,
  formatByteCount,
  projectProgressSchema,
  suggestionPolicySchema,
  workbenchPermissionModeSchema,
} from "@werkli/contracts";
import * as werkli from "@/api/generated/werkli";
import { SuggestionReviews } from "./suggestion-reviews";
import { FederationBlocks } from "./federation-blocks";
import { FederationPause, useFederationPause } from "./federation-pause";
import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  Trash2Icon,
} from "lucide-react";
import type {
  Capability,
  GitForgeConnection,
  PublicationPreview,
  RepositoryConnection,
  Workspace,
} from "@werkli/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RelativeTime } from "@/components/relative-time";
import { RemoteCatalog } from "./remote-catalog";
import { formatWorkbenchPermissionMode } from "@/components/workbench-permission-mode-picker";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import type { ApiError } from "@/lib/api-client";
import { gitForgeDisplayName } from "@/lib/git-forge";
import { useWorkspaceRoute } from "@/lib/workspace-route";
import {
  pagePad,
  pageTitle,
  RequestErrorAlert,
  WorkspaceShell,
} from "@/lib/page-primitives";

const optionalCapabilities: Array<{
  id: Exclude<Capability, "core">;
  label: string;
  description: string;
}> = [
  {
    id: "product",
    label: "Product",
    description: "Stories, requirements, and canonical context drafts.",
  },
  {
    id: "design",
    label: "Design",
    description:
      "Penpot connections, design snapshots, and story design links.",
  },
  {
    id: "delivery",
    label: "Delivery",
    description: "Pull requests, reviews, and release tracking.",
  },
];

function WorkspaceStorage({ workspaceId }: { workspaceId: string }) {
  const { data, error } = werkli.useGetApiWorkspacesWorkspaceIdStorage(
    workspaceId,
    {
      query: { refetchInterval: 60_000, gcTime: 0 },
    },
  );
  return (
    <SettingsSection
      title="Artifact storage"
      description="Includes snapshots, captures and saved outputs. Excludes Git repositories."
    >
      {error ? (
        <RequestErrorAlert error={error} />
      ) : !data ? (
        "Measuring storage..."
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium">
            {formatByteCount(data.bytes, "storage")} used
          </p>
          {data.warning && (
            <Alert>
              <TriangleAlertIcon />
              <AlertTitle>
                {data.warning === "near"
                  ? "Storage is approaching 1 GB"
                  : "Storage has reached 1 GB"}
              </AlertTitle>
              <AlertDescription>You can still upload files.</AlertDescription>
            </Alert>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

function WebSearchSettings({ workspaceId }: { workspaceId: string }) {
  const { data, error, refetch } =
    werkli.useGetApiWorkspacesWorkspaceIdWebSearch(workspaceId);
  const [saving, setSaving] = useState(false);
  async function save(credential: string | null) {
    if (!data) return;
    setSaving(true);
    try {
      await werkli.putApiWorkspacesWorkspaceIdWebSearch(
        workspaceId,
        credential === null
          ? { provider: null, version: data.version }
          : { provider: "tavily", credential, version: data.version },
      );
      toast({
        title:
          credential === null
            ? "Web search disabled"
            : data.provider
              ? "Tavily key replaced"
              : "Web search enabled",
      });
    } catch {
      toast({
        title:
          "Could not save web search settings. Review the current settings and try again.",
      });
    } finally {
      await refetch();
      setSaving(false);
    }
  }
  return (
    <SettingsSection
      title="Web search"
      description="A participant approves each query and optional domain before Workbench sends them to https://api.tavily.com. Agents can fetch public pages without a search key."
      badge={
        data ? (
          <Badge variant={data.provider ? "secondary" : "outline"}>
            {data.provider ? "Enabled" : "Disabled"}
          </Badge>
        ) : null
      }
    >
      {error ? (
        <Button variant="outline" onClick={() => void refetch()}>
          Retry loading search settings
        </Button>
      ) : data ? (
        <form
          key={data.version}
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save(
              String(new FormData(event.currentTarget).get("credential")),
            );
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="tavily-key">Tavily API key</FieldLabel>
              <Input
                id="tavily-key"
                name="credential"
                type="password"
                autoComplete="new-password"
                required
                disabled={saving}
              />
              {data.rotatedAt && (
                <p className="text-xs text-muted-foreground">
                  Key updated <RelativeTime iso={data.rotatedAt} />
                </p>
              )}
            </Field>
          </FieldGroup>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={saving}>
              {data.provider ? "Replace key" : "Enable Tavily"}
            </Button>
            {data.provider && (
              <Button
                variant="outline"
                type="button"
                disabled={saving}
                onClick={() => void save(null)}
              >
                Disable search
              </Button>
            )}
          </div>
        </form>
      ) : null}
    </SettingsSection>
  );
}

function DeleteWorkspace({ workspace }: { workspace: Workspace }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const owned = werkli.useGetApiOwnedWorkspaces({
    query: { refetchInterval: 5000 },
  });
  const remove = werkli.useDeleteApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async () => {
        await navigate({ to: "/", replace: true });
        await Promise.all([
          client.invalidateQueries({
            queryKey: werkli.getGetApiWorkspacesQueryKey(),
          }),
          client.invalidateQueries({
            queryKey: werkli.getGetApiOwnedWorkspacesQueryKey(),
          }),
        ]);
      },
    },
  });
  if (!owned.data?.some((item) => item.id === workspace.id && !item.expiresAt))
    return null;

  return (
    <div className="mt-5 flex flex-col gap-4 border-t pt-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">Delete workspace</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          Everyone loses access immediately. Owners have 30 days to recover the
          workspace before Werkli permanently deletes it.
        </p>
      </div>
      <Dialog
        onOpenChange={(open) => {
          if (open) remove.reset();
        }}
      >
        <DialogTrigger
          render={
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="shrink-0"
              disabled={remove.isPending}
            />
          }
        >
          <Trash2Icon data-icon="inline-start" />
          Delete workspace
        </DialogTrigger>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">
              Delete {workspace.name}?
            </DialogTitle>
            <DialogDescription className="wrap-anywhere">
              Everyone will lose access to /{workspace.slug}. Werkli will stop
              work, pause schedules and revoke access tokens.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm leading-6">
            You can recover this workspace from the Workspaces page for 30 days.
            Recovery won’t restore revoked tokens or resume schedules.
          </p>
          {remove.isError && <RequestErrorAlert error={remove.error} />}
          <DialogFooter>
            <DialogClose
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={remove.isPending}
                />
              }
            >
              Cancel
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={remove.isPending}
              onClick={() => remove.mutate({ workspaceId: workspace.id })}
            >
              {remove.isPending ? "Deleting..." : "Delete workspace"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function WorkspaceSettingsPage({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const client = useQueryClient();
  const { workspaceSlug } = useWorkspaceRoute();
  const session = werkli.useGetApiSession();
  const workspaces = werkli.useGetApiWorkspaces();
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const canSetup = workspace?.actions.includes("workspace.setup") ?? false;
  const directAdmin = workspace?.roles.includes("admin");
  const isArchived = Boolean(workspace?.archivedAt);

  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [capabilitiesDraft, setCapabilitiesDraft] = useState<Array<
    Exclude<Capability, "core">
  > | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);

  const currentName = nameDraft ?? workspace?.name ?? "";
  const currentOptionalCapabilities: Array<Exclude<Capability, "core">> =
    capabilitiesDraft ??
    workspace?.capabilities.filter(
      (c): c is Exclude<Capability, "core"> => c !== "core",
    ) ??
    [];

  const invalidateWorkspaces = () =>
    client.invalidateQueries({
      queryKey: werkli.getGetApiWorkspacesQueryKey(),
    });

  const renameMutation = werkli.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async () => {
        setNameDraft(null);
        await invalidateWorkspaces();
        toast({ title: "Workspace renamed" });
      },
    },
  });

  const capabilitiesMutation = werkli.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async () => {
        setCapabilitiesDraft(null);
        await invalidateWorkspaces();
        toast({ title: "Workspace capabilities updated" });
      },
    },
  });

  const lifecycleMutation = werkli.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async (updated) => {
        setArchiveOpen(false);
        setNameDraft(null);
        setCapabilitiesDraft(null);
        await invalidateWorkspaces();
        toast({
          title: updated.archivedAt
            ? "Workspace archived"
            : "Workspace restored",
        });
      },
    },
  });

  const savePublicationMode = werkli.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async () => {
        toast({ title: "Publication policy saved" });
        await invalidateWorkspaces();
      },
    },
  });

  const saveWorkbenchPermissionMode = werkli.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async () => {
        toast({ title: "Workbench permission default saved" });
        await invalidateWorkspaces();
      },
    },
  });

  const repositories = werkli.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId,
    {
      query: {
        enabled: !workspace?.inheritedOnly,
        retry: false,
      },
    },
  );
  const forgejo = werkli.useGetApiWorkspacesWorkspaceIdGitForge(workspaceId, {
    query: {
      enabled: !workspace?.inheritedOnly,
      select: (connection) => gitForgeConnectionSchema.parse(connection),
      retry: false,
    },
  });

  const toggleCapability = (
    cap: Exclude<Capability, "core">,
    checked: boolean,
  ) => {
    setCapabilitiesDraft((prev) => {
      const base = prev ?? currentOptionalCapabilities;
      return checked
        ? [...new Set([...base, cap])]
        : base.filter((item) => item !== cap);
    });
  };

  const nameChanged = Boolean(
    workspace &&
    currentName.trim().length >= 2 &&
    currentName.trim() !== workspace.name,
  );
  const savedOptionalSorted = [
    ...(workspace?.capabilities.filter((c) => c !== "core") ?? []),
  ]
    .sort()
    .join(",");
  const draftOptionalSorted = [...currentOptionalCapabilities].sort().join(",");
  const capabilitiesChanged = Boolean(
    workspace && savedOptionalSorted !== draftOptionalSorted,
  );

  return (
    <WorkspaceShell workspace={workspace} active="settings">
      <section className={`${pagePad} max-w-5xl`}>
        <header className="pb-7">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className={pageTitle}>Workspace settings</h1>
            {isArchived ? <Badge variant="secondary">Archived</Badge> : null}
          </div>
          <p className="mt-1.5 max-w-[66ch] text-sm leading-6 text-muted-foreground">
            Manage workspace identity, enabled capabilities, policies, and
            lifecycle state.
          </p>
        </header>

        {isArchived ? (
          <Alert className="mb-6">
            <ArchiveIcon className="size-4" />
            <AlertTitle>This workspace is archived</AlertTitle>
            <AlertDescription>
              Archived workspaces are read-only. Restore the workspace below to
              resume editing, syncing, and changing settings.
            </AlertDescription>
          </Alert>
        ) : null}

        <SettingsSection
          title="General"
          description="Update the display name shown across navigation, activity, and workspace lists."
        >
          <div className="rounded-lg border border-border bg-card p-5">
            {canSetup ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!nameChanged || isArchived) return;
                  renameMutation.mutate({
                    workspaceId,
                    data: { name: currentName.trim() },
                  });
                }}
              >
                <FieldGroup>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="workspace-settings-name">
                        Workspace name
                      </FieldLabel>
                      <Input
                        id="workspace-settings-name"
                        value={currentName}
                        onChange={(event) => setNameDraft(event.target.value)}
                        minLength={2}
                        maxLength={100}
                        required
                        disabled={isArchived || renameMutation.isPending}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="workspace-settings-slug">
                        Slug
                      </FieldLabel>
                      <Input
                        id="workspace-settings-slug"
                        value={workspace?.slug ?? ""}
                        readOnly
                        disabled
                        className="font-mono text-xs"
                      />
                    </Field>
                  </div>
                  {renameMutation.isError ? (
                    <RequestErrorAlert error={renameMutation.error} />
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        !nameChanged || isArchived || renameMutation.isPending
                      }
                    >
                      {renameMutation.isPending ? "Saving..." : "Save name"}
                    </Button>
                    {nameDraft !== null ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setNameDraft(null)}
                      >
                        Reset
                      </Button>
                    ) : null}
                  </div>
                </FieldGroup>
              </form>
            ) : (
              <p className="text-xs text-muted-foreground">
                Only a workspace admin can rename this workspace.
              </p>
            )}
          </div>
        </SettingsSection>

        {canSetup && <WorkspaceStorage workspaceId={workspaceId} />}

        <SettingsSection
          title="Capabilities"
          description="Choose which modules are active in this workspace. Core stays enabled at all times."
          badge={
            workspace ? (
              <Badge variant="outline" className="tabular-nums">
                {workspace.capabilities.length} enabled
              </Badge>
            ) : null
          }
        >
          <div className="rounded-lg border border-border bg-card p-5">
            {canSetup ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!capabilitiesChanged || isArchived) return;
                  capabilitiesMutation.mutate({
                    workspaceId,
                    data: {
                      capabilities: ["core", ...currentOptionalCapabilities],
                    },
                  });
                }}
              >
                <FieldGroup>
                  <div className="divide-y divide-border/70">
                    <div className="flex items-start gap-3 pb-3.5">
                      <Checkbox
                        id="settings-cap-core"
                        checked
                        disabled
                        className="mt-0.5"
                      />
                      <div className="min-w-0">
                        <FieldLabel
                          htmlFor="settings-cap-core"
                          className="text-sm font-medium text-foreground"
                        >
                          Core
                        </FieldLabel>
                        <p className="text-xs text-muted-foreground">
                          Repositories, code search, workbench, analysis
                          sessions, and members. Always enabled.
                        </p>
                      </div>
                    </div>
                    {optionalCapabilities.map((cap) => {
                      const checked = currentOptionalCapabilities.includes(
                        cap.id,
                      );
                      return (
                        <div
                          key={cap.id}
                          className="flex items-start gap-3 py-3.5 last:pb-0"
                        >
                          <Checkbox
                            id={`settings-cap-${cap.id}`}
                            checked={checked}
                            disabled={
                              isArchived || capabilitiesMutation.isPending
                            }
                            onCheckedChange={(value) =>
                              toggleCapability(cap.id, Boolean(value))
                            }
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <FieldLabel
                              htmlFor={`settings-cap-${cap.id}`}
                              className="text-sm font-medium text-foreground"
                            >
                              {cap.label}
                            </FieldLabel>
                            <p className="text-xs text-muted-foreground">
                              {cap.description}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {capabilitiesMutation.isError ? (
                    <RequestErrorAlert error={capabilitiesMutation.error} />
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2.5 pt-2">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        !capabilitiesChanged ||
                        isArchived ||
                        capabilitiesMutation.isPending
                      }
                    >
                      {capabilitiesMutation.isPending
                        ? "Saving..."
                        : "Save capabilities"}
                    </Button>
                    {capabilitiesDraft !== null ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setCapabilitiesDraft(null)}
                      >
                        Reset
                      </Button>
                    ) : null}
                  </div>
                </FieldGroup>
              </form>
            ) : (
              <p className="text-xs text-muted-foreground">
                Only a workspace admin can change workspace capabilities.
              </p>
            )}
          </div>
        </SettingsSection>

        <PublicationPolicySection
          workspaceId={workspaceId}
          workspace={workspace}
          forgejo={forgejo.data}
          contextRepository={repositories.data?.find(
            (item) => item.kind === "context",
          )}
          isArchived={isArchived}
          save={savePublicationMode}
        />

        {canSetup &&
        !isArchived &&
        workspace?.capabilities.includes("product") ? (
          <>
            <PublicationPreviewSection
              key={`preview-${workspaceId}`}
              workspaceId={workspaceId}
            />
            <FederationSection
              key={workspaceId}
              workspaceId={workspaceId}
              canPause={!!session.data && !session.data.impersonation}
            />
            {session.data && !session.data.impersonation && (
              <SettingsSection
                title="Fediverse blocks"
                description="Block a remote actor or an exact domain in this workspace. Only an installation administrator can remove an installation block."
              >
                <FederationBlocks key={workspaceId} workspaceId={workspaceId} />
              </SettingsSection>
            )}
          </>
        ) : null}

        {!isArchived && workspace?.actions.includes("product.use") ? (
          <SettingsSection
            title="Suggested changes"
            description="Review contributions to public stories."
          >
            <div className="flex min-w-0 flex-col items-start gap-4 text-sm wrap-anywhere">
              <SuggestionReviews key={workspaceId} workspaceId={workspaceId} />
            </div>
          </SettingsSection>
        ) : null}
        <WorkbenchPermissionsSection
          workspaceId={workspaceId}
          workspace={workspace}
          isArchived={isArchived}
          save={saveWorkbenchPermissionMode}
        />

        {directAdmin ? (
          <CommandAccessPolicySection
            key={workspaceId}
            workspaceId={workspaceId}
            isArchived={isArchived}
          />
        ) : null}

        {directAdmin && !isArchived ? (
          <SettingsSection
            title="Remote MCP connections"
            description="Test a server and review its read operations. Tests request the catalog without running tools. Connections stay disabled after review."
          >
            <RemoteCatalog key={workspaceId} workspaceId={workspaceId} />
          </SettingsSection>
        ) : null}

        {directAdmin && !isArchived ? (
          <WebSearchSettings key={workspaceId} workspaceId={workspaceId} />
        ) : null}
        {!workspace?.inheritedOnly ? (
          <SettingsSection
            title="Workspace access tokens"
            description="Connect external clients to Workbench with a scoped token."
          >
            <Link
              to="/$workspaceSlug/agents"
              params={{ workspaceSlug }}
              search={{ tab: "connections" }}
              hash="workbench-clients"
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              {!isArchived && session.data && !session.data.impersonation
                ? "Manage workspace access tokens"
                : "View workspace access tokens"}
            </Link>
          </SettingsSection>
        ) : null}

        <SettingsSection
          title="Workspace lifecycle"
          description="Control whether people can still view or change this workspace."
        >
          <div className="rounded-lg border border-border bg-card p-5">
            {canSetup ? (
              isArchived ? (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-foreground">
                      Restore workspace
                    </h3>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      Archived{" "}
                      {workspace?.archivedAt ? (
                        <RelativeTime iso={workspace.archivedAt} />
                      ) : (
                        "previously"
                      )}
                      . Restoring re-enables drafts, syncing, coding threads,
                      and settings.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={lifecycleMutation.isPending}
                    onClick={() =>
                      lifecycleMutation.mutate({
                        workspaceId,
                        data: { archived: false },
                      })
                    }
                    className="shrink-0"
                  >
                    <ArchiveRestoreIcon data-icon="inline-start" />
                    {lifecycleMutation.isPending
                      ? "Restoring..."
                      : "Restore workspace"}
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-foreground">
                      Archive workspace
                    </h3>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      Members can still read stories, threads and audit history.
                      You can restore editing at any time.
                    </p>
                  </div>
                  <Dialog open={archiveOpen} onOpenChange={setArchiveOpen}>
                    <DialogTrigger
                      render={
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="shrink-0"
                        />
                      }
                    >
                      <ArchiveIcon data-icon="inline-start" />
                      Archive workspace
                    </DialogTrigger>
                    <DialogContent className="sm:max-w-md">
                      <DialogHeader>
                        <DialogTitle>
                          Archive {workspace?.name ?? "workspace"}?
                        </DialogTitle>
                        <DialogDescription>
                          Archiving makes this workspace read-only for all
                          members. Draft publication, repository syncs, coding
                          threads, and member changes will be blocked until an
                          admin restores it.
                        </DialogDescription>
                      </DialogHeader>
                      {lifecycleMutation.isError ? (
                        <RequestErrorAlert error={lifecycleMutation.error} />
                      ) : null}
                      <DialogFooter>
                        <DialogClose
                          render={
                            <Button type="button" variant="outline" size="sm" />
                          }
                        >
                          Cancel
                        </DialogClose>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={lifecycleMutation.isPending}
                          onClick={() =>
                            lifecycleMutation.mutate({
                              workspaceId,
                              data: { archived: true },
                            })
                          }
                        >
                          {lifecycleMutation.isPending
                            ? "Archiving..."
                            : "Archive workspace"}
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </div>
              )
            ) : (
              <p className="text-xs text-muted-foreground">
                Only a workspace admin can archive or restore this workspace.
              </p>
            )}
            {lifecycleMutation.isError && !archiveOpen ? (
              <div className="mt-4">
                <RequestErrorAlert error={lifecycleMutation.error} />
              </div>
            ) : null}
            {workspace && <DeleteWorkspace workspace={workspace} />}
          </div>
        </SettingsSection>
      </section>
    </WorkspaceShell>
  );
}

function SuggestionPolicyField({ workspaceId }: { workspaceId: string }) {
  const policy = werkli.useGetApiWorkspacesWorkspaceIdSuggestionPolicy(
    workspaceId,
    { query: { refetchInterval: 10000 } },
  );
  const change = werkli.usePutApiWorkspacesWorkspaceIdSuggestionPolicy({
    mutation: { onSettled: () => policy.refetch() },
  });
  const error = policy.error ?? change.error;
  return (
    <Field>
      <FieldLabel htmlFor="suggestions">Suggested edits</FieldLabel>
      <NativeSelect
        id="suggestions"
        disabled={!policy.data || change.isPending}
        value={policy.data?.mode ?? ""}
        onChange={(event) => {
          const mode = suggestionPolicySchema.shape.mode.parse(
            event.target.value,
          );
          if (policy.data)
            change.mutate({
              workspaceId,
              data: { previous: policy.data.mode, mode },
            });
        }}
      >
        {!policy.data ? (
          <NativeSelectOption value="">Unavailable</NativeSelectOption>
        ) : null}
        <NativeSelectOption value="disabled">Disabled</NativeSelectOption>
        <NativeSelectOption value="first-post">
          Review the first suggestion
        </NativeSelectOption>
        <NativeSelectOption value="review-all">
          Review every suggestion
        </NativeSelectOption>
        <NativeSelectOption value="immediate">
          Post immediately
        </NativeSelectOption>
      </NativeSelect>
      <p className="text-muted-foreground">
        Registered users can suggest changes to public stories. Posting a
        suggestion never changes the story.
      </p>
      {error ? <RequestErrorAlert error={error} /> : null}
    </Field>
  );
}

function FederationSection({
  workspaceId,
  canPause,
}: {
  workspaceId: string;
  canPause: boolean;
}) {
  const pause = useFederationPause(workspaceId, canPause);
  const identity = werkli.useGetApiWorkspacesWorkspaceIdFederation(
    workspaceId,
    {
      query: { gcTime: 0, refetchInterval: 10000 },
    },
  );
  const change = werkli.usePutApiWorkspacesWorkspaceIdFederation({
    mutation: { onSettled: () => identity.refetch() },
  });
  const status = identity.data;
  const ready =
    status?.operatorEnabled &&
    status.originReady &&
    status.proxyReady &&
    status.publicWorkspace;
  const stories = werkli.useGetApiWorkspacesWorkspaceIdPublicStories(
    workspaceId,
    {
      query: {
        enabled: Boolean(ready && status?.enabled),
        gcTime: 0,
        refetchInterval: 10000,
      },
    },
  );
  return (
    <SettingsSection
      title="Fediverse discovery"
      description="Let people on other servers find this workspace by its name and handle. The handle stays reserved even if you disable discovery."
      badge={
        <span role="status">
          <Badge variant={ready && status.enabled ? "default" : "secondary"}>
            {!status
              ? "Checking"
              : status.enabled
                ? ready
                  ? "Discoverable"
                  : "Unavailable"
                : "Off"}
          </Badge>
        </span>
      }
    >
      {identity.isError ? (
        <RequestErrorAlert error={identity.error} />
      ) : status ? (
        <form
          className="flex min-w-0 flex-col items-start gap-3 text-sm wrap-anywhere"
          onSubmit={(event) => {
            event.preventDefault();
            if (change.isPending) return;
            const handle =
              status.handle ??
              String(new FormData(event.currentTarget).get("handle"));
            change.mutate({
              workspaceId,
              data: {
                handle,
                enabled: !status.enabled,
                previous: status.version,
              },
            });
          }}
        >
          <div className="text-xs leading-5 text-muted-foreground">
            <p>
              HTTPS origin:{" "}
              {status.originReady ? status.domain : "Check the public origin"}
            </p>
            <p>
              Trusted proxy:{" "}
              {status.proxyReady
                ? "Verified"
                : "Check the proxy address and HTTPS headers"}
            </p>
          </div>
          {!status.operatorEnabled ? (
            <p>The operator has disabled federation.</p>
          ) : !status.publicWorkspace ? (
            <p>Publish a story or project progress to enable discovery.</p>
          ) : null}
          {status.handle ? (
            <>
              <strong>
                @{status.handle}@{status.domain}
              </strong>
              <div className="flex w-full flex-col gap-1">
                <p className="font-medium">
                  Followers: {status.followers.length}
                </p>
                {status.followers.length > 0 && (
                  <ul className="max-h-48 overflow-auto text-xs">
                    {status.followers.map(({ actor, acceptance }) => (
                      <li
                        key={actor}
                        className="flex flex-wrap justify-between gap-x-3 py-1"
                      >
                        <span dir="ltr">{actor}</span>
                        <span className="text-muted-foreground">
                          {acceptance === "sent"
                            ? "Acceptance sent"
                            : acceptance === "cancelled"
                              ? "Acceptance cancelled"
                              : acceptance === "retrying"
                                ? "Retrying acceptance"
                                : "Acceptance pending"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : ready ? (
            <Field>
              <FieldLabel htmlFor="workspace-handle">
                Workspace handle
              </FieldLabel>
              <Input
                id="workspace-handle"
                name="handle"
                required
                pattern="[a-z0-9_]{1,30}"
                maxLength={30}
                autoCapitalize="none"
                autoComplete="off"
                aria-describedby="handle-help"
              />
              <p id="handle-help" className="text-xs text-muted-foreground">
                Use lowercase letters, digits or underscores. You cannot change
                this handle.
              </p>
            </Field>
          ) : null}
          {change.isError ? <RequestErrorAlert error={change.error} /> : null}
          {ready || status.enabled ? (
            <Button
              type="submit"
              disabled={change.isPending}
              variant={status.enabled ? "outline" : "default"}
            >
              {change.isPending
                ? "Saving…"
                : status.enabled
                  ? "Disable discovery"
                  : "Enable discovery"}
            </Button>
          ) : null}
        </form>
      ) : null}
      {canPause && status?.handle && (
        <FederationPause workspaceId={workspaceId} query={pause} />
      )}
      {ready &&
      status.enabled &&
      !identity.isError &&
      (stories.isError || stories.data?.length) ? (
        <div className="mt-4 flex min-w-0 flex-col items-start gap-3 border-t pt-4 text-sm wrap-anywhere">
          {stories.isError ? (
            <RequestErrorAlert error={stories.error} />
          ) : (
            stories.data?.map((story) => (
              <StoryPost
                key={`${story.revision}-${status.version}`}
                workspaceId={workspaceId}
                storyId={story.id}
                paused={pause.isError || pause.data?.paused !== false}
                pauseVersion={pause.data?.version}
                title={story.title}
              />
            ))
          )}
        </div>
      ) : null}
      {status?.handle &&
      status.operatorEnabled &&
      status.originReady &&
      status.proxyReady &&
      !identity.isError ? (
        <StoryRemovals workspaceId={workspaceId} />
      ) : null}
    </SettingsSection>
  );
}

function StoryRemovals({ workspaceId }: { workspaceId: string }) {
  const history =
    werkli.useGetApiWorkspacesWorkspaceIdFederationStoriesPostsRemovals(
      workspaceId,
      {
        query: { gcTime: 0, refetchInterval: 10000, retry: false },
      },
    );
  const retry =
    werkli.usePostApiWorkspacesWorkspaceIdFederationStoriesPostsRemovals({
      mutation: { gcTime: 0, onSettled: () => history.refetch() },
    });
  if (history.isError) return <RequestErrorAlert error={history.error} />;
  if (!history.data?.length) return null;
  return (
    <section
      aria-label="Post removals"
      className="mt-4 flex min-w-0 flex-col gap-3 border-t pt-4 text-sm wrap-anywhere motion-safe:animate-in motion-safe:fade-in"
    >
      <strong>Post removals</strong>
      <p className="text-muted-foreground">
        Other servers can keep copies even after they accept a removal request.
      </p>
      {history.data.map(({ postId, title, retiredAt, recipients }) => (
        <div key={postId} className="flex flex-col gap-2">
          <strong>{title}</strong>
          <p>
            <span>Removed locally</span> ·{" "}
            <time dateTime={retiredAt}>
              {new Date(retiredAt).toLocaleString()}
            </time>
          </p>
          {!recipients.length ? <p>No known recipients.</p> : null}
          {recipients.map(({ followId, actor, status }) => (
            <div
              key={followId}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span dir="ltr">{actor}</span>
              <span role="status">
                {status === "accepted"
                  ? "Request accepted"
                  : status === "failed"
                    ? "Request failed"
                    : "Request pending"}
              </span>
              {status === "failed" ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={retry.isPending}
                  onClick={() =>
                    retry.mutate({
                      workspaceId,
                      data: { action: "retry", postId, followId },
                    })
                  }
                >
                  Retry request
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ))}
      {retry.isError ? <RequestErrorAlert error={retry.error} /> : null}
    </section>
  );
}

function StoryPost({
  workspaceId,
  paused,
  pauseVersion,
  storyId,
  title,
}: {
  workspaceId: string;
  paused: boolean;
  pauseVersion: string | undefined;
  storyId: string;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const client = useQueryClient();
  const preview = werkli.useGetApiWorkspacesWorkspaceIdFederationStoriesStoryId(
    workspaceId,
    storyId,
    {
      query: {
        queryKey: [
          ...werkli.getGetApiWorkspacesWorkspaceIdFederationStoriesStoryIdQueryKey(
            workspaceId,
            storyId,
          ),
          pauseVersion,
        ],
        enabled: open,
        gcTime: 0,
        refetchInterval: 10000,
        retry: false,
      },
    },
  );
  const share = werkli.usePostApiWorkspacesWorkspaceIdFederationStoriesStoryId({
    mutation: { gcTime: 0, onSettled: () => preview.refetch() },
  });
  const remove =
    werkli.usePostApiWorkspacesWorkspaceIdFederationStoriesPostsRemovals({
      mutation: {
        gcTime: 0,
        onSettled: async () => {
          setConfirmId(null);
          await Promise.all([
            preview.refetch(),
            client.invalidateQueries({
              queryKey:
                werkli.getGetApiWorkspacesWorkspaceIdFederationStoriesPostsRemovalsQueryKey(
                  workspaceId,
                ),
            }),
          ]);
        },
      },
    });
  const post = preview.data;
  const confirming = !!confirmId && confirmId === post?.postId;
  const approval = post?.update?.approval ?? post?.approval;
  if (!open)
    return (
      <Button
        variant="outline"
        className="h-auto min-h-9 max-w-full whitespace-normal"
        onClick={() => setOpen(true)}
      >
        Preview post for {title}
      </Button>
    );
  return (
    <section
      aria-label={`Fediverse post for ${title}`}
      className="flex w-full flex-col items-start gap-2 rounded-lg border p-3 motion-safe:animate-in motion-safe:fade-in"
    >
      {preview.isError ? (
        <RequestErrorAlert error={preview.error} />
      ) : post ? (
        <>
          <p className="text-muted-foreground">
            {post.handle} ({post.audience})
          </p>
          {post.update ? (
            <p className="text-muted-foreground">Current post</p>
          ) : null}
          <strong>{post.title}</strong>
          <p>{post.summary}</p>
          <a className="underline underline-offset-4" href={post.permalink}>
            {post.permalink}
          </a>
          {post.delivery ? (
            <div role="status" className="flex flex-wrap gap-x-4">
              <span>Pending: {post.delivery.pending}</span>
              <span>Retrying: {post.delivery.retrying}</span>
              <span>Sent: {post.delivery.sent}</span>
              <span>Cancelled: {post.delivery.cancelled}</span>
            </div>
          ) : (
            <p>
              Current followers will receive this public post. Other servers can
              keep copies even after you withdraw the story.
            </p>
          )}
          {post.update ? (
            <div className="flex w-full flex-col gap-2 border-t pt-3 motion-safe:animate-in motion-safe:fade-in">
              <p className="text-muted-foreground">Update preview</p>
              <strong>{post.update.title}</strong>
              <p>{post.update.summary}</p>
              <a
                className="underline underline-offset-4"
                href={post.update.permalink}
              >
                {post.update.permalink}
              </a>
              <p>
                This will replace the public post and keep its discussion. Other
                servers can keep copies of both versions.
              </p>
            </div>
          ) : null}
        </>
      ) : (
        <p role="status">Loading post…</p>
      )}
      {share.isError ? <RequestErrorAlert error={share.error} /> : null}
      {remove.isError ? <RequestErrorAlert error={remove.error} /> : null}
      {confirming ? (
        <p>
          This ends the conversation and asks other servers to remove the post.
          The story stays public here. Sharing it again starts a new
          conversation.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {post?.postId && !preview.isError ? (
          <Button
            variant={confirming ? "destructive" : "outline"}
            disabled={share.isPending || remove.isPending || preview.isFetching}
            onClick={() => {
              if (confirming)
                remove.mutate({
                  workspaceId,
                  data: { action: "remove", postId: confirmId },
                });
              else setConfirmId(post.postId);
            }}
          >
            {remove.isPending
              ? "Removing…"
              : confirming
                ? "Confirm removal"
                : "Remove post"}
          </Button>
        ) : null}
        {approval && !confirming && !preview.isError ? (
          <Button
            disabled={
              paused ||
              share.isPending ||
              remove.isPending ||
              preview.isFetching
            }
            onClick={() => {
              share.mutate({
                workspaceId,
                storyId,
                data: { approval },
              });
            }}
          >
            {post?.update
              ? share.isPending
                ? "Updating…"
                : "Update publicly"
              : share.isPending
                ? "Sharing…"
                : "Share publicly"}
          </Button>
        ) : null}
        <Button
          variant="outline"
          disabled={share.isPending || remove.isPending}
          onClick={() => {
            share.reset();
            remove.reset();
            setConfirmId(null);
            if (!confirming) setOpen(false);
          }}
        >
          {post?.delivery && !confirming ? "Close" : "Cancel"}
        </Button>
      </div>
    </section>
  );
}

function PublicationPreviewSection({ workspaceId }: { workspaceId: string }) {
  const [choices, setChoices] = useState<PublicationPreview["choices"]>([]);
  const preview = werkli.usePostApiWorkspacesWorkspaceIdPublicationPreview({
    mutation: {
      gcTime: 0,
      onSuccess: (result) => setChoices(result.choices),
      onError: () => setChoices([]),
    },
  });
  const result = preview.data;
  const project = preview.variables?.data.project;
  const progress = werkli.useGetApiWorkspacesWorkspaceIdPublicProject(
    workspaceId,
    { query: { gcTime: 0, refetchInterval: 10000 } },
  );
  const projectChanges = {
    gcTime: 0,
    onSuccess: closePreview,
    onSettled: () => progress.refetch(),
  };
  const publishProject = werkli.usePostApiWorkspacesWorkspaceIdPublicProject({
    mutation: projectChanges,
  });
  const withdrawProject =
    werkli.useDeleteApiWorkspacesWorkspaceIdPublicProjectRevision({
      mutation: projectChanges,
    });
  const stories = werkli.useGetApiWorkspacesWorkspaceIdPublicStories(
    workspaceId,
    { query: { gcTime: 0, refetchInterval: 10000 } },
  );
  function closePreview() {
    setChoices([]);
    preview.reset();
  }
  const changes = {
    gcTime: 0,
    onSuccess: closePreview,
    onSettled: () => stories.refetch(),
  };
  const publish = werkli.usePostApiWorkspacesWorkspaceIdPublicStories({
    mutation: changes,
  });
  const withdraw =
    werkli.useDeleteApiWorkspacesWorkspaceIdPublicStoriesStoryIdRevision({
      mutation: changes,
    });
  const busy =
    publish.isPending ||
    withdraw.isPending ||
    preview.isPending ||
    publishProject.isPending ||
    withdrawProject.isPending;
  const error =
    preview.error ??
    stories.error ??
    publish.error ??
    withdraw.error ??
    progress.error ??
    publishProject.error ??
    withdrawProject.error;
  const selected = choices
    .filter((choice) => choice.selected)
    .map((choice) => choice.id);
  const confirmed = Boolean(result && preview.variables?.data.approval);
  return (
    <SettingsSection
      title="Public preview"
      badge={
        stories.data && progress.isSuccess ? (
          <Badge variant="secondary">
            {stories.data.length || progress.data ? "Public" : "Private"}
          </Badge>
        ) : null
      }
      description="Publish a story or share project progress. Previewing does not change public access."
    >
      <div className="flex flex-col items-start gap-4 text-sm wrap-anywhere">
        <SuggestionPolicyField workspaceId={workspaceId} />
        {error ? <RequestErrorAlert error={error} /> : null}
        {progress.data ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2 motion-safe:animate-in motion-safe:fade-in">
            <a
              className="underline underline-offset-4"
              href={progress.data.url}
            >
              Project progress
            </a>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                withdrawProject.mutate({
                  workspaceId,
                  revision: progress.data!.revision,
                })
              }
            >
              Withdraw project progress
            </Button>
          </div>
        ) : null}
        {stories.data?.map((story) => (
          <div
            key={story.id}
            className="flex w-full flex-wrap items-center justify-between gap-2 motion-safe:animate-in motion-safe:fade-in"
          >
            <a className="underline underline-offset-4" href={story.url}>
              {story.title}
            </a>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                withdraw.mutate({
                  workspaceId,
                  storyId: story.id,
                  revision: story.revision,
                })
              }
            >
              Withdraw story
            </Button>
          </div>
        ))}
        {stories.data?.length || progress.data || confirmed ? (
          <p>
            Anyone with the link can read public revisions and their
            attachments. Withdrawal removes them from Werkli. Copies in public
            Git or elsewhere remain available.
          </p>
        ) : null}
        {!result && !choices.length ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                publish.reset();
                withdraw.reset();
                preview.mutate({ workspaceId, data: {} });
              }}
            >
              Preview as a visitor
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                publishProject.reset();
                withdrawProject.reset();
                preview.mutate({
                  workspaceId,
                  data: { project: { delivery: null } },
                });
              }}
            >
              Preview project progress
            </Button>
          </div>
        ) : null}
        {project && result ? (
          <Field>
            <FieldLabel htmlFor="public-delivery">Delivery status</FieldLabel>
            <NativeSelect
              id="public-delivery"
              value={project.delivery ?? ""}
              disabled={busy}
              onChange={(event) => {
                const next = projectProgressSchema.parse({
                  delivery: event.target.value || null,
                });
                preview.mutate({
                  workspaceId,
                  data: { selection: selected, project: next },
                });
              }}
            >
              <NativeSelectOption value="">Do not publish</NativeSelectOption>
              {projectProgressSchema.shape.delivery
                .unwrap()
                .options.map((status) => (
                  <NativeSelectOption key={status} value={status}>
                    {status}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
            <p>
              Initiatives form the roadmap. Publishing replaces the previous
              project page. A change in context visibility withdraws the page.
            </p>
          </Field>
        ) : null}
        {choices.length ? (
          <FieldGroup>
            <p>
              {result?.publicContext
                ? "Clear any public documents you want to exclude."
                : "Choose published documents to preview from private context."}
            </p>
            {choices.map((choice) => (
              <Field key={choice.id} orientation="horizontal">
                <Checkbox
                  id={`preview-${choice.id}`}
                  checked={choice.selected}
                  disabled={busy}
                  onCheckedChange={(checked) => {
                    const selection = checked
                      ? [...selected, choice.id]
                      : selected.filter((id) => id !== choice.id);
                    preview.mutate({
                      workspaceId,
                      data: { selection, ...(project ? { project } : {}) },
                    });
                  }}
                />
                <FieldLabel htmlFor={`preview-${choice.id}`}>
                  {choice.title}
                </FieldLabel>
              </Field>
            ))}
          </FieldGroup>
        ) : result ? (
          <p>No published product documents are available.</p>
        ) : null}
        {preview.isPending ? (
          <p role="status">Checking the preview...</p>
        ) : null}
        {result?.warnings.length ? (
          <Alert
            variant={
              result.warnings.includes("secret") ||
              result.warnings.includes("attachment")
                ? "destructive"
                : "default"
            }
          >
            <TriangleAlertIcon />
            <AlertTitle>
              {result.warnings.includes("secret")
                ? "Secret detected"
                : result.warnings.includes("attachment")
                  ? "Attachment unavailable"
                  : "Before you confirm"}
            </AlertTitle>
            <AlertDescription>
              {result.warnings.includes("attachment") ? (
                <p>
                  Werkli could not preview every attachment. Check the files or
                  exclude the document before confirming. You can preview up to
                  eight local PNG, JPEG or WebP images, each up to 512 KiB
                  before and after conversion.
                </p>
              ) : null}
              {result.warnings.includes("secret") ? (
                <p>
                  Remove the secret or exclude the document to see the preview.
                </p>
              ) : null}
              {result.warnings.includes("personal") ? (
                <p>
                  Review personal information in images, contributor names and
                  avatars.
                </p>
              ) : null}
              {result.warnings.includes("references") ? (
                <p>
                  Werkli omitted private references and unsupported content.
                </p>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {result?.documents.length ||
        (result?.fingerprint && project?.delivery) ? (
          <section
            aria-label="Visitor view"
            className="w-full divide-y rounded-lg border px-4 motion-safe:animate-in motion-safe:fade-in"
          >
            {project?.delivery ? (
              <p className="py-4">
                Delivery: <strong>{project.delivery}</strong>
              </p>
            ) : null}
            {result.documents.map((doc, index) => (
              <article
                key={selected[index]}
                className="flex flex-col gap-2 py-4"
              >
                <p className="text-xs text-muted-foreground">
                  {doc.type} · {doc.status}
                </p>
                <h3 className="text-lg font-semibold">{doc.title}</h3>
                {doc.contributors.map((person, i) => (
                  <p key={i} className="flex items-center gap-2">
                    {person.avatarUrl ? (
                      <Avatar>
                        <AvatarImage src={person.avatarUrl} alt="" />
                        <AvatarFallback>
                          {person.name.slice(0, 1)}
                        </AvatarFallback>
                      </Avatar>
                    ) : null}
                    {person.name}
                  </p>
                ))}
                <p className="whitespace-pre-wrap">{doc.text}</p>
                {doc.attachments.map((file, i) => (
                  <div key={i}>
                    <strong>{file.label}</strong>
                    {file.png ? (
                      <img
                        className="mt-1 h-auto max-w-full rounded border"
                        alt={file.label}
                        src={`data:image/png;base64,${file.png}`}
                      />
                    ) : (
                      <p className="whitespace-pre-wrap">{file.text}</p>
                    )}
                  </div>
                ))}
                {doc.relationships.map((edge, i) => (
                  <p key={i}>
                    {edge.type.replaceAll("-", " ")}: {edge.title}
                  </p>
                ))}
              </article>
            ))}
          </section>
        ) : null}
        {confirmed ? (
          <p role="status">
            Review confirmed.{" "}
            {stories.data?.length === 0 && !progress.data
              ? "This workspace is still private."
              : "This review did not change public access."}
          </p>
        ) : null}
        {result ? (
          <div className="flex flex-wrap gap-2">
            {confirmed && result.fingerprint && project ? (
              <Button
                disabled={busy}
                onClick={() =>
                  publishProject.mutate({
                    workspaceId,
                    data: {
                      project,
                      selection: selected,
                      approval: result.fingerprint!,
                      confirm: true,
                    },
                  })
                }
              >
                Publish project progress
              </Button>
            ) : null}
            {confirmed &&
            result.fingerprint &&
            result.documents.length === 1 &&
            result.documents[0]?.type === "story" ? (
              <Button
                disabled={busy}
                onClick={() =>
                  publish.mutate({
                    workspaceId,
                    data: {
                      selection: selected,
                      approval: result.fingerprint!,
                      confirm: true,
                    },
                  })
                }
              >
                Make story public
              </Button>
            ) : null}
            {result.fingerprint && !confirmed ? (
              <Button
                onClick={() =>
                  preview.mutate({
                    workspaceId,
                    data: {
                      selection: selected,
                      ...(project ? { project } : {}),
                      approval: result.fingerprint!,
                    },
                  })
                }
              >
                Confirm review
              </Button>
            ) : null}
            <Button variant="outline" disabled={busy} onClick={closePreview}>
              Close preview
            </Button>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function PublicationPolicySection({
  workspaceId,
  workspace,
  forgejo,
  contextRepository,
  isArchived,
  save,
}: {
  workspaceId: string;
  workspace: Workspace | undefined;
  forgejo: GitForgeConnection | undefined;
  contextRepository: RepositoryConnection | undefined;
  isArchived: boolean;
  save: ReturnType<typeof werkli.usePatchApiWorkspacesWorkspaceId<ApiError>>;
}) {
  const reviewAvailable =
    forgejo?.status === "current" &&
    contextRepository?.status === "current" &&
    Boolean(contextRepository.revision) &&
    contextRepository.provider?.connectionId === forgejo.id;
  const currentMode = workspace?.contextPublicationMode ?? "direct";
  const canChange = workspace?.roles.includes("admin") ?? false;
  const providerLabel = gitForgeDisplayName(
    contextRepository?.provider?.type ?? forgejo?.provider,
  );

  return (
    <SettingsSection
      title="Draft publication"
      description="Control whether validated context drafts commit straight to the branch or require a merged pull request."
      badge={
        <Badge variant={currentMode === "forge_review" ? "default" : "outline"}>
          {currentMode === "forge_review" ? "Review" : "Direct"}
        </Badge>
      }
    >
      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-foreground">
            {currentMode === "forge_review"
              ? "Pull request review required"
              : "Direct publication"}
          </h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {currentMode === "forge_review"
              ? `Validated drafts create a branch and pull request. Context becomes authoritative only after ${providerLabel ? `${providerLabel} reports the merge` : "the pull request is merged"}.`
              : "Checked drafts are committed straight to the context repository."}
          </p>
        </div>
        {canChange ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (isArchived) return;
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
            className="flex flex-col gap-2.5"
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
                  disabled={isArchived || save.isPending}
                  className="w-full"
                >
                  <NativeSelectOption value="direct">
                    Publish directly
                  </NativeSelectOption>
                  <NativeSelectOption
                    value="forge_review"
                    disabled={!reviewAvailable}
                  >
                    Require pull request review
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
              <Button type="submit" disabled={isArchived || save.isPending}>
                {save.isPending ? "Saving..." : "Save policy"}
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              {reviewAvailable
                ? `Pull request review is available for the connected context repository${providerLabel ? ` (${providerLabel})` : ""}.`
                : "Connect the context repository through a git host in Sources to enable pull-request review."}
            </p>
            {save.isError ? (
              <div className="mt-3">
                <RequestErrorAlert error={save.error} />
              </div>
            ) : null}
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">
            Only a workspace admin can change this policy.
          </p>
        )}
      </div>
    </SettingsSection>
  );
}

function WorkbenchPermissionsSection({
  workspaceId,
  workspace,
  isArchived,
  save,
}: {
  workspaceId: string;
  workspace: Workspace | undefined;
  isArchived: boolean;
  save: ReturnType<typeof werkli.usePatchApiWorkspacesWorkspaceId<ApiError>>;
}) {
  const currentMode = workspace?.workbenchPermissionMode ?? "supervised";
  const canChange = workspace?.roles.includes("admin") ?? false;

  return (
    <SettingsSection
      title="Workbench command permissions"
      description="Choose the default command permission mode for new Workbench threads. Engineers can still switch modes per thread."
      badge={
        <Badge variant={currentMode === "full_access" ? "default" : "outline"}>
          {formatWorkbenchPermissionMode(currentMode)}
        </Badge>
      }
    >
      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-foreground">
            {currentMode === "full_access"
              ? "Full access by default"
              : "Supervised by default"}
          </h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {currentMode === "full_access"
              ? "New Workbench threads auto-approve sandboxed build, test, and local git commands. Disallowed executables and scoped network or secret access still require review."
              : "New Workbench threads pause for human approval before running build, test, or mutating git commands."}
          </p>
        </div>
        {canChange ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (isArchived) return;
              const parsed = workbenchPermissionModeSchema.safeParse(
                new FormData(event.currentTarget).get(
                  "workbenchPermissionMode",
                ),
              );
              if (!parsed.success) return;
              save.mutate({
                workspaceId,
                data: { workbenchPermissionMode: parsed.data },
              });
            }}
            className="flex flex-col gap-2.5"
          >
            <div className="flex flex-wrap items-end gap-3">
              <Field className="w-full sm:w-72">
                <FieldLabel
                  htmlFor="workbench-permission-mode"
                  className="text-xs text-muted-foreground"
                >
                  Default mode for new threads
                </FieldLabel>
                <NativeSelect
                  id="workbench-permission-mode"
                  name="workbenchPermissionMode"
                  defaultValue={currentMode}
                  key={currentMode}
                  disabled={isArchived || save.isPending}
                  className="w-full"
                >
                  <NativeSelectOption value="supervised">
                    Supervised (ask per command)
                  </NativeSelectOption>
                  <NativeSelectOption value="full_access">
                    Full access (auto-approve sandboxed)
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
              <Button type="submit" disabled={isArchived || save.isPending}>
                {save.isPending ? "Saving..." : "Save default"}
              </Button>
            </div>
            {save.isError ? (
              <div className="mt-3">
                <RequestErrorAlert error={save.error} />
              </div>
            ) : null}
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">
            Only a workspace admin can change the default permission mode.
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
    werkli.getGetApiWorkspacesWorkspaceIdCommandAccessPolicyQueryKey(
      workspaceId,
    );
  const policy =
    werkli.useGetApiWorkspacesWorkspaceIdCommandAccessPolicy(workspaceId);
  const save = werkli.usePutApiWorkspacesWorkspaceIdCommandAccessPolicy({
    mutation: {
      onSuccess: (data) => {
        client.setQueryData(key, data);
        toast({ title: "Command access policy saved" });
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
          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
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
              if (isArchived) return;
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
                    defaultValue={policy.data.destinations.join("\n")}
                    placeholder="https://packages.example.org"
                    disabled={isArchived || save.isPending}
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
                    defaultValue={policy.data.secretNames.join("\n")}
                    placeholder="PACKAGE_READ_TOKEN"
                    disabled={isArchived || save.isPending}
                    className="font-mono text-xs"
                  />
                </Field>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-xs text-muted-foreground">
                  Leave a list empty to disallow all requests of that kind.
                </p>
                <Button
                  type="submit"
                  size="sm"
                  disabled={isArchived || save.isPending}
                >
                  {save.isPending ? "Saving..." : "Save command access policy"}
                </Button>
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
