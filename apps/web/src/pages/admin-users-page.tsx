import * as werkli from "@/api/generated/werkli";
import { useRegistrationHandle } from "@/registration-handle";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { AdminUser, AdminUserOidcIdentity } from "@werkli/contracts";
import {
  KeyRoundIcon,
  BanIcon,
  Link2Icon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  ShieldIcon,
  ShieldOffIcon,
  UnlinkIcon,
  UserCheckIcon,
  UserXIcon,
  EllipsisIcon,
  CirclePauseIcon,
  LogOutIcon,
} from "lucide-react";
import { AdminNav } from "@/components/admin-nav";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ImpersonateUserDialog } from "@/components/impersonate-user-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { RelativeTime } from "@/components/relative-time";
import {
  ErrorAlert,
  pagePad,
  pageTitle,
  sessionOptions,
  useDocumentTitle,
} from "@/lib/page-primitives";

function initialsFor(name: string, email: string): string {
  const source = name.trim() || email;
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

type RoleFilter = "all" | "admin" | "oidc" | "deactivated" | "suspended";

const directoryGrid =
  "md:grid md:grid-cols-[minmax(0,1fr)_6rem_7rem_8rem_8rem] md:items-center md:gap-3";

function EditUserDialog({
  target,
  onClose,
  onSaved,
}: {
  target: AdminUser | null;
  onClose: () => void;
  onSaved: (updated: AdminUser) => Promise<unknown>;
}) {
  const [name, setName] = useState(target?.name ?? "");
  const [email, setEmail] = useState(target?.email ?? "");

  const updateUser = werkli.usePatchApiAdminUsersUserId({
    mutation: {
      onSuccess: async (updated) => {
        toast({ title: `Updated ${updated.name}` });
        onClose();
        await onSaved(updated);
      },
    },
  });

  const changed = Boolean(
    target &&
    (name.trim() !== target.name ||
      email.trim().toLowerCase() !== target.email.toLowerCase()),
  );

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          updateUser.reset();
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit user</DialogTitle>
          <DialogDescription>
            Update the display name or email address for this Werkli account.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!target || !changed) return;
            updateUser.mutate({
              userId: target.id,
              data: {
                name: name.trim(),
                email: email.trim(),
              },
            });
          }}
        >
          {updateUser.error ? (
            <Alert variant="destructive">
              <AlertTitle>Could not update user</AlertTitle>
              <AlertDescription>{updateUser.error.message}</AlertDescription>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor="edit-user-name">Name</FieldLabel>
            <Input
              id="edit-user-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={120}
              required
              autoFocus
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="edit-user-email">Email</FieldLabel>
            <Input
              id="edit-user-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              maxLength={320}
              required
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!changed || updateUser.isPending}>
              {updateUser.isPending ? "Saving..." : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SuspensionDialog({
  target,
  onClose,
  onUpdated,
}: {
  target: AdminUser;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const action = target.suspended ? "Restore" : "Suspend";
  const change = werkli.usePatchApiAdminUsersUserId({
    mutation: {
      onSuccess: async (updated) => {
        onClose();
        toast({
          title: `${updated.suspended ? "Suspended" : "Restored"} ${updated.name}`,
        });
        await onUpdated();
      },
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="break-words pe-6">
            {action} {target.name}?
          </DialogTitle>
          <DialogDescription className="break-all">
            {target.email}
          </DialogDescription>
        </DialogHeader>
        <ul className="grid gap-3 text-sm leading-5 [&_li]:flex [&_li]:gap-3 [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
          <li>
            {target.suspended ? <UserCheckIcon /> : <LogOutIcon />}
            {target.suspended
              ? "They can sign in again with their current permissions."
              : "They’ll be signed out on all devices and can’t sign back in."}
          </li>
          <li>
            <KeyRoundIcon />
            {target.suspended
              ? "They must reconnect personal Git accounts and get new tokens and command grants."
              : "Werkli disconnects personal Git accounts and revokes tokens and command grants."}
          </li>
          <li>
            <CirclePauseIcon />
            {target.suspended
              ? "Schedules stay paused. Cancelled work won’t restart."
              : "Schedules pause and pending work stops."}
          </li>
        </ul>
        <Field>
          <FieldLabel htmlFor="suspension-reason">Reason</FieldLabel>
          <Textarea
            id="suspension-reason"
            aria-describedby="reason-help"
            className="max-h-36"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            required
          />
          <p id="reason-help" className="text-xs text-muted-foreground">
            The audit log records this reason. Leave out private details.
          </p>
        </Field>
        {change.error ? <ErrorAlert message={change.error.message} /> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant={target.suspended ? "default" : "destructive"}
            disabled={!reason.trim() || change.isPending}
            onClick={() =>
              change.mutate({
                userId: target.id,
                data: {
                  suspension: {
                    suspended: !target.suspended,
                    reason: reason.trim(),
                  },
                },
              })
            }
          >
            {action} user
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeactivateUserDialog({
  target,
  onClose,
  onConfirmed,
  isPending,
  error,
}: {
  target: AdminUser | null;
  onClose: () => void;
  onConfirmed: (target: AdminUser) => void;
  isPending: boolean;
  error: Error | null;
}) {
  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Deactivate {target?.name ?? "user"}?</DialogTitle>
          <DialogDescription>
            {target
              ? `${target.name} (${target.email}) will be signed out immediately and blocked from signing in with a password or SSO until reactivated.`
              : null}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Could not deactivate user</AlertTitle>
            <AlertDescription>{error.message}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isPending || !target}
            onClick={() => {
              if (target) onConfirmed(target);
            }}
          >
            {isPending ? "Deactivating..." : "Deactivate user"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreateUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => Promise<unknown>;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isAdministrator, setIsAdministrator] = useState(false);
  const choice = useRegistrationHandle(() => createUser.reset(), open);

  const createUser = werkli.usePostApiAdminUsers({
    mutation: {
      onSuccess: async (created) => {
        toast({ title: `Created account for ${created.email}` });
        setName("");
        setEmail("");
        setPassword("");
        setIsAdministrator(false);
        choice.reset();
        onOpenChange(false);
        await onCreated();
      },
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) createUser.reset();
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New local user</DialogTitle>
          <DialogDescription>
            Create a local Werkli account. You can add them to workspaces from
            each workspace&apos;s Members page.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!choice.ready) return;
            createUser.mutate({
              data: {
                name,
                email,
                password,
                isAdministrator,
                handle: choice.handle,
              },
            });
          }}
        >
          {createUser.error ? (
            <Alert variant="destructive">
              <AlertTitle>Could not create user</AlertTitle>
              <AlertDescription>{createUser.error.message}</AlertDescription>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor="new-user-name">Name</FieldLabel>
            <Input
              id="new-user-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Ada Lovelace"
              required
              autoFocus
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="new-user-email">Email</FieldLabel>
            <Input
              id="new-user-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="ada@company.com"
              required
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="new-user-password">
              Initial password
            </FieldLabel>
            <Input
              id="new-user-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 12 characters"
              minLength={12}
              maxLength={256}
              autoComplete="new-password"
              required
            />
          </Field>
          <fieldset disabled={createUser.isPending}>{choice.field}</fieldset>
          <label className="flex cursor-pointer items-center gap-2.5 text-sm">
            <Checkbox
              checked={isAdministrator}
              onCheckedChange={(checked) =>
                setIsAdministrator(Boolean(checked))
              }
            />
            <span>Grant administrator access</span>
          </label>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={createUser.isPending || !choice.ready}
            >
              {createUser.isPending ? "Creating..." : "Create user"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ResetPasswordDialog({
  target,
  onClose,
  onReset,
}: {
  target: AdminUser | null;
  onClose: () => void;
  onReset: () => Promise<unknown>;
}) {
  const [password, setPassword] = useState("");
  const resetPassword = werkli.usePatchApiAdminUsersUserId({
    mutation: {
      onSuccess: async (updated) => {
        toast({ title: `Password reset for ${updated.email}` });
        setPassword("");
        onClose();
        await onReset();
      },
    },
  });

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setPassword("");
          resetPassword.reset();
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reset password</DialogTitle>
          <DialogDescription>
            {target
              ? `Set a new local password for ${target.name} (${target.email}). Existing sessions for this account will be signed out.`
              : null}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!target) return;
            resetPassword.mutate({ userId: target.id, data: { password } });
          }}
        >
          {resetPassword.error ? (
            <Alert variant="destructive">
              <AlertTitle>Could not reset password</AlertTitle>
              <AlertDescription>{resetPassword.error.message}</AlertDescription>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor="reset-user-password">New password</FieldLabel>
            <Input
              id="reset-user-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 12 characters"
              minLength={12}
              maxLength={256}
              autoComplete="new-password"
              required
              autoFocus
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={resetPassword.isPending}>
              {resetPassword.isPending ? "Resetting..." : "Reset password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LinkOidcDialog({
  target,
  defaultIssuer,
  onClose,
  onLinked,
}: {
  target: AdminUser | null;
  defaultIssuer: string;
  onClose: () => void;
  onLinked: () => Promise<unknown>;
}) {
  const [issuer, setIssuer] = useState(defaultIssuer);
  const [subject, setSubject] = useState("");

  const linkOidc = werkli.usePostApiAdminUsersUserIdOidcIdentities({
    mutation: {
      onSuccess: async () => {
        toast({ title: "OIDC identity linked" });
        setSubject("");
        onClose();
        await onLinked();
      },
    },
  });

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setSubject("");
          linkOidc.reset();
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Link OIDC identity</DialogTitle>
          <DialogDescription>
            {target
              ? `Link an OpenID Connect issuer and client-specific subject to ${target.name} (${target.email}). Email matches never auto-link.`
              : null}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!target) return;
            linkOidc.mutate({ userId: target.id, data: { issuer, subject } });
          }}
        >
          {linkOidc.error ? (
            <Alert variant="destructive">
              <AlertTitle>Could not link OIDC identity</AlertTitle>
              <AlertDescription>{linkOidc.error.message}</AlertDescription>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor="oidc-issuer">Issuer URL</FieldLabel>
            <Input
              id="oidc-issuer"
              type="url"
              value={issuer}
              onChange={(event) => setIssuer(event.target.value)}
              placeholder="https://identity.example.org"
              required
              autoFocus={!issuer}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="oidc-subject">Subject (sub)</FieldLabel>
            <Input
              id="oidc-subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="provider-subject"
              required
              autoFocus={Boolean(issuer)}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={linkOidc.isPending}>
              {linkOidc.isPending ? "Linking..." : "Link identity"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AdminUsersPage() {
  useDocumentTitle("Users", "Admin");

  const client = useQueryClient();
  const session = werkli.useGetApiSession(sessionOptions);
  const currentUser = session.data?.user;
  const isAdministrator = currentUser?.isAdministrator ?? false;

  const usersQuery = werkli.useGetApiAdminUsers({
    query: { enabled: isAdministrator },
  });

  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<AdminUser | null>(null);
  const [suspensionTarget, setSuspensionTarget] = useState<AdminUser | null>(
    null,
  );
  const [deactivateTarget, setDeactivateTarget] = useState<AdminUser | null>(
    null,
  );
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [oidcTarget, setOidcTarget] = useState<AdminUser | null>(null);
  const [impersonateTarget, setImpersonateTarget] = useState<AdminUser | null>(
    null,
  );

  const refreshUsers = () =>
    client.invalidateQueries({
      queryKey: werkli.getGetApiAdminUsersQueryKey(),
    });

  const toggleDeactivated = werkli.usePatchApiAdminUsersUserId({
    mutation: {
      onSuccess: async (updated) => {
        setDeactivateTarget(null);
        toast({
          title: updated.deactivatedAt
            ? `Deactivated ${updated.name}`
            : `Reactivated ${updated.name}`,
        });
        await refreshUsers();
      },
    },
  });

  const toggleAdmin = werkli.usePatchApiAdminUsersUserId({
    mutation: {
      onSuccess: async (updated, input) => {
        toast({
          title: updated.isAdministrator
            ? `${updated.name} is now an administrator`
            : `Removed administrator access from ${updated.name}`,
        });
        await refreshUsers();
        if (input.userId === currentUser?.id) {
          await client.invalidateQueries({
            queryKey: werkli.getGetApiSessionQueryKey(),
          });
        }
      },
    },
  });

  const unlinkOidc = werkli.usePostApiAdminUsersUserIdOidcIdentitiesUnlink({
    mutation: {
      onSuccess: async () => {
        toast({ title: "OIDC identity unlinked" });
        await refreshUsers();
      },
    },
  });

  const userList = usersQuery.data?.users ?? [];
  const configuredOidcIssuer = usersQuery.data?.configuredOidcIssuer ?? null;
  const adminCount = userList.filter((user) => user.isAdministrator).length;
  const activeAdminCount = userList.filter(
    (user) => user.isAdministrator && !user.deactivatedAt,
  ).length;
  const suspendedCount = userList.filter((user) => user.suspended).length;
  const deactivatedCount = userList.filter(
    (user) => user.deactivatedAt && !user.suspended,
  ).length;
  const oidcLinkedCount = userList.filter(
    (user) => user.oidcIdentities.length > 0,
  ).length;
  const showOidcControls = Boolean(configuredOidcIssuer) || oidcLinkedCount > 0;
  const activeRoleFilter: RoleFilter =
    (!showOidcControls && roleFilter === "oidc") ||
    (suspendedCount === 0 && roleFilter === "suspended") ||
    (deactivatedCount === 0 && roleFilter === "deactivated")
      ? "all"
      : roleFilter;

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return userList.filter((user) => {
      if (activeRoleFilter === "admin" && !user.isAdministrator) return false;
      if (activeRoleFilter === "oidc" && user.oidcIdentities.length === 0)
        return false;
      if (activeRoleFilter === "suspended" && !user.suspended) return false;
      if (
        activeRoleFilter === "deactivated" &&
        (!user.deactivatedAt || user.suspended)
      )
        return false;
      if (!q) return true;
      return (
        user.name.toLowerCase().includes(q) ||
        user.email.toLowerCase().includes(q) ||
        user.oidcIdentities.some(
          (id) =>
            id.issuer.toLowerCase().includes(q) ||
            id.subject.toLowerCase().includes(q),
        )
      );
    });
  }, [userList, searchQuery, activeRoleFilter]);

  const [pendingUnlink, setPendingUnlink] = useState<{
    user: AdminUser;
    identity: AdminUserOidcIdentity;
  } | null>(null);

  const handleUnlinkOidc = (
    user: AdminUser,
    identity: AdminUserOidcIdentity,
  ) => {
    setPendingUnlink({ user, identity });
  };

  const pageError =
    usersQuery.error ??
    unlinkOidc.error ??
    toggleAdmin.error ??
    (!deactivateTarget ? toggleDeactivated.error : null);

  return (
    <main className={`mx-auto max-w-5xl ${pagePad}`}>
      <AdminNav showSystemSettings={isAdministrator} />

      <header className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 pb-6">
        <h1 className={pageTitle}>Users</h1>
        {isAdministrator ? (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <PlusIcon data-icon="inline-start" />
            New user
          </Button>
        ) : null}
        <p className="col-span-full text-sm text-muted-foreground">
          Manage SSO and automatic account creation in{" "}
          <Link
            to="/admin/auth"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Authentication
          </Link>
          .
        </p>
      </header>

      {session.isSuccess && !isAdministrator ? (
        <ErrorAlert message="Administrator access is required to manage users." />
      ) : null}

      {isAdministrator && pageError ? (
        <div className="mb-6">
          <ErrorAlert message={pageError.message} />
        </div>
      ) : null}

      {isAdministrator ? (
        <section
          aria-labelledby="users-directory-heading"
          className="flex flex-col gap-3.5"
        >
          <h2 id="users-directory-heading" className="sr-only">
            Local users
          </h2>

          {userList.length > 1 ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <InputGroup className="min-w-0 grow basis-60 sm:max-w-xs">
                <InputGroupAddon>
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={
                    showOidcControls
                      ? "Search by name, email, or OIDC"
                      : "Search by name or email"
                  }
                  aria-label="Filter users"
                />
              </InputGroup>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { value: "all", label: `All (${userList.length})` },
                    { value: "admin", label: `Admins (${adminCount})` },
                    ...(showOidcControls
                      ? [
                          {
                            value: "oidc" as const,
                            label: `OIDC linked (${oidcLinkedCount})`,
                          },
                        ]
                      : []),
                    ...(suspendedCount > 0
                      ? [
                          {
                            value: "suspended" as const,
                            label: `Suspended (${suspendedCount})`,
                          },
                        ]
                      : []),
                    ...(deactivatedCount > 0
                      ? [
                          {
                            value: "deactivated" as const,
                            label: `Deactivated (${deactivatedCount})`,
                          },
                        ]
                      : []),
                  ] as const
                ).map((option) => (
                  <Button
                    key={option.value}
                    type="button"
                    onClick={() => setRoleFilter(option.value)}
                    variant="filter"
                    aria-pressed={activeRoleFilter === option.value}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="overflow-hidden rounded-lg border border-border bg-card">
            {usersQuery.isPending ? (
              <div className="flex flex-col gap-3 p-5">
                <Skeleton className="h-16 w-full rounded-md" />
                <Skeleton className="h-16 w-full rounded-md" />
              </div>
            ) : filteredUsers.length === 0 ? (
              <div className="px-5 py-10 text-center text-sm text-muted-foreground">
                {userList.length === 0
                  ? "No local users found."
                  : "No users match your filter."}
              </div>
            ) : (
              <div className="divide-y divide-border/80">
                <div
                  aria-hidden="true"
                  className={`${directoryGrid} hidden bg-muted/50 px-5 py-2.5 text-xs font-medium text-muted-foreground`}
                >
                  <span>Account</span>
                  <span>Role</span>
                  <span>Created</span>
                  <span>Access</span>
                </div>
                {filteredUsers.map((user) => {
                  const isSelf = user.id === currentUser?.id;
                  const isDeactivated = Boolean(user.deactivatedAt);
                  const isLastActiveAdmin =
                    user.isAdministrator &&
                    !isDeactivated &&
                    activeAdminCount <= 1;
                  const isTogglingThisUser =
                    toggleAdmin.isPending &&
                    toggleAdmin.variables?.userId === user.id;
                  const isReactivatingThisUser =
                    toggleDeactivated.isPending &&
                    toggleDeactivated.variables?.userId === user.id;

                  return (
                    <article
                      key={user.id}
                      className="flex flex-col gap-3 px-4 py-4 md:px-5"
                    >
                      <div
                        className={`${directoryGrid} grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2`}
                      >
                        <div className="flex min-w-0 items-center gap-3 max-md:col-span-2">
                          <Avatar className="size-9 shrink-0">
                            {user.avatarUrl ? (
                              <AvatarImage src={user.avatarUrl} alt="" />
                            ) : null}
                            <AvatarFallback className="bg-primary/10 text-xs font-medium text-primary">
                              {initialsFor(user.name, user.email)}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <h3
                                className="truncate text-sm font-semibold"
                                title={user.name}
                              >
                                {user.name}
                              </h3>
                              {isSelf ? (
                                <span className="text-xs text-muted-foreground">
                                  You
                                </span>
                              ) : null}
                            </div>
                            <p className="break-all text-xs text-muted-foreground">
                              {user.email}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs font-medium max-md:col-start-1 max-md:row-start-2 max-md:ps-12">
                          {user.isAdministrator ? (
                            <>
                              <ShieldCheckIcon className="size-4 text-primary" />
                              Admin
                            </>
                          ) : (
                            "User"
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground max-md:row-start-3 max-md:ps-12 max-[380px]:col-span-full min-[380px]:max-md:col-span-2">
                          <span className="md:sr-only">Created </span>
                          <RelativeTime iso={user.createdAt} />
                          {user.deactivatedAt ? (
                            <span className="block md:hidden">
                              {user.suspended ? "Suspended " : "Deactivated "}
                              <RelativeTime iso={user.deactivatedAt} />
                            </span>
                          ) : null}
                        </div>
                        <div className="text-xs max-md:col-span-2 max-md:col-start-2 max-md:row-start-2">
                          <span
                            className={`flex items-center gap-1.5 font-medium ${user.suspended ? "text-warning" : isDeactivated ? "text-muted-foreground" : ""}`}
                          >
                            {user.suspended ? (
                              <BanIcon className="size-3.5" />
                            ) : (
                              <span
                                className={`size-2 rounded-full ${isDeactivated ? "bg-muted-foreground" : "bg-success"}`}
                              />
                            )}
                            {user.suspended
                              ? "Suspended"
                              : isDeactivated
                                ? "Deactivated"
                                : "Active"}
                          </span>
                          {user.deactivatedAt ? (
                            <div className="mt-1 text-muted-foreground max-md:hidden">
                              <RelativeTime iso={user.deactivatedAt} />
                            </div>
                          ) : null}
                        </div>
                        <div className="contents md:flex md:items-center md:justify-end md:gap-2">
                          {user.suspended && !isSelf ? (
                            <Button
                              className="max-[380px]:col-span-full max-[380px]:ms-12 min-[380px]:max-md:col-start-3 min-[380px]:max-md:row-start-3"
                              size="sm"
                              variant="outline"
                              onClick={() => setSuspensionTarget(user)}
                            >
                              Restore
                            </Button>
                          ) : isDeactivated && !user.suspended ? (
                            <Button
                              className="max-[380px]:col-span-full max-[380px]:ms-12 min-[380px]:max-md:col-start-3 min-[380px]:max-md:row-start-3"
                              size="sm"
                              variant="outline"
                              disabled={isReactivatingThisUser}
                              onClick={() =>
                                toggleDeactivated.mutate({
                                  userId: user.id,
                                  data: { deactivated: false },
                                })
                              }
                            >
                              {isReactivatingThisUser
                                ? "Reactivating..."
                                : "Reactivate"}
                            </Button>
                          ) : null}
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  className="max-md:col-start-3 max-md:row-start-1 max-md:justify-self-end"
                                  aria-label={`Actions for ${user.name}`}
                                  variant="ghost"
                                  size="icon"
                                />
                              }
                            >
                              <EllipsisIcon />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                              align="end"
                              className="w-52 [&_[role=menuitem]]:min-h-9"
                            >
                              <DropdownMenuItem
                                onSelect={() => setEditTarget(user)}
                              >
                                <PencilIcon />
                                Edit
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={() => setResetTarget(user)}
                              >
                                <KeyRoundIcon />
                                Reset password
                              </DropdownMenuItem>
                              {showOidcControls ? (
                                <DropdownMenuItem
                                  onSelect={() => setOidcTarget(user)}
                                >
                                  <Link2Icon />
                                  Link OIDC
                                </DropdownMenuItem>
                              ) : null}
                              {!user.isAdministrator &&
                              !isSelf &&
                              !isDeactivated ? (
                                <DropdownMenuItem
                                  onSelect={() => setImpersonateTarget(user)}
                                >
                                  <UserCheckIcon />
                                  Impersonate
                                </DropdownMenuItem>
                              ) : null}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                disabled={
                                  isLastActiveAdmin || isTogglingThisUser
                                }
                                title={
                                  isLastActiveAdmin
                                    ? "Werkli must retain at least one active administrator"
                                    : undefined
                                }
                                onSelect={() =>
                                  toggleAdmin.mutate({
                                    userId: user.id,
                                    data: {
                                      isAdministrator: !user.isAdministrator,
                                    },
                                  })
                                }
                              >
                                {user.isAdministrator ? (
                                  <>
                                    <ShieldOffIcon />
                                    Remove admin
                                  </>
                                ) : (
                                  <>
                                    <ShieldIcon />
                                    Make admin
                                  </>
                                )}
                              </DropdownMenuItem>
                              {!isDeactivated && !isSelf ? (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    disabled={isLastActiveAdmin}
                                    onSelect={() => {
                                      toggleDeactivated.reset();
                                      setDeactivateTarget(user);
                                    }}
                                  >
                                    <UserXIcon />
                                    Deactivate
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    variant="destructive"
                                    disabled={isLastActiveAdmin}
                                    onSelect={() => setSuspensionTarget(user)}
                                  >
                                    <BanIcon />
                                    Suspend
                                  </DropdownMenuItem>
                                </>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                      {user.oidcIdentities.length > 0 ? (
                        <div className="flex flex-col gap-1.5 sm:ps-12">
                          <div className="text-xs font-medium text-muted-foreground">
                            Linked OIDC identities
                          </div>
                          <ul className="flex flex-col gap-1.5">
                            {user.oidcIdentities.map((identity) => {
                              const isUnlinking =
                                unlinkOidc.isPending &&
                                unlinkOidc.variables?.userId === user.id &&
                                unlinkOidc.variables.data.issuer ===
                                  identity.issuer &&
                                unlinkOidc.variables.data.subject ===
                                  identity.subject;
                              return (
                                <li
                                  key={`${identity.issuer}::${identity.subject}`}
                                  className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
                                >
                                  <div className="min-w-0 flex flex-col gap-0.5 font-mono">
                                    <div
                                      className="truncate text-foreground"
                                      title={identity.subject}
                                    >
                                      <span className="text-muted-foreground">
                                        sub:{" "}
                                      </span>
                                      {identity.subject}
                                    </div>
                                    <div
                                      className="truncate text-2xs text-muted-foreground"
                                      title={identity.issuer}
                                    >
                                      <span>iss: </span>
                                      {identity.issuer}
                                    </div>
                                  </div>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={isUnlinking}
                                    aria-label={`Unlink OIDC identity ${identity.subject} from ${user.email}`}
                                    onClick={() =>
                                      handleUnlinkOidc(user, identity)
                                    }
                                  >
                                    <UnlinkIcon data-icon="inline-start" />
                                    {isUnlinking ? "Unlinking..." : "Unlink"}
                                  </Button>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      ) : null}

      <CreateUserDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={refreshUsers}
      />

      <EditUserDialog
        key={editTarget?.id ?? "none"}
        target={editTarget}
        onClose={() => setEditTarget(null)}
        onSaved={async (updated) => {
          await refreshUsers();
          if (updated.id === currentUser?.id) {
            await client.invalidateQueries({
              queryKey: werkli.getGetApiSessionQueryKey(),
            });
          }
        }}
      />

      {suspensionTarget ? (
        <SuspensionDialog
          target={suspensionTarget}
          onClose={() => setSuspensionTarget(null)}
          onUpdated={refreshUsers}
        />
      ) : null}
      <DeactivateUserDialog
        target={deactivateTarget}
        onClose={() => {
          toggleDeactivated.reset();
          setDeactivateTarget(null);
        }}
        isPending={toggleDeactivated.isPending}
        error={toggleDeactivated.error}
        onConfirmed={(target) =>
          toggleDeactivated.mutate({
            userId: target.id,
            data: { deactivated: true },
          })
        }
      />

      <ResetPasswordDialog
        key={resetTarget?.id ?? "none"}
        target={resetTarget}
        onClose={() => setResetTarget(null)}
        onReset={refreshUsers}
      />

      <LinkOidcDialog
        key={`${oidcTarget?.id ?? "none"}:${configuredOidcIssuer ?? ""}`}
        target={oidcTarget}
        defaultIssuer={configuredOidcIssuer ?? ""}
        onClose={() => setOidcTarget(null)}
        onLinked={refreshUsers}
      />

      <ConfirmDialog
        open={pendingUnlink !== null}
        onOpenChange={(open) => {
          if (!open) {
            unlinkOidc.reset();
            setPendingUnlink(null);
          }
        }}
        title="Unlink OIDC identity?"
        description={
          pendingUnlink
            ? `Unlinking ${pendingUnlink.identity.subject} from ${pendingUnlink.user.email} prevents sign-in with this SSO identity until linked again.`
            : ""
        }
        confirmLabel="Unlink identity"
        pending={unlinkOidc.isPending}
        error={unlinkOidc.error}
        onConfirm={() => {
          if (!pendingUnlink) return;
          unlinkOidc.mutate(
            {
              userId: pendingUnlink.user.id,
              data: {
                issuer: pendingUnlink.identity.issuer,
                subject: pendingUnlink.identity.subject,
              },
            },
            {
              onSuccess: () => setPendingUnlink(null),
            },
          );
        }}
      />

      <ImpersonateUserDialog
        user={impersonateTarget}
        onOpenChange={(open) => {
          if (!open) setImpersonateTarget(null);
        }}
      />
    </main>
  );
}
