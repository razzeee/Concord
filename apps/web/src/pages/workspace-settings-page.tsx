import * as concord from "@/api/generated/concord";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import type { Capability } from "@concord/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import { RelativeTime } from "@/components/relative-time";
import { toast } from "@/components/ui/toast";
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

export function WorkspaceSettingsPage({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const client = useQueryClient();
  const workspaces = concord.useGetApiWorkspaces();
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const canSetup = workspace?.actions.includes("workspace.setup") ?? false;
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
      queryKey: concord.getGetApiWorkspacesQueryKey(),
    });

  const renameMutation = concord.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async () => {
        setNameDraft(null);
        await invalidateWorkspaces();
        toast.add({ title: "Workspace renamed" });
      },
    },
  });

  const capabilitiesMutation = concord.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async () => {
        setCapabilitiesDraft(null);
        await invalidateWorkspaces();
        toast.add({ title: "Workspace capabilities updated" });
      },
    },
  });

  const lifecycleMutation = concord.usePatchApiWorkspacesWorkspaceId({
    mutation: {
      onSuccess: async (updated) => {
        setArchiveOpen(false);
        setNameDraft(null);
        setCapabilitiesDraft(null);
        await invalidateWorkspaces();
        toast.add({
          title: updated.archivedAt
            ? "Workspace archived"
            : "Workspace restored",
        });
      },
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
            Manage workspace identity, enabled capabilities, and lifecycle
            state.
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
                Only a workspace owner can rename this workspace.
              </p>
            )}
          </div>
        </SettingsSection>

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
                Only a workspace owner can change workspace capabilities.
              </p>
            )}
          </div>
        </SettingsSection>

        <SettingsSection
          title="Workspace lifecycle"
          description="Archive a workspace to freeze all changes while preserving history, or restore it to resume work."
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
                      Makes this workspace read-only. Existing stories, threads,
                      and audit history remain viewable and can be restored
                      anytime.
                    </p>
                  </div>
                  <Dialog open={archiveOpen} onOpenChange={setArchiveOpen}>
                    <DialogTrigger
                      render={
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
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
                          owner restores it.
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
                Only a workspace owner can archive or restore this workspace.
              </p>
            )}
            {lifecycleMutation.isError && !archiveOpen ? (
              <div className="mt-4">
                <RequestErrorAlert error={lifecycleMutation.error} />
              </div>
            ) : null}
          </div>
        </SettingsSection>
      </section>
    </WorkspaceShell>
  );
}
