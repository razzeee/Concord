import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Link, Outlet, redirect, RouterProvider } from "@tanstack/react-router";
import type { AddWorkspaceMember, CreateWorkspace, Event, RepositoryConnection, RepositoryKind, SaveRepositoryConnection, Session, Workspace, WorkspaceMember, WorkspaceRole } from "@concord/contracts";
import "./styles.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...init, credentials: "include", headers });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? `Request failed with status ${response.status}`);
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

const sessionQuery = () => ({ queryKey: ["session"], queryFn: () => api<Session>("/api/session"), retry: false });
const rootRoute = createRootRoute({ component: () => <Outlet /> });
const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: "/login", component: LoginPage });
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async () => {
    try { await queryClient.ensureQueryData(sessionQuery()); }
    catch { throw redirect({ to: "/login" }); }
  },
  component: AppLayout,
});
const workspacesRoute = createRoute({ getParentRoute: () => appRoute, path: "/", component: WorkspacesPage });
const workspaceRoute = createRoute({ getParentRoute: () => appRoute, path: "/workspaces/$workspaceId", component: WorkspacePage });
const membersRoute = createRoute({ getParentRoute: () => appRoute, path: "/workspaces/$workspaceId/members", component: MembersPage });
const repositoriesRoute = createRoute({ getParentRoute: () => appRoute, path: "/workspaces/$workspaceId/repositories", component: RepositoriesPage });
const moduleRoute = createRoute({ getParentRoute: () => appRoute, path: "/workspaces/$workspaceId/modules/$module", component: ModulePage });
const routeTree = rootRoute.addChildren([loginRoute, appRoute.addChildren([workspacesRoute, workspaceRoute, membersRoute, repositoriesRoute, moduleRoute])]);
const router = createRouter({ routeTree });
declare module "@tanstack/react-router" { interface Register { router: typeof router } }

function LoginPage() {
  const [message, setMessage] = useState("");
  const login = useMutation({
    mutationFn: (credentials: { email: string; password: string }) => api<Session>("/api/auth/login", { method: "POST", body: JSON.stringify(credentials) }),
    onSuccess: async (session) => { queryClient.setQueryData(["session"], session); await router.navigate({ to: "/" }); },
    onError: (error) => setMessage(error.message),
  });
  return <main className="login-shell">
    <section className="login-copy"><p className="wordmark">Concord</p><h1>Product decisions,<br />with their receipts.</h1><p>Connect Markdown context, source revisions, and agent work without hiding what changed or why.</p></section>
    <form className="login-card" onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); login.mutate({ email: String(data.get("email")), password: String(data.get("password")) }); }}>
      <p className="eyebrow">Local account</p><h2>Sign in</h2>
      <label>Email<input name="email" type="email" autoComplete="email" required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" minLength={12} required /></label>
      {message ? <p className="error" role="alert">{message}</p> : null}
      <button disabled={login.isPending}>{login.isPending ? "Signing in..." : "Sign in"}</button>
    </form>
  </main>;
}

function AppLayout() {
  const { data } = useQuery(sessionQuery());
  return <div className="app-shell">
    <header><Link to="/" className="wordmark">Concord</Link><span className="system-state"><i /> Local system</span><div className="identity"><span>{data?.user.name}</span><button className="text-button" onClick={async () => { await api("/api/auth/logout", { method: "POST" }); queryClient.clear(); window.location.assign("/login"); }}>Sign out</button></div></header>
    <Outlet />
  </div>;
}

function WorkspacesPage() {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const createButton = useRef<HTMLButtonElement>(null);
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces") });
  const create = useMutation({ mutationFn: (input: CreateWorkspace) => api<Workspace>("/api/workspaces", { method: "POST", body: JSON.stringify(input) }), onSuccess: async () => { await client.invalidateQueries({ queryKey: ["workspaces"] }); setOpen(false); } });
  return <main className="workspace-index">
    <section className="index-heading"><div><p className="eyebrow">Workspace register</p><h1>Choose the context<br />you are working in.</h1></div><button ref={createButton} onClick={() => setOpen(true)}>New workspace</button></section>
    {workspaces.isError ? <p className="error" role="alert">{workspaces.error.message}</p> : null}
    <section className="workspace-grid">
      {workspaces.data?.map((workspace) => <Link key={workspace.id} to="/workspaces/$workspaceId" params={{ workspaceId: workspace.id }} className="workspace-card">
        <span className="workspace-mark">{workspace.name.slice(0, 2).toUpperCase()}</span><div><h2>{workspace.name}</h2><p>{workspace.capabilities.join(" · ")}</p></div><span className="arrow">↗</span>
      </Link>)}
      {workspaces.data?.length === 0 ? <div className="empty"><h2>No workspaces yet</h2><p>Create one to establish its context and audit record.</p></div> : null}
    </section>
    {open ? <WorkspaceDialog create={create} close={() => { setOpen(false); requestAnimationFrame(() => createButton.current?.focus()); }} /> : null}
  </main>;
}

function WorkspaceDialog({ create, close }: { create: ReturnType<typeof useMutation<Workspace, Error, CreateWorkspace>>; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="dialog" aria-labelledby="new-workspace-title" onCancel={(event) => { event.preventDefault(); close(); }} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <form onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); create.mutate({ name: String(data.get("name")), slug: String(data.get("slug")), capabilities: ["core", ...data.getAll("capabilities") as ("product" | "design" | "delivery")[]] }); }}>
      <p className="eyebrow">Context boundary</p><h2 id="new-workspace-title">New workspace</h2>
      <label>Name<input name="name" required minLength={2} autoFocus /></label>
      <label>Slug<input name="slug" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" /></label>
      <fieldset><legend>Capabilities</legend><label><input type="checkbox" checked disabled /> Core</label><label><input type="checkbox" name="capabilities" value="product" /> Product</label><label><input type="checkbox" name="capabilities" value="design" /> Design</label><label><input type="checkbox" name="capabilities" value="delivery" /> Delivery</label></fieldset>
      {create.isError ? <p className="error" role="alert">{create.error.message}</p> : null}
      <div className="actions"><button type="button" className="secondary" onClick={close}>Cancel</button><button disabled={create.isPending}>Create workspace</button></div>
    </form>
  </dialog>;
}

function WorkspacePage() {
  const { workspaceId } = workspaceRoute.useParams();
  const [events, setEvents] = useState<Event[]>([]);
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces") });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  useEffect(() => {
    const source = new EventSource(`/api/workspaces/${workspaceId}/events`, { withCredentials: true });
    const receive = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as Event;
      setEvents((current) => current.some((item) => item.id === event.id) ? current : [...current, event].toSorted((a, b) => a.id - b.id));
    };
    source.addEventListener("workspace.created", receive as EventListener);
    source.addEventListener("workspace.ready", receive as EventListener);
    source.addEventListener("workspace.setup_denied", receive as EventListener);
    source.onerror = () => { void api<Session>("/api/session").catch(() => { queryClient.clear(); window.location.assign("/login"); }); };
    return () => source.close();
  }, [workspaceId]);

  const eventCopy: Record<string, { title: string; description: string }> = {
    "workspace.created": { title: "Workspace recorded", description: "The context boundary and owner membership committed together." },
    "workspace.ready": { title: "Workspace is ready", description: "The background worker accepted the PostgreSQL-backed setup job." },
    "workspace.setup_denied": { title: "Workspace setup denied", description: "The requesting user no longer has permission to complete setup." },
  };
  return <WorkspaceShell workspace={workspace} active="activity"><section className="workspace-main"><p className="eyebrow">Pinned context</p><h1>{workspace?.name ?? "Workspace"}</h1><div className="revision-rail">
    {events.map((event) => <article key={event.id}><time>{new Date(event.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time><div><span className="event-dot" /><h2>{eventCopy[event.type]?.title ?? event.type}</h2><p>{eventCopy[event.type]?.description ?? "A durable workspace event was recorded."}</p><code>event {event.id}</code></div></article>)}
    {events.length === 0 ? <article><time>Now</time><div><span className="event-dot" /><h2>Loading activity</h2><p>Replaying the durable event log.</p></div></article> : null}
    <article className="muted"><time>Next</time><div><span className="event-dot" /><h2>Connect repositories</h2><p>Canonical context begins with pinned Git revisions.</p></div></article>
  </div></section></WorkspaceShell>;
}

function WorkspaceShell({ workspace, active, children }: { workspace: Workspace | undefined; active: string; children: React.ReactNode }) {
  const workspaceId = workspace?.id ?? "";
  return <main className="workspace-view"><aside><Link to="/">← All workspaces</Link><nav>
    <Link to="/workspaces/$workspaceId" params={{ workspaceId }} className={active === "activity" ? "active" : undefined}>Activity</Link>
    <Link to="/workspaces/$workspaceId/repositories" params={{ workspaceId }} className={active === "repositories" ? "active" : undefined}>Sources</Link>
    <a>Artifacts</a><a>Relationships</a><a>Sessions</a>
    {workspace?.actions.includes("product.use") ? <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} className={active === "product" ? "active" : undefined}>Product</Link> : null}
    {workspace?.actions.includes("design.use") ? <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "design" }} className={active === "design" ? "active" : undefined}>Design</Link> : null}
    {workspace?.actions.includes("delivery.use") ? <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "delivery" }} className={active === "delivery" ? "active" : undefined}>Delivery</Link> : null}
    {workspace?.actions.includes("members.manage") ? <Link to="/workspaces/$workspaceId/members" params={{ workspaceId }} className={active === "members" ? "active" : undefined}>Members</Link> : null}
  </nav></aside>{children}</main>;
}

const repositoryKinds: { kind: RepositoryKind; title: string; description: string }[] = [
  { kind: "context", title: "Context repository", description: "Canonical product and design context." },
  { kind: "primary_application", title: "Primary application", description: "The V1 implementation repository." },
];
const repositoryStatusCopy = {
  current: "Current",
  stale: "Stale",
  unavailable: "Unavailable",
  never_synchronized: "Never synchronized",
} as const;

function RepositoriesPage() {
  const { workspaceId } = repositoriesRoute.useParams();
  const client = useQueryClient();
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces") });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const canManage = workspace?.actions.includes("repositories.manage") ?? false;
  const repositories = useQuery({ queryKey: ["workspaces", workspaceId, "repositories"], queryFn: () => api<RepositoryConnection[]>(`/api/workspaces/${workspaceId}/repositories`), refetchInterval: 2_000 });
  const refresh = () => client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "repositories"] });
  const save = useMutation({ mutationFn: ({ kind, input }: { kind: RepositoryKind; input: SaveRepositoryConnection }) => api<RepositoryConnection>(`/api/workspaces/${workspaceId}/repositories/${kind}`, { method: "PUT", body: JSON.stringify(input) }), onSuccess: refresh });
  const synchronize = useMutation({ mutationFn: (kind: RepositoryKind) => api<RepositoryConnection>(`/api/workspaces/${workspaceId}/repositories/${kind}/synchronize`, { method: "POST" }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (kind: RepositoryKind) => api<void>(`/api/workspaces/${workspaceId}/repositories/${kind}`, { method: "DELETE" }), onSuccess: refresh });
  const error = repositories.error ?? save.error ?? synchronize.error ?? remove.error;

  return <WorkspaceShell workspace={workspace} active="repositories"><section className="workspace-main repositories-page">
    <p className="eyebrow">Pinned Git inputs</p><h1>Sources</h1>
    <p className="page-intro">Each operation uses the recorded commit, even if its branch moves later.</p>
    {error ? <p className="error" role="alert">{error.message}</p> : null}
    <div className="repository-grid">{repositoryKinds.map(({ kind, title, description }) => {
      const connection = repositories.data?.find((item) => item.kind === kind);
      return <article className="repository-card" key={kind}>
        <div className="repository-heading"><div><p className="eyebrow">{kind === "context" ? "Authority" : "Implementation"}</p><h2>{title}</h2><p>{description}</p></div><span className={`source-status status-${connection?.status ?? "empty"}`}>{connection ? repositoryStatusCopy[connection.status] : "Not connected"}</span></div>
        {connection ? <dl><div><dt>Repository</dt><dd>{connection.url}</dd></div><div><dt>Reference</dt><dd>{connection.ref}</dd></div><div><dt>Pinned revision</dt><dd><code>{connection.revision ?? "Pending first synchronization"}</code></dd></div><div><dt>Source time</dt><dd>{connection.sourceTimestamp ? new Date(connection.sourceTimestamp).toLocaleString() : "Not recorded"}</dd></div><div><dt>Last checked</dt><dd>{connection.synchronizedAt ? new Date(connection.synchronizedAt).toLocaleString() : "Not yet"}</dd></div></dl> : <p className="empty-source">Register this source to verify access and record its first immutable revision.</p>}
        {canManage ? <><RepositoryForm kind={kind} connection={connection} save={save} />{connection ? <div className="source-actions"><button className="secondary" disabled={synchronize.isPending} onClick={() => synchronize.mutate(kind)}>Synchronize</button><button className="text-button danger" disabled={remove.isPending} onClick={() => remove.mutate(kind)}>Remove</button></div> : null}</> : null}
      </article>;
    })}</div>
  </section></WorkspaceShell>;
}

function RepositoryForm({ kind, connection, save }: { kind: RepositoryKind; connection: RepositoryConnection | undefined; save: ReturnType<typeof useMutation<RepositoryConnection, Error, { kind: RepositoryKind; input: SaveRepositoryConnection }>> }) {
  return <form className="repository-form" onSubmit={(event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const token = String(data.get("token") ?? "");
    const username = String(data.get("username") ?? "");
    save.mutate({ kind, input: { url: String(data.get("url")), ref: String(data.get("ref")), credential: token ? { token, ...(username ? { username } : {}) } : undefined, clearCredential: data.get("clearCredential") === "on" } });
  }}>
    <label>Repository URL<input name="url" defaultValue={connection?.url} placeholder="https://git.example/team/repository.git" required /></label>
    <label>Reference<input name="ref" defaultValue={connection?.ref ?? "main"} required /></label>
    <div className="credential-fields"><label>Username, optional<input name="username" autoComplete="username" /></label><label>{connection ? "New token, optional" : "Access token, optional"}<input name="token" type="password" autoComplete="new-password" /></label></div>
    {connection ? <label className="inline-control"><input name="clearCredential" type="checkbox" /> Remove stored credential</label> : null}
    <button disabled={save.isPending}>{save.isPending ? "Saving..." : connection ? "Update connection" : "Register source"}</button>
  </form>;
}

const roleOptions: { value: WorkspaceRole; label: string }[] = [
  { value: "owner", label: "Owner" },
  { value: "product_contributor", label: "Product contributor" },
  { value: "designer", label: "Designer" },
  { value: "engineer", label: "Engineer" },
  { value: "reviewer", label: "Reviewer" },
  { value: "viewer", label: "Viewer" },
];

function MembersPage() {
  const { workspaceId } = membersRoute.useParams();
  const client = useQueryClient();
  const session = useQuery(sessionQuery());
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces") });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const canManageMembers = workspace?.actions.includes("members.manage") ?? false;
  const members = useQuery({ queryKey: ["workspaces", workspaceId, "members"], queryFn: () => api<WorkspaceMember[]>(`/api/workspaces/${workspaceId}/members`), enabled: canManageMembers });
  const refreshMembers = () => client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "members"] });
  const refreshAccess = () => Promise.all([refreshMembers(), client.invalidateQueries({ queryKey: ["workspaces"] })]);
  const add = useMutation({ mutationFn: (input: AddWorkspaceMember) => api<WorkspaceMember>(`/api/workspaces/${workspaceId}/members`, { method: "POST", body: JSON.stringify(input) }), onSuccess: refreshMembers });
  const changeRole = useMutation({ mutationFn: ({ userId, role }: { userId: string; role: WorkspaceRole }) => api<WorkspaceMember>(`/api/workspaces/${workspaceId}/members/${userId}`, { method: "PATCH", body: JSON.stringify({ role }) }), onSuccess: async (_member, input) => {
    await refreshAccess();
    if (input.userId === session.data?.user.id && input.role !== "owner") await router.navigate({ to: "/workspaces/$workspaceId", params: { workspaceId } });
  } });
  const remove = useMutation({ mutationFn: (userId: string) => api<void>(`/api/workspaces/${workspaceId}/members/${userId}`, { method: "DELETE" }), onSuccess: async (_result, userId) => {
    await refreshAccess();
    if (userId === session.data?.user.id) await router.navigate({ to: "/" });
  } });
  const error = members.error ?? add.error ?? changeRole.error ?? remove.error;
  return <WorkspaceShell workspace={workspace} active="members"><section className="workspace-main members-page">
    <p className="eyebrow">Workspace access</p><h1>Members</h1>
    {workspaces.isSuccess && !canManageMembers ? <p className="error" role="alert">You do not have permission to manage this workspace.</p> : null}
    {error ? <p className="error" role="alert">{error.message}</p> : null}
    {canManageMembers ? <><form className="member-form" onSubmit={(event) => { event.preventDefault(); const form = event.currentTarget; const data = new FormData(form); add.mutate({ email: String(data.get("email")), role: String(data.get("role")) as WorkspaceRole }, { onSuccess: () => form.reset() }); }}>
      <label>Email<input name="email" type="email" required /></label>
      <label>Role<select name="role" defaultValue="viewer">{roleOptions.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}</select></label>
      <button disabled={add.isPending}>Add member</button>
    </form>
    <div className="member-list">
      {members.data?.map((member) => <article key={member.id}><div><h2>{member.name}</h2><p>{member.email}</p></div><label>Role<select aria-label={`Role for ${member.email}`} value={member.role} disabled={changeRole.isPending} onChange={(event) => changeRole.mutate({ userId: member.id, role: event.target.value as WorkspaceRole })}>{roleOptions.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}</select></label><button className="secondary" disabled={remove.isPending} onClick={() => remove.mutate(member.id)}>Remove</button></article>)}
    </div>
    </> : null}
  </section></WorkspaceShell>;
}

function ModulePage() {
  const { workspaceId, module } = moduleRoute.useParams();
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces") });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const availability = useQuery({ queryKey: ["workspaces", workspaceId, "modules", module], queryFn: () => api<{ module: string; status: "available" }>(`/api/workspaces/${workspaceId}/modules/${module}`) });
  return <WorkspaceShell workspace={workspace} active={module}><section className="workspace-main"><p className="eyebrow">Enabled capability</p><h1>{module[0]?.toUpperCase()}{module.slice(1)}</h1>{availability.isError ? <p className="error" role="alert">{availability.error.message}</p> : <p>{availability.data ? "This workspace capability is available." : "Checking workspace access..."}</p>}</section></WorkspaceShell>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider></StrictMode>);
