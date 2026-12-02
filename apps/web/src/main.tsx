import { StrictMode, Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Link, Outlet, redirect, RouterProvider, useRouterState } from "@tanstack/react-router";
import { applicationRepositoryPathSchema, applicationSymbolKindSchema, artifactSearchFiltersSchema, artifactTypeSchema, codeSearchScopeSchema, idSchema, type IndexedContextArtifact } from "@concord/contracts";
import type { AddWorkspaceMember, AgentProfile, AnalysisSession, AnalysisSessionEvent, AnalysisSessionEvidenceDetail, AnalysisSessionFinding, ApplicationFileDetail, ArtifactCollection, ArtifactDetail, ArtifactNeighborhood, ArtifactRelationshipType, ArtifactStatus, ArtifactType, Capability, CodeSearchCollection, ContextDraft, ContextDraftPreview, CreateAnalysisSessionRequest, CreateWorkspace, DraftArtifactInput, Event, ForgejoAccount, ForgejoConnection, ForgejoRepositorySummary, RepositoryConnection, RepositoryKind, SaveForgejoConnection, SaveRepositoryConnection, Session, Workspace, WorkspaceAction, WorkspaceMember, WorkspaceRole } from "@concord/contracts";
import { RelativeTime } from "@/components/relative-time";
import { Toaster, toast } from "@/components/ui/toast";
import { Skeleton } from "@/components/ui/skeleton";
import { CommandPalette } from "@/components/command-palette";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import remarkGfm from "remark-gfm";
import { AiSourcesTrace, WorkspaceModelPicker, type SelectedModel } from "@/components/ai-elements";
const ArtifactMarkdown = lazy(() => import("@/artifact-markdown").then(m => ({ default: m.ArtifactMarkdown })));
import { StoryForm } from "@/story-form";
import { draftGuidance } from "@/story-guidance";
const Streamdown = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown })));
import { projectStoryMarkdown } from "@concord/context/story";
import { artifactNavigationSearch, type ProductNavigationContext } from "@/lib/artifact-navigation";
import { createUuid } from "@/lib/uuid";
const PenpotArea = lazy(() => import("@/penpot").then(m => ({ default: m.PenpotArea })));
const PenpotSettingsCard = lazy(() => import("@/penpot").then(m => ({ default: m.PenpotSettingsCard })));
const AgentWorkbenchView = lazy(() => import("@/platform-views").then(m => ({ default: m.AgentWorkbenchView })));
const AgentsViewAnalyticsView = lazy(() => import("@/platform-views").then(m => ({ default: m.AgentsViewAnalyticsView })));
const DeliveryHubView = lazy(() => import("@/platform-views").then(m => ({ default: m.DeliveryHubView })));
const DraftAiReviewCard = lazy(() => import("@/platform-views").then(m => ({ default: m.DraftAiReviewCard })));
const RequirementImpactCard = lazy(() => import("@/platform-views").then(m => ({ default: m.RequirementImpactCard })));
const ImplementStoryCard = lazy(() => import("@/platform-views").then(m => ({ default: m.ImplementStoryCard })));
const StoryDesignLinksCard = lazy(() => import("@/platform-views").then(m => ({ default: m.StoryDesignLinksCard })));
const WorkspaceAgentsView = lazy(() => import("@/platform-views").then(m => ({ default: m.WorkspaceAgentsView })));
import { FormattedMessage, splitInstruction } from "@/formatted-message";
import { CommandReceiptCard } from "@/command-receipts";
import type { SessionDiagnostics } from "@concord/contracts";
import type { CommandAccessPolicy, CommandReceipt, PenpotSnapshotHistory } from "@concord/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { createThemeController } from "@/theme";
import {
  ActivityIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  BotIcon,
  Code2Icon,
  FileTextIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  LayoutGridIcon,
  LogOutIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PenToolIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  ChevronDownIcon,
  SparklesIcon,
  TerminalSquareIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { ApiError, api } from "@/lib/api-client";
import {
  displayTitle,
  ErrorAlert,
  eyebrow,
  ledgerCount,
  ledgerHead,
  markdownBody,
  PageHeading,
  pagePad,
  PageSkeleton,
  pageTitle,
  pin,
  RequestErrorAlert,
  sectionTitle,
  sessionQuery,
  SourceNotice,
  traceabilityRow,
  useDocumentTitle,
  Wordmark,
  workspaceFor,
  WorkspaceShell,
} from "@/lib/page-primitives";
import { getApiWorkspacesWorkspaceIdAnalysisSessions } from "@/api/generated/concord";
import "./styles.css";

const AccountSettingsDialog = lazy(() => import("@/account-settings").then(m => ({ default: m.AccountSettingsDialog })));
const UnifiedDiffViewer = lazy(() => import("@/components/unified-diff-viewer"));
const LoginPageView = lazy(() => import("@/pages/login-page").then(m => ({ default: m.LoginPage })));
const MembersPageView = lazy(() => import("@/pages/members-page").then(m => ({ default: m.MembersPage })));
const RepositoriesPageView = lazy(() => import("@/pages/sources-page").then(m => ({ default: m.RepositoriesPage })));
const CodePageView = lazy(() => import("@/pages/code-pages").then(m => ({ default: m.CodePage })));
const CodeFilePageView = lazy(() => import("@/pages/code-pages").then(m => ({ default: m.CodeFilePage })));
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });
const themeController = createThemeController(document.documentElement, window.matchMedia.bind(window), document.querySelector<HTMLMetaElement>("#theme-color") ?? undefined);
const bootstrappedTheme = document.documentElement.dataset.themePreference;
themeController.apply(bootstrappedTheme === "light" || bootstrappedTheme === "dark" ? bootstrappedTheme : "system");
const artifactTypes = artifactTypeSchema.options;
const artifactStatuses: ArtifactStatus[] = ["proposed", "active", "approved", "deprecated", "superseded", "archived"];
const applicationSymbolKinds = applicationSymbolKindSchema.options;

function normalizedSearchValues(value: unknown) {
  const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return [...new Set(values.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))].sort();
}

function normalizedEnumValues<T extends string>(value: unknown, available: readonly T[]) {
  return normalizedSearchValues(value).filter((item): item is T => available.includes(item as T));
}

function positiveIntegerSearch(value: unknown) {
  const parsed = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}
const rootRoute = createRootRoute({ component: () => <Outlet /> });
const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: "/login", component: LoginPage });
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async () => {
    try {
      await queryClient.ensureQueryData(sessionQuery());
    }
    catch {
      themeController.apply("system");
      throw redirect({ to: "/login" });
    }
  },
  component: AppLayout,
});
function prefetch(queryKey: readonly unknown[], path: string) {
  void queryClient.prefetchQuery({ queryKey, queryFn: () => api<unknown>(path) });
}

const workspacesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  loader: () => prefetch(["workspaces"], "/api/workspaces"),
  component: WorkspacesPage,
});
const workspaceLayoutRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/workspaces/$workspaceId",
  loader: () => prefetch(["workspaces"], "/api/workspaces"),
  component: WorkspaceLayout,
});
const workspaceRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/",
  loader: ({ params: { workspaceId } }) => {
    prefetch(["workspaces", workspaceId, "overview", "stories"], `/api/workspaces/${workspaceId}/artifacts?type=story&capability=product`);
    prefetch(["workspaces", workspaceId, "workbench", "threads"], `/api/workspaces/${workspaceId}/workbench/threads`);
    prefetch(["workspaces", workspaceId, "pull-requests"], `/api/workspaces/${workspaceId}/pull-requests`);
    prefetch(["workspaces", workspaceId, "overview", "penpot"], `/api/workspaces/${workspaceId}/penpot/sources`);
    prefetch(["workspaces", workspaceId, "activity-feed"], `/api/workspaces/${workspaceId}/activity`);
  },
  component: WorkspacePage,
});
const membersRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/members",
  loader: ({ params: { workspaceId } }) => prefetch(["workspaces", workspaceId, "members"], `/api/workspaces/${workspaceId}/members`),
  component: MembersPage,
});
const repositoriesRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/repositories",
  loader: ({ params: { workspaceId } }) => {
    prefetch(["workspaces", workspaceId, "repositories"], `/api/workspaces/${workspaceId}/repositories`);
    prefetch(["workspaces", workspaceId, "forgejo"], `/api/workspaces/${workspaceId}/forgejo`);
  },
  component: RepositoriesPage,
});
const artifactsRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/artifacts",
  validateSearch: (search: Record<string, unknown>) => ({
    q: normalizedSearchValues(search.q)[0] ?? "",
    type: normalizedEnumValues(search.type, artifactTypes),
    status: normalizedEnumValues(search.status, artifactStatuses),
    owner: normalizedSearchValues(search.owner),
    capability: normalizedEnumValues(search.capability, ["core", "product", "design", "delivery"] as const),
  }),
  loader: ({ params: { workspaceId } }) => prefetch(["workspaces", workspaceId, "artifacts", "", [], [], [], []], `/api/workspaces/${workspaceId}/artifacts`),
  component: ArtifactsPage,
});
const codeRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/code",
  validateSearch: (search: Record<string, unknown>) => ({
    q: typeof search.q === "string" && search.q.length <= 200 ? search.q.trim() : "",
    scope: codeSearchScopeSchema.safeParse(search.scope).data ?? "all",
    symbolKind: normalizedEnumValues(search.symbolKind, applicationSymbolKinds),
  }),
  loader: ({ params: { workspaceId } }) => prefetch(["workspaces", workspaceId, "code", "", "all", []], `/api/workspaces/${workspaceId}/code?scope=all`),
  component: CodePage,
});
const codeFileRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/code/file",
  validateSearch: (search: Record<string, unknown>) => ({
    connectionId: idSchema.safeParse(search.connectionId).data ?? "",
    sourceGeneration: positiveIntegerSearch(search.sourceGeneration),
    revision: typeof search.revision === "string" && /^[0-9a-f]{40,64}$/.test(search.revision) ? search.revision : "",
    path: applicationRepositoryPathSchema.safeParse(search.path).data ?? "",
  }),
  component: CodeFilePage,
});
const artifactRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/artifact",
  validateSearch: (search: Record<string, unknown>) => ({ ...productNavigation(search), path: typeof search.path === "string" ? search.path : "", ...(typeof search.revision === "string" ? { revision: search.revision } : {}) }),
  component: ArtifactPage,
});
const contextEvidenceRoute = createRoute({ getParentRoute: () => workspaceLayoutRoute, path: "/context-evidence",
  validateSearch: (search: Record<string, unknown>) => ({ connectionId: String(search.connectionId ?? ""), path: String(search.path ?? ""), revision: String(search.revision ?? "") }),
  component: ContextEvidencePage });
const designEvidenceRoute = createRoute({ getParentRoute: () => workspaceLayoutRoute, path: "/design-evidence",
  validateSearch: (search: Record<string, unknown>) => ({ source: String(search.source ?? ""), snapshot: String(search.snapshot ?? ""), object: String(search.object ?? "") }),
  component: DesignEvidencePage });
const newDraftRoute = createRoute({ getParentRoute: () => workspaceLayoutRoute, path: "/drafts/new", component: NewDraftPage });
const draftRoute = createRoute({ getParentRoute: () => workspaceLayoutRoute, path: "/drafts/$draftId", validateSearch: productNavigation, component: DraftRoutePage });
const sessionsRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/sessions",
  loader: ({ params: { workspaceId } }) => prefetch(["workspaces", workspaceId, "analysis-sessions"], `/api/workspaces/${workspaceId}/analysis-sessions`),
  component: SessionsPage,
});
const analysisSessionRoute = createRoute({ getParentRoute: () => workspaceLayoutRoute, path: "/sessions/$sessionId", component: AnalysisSessionPage });
const analysisEvidenceRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/sessions/$sessionId/evidence",
  validateSearch: (search: Record<string, unknown>) => ({
    source: search.source === "context" || search.source === "code" ? search.source : "context",
    reference: typeof search.reference === "string" ? search.reference : "",
  }),
  component: AnalysisEvidencePage,
});
function productSearch(search: Record<string, unknown>) {
  const q = typeof search.q === "string" ? search.q.trim().slice(0, 200) : "";
  const owner = typeof search.owner === "string" ? search.owner.trim().slice(0, 200) : "";
  const status = typeof search.status === "string" && artifactStatuses.includes(search.status as ArtifactStatus) ? search.status as ArtifactStatus : undefined;
  const feature = artifactSearchFiltersSchema.shape.feature.safeParse(search.feature).data;
  return { ...(q ? { q } : {}), ...(owner ? { owner } : {}), ...(status ? { status } : {}), ...(feature ? { feature } : {}) };
}
function productNavigation(search: Record<string, unknown>) {
  return { ...productSearch(search), ...(search.product === true ? { product: true as const } : {}) };
}
const moduleRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/modules/$module",
  validateSearch: productSearch,
  loader: ({ params: { workspaceId, module } }) => {
    if (module === "product") {
      prefetch(["workspaces", workspaceId, "stories", {}], `/api/workspaces/${workspaceId}/artifacts?type=story&capability=product`);
      prefetch(["workspaces", workspaceId, "workbench", "threads"], `/api/workspaces/${workspaceId}/workbench/threads`);
      prefetch(["workspaces", workspaceId, "pull-requests"], `/api/workspaces/${workspaceId}/pull-requests`);
    } else if (module === "design") {
      const base = `/api/workspaces/${workspaceId}/penpot`;
      prefetch([base], base);
      prefetch([base, "sources"], `${base}/sources`);
    } else if (module === "delivery") {
      prefetch(["workspaces", workspaceId, "pull-requests"], `/api/workspaces/${workspaceId}/pull-requests`);
    }
  },
  component: ModulePage,
});
const workbenchRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/workbench",
  loader: ({ params: { workspaceId } }) => prefetch(["workspaces", workspaceId, "workbench", "threads"], `/api/workspaces/${workspaceId}/workbench/threads`),
  component: WorkbenchPage,
});
const agentsRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/agents",
  loader: ({ params: { workspaceId } }) => prefetch(["workspaces", workspaceId, "agents"], `/api/workspaces/${workspaceId}/agents`),
  component: WorkspaceAgentsPage,
});
const agentsViewRoute = createRoute({ getParentRoute: () => workspaceLayoutRoute, path: "/agentsview", component: AgentsViewPage });
const routeTree = rootRoute.addChildren([
  loginRoute,
  appRoute.addChildren([
    workspacesRoute,
    workspaceLayoutRoute.addChildren([
      workspaceRoute,
      membersRoute,
      repositoriesRoute,
      artifactsRoute,
      codeRoute,
      codeFileRoute,
      artifactRoute,
      contextEvidenceRoute,
      designEvidenceRoute,
      newDraftRoute,
      draftRoute,
      sessionsRoute,
      analysisSessionRoute,
      analysisEvidenceRoute,
      moduleRoute,
      workbenchRoute,
      agentsRoute,
      agentsViewRoute,
    ]),
  ]),
]);
const router = createRouter({ routeTree, defaultPreload: "intent", defaultPreloadStaleTime: 0 });
declare module "@tanstack/react-router" { interface Register { router: typeof router } }

function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-background" />}>
      <LoginPageView onApplyTheme={(pref) => themeController.apply(pref)} />
    </Suspense>
  );
}

function AppLayout() {
  const { data } = useQuery(sessionQuery());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pendingTheme, setPendingTheme] = useState<Session["user"]["themePreference"] | null>(null);
  const initials = (data?.user.name ?? "U").split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
  useLayoutEffect(() => {
    if (data?.user.themePreference) {
      themeController.apply(pendingTheme ?? data.user.themePreference);
    }
  }, [data?.user.themePreference, pendingTheme]);
  return <div className="min-h-dvh overflow-x-hidden">
    <header className="sticky top-0 z-20 flex h-13 items-center gap-4 border-b bg-card/95 px-4 backdrop-blur sm:px-6">
      <Link to="/" className="mr-auto flex items-center rounded-sm no-underline"><Wordmark /></Link>
      <div className="flex items-center gap-2 text-sm">
        {data ? (
          <>
            <CommandPalette api={api} openSettings={() => setSettingsOpen(true)} />
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label="Account menu" />}>
                <Avatar className="size-7"><AvatarImage src={data.user.avatarUrl ?? undefined} alt="" /><AvatarFallback>{initials}</AvatarFallback></Avatar>
                <span className="hidden sm:inline">{data.user.name}</span><ChevronDownIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup><DropdownMenuLabel>{data.user.name}<br />{data.user.email}</DropdownMenuLabel></DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup><DropdownMenuItem onClick={() => setSettingsOpen(true)}>Account settings</DropdownMenuItem></DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup><DropdownMenuItem variant="destructive" onClick={async () => { await api("/api/auth/logout", { method: "POST" }); queryClient.clear(); window.location.assign("/login"); }}><LogOutIcon />Sign out</DropdownMenuItem></DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null}
      </div>
    </header>
    {data && settingsOpen ? (
      <Suspense fallback={null}><AccountSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        user={data.user}
        api={api}
        onPreviewTheme={setPendingTheme}
      /></Suspense>
    ) : null}
    <Suspense fallback={<Skeleton className="m-6 h-16" />}><Outlet /></Suspense>
  </div>;
}

function WorkspacesPage() {
  useDocumentTitle("Workspaces");
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces") });
  const create = useMutation({ mutationFn: (input: CreateWorkspace) => api<Workspace>("/api/workspaces", { method: "POST", body: JSON.stringify(input) }), onSuccess: async () => { await client.invalidateQueries({ queryKey: ["workspaces"] }); setOpen(false); } });
  return <main className="mx-auto max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
    <section className="flex flex-col items-start justify-between gap-4 pb-8 sm:flex-row sm:items-end">
      <div className="flex flex-col gap-1.5">
        <h1 className={displayTitle}>Workspaces</h1>
        <p className="text-sm text-muted-foreground">Open a workspace to manage stories, designs, code, and agent threads.</p>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger render={<Button size="sm" />}><PlusIcon data-icon="inline-start" />New workspace</DialogTrigger>
        <WorkspaceDialog create={create} />
      </Dialog>
    </section>
    {workspaces.isError ? <ErrorAlert message={workspaces.error.message} /> : null}
    <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {workspaces.data?.map((workspace) => (
        <Link key={workspace.id} to="/workspaces/$workspaceId" params={{ workspaceId: workspace.id }} className="group block no-underline">
          <Card className="h-full transition-colors group-hover:border-primary/50">
            <CardHeader>
              <CardTitle className="flex items-center justify-between gap-2 text-lg font-semibold group-hover:text-primary">
                <span className="truncate">{workspace.name}</span>
                <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
              </CardTitle>
              <CardDescription>
                <span className="capitalize">{workspace.role.replaceAll("_", " ")}</span>, {workspace.contextPublicationMode === "forgejo_review" ? "Forgejo review required" : "direct publish"}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul aria-label="Capabilities" className="flex flex-wrap gap-1.5">
                {workspace.capabilities.map((capability) => (
                  <li key={capability}><Badge variant="secondary" className="capitalize">{capability}</Badge></li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </Link>
      ))}
      {workspaces.data?.length === 0 ? (
        <Empty className="col-span-full border py-16">
          <EmptyHeader>
            <EmptyTitle>No workspaces yet</EmptyTitle>
            <EmptyDescription>Create a workspace to connect repositories and write your first story.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
    </section>
  </main>;
}

function WorkspaceDialog({ create }: { create: ReturnType<typeof useMutation<Workspace, Error, CreateWorkspace>> }) {
  const [capabilities, setCapabilities] = useState<Array<"product" | "design" | "delivery">>([]);
  const toggleCapability = (capability: "product" | "design" | "delivery", checked: boolean) => setCapabilities((current) => checked ? [...current, capability] : current.filter((item) => item !== capability));
  return <DialogContent className="max-h-[90dvh] overflow-y-auto bg-card p-6 sm:max-w-lg">
    <form onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); create.mutate({ name: String(data.get("name")), slug: String(data.get("slug")), capabilities: ["core", ...capabilities] }); }}>
      <DialogHeader className="mb-6"><DialogTitle className="font-heading text-[2.25rem] font-medium tracking-[-.02em]">New workspace</DialogTitle><DialogDescription>Name it and choose what your team will use it for.</DialogDescription></DialogHeader>
      <FieldGroup>
        <Field><FieldLabel htmlFor="workspace-name">Name</FieldLabel><Input id="workspace-name" name="name" required minLength={2} autoFocus /></Field>
        <Field><FieldLabel htmlFor="workspace-slug">Slug</FieldLabel><Input id="workspace-slug" name="slug" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" /></Field>
        <FieldSet className="border p-4"><FieldLegend>Capabilities</FieldLegend><FieldGroup className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field orientation="horizontal" data-disabled><Checkbox id="capability-core" checked disabled /><FieldLabel htmlFor="capability-core">Core</FieldLabel></Field>
          {(["product", "design", "delivery"] as const).map((capability) => <Field key={capability} orientation="horizontal"><Checkbox id={`capability-${capability}`} checked={capabilities.includes(capability)} onCheckedChange={(checked) => toggleCapability(capability, checked)} /><FieldLabel htmlFor={`capability-${capability}`} className="capitalize">{capability}</FieldLabel></Field>)}
        </FieldGroup></FieldSet>
        {create.isError ? <ErrorAlert message={create.error.message} /> : null}
      </FieldGroup>
      <DialogFooter className="mt-6 rounded-none bg-transparent"><DialogClose render={<Button type="button" variant="outline" />} onClick={() => setCapabilities([])}>Cancel</DialogClose><Button type="submit" disabled={create.isPending}>Create workspace</Button></DialogFooter>
    </form>
  </DialogContent>;
}

function WorkspacePage() {
  const { workspaceId } = workspaceRoute.useParams();
  return <WorkspaceOverview key={workspaceId} workspaceId={workspaceId} />;
}

function WorkspaceOverview({ workspaceId }: { workspaceId: string }) {
  const [setupEvent, setSetupEvent] = useState<Event | null>(null);
  const { data: session } = useQuery(sessionQuery());
  const retryProvisioning = useMutation({ mutationFn: () => api(`/api/system/workspaces/${workspaceId}/provisioning/retry`, { method: "POST" }) });
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces") });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);

  const storiesSummary = useQuery({
    queryKey: ["workspaces", workspaceId, "overview", "stories"],
    queryFn: () => api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts?type=story`),
    retry: false,
  });
  const threadsSummary = useQuery({
    queryKey: ["workspaces", workspaceId, "workbench", "threads"],
    queryFn: () => api<Array<{ id: string; title: string; branch: string; status: string; pullRequestNumber: number | null }>>(`/api/workspaces/${workspaceId}/workbench/threads`),
    retry: false,
  });
  const prsSummary = useQuery({
    queryKey: ["workspaces", workspaceId, "pull-requests"],
    queryFn: () => api<{ pullRequests: Array<{ number: number; title: string; state: string; headRef: string; url: string }> }>(`/api/workspaces/${workspaceId}/pull-requests`),
    retry: false,
  });
  const penpotSummary = useQuery({
    queryKey: ["workspaces", workspaceId, "overview", "penpot"],
    queryFn: () => api<{ sources: Array<{ id: string; name: string; status: string }> }>(`/api/workspaces/${workspaceId}/penpot/sources`),
    retry: false,
  });
  const canProduct = Boolean(workspace?.actions.includes("product.use"));
  const canDesign = Boolean(workspace?.actions.includes("design.use"));
  const canEngineer = Boolean(workspace?.actions.includes("engineering.use"));
  const canReview = Boolean(workspace?.actions.includes("reviews.manage"));
  const canDeliver = Boolean(workspace?.actions.includes("delivery.use"));

  const storyDraftsSummary = useQuery({
    queryKey: ["workspaces", workspaceId, "overview", "story-drafts"],
    queryFn: () => api<{ drafts: ContextDraft[] }>(`/api/workspaces/${workspaceId}/story-drafts`),
    enabled: canProduct,
    retry: false,
  });
  const sessionsSummary = useQuery({
    queryKey: ["workspaces", workspaceId, "overview", "sessions"],
    queryFn: ({ signal }) => getApiWorkspacesWorkspaceIdAnalysisSessions(workspaceId, { signal }),
    enabled: canReview || canEngineer,
    retry: false,
  });
  const activityFeed = useQuery({
    queryKey: ["workspaces", workspaceId, "activity-feed"],
    queryFn: () => api<Array<{
      id: number;
      action: string;
      targetType: string;
      targetId: string;
      outcome: string;
      metadata: Record<string, unknown>;
      createdAt: string;
      actor: { id: string; name: string; email: string };
    }>>(`/api/workspaces/${workspaceId}/activity`),
    refetchInterval: 15_000,
    retry: false,
  });

  useEffect(() => {
    const source = new EventSource(`/api/workspaces/${workspaceId}/events`, { withCredentials: true });
    const receive = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as Event;
      setSetupEvent(current => !current || event.id > current.id ? event : current);
    };
    source.addEventListener("workspace.provisioning_failed", receive as EventListener);
    source.addEventListener("workspace.provisioning_retry_requested", receive as EventListener);
    source.addEventListener("workspace.ready", receive as EventListener);
    source.addEventListener("workspace.setup_denied", receive as EventListener);
    source.onerror = () => { void api<Session>("/api/session").catch(() => { queryClient.clear(); window.location.assign("/login"); }); };
    return () => source.close();
  }, [workspaceId]);

  const canRetry = session?.user.isAdministrator && (setupEvent?.type === "workspace.provisioning_failed"
    || (setupEvent?.type === "workspace.setup_denied" && setupEvent.payload.retryable === true));

  const storyCount = storiesSummary.data?.artifacts.length ?? 0;
  const designCount = penpotSummary.data?.sources.length ?? 0;
  const staleDesigns = (penpotSummary.data?.sources ?? []).filter((s) => s.status === "stale" || s.status === "failed");
  const activeDrafts = (storyDraftsSummary.data?.drafts ?? []).filter((d) => !["published", "abandoned"].includes(d.status));
  const pendingApprovalSessions = (sessionsSummary.data?.sessions ?? []).filter((s) => s.status === "waiting_for_approval");
  const activeThreads = (threadsSummary.data ?? []).filter((t) => t.status === "active");
  const openPrs = (prsSummary.data?.pullRequests ?? []).filter((pr) => pr.state === "open");

  const hasAttentionItems =
    (canReview && pendingApprovalSessions.length > 0)
    || (canProduct && activeDrafts.length > 0)
    || (canEngineer && activeThreads.length > 0)
    || ((canDeliver || canReview) && openPrs.length > 0)
    || (canDesign && staleDesigns.length > 0);

  return <WorkspaceShell workspace={workspace} active="activity"><section className={`${pagePad} max-w-6xl`}>
    <h1 className="sr-only">{workspace?.name ?? "Workspace"}</h1>
    <div className="flex flex-wrap items-center justify-end gap-2 pb-5">
      {canProduct ? (
        <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} search={{}} hash="start-story" className={buttonVariants({ size: "sm" })}>
          <PlusIcon data-icon="inline-start" />
          New story
        </Link>
      ) : null}
      {canEngineer ? (
        <Link to="/workspaces/$workspaceId/workbench" params={{ workspaceId }} className={buttonVariants({ size: "sm", variant: "outline" })}>
          <TerminalSquareIcon data-icon="inline-start" />
          Open workbench
        </Link>
      ) : null}
      {canDeliver && !canEngineer ? (
        <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "delivery" }} className={buttonVariants({ size: "sm", variant: "outline" })}>
          <GitPullRequestIcon data-icon="inline-start" />
          Open delivery
        </Link>
      ) : null}
    </div>

    {/* 4-stage delivery pipeline */}
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {workspace?.capabilities.includes("product") && <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} search={{}} className="group block no-underline">
        <Card className="h-full transition-colors group-hover:border-primary/50">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5"><BookOpenIcon className="size-3.5" />Stories</CardDescription>
            <CardTitle className="text-3xl font-semibold tabular-nums">{storiesSummary.isPending ? <Skeleton className="h-9 w-12" /> : storyCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Write requirements and link designs</CardContent>
        </Card>
      </Link>}

      {workspace?.capabilities.includes("design") && <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "design" }} className="group block no-underline">
        <Card className="h-full transition-colors group-hover:border-primary/50">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5"><PenToolIcon className="size-3.5" />Design files</CardDescription>
            <CardTitle className="text-3xl font-semibold tabular-nums">{penpotSummary.isPending ? <Skeleton className="h-9 w-12" /> : designCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Synced Penpot boards and tokens</CardContent>
        </Card>
      </Link>}

      <Link to="/workspaces/$workspaceId/workbench" params={{ workspaceId }} className="group block no-underline">
        <Card className="h-full transition-colors group-hover:border-primary/50">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5"><TerminalSquareIcon className="size-3.5" />Active threads</CardDescription>
            <CardTitle className="text-3xl font-semibold tabular-nums">{threadsSummary.isPending ? <Skeleton className="h-9 w-12" /> : activeThreads.length}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Coding sessions in Git worktrees</CardContent>
        </Card>
      </Link>

      {workspace?.capabilities.includes("delivery") && <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "delivery" }} className="group block no-underline">
        <Card className="h-full transition-colors group-hover:border-primary/50">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5"><GitPullRequestIcon className="size-3.5" />Open PRs</CardDescription>
            <CardTitle className="text-3xl font-semibold tabular-nums">{prsSummary.isPending ? <Skeleton className="h-9 w-12" /> : openPrs.length}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Review and merge code with stories</CardContent>
        </Card>
      </Link>}
    </div>

    <div className="mt-8 grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader className="border-b pb-4">
          <CardTitle className={sectionTitle}>Needs your attention</CardTitle>
          <CardDescription>Actionable items scoped to your role in this workspace.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 pt-4">
          {canReview && pendingApprovalSessions.slice(0, 4).map((s) => (
            <Link key={s.id} to="/workspaces/$workspaceId/sessions/$sessionId" params={{ workspaceId, sessionId: s.id }} className="flex items-center justify-between gap-3 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm no-underline transition-colors hover:border-primary">
              <div className="min-w-0">
                <p className="truncate font-medium">{splitInstruction(s.instruction).headline}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">Command awaiting human approval</p>
              </div>
              <Badge>Review</Badge>
            </Link>
          ))}
          {canProduct && activeDrafts.slice(0, 4).map((d) => (
            <Link key={d.id} to="/workspaces/$workspaceId/drafts/$draftId" params={{ workspaceId, draftId: d.id }} search={{}} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm no-underline transition-colors hover:border-primary/50">
              <div className="min-w-0">
                <p className="truncate font-medium">{d.artifact.title || "Untitled story"}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{draftGuidance(d)}</p>
              </div>
              <Badge variant={d.status === "conflicted" || d.status === "stale" ? "destructive" : "outline"} className="capitalize">{d.status}</Badge>
            </Link>
          ))}
          {canEngineer && activeThreads.slice(0, 4).map((t) => (
            <Link key={t.id} to="/workspaces/$workspaceId/workbench" params={{ workspaceId }} search={{ thread: t.id } as Record<string, string>} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm no-underline transition-colors hover:border-primary/50">
              <div className="min-w-0">
                <p className="truncate font-medium">{t.title}</p>
                <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{t.branch}</p>
              </div>
              <Badge variant="secondary">Thread</Badge>
            </Link>
          ))}
          {(canDeliver || canReview) && openPrs.slice(0, 4).map((pr) => (
            <div key={pr.number} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
              <div className="min-w-0">
                <a href={pr.url.replace("http://forgejo:3000", `http://${window.location.hostname || "localhost"}:3000`)} target="_blank" rel="noreferrer" className="truncate font-medium text-primary hover:underline">
                  #{pr.number} {pr.title}
                </a>
                <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{pr.headRef}</p>
              </div>
              <Badge>Open PR</Badge>
            </div>
          ))}
          {canDesign && staleDesigns.slice(0, 3).map((src) => (
            <Link key={src.id} to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "design" }} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm no-underline transition-colors hover:border-primary/50">
              <div className="min-w-0">
                <p className="truncate font-medium">{src.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">Design source needs sync</p>
              </div>
              <Badge variant={src.status === "failed" ? "destructive" : "outline"} className="capitalize">{src.status}</Badge>
            </Link>
          ))}
          {!hasAttentionItems && (
            (canReview && sessionsSummary.isPending)
            || (canProduct && storyDraftsSummary.isPending)
            || (canEngineer && threadsSummary.isPending)
            || ((canDeliver || canReview) && prsSummary.isPending)
            || (canDesign && penpotSummary.isPending)
          ) ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-14 w-full rounded-md" />
              <Skeleton className="h-14 w-full rounded-md" />
            </div>
          ) : !hasAttentionItems ? (
            <p className="py-4 text-sm text-muted-foreground">You&apos;re all caught up. Nothing needs your attention right now.</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="border-b pb-4">
          <CardTitle className={sectionTitle}>Team activity</CardTitle>
          <CardDescription>Recent actions across stories, designs, coding threads, and pull requests.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 pt-4">
          {activityFeed.isPending ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-11 w-full rounded-md" />
              <Skeleton className="h-11 w-full rounded-md" />
              <Skeleton className="h-11 w-full rounded-md" />
            </div>
          ) : (activityFeed.data ?? []).slice(0, 12).map((item) => {
            const initials = item.actor.name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase() || "C";
            const verbMap: Record<string, string> = {
              "workspace.created": "created this workspace",
              "workspace.ready": "finished repository setup",
              "context_draft.created": "started a story draft",
              "context_draft.published": "published a story",
              "story.deleted": "deleted a story",
              "story.ai_reviewed": "ran an AI review on a story draft",
              "story.implementation_pr_opened": "opened an implementation PR",
              "workbench.thread_started": "started coding in a worktree",
              "analysis_session.created": "started an analysis session",
              "pull_request.merged_in_tandem": "merged a PR and updated the story",
              "rev_engine.review_executed": "ran an AI code review",
              "rev_engine.review_recorded": "recorded a code review",
              "rev_engine.finding_decided": "updated a review finding",
              "rev_engine.findings_auto_closed": "auto-closed fixed review findings",
              "command.approved": "approved a command",
              "command.denied": "denied a command",
              "agent_profile.created": "added an AI agent",
              "agent_skill.created": "added an agent skill",
              "member.added": "added a workspace member",
            };
            const verb = verbMap[item.action] ?? item.action.replaceAll(".", " ").replaceAll("_", " ");
            const detail =
              typeof item.metadata?.pullRequestNumber === "number"
                ? `PR #${item.metadata.pullRequestNumber}`
                : typeof item.metadata?.title === "string"
                  ? item.metadata.title
                  : typeof item.metadata?.path === "string"
                    ? item.metadata.path.split("/").pop()
                    : null;
            return (
              <div key={item.id} className="flex items-start gap-3 border-b pb-3 last:border-b-0 last:pb-0">
                <Avatar className="mt-0.5 size-7 shrink-0">
                  <AvatarFallback className={item.actor.id === "system" ? "bg-muted text-[.68rem] font-medium text-muted-foreground" : "bg-primary/10 text-[.68rem] font-semibold text-primary"}>
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="leading-snug">
                    <span className="font-medium text-foreground">{item.actor.name}</span>{" "}
                    <span className="text-muted-foreground">{verb}</span>
                    {detail ? <span className="font-medium text-foreground"> ({detail})</span> : null}
                  </p>
                  <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                    <RelativeTime iso={item.createdAt} />
                    {item.outcome !== "succeeded" ? (
                      <Badge variant="destructive" className="h-4 px-1.5 text-[.62rem] capitalize">{item.outcome}</Badge>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
          {activityFeed.isPending ? <p className="text-sm text-muted-foreground">Loading activity...</p> : null}
          {!activityFeed.isPending && (activityFeed.data?.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">No workspace actions recorded yet.</p>
          ) : null}
          {canRetry ? (
            <div className="mt-2">
              <Button size="sm" disabled={retryProvisioning.isPending} onClick={() => retryProvisioning.mutate()}>
                {retryProvisioning.isPending ? "Retrying setup..." : "Retry setup"}
              </Button>
              {retryProvisioning.isError ? <div className="mt-3"><RequestErrorAlert error={retryProvisioning.error} /></div> : null}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  </section></WorkspaceShell>;
}

function Revision({ time, title, description, code, muted = false }: { time: React.ReactNode; title: string; description: string; code?: string; muted?: boolean }) {
  return <article className={`group/revision grid grid-cols-[4.5rem_1fr] sm:grid-cols-[5.5rem_1fr] ${muted ? "text-muted-foreground" : ""}`}><span className="pt-1 text-sm text-muted-foreground">{time}</span><div className="relative border-l pb-9 pl-6 group-last/revision:border-l-transparent group-last/revision:pb-0 sm:pl-8"><span aria-hidden className={`absolute top-2 -left-[5px] size-[9px] rounded-full ring-4 ring-background ${muted ? "border border-input bg-background" : "bg-primary"}`} /><h3 className="text-[1.0625rem] leading-7 font-semibold">{title}</h3><FormattedMessage text={description} className="mt-1 max-w-[68ch] text-sm text-muted-foreground" />{code ? <p className="mt-2 text-xs text-muted-foreground tabular-nums">{code}</p> : null}</div></article>;
}

function activeWorkspaceTab(pathname: string, search: Record<string, unknown>): string {
  const segments = pathname.split("/").filter(Boolean);
  // /workspaces/:workspaceId/...
  const section = segments[2] ?? "";
  if (!section) return "activity";
  if (section === "modules") return segments[3] ?? "product";
  if (section === "artifacts" || section === "context-evidence") return "artifacts";
  if (section === "artifact") return search.product === true ? "product" : "artifacts";
  if (section === "drafts") return "product";
  if (section === "design-evidence") return "design";
  if (section === "code") return "code";
  if (section === "workbench") return "workbench";
  if (section === "sessions") return "sessions";
  if (section === "agentsview") return "agentsview";
  if (section === "repositories") return "repositories";
  if (section === "agents") return "agents";
  if (section === "members") return "members";
  return "activity";
}

function WorkspaceLayout() {
  const { workspaceId } = workspaceLayoutRoute.useParams();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const { pathname, search } = useRouterState({
    select: (state) => ({ pathname: state.location.pathname, search: state.location.search as Record<string, unknown> }),
  });
  const active = activeWorkspaceTab(pathname, search);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return window.localStorage.getItem("concord.sidebar.collapsed") === "true"; } catch { return false; }
  });
  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try { window.localStorage.setItem("concord.sidebar.collapsed", String(next)); } catch { /* ignore */ }
      return next;
    });
  };
  const navLink = (name: string) =>
    `flex items-center rounded-md text-sm no-underline transition-colors ${
      collapsed ? "justify-center px-2 py-2" : "gap-2.5 px-2.5 py-1.5"
    } ${
      active === name
        ? "bg-primary/10 font-medium text-primary"
        : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
    }`;
  const groupLabel = collapsed
    ? "my-2 border-t border-sidebar-border"
    : "mt-5 mb-1 px-2.5 text-xs font-medium text-muted-foreground/80 first:mt-0";
  return <main className={`grid min-h-[calc(100dvh-3.25rem)] min-w-0 grid-cols-1 transition-[grid-template-columns] duration-150 ${collapsed ? "sm:grid-cols-[3.5rem_minmax(0,1fr)]" : "sm:grid-cols-[14rem_minmax(0,1fr)]"}`}>
    <aside className={`min-w-0 border-b bg-sidebar py-4 sm:border-r sm:border-b-0 sm:py-5 ${collapsed ? "px-2" : "px-3"}`}>
      <div className="sm:sticky sm:top-[4.5rem]">
        <div className={`flex items-center ${collapsed ? "justify-center" : "justify-between px-2.5"}`}>
          {!collapsed ? (
            <Link to="/" className="flex items-center gap-1.5 text-xs text-muted-foreground no-underline hover:text-foreground">
              <ArrowLeftIcon className="size-3.5" />
              All workspaces
            </Link>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-foreground"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={toggleCollapsed}
          >
            {collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
          </Button>
        </div>
        {!collapsed ? (
          <p className="mt-2.5 truncate px-2.5 text-base font-semibold tracking-tight text-foreground" title={workspace?.name}>
            {workspace?.name ?? "\u00a0"}
          </p>
        ) : null}
        <nav aria-label="Workspace" className="mt-4 flex min-w-0 flex-wrap gap-1 sm:flex-col sm:flex-nowrap sm:gap-0.5">
          {collapsed ? (
            <Link to="/" title="All workspaces" aria-label="All workspaces" className={navLink("__workspaces")}>
              <ArrowLeftIcon className="size-4 shrink-0" />
            </Link>
          ) : null}
          <Link to="/workspaces/$workspaceId" params={{ workspaceId }} title="Overview" className={navLink("activity")}>
            <LayoutGridIcon className="size-4 shrink-0" />{!collapsed ? "Overview" : null}
          </Link>
          {(() => {
            const hasProduct = Boolean(workspace?.capabilities.includes("product"));
            const hasDesign = Boolean(workspace?.capabilities.includes("design"));
            const hasDelivery = Boolean(workspace?.capabilities.includes("delivery"));
            const canManageSources = Boolean(workspace?.actions.includes("workspace.setup"));
            const canManageAgents = Boolean(workspace?.actions.some((a) => a === "engineering.use" || a === "product.use" || a === "workspace.setup"));
            const canManageMembers = Boolean(workspace?.actions.includes("members.manage"));
            const hasWorkspaceSettings = canManageSources || canManageAgents || canManageMembers;
            return (
              <>
                {collapsed ? <div className={groupLabel} aria-hidden /> : <p className={groupLabel}>Define</p>}
                {hasProduct ? (
                  <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} search={active === "product" ? productSearch(search) : {}} title="Stories" className={navLink("product")}>
                    <BookOpenIcon className="size-4 shrink-0" />{!collapsed ? "Stories" : null}
                  </Link>
                ) : null}
                {hasDesign ? (
                  <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "design" }} title="Design" className={navLink("design")}>
                    <PenToolIcon className="size-4 shrink-0" />{!collapsed ? "Design" : null}
                  </Link>
                ) : null}
                <Link to="/workspaces/$workspaceId/artifacts" params={{ workspaceId }} search={{ q: "", type: [], status: [], owner: [], capability: [] }} title="Documents" className={navLink("artifacts")}>
                  <FileTextIcon className="size-4 shrink-0" />{!collapsed ? "Documents" : null}
                </Link>

                {collapsed ? <div className={groupLabel} aria-hidden /> : <p className={groupLabel}>Build</p>}
                <Link to="/workspaces/$workspaceId/code" params={{ workspaceId }} search={{ q: "", scope: "all", symbolKind: [] }} title="Code" className={navLink("code")}>
                  <Code2Icon className="size-4 shrink-0" />{!collapsed ? "Code" : null}
                </Link>
                <Link to="/workspaces/$workspaceId/workbench" params={{ workspaceId }} title="Workbench" className={navLink("workbench")}>
                  <TerminalSquareIcon className="size-4 shrink-0" />{!collapsed ? "Workbench" : null}
                </Link>
                <Link to="/workspaces/$workspaceId/sessions" params={{ workspaceId }} title="Analysis sessions" className={navLink("sessions")}>
                  <PlayIcon className="size-4 shrink-0" />{!collapsed ? "Analysis sessions" : null}
                </Link>
                {hasDelivery ? (
                  <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "delivery" }} title="Delivery" className={navLink("delivery")}>
                    <GitPullRequestIcon className="size-4 shrink-0" />{!collapsed ? "Delivery" : null}
                  </Link>
                ) : null}
                <Link to="/workspaces/$workspaceId/agentsview" params={{ workspaceId }} title="AgentsView" className={navLink("agentsview")}>
                  <ActivityIcon className="size-4 shrink-0" />{!collapsed ? "AgentsView" : null}
                </Link>

                {hasWorkspaceSettings ? (
                  <>
                    {collapsed ? <div className={groupLabel} aria-hidden /> : <p className={groupLabel}>Workspace</p>}
                    {canManageSources ? (
                      <Link to="/workspaces/$workspaceId/repositories" params={{ workspaceId }} title="Sources" className={navLink("repositories")}>
                        <PlugIcon className="size-4 shrink-0" />{!collapsed ? "Sources" : null}
                      </Link>
                    ) : null}
                    {canManageAgents ? (
                      <Link to="/workspaces/$workspaceId/agents" params={{ workspaceId }} title="Agents & skills" className={navLink("agents")}>
                        <BotIcon className="size-4 shrink-0" />{!collapsed ? "Agents & skills" : null}
                      </Link>
                    ) : null}
                    {canManageMembers ? (
                      <Link to="/workspaces/$workspaceId/members" params={{ workspaceId }} title="Members" className={navLink("members")}>
                        <UsersIcon className="size-4 shrink-0" />{!collapsed ? "Members" : null}
                      </Link>
                    ) : null}
                  </>
                ) : null}
              </>
            );
          })()}
        </nav>
      </div>
    </aside>
    <div className="min-w-0">
      <Suspense fallback={<PageSkeleton />}><Outlet /></Suspense>
    </div>
  </main>;
}

type AnalysisSessionDetail = { session: AnalysisSession; findings: AnalysisSessionFinding[]; events: AnalysisSessionEvent[]; commands: CommandReceipt[] };

const analysisStatusVariant = (status: AnalysisSession["status"]) => status === "failed" ? "destructive" as const : status === "completed" ? "default" as const : "outline" as const;
const analysisStatusLabel = (status: AnalysisSession["status"]) => status[0]!.toUpperCase() + status.slice(1).replaceAll("_", " ");

function WorkbenchPage() {
  const { workspaceId } = workbenchRoute.useParams();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  return <WorkspaceShell workspace={workspace} active="workbench"><AgentWorkbenchView workspace={workspace} workspaceId={workspaceId} api={api} /></WorkspaceShell>;
}

function WorkspaceAgentsPage() {
  const { workspaceId } = agentsRoute.useParams();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  return <WorkspaceShell workspace={workspace} active="agents"><WorkspaceAgentsView workspace={workspace} workspaceId={workspaceId} api={api} /></WorkspaceShell>;
}

function AgentsViewPage() {
  const { workspaceId } = agentsViewRoute.useParams();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  return <WorkspaceShell workspace={workspace} active="agentsview"><AgentsViewAnalyticsView workspaceId={workspaceId} api={api} /></WorkspaceShell>;
}

function SessionsPage() {
  const { workspaceId } = sessionsRoute.useParams();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const client = useQueryClient();
  const [selectedCapabilities, setSelectedCapabilities] = useState<Capability[]>([]);
  const [originKind, setOriginKind] = useState<"task" | "artifact">("task");
  const [agentProfileId, setAgentProfileId] = useState<string>("");
  const optionalCapabilities = workspace?.capabilities.filter((capability) => capability !== "core") ?? [];
  useEffect(() => setSelectedCapabilities(optionalCapabilities), [workspaceId, workspace?.capabilities]);
  const sessionsKey = ["workspaces", workspaceId, "analysis-sessions"] as const;
  const sessions = useQuery({ queryKey: sessionsKey, queryFn: () => api<{ sessions: AnalysisSession[] }>(`/api/workspaces/${workspaceId}/analysis-sessions`) });
  const agentProfiles = useQuery({ queryKey: ["workspaces", workspaceId, "agents"], queryFn: () => api<AgentProfile[]>(`/api/workspaces/${workspaceId}/agents`) });
  const enabledAgents = (agentProfiles.data ?? []).filter((a) => a.enabled);
  const start = useMutation({
    mutationFn: (input: CreateAnalysisSessionRequest) => api<{ session: AnalysisSession }>(`/api/workspaces/${workspaceId}/analysis-sessions`, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: async ({ session }) => {
      await client.invalidateQueries({ queryKey: sessionsKey });
      await router.navigate({ to: "/workspaces/$workspaceId/sessions/$sessionId", params: { workspaceId, sessionId: session.id } });
    },
  });
  const canStart = workspace?.actions.includes("engineering.use") ?? false;
  return <WorkspaceShell workspace={workspace} active="sessions"><section className={pagePad}>
    <PageHeading>Analysis sessions</PageHeading>
    {canStart ? <Card className="mt-8 bg-card"><CardHeader><CardTitle className="text-lg font-semibold tracking-tight">Start task analysis</CardTitle><CardDescription>Analyze a task with an agent against a fixed snapshot of every source.</CardDescription></CardHeader><CardContent><form onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const reference = String(data.get("originReference"));
      const origin = originKind === "task" ? { kind: "task" as const, taskId: reference } : { kind: "artifact" as const, artifactId: reference };
      start.mutate({ origin, instruction: String(data.get("instruction")), capabilities: ["core", ...selectedCapabilities], ...(agentProfileId ? { agentProfileId } : {}) });
    }}><FieldGroup><FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-[180px_minmax(0,1fr)]"><Field><FieldLabel htmlFor="analysis-origin-kind">Origin type</FieldLabel><NativeSelect id="analysis-origin-kind" value={originKind} onChange={(event) => setOriginKind(event.target.value as "task" | "artifact")}><NativeSelectOption value="task">Task</NativeSelectOption><NativeSelectOption value="artifact">Artifact</NativeSelectOption></NativeSelect></Field><Field><FieldLabel htmlFor="analysis-origin-reference">{originKind === "task" ? "Task reference" : "Artifact reference"}</FieldLabel><Input id="analysis-origin-reference" name="originReference" placeholder={originKind === "task" ? "task-13" : "feature-checkout"} required maxLength={255} /></Field></FieldGroup><Field><FieldLabel htmlFor="analysis-agent-profile">Agent profile</FieldLabel><NativeSelect id="analysis-agent-profile" value={agentProfileId} onChange={(event) => setAgentProfileId(event.target.value)}><NativeSelectOption value="">Deterministic demo analyst (built-in)</NativeSelectOption>{enabledAgents.map((agent) => <NativeSelectOption key={agent.id} value={agent.id}>{agent.name} ({agent.scope === "workspace_bot" ? "Workspace bot" : "Personal"}, {agent.provider}/{agent.model})</NativeSelectOption>)}</NativeSelect></Field><Field><FieldLabel htmlFor="analysis-instruction">Instruction</FieldLabel><Input id="analysis-instruction" name="instruction" placeholder="Review the pinned sources" required maxLength={20_000} /></Field><FieldSet className="border p-4"><FieldLegend>Enabled capabilities</FieldLegend><FieldGroup className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Field orientation="horizontal" data-disabled><Checkbox id="analysis-capability-core" checked disabled /><FieldLabel htmlFor="analysis-capability-core">Core</FieldLabel></Field>{optionalCapabilities.map((capability) => <Field orientation="horizontal" key={capability}><Checkbox id={`analysis-capability-${capability}`} checked={selectedCapabilities.includes(capability)} onCheckedChange={(checked) => setSelectedCapabilities((current) => checked ? [...current, capability] : current.filter((item) => item !== capability))} /><FieldLabel className="capitalize" htmlFor={`analysis-capability-${capability}`}>{capability}</FieldLabel></Field>)}</FieldGroup></FieldSet>{start.isError ? <RequestErrorAlert error={start.error} /> : null}<Button className="w-fit" type="submit" disabled={start.isPending}>{start.isPending ? "Starting..." : "Start analysis"}</Button></FieldGroup></form></CardContent></Card> : null}
    {sessions.isError ? <div className="mt-6"><RequestErrorAlert error={sessions.error} /></div> : null}
    <section className="mt-12" aria-labelledby="session-ledger-heading"><div className={ledgerHead}><h2 id="session-ledger-heading" className={sectionTitle}>Session ledger</h2><span className={ledgerCount}>{sessions.data?.sessions.length ?? 0} recorded</span></div>
      {sessions.data?.sessions.map((session) => <Link key={session.id} to="/workspaces/$workspaceId/sessions/$sessionId" params={{ workspaceId, sessionId: session.id }} className="grid min-w-0 grid-cols-1 gap-4 border-b px-2 py-5 no-underline hover:bg-card/60 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"><div className="min-w-0"><p className="text-sm text-muted-foreground capitalize">{session.origin.kind}</p><h3 className="wrap-anywhere text-base font-semibold tracking-tight">{session.origin.kind === "task" ? session.origin.taskId : session.origin.artifactId}</h3><p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{session.instruction}</p></div><div className="flex flex-wrap items-center gap-2 sm:justify-end"><Badge variant={analysisStatusVariant(session.status)} >{analysisStatusLabel(session.status)}</Badge>{session.stale ? <Badge variant="outline" >Stale inputs</Badge> : null}<RelativeTime className="w-full font-mono text-[.67rem] text-muted-foreground sm:text-right" iso={session.createdAt} /></div></Link>)}
      {sessions.data?.sessions.length === 0 ? <Empty className="rounded-none border-0 py-12"><EmptyHeader><EmptyTitle className={sectionTitle}>No analysis sessions</EmptyTitle><EmptyDescription>Start a task analysis to see results here.</EmptyDescription></EmptyHeader></Empty> : null}
    </section>
  </section></WorkspaceShell>;
}

function SessionJobInspection({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
  const [open, setOpen] = useState(false);
  const inspection = useQuery({ queryKey: ["workspaces", workspaceId, "session-diagnostics", sessionId], enabled: open,
    queryFn: () => api<SessionDiagnostics>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/diagnostics`) });
  return <details className="mt-5" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">Inspect job attempts</summary>
    {inspection.error && <RequestErrorAlert error={inspection.error} />}
    {open && inspection.isPending && <p role="status">Loading job attempts...</p>}
    {inspection.data && <section aria-label="Job diagnostics" className="mt-4 grid gap-4 break-words">
      {inspection.data.attempts.map(attempt => <div key={attempt.operationId}>
        <h3>Attempt {attempt.attemptNumber}: {attempt.status}</h3>
        <dl><ReceiptRow term="Job" value={attempt.jobId ?? "Not dispatched"} /><ReceiptRow term="Operation" value={attempt.operationId} />
          <ReceiptRow term="Checkpoint" value={attempt.checkpoint ? `${attempt.checkpoint.phase} (version ${attempt.checkpoint.version})` : "No checkpoint recorded"} />
          {attempt.checkpoint && <ReceiptRow term="Request hash" value={attempt.checkpoint.requestHash} />}
          {attempt.errorCode && <ReceiptRow term="Error" value={[attempt.errorCode, attempt.errorMessage].filter(Boolean).join(": ")} />}
        </dl></div>)}
      <div><h3>Session audit events</h3><ol>{inspection.data.audit.map((event, index) =>
        <li key={index} className="text-sm">{event.at} · {event.action}: {event.outcome} · {event.actorId ?? "System"} · {event.requestId}{event.attemptNumber && <p>Attempt {event.attemptNumber}</p>}{event.reason && <p>Reason: {event.reason}</p>}</li>)}</ol></div>
    </section>}
  </details>;
}

function AnalysisSessionPage() {
  const { workspaceId, sessionId } = analysisSessionRoute.useParams();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const client = useQueryClient();
  const account = useQuery(sessionQuery());
  const detailKey = ["workspaces", workspaceId, "analysis-sessions", sessionId] as const;
  const [cancellationNote, setCancellationNote] = useState("");
  const [redriveReason, setRedriveReason] = useState("");
  useEffect(() => { setCancellationNote(""); setRedriveReason(""); }, [sessionId]);
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () => api<AnalysisSessionDetail>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`),
    refetchInterval: (query) => {
      const status = query.state.data?.session.status;
      return status && ["queued", "running", "waiting_for_approval"].includes(status) ? 2_000 : false;
    },
  });
  const [events, setEvents] = useState<AnalysisSessionEvent[]>([]);
  useEffect(() => setEvents([]), [sessionId]);
  useEffect(() => {
    if (!detail.data) return;
    setEvents((current) => mergeAnalysisEvents(current, detail.data.events));
  }, [detail.data]);
  useEffect(() => {
    if (!detail.isSuccess) return;
    const source = new EventSource(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/events`, { withCredentials: true });
    const receive = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as AnalysisSessionEvent;
      setEvents((current) => mergeAnalysisEvents(current, [event]));
      void client.invalidateQueries({ queryKey: detailKey });
      void client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "analysis-sessions"], exact: true });
    };
    for (const type of ["lifecycle", "progress", "conversation", "finding", "failure"]) source.addEventListener(type, receive as EventListener);
    source.onerror = () => { void api<Session>("/api/session").catch(() => { queryClient.clear(); window.location.assign("/login"); }); };
    return () => source.close();
  }, [client, detail.isSuccess, sessionId, workspaceId]);
  const transition = useMutation({
    mutationFn: (action: "cancel" | "retry") => {
      const input = action === "cancel" ? { reason: cancellationNote.trim() || undefined }
        : account.data?.user.isAdministrator ? { reason: redriveReason.trim(), expectedAttemptNumber: detail.data?.session.attemptCount } : {};
      return api<{ session: AnalysisSession }>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/${action}`, { method: "POST", body: JSON.stringify(input) });
    },
    onSuccess: async () => { await Promise.all([client.invalidateQueries({ queryKey: detailKey }), client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "analysis-sessions"], exact: true }), client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "session-diagnostics", sessionId] })]); },
  });
  const current = detail.data?.session;
  const restart = useMutation({
    mutationFn: () => api<{ session: AnalysisSession }>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/restart`, { method: "POST", body: "{}" }),
    onSuccess: ({ session }) => router.navigate({ to: "/workspaces/$workspaceId/sessions/$sessionId", params: { workspaceId, sessionId: session.id } }),
  });
  const review = useMutation({
    mutationFn: ({ commandId, action, ...input }: { commandId: string; action: "approve" | "deny"; note: string; expectedDigest: string; expectedDestination?: string; expectedSecretName?: string }) => api(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/commands/${commandId}/${action}`, { method: "POST", body: JSON.stringify(input) }),
    onSettled: async () => { await client.invalidateQueries({ queryKey: detailKey }); },
  });
  const origin = current?.origin.kind === "task" ? current.origin.taskId : current?.origin.artifactId;
  const originArtifactPath = current?.origin.kind === "artifact" && current.origin.artifactId.startsWith("story-")
    ? `context/product/stories/${current.origin.artifactId}.md`
    : null;
  const contextSource = current?.sources.find((s) => s.kind === "context" && s.availability === "available");
  const contextRevision = contextSource && contextSource.availability === "available" ? contextSource.revision : "";
  const parsedInstruction = current ? splitInstruction(current.instruction) : null;
  const findings = detail.data?.findings ?? [];
  const latestProgress = events.find((ev) => ev.type === "progress" || ev.type === "lifecycle");
  const isActive = Boolean(current && ["queued", "running", "waiting_for_approval"].includes(current.status));
  const continueInWorktree = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/continue`, { method: "POST", body: "{}" }),
    onSuccess: (res) => {
      void router.navigate({ to: "/workspaces/$workspaceId/workbench", params: { workspaceId }, search: { thread: res.id } as Record<string, string> });
    },
  });

  return <WorkspaceShell workspace={workspace} active="sessions" title={parsedInstruction?.headline ?? origin}><section className={`${pagePad} max-w-6xl`}>
    <nav aria-label="Breadcrumb" className="mb-6 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Link to="/workspaces/$workspaceId/sessions" params={{ workspaceId }} className="inline-flex items-center gap-1 hover:text-foreground">
        <ArrowLeftIcon className="size-3.5" />
        All sessions
      </Link>
      {originArtifactPath ? (
        <>
          <span aria-hidden>/</span>
          <Link
            to="/workspaces/$workspaceId/artifact"
            params={{ workspaceId }}
            search={artifactNavigationSearch(originArtifactPath, contextRevision, { product: true })}
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
          >
            <BookOpenIcon className="size-3.5" />
            Open source story
          </Link>
        </>
      ) : null}
    </nav>

    {detail.isError ? <RequestErrorAlert error={detail.error} /> : null}
    {current ? (
      <div className="flex flex-col gap-6">
        <header className="flex flex-col gap-4 border-b pb-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2" role="status" aria-label="Analysis status">
                <Badge variant={analysisStatusVariant(current.status)}>
                  {isActive ? <Spinner data-icon="inline-start" /> : null}
                  {analysisStatusLabel(current.status)}
                </Badge>
                <Badge variant="outline" className="font-mono text-xs">
                  {current.executionProvenance.provider}/{current.executionProvenance.model}
                </Badge>
                {current.attemptCount > 1 ? (
                  <Badge variant="secondary">Attempt {current.attemptCount}</Badge>
                ) : null}
                {current.stale ? <Badge variant="destructive">Stale inputs</Badge> : null}
              </div>
              <h1 className={`${pageTitle} break-words`}>{parsedInstruction?.headline || origin}</h1>
              {parsedInstruction?.details ? (
                <FormattedMessage text={parsedInstruction.details} className="max-w-3xl text-sm leading-6 text-muted-foreground" />
              ) : null}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {workspace?.actions.includes("engineering.use") && current.status === "completed" ? (
                <Button size="sm" disabled={continueInWorktree.isPending} onClick={() => continueInWorktree.mutate()}>
                  {continueInWorktree.isPending ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                  {continueInWorktree.isPending ? "Starting worktree..." : "Continue in worktree"}
                </Button>
              ) : null}
              {workspace?.actions.includes("engineering.use") && isActive && !current.cancellation ? (
                <div className="flex flex-wrap items-end gap-2"><Field className="w-auto"><FieldLabel htmlFor="analysis-cancellation-note">Cancellation reason (optional)</FieldLabel>
                  <Input id="analysis-cancellation-note" value={cancellationNote} maxLength={1000} onChange={event => setCancellationNote(event.target.value)} /></Field>
                <Button size="sm" variant="outline" disabled={transition.isPending} onClick={() => transition.mutate("cancel")}>
                  Cancel analysis
                </Button></div>
              ) : null}
              {account.data?.user.isAdministrator && workspace?.actions.includes("engineering.use") && current.status === "failed" && current.error?.code === "pi_durable_dispatch_unconfirmed" &&
                <Button size="sm" disabled={restart.isPending} onClick={() => restart.mutate()}>Start new session from recorded inputs</Button>}
              {workspace?.actions.includes("engineering.use") && current.status === "failed" && current.error?.retryable ? (
                <div className="flex flex-wrap items-end gap-2">{account.data?.user.isAdministrator && <Field className="w-auto"><FieldLabel htmlFor="analysis-redrive-reason">Redrive reason</FieldLabel>
                  <Input id="analysis-redrive-reason" value={redriveReason} required maxLength={1000} onChange={event => setRedriveReason(event.target.value)} /></Field>}
                <Button size="sm" disabled={!account.data || transition.isPending || (account.data.user.isAdministrator && !redriveReason.trim())} onClick={() => transition.mutate("retry")}>
                  Retry analysis
                </Button></div>
              ) : null}
            </div>
          </div>
        </header>

        {transition.isError ? <RequestErrorAlert error={transition.error} /> : null}
        {restart.isError ? <RequestErrorAlert error={restart.error} /> : null}
        {continueInWorktree.isError ? <RequestErrorAlert error={continueInWorktree.error} /> : null}
        {current.stale ? (
          <Alert role="status">
            <AlertTitle>Pinned inputs are stale</AlertTitle>
            <AlertDescription>Sources have changed since this ran. Findings below refer to the pinned revisions in Pinned inputs.</AlertDescription>
          </Alert>
        ) : null}
        {current.cancellation ? (
          <Alert>
            <AlertTitle>Cancellation recorded</AlertTitle>
            <AlertDescription>{current.cancellation.reason ?? "No reason was provided."} Requested {new Date(current.cancellation.requestedAt).toLocaleString()}.</AlertDescription>
          </Alert>
        ) : null}
        {current.error ? (
          <Alert variant="destructive">
            <AlertTitle>{current.error.code}</AlertTitle>
            <AlertDescription>{current.error.message}{current.error.retryable ? " This failure can be retried." : " This failure is not retryable."}</AlertDescription>
          </Alert>
        ) : null}

        {detail.data?.commands.length ? (
          <section className="flex min-w-0 flex-col gap-4" aria-label="Command receipts">
            {detail.data.commands.map((receipt) => (
              <CommandReceiptCard
                key={receipt.id}
                receipt={receipt}
                userId={account.data?.user.id ?? ""}
                canReview={Boolean(account.data && workspace?.actions.includes("reviews.manage"))}
                stale={current.stale}
                cancelled={Boolean(current.cancellation)}
                onReview={(commandId, action, note) => review.mutateAsync({ commandId, action, note, expectedDigest: receipt.digest, expectedDestination: receipt.requestedDestination, expectedSecretName: receipt.requestedSecretName })}
                onAccessRequest={async scope => {
                  const kind = "destination" in scope ? "destination" : "secret";
                  await api(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/commands/${receipt.id}/${kind}`, { method: "POST", body: JSON.stringify({ ...scope, expectedDigest: receipt.digest }) });
                  await client.invalidateQueries({ queryKey: detailKey });
                }}
              />
            ))}
          </section>
        ) : null}

        <Tabs defaultValue="findings" className="flex flex-col gap-5">
          <TabsList className="w-fit">
            <TabsTrigger value="findings">
              Findings
              <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{findings.length}</Badge>
            </TabsTrigger>
            <TabsTrigger value="activity">
              Activity
              <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{events.length}</Badge>
            </TabsTrigger>
            <TabsTrigger value="inputs">
              Pinned inputs
              <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{current.sources.length}</Badge>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="findings" className="mt-0 flex flex-col gap-5">
            {isActive && findings.length === 0 ? (
              <Card>
                <CardContent className="flex items-start gap-3 py-6">
                  <Spinner className="mt-0.5 shrink-0" />
                  <div className="flex flex-col gap-1">
                    <p className="text-sm font-medium text-foreground">
                      {latestProgress && "message" in latestProgress ? latestProgress.message : "Analyzing pinned sources..."}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Findings will appear here automatically as they are recorded.
                    </p>
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {findings.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-5">
                {findings.map((finding) => (
                  <AnalysisFindingCard key={finding.id} workspaceId={workspaceId} session={current} finding={finding} />
                ))}
              </div>
            ) : !isActive ? (
              <Empty className="border py-12">
                <EmptyHeader>
                  <EmptyTitle>No findings recorded</EmptyTitle>
                  <EmptyDescription>This analysis finished without recording structured findings. Check the Activity tab for the full transcript.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : null}
          </TabsContent>

          <TabsContent value="activity" className="mt-0">
            <Card>
              <CardHeader className="border-b pb-4">
                <CardTitle className="text-base font-semibold">Activity replay</CardTitle>
                <CardDescription>Live lifecycle, progress, and conversation events for this analysis run.</CardDescription>
              </CardHeader>
              <CardContent className="pt-6">
                <div className="max-w-4xl">
                  {events.map((event) => <AnalysisEventRevision event={event} key={event.id} />)}
                  {events.length === 0 ? <Revision time="Now" title="Loading replay" description="Loading events..." /> : null}
                  {account.data?.user.isAdministrator && <SessionJobInspection key={sessionId} workspaceId={workspaceId} sessionId={sessionId} />}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="inputs" className="mt-0 flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-mono">
                {current.executionProvenance.agent} ({current.executionProvenance.provider}/{current.executionProvenance.model}) via {current.executionProvenance.adapter}
              </span>
              {origin ? <span className="font-mono">Origin: {origin}</span> : null}
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-2">
              {current.sources.map((source) => (
                <Card key={source.kind} className="min-w-0">
                  <CardHeader>
                    <CardTitle className="text-base font-semibold tracking-tight capitalize">{source.kind}</CardTitle>
                    <CardAction>
                      <Badge variant={source.availability === "available" ? "default" : "outline"}>{source.availability}</Badge>
                    </CardAction>
                  </CardHeader>
                  <CardContent>
                    {source.availability === "available" ? (
                      <dl className="text-xs">
                        <ReceiptRow term="Pinned revision" value={source.revision} accent />
                        <ReceiptRow term="Snapshot" value={source.snapshotId} />
                        <ReceiptRow term="Connection" value={source.connectionId} />
                        <ReceiptRow term="Source generation" value={String(source.sourceGeneration)} />
                      </dl>
                    ) : (
                      <>
                        <p className="text-sm leading-6 text-muted-foreground">{source.reason}</p>
                        {source.revision ? (
                          <dl className="mt-4 text-xs">
                            <ReceiptRow term="Last known revision" value={source.revision} />
                            <ReceiptRow term="Connection" value={source.connectionId!} />
                            <ReceiptRow term="Source generation" value={String(source.sourceGeneration)} />
                          </dl>
                        ) : (
                          <p className="mt-4 font-mono text-xs text-muted-foreground">No source provenance was available.</p>
                        )}
                      </>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>
        </Tabs>
      </div>
    ) : <p role="status" className="text-sm text-muted-foreground">Loading analysis receipt...</p>}
  </section></WorkspaceShell>;
}

function mergeAnalysisEvents(current: AnalysisSessionEvent[], incoming: AnalysisSessionEvent[]) {
  const byId = new Map(current.map((event) => [event.id, event]));
  for (const event of incoming) byId.set(event.id, event);
  return [...byId.values()].toSorted((left, right) => right.sequence - left.sequence || right.id - left.id);
}

function ReceiptRow({ term, value, accent = false }: { term: string; value: string; accent?: boolean }) {
  return <div className="border-b py-3 last:border-b-0"><dt className="text-muted-foreground">{term}</dt><dd className="wrap-anywhere">{accent ? <span className={pin}>{value}</span> : <span className="font-mono">{value}</span>}</dd></div>;
}

function AnalysisEventRevision({ event }: { event: AnalysisSessionEvent }) {
  const title = event.type === "lifecycle" ? event.status : event.type === "conversation" ? `${event.role} message` : event.type === "finding" ? "Finding recorded" : event.type;
  const description = event.type === "finding" ? event.finding.title : event.message;
  return <Revision time={<RelativeTime iso={event.createdAt} />} title={title[0]!.toUpperCase() + title.slice(1)} description={description} code={`event ${event.id} · sequence ${event.sequence}${event.attemptNumber ? ` · attempt ${event.attemptNumber}` : ""}`} />;
}

function AnalysisFindingCard({ workspaceId, session, finding }: { workspaceId: string; session: AnalysisSession; finding: AnalysisSessionFinding }) {
  const uncertaintyVariant = finding.uncertainty === "high" ? "destructive" : finding.uncertainty === "medium" ? "secondary" : "outline";
  return (
    <Card className="min-w-0 bg-card">
      <CardHeader className="border-b pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle className="text-base font-semibold tracking-tight leading-snug">{finding.title}</CardTitle>
          <div className="flex shrink-0 flex-wrap gap-1.5">
            <Badge variant="outline" className="capitalize">Coverage: {finding.evidenceCoverage.level}</Badge>
            <Badge variant={uncertaintyVariant} className="capitalize">Uncertainty: {finding.uncertainty}</Badge>
          </div>
        </div>
        <div className="pt-2">
          <FormattedMessage text={finding.summary} className="max-w-[76ch] text-sm leading-6 text-foreground/90" />
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5 pt-4">
        {finding.evidenceReferences.length > 0 ? (
          <section aria-label="Evidence references" className="flex flex-col gap-2">
            <AiSourcesTrace
              sources={finding.evidenceReferences}
              workspaceId={workspaceId}
              sessionId={session.id}
              codeAvailable={Boolean(session.sources.find((item) => item.kind === "code" && item.availability === "available"))}
              defaultOpen
            />
            {finding.evidenceCoverage.unavailableSources.map((source) => (
              <p key={source.source} className="text-xs text-muted-foreground">
                <strong className="capitalize">{source.source} unavailable:</strong> {source.reason}
              </p>
            ))}
          </section>
        ) : null}

        {finding.relationships.length > 0 ? (
          <section aria-label="Finding relationships" className="flex flex-col gap-2 border-t pt-4">
            <h4 className="text-xs font-semibold text-muted-foreground">Relationships</h4>
            <ul className="flex flex-wrap gap-2">
              {finding.relationships.map((relationship, index) => (
                <li key={`${relationship.source}-${relationship.target}-${index}`} className="flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 text-xs">
                  <Badge variant="outline" className="font-mono text-[.62rem]">{relationship.type}</Badge>
                  <span className="font-mono text-muted-foreground">{relationship.source}</span>
                  <span aria-hidden className="text-muted-foreground">→</span>
                  <span className="font-mono text-foreground">{relationship.target}</span>
                  <span className="text-muted-foreground">{relationship.provenance === "human_confirmed" ? "Human-confirmed" : "Agent-discovered"}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}

function AnalysisEvidencePage() {
  const { workspaceId, sessionId } = analysisEvidenceRoute.useParams();
  const search = analysisEvidenceRoute.useSearch();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const evidence = useQuery({
    queryKey: ["workspaces", workspaceId, "analysis-sessions", sessionId, "evidence", search.source, search.reference],
    queryFn: () => api<AnalysisSessionEvidenceDetail>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/evidence?source=${search.source}&reference=${encodeURIComponent(search.reference)}`),
    enabled: Boolean(search.reference),
  });
  const title = evidence.data?.source === "context" ? evidence.data.metadata.title ?? evidence.data.metadata.path : evidence.data?.metadata.path;
  return <WorkspaceShell workspace={workspace} active="sessions"><section className={pagePad}>
    <Link to="/workspaces/$workspaceId/sessions/$sessionId" params={{ workspaceId, sessionId }} className="mb-8 inline-block text-xs">← Analysis receipt</Link>
    {!search.reference ? <ErrorAlert message="This link has no target." /> : evidence.isError ? <RequestErrorAlert error={evidence.error} /> : null}
    {search.reference ? evidence.data ? <><p className={`${eyebrow} mb-3`}>Pinned {evidence.data.source} evidence</p><h1 className={`${pageTitle} wrap-anywhere pb-8`}>{title}</h1><Separator /><dl className="my-8 grid min-w-0 grid-cols-1 gap-4 text-xs sm:grid-cols-2"><ReceiptRow term="Reference" value={evidence.data.reference} /><ReceiptRow term="Pinned revision" value={evidence.data.revision} accent /></dl><pre className="max-w-full overflow-x-auto bg-secondary p-5 text-xs"><code aria-label="Pinned evidence content" className="block w-max min-w-full whitespace-pre font-mono">{evidence.data.content}</code></pre></> : evidence.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading pinned evidence...</p> : null : null}
  </section></WorkspaceShell>;
}

function RepositoriesPage() {
  const { workspaceId } = repositoriesRoute.useParams();
  return <RepositoriesPageView workspaceId={workspaceId} />;
}

function CodePage() {
  const { workspaceId } = codeRoute.useParams();
  const search = codeRoute.useSearch();
  return <CodePageView workspaceId={workspaceId} search={search} />;
}

function CodeFilePage() {
  const { workspaceId } = codeFileRoute.useParams();
  const search = codeFileRoute.useSearch();
  return <CodeFilePageView workspaceId={workspaceId} search={search} />;
}

function ArtifactsPage() {
  const { workspaceId } = artifactsRoute.useParams();
  const search = artifactsRoute.useSearch();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const artifacts = useQuery({ queryKey: ["workspaces", workspaceId, "artifacts", search], queryFn: () => {
    const query = new URLSearchParams();
    if (search.q) query.set("q", search.q);
    search.type.forEach((value) => query.append("type", value));
    search.status.forEach((value) => query.append("status", value));
    search.owner.forEach((value) => query.append("owner", value));
    search.capability.forEach((value) => query.append("capability", value));
    const suffix = query.size ? `?${query}` : "";
    return api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts${suffix}`);
  } });
  const activeFilters: Array<[string, string]> = [
    ...(search.q ? [["Search", search.q] as [string, string]] : []),
    ...search.type.map((value) => ["Type", value] as [string, string]),
    ...search.status.map((value) => ["Status", value] as [string, string]),
    ...search.owner.map((value) => ["Owner", value] as [string, string]),
    ...search.capability.map((value) => ["Capability", value] as [string, string]),
  ];
  return <WorkspaceShell workspace={workspace} active="artifacts"><section className={pagePad}>
    <h1 className="sr-only">Documents</h1>
    {workspace?.actions.some((action) => action === "product.use" || action === "design.use" || action === "delivery.use") ? <div className="mb-4 flex justify-end"><Button size="sm" render={<Link to="/workspaces/$workspaceId/drafts/new" params={{ workspaceId }} />}>New draft</Button></div> : null}
    <form className="border-b py-6" aria-label="Search and filter artifacts" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void router.navigate({ to: "/workspaces/$workspaceId/artifacts", params: { workspaceId }, search: {
        q: String(data.get("q") ?? "").trim(),
        type: normalizedEnumValues(data.getAll("type"), artifactTypes),
        status: normalizedEnumValues(data.getAll("status"), artifactStatuses),
        owner: normalizedSearchValues(String(data.get("owner") ?? "").split(",")),
        capability: normalizedEnumValues(data.getAll("capability"), workspace?.capabilities ?? []),
      } });
    }}>
      <FieldGroup key={JSON.stringify(search)} className="grid grid-cols-1 items-start gap-4 max-[420px]:[&_[data-slot=native-select-wrapper]]:w-full max-[420px]:[&_button]:w-full md:grid-cols-2 xl:grid-cols-[minmax(220px,1.5fr)_repeat(4,minmax(140px,1fr))_auto]">
        <Field><FieldLabel htmlFor="artifact-search">Search</FieldLabel><Input id="artifact-search" name="q" type="search" defaultValue={search.q} maxLength={200} placeholder="ID, title, path, owner, or content" /></Field>
        <Field><FieldLabel htmlFor="artifact-type">Type</FieldLabel><NativeSelect id="artifact-type" name="type" multiple defaultValue={search.type} className="w-full">{artifactTypes.map((type) => <NativeSelectOption key={type} value={type}>{type.replaceAll("-", " ")}</NativeSelectOption>)}</NativeSelect></Field>
        <Field><FieldLabel htmlFor="artifact-status">Status</FieldLabel><NativeSelect id="artifact-status" name="status" multiple defaultValue={search.status} className="w-full">{artifactStatuses.map((status) => <NativeSelectOption key={status} value={status}>{status}</NativeSelectOption>)}</NativeSelect></Field>
        <Field><FieldLabel htmlFor="artifact-owner">Owners</FieldLabel><Input id="artifact-owner" name="owner" defaultValue={search.owner.join(", ")} placeholder="name@example.com, ..." /></Field>
        <Field><FieldLabel htmlFor="artifact-capability">Capability</FieldLabel><NativeSelect id="artifact-capability" name="capability" multiple defaultValue={search.capability} className="w-full">{workspace?.capabilities.map((capability) => <NativeSelectOption key={capability} value={capability}>{capability}</NativeSelectOption>)}</NativeSelect></Field>
        <div className="flex flex-wrap gap-2 self-end"><Button type="submit">Apply</Button>{activeFilters.length ? <Button type="button" variant="outline" onClick={() => void router.navigate({ to: "/workspaces/$workspaceId/artifacts", params: { workspaceId }, search: { q: "", type: [], status: [], owner: [], capability: [] } })}>Clear</Button> : null}</div>
      </FieldGroup>
    </form>
    {artifacts.isError ? <div className="mt-6"><ErrorAlert message={artifacts.error.message} /></div> : null}
    {artifacts.data ? <><SourceNotice sourceStatus={artifacts.data.sourceStatus} errorCode={artifacts.data.sourceErrorCode} indexedRevision={artifacts.data.indexedRevision} sourceRevision={artifacts.data.sourceRevision} indexStatus={artifacts.data.indexStatus} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3" role="status"><p className="text-sm font-semibold">{artifacts.data.artifacts.length} {artifacts.data.artifacts.length === 1 ? "result" : "results"}</p>{activeFilters.length ? <ul className="flex flex-wrap gap-2" aria-label="Active filters">{activeFilters.map(([name, value]) => <li key={`${name}-${value}`}><Badge variant="outline" className="max-w-full"><span className="wrap-anywhere">{name}: {value}</span></Badge></li>)}</ul> : <p className="text-xs text-muted-foreground">No active filters</p>}</div>
      <div className="border-t">{artifacts.data.artifacts.map((artifact) => <Link key={artifact.path} to="/workspaces/$workspaceId/artifact" params={{ workspaceId }} search={{ path: artifact.path }} className="grid grid-cols-1 items-center gap-5 border-b px-2 py-5 no-underline hover:bg-card/60 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-8">
        <div className="min-w-0"><p className="text-sm text-muted-foreground capitalize">{artifact.type}</p><h2 className="my-1 text-base font-semibold tracking-tight font-medium">{artifact.title ?? artifact.path.split("/").at(-1)}</h2><code className="wrap-anywhere font-mono text-[.67rem] text-muted-foreground">{artifact.path}</code></div>
        <div className="flex flex-col items-start gap-2 text-xs text-muted-foreground sm:items-end"><Badge  variant={artifact.authoritative ? "outline" : "destructive"}>{artifact.authoritative ? "Authoritative" : `${artifact.errors.length} validation ${artifact.errors.length === 1 ? "error" : "errors"}`}</Badge><span>{artifact.status ?? "No status"}</span></div>
      </Link>)}</div>
      {artifacts.data.artifacts.length === 0 ? <Empty className="rounded-none border-0 py-16"><EmptyHeader><EmptyTitle className={sectionTitle}>No canonical artifacts</EmptyTitle><EmptyDescription>This commit has no Markdown files in the context folders.</EmptyDescription></EmptyHeader></Empty> : null}
    </> : null}
  </section></WorkspaceShell>;
}

function DesignEvidencePage() {
  const { workspaceId } = designEvidenceRoute.useParams();
  const search = designEvidenceRoute.useSearch();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const history = useQuery({ queryKey: ["workspaces", workspaceId, "penpot", search.source, "snapshots"],
    queryFn: () => api<PenpotSnapshotHistory>(`/api/workspaces/${workspaceId}/penpot/sources/${encodeURIComponent(search.source)}/snapshots`) });
  const snapshot = history.data?.snapshots.find(item => item.id === search.snapshot);
  const object = snapshot?.objects.find(item => item.id === search.object);
  return <WorkspaceShell workspace={workspace} active="design" title="Pinned design evidence">
    <section className={`${pagePad} max-w-5xl space-y-4 break-all`} aria-label="Pinned design evidence">
      <h1 className="font-semibold">Pinned design evidence</h1>
      {history.isPending ? <p>Loading evidence...</p> : history.isError ? <RequestErrorAlert error={history.error} /> :
        !snapshot ? <p>The cited snapshot is unavailable.</p> : <>
          <p>Source {search.source} · revision {snapshot.sourceRevision} · snapshot {snapshot.id}</p>
          <p>Object {search.object}</p>
          {object ? <p>{object.kind} “{object.name}” · page {object.pageId ?? "not recorded"}</p> : <p>Object absent from this snapshot.</p>}
        </>}
    </section>
  </WorkspaceShell>;
}

function ContextEvidencePage() {
  const { workspaceId } = contextEvidenceRoute.useParams();
  const search = contextEvidenceRoute.useSearch();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const detail = useQuery({ queryKey: ["workspaces", workspaceId, "context-evidence", search],
    queryFn: () => api<{ artifact: { properties: Record<string, unknown>; markdown: string } | null }>(
      `/api/workspaces/${workspaceId}/context-evidence?${new URLSearchParams(search)}`) });
  return <WorkspaceShell workspace={workspace} active="artifacts" title="Pinned context evidence">
    <section className={`${pagePad} max-w-5xl space-y-4`} aria-label="Pinned context evidence">
      <h1 className="font-semibold">Pinned context evidence</h1><code className="break-all">{search.path} @ {search.revision}</code>
      {detail.isPending ? <p>Loading evidence...</p> : detail.isError ? <RequestErrorAlert error={detail.error} /> :
        detail.data.artifact ? <>
          <h2>Recorded properties and relationships</h2><pre className="whitespace-pre-wrap break-words">{JSON.stringify(detail.data.artifact.properties, null, 2)}</pre>
          <h2>Recorded Markdown</h2><pre className="whitespace-pre-wrap break-words">{detail.data.artifact.markdown}</pre>
        </> : <p>No visible artifact at this path in the cited revision.</p>}
    </section>
  </WorkspaceShell>;
}

function ArtifactPage() {
  const { workspaceId } = artifactRoute.useParams();
  const { path, revision, product } = artifactRoute.useSearch();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const detail = useQuery({ queryKey: ["workspaces", workspaceId, "artifact", path, revision], queryFn: () => api<ArtifactDetail>(`/api/workspaces/${workspaceId}/artifact?path=${encodeURIComponent(path)}${revision ? `&revision=${encodeURIComponent(revision)}` : ""}`), enabled: Boolean(path) });
  const artifact = detail.data?.artifact;
  const inProduct = Boolean(workspace?.actions.includes("product.use") && (product || path.startsWith("context/product/stories/")));
  const navigation = { ...productNavigation(router.state.location.search), ...(inProduct ? { product: true as const } : {}) };
  const [depth, setDepth] = useState(1);
  const neighborhood = useQuery({ queryKey: ["workspaces", workspaceId, "artifact-neighborhood", artifact?.artifactId, depth], queryFn: () => api<ArtifactNeighborhood>(`/api/workspaces/${workspaceId}/artifacts/${artifact!.artifactId}/neighborhood?depth=${depth}`), enabled: Boolean(artifact?.artifactId) });

  const isStoryOrFeature = Boolean(artifact?.id && (artifact.type === "story" || artifact.type === "feature"));
  const [activeValidationId, setActiveValidationId] = useState<string | null>(null);
  const storySessionsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "analysis-sessions"],
    queryFn: () => api<{ sessions: AnalysisSession[] }>(`/api/workspaces/${workspaceId}/analysis-sessions`),
    enabled: isStoryOrFeature && Boolean(workspace?.actions.some((a) => a === "product.use" || a === "engineering.use" || a === "reviews.manage")),
    retry: false,
  });
  const storyThreadsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "workbench", "threads"],
    queryFn: () => api<Array<{ id: string; title: string; status: string; storyArtifactId: string | null; storyPath: string | null; pullRequestNumber: number | null; pullRequestUrl: string | null }>>(`/api/workspaces/${workspaceId}/workbench/threads`),
    enabled: isStoryOrFeature,
    retry: false,
  });
  const storyPrsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "pull-requests"],
    queryFn: () => api<{ pullRequests: Array<{ number: number; title: string; body: string; state: string; headRef: string; url: string }> }>(`/api/workspaces/${workspaceId}/pull-requests`),
    enabled: isStoryOrFeature,
    retry: false,
  });
  const storyValidationSessions = (storySessionsQuery.data?.sessions ?? []).filter(
    (s) => s.origin.kind === "artifact" && artifact?.id && s.origin.artifactId === artifact.id,
  );
  const latestValidationId = activeValidationId ?? storyValidationSessions[0]?.id ?? null;
  const storyThreads = (storyThreadsQuery.data ?? []).filter(
    (t) => (artifact?.id && t.storyArtifactId === artifact.id) || t.storyPath === artifact?.path,
  );
  const activeStoryThread = storyThreads.find((t) => t.status === "active");
  const storyPrs = (storyPrsQuery.data?.pullRequests ?? []).filter(
    (pr) => (artifact?.path && pr.body.includes(artifact.path)) || (artifact?.id && pr.headRef.toLowerCase().includes(artifact.id.slice(0, 16).toLowerCase())),
  );
  const openStoryPr = storyPrs.find((pr) => pr.state === "open");
  const mergedStoryPr = storyPrs.find((pr) => pr.state === "closed" || pr.state === "merged");
  const hasCompletedValidation = storyValidationSessions.some((s) => s.status === "completed");

  const lifecycleStage = mergedStoryPr
    ? "Shipped"
    : openStoryPr
      ? "In review"
      : activeStoryThread
        ? "In progress"
        : hasCompletedValidation
          ? "Validated"
          : "Published";

  const owners = Array.isArray(artifact?.properties?.owners) ? (artifact.properties.owners as string[]) : [];
  const capabilities = Array.isArray(artifact?.properties?.capabilities) ? (artifact.properties.capabilities as string[]) : [];
  const hasTraceability = Boolean(
    detail.data && (
      detail.data.backlinks.length > 0
      || detail.data.incomingRelationships.length > 0
      || detail.data.outgoingRelationships.length > 0
    ),
  );
  const isSourceHealthy = detail.data?.indexStatus === "current" && detail.data?.sourceStatus === "current";

  return <WorkspaceShell workspace={workspace} active={inProduct ? "product" : "artifacts"} title={artifact?.title ?? artifact?.path}><section className={`${pagePad} max-w-6xl`}>
    {inProduct ? (
      <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} search={productSearch(router.state.location.search)} className="mb-6 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        ← Product stories
      </Link>
    ) : (
      <Link to="/workspaces/$workspaceId/artifacts" params={{ workspaceId }} search={{ q: "", type: [], status: [], owner: [], capability: [] }} className="mb-6 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        ← All artifacts
      </Link>
    )}
    {detail.isError ? <ErrorAlert message={detail.error.message} /> : null}
    {detail.isError && revision ? <Link to="/workspaces/$workspaceId/artifact" params={{ workspaceId }} search={{ ...navigation, path }}>Open current artifact</Link> : null}
    {detail.data && artifact ? (
      <div className="flex flex-col gap-6">
        {/* Focused Story Header with live stage + role-aware primary next action */}
        <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-6">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="capitalize">{artifact.type?.replaceAll("-", " ") ?? "Artifact"}</Badge>
              {isStoryOrFeature ? (
                <Badge variant={lifecycleStage === "Shipped" ? "default" : "secondary"}>{lifecycleStage}</Badge>
              ) : artifact.status ? (
                <Badge variant="secondary" className="capitalize">{artifact.status}</Badge>
              ) : null}
              {artifact.type === "story" ? <StoryFeatureLink artifact={artifact} workspaceId={workspaceId} revision={detail.data.indexedRevision} /> : null}
            </div>
            <h1 className={`${pageTitle} break-words`}>{artifact.title ?? "Invalid artifact"}</h1>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {isStoryOrFeature && workspace?.actions.includes("engineering.use") && activeStoryThread ? (
              <Link to="/workspaces/$workspaceId/workbench" params={{ workspaceId }} search={{ thread: activeStoryThread.id } as Record<string, string>} className={buttonVariants({ size: "sm" })}>
                <TerminalSquareIcon data-icon="inline-start" />
                Continue thread
              </Link>
            ) : isStoryOrFeature && (workspace?.actions.includes("delivery.use") || workspace?.actions.includes("reviews.manage")) && openStoryPr ? (
              <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "delivery" }} className={buttonVariants({ size: "sm" })}>
                <GitPullRequestIcon data-icon="inline-start" />
                Review PR #{openStoryPr.number}
              </Link>
            ) : null}
            {isStoryOrFeature && workspace?.actions.some((a) => a === "product.use" || a === "engineering.use") ? (
              <ValidateArtifactButton
                workspaceId={workspaceId}
                artifactId={artifact.id!}
                title={artifact.title ?? artifact.path}
                capabilities={workspace.capabilities}
                onStarted={(sessionId) => setActiveValidationId(sessionId)}
              />
            ) : null}
            {(artifact.authoritative || (artifact.type === "story" && artifact.id && artifact.title && artifact.status)) && workspace?.actions.includes(`${artifact.path.split("/")[1]}.use` as WorkspaceAction) ? (
              <StartDraftButton workspaceId={workspaceId} path={artifact.path} baseRevision={detail.data.indexedRevision} />
            ) : null}
            {artifact.type === "story" && artifact.path.startsWith("context/product/stories/") && workspace?.actions.includes("product.use") ? (
              <DeleteStoryButton workspaceId={workspaceId} path={artifact.path} title={artifact.title ?? artifact.path} />
            ) : null}
          </div>
        </header>

        {/* Only surface sync banner when something actually needs attention */}
        {!isSourceHealthy ? (
          <SourceNotice sourceStatus={detail.data.sourceStatus} errorCode={detail.data.sourceErrorCode} indexedRevision={detail.data.indexedRevision} sourceRevision={detail.data.sourceRevision} indexStatus={detail.data.indexStatus} />
        ) : null}

        {!artifact.authoritative ? (
          <Alert variant="destructive">
            <AlertTitle>Not authoritative</AlertTitle>
            <AlertDescription>
              <p>Fix these validation errors in the context repository before relying on this artifact.</p>
              <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5">
                {artifact.errors.map((item, index) => (
                  <li key={`${item.code}-${index}`}><code className="font-mono">{item.field ?? artifact.path}</code> {item.message}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Primary 2-column layout: Story + Inline Validation + Most-used Actions on left, Clean Metadata on right */}
        <div className="grid min-w-0 grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_310px]">
          <div className="flex min-w-0 flex-col gap-8">
            <article className={`${markdownBody} max-w-[68ch] min-w-0`}>
              <ArtifactMarkdown artifact={artifact} workspaceId={workspaceId} revision={detail.data.indexedRevision} navigation={navigation} />
            </article>

            {isStoryOrFeature && latestValidationId ? (
              <InlineStoryValidationCard
                workspaceId={workspaceId}
                sessionId={latestValidationId}
                canEngineer={Boolean(workspace?.actions.includes("engineering.use"))}
                priorCount={Math.max(0, storyValidationSessions.length - 1)}
              />
            ) : null}

            {artifact.id && (artifact.type === "story" || artifact.type === "feature") && workspace?.actions.includes("engineering.use") ? (
              <ImplementStoryCard workspaceId={workspaceId} artifactId={artifact.id} path={artifact.path} title={artifact.title ?? artifact.path} api={api} />
            ) : null}

            {artifact.id && workspace?.capabilities.includes("design") ? (
              <StoryDesignLinksCard workspaceId={workspaceId} storyArtifactId={artifact.id} artifactRevision={detail.data.indexedRevision}
                connectionId={detail.data.connectionId}
                featurePath={artifact.type === "feature" ? artifact.path : undefined}
                draftContext={workspace.actions.includes("delivery.use") ? { workspaceId, owners: artifact.owners, capabilities: workspace.capabilities, api } : undefined}
                canEdit={Boolean(artifact.authoritative && isSourceHealthy && (workspace.actions.includes("product.use") || workspace.actions.includes("design.use")))} api={api} />
            ) : null}
            {artifact.id && artifact.type === "requirement" && workspace?.actions.includes("product.use") &&
              <RequirementImpactCard key={`${workspaceId}:${artifact.id}`} workspaceId={workspaceId} stableId={artifact.id} owners={artifact.owners} workspace={workspace} api={api} />}
            {artifact.type === "requirement" && artifact.authoritative && artifact.status === "approved" && isSourceHealthy && workspace?.actions.includes("delivery.use") &&
              <StartImplementationPlan key={`${artifact.path}:${detail.data.indexedRevision}`} workspaceId={workspaceId} path={artifact.path}
                revision={detail.data.indexedRevision} hasDesign={workspace.capabilities.includes("design")} />}
          </div>

          <aside className="flex min-w-0 flex-col gap-5 xl:sticky xl:top-6 xl:self-start">
            <Card>
              <CardHeader className="border-b pb-3">
                <CardTitle className="text-sm font-semibold">Details</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4 pt-4 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Status</span>
                  <Badge variant="secondary" className="capitalize">{artifact.status ?? "unknown"}</Badge>
                </div>

                {owners.length > 0 ? (
                  <div className="flex flex-col gap-1.5 border-t pt-3">
                    <span className="text-muted-foreground">Owners</span>
                    <div className="flex flex-wrap gap-1.5">
                      {owners.map((owner) => (
                        <Badge key={owner} variant="outline" className="font-normal">{owner}</Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {capabilities.length > 0 ? (
                  <div className="flex flex-col gap-1.5 border-t pt-3">
                    <span className="text-muted-foreground">Capabilities</span>
                    <div className="flex flex-wrap gap-1.5">
                      {capabilities.map((cap) => (
                        <Badge key={cap} variant="outline" className="capitalize">{cap}</Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                <details className="border-t pt-3">
                  <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Technical details</summary>
                  <dl className="mt-3 flex flex-col gap-2.5">
                    <div>
                      <dt className="text-muted-foreground">Source path</dt>
                      <dd className="mt-0.5 wrap-anywhere font-mono">{artifact.path}</dd>
                    </div>
                    {artifact.id ? (
                      <div>
                        <dt className="text-muted-foreground">Stable ID</dt>
                        <dd className="mt-0.5 wrap-anywhere font-mono">{artifact.id}</dd>
                      </div>
                    ) : null}
                    <div>
                      <dt className="text-muted-foreground">Indexed revision</dt>
                      <dd className="mt-0.5 font-mono">{detail.data.indexedRevision.slice(0, 7)}</dd>
                    </div>
                  </dl>
                </details>
              </CardContent>
            </Card>

            {hasTraceability ? (
              <Card>
                <CardHeader className="border-b pb-3">
                  <CardTitle className="text-sm font-semibold">Traceability</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-4 pt-4">
                  {(detail.data.backlinks.length > 0 || detail.data.incomingRelationships.length > 0) ? (
                    <section aria-labelledby="incoming-traceability-heading">
                      <h2 id="incoming-traceability-heading" className="mb-2 text-xs font-semibold text-muted-foreground">Incoming</h2>
                      <TraceabilityList workspaceId={workspaceId} revision={detail.data.indexedRevision} navigation={navigation} backlinks={detail.data.backlinks} relationships={detail.data.incomingRelationships} direction="incoming" />
                    </section>
                  ) : null}
                  {detail.data.outgoingRelationships.length > 0 ? (
                    <section aria-labelledby="outgoing-relationships-heading">
                      <h2 id="outgoing-relationships-heading" className="mb-2 text-xs font-semibold text-muted-foreground">Outgoing</h2>
                      <TraceabilityList workspaceId={workspaceId} revision={detail.data.indexedRevision} navigation={navigation} relationships={detail.data.outgoingRelationships} direction="outgoing" />
                    </section>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}
          </aside>
        </div>

        {(neighborhood.data?.edges.length ?? 0) > 0 ? (
          <RelatedContext workspaceId={workspaceId} depth={depth} onDepthChange={setDepth} neighborhood={neighborhood} navigation={navigation} />
        ) : null}
      </div>
    ) : null}
  </section></WorkspaceShell>;
}

function TraceabilityList({ workspaceId, revision, navigation, backlinks = [], relationships, direction }: { workspaceId: string; revision: string; navigation: ProductNavigationContext; backlinks?: ArtifactDetail["backlinks"]; relationships: ArtifactDetail["incomingRelationships"] | ArtifactDetail["outgoingRelationships"]; direction: "incoming" | "outgoing" }) {
  if (!backlinks.length && !relationships.length) return <p className="text-xs text-muted-foreground">No {direction} links or typed relationships.</p>;
  return <ul className="flex min-w-0 flex-col gap-4">{backlinks.map((link, index) => <li key={`${link.sourceArtifactId}-${link.start}-${index}`} className={traceabilityRow}>
    <span className="text-xs font-medium text-muted-foreground">{link.kind} backlink</span><Link className="wrap-anywhere" to="/workspaces/$workspaceId/artifact" params={{ workspaceId }} search={artifactNavigationSearch(link.sourcePath, revision, navigation)}>{link.label || link.sourcePath}</Link><code className="wrap-anywhere font-mono text-[.62rem] text-muted-foreground">{link.sourcePath}</code><code className="wrap-anywhere font-mono text-[.62rem] text-muted-foreground">revision {revision}</code>
  </li>)}{relationships.map((relationship, index) => {
    const path = direction === "incoming" ? relationship.sourcePath : relationship.resolvedTargetArtifactId ? relationship.targetPath : null;
    const label = direction === "incoming" ? relationship.sourcePath : relationship.target;
    return <li key={`${relationship.sourceArtifactId}-${relationship.type}-${relationship.target}-${index}`} className={traceabilityRow}><span className="text-xs font-medium text-muted-foreground">{relationship.type}</span>{path ? <Link className="wrap-anywhere" to="/workspaces/$workspaceId/artifact" params={{ workspaceId }} search={artifactNavigationSearch(path, revision, navigation)}>{label}</Link> : <span className="wrap-anywhere"><code>{label}</code> <Badge variant="destructive" className="ml-1">Unresolved</Badge></span>}<code className="wrap-anywhere font-mono text-[.62rem] text-muted-foreground">revision {revision}</code></li>;
  })}</ul>;
}

function RelatedContext({ workspaceId, depth, onDepthChange, neighborhood, navigation }: { workspaceId: string; depth: number; onDepthChange: (depth: number) => void; neighborhood: ReturnType<typeof useQuery<ArtifactNeighborhood, Error>>; navigation: ProductNavigationContext }) {
  const nodes = new Map(neighborhood.data?.nodes.map((node) => [node.artifact.artifactId, node]) ?? []);
  const groups = Array.from({ length: depth }, (_, index) => index + 1).map((distance) => ({
    distance,
    edges: neighborhood.data?.edges.filter((edge) => {
      const sourceDistance = nodes.get(edge.sourceArtifactId)?.distance ?? 0;
      const targetDistance = edge.resolvedTargetArtifactId ? nodes.get(edge.resolvedTargetArtifactId)?.distance ?? 0 : sourceDistance;
      return Math.max(1, sourceDistance, targetDistance) === distance;
    }) ?? [],
  })).filter((group) => group.edges.length > 0);
  return <section className="mt-16 min-w-0 border-t pt-8" aria-labelledby="related-context-heading"><div className="flex flex-wrap items-end justify-between gap-5"><div><h2 id="related-context-heading" className={sectionTitle}>Related context</h2></div><Field className="w-32"><FieldLabel htmlFor="relationship-depth">Depth</FieldLabel><NativeSelect id="relationship-depth" value={String(depth)} onChange={(event) => onDepthChange(Number(event.target.value))} className="w-full"><NativeSelectOption value="1">1</NativeSelectOption><NativeSelectOption value="2">2</NativeSelectOption><NativeSelectOption value="3">3</NativeSelectOption></NativeSelect></Field></div>
    {neighborhood.isError ? <div className="mt-6"><RequestErrorAlert error={neighborhood.error} /></div> : null}
    {neighborhood.isPending ? <p role="status" className="mt-6 text-sm text-muted-foreground">Loading related context...</p> : null}
    {neighborhood.data ? <><p className="mt-4 wrap-anywhere font-mono text-xs text-muted-foreground">Indexed revision {neighborhood.data.indexedRevision}</p>{groups.map((group) => <section key={group.distance} className="mt-7" aria-labelledby={`distance-${group.distance}`}><h3 id={`distance-${group.distance}`} className="text-sm font-semibold">Distance {group.distance}</h3><ul className="mt-3 border-t" aria-label={`Relationships at distance ${group.distance}`}>{group.edges.map((edge) => {
      const source = nodes.get(edge.sourceArtifactId)?.artifact;
      const target = edge.resolvedTargetArtifactId ? nodes.get(edge.resolvedTargetArtifactId)?.artifact : undefined;
       return <li key={edge.key} className="grid min-w-0 *:min-w-0 grid-cols-1 gap-2 border-b py-4 text-sm sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center"><Link className="wrap-anywhere" to="/workspaces/$workspaceId/artifact" params={{ workspaceId }} search={artifactNavigationSearch(edge.sourcePath, neighborhood.data.indexedRevision, navigation)}>{source?.title ?? edge.sourcePath}</Link><span className="text-xs font-medium text-muted-foreground sm:text-center">{edge.type}</span>{edge.resolvedTargetArtifactId && edge.targetPath ? <Link className="wrap-anywhere sm:text-right" to="/workspaces/$workspaceId/artifact" params={{ workspaceId }} search={artifactNavigationSearch(edge.targetPath, neighborhood.data.indexedRevision, navigation)}>{target?.title ?? edge.target}</Link> : <span className="wrap-anywhere sm:text-right"><code>{edge.target}</code> <Badge variant="destructive" className="ml-1">Unresolved</Badge></span>}<code className="wrap-anywhere font-mono text-[.62rem] text-muted-foreground sm:col-span-3">revision {neighborhood.data.indexedRevision}</code></li>;
    })}</ul></section>)}{groups.length === 0 ? <p className="mt-6 text-sm text-muted-foreground">No typed relationships within depth {depth}.</p> : null}</> : null}
  </section>;
}

function StartImplementationPlan({ workspaceId, path, revision, hasDesign }: { workspaceId: string; path: string; revision: string; hasDesign: boolean }) {
  const [designPath, setDesignPath] = useState("");
  const designs = useQuery({ queryKey: ["workspaces", workspaceId, "plan-designs", revision], enabled: hasDesign,
    queryFn: () => api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts?capability=design`) });
  const start = useMutation({ mutationFn: () => api<ContextDraft>(`/api/workspaces/${workspaceId}/implementation-plans`, {
    method: "POST", body: JSON.stringify({ requirementPath: path, baseRevision: revision, designPath: designPath || undefined }),
  }), onSuccess: draft => router.navigate({ to: "/workspaces/$workspaceId/drafts/$draftId", params: { workspaceId, draftId: draft.id }, search: {} }) });
  return <section aria-label="Implementation planning" className="grid gap-3">
    <h2 className={sectionTitle}>Implementation planning</h2>
    {hasDesign && <Field><FieldLabel htmlFor="plan-design">Design context</FieldLabel>
      <NativeSelect id="plan-design" value={designPath} onChange={event => setDesignPath(event.target.value)}>
        <NativeSelectOption value="">No design selected</NativeSelectOption>
        {designs.data?.indexedRevision === revision && designs.data.artifacts.filter(item => item.authoritative && item.path.startsWith("context/design/")).map(item =>
          <NativeSelectOption key={item.path} value={item.path}>{item.title} · {item.path}</NativeSelectOption>)}
      </NativeSelect></Field>}
    {designs.isError && <RequestErrorAlert error={designs.error} />}
    <Button className="w-fit" disabled={start.isPending} onClick={() => start.mutate()}>Start implementation plan</Button>
    {start.isError && <RequestErrorAlert error={start.error} />}
  </section>;
}

function StartDraftButton({ workspaceId, path, baseRevision }: { workspaceId: string; path: string; baseRevision?: string }) {
  const start = useMutation({ mutationFn: () => api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts`, { method: "POST", body: JSON.stringify({ path, baseRevision }) }), onSuccess: (draft) => router.navigate({ to: "/workspaces/$workspaceId/drafts/$draftId", params: { workspaceId, draftId: draft.id }, search: productSearch(router.state.location.search) }) });
  return <div className="flex flex-col items-end gap-2"><Button disabled={start.isPending} onClick={() => start.mutate()}>{start.isPending ? "Starting..." : "Edit draft"}</Button>{start.isError ? <small className="text-destructive">{start.error.message}</small> : null}</div>;
}

function InlineStoryValidationCard({
  workspaceId,
  sessionId,
  canEngineer,
  priorCount,
}: {
  workspaceId: string;
  sessionId: string;
  canEngineer: boolean;
  priorCount: number;
}) {
  const detail = useQuery({
    queryKey: ["workspaces", workspaceId, "analysis-sessions", sessionId],
    queryFn: () => api<AnalysisSessionDetail>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`),
    refetchInterval: (query) => {
      const status = query.state.data?.session.status;
      return status && ["queued", "running", "waiting_for_approval"].includes(status) ? 2_000 : false;
    },
  });
  const continueInWorktree = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/continue`, { method: "POST", body: "{}" }),
    onSuccess: (res) => {
      void router.navigate({ to: "/workspaces/$workspaceId/workbench", params: { workspaceId }, search: { thread: res.id } as Record<string, string> });
    },
  });

  const session = detail.data?.session;
  const findings = detail.data?.findings ?? [];
  const isActive = Boolean(session && ["queued", "running", "waiting_for_approval"].includes(session.status));

  if (detail.isPending || !session) return null;

  return (
    <Card className="bg-card">
      <CardHeader className="border-b pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base font-semibold tracking-tight">AI validation</CardTitle>
          <Badge variant={analysisStatusVariant(session.status)}>
            {isActive ? <Spinner data-icon="inline-start" /> : null}
            {analysisStatusLabel(session.status)}
          </Badge>
          <Badge variant="outline" className="font-mono text-xs">{session.executionProvenance.model}</Badge>
          {priorCount > 0 ? <span className="text-xs text-muted-foreground">+{priorCount} earlier</span> : null}
        </div>
        <CardAction className="flex flex-wrap items-center gap-2">
          {canEngineer && session.status === "completed" ? (
            <Button size="sm" variant="outline" disabled={continueInWorktree.isPending} onClick={() => continueInWorktree.mutate()}>
              {continueInWorktree.isPending ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
              Continue in worktree
            </Button>
          ) : null}
          <Link
            to="/workspaces/$workspaceId/sessions/$sessionId"
            params={{ workspaceId, sessionId: session.id }}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            Full receipt
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 pt-4">
        {session.error ? (
          <Alert variant="destructive">
            <AlertTitle>{session.error.code}</AlertTitle>
            <AlertDescription>{session.error.message}</AlertDescription>
          </Alert>
        ) : null}
        {isActive && findings.length === 0 ? (
          <div className="flex items-center gap-3 py-2 text-sm text-muted-foreground">
            <Spinner />
            <span>Validating story against pinned context, designs, and code...</span>
          </div>
        ) : null}
        {findings.map((finding) => (
          <AnalysisFindingCard key={finding.id} workspaceId={workspaceId} session={session} finding={finding} />
        ))}
        {!isActive && findings.length === 0 && !session.error ? (
          <p className="text-sm text-muted-foreground">Validation finished with no structured findings.</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ValidateArtifactButton({ workspaceId, artifactId, title, capabilities, onStarted }: { workspaceId: string; artifactId: string; title: string; capabilities: Capability[]; onStarted?: (sessionId: string) => void }) {
  const client = useQueryClient();
  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(null);
  const validate = useMutation({
    mutationFn: () => api<{ session: AnalysisSession }>(`/api/workspaces/${workspaceId}/analysis-sessions`, {
      method: "POST",
      body: JSON.stringify({
        origin: { kind: "artifact", artifactId },
        instruction: `Validate "${title}" for feasibility, acceptance criteria gaps, affected code, and risks against pinned sources.`,
        capabilities,
        ...(selectedModel ? { agentProfileId: selectedModel.agentProfileId, model: selectedModel.model } : {}),
      }),
    }),
    onSuccess: async ({ session }) => {
      await client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "analysis-sessions"] });
      if (onStarted) onStarted(session.id);
      else await router.navigate({ to: "/workspaces/$workspaceId/sessions/$sessionId", params: { workspaceId, sessionId: session.id } });
    },
  });
  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <WorkspaceModelPicker
          workspaceId={workspaceId}
          api={api}
          value={selectedModel}
          onChange={setSelectedModel}
          disabled={validate.isPending}
        />
        <Button variant="outline" size="sm" disabled={validate.isPending} onClick={() => validate.mutate()}>
          {validate.isPending ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
          {validate.isPending ? "Validating..." : "Validate with AI"}
        </Button>
      </div>
      {validate.isError ? <small className="text-destructive">{validate.error.message}</small> : null}
    </div>
  );
}

function DeleteStoryButton({ workspaceId, path, title }: { workspaceId: string; path: string; title: string }) {
  const client = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api<{ deleted: boolean }>(`/api/workspaces/${workspaceId}/stories/delete`, {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "artifacts"] }),
        client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "story-drafts"] }),
      ]);
      await router.navigate({ to: "/workspaces/$workspaceId/modules/$module", params: { workspaceId, module: "product" }, search: {} });
    },
  });
  if (confirming) {
    return (
      <div className="flex flex-col items-end gap-2">
        <div className="flex items-center gap-2">
          <Button variant="destructive" size="sm" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? "Deleting..." : `Confirm delete "${title.slice(0, 24)}"`}
          </Button>
          <Button variant="outline" size="sm" disabled={remove.isPending} onClick={() => setConfirming(false)}>Cancel</Button>
        </div>
        {remove.isError ? <small className="text-destructive">{remove.error.message}</small> : null}
      </div>
    );
  }
  return <Button variant="destructive" onClick={() => setConfirming(true)}>Delete story</Button>;
}

function artifactInput(data: FormData): DraftArtifactInput {
  const relationships = String(data.get("relationships") ?? "").split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.indexOf(":");
    return { type: line.slice(0, separator).trim() as ArtifactRelationshipType, target: line.slice(separator + 1).trim() };
  });
  return {
    id: String(data.get("id")), type: String(data.get("type")) as ArtifactType, title: String(data.get("title")), status: String(data.get("status")) as ArtifactStatus,
    owners: String(data.get("owners")).split(",").map((item) => item.trim()).filter(Boolean),
    capabilities: String(data.get("capabilities")).split(",").map((item) => item.trim()).filter(Boolean) as Capability[],
    relationships, markdown: String(data.get("markdown")),
  };
}

function NewDraftPage() {
  const { workspaceId } = newDraftRoute.useParams();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const create = useMutation({ mutationFn: ({ path, artifact }: { path: string; artifact: DraftArtifactInput }) => api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts`, { method: "POST", body: JSON.stringify({ path, artifact }) }), onSuccess: (draft) => router.navigate({ to: "/workspaces/$workspaceId/drafts/$draftId", params: { workspaceId, draftId: draft.id } }) });
  return <WorkspaceShell workspace={workspace} active="artifacts"><section className={pagePad}><Link to="/workspaces/$workspaceId/artifacts" params={{ workspaceId }} search={{ q: "", type: [], status: [], owner: [], capability: [] }} className="mb-8 inline-block text-xs">← All artifacts</Link><PageHeading>New context draft</PageHeading><form className="mt-10 max-w-3xl" onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); create.mutate({ path: String(data.get("path")), artifact: artifactInput(data) }); }}><ArtifactFields />{create.isError ? <ErrorAlert message={create.error.message} /> : null}<Button type="submit" disabled={create.isPending}>{create.isPending ? "Creating..." : "Create draft"}</Button></form></section></WorkspaceShell>;
}

function ArtifactFields({ artifact }: { artifact?: DraftArtifactInput }) {
  return <FieldGroup>
    {!artifact ? <Field><FieldLabel htmlFor="draft-path">Repository path</FieldLabel><Input id="draft-path" name="path" placeholder="context/product/features/checkout.md" required /></Field> : null}
    <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2"><Field><FieldLabel htmlFor="draft-id">Stable ID</FieldLabel><Input id="draft-id" name="id" defaultValue={artifact?.id} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" required /></Field><Field><FieldLabel htmlFor="draft-title">Title</FieldLabel><Input id="draft-title" name="title" defaultValue={artifact?.title} required /></Field></FieldGroup>
    <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2"><Field><FieldLabel htmlFor="draft-type">Type</FieldLabel><NativeSelect id="draft-type" name="type" defaultValue={artifact?.type ?? "feature"}>{artifactTypes.map((type) => <NativeSelectOption key={type} value={type}>{type.replaceAll("-", " ")}</NativeSelectOption>)}</NativeSelect></Field><Field><FieldLabel htmlFor="draft-status">Status</FieldLabel><NativeSelect id="draft-status" name="status" defaultValue={artifact?.status ?? "proposed"}>{artifactStatuses.map((status) => <NativeSelectOption key={status} value={status}>{status}</NativeSelectOption>)}</NativeSelect></Field></FieldGroup>
    <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2"><Field><FieldLabel htmlFor="draft-owners">Owners</FieldLabel><Input id="draft-owners" name="owners" defaultValue={artifact?.owners.join(", ")} placeholder="product@example.com" required /></Field><Field><FieldLabel htmlFor="draft-capabilities">Capabilities</FieldLabel><Input id="draft-capabilities" name="capabilities" defaultValue={artifact?.capabilities.join(", ") ?? "product"} placeholder="product" required /></Field></FieldGroup>
    <Field><FieldLabel htmlFor="draft-relationships">Relationships</FieldLabel><Textarea id="draft-relationships" name="relationships" className="min-h-28 font-mono text-xs" defaultValue={artifact?.relationships.map(({ type, target }) => `${type}: ${target}`).join("\n")} placeholder="implements: requirement-checkout" /></Field>
    <Field><FieldLabel htmlFor="draft-markdown">Markdown body</FieldLabel><Textarea id="draft-markdown" name="markdown" className="min-h-72 font-mono text-sm" defaultValue={artifact?.markdown} required /></Field>
  </FieldGroup>;
}

function DraftRoutePage() {
  const { workspaceId, draftId } = draftRoute.useParams();
  return <DraftPage key={`${workspaceId}:${draftId}`} />;
}

function DraftPage() {
  const { workspaceId, draftId } = draftRoute.useParams();
  const returnFilters = draftRoute.useSearch();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const client = useQueryClient();
  const draft = useQuery({ queryKey: ["workspaces", workspaceId, "drafts", draftId], queryFn: () => api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts/${draftId}`), refetchInterval: (query) => query.state.data?.status === "publishing" || query.state.data?.status === "reviewing" || query.state.data?.review?.state === "unavailable" ? 1_500 : false });
  const [preview, setPreview] = useState<ContextDraftPreview>();
  const [liveArtifact, setLiveArtifact] = useState<DraftArtifactInput>();
  const draftKey = ["workspaces", workspaceId, "drafts", draftId] as const;
  const previewStory = useMutation({ mutationFn: () => api<ContextDraftPreview>(`/api/workspaces/${workspaceId}/drafts/${draftId}/preview`, { method: "POST" }), onMutate: () => setPreview(undefined), onSuccess: setPreview, onError: () => client.invalidateQueries({ queryKey: draftKey }) });
  const save = useMutation({ mutationFn: async (artifact: DraftArtifactInput) => { await api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts/${draftId}`, { method: "PATCH", body: JSON.stringify(artifact) }); return api<ContextDraftPreview>(`/api/workspaces/${workspaceId}/drafts/${draftId}/preview`, { method: "POST" }); }, onSuccess: async (result) => { toast.add({ title: "Draft saved" }); setPreview(result); await client.invalidateQueries({ queryKey: draftKey }); }, onError: () => client.invalidateQueries({ queryKey: draftKey }) });
  const publish = useMutation({ mutationFn: () => api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts/${draftId}/publish`, { method: "POST", body: JSON.stringify({ contentHash: preview!.contentHash }) }), onSuccess: (result) => client.setQueryData(["workspaces", workspaceId, "drafts", draftId], result) });
  const rebase = useMutation({ mutationFn: () => api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts/${draftId}/rebase`, { method: "POST", body: "{}" }), onMutate: () => setPreview(undefined), onSuccess: (rebased) => { client.setQueryData(draftKey, rebased); if (rebased.status === "draft") previewStory.mutate(); } });
  const resolve = useMutation({ mutationFn: (artifact: DraftArtifactInput) => api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts/${draftId}/resolve`, { method: "POST", body: JSON.stringify({ targetRevision: draft.data!.conflictRevision, artifact, restoreDeleted: restoringDeletedStory(draft.data!) }) }), onMutate: () => setPreview(undefined), onSuccess: (resolved) => { client.setQueryData(draftKey, resolved); previewStory.mutate(); } });
  const abandon = useMutation({ mutationFn: () => api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts/${draftId}/abandon`, { method: "POST", body: "{}" }), onSuccess: (result) => { client.setQueryData(draftKey, result); setPreview(undefined); } });
  const current = draft.data;
  const features = useQuery({ queryKey: ["workspaces", workspaceId, "story-features", current?.baseRevision], queryFn: () => api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts`), enabled: current?.artifact.type === "story" });
  const saveStory = useMutation({ mutationFn: (artifact: DraftArtifactInput) => api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts/${draftId}`, { method: "PATCH", body: JSON.stringify(artifact) }), onMutate: () => setPreview(undefined), onSuccess: (result) => { toast.add({ title: "Draft saved" }); client.setQueryData(draftKey, result); void client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "story-drafts"] }); } });
  const error = draft.error ?? save.error ?? publish.error ?? rebase.error ?? resolve.error ?? abandon.error ?? previewStory.error;
  const denied = [error, saveStory.error, previewStory.error, features.error].some((failure) => failure instanceof ApiError && [401, 403, 404].includes(failure.status)) || (current?.artifact.type === "story" && Boolean(workspace && !workspace.actions.includes("product.use")));
  const [accessRevoked, setAccessRevoked] = useState(false);
  useEffect(() => {
    if (!denied) return;
    setAccessRevoked(true);
    setPreview(undefined);
    for (const key of ["drafts", "story-drafts", "story-features"]) client.removeQueries({ queryKey: ["workspaces", workspaceId, key] });
  }, [denied, client, workspaceId]);
  if (denied || accessRevoked) return <WorkspaceShell workspace={workspace} active="product"><section className="px-[clamp(1.2rem,6vw,6rem)] py-10"><Alert variant="destructive"><AlertTitle>Draft access unavailable</AlertTitle><AlertDescription>You no longer have access. Reload once access is restored.</AlertDescription></Alert></section></WorkspaceShell>;
  if (!current) return <WorkspaceShell workspace={workspace} active="product"><section className="px-[clamp(1.2rem,6vw,6rem)] py-10">{draft.error ? <><ErrorAlert message={draft.error.message} /><Button variant="outline" className="w-fit" onClick={() => void draft.refetch()}>Retry draft</Button></> : <p role="status">Loading draft...</p>}</section></WorkspaceShell>;
  if (current.artifact.type === "story" && current.status === "abandoned") return <WorkspaceShell workspace={workspace} active="product"><section className="min-w-0 p-6 sm:p-10"><PageHeading>{current.artifact.title || "Untitled story"}</PageHeading><Alert className="my-6"><AlertTitle>Draft closed without publishing</AlertTitle><AlertDescription>Nothing was published. Your saved work stays in history.</AlertDescription></Alert><Link className={buttonVariants({ variant: "outline" })} to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} search={productSearch(returnFilters)}>Back to stories</Link></section></WorkspaceShell>;
  if (current?.artifact.type === "story") return <WorkspaceShell workspace={workspace} active="product" title={current.artifact.title || "Story draft"}><section className={`${pagePad} max-w-6xl`}>
    <Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} search={productSearch(returnFilters)} className="mb-6 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">← Product stories</Link>
    <div className="flex flex-wrap items-baseline justify-between gap-3">
      <PageHeading description={draftGuidance(current)}>{(liveArtifact?.title ?? current.artifact.title) || "New story"}</PageHeading>
      <details className="text-xs"><summary className="cursor-pointer text-muted-foreground hover:text-foreground">Version details</summary><p className="mt-1.5 font-mono text-muted-foreground">Base revision: {current.baseRevision.slice(0, 7)}</p></details>
    </div>
    {error || saveStory.error || previewStory.error ? <div className="mt-4"><ErrorAlert message={(error ?? saveStory.error ?? previewStory.error)!.message} /></div> : null}
    {current.status === "draft" ? (
      <div className="mt-6 grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <StoryForm
          key={`${current.id}:${current.baseRevision}`}
          draft={current}
          publicationMode={workspace?.contextPublicationMode}
          features={features.data}
          featureError={features.error}
          pending={saveStory.isPending || previewStory.isPending || publish.isPending || abandon.isPending}
          preview={preview}
          onChange={() => setPreview(undefined)}
          onDraftChange={setLiveArtifact}
          onSave={async (artifact) => { setLiveArtifact(artifact); return saveStory.mutateAsync(artifact); }}
          onPreview={() => previewStory.mutate()}
          onPublish={() => publish.mutate()}
          onDelete={() => { setPreview(undefined); abandon.mutate(); }}
          renderSidebar={(addFinding, dirty) => <div className="flex min-w-0 flex-col gap-6">
            <StoryPreview draft={current} liveArtifact={liveArtifact} preview={preview} />
            <DraftAiReviewCard workspaceId={workspaceId} draftId={current.id} draftUpdatedAt={current.updatedAt} api={api} addFinding={addFinding} dirty={dirty} />
          </div>}
        />
      </div>
    ) : current.status === "published" ? (
      <div className="mt-6 flex flex-col gap-4">
        <Link className={`${buttonVariants()} w-fit`} to="/workspaces/$workspaceId/artifact" params={{ workspaceId }} search={artifactNavigationSearch(current.path, current.publishedRevision!, { ...returnFilters, product: true })}>View published story</Link>
        <PublishedDraft draft={current} />
      </div>
    ) : current.status === "reviewing" && current.review ? (
      <ReviewDraft draft={current} />
    ) : current.status === "conflicted" ? (
      <ConflictDraft draft={current} pending={resolve.isPending || abandon.isPending} onResolve={(artifact) => resolve.mutate(artifact)} onAbandon={() => abandon.mutate()} />
    ) : (
      <div className="mt-6 flex flex-col gap-4">
        <Alert>
          <AlertTitle>{current.status === "stale" ? "The source changed since you started" : current.status === "publishing" ? "Publishing your changes" : "Draft closed without publishing"}</AlertTitle>
          <AlertDescription>
            <p>Your saved content is preserved. {current.status === "publishing" ? "Concord is processing your request. This page updates automatically." : "Update your draft to compare your work with the latest source. If changes overlap, you will choose what to keep."}</p>
            {current.status === "stale" ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" disabled={rebase.isPending} onClick={() => { setPreview(undefined); rebase.mutate(); }}>{rebase.isPending ? "Updating..." : "Update draft to latest version"}</Button>
                <Button size="sm" variant="outline" disabled={rebase.isPending || abandon.isPending} onClick={() => { setPreview(undefined); abandon.mutate(); }}>Abandon draft</Button>
              </div>
            ) : null}
          </AlertDescription>
        </Alert>
      </div>
    )}
    {current.status === "reviewing" && (current.review?.state === "closed" || current.review?.state === "stale") ? <RestartStoryReview draft={current} /> : null}
  </section></WorkspaceShell>;
  return <WorkspaceShell workspace={workspace} active="product" title={current.artifact.title || "New story draft"}><section className={pagePad}><Link to="/workspaces/$workspaceId/modules/$module" params={{ workspaceId, module: "product" }} search={{}} className="mb-8 inline-block text-xs">← Stories</Link>{error ? <ErrorAlert message={error.message} /> : null}{current ? <><div className="flex flex-wrap items-end justify-between gap-5"><div><p className={`${eyebrow} mb-3 first-letter:uppercase`}>{current.status} draft</p><h1 className={`${pageTitle} pb-8`}>{current.artifact.title}</h1></div><code className="mb-8 max-w-full wrap-anywhere font-mono text-xs">base {current.baseRevision}</code></div><Separator />
    {current.status === "published" ? <PublishedDraft draft={current} /> : current.status === "abandoned" ? <Alert className="mt-8"><AlertTitle>Draft abandoned</AlertTitle><AlertDescription>Decision recorded. Git was not changed.</AlertDescription></Alert> : current.status === "stale" ? <Alert variant="destructive" className="mt-8"><AlertTitle>Context repository changed</AlertTitle><AlertDescription><p>Your content is preserved. The source moved from <code>{current.baseRevision}</code>{current.conflictRevision ? <> to <code>{current.conflictRevision}</code></> : null} after this draft started.</p><div className="mt-4 flex flex-wrap gap-3"><Button disabled={rebase.isPending} onClick={() => rebase.mutate()}>{rebase.isPending ? "Comparing revisions..." : "Rebase draft"}</Button><Button variant="outline" disabled={abandon.isPending} onClick={() => abandon.mutate()}>Abandon draft</Button></div></AlertDescription></Alert> : current.status === "conflicted" ? <ConflictDraft draft={current} pending={resolve.isPending || abandon.isPending} onResolve={(artifact) => resolve.mutate(artifact)} onAbandon={() => abandon.mutate()} /> : current.status === "publishing" ? <><Alert className="mt-8"><AlertTitle>Publication queued</AlertTitle><AlertDescription>Checking settings before creating the draft branch.</AlertDescription></Alert><PublicationIntent mode={workspace?.contextPublicationMode} /></> : current.status === "reviewing" && current.review ? <ReviewDraft draft={current} /> : <ArtifactDraftEditor key={current.updatedAt} draft={current} mode={workspace?.contextPublicationMode} preview={preview}
      saving={save.isPending} publishing={publish.isPending} abandoning={abandon.isPending} onSave={save.mutate}
      onPublish={() => publish.mutate()} onAbandon={() => abandon.mutate()} onChange={() => setPreview(undefined)} />}
    {current.status === "stale" && current.artifact.type === "plan" && <SavedImplementationPlan draft={current} />}
  </> : null}</section></WorkspaceShell>;
}

function SavedImplementationPlan({ draft }: { draft: ContextDraft }) {
  return <section aria-label="Saved implementation plan" className={`${markdownBody} break-words`}>
    <h2>Saved implementation plan</h2>
    <Streamdown mode="static" remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{draft.artifact.markdown}</Streamdown>
  </section>;
}

function ArtifactDraftEditor({ draft, mode, preview, saving, publishing, abandoning, onSave, onPublish, onAbandon, onChange }: {
  draft: ContextDraft; mode: Workspace["contextPublicationMode"] | undefined; preview?: ContextDraftPreview;
  saving: boolean; publishing: boolean; abandoning: boolean; onSave: (artifact: DraftArtifactInput) => void;
  onPublish: () => void; onAbandon: () => void; onChange: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [dirty, setDirty] = useState(false);
  function markEdited() {
    if (!form.current) return;
    const changed = Array.from(form.current.elements).some(field => {
      if (field instanceof HTMLSelectElement) return field.selectedOptions[0]?.defaultSelected !== true;
      return (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value !== field.defaultValue;
    });
    setDirty(changed);
    onChange();
  }
  function addFinding(_area: string, text: string) {
    const body = form.current?.elements.namedItem("markdown");
    if (!(body instanceof HTMLTextAreaElement)) return;
    body.value = [body.value.trimEnd(), text].filter(Boolean).join("\n\n");
    markEdited();
    body.focus();
  }
  function addDesignLink(target: string) {
    const relationships = form.current?.elements.namedItem("relationships");
    if (!(relationships instanceof HTMLTextAreaElement)) return;
    const link = `represented-by: ${target}`;
    if (!relationships.value.split("\n").some(line => line.trim() === link)) {
      relationships.value = [relationships.value.trimEnd(), link].filter(Boolean).join("\n");
      markEdited();
    }
    relationships.focus();
  }
  return <div className="mt-10 grid grid-cols-1 gap-10 2xl:grid-cols-[minmax(0,1fr)_minmax(420px,.85fr)]">
    <form ref={form} onChange={markEdited} onSubmit={event => { event.preventDefault(); onSave(artifactInput(new FormData(event.currentTarget))); }}>
      <ArtifactFields artifact={draft.artifact} /><PublicationIntent mode={mode} />
      <div className="mt-6 flex flex-wrap gap-3">
        <Button type="submit" disabled={saving}>{saving ? "Preparing preview..." : "Save and preview"}</Button>
        <Button type="button" variant="outline" disabled={dirty || !preview || preview.errors.length > 0 || publishing} onClick={onPublish}>{publishing ? "Queuing..." : mode === "forgejo_review" ? "Send for Forgejo review" : "Publish validated draft"}</Button>
        <Button type="button" variant="ghost" disabled={abandoning} onClick={onAbandon}>Abandon</Button>
      </div>
    </form>
    <div className="min-w-0"><DraftPreview preview={preview} />
      {draft.artifact.type === "plan" && <SavedImplementationPlan draft={draft} />}
      {draft.artifact.type === "feature" && draft.path.startsWith("context/product/features/") && draft.status === "draft" ? <DraftAiReviewCard kind="feature" workspaceId={draft.workspaceId} draftId={draft.id} draftUpdatedAt={draft.updatedAt} dirty={dirty || saving} api={api} addFinding={addFinding} addDesignLink={addDesignLink} /> : null}
    </div>
  </div>;
}

function PublicationIntent({ mode }: { mode: Workspace["contextPublicationMode"] | undefined }) {
  return <Alert className="mt-6"><AlertTitle>{!mode ? "Loading publication settings" : mode === "forgejo_review" ? "This workspace requires a review" : "You can publish directly"}</AlertTitle><AlertDescription>{!mode ? "Wait for workspace settings before publishing." : mode === "forgejo_review" ? "After checking your changes, request a review. Concord opens a pull request in Forgejo. A reviewer with merge permission must merge it before your story is published." : "Save your draft and check the preview. Publishing then adds the story to your team's repository without a pull request."}</AlertDescription></Alert>;
}

function StoryPreview({ draft, liveArtifact, preview }: { draft: ContextDraft; liveArtifact?: DraftArtifactInput; preview?: ContextDraftPreview }) {
  const shown = liveArtifact ?? draft.artifact;
  const body = projectStoryMarkdown(shown.markdown);
  return (
    <section id="story-preview" className="flex min-w-0 scroll-mt-6 flex-col gap-4" aria-label="Story preview">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-muted-foreground">Live preview</h2>
        {preview ? (
          <Badge variant={preview.errors.length ? "destructive" : "default"}>
            {preview.errors.length ? `${preview.errors.length} ${preview.errors.length === 1 ? "issue" : "issues"}` : "Checks passed"}
          </Badge>
        ) : (
          <Badge variant="outline">Not checked yet</Badge>
        )}
      </div>
      {preview ? (
        <Alert variant={preview.errors.length ? "destructive" : "default"}>
          <AlertTitle>{preview.errors.length ? "Changes need attention" : "Publication checks passed"}</AlertTitle>
          <AlertDescription>
            {preview.errors.length ? (
              <ul className="list-disc pl-4">{preview.errors.map((error, index) => <li key={index}>{error.message}</li>)}</ul>
            ) : "Format and links look good. You can publish when ready."}
          </AlertDescription>
        </Alert>
      ) : null}
      <article className={`${markdownBody} rounded-lg border bg-card p-5`}>
        <h3>{shown.title || "Untitled story"}</h3>
        <h4>Description</h4>
        {body.description.trim() ? <Streamdown mode="static" remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{body.description}</Streamdown> : <p className="text-sm text-muted-foreground">No description yet.</p>}
        <h4>Acceptance criteria</h4>
        {body.acceptanceCriteria.trim() ? <Streamdown mode="static" remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{body.acceptanceCriteria}</Streamdown> : <p className="text-sm text-muted-foreground">No acceptance criteria yet.</p>}
      </article>
      {preview ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">Technical details: checks, Git diff and Markdown</summary>
          <DraftPreview preview={preview} />
          <p className="mt-3 break-all text-xs">Preview content hash: {preview.contentHash}</p>
        </details>
      ) : null}
    </section>
  );
}

const reviewStateCopy = {
  open: { title: "Review open", action: "Review and approve or merge the pull request in Forgejo." },
  approved: { title: "Approved, waiting for merge", action: "A reviewer with merge permission must merge the pull request in Forgejo to publish these changes." },
  merged: { title: "Review merged", action: "The changes are in the repository." },
  closed: { title: "Review closed", action: "The draft and pull request remain in history. Start a new draft for another attempt." },
  stale: { title: "Review stale", action: "The branch changed outside Concord. Start a new draft." },
  unavailable: { title: "Review temporarily unavailable", action: "Concord will keep checking. Restore Forgejo access if this state persists." },
} as const;

function ReviewDraft({ draft }: { draft: ContextDraft }) {
  const review = draft.review!;
  const copy = reviewStateCopy[review.state];
  return <section className="mt-8 flex min-w-0 flex-col gap-5"><Alert variant={review.state === "stale" || review.state === "unavailable" ? "destructive" : "default"}><AlertTitle>{copy.title}</AlertTitle><AlertDescription>{copy.action}{review.approval ? <p>Approved by {review.approval.approvedBy} on {new Date(review.approval.approvedAt).toLocaleString()}.</p> : null}{review.error ? <p>{review.error.message}</p> : null}</AlertDescription></Alert>
    {review.pullRequest ? <a className={buttonVariants({ variant: "outline" })} href={review.pullRequest.url} target="_blank" rel="noreferrer">Open pull request #{review.pullRequest.number} in Forgejo</a> : <p role="status" className="text-sm">Concord is opening the pull request. This page updates automatically.</p>}
    <details><summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline text-sm">Review version details</summary><ReviewDetails draft={draft} /></details>
  </section>;
}

function ReviewDetails({ draft }: { draft: ContextDraft }) {
  const review = draft.review!;
  const details: Array<[string, string | undefined]> = [["Review state", review.state], ["Review branch", review.head.branch], ["Head revision", review.head.revision ?? "Pending branch creation"], ["Target branch", review.target.branch], ["Target revision", review.target.revision], ["Pull request", review.pullRequest ? `#${review.pullRequest.number}` : "Pending"], ["Authoritative revision", review.merge?.revision]];
  return <dl>{details.filter(([, value]) => value).map(([term, value]) => <div key={term} className="border-b py-3 last:border-b-0"><dt className="text-xs text-muted-foreground">{term}</dt><dd className={`wrap-anywhere text-xs ${term.includes("revision") ? "font-mono text-pin" : term === "Review state" ? "capitalize" : ""}`}>{value}</dd></div>)}</dl>;
}

function RestartStoryReview({ draft }: { draft: ContextDraft }) {
  const restart = useMutation({ mutationFn: (restoreDeleted: boolean) => api<ContextDraft>(`/api/workspaces/${draft.workspaceId}/drafts`, { method: "POST", body: JSON.stringify({ path: draft.path, sourceDraftId: draft.id, restoreDeleted }) }), onSuccess: (next) => router.navigate({ to: "/workspaces/$workspaceId/drafts/$draftId", params: { workspaceId: draft.workspaceId, draftId: next.id }, search: productSearch(router.state.location.search) }) });
  return <div className="mt-6 flex flex-col gap-3"><p>The earlier review stays in history. Existing stories restart from the latest version; new stories keep their content.</p><Button disabled={restart.isPending} onClick={() => restart.mutate(false)}>Start new draft from current context</Button>{restart.error ? <ErrorAlert message={restart.error.message} /> : null}{restart.error instanceof ApiError && restart.error.code === "restore_confirmation_required" ? <Button variant="outline" disabled={restart.isPending} onClick={() => restart.mutate(true)}>Restore deleted story in a new draft</Button> : null}</div>;
}

function restoringDeletedStory(draft: ContextDraft) {
  return draft.artifact.type === "story" && draft.conflicts.some((conflict) => conflict.field === "artifact" && conflict.base !== null && conflict.current === null);
}

function ConflictDraft({ draft, pending, onResolve, onAbandon }: { draft: ContextDraft; pending: boolean; onResolve: (artifact: DraftArtifactInput) => void; onAbandon: () => void }) {
  return <div className="mt-8 grid grid-cols-1 gap-8 2xl:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)]"><Card className="h-fit ring-destructive/40"><CardHeader><CardTitle className="text-base font-semibold tracking-tight">Explicit resolution required</CardTitle><CardDescription>The source moved to {draft.conflictRevision}. Concord kept the base, your draft, and the current value for every overlap.</CardDescription></CardHeader><CardContent><ul className="flex flex-col gap-5">{draft.conflicts.map((conflict) => <li key={conflict.field}><Badge variant="outline">{conflict.field}</Badge><dl className="mt-2 grid grid-cols-1 gap-2 text-xs"><div><dt className="text-muted-foreground">Base</dt><dd><pre className="overflow-auto whitespace-pre-wrap bg-secondary p-2 font-mono">{JSON.stringify(conflict.base, null, 2)}</pre></dd></div><div><dt className="text-muted-foreground">Your draft</dt><dd><pre className="overflow-auto whitespace-pre-wrap bg-secondary p-2 font-mono">{JSON.stringify(conflict.draft, null, 2)}</pre></dd></div><div><dt className="text-muted-foreground">Current source</dt><dd><pre className="overflow-auto whitespace-pre-wrap bg-secondary p-2 font-mono">{JSON.stringify(conflict.current, null, 2)}</pre></dd></div></dl></li>)}</ul></CardContent></Card><form key={`${draft.updatedAt}:${draft.conflictRevision}`} onSubmit={(event) => { event.preventDefault(); onResolve(artifactInput(new FormData(event.currentTarget))); }}><FieldSet><FieldLegend>Resolved artifact</FieldLegend><ArtifactFields artifact={draft.artifact} /></FieldSet><div className="mt-6 flex flex-wrap gap-3"><Button type="submit" disabled={pending}>{restoringDeletedStory(draft) ? "Restore deleted story" : "Validate resolution"}</Button><Button type="button" variant="outline" disabled={pending} onClick={onAbandon}>Abandon draft</Button></div></form></div>;
}

function DraftPreview({ preview }: { preview: ContextDraftPreview | undefined }) {
  if (!preview) return <Empty className="h-fit rounded-sm"><EmptyHeader><EmptyTitle className={sectionTitle}>Preview not prepared</EmptyTitle><EmptyDescription>Save to check the story and see the Git diff.</EmptyDescription></EmptyHeader></Empty>;
  return <div className="min-w-0"><h2 className={sectionTitle}>Prepublication check</h2>{preview.errors.length ? <Alert variant="destructive" className="my-5"><AlertTitle>{preview.errors.length} validation {preview.errors.length === 1 ? "error" : "errors"}</AlertTitle><AlertDescription><ul className="mt-2 list-disc pl-5">{preview.errors.map((item, index) => <li key={`${item.code}-${index}`}><code>{item.field}</code> {item.message}</li>)}</ul></AlertDescription></Alert> : <Alert className="my-5"><AlertTitle>Snapshot valid</AlertTitle><AlertDescription>All checks passed.</AlertDescription></Alert>}<Card><CardHeader><CardTitle className="text-sm font-semibold">Exact Git diff</CardTitle></CardHeader><CardContent><UnifiedDiffViewer diff={preview.diff} /></CardContent><CardHeader><CardTitle className="text-sm font-semibold">Exact Markdown</CardTitle></CardHeader><CardContent><pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap bg-secondary p-4 font-mono text-xs">{preview.markdown}</pre></CardContent></Card></div>;
}

function PublishedDraft({ draft }: { draft: ContextDraft }) {
  const reviewed = draft.review?.state === "merged";
  return <section className="mt-8 flex min-w-0 flex-col gap-5"><Alert><AlertTitle>Changes published</AlertTitle><AlertDescription>{reviewed ? "The pull request was merged and Concord confirmed the published version." : "Concord saved your changes to the repository and confirmed the published version."} The story list may take a moment to refresh.</AlertDescription></Alert><details><summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline text-sm">Publication receipt and exact Markdown</summary><div className="mt-4 grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-2">{reviewed ? <ReviewDetails draft={draft} /> : <dl className="min-w-0 text-sm"><dt>Branch</dt><dd className="break-all">{draft.branch}</dd><dt className="mt-4">Published revision</dt><dd className="break-all">{draft.publishedRevision}</dd></dl>}<pre className="max-h-[60dvh] overflow-auto whitespace-pre-wrap bg-secondary p-5 font-mono text-xs">{draft.publishedMarkdown}</pre></div></details></section>;
}

function MembersPage() {
  const { workspaceId } = membersRoute.useParams();
  return <MembersPageView workspaceId={workspaceId} />;
}

function ProductStories({ workspaceId, canEdit }: { workspaceId: string; canEdit: boolean }) {
  const session = useQuery(sessionQuery());
  const filters = moduleRoute.useSearch();
  const [searchInput, setSearchInput] = useState(filters.q ?? "");
  const [tab, setTab] = useState<"stories" | "drafts">("stories");
  const [startingStoryId, setStartingStoryId] = useState<string | null>(null);
  useEffect(() => setSearchInput(filters.q ?? ""), [filters.q]);

  const query = new URLSearchParams({ type: "story", capability: "product" });
  for (const [field, value] of Object.entries(filters)) if (value) query.set(field, value);
  const [requestId] = useState(createUuid);

  const drafts = useQuery({
    queryKey: ["workspaces", workspaceId, "story-drafts"],
    queryFn: () => api<{ drafts: ContextDraft[] }>(`/api/workspaces/${workspaceId}/stories/drafts`),
    enabled: canEdit,
  });
  const stories = useQuery({
    queryKey: ["workspaces", workspaceId, "stories", filters],
    queryFn: () => api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts?${query}`),
    refetchInterval: 5_000,
  });
  const features = useQuery({
    queryKey: ["workspaces", workspaceId, "product-features", stories.data?.indexedRevision],
    queryFn: () => api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts?type=feature&capability=product`),
  });
  const threadsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "workbench", "threads"],
    queryFn: () => api<Array<{ id: string; storyArtifactId: string | null; storyPath: string | null; status: string; branch: string; pullRequestNumber: number | null }>>(
      `/api/workspaces/${workspaceId}/workbench/threads`,
    ),
    retry: false,
  });
  const prsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "pull-requests"],
    queryFn: () => api<{ pullRequests: Array<{ number: number; title: string; state: string; headRef: string; body: string; url: string }> }>(
      `/api/workspaces/${workspaceId}/pull-requests`,
    ),
    retry: false,
  });

  const options = features.data?.indexedRevision === stories.data?.indexedRevision
    ? features.data?.artifacts.filter((item) => item.authoritative && item.id) ?? []
    : [];

  const create = useMutation({
    mutationFn: () => api<ContextDraft>(`/api/workspaces/${workspaceId}/stories/drafts`, {
      method: "POST",
      body: JSON.stringify({
        requestId,
        artifact: { title: "", status: "proposed", owners: [session.data!.user.email], relationships: [], markdown: "## Description\n\n## Acceptance criteria\n" },
      }),
    }),
    onSuccess: async (draft) => {
      await queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "story-drafts"] });
      await router.navigate({ to: "/workspaces/$workspaceId/drafts/$draftId", params: { workspaceId, draftId: draft.id }, search: filters });
    },
  });

  const startCoding = useMutation({
    mutationFn: (story: { id: string; path: string; title: string }) => {
      setStartingStoryId(story.id);
      return api<{ id: string }>(`/api/workspaces/${workspaceId}/workbench/threads`, {
        method: "POST",
        body: JSON.stringify({
          title: `Implement: ${story.title}`,
          storyArtifactId: story.id,
          storyPath: story.path,
          prompt: `Implement the product story "${story.title}" (${story.path}) in this git worktree. Match any linked Penpot design boards and verify your changes before finishing.`,
        }),
      });
    },
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "workbench", "threads"] });
      await router.navigate({ to: "/workspaces/$workspaceId/workbench", params: { workspaceId }, search: { thread: res.id } as Record<string, string> });
    },
    onSettled: () => setStartingStoryId(null),
  });

  const allDrafts = drafts.data?.drafts ?? [];
  const activeDrafts = allDrafts.filter((d) => !["published", "abandoned"].includes(d.status));
  const abandonedDrafts = allDrafts.filter((d) => d.status === "abandoned");
  const storyList = stories.data?.artifacts ?? [];
  const threads = threadsQuery.data ?? [];
  const prs = prsQuery.data?.pullRequests ?? [];
  const hasFilters = Boolean(filters.q || filters.status || filters.feature || filters.owner);

  const updateFilter = (patch: Partial<ReturnType<typeof productSearch>>) => {
    const merged = { ...filters, ...patch };
    const cleaned = Object.fromEntries(Object.entries(merged).filter(([, v]) => Boolean(v)));
    void router.navigate({ to: "/workspaces/$workspaceId/modules/$module", params: { workspaceId, module: "product" }, search: productSearch(cleaned) });
  };

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      {/* Top action + tabs bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Tabs value={canEdit ? tab : "stories"} onValueChange={(v) => setTab(v as "stories" | "drafts")}>
          <TabsList>
            <TabsTrigger value="stories">
              Published <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{storyList.length}</Badge>
            </TabsTrigger>
            {canEdit ? (
              <TabsTrigger value="drafts">
                Drafts {activeDrafts.length > 0 ? <Badge variant="default" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{activeDrafts.length}</Badge> : null}
              </TabsTrigger>
            ) : null}
          </TabsList>
        </Tabs>

        {canEdit ? (
          <Button id="start-story" size="sm" disabled={create.isPending || !session.data || drafts.isError} onClick={() => create.mutate()}>
            {create.isPending ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
            {create.isPending ? "Creating..." : "New story"}
          </Button>
        ) : null}
      </div>

      {create.error ? <ErrorAlert message={create.error.message} /> : null}
      {startCoding.isError ? <ErrorAlert message={startCoding.error.message} /> : null}

      {tab === "stories" ? (
        <div className="flex flex-col gap-5">
          {/* Compact inline filter toolbar */}
          <form
            className="flex flex-wrap items-center gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              updateFilter({ q: searchInput.trim() || undefined });
            }}
          >
            <InputGroup className="min-w-60 flex-1 sm:max-w-sm">
              <InputGroupAddon align="inline-start">
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                placeholder="Search stories..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </InputGroup>

            <NativeSelect
              aria-label="Filter by status"
              value={filters.status ?? ""}
              onChange={(e) => updateFilter({ status: (e.target.value || undefined) as ArtifactStatus | undefined })}
              className="w-36"
            >
              <NativeSelectOption value="">All statuses</NativeSelectOption>
              {artifactStatuses.map((status) => (
                <NativeSelectOption key={status} value={status}>{status}</NativeSelectOption>
              ))}
            </NativeSelect>

            {options.length > 0 ? (
              <NativeSelect
                aria-label="Filter by feature"
                value={filters.feature ?? ""}
                onChange={(e) => updateFilter({ feature: e.target.value || undefined })}
                className="w-44"
              >
                <NativeSelectOption value="">All features</NativeSelectOption>
                <NativeSelectOption value="@unlinked">No feature</NativeSelectOption>
                {options.map((item) => (
                  <NativeSelectOption key={item.path} value={item.id!}>{item.title}</NativeSelectOption>
                ))}
              </NativeSelect>
            ) : null}

            {hasFilters ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSearchInput("");
                  void router.navigate({ to: "/workspaces/$workspaceId/modules/$module", params: { workspaceId, module: "product" }, search: {} });
                }}
              >
                <XIcon data-icon="inline-start" />
                Clear
              </Button>
            ) : null}
          </form>

          {stories.data && stories.data.indexStatus !== "current" ? (
            <Alert variant="destructive">
              <AlertTitle>Story index is {stories.data.indexStatus}</AlertTitle>
              <AlertDescription>Results may be slightly behind the latest commit.</AlertDescription>
            </Alert>
          ) : null}

          {stories.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">Loading stories...</p>
          ) : stories.error ? (
            <div className="flex flex-col gap-3">
              <ErrorAlert message={stories.error.message} />
              <Button variant="outline" size="sm" className="w-fit" onClick={() => void stories.refetch()}>Retry</Button>
            </div>
          ) : storyList.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {storyList.map((story) => {
                const storyThreads = threads.filter((t) => (story.id && t.storyArtifactId === story.id) || t.storyPath === story.path);
                const activeThread = storyThreads.find((t) => t.status === "active");
                const storyPrs = prs.filter(
                  (pr) => pr.body.includes(story.path) || (story.id ? pr.headRef.toLowerCase().includes(story.id.slice(0, 16).toLowerCase()) : false),
                );
                const openPr = storyPrs.find((pr) => pr.state === "open");
                const primaryOwner = story.owners[0] ?? "Unassigned";
                const ownerInitials = primaryOwner.split(/[@.\s]+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "?";
                const parents = story.relationships.filter((r) => r.type === "part-of");

                return (
                  <Card key={story.path} className="flex flex-col justify-between transition-colors hover:border-primary/40">
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between gap-2">
                        <CardTitle className="text-base font-semibold leading-snug">
                          <Link
                            to="/workspaces/$workspaceId/artifact"
                            params={{ workspaceId }}
                            search={artifactNavigationSearch(story.path, stories.data!.indexedRevision, { ...filters, product: true })}
                            className="no-underline hover:text-primary"
                          >
                            {story.title || story.id || story.path}
                          </Link>
                        </CardTitle>
                        <Badge variant={story.status === "active" || story.status === "approved" ? "default" : "secondary"} className="shrink-0 capitalize">
                          {story.status ?? "proposed"}
                        </Badge>
                      </div>
                      <CardDescription className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                        <span className="inline-flex items-center gap-1.5">
                          <Avatar className="size-4">
                            <AvatarFallback className="bg-primary/10 text-[.55rem] font-semibold text-primary">{ownerInitials}</AvatarFallback>
                          </Avatar>
                          <span>{primaryOwner}</span>
                        </span>
                        {parents.map((p, idx) => (
                          <Badge key={idx} variant="outline" className="text-[.65rem]">{p.target}</Badge>
                        ))}
                      </CardDescription>
                    </CardHeader>

                    <CardContent className="flex flex-col gap-3 pt-0">
                      {story.errors.length > 0 ? (
                        <Alert variant="destructive">
                          <AlertDescription className="text-xs">{story.errors.map((e) => e.message).join(" ")}</AlertDescription>
                        </Alert>
                      ) : null}

                      {(activeThread || openPr) ? (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          {activeThread ? (
                            <Link
                              to="/workspaces/$workspaceId/workbench"
                              params={{ workspaceId }}
                              search={{ thread: activeThread.id } as Record<string, string>}
                              className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-[.7rem] text-primary no-underline hover:border-primary/50"
                            >
                              <TerminalSquareIcon className="size-3" />
                              Active thread
                            </Link>
                          ) : null}
                          {openPr ? (
                            <a
                              href={openPr.url.replace("http://forgejo:3000", `http://${window.location.hostname || "localhost"}:3000`)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-[.7rem] text-primary no-underline hover:border-primary/50"
                            >
                              <GitPullRequestIcon className="size-3" />
                              PR #{openPr.number}
                            </a>
                          ) : null}
                        </div>
                      ) : null}
                    </CardContent>

                    <CardFooter className="flex items-center justify-between gap-2 border-t pt-3">
                      <Link
                        to="/workspaces/$workspaceId/artifact"
                        params={{ workspaceId }}
                        search={artifactNavigationSearch(story.path, stories.data!.indexedRevision, { ...filters, product: true })}
                        className={buttonVariants({ size: "sm", variant: "ghost" })}
                      >
                        Open story
                      </Link>
                      {activeThread ? (
                        <Link
                          to="/workspaces/$workspaceId/workbench"
                          params={{ workspaceId }}
                          search={{ thread: activeThread.id } as Record<string, string>}
                          className={buttonVariants({ size: "sm", variant: "outline" })}
                        >
                          <TerminalSquareIcon data-icon="inline-start" />
                          Continue thread
                        </Link>
                      ) : story.id ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={startCoding.isPending}
                          onClick={() => startCoding.mutate({ id: story.id!, path: story.path, title: story.title || story.path })}
                        >
                          {startingStoryId === story.id ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                          Start coding
                        </Button>
                      ) : null}
                    </CardFooter>
                  </Card>
                );
              })}
            </div>
          ) : (
            <Empty className="border py-14">
              <EmptyHeader>
                <EmptyTitle>{hasFilters ? "No matching stories" : "No stories yet"}</EmptyTitle>
                <EmptyDescription>
                  {hasFilters
                    ? "Try clearing or adjusting your search and status filters."
                    : "Create your first story to link Penpot designs and start coding in a worktree."}
                </EmptyDescription>
              </EmptyHeader>
              {!hasFilters ? (
                <Button size="sm" disabled={create.isPending || !session.data} onClick={() => create.mutate()}>
                  <PlusIcon data-icon="inline-start" />
                  New story
                </Button>
              ) : null}
            </Empty>
          )}
        </div>
      ) : (
        <div id="drafts" className="flex flex-col gap-5">
          {drafts.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">Loading drafts...</p>
          ) : drafts.error ? (
            <div className="flex flex-col gap-3">
              <ErrorAlert message={drafts.error.message} />
              <Button variant="outline" size="sm" className="w-fit" onClick={() => void drafts.refetch()}>Retry</Button>
            </div>
          ) : (
            <>
              {activeDrafts.length > 0 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {activeDrafts.map((draft) => (
                    <Card key={draft.id}>
                      <CardHeader className="pb-2">
                        <div className="flex items-start justify-between gap-2">
                          <CardTitle className="text-base font-semibold">
                            <Link
                              to="/workspaces/$workspaceId/drafts/$draftId"
                              params={{ workspaceId, draftId: draft.id }}
                              search={filters}
                              className="no-underline hover:text-primary"
                            >
                              {draft.artifact.title || "Untitled story"}
                            </Link>
                          </CardTitle>
                          <Badge variant={draft.status === "conflicted" || draft.status === "stale" ? "destructive" : "secondary"} className="capitalize">
                            {draft.status}
                          </Badge>
                        </div>
                        <CardDescription>{draftGuidance(draft)}</CardDescription>
                      </CardHeader>
                      <CardFooter className="border-t pt-3">
                        <Link
                          to="/workspaces/$workspaceId/drafts/$draftId"
                          params={{ workspaceId, draftId: draft.id }}
                          search={filters}
                          className={buttonVariants({ size: "sm", variant: "outline" })}
                        >
                          Resume draft
                        </Link>
                      </CardFooter>
                    </Card>
                  ))}
                </div>
              ) : (
                <Empty className="border py-12">
                  <EmptyHeader>
                    <EmptyTitle>No active drafts</EmptyTitle>
                    <EmptyDescription>Start a new story or open a published story to draft an update.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}

              {abandonedDrafts.length > 0 ? (
                <details className="rounded-md border bg-card/40 px-4 py-3 text-sm">
                  <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
                    Abandoned drafts ({abandonedDrafts.length})
                  </summary>
                  <ul className="mt-3 flex flex-col gap-2 border-t pt-3">
                    {abandonedDrafts.map((draft) => (
                      <li key={draft.id} className="flex items-center justify-between gap-3 text-xs">
                        <Link
                          className="font-medium text-primary hover:underline"
                          to="/workspaces/$workspaceId/drafts/$draftId"
                          params={{ workspaceId, draftId: draft.id }}
                          search={filters}
                        >
                          {draft.artifact.title || "Untitled story"}
                        </Link>
                        <Badge variant="outline" className="capitalize">{draft.status}</Badge>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function StoryFeatureLink({ artifact, workspaceId, revision }: { artifact: IndexedContextArtifact; workspaceId: string; revision: string }) {
  const parents = artifact.relationships.map((relationship, index) => ({ relationship, index })).filter(({ relationship }) => relationship.type === "part-of");
  if (!parents.length) return null;
  return <div className="text-sm">{parents.map(({ relationship, index }) => <p key={index}>Feature: {parents.length === 1 && relationship.targetPath && relationship.resolvedTargetArtifactId && !artifact.errors.some((error) => error.field?.startsWith(`relationships.${index}.`) || error.field === `relationships.${index}` || error.code === "duplicate_story_parent") ? <Link to="/workspaces/$workspaceId/artifact" params={{ workspaceId }} search={artifactNavigationSearch(relationship.targetPath, revision, { ...productNavigation(router.state.location.search), product: true })}>{relationship.target}</Link> : <span>{relationship.target} (unavailable)</span>}</p>)}</div>;
}

function ModulePage() {
  const { workspaceId, module } = moduleRoute.useParams();
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces") });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const moduleMeta = module === "product"
    ? { title: "Stories", description: "Write product requirements, link Penpot boards, and start coding threads." }
    : module === "design"
      ? { title: "Design", description: "Edit Penpot files and sync boards into stories and coding agents." }
      : { title: "Delivery", description: "Review pull requests by story and merge code together with story status." };
  const capabilityEnabled = Boolean(workspace?.capabilities.includes(module as "product" | "design" | "delivery"));
  return <WorkspaceShell workspace={workspace} active={module} title={moduleMeta.title}>
    <section className={pagePad}>
      <h1 className="sr-only">{moduleMeta.title}</h1>
      {workspaces.isError ? (
        <><ErrorAlert message={workspaces.error.message} /><Button onClick={() => void workspaces.refetch()}>Retry</Button></>
      ) : workspaces.isPending ? (
        <p role="status">Checking workspace access...</p>
      ) : !capabilityEnabled ? (
        <Alert><AlertTitle>{moduleMeta.title} unavailable</AlertTitle><AlertDescription>{moduleMeta.title} is not enabled on this workspace.</AlertDescription></Alert>
      ) : module === "product" ? (
        <ProductStories key={workspaceId} workspaceId={workspaceId} canEdit={Boolean(workspace?.actions.includes("product.use"))} />
      ) : module === "design" ? (
        <PenpotArea key={`${workspaceId}-${workspace?.role}`} workspace={workspace!} request={api} />
      ) : (
        <DeliveryHubView workspaceId={workspaceId} api={api} />
      )}
    </section>
  </WorkspaceShell>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={queryClient}><Toaster><RouterProvider router={router} /></Toaster></QueryClientProvider></StrictMode>);
