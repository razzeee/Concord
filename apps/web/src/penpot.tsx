import * as concord from "@/api/generated/concord";
import { toast } from "@/components/ui/toast";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import {
  addPenpotSourceSchema,
  savePenpotConnectionSchema,
} from "@concord/contracts";
import type {
  PenpotConnection,
  PenpotSource,
  Workspace,
} from "@concord/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ListSkeleton } from "@/lib/page-primitives";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { PenToolIcon, Trash2Icon, UnlinkIcon } from "lucide-react";

const statusLabels = {
  current: "Current",
  stale: "Stale",
  unavailable: "Unavailable",
  failed: "Failed",
};

function browserPenpotUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === "penpot-frontend" && parsed.port === "8080") {
      parsed.hostname = window.location.hostname || "localhost";
      parsed.port = "9090";
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return rawUrl;
  }
}

export function PenpotSettingsCard({ workspace }: { workspace: Workspace }) {
  const connection = concord.useGetApiWorkspacesWorkspaceIdPenpot(
    workspace.id,
    {
      query: {
        refetchInterval: 10_000,
      },
    },
  );
  const conn = connection.data?.connection ?? null;
  const statusTone = !conn
    ? "border-border bg-muted/70 text-muted-foreground"
    : conn.status === "current"
      ? "border-success/25 bg-success/10 text-success"
      : "border-destructive/30 bg-destructive/10 text-destructive";
  const statusDot = !conn
    ? "bg-muted-foreground/60"
    : conn.status === "current"
      ? "bg-success"
      : "bg-destructive";

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/80 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-[0.9375rem] font-semibold tracking-tight text-foreground">
            Penpot connection
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Connect a Penpot instance, manage webhook callbacks, and register
            file UUIDs to import.
          </p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${statusTone}`}
        >
          <span aria-hidden className={`size-1.5 rounded-full ${statusDot}`} />
          {conn ? statusLabels[conn.status] : "Not connected"}
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-5 p-5">
        {connection.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading Penpot connection...
          </p>
        ) : null}
        {connection.isError ? (
          <Failure
            title="Could not load Penpot connection"
            retry={() => void connection.refetch()}
          />
        ) : null}
        {connection.data ? (
          <>
            {conn ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/70 bg-muted/30 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {conn.account.name}
                  </p>
                  <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                    {conn.baseUrl}
                  </p>
                </div>
                {conn.errorCode ? (
                  <p className="text-xs font-medium text-destructive">
                    {conn.errorCode.replaceAll("_", " ")}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                No Penpot connection yet. A workspace admin can connect an
                instance below.
              </p>
            )}
            {workspace.actions.includes("workspace.setup") &&
            !workspace.archivedAt ? (
              <ConnectionControls
                workspaceId={workspace.id}
                connection={conn}
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                {workspace.archivedAt
                  ? "Restore this workspace in Settings to change Penpot settings."
                  : "Only workspace admins can manage Penpot settings."}
              </p>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

export function PenpotArea({ workspace }: { workspace: Workspace }) {
  const client = useQueryClient();
  const [embedOpen, setEmbedOpen] = useState(true);
  const connection = concord.useGetApiWorkspacesWorkspaceIdPenpot(
    workspace.id,
    {
      query: {
        refetchInterval: 10_000,
      },
    },
  );
  const sources = concord.useGetApiWorkspacesWorkspaceIdPenpotSources(
    workspace.id,
    {
      query: {
        refetchInterval: 10_000,
      },
    },
  );
  const connectBuiltIn = concord.usePostApiWorkspacesWorkspaceIdPenpotBuiltIn({
    mutation: {
      onSuccess: async (res) => {
        if (res.connection)
          toast.add({
            title: `Connected built-in Penpot as ${res.connection.account.name}`,
          });
        await Promise.all([
          client.invalidateQueries({
            queryKey: concord.getGetApiWorkspacesWorkspaceIdPenpotQueryKey(
              workspace.id,
            ),
          }),
          client.invalidateQueries({
            queryKey: concord.getGetApiAccountPenpotQueryKey({
              workspaceId: workspace.id,
            }),
          }),
        ]);
      },
      onError: (err) => {
        toast.add({
          title: "Could not connect built-in Penpot",
          description:
            err instanceof Error
              ? err.message
              : "Check that Penpot is running.",
        });
      },
    },
  });
  const canManage =
    workspace.actions.includes("workspace.setup") && !workspace.archivedAt;
  const connected = connection.data?.connection ?? null;
  const primarySourceUrl =
    sources.data?.sources.find((s) => s.sourceUrl)?.sourceUrl ?? null;
  const externalUrl = connected
    ? browserPenpotUrl(primarySourceUrl ?? connected.baseUrl)
    : null;

  return (
    <div className="flex min-w-0 flex-col gap-6 wrap-anywhere">
      <UserPenpotCounterpartCard
        workspaceId={workspace.id}
        workspacePenpotUrl={connected?.baseUrl ?? null}
      />
      {connection.isPending ? (
        <Skeleton
          role="status"
          aria-label="Loading Penpot workspace"
          className="h-40 w-full"
        />
      ) : null}
      {connection.isError ? (
        <Failure
          title="Could not load Penpot connection"
          retry={() => void connection.refetch()}
        />
      ) : null}

      {connected && externalUrl ? (
        <Card className="min-w-0 overflow-hidden bg-card">
          <CardHeader className="border-b pb-4">
            <CardTitle className="text-base font-semibold">
              Penpot studio
            </CardTitle>
            <CardDescription>
              Connected as {connected.account.name}
            </CardDescription>
            <CardAction className="flex flex-wrap items-center gap-2">
              <Badge
                variant={
                  connected.status === "current" ? "default" : "destructive"
                }
              >
                {statusLabels[connected.status]}
              </Badge>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEmbedOpen((open) => !open)}
              >
                {embedOpen ? "Hide studio" : "Show studio"}
              </Button>
              <a
                href={externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ size: "sm" })}
              >
                Open in Penpot
              </a>
              {canManage ? (
                <Link
                  to="/$workspaceSlug/repositories"
                  params={{ workspaceSlug: workspace.slug }}
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                >
                  Settings
                </Link>
              ) : null}
            </CardAction>
          </CardHeader>
          {embedOpen ? (
            <CardContent className="p-0">
              {sources.isPending ? (
                <div className="flex h-[calc(100dvh-14rem)] min-h-[620px] items-center justify-center text-sm text-muted-foreground">
                  Loading Penpot studio...
                </div>
              ) : (
                <iframe
                  key={externalUrl}
                  title="Penpot workspace"
                  src={externalUrl}
                  className="h-[calc(100dvh-14rem)] min-h-[620px] w-full border-0 bg-background"
                  allow="clipboard-read; clipboard-write"
                />
              )}
            </CardContent>
          ) : null}
        </Card>
      ) : !connection.isPending && !connection.isError ? (
        <Empty variant="outline">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PenToolIcon />
            </EmptyMedia>
            <EmptyTitle>No Penpot instance connected</EmptyTitle>
            <EmptyDescription>
              Connect a Penpot instance in Sources to open or embed it here and
              import design snapshots.
            </EmptyDescription>
          </EmptyHeader>
          {canManage ? (
            <EmptyContent orientation="horizontal">
              <Button
                disabled={connectBuiltIn.isPending}
                onClick={() =>
                  connectBuiltIn.mutate({ workspaceId: workspace.id })
                }
              >
                {connectBuiltIn.isPending ? (
                  <Spinner data-icon="inline-start" />
                ) : null}
                {connectBuiltIn.isPending
                  ? "Connecting..."
                  : "Connect built-in Penpot"}
              </Button>
              <Link
                to="/$workspaceSlug/repositories"
                params={{ workspaceSlug: workspace.slug }}
                className={buttonVariants({ variant: "outline" })}
              >
                Configure manually in Sources
              </Link>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : null}

      {!connected && sources.data?.sources.length === 0 ? null : (
        <section
          aria-labelledby="penpot-sources-heading"
          className="flex min-w-0 flex-col gap-5"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2
                id="penpot-sources-heading"
                className="text-base font-semibold tracking-tight"
              >
                Imported design sources
              </h2>
              <p className="text-sm text-muted-foreground">
                Earlier imports are kept when a sync fails or a file changes.
              </p>
            </div>
            {canManage && connected ? (
              <Link
                to="/$workspaceSlug/repositories"
                params={{ workspaceSlug: workspace.slug }}
                className="text-sm text-primary underline"
              >
                Add files or manage webhooks in Sources
              </Link>
            ) : null}
          </div>
          {sources.isPending ? (
            <ListSkeleton
              label="Loading design sources"
              rows={2}
              rowClassName="h-20"
            />
          ) : null}
          {sources.isError ? (
            <Failure
              title="Could not load design sources"
              retry={() => void sources.refetch()}
            />
          ) : null}
          {sources.data?.sources.length === 0 ? (
            <Empty variant="outline">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <PenToolIcon />
                </EmptyMedia>
                <EmptyTitle>No design sources yet</EmptyTitle>
                <EmptyDescription>
                  {canManage
                    ? "Add a Penpot file in Sources to start importing snapshots."
                    : "Ask a workspace admin to add a Penpot file in Sources."}
                </EmptyDescription>
              </EmptyHeader>
              {canManage ? (
                <EmptyContent>
                  <Link
                    to="/$workspaceSlug/repositories"
                    params={{ workspaceSlug: workspace.slug }}
                    className={buttonVariants({ size: "sm" })}
                  >
                    Add a Penpot file
                  </Link>
                </EmptyContent>
              ) : null}
            </Empty>
          ) : null}
          {sources.data?.sources.map((source) => (
            <Source
              key={source.id}
              workspaceId={workspace.id}
              source={source}
              canManage={canManage}
            />
          ))}
        </section>
      )}
    </div>
  );
}

function Failure({ title, retry }: { title: string; retry?: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>Check access and service availability, then try again.</p>
        {retry ? (
          <Button variant="outline" className="mt-3 w-fit" onClick={retry}>
            Retry
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function UserPenpotCounterpartCard({
  workspaceId,
  workspacePenpotUrl,
}: {
  workspaceId: string;
  workspacePenpotUrl: string | null;
}) {
  const client = useQueryClient();
  const queryKey = concord.getGetApiAccountPenpotQueryKey({ workspaceId });
  const accountQuery = concord.useGetApiAccountPenpot({ workspaceId });
  const [showCredentials, setShowCredentials] = useState(false);
  const [credentials, setCredentials] = useState<{
    email: string;
    password: string | null;
    baseUrl: string;
  } | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [manualToken, setManualToken] = useState("");

  const effectiveBaseUrl =
    workspacePenpotUrl ??
    accountQuery.data?.account?.baseUrl ??
    accountQuery.data?.defaultBaseUrl ??
    "";

  const provision = concord.usePostApiAccountPenpotProvision({
    mutation: {
      onSuccess: async (res) => {
        if (res.teamAccess)
          toast.add({ title: "Added to workspace Penpot team" });
        if (res.credentials) {
          setCredentials(res.credentials);
          setShowCredentials(true);
        }
        await client.invalidateQueries({ queryKey });
      },
    },
  });

  const revealCredentials = concord.usePostApiAccountPenpotCredentials({
    mutation: {
      onSuccess: (res) => {
        setCredentials(res);
        setShowCredentials(true);
      },
    },
  });

  const connectToken = concord.usePutApiAccountPenpot({
    mutation: {
      onSuccess: async () => {
        setManualToken("");
        setShowManual(false);
        await client.invalidateQueries({ queryKey });
      },
    },
  });

  const session = concord.useGetApiSession();
  const isImpersonating = Boolean(session.data?.impersonation);
  const impersonationDisabledTitle = isImpersonating
    ? "Disabled while impersonating another user"
    : undefined;
  const account = accountQuery.data?.account ?? null;
  const teamAccessPending =
    Boolean(workspacePenpotUrl) && provision.data?.teamAccess === false;
  const copy = async (field: "email" | "password", value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.add({ title: `Copied ${field}` });
    } catch {
      toast.add({
        title: "Copy failed",
        description: "Select and copy the value manually.",
      });
    }
  };

  if (accountQuery.isPending) return null;

  return (
    <Card className="bg-card">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base font-semibold">
            Your Penpot account
          </CardTitle>
          {account ? (
            <Badge
              variant={account.status === "active" ? "default" : "destructive"}
              className="capitalize"
            >
              {account.status}
            </Badge>
          ) : (
            <Badge variant="outline">Not linked</Badge>
          )}
        </div>
        <CardDescription>
          {account
            ? `Signed in to Penpot as ${account.penpotFullname} (${account.penpotEmail}). Every Concord user uses their own Penpot counterpart.`
            : "Create your personal Penpot counterpart account so your edits and comments in Penpot are attributed to you."}
        </CardDescription>
        <CardAction className="flex flex-wrap items-center gap-2">
          {!account || account.status === "error" || workspacePenpotUrl ? (
            <Button
              size="sm"
              disabled={
                isImpersonating || provision.isPending || !effectiveBaseUrl
              }
              title={impersonationDisabledTitle}
              onClick={() =>
                provision.mutate({
                  data: effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {},
                  params: { workspaceId },
                })
              }
            >
              {provision.isPending ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              {provision.isPending
                ? "Connecting..."
                : account?.status === "active"
                  ? "Ensure workspace team access"
                  : "Create my Penpot account"}
            </Button>
          ) : null}
          {account?.hasPassword ? (
            <Button
              size="sm"
              variant="outline"
              disabled={isImpersonating || revealCredentials.isPending}
              title={impersonationDisabledTitle}
              onClick={() => {
                if (showCredentials) setShowCredentials(false);
                else if (credentials) setShowCredentials(true);
                else revealCredentials.mutate();
              }}
            >
              {showCredentials ? "Hide login details" : "Penpot login details"}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={isImpersonating}
            title={impersonationDisabledTitle}
            onClick={() => setShowManual((v) => !v)}
          >
            {showManual ? "Cancel" : "Use existing token"}
          </Button>
        </CardAction>
      </CardHeader>
      {provision.isError ||
      teamAccessPending ||
      revealCredentials.isError ||
      connectToken.isError ||
      account?.errorMessage ||
      (showCredentials && credentials) ||
      showManual ? (
        <CardContent className="flex flex-col gap-3 border-t pt-4">
          {provision.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not connect Penpot account</AlertTitle>
              <AlertDescription>{provision.error.message}</AlertDescription>
            </Alert>
          ) : null}
          {teamAccessPending ? (
            <Alert>
              <AlertTitle>Workspace team access pending</AlertTitle>
              <AlertDescription>
                Your Penpot account is linked. Once a workspace admin adds a
                Penpot design file in Sources, select Ensure workspace team
                access again.
              </AlertDescription>
            </Alert>
          ) : null}
          {revealCredentials.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not load credentials</AlertTitle>
              <AlertDescription>
                {revealCredentials.error.message}
              </AlertDescription>
            </Alert>
          ) : null}
          {connectToken.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not link Penpot token</AlertTitle>
              <AlertDescription>{connectToken.error.message}</AlertDescription>
            </Alert>
          ) : null}
          {account?.errorMessage ? (
            <Alert variant="destructive">
              <AlertTitle>Account sync error</AlertTitle>
              <AlertDescription>{account.errorMessage}</AlertDescription>
            </Alert>
          ) : null}
          {showCredentials && credentials ? (
            <div className="flex flex-wrap items-center gap-4 rounded-md border bg-muted/40 px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Email:</span>
                <code className="font-mono">{credentials.email}</code>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs"
                  onClick={() => copy("email", credentials.email)}
                >
                  Copy
                </Button>
              </div>
              {credentials.password ? (
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">Password:</span>
                  <code className="font-mono">{credentials.password}</code>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-xs"
                    onClick={() => copy("password", credentials.password!)}
                  >
                    Copy
                  </Button>
                </div>
              ) : null}
              <a
                href={browserPenpotUrl(credentials.baseUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-auto text-primary underline"
              >
                Sign in to Penpot
              </a>
            </div>
          ) : null}
          {showManual ? (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (manualToken.trim() && effectiveBaseUrl)
                  connectToken.mutate({
                    data: {
                      baseUrl: effectiveBaseUrl,
                      token: manualToken.trim(),
                    },
                  });
              }}
            >
              <Field className="min-w-60 flex-1">
                <FieldLabel htmlFor="user-penpot-token">
                  Personal Penpot access token
                </FieldLabel>
                <Input
                  id="user-penpot-token"
                  type="password"
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  placeholder="Paste your Penpot personal access token..."
                />
              </Field>
              <Button
                type="submit"
                size="sm"
                disabled={
                  !manualToken.trim() ||
                  !effectiveBaseUrl ||
                  connectToken.isPending
                }
              >
                {connectToken.isPending ? "Linking..." : "Save token"}
              </Button>
            </form>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

function useRemovePenpotSource(
  workspaceId: string,
  callbacks?: {
    onSuccess?: () => void;
    onError?: (error: Error) => void;
  },
) {
  const client = useQueryClient();
  return concord.useDeleteApiWorkspacesWorkspaceIdPenpotSourcesSourceId({
    mutation: {
      onSuccess: async () => {
        callbacks?.onSuccess?.();
        await client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdPenpotSourcesQueryKey(
              workspaceId,
            ),
        });
      },
      onError: (err) => {
        callbacks?.onError?.(err);
      },
    },
  });
}

function ConnectionControls({
  workspaceId,
  connection,
}: {
  workspaceId: string;
  connection: PenpotConnection | null;
}) {
  const client = useQueryClient();
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [token, setToken] = useState("");
  const [fileId, setFileId] = useState("");
  const [callback, setCallback] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [disconnectOpen, setDisconnectOpen] = useState(false);

  const sources = concord.useGetApiWorkspacesWorkspaceIdPenpotSources(
    workspaceId,
    {
      query: {
        enabled: Boolean(connection),
      },
    },
  );
  const removeSource = useRemovePenpotSource(workspaceId, {
    onSuccess: () => toast.add({ title: "Design file source removed" }),
    onError: (err) =>
      setError(err.message || "Could not remove design file source."),
  });
  const disconnectPenpot = concord.useDeleteApiWorkspacesWorkspaceIdPenpot({
    mutation: {
      onSuccess: async () => {
        setDisconnectOpen(false);
        setBaseUrl("");
        setToken("");
        setCallback("");
        setMessage("Penpot disconnected.");
        toast.add({ title: "Penpot disconnected" });
        await Promise.all([
          client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdPenpotQueryKey(workspaceId),
          }),
          client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdPenpotSourcesQueryKey(
                workspaceId,
              ),
          }),
        ]);
      },
      onError: (err) => {
        setDisconnectOpen(false);
        setError(
          err instanceof Error ? err.message : "Could not disconnect Penpot.",
        );
      },
    },
  });
  async function act(action: "built-in" | "test" | "save" | "add" | "webhook") {
    if (busy) return;
    setMessage("");
    setError("");
    const credentials = savePenpotConnectionSchema.safeParse({
      baseUrl,
      token,
    });
    if ((action === "test" || action === "save") && !credentials.success) {
      setError(
        "Enter an http(s) URL without credentials or query, and an access token.",
      );
      return;
    }
    if (
      action === "add" &&
      !addPenpotSourceSchema.safeParse({ fileId }).success
    ) {
      setError("Enter a valid Penpot file UUID.");
      return;
    }
    setBusy(action);
    if (action === "built-in" || action === "save" || action === "webhook")
      setCallback("");
    // Secrets bypass the query/mutation cache and live only in this workspace's mounted form.
    try {
      if (action === "built-in") {
        const result =
          await concord.postApiWorkspacesWorkspaceIdPenpotBuiltIn(workspaceId);
        if (!result.connection)
          throw new Error("Penpot did not return a connection.");
        setBaseUrl(result.connection.baseUrl);
        setToken("");
        setMessage(
          `Connected built-in Penpot as ${result.connection.account.name}.`,
        );
        toast.add({
          title: `Connected built-in Penpot as ${result.connection.account.name}`,
        });
        await client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdPenpotQueryKey(workspaceId),
        });
      } else if (action === "test") {
        const result = await concord.postApiWorkspacesWorkspaceIdPenpotTest(
          workspaceId,
          credentials.data!,
        );
        setMessage(
          `Connected as ${result.account.name}. Credentials have not been saved.`,
        );
      } else if (action === "save") {
        await concord.putApiWorkspacesWorkspaceIdPenpot(
          workspaceId,
          credentials.data!,
        );
        setToken("");
        setMessage(
          "Connection saved. Any previous callback URL is now invalid.",
        );
        await client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdPenpotQueryKey(workspaceId),
        });
      } else if (action === "add") {
        await concord.postApiWorkspacesWorkspaceIdPenpotSources(workspaceId, {
          fileId,
        });
        setFileId("");
        setMessage("File added. Synchronization requested.");
        await client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdPenpotSourcesQueryKey(
              workspaceId,
            ),
        });
      } else {
        const result = await concord.postApiWorkspacesWorkspaceIdPenpotWebhook(
          workspaceId,
          { cache: "no-store" },
        );
        setCallback(result.url);
        setMessage("New callback URL generated. The previous URL is invalid.");
      }
    } catch (err) {
      setError(
        action === "built-in"
          ? err instanceof Error && err.message
            ? err.message
            : "Could not connect built-in Penpot. Check that the Penpot containers are running."
          : `${action === "test" ? "Connection test" : action === "save" ? "Connection save" : action === "add" ? "Adding file" : "Callback generation"} failed. Check access and service availability, then retry.`,
      );
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {!connection ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/80 bg-muted/30 p-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">
              Use Concord&apos;s built-in Penpot
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Automatically connect this workspace to the local Penpot instance
              without creating a manual token.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={Boolean(busy)}
            onClick={() => void act("built-in")}
          >
            {busy === "built-in" ? <Spinner data-icon="inline-start" /> : null}
            {busy === "built-in" ? "Connecting..." : "Connect built-in Penpot"}
          </Button>
        </div>
      ) : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void act("save");
        }}
      >
        <FieldGroup className="gap-3.5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel
                htmlFor="penpot-url"
                className="text-xs text-muted-foreground"
              >
                Instance URL
              </FieldLabel>
              <Input
                id="penpot-url"
                type="url"
                required
                maxLength={2048}
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  setMessage("");
                }}
                disabled={Boolean(busy)}
                placeholder="https://design.example"
                className="h-8 font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel
                htmlFor="penpot-token"
                className="text-xs text-muted-foreground"
              >
                Access token
              </FieldLabel>
              <Input
                id="penpot-token"
                type="password"
                autoComplete="off"
                required
                maxLength={4096}
                value={token}
                onChange={(event) => {
                  setToken(event.target.value);
                  setMessage("");
                }}
                disabled={Boolean(busy)}
                className="h-8 text-xs"
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
            <p className="text-xs text-muted-foreground">
              Tokens are encrypted and never shown again. Enter one to test or
              replace.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void act("test")}
              >
                {busy === "test" ? "Testing..." : "Test connection"}
              </Button>
              <Button type="submit" size="sm" disabled={Boolean(busy)}>
                {busy === "save" ? "Saving..." : "Save connection"}
              </Button>
            </div>
          </div>
        </FieldGroup>
      </form>
      <div className="border-t border-border/70 pt-5 space-y-4">
        <Alert>
          <AlertTitle>Callback URL is a secret</AlertTitle>
          <AlertDescription>
            Generate it only when ready to configure Penpot. It is shown once
            and is not stored in this browser. Rotating the callback or
            re-saving the connection invalidates the old callback URL. Keep it
            out of logs and shared documents.
          </AlertDescription>
        </Alert>
        {connection ? (
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                Webhook callback
              </p>
              <Button
                className="w-fit"
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void act("webhook")}
              >
                {busy === "webhook"
                  ? "Generating..."
                  : "Generate new callback URL"}
              </Button>
              {callback ? (
                <FieldGroup className="gap-2.5 pt-1">
                  <Field>
                    <FieldLabel
                      htmlFor="penpot-callback"
                      className="text-xs text-muted-foreground"
                    >
                      One-time callback URL
                    </FieldLabel>
                    <Textarea
                      id="penpot-callback"
                      readOnly
                      value={callback}
                      autoComplete="off"
                      spellCheck={false}
                      className="min-w-0 break-all font-mono text-xs"
                    />
                  </Field>
                  <Button
                    className="w-fit"
                    size="sm"
                    variant="outline"
                    onClick={() => setCallback("")}
                  >
                    Hide callback URL
                  </Button>
                </FieldGroup>
              ) : null}
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act("add");
              }}
            >
              <FieldGroup className="grid grid-cols-1 items-end gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
                <Field>
                  <FieldLabel
                    htmlFor="penpot-file"
                    className="text-xs text-muted-foreground"
                  >
                    File UUID
                  </FieldLabel>
                  <Input
                    id="penpot-file"
                    value={fileId}
                    onChange={(event) => setFileId(event.target.value.trim())}
                    required
                    disabled={Boolean(busy)}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    className="h-8 font-mono text-xs"
                  />
                </Field>
                <Button
                  className="w-fit"
                  size="sm"
                  type="submit"
                  disabled={Boolean(busy)}
                >
                  {busy === "add" ? "Adding..." : "Add file"}
                </Button>
              </FieldGroup>
            </form>
          </div>
        ) : null}
        {connection && sources.data && sources.data.sources.length > 0 ? (
          <div className="space-y-2 border-t border-border/70 pt-4">
            <p className="text-xs font-medium text-muted-foreground">
              Imported design files ({sources.data.sources.length})
            </p>
            <ul className="divide-y divide-border/70 rounded-md border border-border/80">
              {sources.data.sources.map((source) => {
                const removingThis =
                  removeSource.isPending &&
                  removeSource.variables?.sourceId === source.id;
                return (
                  <li
                    key={source.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {source.name}
                      </p>
                      <p className="truncate font-mono text-[0.7rem] text-muted-foreground">
                        {source.fileId}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost-destructive"
                      disabled={removeSource.isPending || Boolean(busy)}
                      onClick={() =>
                        removeSource.mutate({
                          workspaceId,
                          sourceId: source.id,
                        })
                      }
                    >
                      {removingThis ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <Trash2Icon className="size-3.5" />
                      )}
                      Remove
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        {connection ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-4">
            <p className="text-xs text-muted-foreground">
              Disconnecting removes this workspace&apos;s Penpot credentials,
              webhooks, and imported file sources.
            </p>
            <Dialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
              <DialogTrigger
                render={
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost-destructive"
                    disabled={disconnectPenpot.isPending || Boolean(busy)}
                  />
                }
              >
                <UnlinkIcon className="size-3.5" />
                Disconnect Penpot
              </DialogTrigger>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Disconnect Penpot?</DialogTitle>
                  <DialogDescription>
                    This removes the workspace&apos;s Penpot connection,
                    invalidates webhook callbacks, and deletes imported file
                    sources and snapshots. You can reconnect Penpot at any time.
                  </DialogDescription>
                </DialogHeader>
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
                    disabled={disconnectPenpot.isPending}
                    onClick={() => disconnectPenpot.mutate({ workspaceId })}
                  >
                    {disconnectPenpot.isPending
                      ? "Disconnecting..."
                      : "Disconnect Penpot"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        ) : null}
      </div>
      {message ? (
        <p role="status" className="text-sm font-medium text-success">
          {message}
        </p>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Penpot request failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function Source({
  workspaceId,
  source,
  canManage,
}: {
  workspaceId: string;
  source: PenpotSource;
  canManage: boolean;
}) {
  const client = useQueryClient();
  const [removeOpen, setRemoveOpen] = useState(false);
  const sync =
    concord.usePostApiWorkspacesWorkspaceIdPenpotSourcesSourceIdSynchronize({
      mutation: {
        onSuccess: () =>
          client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdPenpotSourcesQueryKey(
                workspaceId,
              ),
          }),
      },
    });
  const remove = useRemovePenpotSource(workspaceId, {
    onSuccess: () => {
      setRemoveOpen(false);
      toast.add({ title: `Removed ${source.name}` });
    },
  });
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const snapshots =
    concord.useGetApiWorkspacesWorkspaceIdPenpotSourcesSourceIdSnapshots(
      workspaceId,
      source.id,
      {
        query: {
          queryKey: [
            ...concord.getGetApiWorkspacesWorkspaceIdPenpotSourcesSourceIdSnapshotsQueryKey(
              workspaceId,
              source.id,
            ),
            source.currentSnapshotId,
          ],
          refetchInterval: 10_000,
        },
      },
    );
  function synchronize() {
    sync.mutate({ workspaceId, sourceId: source.id });
  }
  return (
    <Card
      className="min-w-0 rounded-sm"
      aria-label={`Design source ${source.name}`}
    >
      <CardHeader>
        <CardTitle>
          <h3 className="text-base font-semibold tracking-tight">
            {source.name}
          </h3>
        </CardTitle>
        <CardDescription>{source.fileId}</CardDescription>
        <div className="flex flex-wrap gap-3">
          <Badge
            variant={
              source.status === "current"
                ? "default"
                : source.status === "stale"
                  ? "outline"
                  : "destructive"
            }
          >
            {statusLabels[source.status]}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        {source.sourceUrl ? (
          <SourceLink url={source.sourceUrl}>Open file in Penpot</SourceLink>
        ) : null}
        <p className="text-sm text-muted-foreground">
          {source.synchronizedAt
            ? `Last synchronized ${new Date(source.synchronizedAt).toLocaleString()}`
            : "Not yet synchronized"}
        </p>
        {source.errorCode ? (
          <Alert variant="destructive">
            <AlertTitle>Synchronization needs attention</AlertTitle>
            <AlertDescription>
              {source.errorCode.replaceAll("_", " ")}. Prior snapshots remain
              available.
            </AlertDescription>
          </Alert>
        ) : null}
        {canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              className="w-fit"
              variant="outline"
              disabled={sync.isPending || remove.isPending}
              onClick={synchronize}
            >
              {sync.isPending
                ? "Requesting synchronization..."
                : source.status === "failed" || source.status === "unavailable"
                  ? "Retry synchronization"
                  : "Synchronize now"}
            </Button>
            <Dialog open={removeOpen} onOpenChange={setRemoveOpen}>
              <DialogTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-destructive"
                    className="w-fit"
                    disabled={sync.isPending || remove.isPending}
                  />
                }
              >
                <Trash2Icon className="size-3.5" />
                Remove source
              </DialogTrigger>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Remove {source.name}?</DialogTitle>
                  <DialogDescription>
                    This removes the imported Penpot file source and its saved
                    snapshots from this workspace. The file in Penpot is not
                    affected.
                  </DialogDescription>
                </DialogHeader>
                {remove.isError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Could not remove source</AlertTitle>
                    <AlertDescription>{remove.error.message}</AlertDescription>
                  </Alert>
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
                    disabled={remove.isPending}
                    onClick={() =>
                      remove.mutate({ workspaceId, sourceId: source.id })
                    }
                  >
                    {remove.isPending ? "Removing..." : "Remove source"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        ) : null}
        {sync.isSuccess ? (
          <p role="status">
            Synchronization requested. Source status refreshes automatically.
          </p>
        ) : null}
        {sync.isError ? (
          <Failure
            title="Could not request synchronization"
            retry={synchronize}
          />
        ) : null}
        <h4 className="text-sm font-semibold">Saved versions</h4>
        {snapshots.isPending ? <p role="status">Loading snapshots...</p> : null}
        {snapshots.isError ? (
          <Failure
            title="Could not load snapshots"
            retry={() => void snapshots.refetch()}
          />
        ) : null}
        {snapshots.data?.snapshots.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No snapshots imported yet.
          </p>
        ) : null}
        {snapshots.data?.snapshots.map((snapshot) => (
          <details key={snapshot.id} className="min-w-0 border-t pt-4">
            <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline text-sm">
              {revisionLabel(snapshot.sourceRevision)}
              {snapshot.id === source.currentSnapshotId
                ? " / Current snapshot"
                : " / Prior snapshot"}{" "}
              / {new Date(snapshot.createdAt).toLocaleString()}
            </summary>
            <dl className="my-4 grid min-w-0 gap-3 text-xs">
              {[
                ["Snapshot ID", snapshot.id],
                [
                  "External snapshot ID",
                  snapshot.externalSnapshotId ?? "Live file import",
                ],
                ["Checksum", snapshot.checksum],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-mono">{value}</dd>
                </div>
              ))}
            </dl>
            <SourceLink url={snapshot.sourceUrl}>
              Open snapshot source in Penpot
            </SourceLink>
            <ul className="mt-4 flex min-w-0 flex-col gap-4">
              {snapshot.objects.map((object, index) => {
                const backlinks = (
                  snapshots.data?.linkedArtifacts ?? []
                ).filter(
                  (item) =>
                    item.snapshotId === snapshot.id &&
                    item.objectId === object.id,
                );
                return (
                  <li
                    key={`${object.kind}-${object.id}-${index}`}
                    className="border-l-2 border-primary pl-3"
                  >
                    <Badge variant="outline">{object.kind}</Badge>
                    <p className="mt-2">
                      <SourceLink url={object.sourceUrl}>
                        {object.name}
                      </SourceLink>
                    </p>
                    <p className="font-mono text-xs">ID: {object.id}</p>
                    {object.pageId ? (
                      <p className="font-mono text-xs">Page: {object.pageId}</p>
                    ) : null}
                    {backlinks.length > 0 ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-[0.7rem] font-medium text-muted-foreground">
                          Linked to:
                        </span>
                        {backlinks.map((item) => (
                          <Link
                            key={`${item.path}:${item.source}`}
                            to="/$workspaceSlug/artifacts/$"
                            params={{ workspaceSlug, _splat: item.path }}
                            className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                          >
                            <span className="text-[0.65rem] uppercase text-muted-foreground">
                              {item.type}
                            </span>
                            <span className="max-w-52 truncate font-medium">
                              {item.title}
                            </span>
                          </Link>
                        ))}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {snapshot.objects.length === 0 ? (
              <p>No supported objects in this snapshot.</p>
            ) : null}
          </details>
        ))}
      </CardContent>
    </Card>
  );
}

function revisionLabel(raw: string) {
  try {
    const value: unknown = JSON.parse(raw);
    if (
      Array.isArray(value) &&
      Number.isSafeInteger(value[0]) &&
      value[0] >= 0 &&
      Number.isSafeInteger(value[1]) &&
      value[1] >= 0
    )
      return `Revision ${value[0]} / version ${value[1]}`;
  } catch {
    /* Unknown revision encodings remain opaque. */
  }
  return "Imported revision";
}

function SourceLink({
  url,
  children,
}: {
  url: string;
  children: React.ReactNode;
}) {
  const resolved = browserPenpotUrl(url);
  try {
    const parsed = new URL(resolved);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    )
      return <span>{children}</span>;
  } catch {
    return <span>{children}</span>;
  }
  return (
    <a
      href={resolved}
      target="_blank"
      rel="noopener noreferrer"
      className="wrap-anywhere text-sm text-primary underline"
    >
      {children}
    </a>
  );
}
