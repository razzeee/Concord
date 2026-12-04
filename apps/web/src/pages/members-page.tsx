import * as concord from "@/api/generated/concord";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  SearchIcon,
  ShieldIcon,
  Trash2Icon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
} from "lucide-react";
import type { ImpersonationActor, WorkspaceRole } from "@concord/contracts";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ImpersonateUserDialog } from "@/components/impersonate-user-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api-client";
import {
  ErrorAlert,
  pagePad,
  pageTitle,
  sessionOptions,
  WorkspaceShell,
} from "@/lib/page-primitives";

const roleOptions: { value: WorkspaceRole; label: string; summary: string }[] =
  [
    {
      value: "admin",
      label: "Admin",
      summary:
        "Full workspace control including sources, policies, agents, and members.",
    },
    {
      value: "product_owner",
      label: "Product owner",
      summary:
        "Author and publish product stories, requirements, and decisions.",
    },
    {
      value: "designer",
      label: "Designer",
      summary: "Manage Penpot design mappings and review design impact.",
    },
    {
      value: "engineer",
      label: "Engineer",
      summary:
        "Run code analysis, workbench sessions, implementation workflows, and peer reviews.",
    },
    {
      value: "viewer",
      label: "Viewer",
      summary:
        "Read-only access to workspace documents, code index, and activity.",
    },
  ];

const roleSummaryByValue: Record<WorkspaceRole, string> = Object.fromEntries(
  roleOptions.map((r) => [r.value, r.summary]),
) as Record<WorkspaceRole, string>;

function RoleOptions() {
  return roleOptions.map((role) => (
    <NativeSelectOption key={role.value} value={role.value}>
      {role.label}
    </NativeSelectOption>
  ));
}

function initialsFor(name: string, email: string): string {
  const source = name.trim() || email;
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

export function MembersPage({ workspaceId }: { workspaceId: string }) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const client = useQueryClient();
  const navigate = useNavigate();
  const session = concord.useGetApiSession(sessionOptions);
  const workspaces = concord.useGetApiWorkspaces();
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const isArchived = Boolean(workspace?.archivedAt);
  const canManageMembers =
    !isArchived && (workspace?.actions.includes("members.manage") ?? false);
  const members = concord.useGetApiWorkspacesWorkspaceIdMembers(workspaceId, {
    query: {
      enabled: canManageMembers,
    },
  });

  const [inviteRole, setInviteRole] = useState<WorkspaceRole>("viewer");
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<WorkspaceRole | "all">("all");
  const [impersonateTarget, setImpersonateTarget] =
    useState<ImpersonationActor | null>(null);
  const canImpersonate =
    Boolean(session.data?.user.isAdministrator) && !session.data?.impersonation;
  const memberGridColumns = canImpersonate
    ? "md:grid-cols-[minmax(0,1fr)_200px_210px]"
    : "md:grid-cols-[minmax(0,1fr)_200px_88px]";

  const refreshMembers = () =>
    client.invalidateQueries({
      queryKey:
        concord.getGetApiWorkspacesWorkspaceIdMembersQueryKey(workspaceId),
    });
  const refreshAccess = () =>
    Promise.all([
      refreshMembers(),
      client.invalidateQueries({
        queryKey: concord.getGetApiWorkspacesQueryKey(),
      }),
    ]);

  const add = concord.usePostApiWorkspacesWorkspaceIdMembers({
    mutation: {
      onSuccess: async (_result, input) => {
        toast.add({ title: `Added ${input.data.email}` });
        await refreshMembers();
      },
    },
  });

  const changeRole = concord.usePatchApiWorkspacesWorkspaceIdMembersMemberId({
    mutation: {
      onSuccess: async (member, input) => {
        toast.add({ title: "Member role updated" });
        await refreshAccess();
        if (
          input.memberId === session.data?.user.id &&
          member.role !== "admin"
        ) {
          await navigate({
            to: "/$workspaceSlug",
            params: { workspaceSlug },
          });
        }
      },
    },
  });
  function submitChangeRole({
    userId,
    role,
  }: {
    userId: string;
    role: WorkspaceRole;
  }) {
    changeRole.mutate({ workspaceId, memberId: userId, data: { role } });
  }

  const [pendingRemoveMember, setPendingRemoveMember] = useState<{
    id: string;
    name: string;
    email: string;
    isSelf: boolean;
  } | null>(null);

  const remove = concord.useDeleteApiWorkspacesWorkspaceIdMembersMemberId({
    mutation: {
      onSuccess: async (_result, { memberId }) => {
        setPendingRemoveMember(null);
        toast.add({ title: "Member removed" });
        await refreshAccess();
        if (memberId === session.data?.user.id) await navigate({ to: "/" });
      },
    },
  });

  const memberList = members.data ?? [];
  const adminCount = memberList.filter((m) => m.role === "admin").length;
  const currentUserId = session.data?.user.id;

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memberList.filter((member) => {
      if (roleFilter !== "all" && member.role !== roleFilter) return false;
      if (!q) return true;
      return (
        member.name.toLowerCase().includes(q) ||
        member.email.toLowerCase().includes(q)
      );
    });
  }, [memberList, searchQuery, roleFilter]);

  const error =
    members.error ??
    add.error ??
    changeRole.error ??
    (!pendingRemoveMember ? remove.error : null);
  const isUserNotFound =
    add.error instanceof ApiError && add.error.code === "user_not_found";
  const isAdminUserNotFound =
    Boolean(session.data?.user.isAdministrator) && isUserNotFound;

  return (
    <WorkspaceShell workspace={workspace} active="members">
      <section className={`${pagePad} max-w-5xl`}>
        {/* Page Header */}
        <header className="flex flex-col gap-4 pb-7 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className={pageTitle}>Members</h1>
            <p className="mt-1.5 max-w-[66ch] text-sm leading-6 text-muted-foreground">
              Manage workspace access and assign roles across your team.
            </p>
          </div>
          {canManageMembers && members.isSuccess ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs sm:pt-1">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground tabular-nums">
                <UsersIcon className="size-3.5 text-muted-foreground" />
                {memberList.length}{" "}
                {memberList.length === 1 ? "member" : "members"}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-muted-foreground tabular-nums">
                <ShieldIcon className="size-3.5" />
                {adminCount} {adminCount === 1 ? "admin" : "admins"}
              </span>
            </div>
          ) : null}
        </header>

        {isArchived ? (
          <Alert>
            <AlertTitle>This workspace is archived</AlertTitle>
            <AlertDescription>
              Member management is disabled while this workspace is archived.{" "}
              {workspace?.actions.includes("workspace.setup") ? (
                <Link
                  to="/$workspaceSlug/settings"
                  params={{ workspaceSlug }}
                  className="font-medium underline underline-offset-4"
                >
                  Restore it in Settings
                </Link>
              ) : (
                "A workspace admin can restore it in Settings."
              )}
            </AlertDescription>
          </Alert>
        ) : workspaces.isSuccess && !canManageMembers ? (
          <ErrorAlert message="You do not have permission to manage this workspace." />
        ) : null}

        {error ? (
          <div className="mb-6">
            {isAdminUserNotFound ? (
              <Alert variant="destructive">
                <AlertTitle>User not found</AlertTitle>
                <AlertDescription>
                  <span>{error.message}. </span>
                  <Link
                    to="/admin/users"
                    className="font-medium underline underline-offset-4"
                  >
                    Create a local account in Admin → Users
                  </Link>
                  <span> first, then add them to this workspace.</span>
                </AlertDescription>
              </Alert>
            ) : isUserNotFound ? (
              <Alert variant="destructive">
                <AlertTitle>User not found</AlertTitle>
                <AlertDescription>
                  No Concord account exists for that email address yet. Ask a
                  system administrator to create an account for them, or have
                  them sign in with single sign-on first, then add them to this
                  workspace.
                </AlertDescription>
              </Alert>
            ) : (
              <ErrorAlert message={error.message} />
            )}
          </div>
        ) : null}

        {canManageMembers ? (
          <div className="space-y-8">
            {/* Add Member Panel */}
            <section
              aria-labelledby="add-member-heading"
              className="rounded-lg border border-border bg-card p-5"
            >
              <div className="mb-4 flex items-center gap-2">
                <UserPlusIcon className="size-4 text-muted-foreground" />
                <h2
                  id="add-member-heading"
                  className="text-[0.9375rem] font-semibold tracking-tight text-foreground"
                >
                  Add member
                </h2>
              </div>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  add.mutate(
                    {
                      workspaceId,
                      data: {
                        email: String(data.get("email")),
                        role: String(data.get("role")) as WorkspaceRole,
                      },
                    },
                    {
                      onSuccess: () => {
                        form.reset();
                        setInviteRole("viewer");
                      },
                    },
                  );
                }}
              >
                <div className="grid grid-cols-1 items-end gap-3.5 md:grid-cols-[minmax(0,1fr)_220px_auto]">
                  <Field>
                    <FieldLabel
                      htmlFor="member-email"
                      className="text-xs text-muted-foreground"
                    >
                      Email
                    </FieldLabel>
                    <Input
                      id="member-email"
                      name="email"
                      type="email"
                      placeholder="teammate@company.com"
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel
                      htmlFor="member-role"
                      className="text-xs text-muted-foreground"
                    >
                      Role
                    </FieldLabel>
                    <NativeSelect
                      id="member-role"
                      name="role"
                      value={inviteRole}
                      onChange={(e) =>
                        setInviteRole(e.target.value as WorkspaceRole)
                      }
                      className="w-full"
                    >
                      <RoleOptions />
                    </NativeSelect>
                  </Field>
                  <Button type="submit" disabled={add.isPending}>
                    {add.isPending ? "Adding..." : "Add member"}
                  </Button>
                </div>
                <p className="mt-2.5 text-xs text-muted-foreground">
                  {roleSummaryByValue[inviteRole]}
                </p>
              </form>
            </section>

            {/* Roster Section */}
            <section aria-labelledby="roster-heading" className="space-y-3.5">
              <h2
                id="roster-heading"
                className="text-[0.9375rem] font-semibold tracking-tight text-foreground"
              >
                Workspace roster
              </h2>
              {memberList.length > 1 ? (
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="relative w-full sm:max-w-xs">
                    <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter by name or email..."
                      aria-label="Filter members"
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setRoleFilter("all")}
                      className={`inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium transition-colors ${
                        roleFilter === "all"
                          ? "bg-foreground text-background"
                          : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
                      }`}
                    >
                      All ({memberList.length})
                    </button>
                    {roleOptions.map((role) => {
                      const count = memberList.filter(
                        (m) => m.role === role.value,
                      ).length;
                      if (count === 0) return null;
                      const active = roleFilter === role.value;
                      return (
                        <button
                          key={role.value}
                          type="button"
                          onClick={() =>
                            setRoleFilter(active ? "all" : role.value)
                          }
                          className={`inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium transition-colors ${
                            active
                              ? "bg-foreground text-background"
                              : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
                          }`}
                        >
                          {role.label} ({count})
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="member-list overflow-hidden rounded-lg border border-border bg-card">
                {/* Column Header */}
                <div
                  className={`hidden items-center gap-4 border-b border-border/80 bg-muted/25 px-5 py-2.5 text-xs font-medium text-muted-foreground md:grid ${memberGridColumns}`}
                >
                  <span>Member</span>
                  <span>Role</span>
                  <span className="text-right">Action</span>
                </div>

                {members.isPending ? (
                  <div className="flex flex-col gap-3 p-5">
                    <Skeleton className="h-12 w-full rounded-md" />
                    <Skeleton className="h-12 w-full rounded-md" />
                  </div>
                ) : filteredMembers.length === 0 ? (
                  <div className="px-5 py-10 text-center text-sm text-muted-foreground">
                    {memberList.length === 0
                      ? "No members in this workspace yet."
                      : "No members match your filter."}
                  </div>
                ) : (
                  <div className="divide-y divide-border/80">
                    {filteredMembers.map((member) => {
                      const isSelf = member.id === currentUserId;
                      const isLastAdmin =
                        member.role === "admin" && adminCount <= 1;
                      const showImpersonate =
                        canImpersonate && !isSelf && !member.isAdministrator;
                      return (
                        <article
                          key={member.id}
                          className={`grid grid-cols-1 items-center gap-3.5 px-5 py-3.5 md:gap-4 ${memberGridColumns}`}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <Avatar className="size-8 shrink-0">
                              {member.avatarUrl ? (
                                <AvatarImage
                                  src={member.avatarUrl}
                                  alt={member.name}
                                />
                              ) : null}
                              <AvatarFallback className="bg-muted text-xs font-medium text-foreground">
                                {initialsFor(member.name, member.email)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="truncate text-sm font-medium text-foreground">
                                  {member.name}
                                </h3>
                                {isSelf ? (
                                  <span className="rounded-full border border-border bg-muted/60 px-2 py-0.25 text-[0.68rem] font-medium text-muted-foreground">
                                    You
                                  </span>
                                ) : null}
                              </div>
                              <p className="truncate text-xs text-muted-foreground">
                                {member.email}
                              </p>
                            </div>
                          </div>

                          <div className="min-w-0">
                            <label
                              htmlFor={`role-${member.id}`}
                              className="sr-only"
                            >
                              Role for {member.email}
                            </label>
                            <NativeSelect
                              id={`role-${member.id}`}
                              aria-label={`Role for ${member.email}`}
                              value={member.role}
                              disabled={changeRole.isPending || isLastAdmin}
                              title={
                                isLastAdmin
                                  ? "Workspaces must retain at least one admin"
                                  : undefined
                              }
                              onChange={(event) =>
                                submitChangeRole({
                                  userId: member.id,
                                  role: event.target.value as WorkspaceRole,
                                })
                              }
                              className="w-full"
                            >
                              <RoleOptions />
                            </NativeSelect>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 md:justify-end">
                            {showImpersonate ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setImpersonateTarget(member)}
                              >
                                <UserCheckIcon className="size-3.5" />
                                Impersonate
                              </Button>
                            ) : null}
                            <Button
                              size="sm"
                              variant="ghost-destructive"
                              disabled={remove.isPending || isLastAdmin}
                              title={
                                isLastAdmin
                                  ? "Workspaces must retain at least one admin"
                                  : isSelf
                                    ? "Leave this workspace"
                                    : `Remove ${member.name}`
                              }
                              onClick={() => {
                                remove.reset();
                                setPendingRemoveMember({
                                  id: member.id,
                                  name: member.name,
                                  email: member.email,
                                  isSelf,
                                });
                              }}
                            >
                              <Trash2Icon className="size-3.5" />
                              Remove
                            </Button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          </div>
        ) : null}

        <ConfirmDialog
          open={pendingRemoveMember !== null}
          onOpenChange={(open) => {
            if (!open) {
              remove.reset();
              setPendingRemoveMember(null);
            }
          }}
          title={
            pendingRemoveMember?.isSelf
              ? `Remove yourself from ${workspace?.name ?? "this workspace"}?`
              : "Remove workspace member?"
          }
          description={
            pendingRemoveMember
              ? pendingRemoveMember.isSelf
                ? "You will immediately lose access to this workspace and its repositories, stories, and threads unless another workspace admin adds you back."
                : `${pendingRemoveMember.name} (${pendingRemoveMember.email}) will immediately lose access to this workspace.`
              : ""
          }
          confirmLabel={
            pendingRemoveMember?.isSelf ? "Remove myself" : "Remove member"
          }
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => {
            if (pendingRemoveMember) {
              remove.mutate({
                workspaceId,
                memberId: pendingRemoveMember.id,
              });
            }
          }}
        />
      </section>
      <ImpersonateUserDialog
        user={impersonateTarget}
        onOpenChange={(open) => {
          if (!open) setImpersonateTarget(null);
        }}
      />
    </WorkspaceShell>
  );
}
