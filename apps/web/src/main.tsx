import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Link, Outlet, redirect, RouterProvider } from "@tanstack/react-router";
import type { CreateWorkspace, Event, Session, Workspace } from "@concord/contracts";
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
const routeTree = rootRoute.addChildren([loginRoute, appRoute.addChildren([workspacesRoute, workspaceRoute])]);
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
    source.onerror = () => { void api<Session>("/api/session").catch(() => { queryClient.clear(); window.location.assign("/login"); }); };
    return () => source.close();
  }, [workspaceId]);

  const eventCopy: Record<string, { title: string; description: string }> = {
    "workspace.created": { title: "Workspace recorded", description: "The context boundary and owner membership committed together." },
    "workspace.ready": { title: "Workspace is ready", description: "The background worker accepted the PostgreSQL-backed setup job." },
  };
  return <main className="workspace-view"><aside><Link to="/">← All workspaces</Link><nav><a className="active">Activity</a><a>Artifacts</a><a>Relationships</a><a>Sessions</a></nav></aside><section className="workspace-main"><p className="eyebrow">Pinned context</p><h1>{workspace?.name ?? "Workspace"}</h1><div className="revision-rail">
    {events.map((event) => <article key={event.id}><time>{new Date(event.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time><div><span className="event-dot" /><h2>{eventCopy[event.type]?.title ?? event.type}</h2><p>{eventCopy[event.type]?.description ?? "A durable workspace event was recorded."}</p><code>event {event.id}</code></div></article>)}
    {events.length === 0 ? <article><time>Now</time><div><span className="event-dot" /><h2>Loading activity</h2><p>Replaying the durable event log.</p></div></article> : null}
    <article className="muted"><time>Next</time><div><span className="event-dot" /><h2>Connect repositories</h2><p>Canonical context begins with pinned Git revisions.</p></div></article>
  </div></section></main>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider></StrictMode>);
