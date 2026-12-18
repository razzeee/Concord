import * as concord from "@/api/generated/concord";
import { useEffect, useMemo, useState } from "react";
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
import type {
  ImpersonationActor,
  WorkspaceRole,
  WorkspaceAction,
} from "@concord/contracts";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { RichCombobox } from "@/components/rich-combobox";
import { ImpersonateUserDialog } from "@/components/impersonate-user-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import {
  Field,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Checkbox } from "@/components/ui/checkbox";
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

const rights: Record<WorkspaceAction, string> = {
  "workspace.view": "Read workspace",
  "workspace.setup": "Manage settings",
  "members.manage": "Manage members",
  "repositories.manage": "Manage repositories",
  "product.use": "Edit product",
  "design.use": "Use design",
  "delivery.use": "Use delivery",
  "engineering.use": "Use engineering",
  "reviews.manage": "Manage reviews",
  "schedules.manage": "Manage schedules",
};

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
      summary: "Read workspace documents, the code index, and activity.",
    },
  ];

const roleSummaryByValue: Record<WorkspaceRole, string> = Object.fromEntries(
  roleOptions.map((r) => [r.value, r.summary]),
) as Record<WorkspaceRole, string>;

function RoleChoices({
  legend,
  roles,
  onChange,
  disabled,
  lastAdmin = false,
}: {
  legend: string;
  roles: WorkspaceRole[];
  onChange: (roles: WorkspaceRole[]) => void;
  disabled?: boolean;
  lastAdmin?: boolean;
}) {
  return (
    <FieldSet
      disabled={disabled}
      className="min-w-0 flex-row flex-wrap gap-x-4 gap-y-2"
    >
      <FieldLegend variant="label">{legend}</FieldLegend>
      {roleOptions.map(({ value, label }) => {
        const checked = roles.includes(value);
        return (
          <FieldLabel key={value} className="font-normal">
            <Checkbox
              checked={checked}
              disabled={
                disabled ||
                (checked && roles.length === 1) ||
                (lastAdmin && value === "admin")
              }
              onCheckedChange={(selected) =>
                onChange(
                  selected
                    ? [...roles, value]
                    : roles.filter((role) => role !== value),
                )
              }
            />
            {label}
          </FieldLabel>
        );
      })}
      {lastAdmin && (
        <p className="w-full text-xs text-muted-foreground">
          Assign another admin before removing this role.
        </p>
      )}
    </FieldSet>
  );
}

function initialsFor(name: string): string {
  const source = name.trim() || "Member";
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

export function MembersPage({ workspaceId }: { workspaceId: string }) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const client = useQueryClient();
  const navigate = useNavigate();
  const session = concord.useGetApiSession(sessionOptions);
  const workspaces = concord.useGetApiWorkspaces({
    query: { refetchInterval: 15_000 },
  });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const isArchived = Boolean(workspace?.archivedAt);
  const canManageMembers =
    !isArchived && (workspace?.actions.includes("members.manage") ?? false);
  const members = concord.useGetApiWorkspacesWorkspaceIdMembers(workspaceId, {
    query: {
      enabled: canManageMembers,
      refetchInterval: 15_000,
    },
  });

  const [inviteRoles, setInviteRoles] = useState<WorkspaceRole[]>(["viewer"]);
  const [query, setQuery] = useState<string | null>(null);
  const {
    mutate: searchAccounts,
    data: accounts,
    error: searchError,
    variables,
  } = concord.usePostApiWorkspacesWorkspaceIdMemberOptions({
    mutation: { gcTime: 0 },
  });
  const [selected, setSelected] = useState<
    NonNullable<typeof accounts>[number] | null
  >(null);
  useEffect(() => {
    if (query === null || !canManageMembers) return;
    const timer = setTimeout(
      () => {
        searchAccounts({ workspaceId, data: { query } });
      },
      query ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [canManageMembers, query, searchAccounts, workspaceId]);
  const results =
    variables?.workspaceId === workspaceId && variables.data.query === query
      ? accounts
      : undefined;
  const choices = selected
    ? [selected, ...(results ?? []).filter((item) => item.id !== selected.id)]
    : (results ?? []);
  const [searchQuery, setSearchQuery] = useState("");
  const rosterEmail = searchQuery.trim().includes("@")
    ? searchQuery.trim()
    : "";
  const {
    mutate: searchRoster,
    data: rosterMatches,
    variables: rosterRequest,
    error: rosterError,
  } = concord.usePostApiWorkspacesWorkspaceIdMemberOptions({
    mutation: { gcTime: 0 },
  });
  useEffect(() => {
    if (!canManageMembers || !rosterEmail) return;
    const timer = setTimeout(
      () =>
        searchRoster({
          workspaceId,
          data: { query: rosterEmail, roster: true },
        }),
      250,
    );
    return () => clearTimeout(timer);
  }, [canManageMembers, rosterEmail, searchRoster, workspaceId]);
  const rosterMatchId =
    rosterEmail &&
    rosterRequest?.workspaceId === workspaceId &&
    rosterRequest.data.query === rosterEmail
      ? rosterMatches?.[0]?.id
      : undefined;
  const [roleFilter, setRoleFilter] = useState<
    WorkspaceRole | "all" | "inherited"
  >("all");
  const [impersonateTarget, setImpersonateTarget] = useState<Pick<
    ImpersonationActor,
    "id" | "name"
  > | null>(null);
  const canImpersonate =
    Boolean(session.data?.user.isAdministrator) && !session.data?.impersonation;
  const memberGridColumns = canImpersonate
    ? "@2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] @4xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_210px]"
    : "@2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_100px]";

  const refreshMembers = () =>
    Promise.all([
      client.invalidateQueries({
        queryKey:
          concord.getGetApiWorkspacesWorkspaceIdMembersQueryKey(workspaceId),
      }),
      client.invalidateQueries({
        queryKey:
          concord.getGetApiWorkspacesWorkspaceIdMemberIdentitiesQueryKey(
            workspaceId,
          ),
      }),
    ]);
  const refreshAccess = () =>
    Promise.all([refreshMembers(), workspaces.refetch()]);

  const add = concord.usePostApiWorkspacesWorkspaceIdMembers({
    mutation: {
      onSuccess: async (member) => {
        toast({ title: `Added ${member.name}` });
        await refreshAccess();
      },
    },
  });
  const invite = concord.usePostApiWorkspacesWorkspaceIdInvitations({
    mutation: {
      onSuccess: () => {
        setSelected((account) => account && { ...account, pending: true });
        toast({
          title: "Invitation sent in Concord",
        });
      },
    },
  });
  const revoke = concord.usePostApiWorkspacesWorkspaceIdInvitationsRevoke({
    mutation: {
      onSuccess: () => {
        setSelected((account) => account && { ...account, pending: false });
        toast({ title: "Invitation revoked" });
      },
    },
  });
  const sending = invite.isPending || revoke.isPending || add.isPending;

  const changeRole = concord.usePatchApiWorkspacesWorkspaceIdMembersMemberId({
    mutation: {
      onError: refreshMembers,
      onSuccess: async (_member, input) => {
        toast({ title: "Member roles updated" });
        const [, refreshed] = await refreshAccess();
        if (
          input.memberId === session.data?.user.id &&
          (!refreshed.isSuccess ||
            !refreshed.data
              .find((item) => item.id === workspaceId)
              ?.actions.includes("members.manage"))
        ) {
          await navigate({
            to: "/$workspaceSlug",
            params: { workspaceSlug },
          });
        }
      },
    },
  });
  const [pendingRemoveMember, setPendingRemoveMember] = useState<{
    id: string;
    name: string;
    isSelf: boolean;
    inherited: boolean;
  } | null>(null);

  const remove = concord.useDeleteApiWorkspacesWorkspaceIdMembersMemberId({
    mutation: {
      onSuccess: async (_result, { memberId }) => {
        setPendingRemoveMember(null);
        toast({
          title: pendingRemoveMember?.inherited
            ? "Direct assignment removed"
            : "Member removed",
        });
        await refreshAccess();
        if (
          memberId === session.data?.user.id &&
          !pendingRemoveMember?.inherited
        )
          await navigate({ to: "/" });
      },
    },
  });

  const memberList = members.data ?? [];
  const managerCount = memberList.filter(
    (m) => m.actions?.includes("members.manage") ?? m.roles.includes("admin"),
  ).length;
  const currentUserId = session.data?.user.id;

  const filters = [
    { value: "all", label: "All", count: memberList.length },
    ...roleOptions.map(({ value, label }) => ({
      value,
      label,
      count: memberList.filter(
        (m) => !m.inheritedOnly && m.roles.includes(value),
      ).length,
    })),
    {
      value: "inherited",
      label: "Inherited only",
      count: memberList.filter((m) => m.inheritedOnly).length,
    },
  ] as const;
  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memberList.filter((member) => {
      if (roleFilter === "inherited") {
        if (!member.inheritedOnly) return false;
      } else if (
        roleFilter !== "all" &&
        (member.inheritedOnly || !member.roles.includes(roleFilter))
      )
        return false;
      if (!q) return true;
      return (
        member.id === rosterMatchId || member.name.toLowerCase().includes(q)
      );
    });
  }, [memberList, searchQuery, roleFilter, rosterMatchId]);

  const error =
    members.error ??
    (rosterRequest?.data.query === rosterEmail ? rosterError : null) ??
    invite.error ??
    revoke.error ??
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
        <header className="flex flex-col gap-4 pb-7 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className={pageTitle}>Members</h1>
            <p className="mt-1.5 max-w-[66ch] text-sm leading-6 text-muted-foreground">
              {workspace?.organizationName
                ? `Members of ${workspace.organizationName} inherit access. Direct assignments add workspace roles.`
                : "Each member needs at least one role. Role changes take effect immediately."}
            </p>
          </div>
          {canManageMembers && members.isSuccess ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs sm:pt-1">
              <Badge variant="count">
                <UsersIcon />
                {memberList.length}{" "}
                {memberList.length === 1 ? "member" : "members"}
              </Badge>
              <Badge
                variant="count"
                className="font-normal text-muted-foreground"
              >
                <ShieldIcon />
                Can manage members: {managerCount}
              </Badge>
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
          <div className="flex flex-col gap-8">
            <section
              aria-labelledby="add-member-heading"
              className="rounded-lg border border-border bg-card p-5"
            >
              <div className="mb-4 flex items-center gap-2">
                <UserPlusIcon className="size-4 text-muted-foreground" />
                <h2
                  id="add-member-heading"
                  className="text-body font-semibold tracking-tight text-foreground"
                >
                  Add member
                </h2>
              </div>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!selected || sending) return;
                  const account = {
                    userId: selected.id,
                  };
                  const action = (
                    event.nativeEvent as SubmitEvent
                  ).submitter?.getAttribute("value");
                  add.reset();
                  invite.reset();
                  revoke.reset();
                  if (action === "revoke") {
                    revoke.mutate({ workspaceId, data: account });
                    return;
                  }
                  if (action === "invite") {
                    invite.mutate({
                      workspaceId,
                      data: { ...account, roles: inviteRoles },
                    });
                    return;
                  }
                  if (action !== "add") return;
                  add.mutate(
                    {
                      workspaceId,
                      data: {
                        ...account,
                        roles: inviteRoles,
                      },
                    },
                    {
                      onSuccess: () => {
                        setSelected(null);
                        setInviteRoles(["viewer"]);
                      },
                    },
                  );
                }}
              >
                <div className="flex flex-col gap-4">
                  <Field>
                    <FieldLabel htmlFor="member-account">Account</FieldLabel>
                    <RichCombobox
                      id="member-account"
                      aria-label="Account"
                      popupLabel="Concord accounts"
                      className="w-full"
                      placeholder="Select a Concord account"
                      searchLabel="Search accounts"
                      searchPlaceholder={
                        session.data?.user.isAdministrator
                          ? "Search by name or email"
                          : "Find a teammate or enter a full email"
                      }
                      clearLabel="Clear selection"
                      emptyText={
                        searchError
                          ? "Could not load accounts."
                          : !results
                            ? "Searching…"
                            : "No matching accounts."
                      }
                      disabled={sending}
                      value={selected?.id ?? ""}
                      onSearch={setQuery}
                      onValueChange={(id) => {
                        add.reset();
                        invite.reset();
                        revoke.reset();
                        setSelected(
                          choices.find((item) => item.id === id) ?? null,
                        );
                      }}
                      options={choices.map((item) => ({
                        value: item.id,
                        label: item.name,
                        ...(query &&
                        results?.some((result) => result.id === item.id)
                          ? { keywords: query }
                          : {}),
                        ...(item.pending && { badge: "Invited" }),
                      }))}
                    />
                  </Field>
                  <RoleChoices
                    legend="Roles"
                    roles={inviteRoles}
                    disabled={sending}
                    onChange={setInviteRoles}
                  />
                  <p
                    className="-mt-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    {inviteRoles
                      .map((role) => roleSummaryByValue[role])
                      .join(" ")}
                  </p>
                  <div className="flex flex-wrap items-center gap-3 border-t pt-4">
                    <p className="min-w-0 flex-[1_1_18rem] text-sm text-muted-foreground">
                      {selected?.pending
                        ? "This account has a pending invitation."
                        : "Invitations appear on the Workspaces page for seven days."}{" "}
                      Add member grants access immediately.
                    </p>
                    {selected?.pending ? (
                      <Button
                        type="submit"
                        value="revoke"
                        variant="outline"
                        disabled={sending}
                      >
                        {revoke.isPending ? "Revoking…" : "Revoke invitation"}
                      </Button>
                    ) : (
                      <Button
                        type="submit"
                        value="invite"
                        disabled={!selected || sending}
                      >
                        {invite.isPending ? "Inviting…" : "Invite member"}
                      </Button>
                    )}
                    <Button
                      type="submit"
                      value="add"
                      variant="outline"
                      disabled={!selected || sending}
                    >
                      {add.isPending ? "Adding…" : "Add member"}
                    </Button>
                  </div>
                </div>
              </form>
            </section>

            <section
              aria-labelledby="roster-heading"
              className="flex flex-col gap-3.5"
            >
              <h2
                id="roster-heading"
                className="text-body font-semibold tracking-tight text-foreground"
              >
                Workspace roster
              </h2>
              {memberList.length > 1 || searchQuery || roleFilter !== "all" ? (
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <InputGroup className="min-w-0 grow basis-60 sm:max-w-xs">
                    <InputGroupAddon>
                      <SearchIcon />
                    </InputGroupAddon>
                    <InputGroupInput
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter by name or exact email"
                      aria-label="Filter members"
                      type="search"
                    />
                  </InputGroup>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {filters.map((role) => {
                      const active = roleFilter === role.value;
                      if (!role.count && !active && role.value !== "all")
                        return null;
                      return (
                        <Button
                          key={role.value}
                          type="button"
                          onClick={() =>
                            setRoleFilter(active ? "all" : role.value)
                          }
                          variant="filter"
                          aria-pressed={active}
                        >
                          {role.label} ({role.count})
                        </Button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="@container overflow-hidden rounded-lg border border-border bg-card">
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
                        !workspace?.organizationName &&
                        member.roles.includes("admin") &&
                        managerCount <= 1;
                      const showImpersonate =
                        canImpersonate && !isSelf && !member.isAdministrator;
                      return (
                        <article
                          key={member.id}
                          className={`grid grid-cols-1 items-start gap-4 p-5 ${memberGridColumns}`}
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
                                {initialsFor(member.name)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="truncate text-sm font-medium text-foreground">
                                  {member.name}
                                </h3>
                                {isSelf ? (
                                  <span className="rounded-full border border-border bg-muted/60 px-2 py-0.25 text-2xs font-medium text-muted-foreground">
                                    You
                                  </span>
                                ) : null}
                              </div>
                              {member.actions && (
                                <p className="mt-1 text-sm font-medium">
                                  {member.organizationRole
                                    ? `Inherited access: ${member.organizationRole[0]!.toUpperCase()}${member.organizationRole.slice(1)}`
                                    : "Outside collaborator"}
                                </p>
                              )}
                              {member.actions ? (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {member.actions
                                    .map((action) => rights[action])
                                    .join(", ")}
                                </p>
                              ) : null}
                            </div>
                          </div>

                          <div className="min-w-0">
                            {member.inheritedOnly && (
                              <span className="text-sm text-muted-foreground">
                                No direct assignment
                              </span>
                            )}
                            {!member.inheritedOnly ? (
                              <RoleChoices
                                legend={
                                  member.actions
                                    ? "Direct assignment"
                                    : `Roles for ${member.name}`
                                }
                                roles={member.roles}
                                disabled={changeRole.isPending}
                                lastAdmin={isLastAdmin}
                                onChange={(roles) =>
                                  changeRole.mutate({
                                    workspaceId,
                                    memberId: member.id,
                                    data: {
                                      roles,
                                      expectedRoles: member.roles,
                                    },
                                  })
                                }
                              />
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 empty:hidden @2xl:flex-col @2xl:items-end @4xl:flex-row @4xl:justify-end">
                            {showImpersonate ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setImpersonateTarget(member)}
                              >
                                <UserCheckIcon data-icon="inline-start" />
                                Impersonate
                              </Button>
                            ) : null}
                            {!member.inheritedOnly ? (
                              <Button
                                size="sm"
                                variant="ghost-destructive"
                                disabled={remove.isPending || isLastAdmin}
                                title={
                                  isLastAdmin
                                    ? "Workspaces must retain at least one admin"
                                    : member.organizationRole
                                      ? `Remove direct assignment for ${member.name}`
                                      : isSelf
                                        ? "Leave this workspace"
                                        : `Remove ${member.name}`
                                }
                                onClick={() => {
                                  remove.reset();
                                  setPendingRemoveMember({
                                    id: member.id,
                                    name: member.name,
                                    isSelf,
                                    inherited: Boolean(member.organizationRole),
                                  });
                                }}
                              >
                                <Trash2Icon data-icon="inline-start" />
                                {member.organizationRole
                                  ? "Remove roles"
                                  : "Remove"}
                              </Button>
                            ) : null}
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
            pendingRemoveMember?.inherited
              ? "Remove direct assignment?"
              : pendingRemoveMember?.isSelf
                ? `Remove yourself from ${workspace?.name ?? "this workspace"}?`
                : "Remove workspace member?"
          }
          description={
            pendingRemoveMember
              ? pendingRemoveMember.inherited
                ? `${pendingRemoveMember.name} will keep inherited access through ${workspace?.organizationName}.`
                : pendingRemoveMember.isSelf
                  ? "You will immediately lose access to this workspace and its repositories, stories, and threads unless another workspace admin adds you back."
                  : `${pendingRemoveMember.name} will immediately lose access to this workspace.`
              : ""
          }
          confirmLabel={
            pendingRemoveMember?.inherited
              ? "Remove roles"
              : pendingRemoveMember?.isSelf
                ? "Remove myself"
                : "Remove member"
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
