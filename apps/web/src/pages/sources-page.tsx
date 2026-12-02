import { lazy, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CommandAccessPolicy,
  ForgejoAccount,
  ForgejoConnection,
  ForgejoRepositorySummary,
  RepositoryConnection,
  RepositoryKind,
  SaveForgejoConnection,
  SaveRepositoryConnection,
  Workspace,
} from "@concord/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  deleteApiWorkspacesWorkspaceIdRepositoriesKind,
  getApiWorkspaces,
  getApiWorkspacesWorkspaceIdCommandAccessPolicy,
  getApiWorkspacesWorkspaceIdForgejo,
  getApiWorkspacesWorkspaceIdForgejoRepositories,
  getApiWorkspacesWorkspaceIdRepositories,
  patchApiWorkspacesWorkspaceId,
  postApiWorkspacesWorkspaceIdForgejoRepositories,
  postApiWorkspacesWorkspaceIdForgejoTest,
  postApiWorkspacesWorkspaceIdRepositoriesKindSynchronize,
  putApiWorkspacesWorkspaceIdCommandAccessPolicy,
  putApiWorkspacesWorkspaceIdForgejo,
  putApiWorkspacesWorkspaceIdRepositoriesKind,
} from "@/api/generated/concord";
import { ApiError, api } from "@/lib/api-client";
import {
  pagePad,
  repositoryStatusCopy,
  RequestErrorAlert,
  statusVariant,
  WorkspaceShell,
} from "@/lib/page-primitives";

const PenpotSettingsCard = lazy(() => import("@/penpot").then((m) => ({ default: m.PenpotSettingsCard })));

const repositoryKinds: { kind: RepositoryKind; title: string; description: string }[] = [
  { kind: "context", title: "Context repository", description: "Stories, decisions and design notes." },
  { kind: "primary_application", title: "Primary application", description: "The code your team ships." },
];

export function RepositoriesPage({ workspaceId }: { workspaceId: string }) {
  const client = useQueryClient();
  const workspaces = useQuery({
    queryKey: ["workspaces"],
    queryFn: ({ signal }) => getApiWorkspaces({ signal }) as Promise<Workspace[]>,
  });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const canManage = workspace?.actions.includes("repositories.manage") ?? false;
  const repositories = useQuery({
    queryKey: ["workspaces", workspaceId, "repositories"],
    queryFn: ({ signal }) => getApiWorkspacesWorkspaceIdRepositories(workspaceId, { signal }) as Promise<RepositoryConnection[]>,
    refetchInterval: 2_000,
  });
  const forgejoKey = ["workspaces", workspaceId, "forgejo"] as const;
  const forgejoRepositoriesKey = [...forgejoKey, "repositories"] as const;
  const forgejo = useQuery({
    queryKey: forgejoKey,
    queryFn: ({ signal }) => getApiWorkspacesWorkspaceIdForgejo(workspaceId, { signal }) as Promise<ForgejoConnection>,
    retry: false,
  });
  const accessibleRepositories = useQuery({
    queryKey: forgejoRepositoriesKey,
    queryFn: ({ signal }) => getApiWorkspacesWorkspaceIdForgejoRepositories(workspaceId, { signal }) as Promise<ForgejoRepositorySummary[]>,
    enabled: false,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "repositories"] });
  const save = useMutation({
    mutationFn: ({ kind, input }: { kind: RepositoryKind; input: SaveRepositoryConnection }) =>
      putApiWorkspacesWorkspaceIdRepositoriesKind(workspaceId, kind, input) as Promise<RepositoryConnection>,
    onSuccess: refresh,
  });
  const synchronize = useMutation({
    mutationFn: (kind: RepositoryKind) =>
      postApiWorkspacesWorkspaceIdRepositoriesKindSynchronize(workspaceId, kind) as Promise<RepositoryConnection>,
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (kind: RepositoryKind) => deleteApiWorkspacesWorkspaceIdRepositoriesKind(workspaceId, kind),
    onSuccess: refresh,
  });
  const testForgejo = useMutation({
    mutationFn: (input: SaveForgejoConnection) =>
      postApiWorkspacesWorkspaceIdForgejoTest(workspaceId, input) as Promise<ForgejoAccount>,
    onSettled: () => client.invalidateQueries({ queryKey: forgejoKey }),
  });
  const saveForgejo = useMutation({
    mutationFn: (input: SaveForgejoConnection) =>
      putApiWorkspacesWorkspaceIdForgejo(workspaceId, input) as Promise<ForgejoConnection>,
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: forgejoKey }),
        client.resetQueries({ queryKey: forgejoRepositoriesKey }),
        refresh(),
      ]);
    },
  });
  const connectForgejo = useMutation({
    mutationFn: ({ kind, externalRepositoryId }: { kind: RepositoryKind; externalRepositoryId: number }) =>
      postApiWorkspacesWorkspaceIdForgejoRepositories(workspaceId, { kind, externalRepositoryId }) as Promise<RepositoryConnection>,
    onSuccess: async () => {
      await Promise.all([
        refresh(),
        client.invalidateQueries({ queryKey: forgejoKey }),
        client.invalidateQueries({ queryKey: forgejoRepositoriesKey }),
      ]);
    },
  });
  const savePublicationMode = useMutation({
    mutationFn: (contextPublicationMode: Workspace["contextPublicationMode"]) =>
      patchApiWorkspacesWorkspaceId(workspaceId, { contextPublicationMode }) as Promise<Workspace>,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["workspaces"] });
    },
  });
  const error = repositories.error ?? save.error ?? synchronize.error ?? remove.error;
  const forgejoMissing = forgejo.error instanceof ApiError && forgejo.error.status === 404;
  return (
    <WorkspaceShell workspace={workspace} active="repositories">
      <section className={`${pagePad} max-w-6xl`}>
        <h1 className="sr-only">Sources</h1>
        <p className="max-w-[68ch] text-sm leading-6 text-muted-foreground">Each operation uses the recorded commit, even if its branch moves later. Platform-owned repositories stay in place if replaced or removed.</p>
        {error ? <div className="mt-6"><RequestErrorAlert error={error} /></div> : null}
        <ForgejoCard
          connection={forgejo.data}
          managedRepositories={(repositories.data ?? []).filter((repo) => repo.provider?.type === "forgejo")}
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
        <PublicationPolicyCard workspace={workspace} forgejo={forgejo.data} contextRepository={repositories.data?.find((item) => item.kind === "context")} save={savePublicationMode} />
        {workspace?.actions.includes("workspace.setup") && <CommandAccessPolicyCard key={workspaceId} workspaceId={workspaceId} />}
        <div className="mt-10 grid grid-cols-1 gap-5 xl:grid-cols-2">
          {repositoryKinds.map(({ kind, title, description }) => {
            const connection = repositories.data?.find((item) => item.kind === kind);
            return (
              <article className="repository-card min-w-0" key={kind}>
                <Card className="h-full bg-card">
                  <CardHeader className="border-b pb-5">
                    <CardTitle className="text-lg font-semibold tracking-tight">{title}</CardTitle>
                    <CardDescription>{description}</CardDescription>
                    <CardAction>
                      <Badge role="status" variant={statusVariant(connection?.status ?? "empty")}>
                        {connection ? repositoryStatusCopy[connection.status] : "Not connected"}
                      </Badge>
                    </CardAction>
                  </CardHeader>
                  <CardContent>
                    {connection ? (
                      <dl className="my-1">
                        {[
                          ["Repository", connection.url],
                          ["Provider", connection.provider ? `Forgejo, ${connection.provider.fullName}` : "Generic Git"],
                          ["Reference", connection.ref],
                          ["Pinned revision", connection.revision ?? "Pending first synchronization"],
                          ["Source time", connection.sourceTimestamp ? new Date(connection.sourceTimestamp).toLocaleString() : "Not recorded"],
                          ["Last checked", connection.synchronizedAt ? new Date(connection.synchronizedAt).toLocaleString() : "Not yet"],
                          ["Error code", connection.errorCode],
                        ].filter(([, value]) => value !== null).map(([term, value]) => (
                          <div key={term} className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[115px_minmax(0,1fr)]">
                            <dt className="text-xs text-muted-foreground">{term}</dt>
                            <dd className={`min-w-0 wrap-anywhere text-xs ${term === "Pinned revision" && value !== "Pending first synchronization" ? "font-mono text-pin" : term === "Error code" ? "font-mono text-destructive" : ""}`}>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <p className="my-4 text-sm leading-6 text-muted-foreground">Register this source to check access and record its first commit.</p>
                    )}
                    {canManage && forgejo.data && connection?.provider?.connectionId !== forgejo.data.id ? (
                      <ForgejoRepositoryForm kind={kind} repositories={accessibleRepositories.data} loading={accessibleRepositories.isFetching} connect={connectForgejo} />
                    ) : null}
                    {canManage ? <RepositoryForm kind={kind} connection={connection} save={save} separated={Boolean(forgejo.data)} /> : null}
                  </CardContent>
                  {canManage && connection ? (
                    <CardFooter className="gap-3 rounded-none bg-transparent">
                      <Button variant="outline" disabled={synchronize.isPending} onClick={() => synchronize.mutate(kind)}>Synchronize</Button>
                      <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(kind)}>Remove</Button>
                    </CardFooter>
                  ) : null}
                </Card>
              </article>
            );
          })}
        </div>
        {workspace?.capabilities.includes("design") ? <PenpotSettingsCard workspace={workspace} request={api} /> : null}
      </section>
    </WorkspaceShell>
  );
}

function CommandAccessPolicyCard({ workspaceId }: { workspaceId: string }) {
  const client = useQueryClient();
  const key = ["workspaces", workspaceId, "command-access-policy"];
  const policy = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getApiWorkspacesWorkspaceIdCommandAccessPolicy(workspaceId, { signal }) as Promise<CommandAccessPolicy>,
  });
  const save = useMutation({
    mutationFn: (data: CommandAccessPolicy) =>
      putApiWorkspacesWorkspaceIdCommandAccessPolicy(workspaceId, data) as Promise<CommandAccessPolicy>,
    onSuccess: (data) => {
      client.setQueryData(key, data);
      toast.add({ title: "Command access policy saved" });
    },
  });
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Command access policy</CardTitle>
        <CardDescription>List the destinations and secret names commands may request. Listing an entry does not grant access. Leave a list empty to allow no requests of that kind.</CardDescription>
      </CardHeader>
      <CardContent>
        {policy.data && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const lines = (name: string) => String(form.get(name)).split("\n").map((line) => line.trim()).filter(Boolean);
              save.mutate({ destinations: lines("destinations"), secretNames: lines("secretNames") });
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="command-destinations">HTTPS origins (one per line)</FieldLabel>
                <Textarea id="command-destinations" name="destinations" defaultValue={policy.data.destinations.join("\n")} placeholder="https://packages.example.org" />
              </Field>
              <Field>
                <FieldLabel htmlFor="command-secrets">Secret names (one per line, never values)</FieldLabel>
                <Textarea id="command-secrets" name="secretNames" defaultValue={policy.data.secretNames.join("\n")} placeholder="PACKAGE_READ_TOKEN" />
              </Field>
              <Button type="submit" className="w-fit" disabled={save.isPending}>Save command access policy</Button>
            </FieldGroup>
          </form>
        )}
        {(policy.error || save.error) && <RequestErrorAlert error={(policy.error ?? save.error)!} />}
      </CardContent>
    </Card>
  );
}

function PublicationPolicyCard({
  workspace,
  forgejo,
  contextRepository,
  save,
}: {
  workspace: Workspace | undefined;
  forgejo: ForgejoConnection | undefined;
  contextRepository: RepositoryConnection | undefined;
  save: ReturnType<typeof useMutation<Workspace, Error, Workspace["contextPublicationMode"]>>;
}) {
  const reviewAvailable = forgejo?.status === "current" && contextRepository?.status === "current" && Boolean(contextRepository.revision) && contextRepository.provider?.connectionId === forgejo.id;
  const currentMode = workspace?.contextPublicationMode ?? "direct";
  const canChange = workspace?.actions.includes("workspace.setup") ?? false;
  return (
    <Card className="mt-5 bg-card">
      <CardHeader className="border-b pb-5">
        <CardTitle className="text-lg font-semibold tracking-tight">{currentMode === "forgejo_review" ? "Forgejo review required" : "Direct publication"}</CardTitle>
        <CardDescription>{currentMode === "forgejo_review" ? "Validated drafts create a branch and pull request. Context becomes authoritative only after Forgejo reports the merge." : "Checked drafts are committed straight to the context repository."}</CardDescription>
        <CardAction><Badge role="status" variant="outline">{currentMode === "forgejo_review" ? "Review" : "Direct"}</Badge></CardAction>
      </CardHeader>
      <CardContent>
        {canChange ? (
          <form onSubmit={(event) => { event.preventDefault(); save.mutate(String(new FormData(event.currentTarget).get("contextPublicationMode")) as Workspace["contextPublicationMode"]); }}>
            <FieldGroup className="grid grid-cols-1 items-end gap-4 lg:grid-cols-[minmax(260px,.7fr)_minmax(0,1fr)_auto]">
              <Field>
                <FieldLabel htmlFor="context-publication-mode">How drafts are published</FieldLabel>
                <NativeSelect id="context-publication-mode" name="contextPublicationMode" defaultValue={currentMode} key={currentMode} className="w-full">
                  <NativeSelectOption value="direct">Publish directly</NativeSelectOption>
                  <NativeSelectOption value="forgejo_review" disabled={!reviewAvailable}>Require Forgejo review</NativeSelectOption>
                </NativeSelect>
              </Field>
              <p className="text-sm leading-6 text-muted-foreground">{reviewAvailable ? "Forgejo review is available." : "To require review, connect the context repository through Forgejo."}</p>
              <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving..." : "Save policy"}</Button>
            </FieldGroup>
            {save.isError ? <div className="mt-5"><RequestErrorAlert error={save.error} /></div> : null}
          </form>
        ) : (
          <p className="text-sm leading-6 text-muted-foreground">Only a workspace owner can change this policy.</p>
        )}
      </CardContent>
    </Card>
  );
}

function ForgejoCard({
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
  connection: ForgejoConnection | undefined;
  managedRepositories: RepositoryConnection[];
  loadError: Error | null;
  canManage: boolean;
  loading: boolean;
  test: ReturnType<typeof useMutation<ForgejoAccount, Error, SaveForgejoConnection>>;
  save: ReturnType<typeof useMutation<ForgejoConnection, Error, SaveForgejoConnection>>;
  repositories: ReturnType<typeof useQuery<ForgejoRepositorySummary[], Error>>;
  onLoadRepositories: () => Promise<void>;
}) {
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [showExternalForm, setShowExternalForm] = useState(false);
  useEffect(() => { if (connection) setBaseUrl(connection.baseUrl); }, [connection]);
  const mutationError = loadError ?? test.error ?? save.error ?? repositories.error;
  const usingManaged = !connection && managedRepositories.length > 0;
  const formVisible = !usingManaged || showExternalForm;
  return (
    <Card className="mt-10 bg-card">
      <CardHeader className="border-b pb-5">
        <CardTitle className="text-lg font-semibold tracking-tight">Forgejo connection</CardTitle>
        <CardDescription>
          {usingManaged
            ? "Repositories are hosted on Concord's built-in Forgejo instance. Connect an external Forgejo account only if you want to import repositories from another server."
            : "One Forgejo account gives Concord access to your repositories."}
        </CardDescription>
        <CardAction>
          <Badge role="status" variant={usingManaged ? "default" : statusVariant(connection?.status ?? "empty")}>
            {connection ? repositoryStatusCopy[connection.status] : usingManaged ? "Managed (built-in)" : "Not connected"}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className={formVisible ? "grid grid-cols-1 gap-8 pt-5 lg:grid-cols-[minmax(0,.8fr)_minmax(320px,1.2fr)]" : "flex flex-wrap items-center justify-between gap-4 pt-5"}>
        <div>
          {connection ? (
            <dl>
              {[
                ["Account", connection.account.username],
                ["Base URL", connection.baseUrl],
                ["Credential", connection.credentialConfigured ? "Configured" : "Not configured"],
                ["Updated", new Date(connection.updatedAt).toLocaleString()],
                ["Error code", connection.errorCode],
              ].filter(([, value]) => value !== null).map(([term, value]) => (
                <div key={term} className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[105px_minmax(0,1fr)]">
                  <dt className="text-xs text-muted-foreground">{term}</dt>
                  <dd className={`wrap-anywhere text-xs ${term === "Error code" ? "font-mono text-destructive" : ""}`}>{value}</dd>
                </div>
              ))}
            </dl>
          ) : usingManaged ? (
            <div className="flex flex-col gap-1">
              <p className="text-sm text-foreground">Using built-in Forgejo for {managedRepositories.map((r) => r.provider?.fullName).filter(Boolean).join(" and ")}.</p>
              <p className="text-xs text-muted-foreground">No external Forgejo token is needed unless you want to bring your own Forgejo server.</p>
            </div>
          ) : (
            <p className="text-sm leading-6 text-muted-foreground">{loading ? "Loading Forgejo connection..." : "No Forgejo account is connected to this workspace."}</p>
          )}
        </div>
        {canManage && usingManaged && !showExternalForm ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setShowExternalForm(true)}>
            Connect external Forgejo
          </Button>
        ) : null}
        {canManage && formVisible ? (
          <form onSubmit={(event) => { event.preventDefault(); const input = { baseUrl, token }; const submitter = (event.nativeEvent as SubmitEvent).submitter; const action = submitter instanceof HTMLButtonElement ? submitter.value : "save"; if (action === "test") test.mutate(input); else save.mutate(input, { onSuccess: () => setToken("") }); }}>
            <FieldGroup>
              <Field><FieldLabel htmlFor="forgejo-base-url">Forgejo base URL</FieldLabel><Input id="forgejo-base-url" type="url" value={baseUrl} onChange={(event) => { setBaseUrl(event.target.value); test.reset(); }} placeholder="https://forgejo.example.com" required /></Field>
              <Field><FieldLabel htmlFor="forgejo-token">{connection ? "New access token" : "Access token"}</FieldLabel><Input id="forgejo-token" type="password" value={token} onChange={(event) => { setToken(event.target.value); test.reset(); }} autoComplete="new-password" required /></Field>
              {test.data ? <p role="status" className="text-sm text-success">Connection succeeded for {test.data.username}.</p> : null}
              {mutationError ? <RequestErrorAlert error={mutationError} /> : null}
              <div className="flex flex-col gap-3 sm:flex-row">
                <Button type="submit" name="action" value="test" variant="outline" disabled={test.isPending || save.isPending}>{test.isPending ? "Testing..." : "Test connection"}</Button>
                <Button type="submit" name="action" value="save" disabled={test.isPending || save.isPending}>{save.isPending ? "Saving..." : "Save connection"}</Button>
                {connection ? <Button type="button" variant="outline" disabled={repositories.isFetching} onClick={onLoadRepositories}>{repositories.isFetching ? "Loading..." : "Load accessible repositories"}</Button> : null}
                {usingManaged ? <Button type="button" variant="ghost" onClick={() => setShowExternalForm(false)}>Cancel</Button> : null}
              </div>
              {repositories.isSuccess ? <p role="status" className="text-sm text-muted-foreground">{repositories.data.length} accessible {repositories.data.length === 1 ? "repository" : "repositories"} loaded.</p> : null}
            </FieldGroup>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ForgejoRepositoryForm({
  kind,
  repositories,
  loading,
  connect,
}: {
  kind: RepositoryKind;
  repositories: ForgejoRepositorySummary[] | undefined;
  loading: boolean;
  connect: ReturnType<typeof useMutation<RepositoryConnection, Error, { kind: RepositoryKind; externalRepositoryId: number }>>;
}) {
  return (
    <form className="border-t pt-5" onSubmit={(event) => { event.preventDefault(); const externalRepositoryId = Number(new FormData(event.currentTarget).get("forgejoRepository")); connect.mutate({ kind, externalRepositoryId }); }}>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${kind}-forgejo-repository`}>Forgejo repository</FieldLabel>
          <NativeSelect className="w-full" id={`${kind}-forgejo-repository`} name="forgejoRepository" required disabled={loading || !repositories?.length}>
            <NativeSelectOption value="">{loading ? "Loading repositories..." : repositories ? "Choose a repository" : "Load accessible repositories above"}</NativeSelectOption>
            {repositories?.map((repository) => <NativeSelectOption key={repository.externalRepositoryId} value={repository.externalRepositoryId}>{repository.fullName} · {repository.defaultBranch}</NativeSelectOption>)}
          </NativeSelect>
        </Field>
        {connect.isError && connect.variables?.kind === kind ? <RequestErrorAlert error={connect.error} /> : null}
        <Button type="submit" className="w-fit" disabled={connect.isPending || !repositories?.length}>{connect.isPending && connect.variables?.kind === kind ? "Connecting..." : "Connect Forgejo repository"}</Button>
      </FieldGroup>
    </form>
  );
}

function RepositoryForm({
  kind,
  connection,
  save,
  separated = false,
}: {
  kind: RepositoryKind;
  connection: RepositoryConnection | undefined;
  save: ReturnType<typeof useMutation<RepositoryConnection, Error, { kind: RepositoryKind; input: SaveRepositoryConnection }>>;
  separated?: boolean;
}) {
  const [clearCredential, setClearCredential] = useState(false);
  return (
    <form
      className={`${separated ? "mt-5" : "border-t pt-5"}`}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const token = String(data.get("token") ?? "");
        const username = String(data.get("username") ?? "");
        save.mutate({ kind, input: { url: String(data.get("url")), ref: String(data.get("ref")), credential: token ? { token, ...(username ? { username } : {}) } : undefined, clearCredential } });
      }}
    >
      <FieldGroup>
        {separated ? <FieldSeparator>Or connect generic Git</FieldSeparator> : null}
        <Field><FieldLabel htmlFor={`${kind}-url`}>Repository URL</FieldLabel><Input id={`${kind}-url`} name="url" defaultValue={connection?.url} placeholder="https://git.example/team/repository.git" required /></Field>
        <Field><FieldLabel htmlFor={`${kind}-ref`}>Reference</FieldLabel><Input id={`${kind}-ref`} name="ref" defaultValue={connection?.ref ?? "main"} required /></Field>
        <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field><FieldLabel htmlFor={`${kind}-username`}>Username, optional</FieldLabel><Input id={`${kind}-username`} name="username" autoComplete="username" /></Field>
          <Field><FieldLabel htmlFor={`${kind}-token`}>{connection ? "New token, optional" : "Access token, optional"}</FieldLabel><Input id={`${kind}-token`} name="token" type="password" autoComplete="new-password" /></Field>
        </FieldGroup>
        {connection ? <Field orientation="horizontal"><Checkbox id={`${kind}-clear-credential`} checked={clearCredential} onCheckedChange={setClearCredential} /><FieldLabel htmlFor={`${kind}-clear-credential`}>Remove stored credential</FieldLabel></Field> : null}
        <Button type="submit" className="w-fit rounded-sm" disabled={save.isPending}>{save.isPending ? "Saving..." : connection ? "Update connection" : "Register source"}</Button>
      </FieldGroup>
    </form>
  );
}
