import * as concord from "@/api/generated/concord";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AdminOidcProvider } from "@concord/contracts";
import { CheckIcon, CopyIcon, KeyRoundIcon, Trash2Icon } from "lucide-react";
import { AdminNav } from "@/components/admin-nav";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import {
  ErrorAlert,
  pagePad,
  pageTitle,
  sessionOptions,
  useDocumentTitle,
} from "@/lib/page-primitives";

function InvitationForm() {
  const [email, setEmail] = useState("");
  const invitations = concord.useGetApiAdminInvitations({
    query: { refetchInterval: 10_000 },
  });
  const refresh = async () => {
    await invitations.refetch();
  };
  const policy = concord.usePutApiAdminInvitationsPolicy({
    mutation: { onSettled: refresh },
  });
  const revoke = concord.useDeleteApiAdminInvitationsInvitationId({
    mutation: {
      onSuccess: async () => {
        await refresh();
        toast({ title: "Invitation revoked" });
      },
    },
  });
  const invite = concord.usePostApiAdminInvitations({
    mutation: {
      onSuccess: () => {
        setEmail("");
        toast({ title: "Invitation requested" });
        return refresh();
      },
    },
  });
  if (invitations.error)
    return <ErrorAlert message={invitations.error.message} />;
  if (!invitations.data) return <Skeleton className="h-24 w-full" />;
  const { pending, paused, revision } = invitations.data;
  const disabled = paused || policy.isPending || invite.isPending;
  return (
    <div className="flex w-full flex-col gap-4 border-t pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">
            {paused ? "Invitations paused" : "Invitations"}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {paused
              ? "No one can send or accept invitations. Unexpired links work again when you resume."
              : "Pause to stop sending and accepting invitations. People can still sign in."}
          </p>
        </div>
        <Button
          variant="outline"
          disabled={policy.isPending}
          onClick={() => policy.mutate({ data: { paused: !paused, revision } })}
        >
          {paused ? "Resume invitations" : "Pause invitations"}
        </Button>
      </div>
      {policy.error ? <ErrorAlert message={policy.error.message} /> : null}
      <form
        className="flex w-full flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled) invite.mutate({ data: { email } });
        }}
      >
        <Field className="min-w-0 basis-56 grow">
          <FieldLabel htmlFor="invite-email">Invite by email</FieldLabel>
          <Input
            type="email"
            id="invite-email"
            required
            value={email}
            disabled={disabled}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Button type="submit" disabled={disabled}>
          {invite.isPending ? "Sending..." : "Send invitation"}
        </Button>
        <p className="w-full text-xs text-muted-foreground">
          Concord only emails unregistered addresses. The link expires in seven
          days. The account starts without workspace or repository access.
        </p>
        {invite.error ? <ErrorAlert message={invite.error.message} /> : null}
      </form>
      {pending.length ? (
        <ul aria-label="Pending invitations" className="divide-y border-t">
          {pending.map(({ id, email: address, createdAt }) => (
            <li
              key={id}
              className="flex flex-wrap items-center justify-between gap-2 pt-3 pb-2 last:pb-0"
            >
              <div className="min-w-0">
                <p className="text-sm break-all">{address}</p>
                <p className="text-xs text-muted-foreground">
                  Sent {new Date(createdAt).toLocaleString()}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate({ invitationId: id })}
              >
                Revoke
                <span className="sr-only">
                  {" "}
                  invitation for {address} sent{" "}
                  {new Date(createdAt).toLocaleString()}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {revoke.error ? <ErrorAlert message={revoke.error.message} /> : null}
    </div>
  );
}

function SignupSettings() {
  const policy = concord.useGetApiAdminAuthSignup({
    query: { refetchInterval: 10_000 },
  });
  const save = concord.usePutApiAdminAuthSignup({
    mutation: {
      onSettled: async () => {
        await policy.refetch();
      },
    },
  });
  if (policy.error) return <ErrorAlert message={policy.error.message} />;
  if (!policy.data) return <Skeleton className="h-16 w-full" />;
  const { paused, revision } = policy.data;
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-3 border-t pt-4">
      <div className="max-w-[62ch]">
        <h3 className="text-sm font-semibold">
          {paused ? "Public signup paused" : "Public signup"}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {paused
            ? "People can still sign in and accept invitations. Resume to allow new signup requests."
            : "Anyone can create an account with a verified email address. Pausing invalidates pending signup links."}
        </p>
      </div>
      <Button
        variant="outline"
        disabled={save.isPending}
        onClick={() => save.mutate({ data: { paused: !paused, revision } })}
      >
        {paused ? "Resume signup" : "Pause signup"}
      </Button>
      {save.error ? <ErrorAlert message={save.error.message} /> : null}
    </div>
  );
}

function RegistrationSettings() {
  const client = useQueryClient();
  const policy = concord.useGetApiAdminAuthRegistration({
    query: { refetchInterval: 10_000 },
  });
  const save = concord.usePutApiAdminAuthRegistration({
    mutation: {
      onSuccess: (saved) => {
        client.setQueryData(
          concord.getGetApiAdminAuthRegistrationQueryKey(),
          saved,
        );
        toast({ title: "Registration updated" });
      },
      onError: () => void policy.refetch(),
    },
  });
  if (policy.error) return <ErrorAlert message={policy.error.message} />;
  if (!policy.data) return <Skeleton className="mb-6 h-24 w-full" />;
  const { mode, revision, source } = policy.data;
  return (
    <section className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card p-6">
      <div className="max-w-[62ch]">
        <FieldLabel
          htmlFor="registration"
          className="text-base font-semibold tracking-tight"
        >
          Registration
        </FieldLabel>
        <p className="mt-1 text-xs text-muted-foreground">
          Administrators and configured OIDC providers can create accounts in
          any mode.
        </p>
        {source === "environment" ? (
          <p className="mt-2 text-xs">The deployment sets this mode.</p>
        ) : null}
      </div>
      <NativeSelect
        id="registration"
        value={mode}
        disabled={source !== "database" || save.isPending}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (
            value === "closed" ||
            value === "invitation-only" ||
            value === "public"
          ) {
            save.mutate({ data: { mode: value, revision } });
          }
        }}
      >
        <NativeSelectOption value="closed">Closed</NativeSelectOption>
        <NativeSelectOption value="invitation-only">
          Invitation only
        </NativeSelectOption>
        <NativeSelectOption value="public">Public</NativeSelectOption>
      </NativeSelect>
      {mode === "public" ? <SignupSettings /> : null}
      {mode !== "closed" ? <InvitationForm /> : null}
      {source === "unavailable" ? (
        <ErrorAlert message="Concord could not read the registration setting. Registration is closed." />
      ) : null}
      {save.error ? <ErrorAlert message={save.error.message} /> : null}
    </section>
  );
}

function OidcConfigForm({
  config,
  onSaved,
  onDeleted,
}: {
  config: AdminOidcProvider;
  onSaved: () => Promise<unknown>;
  onDeleted: () => Promise<unknown>;
}) {
  const [enabled, setEnabled] = useState(
    config.source === "none" ? config.httpsReady : config.enabled,
  );
  const [issuer, setIssuer] = useState(config.issuer ?? "");
  const [clientId, setClientId] = useState(config.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [autoProvisionUsers, setAutoProvisionUsers] = useState(
    config.autoProvisionUsers,
  );
  const [allowedDomainsText, setAllowedDomainsText] = useState(
    config.allowedEmailDomains.join(", "),
  );

  const saveOidc = concord.usePutApiAdminAuthOidc({
    mutation: {
      onSuccess: async () => {
        toast({ title: "OIDC configuration saved" });
        setClientSecret("");
        await onSaved();
      },
    },
  });

  const [confirmRemoveOidcOpen, setConfirmRemoveOidcOpen] = useState(false);

  const deleteOidc = concord.useDeleteApiAdminAuthOidc({
    mutation: {
      onSuccess: async () => {
        setConfirmRemoveOidcOpen(false);
        toast({ title: "OIDC configuration removed" });
        setClientSecret("");
        await onDeleted();
      },
    },
  });

  const formError = saveOidc.error ?? deleteOidc.error;

  return (
    <form
      className="mt-5 flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const allowedEmailDomains = autoProvisionUsers
          ? allowedDomainsText
              .split(/[,\s]+/)
              .map((domain) => domain.trim().toLowerCase())
              .filter(Boolean)
          : [];
        saveOidc.mutate({
          data: {
            enabled,
            issuer,
            clientId,
            ...(clientSecret.trim() ? { clientSecret } : {}),
            autoProvisionUsers,
            allowedEmailDomains,
          },
        });
      }}
    >
      {formError ? <ErrorAlert message={formError.message} /> : null}

      {!config.httpsReady ? (
        <Alert>
          <AlertTitle>HTTPS required to enable OIDC sign-in</AlertTitle>
          <AlertDescription>
            Set <code className="font-mono text-xs">WEB_ORIGIN</code> to your
            public <code className="font-mono text-xs">https://</code> URL and{" "}
            <code className="font-mono text-xs">COOKIE_SECURE=true</code> before
            enabling OIDC sign-in. You can save your provider settings with OIDC
            disabled in the meantime.
          </AlertDescription>
        </Alert>
      ) : null}

      <label className="flex cursor-pointer items-start gap-2.5 text-sm">
        <Checkbox
          checked={enabled}
          disabled={!config.httpsReady && !enabled}
          onCheckedChange={(checked) => setEnabled(Boolean(checked))}
          className="mt-0.5"
        />
        <div>
          <div className="font-medium text-foreground">Enable OIDC sign-in</div>
          <p className="text-xs text-muted-foreground">
            Shows the single sign-on button on the login page. Local password
            sign-in remains available as a fallback.
          </p>
        </div>
      </label>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field className="sm:col-span-2">
          <FieldLabel htmlFor="oidc-provider-issuer">Issuer URL</FieldLabel>
          <Input
            id="oidc-provider-issuer"
            type="url"
            value={issuer}
            onChange={(event) => setIssuer(event.target.value)}
            placeholder="https://identity.example.org"
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="oidc-provider-client-id">Client ID</FieldLabel>
          <Input
            id="oidc-provider-client-id"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            placeholder="concord"
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="oidc-provider-client-secret">
            Client Secret
          </FieldLabel>
          <Input
            id="oidc-provider-client-secret"
            type="password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            placeholder={
              config.clientSecretConfigured
                ? "Leave blank to keep existing secret"
                : "Enter client secret"
            }
            required={!config.clientSecretConfigured}
            autoComplete="new-password"
          />
        </Field>
      </div>

      <div className="flex flex-col gap-4 rounded-md border border-border/80 bg-muted/20 p-4">
        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
          <Checkbox
            checked={autoProvisionUsers}
            onCheckedChange={(checked) =>
              setAutoProvisionUsers(Boolean(checked))
            }
            className="mt-0.5"
          />
          <div>
            <div className="font-medium text-foreground">
              Auto-create new users on first sign-in (JIT provisioning)
            </div>
            <p className="text-xs text-muted-foreground">
              Automatically creates a new non-admin Concord account (with zero
              workspace access) when a user signs in with a verified email not
              already used by a local account. Existing local accounts must
              still be linked explicitly in Admin → Users; email matches never
              auto-link.
            </p>
          </div>
        </label>

        {autoProvisionUsers ? (
          <Field>
            <FieldLabel
              htmlFor="oidc-allowed-domains"
              className="text-xs text-muted-foreground"
            >
              Allowed email domains (optional)
            </FieldLabel>
            <Input
              id="oidc-allowed-domains"
              value={allowedDomainsText}
              onChange={(event) => setAllowedDomainsText(event.target.value)}
              placeholder="company.com, subsidiary.com"
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Comma-separated list of allowed domains. Leave blank to allow any
              user permitted by your identity provider.
            </p>
          </Field>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div>
          {config.source === "database" ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleteOidc.isPending}
              onClick={() => setConfirmRemoveOidcOpen(true)}
            >
              <Trash2Icon data-icon="inline-start" />
              {deleteOidc.isPending ? "Removing..." : "Remove configuration"}
            </Button>
          ) : null}
        </div>
        <Button type="submit" disabled={saveOidc.isPending}>
          {saveOidc.isPending ? "Saving..." : "Save configuration"}
        </Button>
      </div>
      <ConfirmDialog
        open={confirmRemoveOidcOpen}
        onOpenChange={(open) => {
          if (!open) deleteOidc.reset();
          setConfirmRemoveOidcOpen(open);
        }}
        title="Remove OIDC configuration?"
        description="Single sign-on will be disabled for all users until reconfigured. Existing local password sign-in remains available."
        confirmLabel="Remove configuration"
        pending={deleteOidc.isPending}
        error={deleteOidc.error}
        onConfirm={() => {
          deleteOidc.mutate();
        }}
      />
    </form>
  );
}

export function AdminAuthPage() {
  useDocumentTitle("Authentication", "Admin");

  const client = useQueryClient();
  const session = concord.useGetApiSession(sessionOptions);
  const isAdministrator = session.data?.user.isAdministrator ?? false;
  const oidcQuery = concord.useGetApiAdminAuthOidc({
    query: { enabled: isAdministrator },
  });
  const [copiedCallback, setCopiedCallback] = useState(false);

  const config = oidcQuery.data;

  const refreshAuth = () =>
    Promise.all([
      client.invalidateQueries({
        queryKey: concord.getGetApiAdminAuthOidcQueryKey(),
      }),
      client.invalidateQueries({
        queryKey: concord.getGetApiAdminUsersQueryKey(),
      }),
      client.invalidateQueries({
        queryKey: concord.getGetApiAuthOptionsQueryKey(),
      }),
    ]);

  const handleCopyCallback = async () => {
    if (!config?.callbackUrl) return;
    try {
      await navigator.clipboard.writeText(config.callbackUrl);
      setCopiedCallback(true);
      setTimeout(() => setCopiedCallback(false), 2000);
    } catch {
      toast({ title: "Could not copy to clipboard" });
    }
  };

  return (
    <main className={`mx-auto max-w-4xl ${pagePad}`}>
      <AdminNav showSystemSettings={isAdministrator} />

      <header className="pb-7">
        <div className="mb-1 text-xs font-medium text-muted-foreground">
          Admin
        </div>
        <h1 className={pageTitle}>Authentication</h1>
        <p className="mt-1.5 max-w-[66ch] text-sm leading-6 text-muted-foreground">
          Choose how people can join and set up single sign-on for your team.
        </p>
      </header>

      {session.isSuccess && !isAdministrator ? (
        <ErrorAlert message="Administrator access is required to manage authentication." />
      ) : null}

      {isAdministrator ? <RegistrationSettings /> : null}

      {isAdministrator && oidcQuery.error ? (
        <div className="mb-6">
          <ErrorAlert message={oidcQuery.error.message} />
        </div>
      ) : null}

      {isAdministrator ? (
        oidcQuery.isPending || !config ? (
          <div className="flex flex-col gap-4">
            <Skeleton className="h-24 w-full rounded-lg" />
            <Skeleton className="h-80 w-full rounded-lg" />
          </div>
        ) : (
          <section className="rounded-lg border border-border bg-card p-6">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/80 pb-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <KeyRoundIcon className="size-4 text-muted-foreground" />
                  <h2 className="text-base font-semibold tracking-tight text-foreground">
                    OpenID Connect (OIDC)
                  </h2>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Register Concord as a confidential client using Authorization
                  Code flow, S256 PKCE, and RS256 ID tokens.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {config.source === "environment" ? (
                  <Badge variant="outline">Managed via env</Badge>
                ) : null}
                <Badge variant={config.enabled ? "default" : "outline"}>
                  {config.enabled
                    ? "Enabled"
                    : config.source === "none"
                      ? "Not configured"
                      : "Disabled"}
                </Badge>
              </div>
            </div>

            <div className="mt-5 rounded-md border border-border/80 bg-muted/30 p-3.5">
              <div className="text-xs font-medium text-foreground">
                Redirect URI (Callback URL)
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Add this exact callback URL in your identity provider&apos;s
                client configuration.
              </p>
              <div className="mt-2 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground">
                  {config.callbackUrl}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleCopyCallback}
                >
                  {copiedCallback ? (
                    <CheckIcon data-icon="inline-start" />
                  ) : (
                    <CopyIcon data-icon="inline-start" />
                  )}
                  {copiedCallback ? "Copied" : "Copy"}
                </Button>
              </div>
            </div>

            {config.source === "environment" ? (
              <div className="mt-5 flex flex-col gap-4">
                <Alert>
                  <AlertTitle>Configured via environment variables</AlertTitle>
                  <AlertDescription>
                    OIDC is currently set via{" "}
                    <code className="font-mono text-xs">OIDC_ISSUER</code>,{" "}
                    <code className="font-mono text-xs">OIDC_CLIENT_ID</code>,
                    and{" "}
                    <code className="font-mono text-xs">
                      OIDC_CLIENT_SECRET
                    </code>
                    . Remove those variables and restart the API to manage OIDC
                    from this page.
                  </AlertDescription>
                </Alert>
                <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                  <div className="rounded-md border border-border/70 p-3">
                    <dt className="text-xs text-muted-foreground">
                      Issuer URL
                    </dt>
                    <dd className="mt-1 truncate font-mono text-xs text-foreground">
                      {config.issuer}
                    </dd>
                  </div>
                  <div className="rounded-md border border-border/70 p-3">
                    <dt className="text-xs text-muted-foreground">Client ID</dt>
                    <dd className="mt-1 truncate font-mono text-xs text-foreground">
                      {config.clientId}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : (
              <OidcConfigForm
                key={`${config.source}:${config.updatedAt ?? "none"}`}
                config={config}
                onSaved={refreshAuth}
                onDeleted={refreshAuth}
              />
            )}
          </section>
        )
      ) : null}
    </main>
  );
}
