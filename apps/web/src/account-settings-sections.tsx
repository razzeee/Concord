import * as concord from "@/api/generated/concord";
import type { PostApiAccountPenpotCredentials200 } from "@/api/generated/models";
import { toast } from "@/components/ui/toast";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AdminUserOidcIdentity, Session } from "@concord/contracts";
import { KeyRoundIcon, LaptopIcon, Link2Icon, PenToolIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

const runnerStatus = {
  https: "Connected via HTTPS",
  websocket: "Connected via WebSocket",
  offline: "Offline",
  revoked: "Revoked",
};
export function AccountRunnersSection() {
  const runners = concord.useGetApiAccountRunners({
    query: { refetchInterval: 5000 },
  });
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revoke = concord.useDeleteApiAccountRunnersRunnerId({
    mutation: {
      onSuccess: async () => {
        setConfirmId(null);
        toast({ title: "Runner revoked" });
        await runners.refetch();
      },
      onError: (err) => setError(err.message),
    },
  });
  return (
    <section
      className="flex flex-col gap-2.5"
      aria-labelledby="account-runners-heading"
    >
      <h3
        id="account-runners-heading"
        className="flex items-center gap-1.5 text-sm font-semibold"
      >
        <LaptopIcon className="size-3.5 text-muted-foreground" /> Personal
        runners
      </h3>
      <p className="text-xs text-muted-foreground">
        Enter the code from your Linux CLI within five minutes. Only pair a
        device you control.
      </p>
      <form
        className="flex flex-wrap items-end gap-2.5"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const code = String(new FormData(form).get("code")).trim();
          setError(null);
          setPairing(true);
          try {
            await concord.postApiAccountRunners({ code });
            form.reset();
            toast({ title: "Runner paired" });
            await runners.refetch();
          } catch (err) {
            setError(
              err instanceof Error ? err.message : "Could not pair this runner",
            );
          } finally {
            setPairing(false);
          }
        }}
      >
        <Field className="min-w-40 flex-1">
          <FieldLabel
            htmlFor="runner-code"
            className="text-xs text-muted-foreground"
          >
            Pairing code
          </FieldLabel>
          <Input
            id="runner-code"
            name="code"
            autoComplete="one-time-code"
            required
            pattern="[a-f0-9]{32}"
            disabled={pairing}
          />
        </Field>
        <Button type="submit" size="sm" disabled={pairing}>
          Pair runner
        </Button>
      </form>
      {error || runners.error ? (
        <Alert variant="destructive">
          <AlertDescription>{error ?? runners.error?.message}</AlertDescription>
        </Alert>
      ) : null}
      {runners.data?.length ? (
        <ul className="flex flex-col gap-3">
          {runners.data.map(({ id, name, state }) => (
            <li
              key={id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium wrap-anywhere">
                  {name}{" "}
                  <span className="text-xs text-muted-foreground">
                    {id.slice(0, 8)}
                  </span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {runners.isError ? "Status unavailable" : runnerStatus[state]}
                </p>
              </div>
              {state === "revoked" ? null : confirmId === id ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setConfirmId(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate({ runnerId: id })}
                  >
                    Confirm revocation
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setError(null);
                    setConfirmId(id);
                  }}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function AccountProfileSection({
  user,
  onPatchUser,
  onError,
}: {
  user: Session["user"];
  onPatchUser: (patch: Partial<Session["user"]>) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const updateProfile = concord.usePatchApiAccountProfile({
    mutation: {
      onMutate: () => onError(null),
      onSuccess: async ({ name }) => {
        setNameDraft(null);
        toast({ title: "Display name updated" });
        await onPatchUser({ name });
      },
      onError: (err) => onError(err.message),
    },
  });

  const currentName = nameDraft ?? user.name;
  const nameChanged =
    currentName.trim().length > 0 && currentName.trim() !== user.name;

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="account-profile-heading"
    >
      <h3 id="account-profile-heading" className="text-sm font-semibold">
        Profile
      </h3>
      <form
        className="flex flex-wrap items-end gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!nameChanged) return;
          updateProfile.mutate({ data: { name: currentName.trim() } });
        }}
      >
        <Field className="min-w-48 flex-1">
          <FieldLabel
            htmlFor="account-display-name"
            className="text-xs text-muted-foreground"
          >
            Display name
          </FieldLabel>
          <Input
            id="account-display-name"
            value={currentName}
            onChange={(event) => setNameDraft(event.target.value)}
            maxLength={120}
            required
            disabled={updateProfile.isPending}
          />
        </Field>
        <Button
          type="submit"
          size="sm"
          disabled={!nameChanged || updateProfile.isPending}
        >
          {updateProfile.isPending ? "Saving..." : "Save name"}
        </Button>
      </form>
    </section>
  );
}

export function AccountPasswordSection({
  hasLocalPassword,
  loading,
  error,
}: {
  hasLocalPassword: boolean;
  loading: boolean;
  error: Error | null;
}) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const changePassword = concord.usePostApiAccountPassword({
    mutation: {
      onMutate: () => setPasswordError(null),
      onSuccess: () => {
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        toast({ title: "Password updated" });
      },
      onError: (err) => setPasswordError(err.message),
    },
  });

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="account-password-heading"
    >
      <div className="flex flex-col gap-0.5">
        <h3
          id="account-password-heading"
          className="flex items-center gap-1.5 text-sm font-semibold"
        >
          <KeyRoundIcon className="size-3.5 text-muted-foreground" />
          Password
        </h3>
        {loading ? (
          <p className="text-xs text-muted-foreground">
            Checking account sign-in method...
          </p>
        ) : error ? null : hasLocalPassword ? (
          <p className="text-xs text-muted-foreground">
            Update your local Concord password. Other active sessions will be
            signed out.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            This account signs in with single sign-on. Manage your password
            through your identity provider.
          </p>
        )}
      </div>
      {!loading && error ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load password settings</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
      ) : !loading && hasLocalPassword ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (newPassword !== confirmPassword) {
              setPasswordError("New passwords do not match.");
              return;
            }
            changePassword.mutate({
              data: { currentPassword, newPassword },
            });
          }}
        >
          <Field>
            <FieldLabel
              htmlFor="account-current-password"
              className="text-xs text-muted-foreground"
            >
              Current password
            </FieldLabel>
            <Input
              id="account-current-password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => {
                setCurrentPassword(event.target.value);
                setPasswordError(null);
              }}
              required
              disabled={changePassword.isPending}
            />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel
                htmlFor="account-new-password"
                className="text-xs text-muted-foreground"
              >
                New password
              </FieldLabel>
              <Input
                id="account-new-password"
                type="password"
                autoComplete="new-password"
                placeholder="At least 12 characters"
                minLength={12}
                maxLength={256}
                value={newPassword}
                onChange={(event) => {
                  setNewPassword(event.target.value);
                  setPasswordError(null);
                }}
                required
                disabled={changePassword.isPending}
              />
            </Field>
            <Field>
              <FieldLabel
                htmlFor="account-confirm-password"
                className="text-xs text-muted-foreground"
              >
                Confirm new password
              </FieldLabel>
              <Input
                id="account-confirm-password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                value={confirmPassword}
                onChange={(event) => {
                  setConfirmPassword(event.target.value);
                  setPasswordError(null);
                }}
                required
                disabled={changePassword.isPending}
              />
            </Field>
          </div>
          {passwordError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not change password</AlertTitle>
              <AlertDescription>{passwordError}</AlertDescription>
            </Alert>
          ) : null}
          <div>
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={
                changePassword.isPending ||
                !currentPassword ||
                newPassword.length < 12 ||
                !confirmPassword
              }
            >
              {changePassword.isPending
                ? "Updating password..."
                : "Update password"}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

export function AccountIdentitiesSection({
  identities,
  loading,
  loaded,
  error,
  onRetry,
}: {
  identities: AdminUserOidcIdentity[];
  loading: boolean;
  loaded: boolean;
  error: Error | null;
  onRetry: () => void;
}) {
  return (
    <section
      className="flex flex-col gap-2.5"
      aria-labelledby="account-oidc-heading"
    >
      <div className="flex items-center justify-between gap-2">
        <h3
          id="account-oidc-heading"
          className="flex items-center gap-1.5 text-sm font-semibold"
        >
          <Link2Icon className="size-3.5 text-muted-foreground" />
          Linked single sign-on
        </h3>
        {loaded ? (
          <Badge variant="outline" className="tabular-nums">
            {identities.length} linked
          </Badge>
        ) : null}
      </div>
      {loading ? (
        <p className="text-xs text-muted-foreground">
          Loading linked identities...
        </p>
      ) : error ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load linked identities</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <p>{error.message}</p>
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : identities.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No single sign-on identities are linked to this account.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {identities.map((identity) => (
            <li
              key={`${identity.issuer}::${identity.subject}`}
              className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 font-mono text-xs"
            >
              <div
                className="truncate text-foreground"
                title={identity.subject}
              >
                <span className="text-muted-foreground">sub: </span>
                {identity.subject}
              </div>
              <div
                className="truncate text-2xs text-muted-foreground"
                title={identity.issuer}
              >
                <span>iss: </span>
                {identity.issuer}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AccountPenpotSection({ open }: { open: boolean }) {
  const client = useQueryClient();
  const [showCredentials, setShowCredentials] = useState(false);
  const [credentials, setCredentials] =
    useState<PostApiAccountPenpotCredentials200 | null>(null);
  const [busy, setBusy] = useState<"" | "provision" | "credentials">("");
  const [actionError, setActionError] = useState<string | null>(null);

  const penpotQueryKey = concord.getGetApiAccountPenpotQueryKey();
  const penpotQuery = concord.useGetApiAccountPenpot(undefined, {
    query: { enabled: open },
  });

  const handleProvision = async (baseUrl: string | undefined) => {
    if (busy) return;
    setBusy("provision");
    setActionError(null);
    try {
      const res = await concord.postApiAccountPenpotProvision(
        baseUrl ? { baseUrl } : {},
      );
      if (res.credentials) {
        setCredentials(res.credentials);
        setShowCredentials(true);
      }
      toast({ title: "Penpot account connected" });
      await client.invalidateQueries({ queryKey: penpotQueryKey });
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Could not connect Penpot account.",
      );
    } finally {
      setBusy("");
    }
  };

  const handleRevealCredentials = async () => {
    if (showCredentials) {
      setShowCredentials(false);
      return;
    }
    if (credentials) {
      setShowCredentials(true);
      return;
    }
    if (busy) return;
    setBusy("credentials");
    setActionError(null);
    try {
      const res = await concord.postApiAccountPenpotCredentials();
      setCredentials(res);
      setShowCredentials(true);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Could not load Penpot credentials.",
      );
    } finally {
      setBusy("");
    }
  };

  const copyValue = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: `Copied ${label}` });
    } catch {
      toast({
        title: "Copy failed",
        description: "Select and copy the value manually.",
      });
    }
  };

  const account = penpotQuery.data?.account ?? null;
  const defaultBaseUrl = penpotQuery.data?.defaultBaseUrl ?? null;

  return (
    <section
      className="flex flex-col gap-2.5"
      aria-labelledby="account-penpot-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id="account-penpot-heading"
          className="flex items-center gap-1.5 text-sm font-semibold"
        >
          <PenToolIcon className="size-3.5 text-muted-foreground" />
          Penpot account
        </h3>
        {penpotQuery.isSuccess ? (
          account ? (
            <Badge
              variant={account.status === "active" ? "default" : "destructive"}
              className="capitalize"
            >
              {account.status}
            </Badge>
          ) : (
            <Badge variant="outline">Not linked</Badge>
          )
        ) : null}
      </div>
      {penpotQuery.isPending ? (
        <p className="text-xs text-muted-foreground">
          Loading Penpot account status...
        </p>
      ) : penpotQuery.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load Penpot account</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <p>{penpotQuery.error.message}</p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void penpotQuery.refetch()}
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : account ? (
        <div className="flex flex-col gap-2.5">
          <p className="text-xs text-muted-foreground">
            Linked as{" "}
            <span className="font-medium text-foreground">
              {account.penpotFullname}
            </span>{" "}
            ({account.penpotEmail}) on{" "}
            <span className="font-mono">{account.baseUrl}</span>.
          </p>
          {account.errorMessage ? (
            <Alert variant="destructive">
              <AlertTitle>Penpot sync error</AlertTitle>
              <AlertDescription>{account.errorMessage}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {account.status === "error" &&
            (account.baseUrl || defaultBaseUrl) ? (
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busy)}
                onClick={() =>
                  void handleProvision(
                    account.baseUrl ?? defaultBaseUrl ?? undefined,
                  )
                }
              >
                {busy === "provision" ? (
                  <Spinner data-icon="inline-start" />
                ) : null}
                {busy === "provision" ? "Connecting..." : "Retry Penpot setup"}
              </Button>
            ) : null}
            {account.hasPassword ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void handleRevealCredentials()}
              >
                {showCredentials
                  ? "Hide login details"
                  : "Penpot login details"}
              </Button>
            ) : null}
          </div>
          {showCredentials && credentials ? (
            <div className="flex flex-col gap-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">Email:</span>
                <code className="font-mono">{credentials.email}</code>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void copyValue("email", credentials.email)}
                >
                  Copy
                </Button>
              </div>
              {credentials.password ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">Password:</span>
                  <code className="font-mono">{credentials.password}</code>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void copyValue("password", credentials.password!)
                    }
                  >
                    Copy
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <p className="text-xs text-muted-foreground">
            {defaultBaseUrl
              ? "Create your personal Penpot counterpart account so your design edits and comments are attributed to you."
              : "No Penpot instance is configured for your workspaces yet."}
          </p>
          {defaultBaseUrl ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(busy)}
              onClick={() => void handleProvision(defaultBaseUrl)}
            >
              {busy === "provision" ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              {busy === "provision"
                ? "Connecting..."
                : "Create my Penpot account"}
            </Button>
          ) : null}
        </div>
      )}
      {actionError ? (
        <Alert variant="destructive">
          <AlertTitle>Penpot request failed</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}
