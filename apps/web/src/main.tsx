import {
  codeQueryParams,
  codeRevisionSearch,
  codeSearch,
  positiveIntegerSearch,
} from "@/lib/code-navigation";
import { formatExactTime } from "@/lib/time";
import * as werkli from "@/api/generated/werkli";
import type {
  GetApiWorkspacesWorkspaceIdArtifact200,
  PostApiWorkspacesWorkspaceIdStoriesDeliveryBodyAction,
} from "@/api/generated/models";
import {
  latestThreadNavigation,
  loadWorkbenchThreads,
  parseDiffMode,
} from "@/lib/workbench-threads";
import { OrganizationsDialog } from "@/components/organizations-dialog";
import type { SelectWorkbenchThread } from "@/interactive-workbench-view";
import { WorkbenchSearchView } from "@/workbench-search-view";
import { canReadTranscript } from "@/lib/workbench-transcript";
import { reactErrorOptions } from "@/lib/reporting";
import {
  StrictMode,
  createContext,
  useContext,
  type ComponentProps,
  Suspense,
  lazy,
  useCallback,
  useEffectEvent,
  useEffect,
  useSyncExternalStore,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
} from "react";
import { DeliveryRevision } from "./delivery-revisions";
import { DraftMergeReceipt } from "./merge-receipt";
import { StoryBrowserChecks } from "./story-browser-checks";
import { ForgeIssueLinks } from "./forge-issue-links";
import { SchedulesView } from "./schedules-view";
import {
  browserForgeUrl,
  gitForgeDisplayName,
  openInForgeLabel,
} from "@/lib/git-forge";
import { createRoot } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  useLocation,
  createRouter,
  Link,
  Navigate,
  Outlet,
  notFound,
  redirect,
  RouterProvider,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import {
  omitUndefined,
  DEFAULT_THEME_CONFIG,
  connectedRepositoryKindSchema,
  applicationRepositoryPathSchema,
  artifactTypeSchema,
  type CustomTheme,
  type UpdateThemePreference,
  renderPromptTemplate,
  WORKSPACE_PROMPT_DEFAULTS,
  workbenchMessageLinkSchema,
  findingRequestSchema,
  idSchema,
  workbenchSearchQuerySchema,
  type IndexedContextArtifact,
} from "@werkli/contracts";
import type {
  AnalysisSession,
  ArtifactCollection,
  ArtifactDetail,
  ArtifactNeighborhood,
  ArtifactRelationshipType,
  ArtifactStatus,
  ArtifactType,
  Capability,
  ContextDraft,
  ContextDraftPreview,
  DraftArtifactInput,
  Event,
  Workspace,
  WorkspaceAction,
} from "@werkli/contracts";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  applyConflictChoice,
  ConflictComparisonCard,
  type ConflictChoice,
  type ConflictEntry,
} from "@/components/conflict-resolution";
import { RelativeTime } from "@/components/relative-time";
import { Toaster, toast } from "@/components/ui/toast";

import { Skeleton } from "@/components/ui/skeleton";
import { CommandPalette } from "@/components/command-palette";
import { useCreateStoryDraft } from "@/lib/use-create-story-draft";
import {
  useStoryPullRequests,
  deliveryPullRequestSearch,
  matchesStoryPullRequest,
} from "@/lib/story-pull-requests";
import { retiredStory } from "@/lib/story-guidance";
import {
  storyValidationRevision,
  validationRefreshInterval,
} from "@/lib/story-validation";
import { useAnalysisContinuations } from "@/lib/analysis-continuations";
import {
  hasDocumentSource,
  useAuthoringWorkspace,
  useWorkbenchReadiness,
  WorkbenchRepositorySelect,
  WorkspaceSetupHint,
} from "@/components/workspace-readiness";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  useWorkspaceModels,
  WorkspaceModelPicker,
  type SelectedModel,
} from "@/components/ai-elements";
import {
  RichCombobox,
  type RichComboboxOption,
} from "@/components/rich-combobox";
import type { StoryAiReport, StorySectionKey } from "@/lib/story-annotations";
const AnnotatedStoryPreview = lazy(() =>
  import("@/components/annotated-story-preview").then((m) => ({
    default: m.AnnotatedStoryPreview,
  })),
);
const ArtifactMarkdown = lazy(() =>
  import("@/artifact-markdown").then((m) => ({ default: m.ArtifactMarkdown })),
);
import {
  StoryForm,
  changedStoryFields,
  discardStoryConfirmation,
  mergeStorySections,
} from "@/story-form";
import { useBulkStoryEdit } from "@/bulk-story-edit";
import {
  orderStories,
  productSearch,
  storyFilters,
  StoryOrderSelect,
  storyTitle,
} from "@/story-order";
import { StoryBoard, deliveryLabels } from "@/components/story-board";
import {
  boardTransition,
  DeliveryUndoContext,
  type DeliveryUndoConfirmation,
  useDeliveryUndo,
  useBoardMoves,
  type DeliveryNotices,
  useDeliveryCache,
} from "@/components/board-moves";
import { useStoryPriority } from "@/components/story-priority";
import { StoryList, StoryRow } from "@/components/story-list";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { NextStory } from "@/components/next-story";
import { GapsPage, gapSearch, useGaps } from "@/pages/gaps-page";
import {
  GapScanDetailsPage,
  GapScanHistoryPage,
  NewGapScanPage,
} from "@/pages/gap-scans-page";
import { ArtifactReturnLink } from "@/components/artifact-return-link";
import { editableArtifactFields } from "@werkli/context/editable";
import { MarkdownPreview, MarkdownSource } from "@/components/markdown-editor";
import {
  SubmitContextChange,
  useSubmissionStatus,
} from "@/components/submit-context-change";
import { ChangeComparison } from "@/components/change-comparison";
import {
  ContextReviewList,
  isUnfinishedDraft,
  isSharedStoryEdit,
} from "@/components/context-review-list";
import { useLocalEditList } from "@/components/local-edit-list";
import {
  localEdits,
  recoverableEdits,
  retainMissingSubmission,
  reconcileStorySave,
  rememberEdit,
  discardEdit,
  keepEditsAfterSubmission,
  submissionPending,
  clearSubmission,
  forgetEdit,
  forgetRevertedEdit,
  useSeparateDraft,
  useRecoverySnapshot,
  useDocumentRecoveryGuard,
  editDomain,
  useDocumentRequestId,
  usePendingSubmission,
  usePendingDraftRecoveries,
  forgetRecoveredStory,
  type LocalContextEdit,
} from "@/lib/local-context-edit";
import {
  NewThreadDialog,
  threadStoryPin,
  type ThreadStory,
} from "@/components/new-thread-dialog";
import {
  draftDisplayTitle,
  draftGuidance,
  draftTypeLabel,
} from "@/story-guidance";
import { projectStoryMarkdown } from "@werkli/context/story";
import { decideAnalysisRead, decideWorkspaceAction } from "@werkli/policy";
import {
  artifactNavigationSearch,
  gapDestination,
  productNavigation,
  restoreEditSearch,
  authoringOrigin,
  documentFilters,
  documentNavigation,
  documentQuery,
  type ProductNavigationContext,
} from "@/lib/artifact-navigation";
import { createUuid } from "@/lib/uuid";
import { ProposedEdits } from "@/proposed-edits";
import {
  isAgentsTab,
  type AgentsTab,
  useWorkspaceRoute,
  useWorkspaceSlug,
  WorkspaceRouteContext,
} from "@/lib/workspace-route";
const PenpotArea = lazy(() =>
  import("@/penpot").then((m) => ({ default: m.PenpotArea })),
);
const AgentWorkbenchView = lazy(() =>
  import("@/platform-views").then((m) => ({ default: m.AgentWorkbenchView })),
);
const DeliveryHubView = lazy(() =>
  import("@/platform-views").then((m) => ({ default: m.DeliveryHubView })),
);
const ImportPageView = lazy(() =>
  import("@/pages/import-page").then((m) => ({ default: m.ImportPageView })),
);
const DraftAiReviewCard = lazy(() =>
  import("@/platform-views").then((m) => ({ default: m.DraftAiReviewCard })),
);
const RequirementImpactCard = lazy(() =>
  import("@/platform-views").then((m) => ({
    default: m.RequirementImpactCard,
  })),
);
const ImplementStoryCard = lazy(() =>
  import("@/platform-views").then((m) => ({ default: m.ImplementStoryCard })),
);
const StoryDesignLinksCard = lazy(() =>
  import("@/platform-views").then((m) => ({ default: m.StoryDesignLinksCard })),
);
const WorkspaceAgentsView = lazy(() =>
  import("@/pages/agents-page").then((m) => ({
    default: m.WorkspaceAgentsView,
  })),
);
import { splitInstruction } from "@/formatted-message";
import {
  featureToRichOption,
  OwnerChips,
  OwnerPicker,
  RelationshipPicker,
  useWorkspaceMembersDirectory,
} from "@/components/document-pickers";
import { WorkspaceAvatarImage } from "@/components/workspace-avatar-image";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { SourcesRequiredEmpty } from "@/components/sources-required-empty";
import { RouteNotFound, ServerError } from "@/components/error-page";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { useReviewSuggestions } from "@/lib/use-review-suggestions";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  inspectorCard,
  surfaceCard,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { createThemeController, type ThemePreviewOverride } from "@/theme";
import { useAccountTheme } from "@/theme/use-account-theme";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  Code2Icon,
  FileTextIcon,
  GitPullRequestIcon,
  LayoutGridIcon,
  LogOutIcon,
  MessageSquareTextIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PenToolIcon,
  PlayIcon,
  PlugIcon,
  CalendarClockIcon,
  PlusIcon,
  SearchIcon,
  ScanSearchIcon,
  SettingsIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TerminalSquareIcon,
  Trash2Icon,
  UserCheckIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { consumeImpersonationReturnPath } from "@/lib/impersonation";
import { sessionKey } from "@/lib/storage-key";
import { migrateStorageKeys } from "@/lib/migrate-storage-keys";
import { ApiError, isNotIndexedError } from "@/lib/api-client";
import {
  canImportWorkspace,
  canImportWorkspaceCode,
  canImportWorkspaceStories,
} from "@/lib/workspace-permissions";
import {
  displayTitle,
  ErrorAlert,
  markdownBody,
  PageHeading,
  pagePad,
  PageSkeleton,
  pageTitle,
  ListSkeleton,
  RequestErrorAlert,
  sectionTitle,
  sessionOptions,
  SourceNotice,
  studioContainer,
  traceabilityRow,
  useDocumentTitle,
  BrandArtwork,
  HorizontalLogo,
  useWorkspace,
  WorkspaceShell,
  WorkspaceTabContext,
} from "@/lib/page-primitives";
import "./styles.css";

const AccountSettingsPage = lazy(() =>
  import("@/account-settings").then((m) => ({
    default: m.AccountSettingsPage,
  })),
);
const ThemeEditorPanel = lazy(() =>
  import("@/components/theme-editor-panel").then((m) => ({
    default: m.ThemeEditorPanel,
  })),
);
const UnifiedDiffViewer = lazy(
  () => import("@/components/unified-diff-viewer"),
);
const LoginPageView = lazy(() =>
  import("@/pages/login-page").then((m) => ({ default: m.LoginPage })),
);
const SuggestionPage = lazy(() => import("@/pages/suggestion-page"));
const DiscussionPage = lazy(() => import("@/pages/discussion"));
const ReportPage = lazy(() =>
  import("@/pages/reports").then((m) => ({ default: m.ReportPage })),
);
const ReportsPage = lazy(() =>
  import("@/pages/reports").then((m) => ({ default: m.ReportsPage })),
);
const AdminUsersPageView = lazy(() =>
  import("@/pages/admin-users-page").then((m) => ({
    default: m.AdminUsersPage,
  })),
);
const AdminAuthPageView = lazy(() =>
  import("@/pages/admin-auth-page").then((m) => ({
    default: m.AdminAuthPage,
  })),
);
const AdminSettingsPageView = lazy(() =>
  import("@/pages/admin-settings-page").then((m) => ({
    default: m.AdminSettingsPage,
  })),
);
const MembersPageView = lazy(() =>
  import("@/pages/members-page").then((m) => ({ default: m.MembersPage })),
);
const RepositoriesPageView = lazy(() =>
  import("@/pages/sources-page").then((m) => ({ default: m.RepositoriesPage })),
);
const WorkspaceSettingsPageView = lazy(() =>
  import("@/pages/workspace-settings-page").then((m) => ({
    default: m.WorkspaceSettingsPage,
  })),
);
const SuggestedChangesPageView = lazy(() =>
  import("@/pages/suggestion-reviews").then((m) => ({
    default: m.SuggestedChangesPage,
  })),
);
const CodePageView = lazy(() =>
  import("@/pages/code-pages").then((m) => ({ default: m.CodePage })),
);
const CodeFilePageView = lazy(() =>
  import("@/pages/code-pages").then((m) => ({ default: m.CodeFilePage })),
);
const DocumentsPageView = lazy(() =>
  import("@/pages/documents-pages").then((m) => ({ default: m.DocumentsPage })),
);
const NewDocumentDraftPageView = lazy(() =>
  import("@/pages/documents-pages").then((m) => ({
    default: m.NewDocumentDraftPage,
  })),
);
const AnalysisFindingCard = lazy(() =>
  import("@/components/analysis-finding-card").then((m) => ({
    default: m.AnalysisFindingCard,
  })),
);
const FindingProposal = lazy(() =>
  import("@/components/finding-proposal").then((m) => ({
    default: m.FindingProposal,
  })),
);
const DraftFindings = lazy(() =>
  import("@/components/finding-proposal").then((m) => ({
    default: m.DraftFindings,
  })),
);
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, retry: 1 } },
});
const themeController = createThemeController(
  document.documentElement,
  window.matchMedia.bind(window),
  document.querySelector<HTMLMetaElement>("#theme-color") ?? undefined,
);
declare global {
  interface Window {
    werkliThemeReady: Promise<void>;
  }
}
for (const name of ["localStorage", "sessionStorage"] as const) {
  try {
    migrateStorageKeys(window[name]);
  } catch {
    continue;
  }
}
await window.werkliThemeReady;
const bootstrappedTheme = document.documentElement.dataset.themePreference;
themeController.apply(
  bootstrappedTheme === "light" || bootstrappedTheme === "dark"
    ? bootstrappedTheme
    : "system",
  { persistBootCache: false, preserveBootVars: true },
);

window.addEventListener("vite:preloadError", (event) => {
  const key = "werkli.preload.reloaded";
  try {
    if (window.sessionStorage.getItem(key) === "1") return;
    window.sessionStorage.setItem(key, "1");
  } catch {
    /* ignore storage errors */
  }
  event.preventDefault();
  window.location.reload();
});
window.addEventListener("load", () => {
  try {
    window.sessionStorage.removeItem("werkli.preload.reloaded");
  } catch {
    /* ignore */
  }
});
const artifactTypes = artifactTypeSchema.options;
const artifactStatuses: ArtifactStatus[] = [
  "proposed",
  "active",
  "approved",
  "deprecated",
  "superseded",
  "archived",
];

function navigationSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
}

const workspaceListOptions = werkli.getGetApiWorkspacesQueryOptions({
  query: {
    networkMode: "always",
    retry: false,
    refetchInterval: ({ state }) => (state.data ? 5000 : false),
    queryFn: ({ signal }) =>
      werkli.getApiWorkspaces({ signal: navigationSignal(signal) }),
  },
});

const Devtools = import.meta.env.DEV ? lazy(() => import("./devtools")) : null;
const rootRoute = createRootRoute({
  component: () => (
    <>
      <Outlet />
      {Devtools && (
        <Suspense fallback={null}>
          <Devtools />
        </Suspense>
      )}
    </>
  ),
});
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async ({ location }) => {
    try {
      await queryClient.ensureQueryData(
        werkli.getGetApiSessionQueryOptions({
          query: {
            ...sessionOptions.query,
            networkMode: "always",
            queryFn: ({ signal }) =>
              werkli.getApiSession({ signal: navigationSignal(signal) }),
          },
        }),
      );
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error;
      themeController.apply("system");
      throw redirect({
        to: "/login",
        state: { signInDestination: location.href },
      });
    }
  },
  component: AppLayout,
});

const workspacesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: ({ location }) => {
    const previous = router.state.resolvedLocation;
    const destination = previous?.state.signInDestination;
    if (
      previous?.pathname === "/login" &&
      destination &&
      /^\/[a-z0-9][a-z0-9-]*(?:[/?#]|$)/.test(destination)
    ) {
      throw redirect({ href: destination, replace: true });
    }
    const github = new URLSearchParams(location.searchStr).get("github");
    if (github === "linked" || github === "failed")
      throw redirect({
        href: `/-/settings/security?github=${github}`,
        replace: true,
      });
  },
  loader: () => void queryClient.prefetchQuery(workspaceListOptions),
  component: WorkspacesPage,
});
const SettingsContext = createContext<Omit<
  ComponentProps<typeof AccountSettingsPage>,
  "section"
> | null>(null);
const accountSettingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/-/settings/$section",
  component: AccountSettings,
});
function AccountSettings() {
  const props = useContext(SettingsContext);
  const { section } = accountSettingsRoute.useParams();
  return props ? (
    <AccountSettingsPage key={section} section={section} {...props} />
  ) : (
    <PageSkeleton />
  );
}
const suggestionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/suggest/$revision",
  component: function Suggestion() {
    const { revision } = suggestionRoute.useParams();
    return (
      <Suspense fallback={<PageSkeleton />}>
        <SuggestionPage key={revision} revision={revision} />
      </Suspense>
    );
  },
});
const discussionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/discussion/$storyId",
  component: function Discussion() {
    const { storyId } = discussionRoute.useParams();
    return (
      <Suspense fallback={<PageSkeleton />}>
        <DiscussionPage key={storyId} storyId={storyId} />
      </Suspense>
    );
  },
});
const reportRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/report/$revision/$target",
  component: function Report() {
    const { revision, target } = reportRoute.useParams();
    return (
      <Suspense fallback={<PageSkeleton />}>
        <ReportPage
          key={`${revision}/${target}`}
          revision={revision}
          target={target}
        />
      </Suspense>
    );
  },
});
const reportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/reports",
  component: () => (
    <Suspense fallback={<PageSkeleton />}>
      <ReportsPage />
    </Suspense>
  ),
});
const adminUsersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/users",
  component: AdminUsersPage,
});
const adminAuthRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/auth",
  component: AdminAuthPage,
});
const adminSettingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/settings",
  component: AdminSettingsPage,
});
const workspaceLayoutRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/$workspaceSlug",
  beforeLoad: async ({ params: { workspaceSlug } }) => {
    const workspaces = await queryClient.ensureQueryData(workspaceListOptions);
    const workspace = workspaces.find((item) => item.slug === workspaceSlug);
    return {
      workspaceId: workspace?.id ?? null,
      inheritedOnly: workspace?.inheritedOnly,
    };
  },
  component: WorkspaceLayout,
});
function overviewThreads(workspaceId: string) {
  const params = { active: "true" } as const;
  return werkli.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryOptions(
    workspaceId,
    params,
    {
      query: {
        refetchInterval: 15_000,
        retry: false,
        queryFn: ({ signal }) =>
          loadWorkbenchThreads(workspaceId, params, signal),
      },
    },
  );
}

const workspaceRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/",
  loader: ({ context: { workspaceId, inheritedOnly } }) => {
    if (!workspaceId || inheritedOnly) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryOptions(workspaceId, {
        type: "story",
      }),
    );
    void queryClient.prefetchQuery(overviewThreads(workspaceId));
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdPullRequestsQueryOptions(
        workspaceId,
      ),
    );
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdPenpotSourcesQueryOptions(
        workspaceId,
      ),
    );
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdRepositoriesQueryOptions(
        workspaceId,
      ),
    );
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdAgentsQueryOptions(workspaceId),
    );
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdActivityQueryOptions(workspaceId),
    );
  },
  component: WorkspacePage,
});
const membersRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/members",
  loader: ({ context: { workspaceId } }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdMembersQueryOptions(workspaceId),
    );
  },
  component: MembersPage,
});
const settingsRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/settings",
  component: WorkspaceSettingsPage,
});
const suggestionsRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/suggestions",
  component: SuggestedChangesPage,
});
const repositoriesRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/repositories",
  loader: ({ context: { workspaceId } }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdRepositoriesQueryOptions(
        workspaceId,
      ),
    );
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdGitForgeQueryOptions(workspaceId),
    );
  },
  component: RepositoriesPage,
});
const artifactsLayoutRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/artifacts",
});
const artifactsRoute = createRoute({
  getParentRoute: () => artifactsLayoutRoute,
  path: "/",
  validateSearch: documentFilters,
  loaderDeps: ({ search }) => documentQuery(search),
  loader: ({ context: { workspaceId }, deps }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryOptions(
        workspaceId,
        omitUndefined(deps),
      ),
    );
  },
  component: ArtifactsPage,
});
const codeLayoutRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/code",
});
const codeRoute = createRoute({
  getParentRoute: () => codeLayoutRoute,
  path: "/",
  validateSearch: codeSearch,
  loaderDeps: ({ search }) => codeQueryParams(search),
  loader: ({ context: { workspaceId }, deps }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdCodeQueryOptions(workspaceId, deps),
    );
  },
  component: CodePage,
});
const codeFolderRoute = createRoute({
  getParentRoute: () => codeLayoutRoute,
  path: "tree/$",
  params: {
    parse: (params) => ({
      _splat: applicationRepositoryPathSchema.parse(params._splat),
    }),
  },
  validateSearch: codeSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { workspaceId }, deps, params }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdCodeQueryOptions(
        workspaceId,
        codeQueryParams(deps, params._splat),
      ),
    );
  },
  component: CodeFolderPage,
});
const codeFileRoute = createRoute({
  getParentRoute: () => codeLayoutRoute,
  path: "blob/$",
  validateSearch: codeRevisionSearch,
  component: CodeFilePage,
});
const artifactRoute = createRoute({
  getParentRoute: () => artifactsLayoutRoute,
  path: "$",
  validateSearch: (search: Record<string, unknown>) => {
    const rev =
      typeof search.rev === "string" && search.rev
        ? search.rev
        : typeof search.revision === "string" && search.revision
          ? search.revision
          : undefined;
    return {
      ...productNavigation(search),
      ...omitUndefined({
        mergeReceiptId:
          positiveIntegerSearch(search.mergeReceiptId) || undefined,
      }),
      ...(rev ? { rev } : {}),
      ...(search.view === "validation" ? { view: "validation" as const } : {}),
    };
  },
  component: ArtifactPage,
});
const contextEvidenceRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/context-evidence",
  validateSearch: (search: Record<string, unknown>) => ({
    connectionId: String(search.connectionId ?? ""),
    path: String(search.path ?? ""),
    revision: String(search.revision ?? ""),
  }),
  component: ContextEvidencePage,
});
const designEvidenceRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/design-evidence",
  validateSearch: (search: Record<string, unknown>) => ({
    source: String(search.source ?? ""),
    snapshot: String(search.snapshot ?? ""),
    object: String(search.object ?? ""),
  }),
  component: DesignEvidencePage,
});
const newDraftRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/drafts/new",
  validateSearch: documentNavigation,
  component: NewDraftPage,
});
const newStoryRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/changes/$editId",
  validateSearch: (search: Record<string, unknown>) => ({
    ...omitUndefined({
      draftNumber: positiveIntegerSearch(search.draftNumber) || undefined,
      mergeReceiptId: positiveIntegerSearch(search.mergeReceiptId) || undefined,
    }),
    ...(typeof search.path === "string" ? { path: search.path } : {}),
    ...(typeof search.revision === "string"
      ? { revision: search.revision }
      : {}),
    ...(search.restore === true ? { restore: true } : {}),
    ...(search.newDocument === true ? { newDocument: true } : {}),
  }),
  component: NewStoryPage,
});
const draftRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/drafts/$draftNumber",
  validateSearch: productNavigation,
  beforeLoad: ({ params: { draftNumber } }) => {
    if (!/^[1-9]\d*$/.test(draftNumber)) throw notFound();
  },
  component: DraftRoutePage,
});
function workbenchThreadIdFromSession(session: {
  origin: { kind: string; taskId?: string };
}): string | null {
  if (
    session.origin.kind === "task" &&
    typeof session.origin.taskId === "string" &&
    session.origin.taskId.startsWith("workbench:")
  ) {
    const threadId = session.origin.taskId.slice("workbench:".length).trim();
    return threadId || null;
  }
  return null;
}
function parsePrSearchParam(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string" && /^[1-9]\d*$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}
function moduleSearch(search: Record<string, unknown>) {
  const pr = parsePrSearchParam(search.pr);
  const { prState } = search;
  const repositoryKind = connectedRepositoryKindSchema.safeParse(
    search.repositoryKind,
  ).data;
  const finding = idSchema.safeParse(search.finding).data;
  return {
    ...productSearch(search),
    ...(pr ? { pr } : {}),
    ...((prState === "open" ||
      prState === "closed" ||
      prState === "merged") && { prState }),
    ...(typeof search.connectionId === "string" && {
      connectionId: search.connectionId,
    }),
    ...(positiveIntegerSearch(search.sourceGeneration) && {
      sourceGeneration: positiveIntegerSearch(search.sourceGeneration),
    }),
    ...(repositoryKind && { repositoryKind }),
    ...(typeof search.prUrl === "string" ? { prUrl: search.prUrl } : {}),
    ...(finding ? { finding } : {}),
  };
}
function prefetchModuleData(
  workspaceId: string | null,
  module: "product" | "design" | "delivery",
  deps: ReturnType<typeof moduleSearch>,
) {
  if (!workspaceId) return;
  if (module === "delivery" && deps.finding) {
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdCodeReviewsFindingsFindingIdQueryOptions(
        workspaceId,
        deps.finding,
      ),
    );
    return;
  }
  const workspaces = queryClient.getQueryData(
    werkli.getGetApiWorkspacesQueryOptions().queryKey,
  );
  if (
    !workspaces
      ?.find((workspace) => workspace.id === workspaceId)
      ?.capabilities.some((capability) => capability === module)
  )
    return;
  if (module === "product") {
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryOptions(workspaceId, {
        type: "story",
        capability: "product",
        storyWork: "true",
        ...storyFilters(deps),
      }),
    );
  } else if (module === "design") {
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdPenpotQueryOptions(workspaceId),
    );
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdPenpotSourcesQueryOptions(
        workspaceId,
      ),
    );
  } else if (module === "delivery") {
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdPullRequestsQueryOptions(
        workspaceId,
        {
          delivery: "true",
          ...(deps.pr !== undefined ? { include: deps.pr } : {}),
        },
      ),
    );
  }
}

const gapsRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/gaps",
  validateSearch: gapSearch,
  beforeLoad: ({ search, params: { workspaceSlug } }) => {
    const destination = gapDestination(workspaceSlug, search);
    if (destination) throw redirect({ ...destination, replace: true });
  },
  component: GapsPage,
});
const gapDetailRoute = createRoute({
  getParentRoute: () => gapsRoute,
  path: "$gapId",
});
const gapScanHistoryRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/gaps/scans",
  component: GapScanHistoryPage,
});
const newGapScanRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/gaps/scans/new",
  component: NewGapScanPage,
});
const gapScanDetailsRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/gaps/scans/$scanId",
  component: () => (
    <GapScanDetailsPage scanId={gapScanDetailsRoute.useParams().scanId} />
  ),
});
const productModuleRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/product",
  validateSearch: moduleSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { workspaceId }, deps }) =>
    prefetchModuleData(workspaceId, "product", deps),
  component: () => <ModulePage module="product" />,
});
const designModuleRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/design",
  validateSearch: moduleSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { workspaceId }, deps }) =>
    prefetchModuleData(workspaceId, "design", deps),
  component: () => <ModulePage module="design" />,
});
const deliveryModuleRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/delivery",
  validateSearch: moduleSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { workspaceId }, deps }) =>
    prefetchModuleData(workspaceId, "delivery", deps),
  component: () => <ModulePage module="delivery" />,
});
const workbenchRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/workbench",
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search.draft === "string" && search.draft
      ? { draft: search.draft }
      : {}),
    ...(search.newThread === "1" ? { newThread: "1" as const } : {}),
    ...(typeof search.title === "string" && search.title
      ? { title: search.title }
      : {}),
  }),
  loader: ({ context: { workspaceId } }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryOptions(
        workspaceId,
      ),
    );
  },
  component: WorkbenchPage,
});
const workbenchSearchRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/workbench/search",
  validateSearch: (
    search: Record<string, unknown>,
  ): { q?: string; offset?: number } => ({
    q: workbenchSearchQuerySchema.shape.q.safeParse(search.q).data ?? "",
    offset:
      workbenchSearchQuerySchema.shape.offset.safeParse(search.offset).data ??
      0,
  }),
  component: WorkbenchSearchPage,
});
const schedulesRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/schedules",
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search.scheduleId === "string" && search.scheduleId
      ? { scheduleId: search.scheduleId }
      : {}),
    ...(typeof search.runId === "string" && search.runId
      ? { runId: search.runId }
      : {}),
    ...(search.new === true || search.new === "true" ? { new: true } : {}),
  }),
  loader: ({ context: { workspaceId } }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdSchedulesQueryOptions(workspaceId),
    );
  },
  component: SchedulesPage,
});
const workbenchThreadRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/workbench/$threadNumber",
  validateSearch: (search: Record<string, unknown>) => {
    const message = workbenchMessageLinkSchema.safeParse(
      typeof search.message === "number"
        ? String(search.message)
        : search.message,
    );
    const findingRequest = findingRequestSchema.safeParse(
      search.findingRequest,
    );
    return {
      diff: parseDiffMode(search.diff),
      ...(typeof search.draft === "string" && search.draft
        ? { draft: search.draft }
        : {}),
      ...(typeof search.findingDraft === "string" && search.findingDraft
        ? { findingDraft: search.findingDraft }
        : {}),
      ...(findingRequest.success
        ? { findingRequest: findingRequest.data }
        : {}),
      ...(message.success
        ? { message: message.data.replace(/^\d+/, (id) => String(Number(id))) }
        : {}),
    };
  },
  beforeLoad: ({ params: { threadNumber } }) => {
    if (!/^[1-9]\d*$/.test(threadNumber)) throw notFound();
  },
  loader: ({ context: { workspaceId } }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryOptions(
        workspaceId,
      ),
    );
  },
  component: WorkbenchThreadPage,
});
const agentsRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/agents",
  validateSearch: ({
    tab,
  }: Record<string, unknown>): { tab?: AgentsTab | "mcp" } =>
    tab === "mcp" || isAgentsTab(tab) ? { tab } : {},
  beforeLoad: ({ search: { tab }, params }) => {
    if (tab === "mcp") {
      throw redirect({
        to: "/$workspaceSlug/agents",
        params,
        search: { tab: "connections" },
        hash: "mcp-server",
        replace: true,
      });
    }
    return { activeTab: tab ?? "providers" };
  },
  loader: ({ context: { workspaceId } }) => {
    if (!workspaceId) return;
    void queryClient.prefetchQuery(
      werkli.getGetApiWorkspacesWorkspaceIdAgentsQueryOptions(workspaceId),
    );
  },
  component: WorkspaceAgentsPage,
});
const importRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/repositories/import",
  component: ImportPage,
});
const legacyImportRoute = createRoute({
  getParentRoute: () => workspaceLayoutRoute,
  path: "/import",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/$workspaceSlug/repositories/import",
      params,
      replace: true,
    });
  },
});
const routeTree = rootRoute.addChildren([
  createRoute({
    getParentRoute: () => rootRoute,
    path: "$",
    component: RouteNotFound,
  }),
  loginRoute,
  suggestionRoute,
  discussionRoute,
  reportRoute,
  appRoute.addChildren([
    workspacesRoute,
    accountSettingsRoute,
    adminUsersRoute,
    reportsRoute,
    adminAuthRoute,
    adminSettingsRoute,
    workspaceLayoutRoute.addChildren([
      workspaceRoute,
      productModuleRoute,
      gapsRoute.addChildren([gapDetailRoute]),
      gapScanHistoryRoute,
      newGapScanRoute,
      gapScanDetailsRoute,
      designModuleRoute,
      deliveryModuleRoute,
      membersRoute,
      settingsRoute,
      suggestionsRoute,
      repositoriesRoute,
      importRoute,
      legacyImportRoute,
      artifactsLayoutRoute.addChildren([artifactsRoute, artifactRoute]),
      codeLayoutRoute.addChildren([codeRoute, codeFolderRoute, codeFileRoute]),
      contextEvidenceRoute,
      designEvidenceRoute,
      newDraftRoute,
      newStoryRoute,
      draftRoute,
      workbenchRoute,
      workbenchSearchRoute,
      workbenchThreadRoute,
      schedulesRoute,
      agentsRoute,
    ]),
  ]),
]);

const router = createRouter({
  routeTree,
  defaultNotFoundComponent: RouteNotFound,
  defaultErrorComponent: ({ error }) =>
    error instanceof ApiError && [403, 404].includes(error.status) ? (
      <RouteNotFound />
    ) : (
      <ServerError onRetry={() => void router.invalidate()} />
    ),
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
  interface HistoryState {
    signInDestination?: string;
    productIdea?: werkli.GetApiWorkspacesWorkspaceIdGapScansScanIdQueryResult["ideas"][number];
    browserCheckDraft?: string;
    diffFromThread?: boolean;
    openPublishedStory?: boolean;
    storySubmissionId?: string;
    savedStoryNumber?: number;
    continuedAtTimeOrigin?: number;
    editorSessionId?: string;
    storyMergeReceiptId?: number;
  }
}

function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-background" />}>
      <LoginPageView onApplyTheme={(pref) => themeController.apply(pref)} />
    </Suspense>
  );
}

function AdminUsersPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AdminUsersPageView />
    </Suspense>
  );
}

function AdminAuthPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AdminAuthPageView />
    </Suspense>
  );
}

function AdminSettingsPage() {
  const {
    data: session,
    error,
    isPending,
  } = werkli.useGetApiSession(sessionOptions);
  if (isPending) return <PageSkeleton />;
  if (error instanceof ApiError && error.status === 401) {
    return <Navigate to="/login" replace />;
  }
  if (!session?.user.isAdministrator) return <Navigate to="/" replace />;

  return (
    <Suspense fallback={<PageSkeleton />}>
      <AdminSettingsPageView />
    </Suspense>
  );
}

function WorkspaceSwitcher() {
  const { workspaceSlug } = useParams({ strict: false });
  const { data: workspaces } = useQuery({
    ...workspaceListOptions,
    enabled: Boolean(workspaceSlug),
    refetchInterval: false,
  });
  const current = workspaces?.find((item) => item.slug === workspaceSlug);
  if (!current) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            className="min-w-0 shrink"
            aria-label={`Switch workspace: ${current.name}`}
            title={current.name}
          />
        }
      >
        <span className="truncate">{current.name}</span>
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-72 max-w-[calc(100vw-2rem)]">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
          {workspaces?.map((item) => (
            <DropdownMenuItem
              key={item.id}
              onSelect={() =>
                void router.navigate({
                  to: "/$workspaceSlug",
                  params: { workspaceSlug: item.slug },
                })
              }
            >
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block font-medium">{item.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {item.organizationName} /{item.slug}
                  {item.archivedAt ? " (archived)" : ""}
                </span>
              </span>
              {item.id === current.id && (
                <>
                  <CheckIcon />
                  <span className="sr-only">Current workspace</span>
                </>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void router.navigate({ to: "/" })}>
          <LayoutGridIcon />
          All workspaces
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AppLayout() {
  const { data } = werkli.useGetApiSession(sessionOptions);
  const narrow = useNarrowWorkspace();
  function openSettings(section = "profile") {
    void router.navigate({ to: "/-/settings/$section", params: { section } });
  }
  const [editorState, setEditorState] = useState<{
    open: boolean;
    theme: CustomTheme | null;
  }>({ open: false, theme: null });
  const [pendingTheme, setPendingTheme] =
    useState<UpdateThemePreference | null>(null);
  const impersonation = data?.impersonation ?? null;
  const stopImpersonation = werkli.usePostApiSessionImpersonationStop({
    mutation: {
      onSuccess: () => {
        const destination = consumeImpersonationReturnPath();
        queryClient.clear();
        window.location.assign(destination);
      },
      onError: (err) => {
        toast({
          title: "Could not stop impersonating",
          description: err.message,
          type: "error",
        });
      },
    },
  });
  const accountTheme = useAccountTheme(data?.user, {
    onOptimisticApply: setPendingTheme,
    onError: (msg) =>
      toast({ title: "Could not save theme", description: msg }),
  });
  const handleEditorPreview = useCallback(
    (preview: ThemePreviewOverride | null) => {
      themeController.setPreview(preview);
    },
    [],
  );
  const initials = (data?.user.name ?? "U")
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  useLayoutEffect(() => {
    if (data?.user.themePreference) {
      themeController.apply({
        themePreference:
          pendingTheme?.themePreference ?? data.user.themePreference,
        themeConfig:
          pendingTheme?.themeConfig ??
          data.user.themeConfig ??
          DEFAULT_THEME_CONFIG,
      });
    }
  }, [data?.user.themePreference, data?.user.themeConfig, pendingTheme]);
  function handleStopImpersonation() {
    if (!stopImpersonation.isPending) {
      stopImpersonation.mutate();
    }
  }
  return (
    <div className="min-h-dvh overflow-x-clip">
      <div className="sticky top-0 z-20">
        {data && impersonation ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning/15 px-4 py-1.5 text-xs text-foreground sm:px-6"
          >
            <div className="flex min-w-0 items-center gap-2">
              <UserCheckIcon className="size-3.5 shrink-0 text-warning" />
              <span className="truncate">
                Impersonating{" "}
                <strong className="font-semibold">{data.user.name}</strong> (
                {data.user.email})
                <span className="hidden md:inline">
                  {" "}
                  · signed in as {impersonation.impersonator.name}
                </span>
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={stopImpersonation.isPending}
              onClick={handleStopImpersonation}
            >
              {stopImpersonation.isPending
                ? "Returning..."
                : "Stop impersonating"}
            </Button>
          </div>
        ) : null}
        <header className="flex h-13 items-center gap-3 bg-sidebar/95 px-4 backdrop-blur sm:px-6">
          <Link
            to="/"
            className="flex shrink-0 items-center rounded-sm no-underline"
          >
            <HorizontalLogo />
          </Link>
          {!narrow && (
            <div className="flex min-w-0 border-s border-sidebar-border ps-3 empty:hidden">
              <WorkspaceSwitcher />
            </div>
          )}
          <div className="ms-auto flex shrink-0 items-center gap-2 text-sm">
            {data ? (
              <>
                <CommandPalette
                  narrow={narrow}
                  openSettings={openSettings}
                  isAdministrator={data.user.isAdministrator}
                  user={data.user}
                  isImpersonating={Boolean(impersonation)}
                  onStopImpersonating={handleStopImpersonation}
                />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={<Button variant="ghost" size="sm" />}
                  >
                    <span className="sr-only">Account menu</span>
                    <Avatar className="size-7">
                      <AvatarImage
                        src={data.user.avatarUrl ?? undefined}
                        alt=""
                      />
                      <AvatarFallback>{initials}</AvatarFallback>
                    </Avatar>
                    <span className="sr-only md:not-sr-only md:max-w-40 md:truncate">
                      {data.user.name}
                    </span>
                    <ChevronDownIcon />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="[&_[role=menuitem]:not([aria-disabled=true])]:cursor-pointer"
                  >
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>
                        {data.user.name}
                        <br />
                        {data.user.email}
                      </DropdownMenuLabel>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuItem onSelect={() => openSettings()}>
                        Account settings
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                    {data.user.isAdministrator ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>Admin</DropdownMenuLabel>
                          <DropdownMenuItem
                            onClick={() =>
                              void router.navigate({ to: "/admin/users" })
                            }
                          >
                            <UsersIcon />
                            Users
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() =>
                              void router.navigate({ to: "/admin/auth" })
                            }
                          >
                            <ShieldCheckIcon />
                            Authentication
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() =>
                              void router.navigate({ to: "/admin/settings" })
                            }
                          >
                            <SettingsIcon />
                            System settings
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      {impersonation ? (
                        <DropdownMenuItem
                          disabled={stopImpersonation.isPending}
                          onClick={handleStopImpersonation}
                        >
                          <UserCheckIcon />
                          Stop impersonating
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={async () => {
                          await werkli.postApiAuthLogout();
                          themeController.clearBootCache();
                          themeController.apply(
                            {
                              themePreference: "system",
                              themeConfig: DEFAULT_THEME_CONFIG,
                            },
                            { persistBootCache: false },
                          );
                          queryClient.clear();
                          window.location.assign("/login");
                        }}
                      >
                        <LogOutIcon />
                        Sign out
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : null}
          </div>
        </header>
      </div>
      {data && editorState.open ? (
        <Suspense fallback={null}>
          <ThemeEditorPanel
            initialTheme={editorState.theme}
            defaultAppearance={themeController.getResolvedAppearance()}
            existingIds={accountTheme.themeConfig.customThemes.map((t) => t.id)}
            isSaving={accountTheme.isPending}
            onPreviewChange={handleEditorPreview}
            onSave={async (theme) => {
              const saved = await accountTheme.saveCustomTheme(theme, {
                apply: true,
              });
              if (saved) {
                setEditorState({ open: false, theme: null });
              }
            }}
            onCancel={() => {
              themeController.setPreview(null);
              setEditorState({ open: false, theme: null });
            }}
          />
        </Suspense>
      ) : null}
      <SettingsContext.Provider
        value={
          data
            ? {
                user: data.user,
                isImpersonating: Boolean(impersonation),
                onPreviewTheme: setPendingTheme,
                onOpenThemeEditor: (theme) =>
                  setEditorState({ open: true, theme }),
              }
            : null
        }
      >
        <Suspense fallback={<Skeleton className="m-6 h-16" />}>
          <Outlet />
        </Suspense>
      </SettingsContext.Provider>
    </div>
  );
}

function WorkspaceCard({ workspace }: { workspace: Workspace }) {
  const archived = Boolean(workspace.archivedAt);
  return (
    <Link
      to="/$workspaceSlug"
      params={{ workspaceSlug: workspace.slug }}
      className="group flex items-center gap-3 rounded-md bg-card p-4 text-card-foreground no-underline ring-1 ring-border transition-colors hover:ring-primary/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span
        aria-hidden="true"
        className={`grid size-11 shrink-0 place-items-center rounded-md text-xl font-semibold uppercase ${archived ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary"}`}
      >
        {workspace.name
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => Array.from(part)[0])
          .join("")}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-base font-semibold wrap-anywhere group-hover:text-primary">
          {workspace.organizationName ? (
            <span className="block text-xs font-medium text-muted-foreground">
              {workspace.organizationName}
            </span>
          ) : null}
          {workspace.name}
        </div>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          /{workspace.slug}
        </p>
        <p className="mt-1 text-xs text-muted-foreground capitalize">
          {workspace.capabilities.join(", ")}
        </p>
        {archived ? (
          <p className="text-sm text-muted-foreground">Archived, read-only</p>
        ) : null}
      </div>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
    </Link>
  );
}

function slugifyWorkspaceName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function WorkspacesPage() {
  const workspaces = useQuery(workspaceListOptions);
  if (workspaces.isLoadingError)
    return <ServerError onRetry={() => void workspaces.refetch()} />;
  return <WorkspaceList workspaces={workspaces} />;
}

function WorkspaceList({
  workspaces,
}: {
  workspaces: UseQueryResult<Workspace[]>;
}) {
  useDocumentTitle("Workspaces");
  const client = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const session = werkli.useGetApiSession(sessionOptions);
  const owned = werkli.useGetApiOwnedWorkspaces({
    query: { refetchInterval: 5000 },
  });
  const deleted = owned.data?.filter((item) => item.expiresAt) ?? [];
  const recover = werkli.usePostApiWorkspacesWorkspaceIdRecover({
    mutation: {
      onSettled: async () => {
        await Promise.all([owned.refetch(), workspaces.refetch()]);
      },
    },
  });
  const organizations = werkli.useGetApiOrganizations();
  const invitations = werkli.useGetApiWorkspaceInvitations({
    query: { refetchInterval: 15000 },
  });
  const accept =
    werkli.usePostApiWorkspacesWorkspaceIdInvitationsInvitationIdAccept({
      mutation: {
        onSettled: async () => {
          await Promise.all([invitations.refetch(), workspaces.refetch()]);
        },
      },
    });
  const canCreate = organizations.data?.canCreate !== false;
  const firstUse =
    workspaces.isSuccess &&
    owned.isSuccess &&
    workspaces.data.length === 0 &&
    deleted.length === 0 &&
    invitations.data?.length === 0;
  const create = werkli.usePostApiWorkspaces({
    mutation: {
      onSuccess: async (created) => {
        await client.invalidateQueries({
          queryKey: werkli.getGetApiWorkspacesQueryKey(),
        });
        setOpen(false);
        await navigate({
          to: "/$workspaceSlug",
          params: { workspaceSlug: created.slug },
        });
      },
    },
  });
  const activeWorkspaces = (workspaces.data ?? []).filter(
    (workspace) => !workspace.archivedAt,
  );
  const archivedWorkspaces = (workspaces.data ?? []).filter((workspace) =>
    Boolean(workspace.archivedAt),
  );
  const createTrigger = canCreate && (
    <DialogTrigger aria-expanded={open} render={<Button />}>
      <PlusIcon data-icon="inline-start" />
      New workspace
    </DialogTrigger>
  );
  return (
    <main className="mx-auto max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && create.isError) create.reset();
          setOpen(next);
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-4 pb-6">
          <h1 className={displayTitle}>Workspaces</h1>
          <div className="flex flex-wrap items-center gap-2">
            <OrganizationsDialog />
            {!firstUse && createTrigger}
          </div>
        </div>
        {firstUse && (
          <Empty variant="outline">
            <EmptyHeader>
              <BrandArtwork variant="mascot" className="size-20" />
              <EmptyTitle>
                {canCreate
                  ? "Create your first workspace"
                  : "No workspaces yet"}
              </EmptyTitle>
              <EmptyDescription>
                {canCreate &&
                  "Keep your team's documents and code in one workspace. "}
                To join an existing workspace, ask its admin to invite{" "}
                {session.data?.user.email ? (
                  <span className="font-medium wrap-anywhere text-foreground">
                    {session.data.user.email}
                  </span>
                ) : (
                  "your account"
                )}
                .
              </EmptyDescription>
            </EmptyHeader>
            {createTrigger}
          </Empty>
        )}
        {canCreate && (
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-hidden bg-card sm:max-w-md">
            <WorkspaceForm key={open ? "open" : "closed"} create={create} />
          </DialogContent>
        )}
      </Dialog>
      {accept.error && <ErrorAlert message={accept.error.message} />}
      {invitations.error && (
        <div className="mb-6">
          <ErrorAlert
            title="Could not load workspace invitations"
            message="Try again to check for invitations."
            onRetry={() => void invitations.refetch()}
          />
        </div>
      )}
      {invitations.data?.length ? (
        <section aria-label="Workspace invitations" className="mb-6 grid gap-3">
          {invitations.data.map((invitation) => (
            <Card key={invitation.id}>
              <CardHeader>
                <CardTitle className="break-words">{invitation.name}</CardTitle>
                <CardDescription className="break-words">
                  {invitation.invitedBy} invited you to /{invitation.slug}.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm">
                  Direct assignment:{" "}
                  {invitation.roles
                    .map(
                      (role) =>
                        role.charAt(0).toUpperCase() +
                        role.slice(1).replaceAll("_", " "),
                    )
                    .join(", ")}
                </p>
                <Button
                  disabled={accept.isPending}
                  onClick={() =>
                    accept.mutate({
                      workspaceId: invitation.workspaceId,
                      invitationId: invitation.id,
                    })
                  }
                >
                  Accept invitation
                </Button>
              </CardContent>
            </Card>
          ))}
        </section>
      ) : null}
      {workspaces.isError ? (
        <ErrorAlert
          title="Could not load workspaces"
          message="Try again in a moment."
          onRetry={() => void workspaces.refetch()}
        />
      ) : null}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {workspaces.isPending ? (
          <>
            <Skeleton className="h-19 rounded-md" />
            <Skeleton className="h-19 rounded-md" />
          </>
        ) : null}
        {activeWorkspaces.map((workspace) => (
          <WorkspaceCard key={workspace.id} workspace={workspace} />
        ))}
      </section>
      {archivedWorkspaces.length > 0 ? (
        <section className="mt-10">
          <h2 className="mb-3 text-sm font-medium text-muted-foreground">
            Archived workspaces
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {archivedWorkspaces.map((workspace) => (
              <WorkspaceCard key={workspace.id} workspace={workspace} />
            ))}
          </div>
        </section>
      ) : null}
      {owned.isPending && (
        <p role="status" className="mt-6 text-sm text-muted-foreground">
          Checking for deleted workspaces...
        </p>
      )}
      {owned.error && (
        <div className="mt-6">
          <ErrorAlert
            title="Could not load deleted workspaces"
            message="Try again to see which workspaces you can recover."
            onRetry={() => void owned.refetch()}
          />
        </div>
      )}
      {recover.error && <ErrorAlert message={recover.error.message} />}
      {deleted.length > 0 && (
        <section className="mt-6 grid gap-3">
          <h2 className="text-sm font-medium text-muted-foreground">
            Deleted workspaces
          </h2>
          {deleted.map((item) => (
            <Card key={item.id}>
              <CardHeader>
                <CardTitle>{item.name}</CardTitle>
                <CardDescription>
                  Werkli will permanently delete /{item.slug} on{" "}
                  {new Date(item.expiresAt!).toLocaleString()}.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button
                  variant="outline"
                  aria-label={`Recover ${item.name}`}
                  disabled={recover.isPending}
                  onClick={() => recover.mutate({ workspaceId: item.id })}
                >
                  Recover workspace
                </Button>
              </CardContent>
            </Card>
          ))}
        </section>
      )}
    </main>
  );
}

type OptionalCapability = Exclude<Capability, "core">;

const DEFAULT_WORKSPACE_CAPABILITIES: OptionalCapability[] = [
  "product",
  "delivery",
];

function WorkspaceForm({
  create,
}: {
  create: ReturnType<typeof werkli.usePostApiWorkspaces<ApiError>>;
}) {
  const [name, setName] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const organizations = werkli.useGetApiOrganizations();
  const managed =
    organizations.data?.organizations.filter((org) => org.role !== "member") ??
    [];
  const [slug, setSlug] = useState("");
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [capabilities, setCapabilities] = useState<OptionalCapability[]>(
    DEFAULT_WORKSPACE_CAPABILITIES,
  );
  const toggleCapability = (capability: OptionalCapability, checked: boolean) =>
    setCapabilities((current) =>
      checked
        ? [...current, capability]
        : current.filter((item) => item !== capability),
    );
  const resetForm = () => {
    setName("");
    setSlug("");
    setSlugManuallyEdited(false);
    setCapabilities(DEFAULT_WORKSPACE_CAPABILITIES);
  };
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate({
          data: {
            name: name.trim(),
            slug: slug.trim(),
            ...(organizationId ? { organizationId } : {}),
            capabilities: ["core", ...capabilities],
          },
        });
      }}
    >
      <DialogHeader className="mb-5">
        <DialogTitle className="text-xl font-semibold tracking-tight">
          New workspace
        </DialogTitle>
        <DialogDescription>
          You can change these tools in workspace settings.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup className="-mx-1 min-h-0 gap-4 overflow-y-auto p-1">
        {managed.length ? (
          <Field>
            <FieldLabel htmlFor="workspace-owner">Workspace owner</FieldLabel>
            <NativeSelect
              id="workspace-owner"
              value={organizationId}
              onChange={(event) => setOrganizationId(event.target.value)}
            >
              <NativeSelectOption value="">
                Personal workspace
              </NativeSelectOption>
              {managed.map((org) => (
                <NativeSelectOption key={org.id} value={org.id}>
                  {org.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor="workspace-name">Name</FieldLabel>
          <Input
            id="workspace-name"
            name="name"
            value={name}
            onChange={(event) => {
              const nextName = event.target.value;
              setName(nextName);
              if (!slugManuallyEdited) {
                setSlug(slugifyWorkspaceName(nextName));
              }
            }}
            placeholder="Acme Product"
            required
            minLength={2}
            autoFocus
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="workspace-slug">Slug</FieldLabel>
          <Input
            id="workspace-slug"
            aria-describedby="workspace-slug-help"
            name="slug"
            value={slug}
            onChange={(event) => {
              const nextSlug = event.target.value;
              setSlug(nextSlug);
              setSlugManuallyEdited(nextSlug.length > 0);
            }}
            placeholder="acme-product"
            className="font-mono text-sm"
            required
            pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
          />
          <p id="workspace-slug-help" className="text-xs text-muted-foreground">
            The slug appears in the workspace URL. Use lowercase letters,
            numbers and hyphens.
          </p>
        </Field>
        <FieldSet className="gap-2">
          <FieldLegend>Capabilities</FieldLegend>
          <FieldGroup className="grid gap-3">
            <Field orientation="horizontal" data-disabled>
              <Checkbox
                id="capability-core"
                aria-describedby="core-description"
                checked
                disabled
              />
              <FieldLabel htmlFor="capability-core">Core</FieldLabel>
              <span
                id="core-description"
                className="text-end text-sm text-muted-foreground"
              >
                Documents and Workbench
              </span>
            </Field>
            {(
              [
                ["product", "Stories and gaps"],
                ["design", "Penpot designs"],
                ["delivery", "Pull requests"],
              ] as const
            ).map(([capability, description]) => (
              <Field key={capability} orientation="horizontal">
                <Checkbox
                  id={`capability-${capability}`}
                  aria-describedby={`${capability}-description`}
                  checked={capabilities.includes(capability)}
                  onCheckedChange={(checked) =>
                    toggleCapability(capability, checked === true)
                  }
                />
                <FieldLabel
                  htmlFor={`capability-${capability}`}
                  className="capitalize"
                >
                  {capability}
                </FieldLabel>
                <span
                  id={`${capability}-description`}
                  className="text-end text-sm text-muted-foreground"
                >
                  {description}
                </span>
              </Field>
            ))}
          </FieldGroup>
        </FieldSet>
        {create.isError ? <ErrorAlert message={create.error.message} /> : null}
      </FieldGroup>
      <DialogFooter className="mt-4 shrink-0 flex-row flex-wrap justify-end">
        <DialogClose
          render={<Button type="button" variant="outline" />}
          onClick={resetForm}
        >
          Cancel
        </DialogClose>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? "Creating workspace..." : "Create workspace"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function InheritedActivity({ workspaceId }: { workspaceId: string }) {
  const activity = werkli.useGetApiWorkspacesWorkspaceIdActivity(workspaceId, {
    query: { refetchInterval: 15000 },
  });
  const verbs: Record<string, string> = {
    "workspace.created": "created this workspace",
    "workspace.renamed": "renamed this workspace",
    "workspace.capabilities_changed": "updated workspace capabilities",
    "workspace.archived": "archived this workspace",
    "workspace.restored": "restored this workspace",
  };
  return (
    <section className="mt-6 max-w-xl">
      <h2 className="mb-2 font-medium">Workspace activity</h2>
      <ul className="divide-y text-sm">
        {activity.data?.slice(0, 10).map((item) =>
          verbs[item.action] ? (
            <li
              className="flex flex-wrap justify-between gap-2 py-2"
              key={item.id}
            >
              <span>
                {item.actor.name} {verbs[item.action]}
              </span>
              <time className="text-muted-foreground" dateTime={item.createdAt}>
                {new Date(item.createdAt).toLocaleDateString()}
              </time>
            </li>
          ) : null,
        )}
      </ul>
    </section>
  );
}

function WorkspacePage() {
  const { workspaceId } = useWorkspaceRoute();
  const { data: workspace } = useWorkspace(workspaceId);
  if (workspace?.inheritedOnly)
    return (
      <WorkspaceShell workspace={workspace} active="activity">
        <section className={pagePad}>
          <PageHeading description={`Owned by ${workspace.organizationName}`}>
            {workspace.name}
          </PageHeading>
          <ul aria-label="Capabilities" className="flex flex-wrap gap-2">
            {workspace.capabilities.map((capability) => (
              <li key={capability}>
                <Badge variant="secondary">{capability}</Badge>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted-foreground">
            You inherit read access as{" "}
            {workspace.organizationRole === "member"
              ? "a Member"
              : workspace.organizationRole === "admin"
                ? "an Admin"
                : "an Owner"}{" "}
            of {workspace.organizationName}. Ask a workspace administrator for a
            direct assignment to work with project content.
          </p>
          {workspace.actions.includes("members.manage") ? (
            <Link
              className="mt-4 inline-block underline"
              to="/$workspaceSlug/members"
              params={{ workspaceSlug: workspace.slug }}
            >
              Manage workspace members
            </Link>
          ) : null}
          <InheritedActivity workspaceId={workspaceId} />
        </section>
      </WorkspaceShell>
    );
  return <WorkspaceOverview key={workspaceId} workspaceId={workspaceId} />;
}

const SCHEDULE_ATTENTION_META = {
  question: {
    detail: "Scheduled run waiting on your answer",
    destructive: false,
  },
  approval: {
    detail: "Scheduled run awaiting command approval",
    destructive: false,
  },
  auto_paused: {
    detail: "Schedule auto-paused after failures",
    destructive: true,
  },
  missed: {
    detail: "Scheduled run was missed",
    destructive: true,
  },
  failed: {
    detail: "Latest scheduled run failed",
    destructive: true,
  },
} as const;

function PendingApprovalLink({
  workspaceId,
  workspaceSlug,
  threadId,
  threadNumber,
  headline,
}: {
  workspaceId: string;
  workspaceSlug: string;
  threadId: string;
  threadNumber?: number | undefined;
  headline: string;
}) {
  const detail = werkli.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId(
    workspaceId,
    threadId,
    { query: { enabled: !threadNumber, retry: false } },
  );
  const number = threadNumber ?? detail.data?.thread.number;
  const content = (
    <>
      {" "}
      <div className="min-w-0">
        <p className="truncate font-medium">{headline}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Workbench command awaiting human approval
        </p>
      </div>
      <Badge>Command approval</Badge>
    </>
  );
  const className =
    "flex items-center justify-between gap-3 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm";
  return number ? (
    <Link
      to="/$workspaceSlug/workbench/$threadNumber"
      params={{ workspaceSlug, threadNumber: String(number) }}
      className={`${className} no-underline transition-colors hover:border-primary`}
    >
      {content}
    </Link>
  ) : (
    <div className={className}>{content}</div>
  );
}

function OverviewCount({
  label,
  count,
  pending,
  unavailable,
}: {
  label: string;
  count: React.ReactNode;
  pending: boolean;
  unavailable: boolean;
}) {
  return (
    <>
      <span className="flex items-center gap-1 text-sm text-muted-foreground group-hover:text-primary">
        {label}
        <ChevronRightIcon className="size-3.5 shrink-0" />
      </span>
      <CardTitle className="text-lg font-semibold tabular-nums max-sm:shrink-0">
        {pending ? (
          <Skeleton className="h-6 w-8" />
        ) : unavailable ? (
          <span className="text-sm">Unavailable</span>
        ) : (
          count
        )}
      </CardTitle>
    </>
  );
}

function WorkspaceOverview({ workspaceId }: { workspaceId: string }) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [setupEvent, setSetupEvent] = useState<Event | null>(null);
  const { data: session } = werkli.useGetApiSession(sessionOptions);
  const retryProvisioning =
    werkli.usePostApiSystemWorkspacesWorkspaceIdProvisioningRetry();
  const workspaces = werkli.useGetApiWorkspaces();
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);

  const storiesSummary = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    { type: "story" },
    {
      query: {
        retry: false,
      },
    },
  );
  const threadsSummary = useQuery(overviewThreads(workspaceId));
  const schedulesOverview = werkli.useGetApiWorkspacesWorkspaceIdSchedules(
    workspaceId,
    {
      query: {
        refetchInterval: 30_000,
        retry: false,
      },
    },
  );
  const prsSummary = werkli.useGetApiWorkspacesWorkspaceIdPullRequests(
    workspaceId,
    undefined,
    {
      query: {
        retry: false,
      },
    },
  );
  const penpotSummary = werkli.useGetApiWorkspacesWorkspaceIdPenpotSources(
    workspaceId,
    {
      query: {
        retry: false,
      },
    },
  );
  const hasDesignCapability = Boolean(
    workspace?.capabilities.includes("design"),
  );
  const repositoriesSummary = werkli.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId,
    {
      query: {
        retry: false,
      },
    },
  );
  const agentsSummary = werkli.useGetApiWorkspacesWorkspaceIdAgents(
    workspaceId,
    {
      query: {
        retry: false,
      },
    },
  );
  const penpotConnection = werkli.useGetApiWorkspacesWorkspaceIdPenpot(
    workspaceId,
    {
      query: {
        enabled: hasDesignCapability,
        retry: false,
      },
    },
  );
  const canSetup = Boolean(workspace?.actions.includes("workspace.setup"));
  const canManageAgents = Boolean(
    workspace?.actions.some(
      (a) =>
        a === "engineering.use" ||
        a === "product.use" ||
        a === "workspace.setup",
    ),
  );
  const canProduct = Boolean(workspace?.actions.includes("product.use"));
  const createStory = useCreateStoryDraft(workspaceId);
  const canDesign = Boolean(workspace?.actions.includes("design.use"));
  const canEngineer = Boolean(workspace?.actions.includes("engineering.use"));
  const workbenchReadiness = useWorkbenchReadiness(workspaceId, canEngineer);
  const canReview = Boolean(workspace?.actions.includes("reviews.manage"));
  const canDeliver = Boolean(workspace?.actions.includes("delivery.use"));
  const canManageSchedules = Boolean(
    workspace?.actions.includes("schedules.manage"),
  );
  const canEditDrafts = canProduct || canDesign || canDeliver;

  const draftsSummary = werkli.useGetApiWorkspacesWorkspaceIdDrafts(
    workspaceId,
    undefined,
    {
      query: {
        enabled: canEditDrafts,
        retry: false,
      },
    },
  );
  const sessionsSummary = werkli.useGetApiWorkspacesWorkspaceIdAnalysisSessions(
    workspaceId,
    undefined,
    {
      query: {
        enabled: canReview || canEngineer,
        refetchInterval: 15_000,
        retry: false,
      },
    },
  );
  const activityFeed = werkli.useGetApiWorkspacesWorkspaceIdActivity(
    workspaceId,
    {
      query: {
        refetchInterval: 15_000,
        retry: false,
      },
    },
  );

  useEffect(() => {
    const source = new EventSource(
      werkli.getGetApiWorkspacesWorkspaceIdEventsUrl(workspaceId),
      { withCredentials: true },
    );
    const receive = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as Event;
      setSetupEvent((current) =>
        !current || event.id > current.id ? event : current,
      );
    };
    source.addEventListener(
      "workspace.provisioning_failed",
      receive as EventListener,
    );
    source.addEventListener(
      "workspace.provisioning_retry_requested",
      receive as EventListener,
    );
    source.addEventListener("workspace.ready", receive as EventListener);
    source.addEventListener("workspace.setup_denied", receive as EventListener);
    source.onerror = () => {
      void werkli.getApiSession().catch(() => {
        queryClient.clear();
        window.location.assign("/login");
      });
    };
    return () => source.close();
  }, [workspaceId]);

  const canRetry =
    session?.user.isAdministrator &&
    (setupEvent?.type === "workspace.provisioning_failed" ||
      (setupEvent?.type === "workspace.setup_denied" &&
        setupEvent.payload.retryable === true));

  const storyCount = storiesSummary.data?.artifacts.length ?? 0;
  const designCount = penpotSummary.data?.sources.length ?? 0;
  const staleDesigns = (penpotSummary.data?.sources ?? []).filter(
    (s) => s.status === "stale" || s.status === "failed",
  );
  const activeDrafts = (draftsSummary.data?.drafts ?? []).filter(
    isUnfinishedDraft,
  );
  const pendingApprovalSessions = (sessionsSummary.data?.sessions ?? []).filter(
    (s) => s.status === "waiting_for_approval",
  );
  const activeThreads = (threadsSummary.data ?? []).filter(
    (t) => t.status === "active",
  );
  const blockedThreads = activeThreads.filter(
    (t) =>
      !t.profileRestriction &&
      ((canEngineer && t.pendingQuestionCount > 0) ||
        ((canReview || canEngineer) && t.pendingApprovalCount > 0)),
  );
  const blockedThreadIds = new Set(blockedThreads.map((t) => t.id));
  const unblockedActiveThreads = activeThreads.filter(
    (t) => canReadTranscript(t) && !blockedThreadIds.has(t.id),
  );
  const visiblePendingApprovalSessions = pendingApprovalSessions.flatMap(
    (s) => {
      const threadId = workbenchThreadIdFromSession(s);
      const thread = threadsSummary.data?.find((item) => item.id === threadId);
      return threadId &&
        !thread?.profileRestriction &&
        !blockedThreadIds.has(threadId)
        ? [{ session: s, threadId, threadNumber: thread?.number }]
        : [];
    },
  );
  const openPrs = (prsSummary.data?.pullRequests ?? []).filter(
    (pr) => pr.state === "open",
  );
  const prsUnavailable =
    prsSummary.isError || prsSummary.data?.delivery?.unavailable;
  const noPullRequestRepository =
    prsSummary.isSuccess && prsSummary.data.repositoryFullName === null;
  const hasDeliveryCapability = Boolean(
    workspace?.capabilities.includes("delivery"),
  );
  const allSchedules = schedulesOverview.data?.schedules ?? [];
  const attentionSchedules = canManageSchedules
    ? allSchedules.filter(
        (s) =>
          s.needsAttention &&
          !s.attentionProfileRestriction &&
          !(s.attentionThreadId && blockedThreadIds.has(s.attentionThreadId)),
      )
    : [];
  const overviewSchedules = canManageSchedules
    ? allSchedules.filter(
        (s) => !s.needsAttention || s.attentionProfileRestriction,
      )
    : allSchedules;

  const hasAttentionItems =
    blockedThreads.length > 0 ||
    attentionSchedules.length > 0 ||
    (canReview && visiblePendingApprovalSessions.length > 0) ||
    (canEditDrafts && activeDrafts.length > 0) ||
    ((canDeliver || canReview) && openPrs.length > 0) ||
    (canDesign && staleDesigns.length > 0);

  const failedChecks = [
    {
      name: "threads",
      enabled: canEngineer || canReview,
      query: threadsSummary,
    },
    { name: "approvals", enabled: canReview, query: sessionsSummary },
    {
      name: "schedules",
      enabled: canManageSchedules,
      query: schedulesOverview,
    },
    { name: "drafts", enabled: canEditDrafts, query: draftsSummary },
    { name: "designs", enabled: canDesign, query: penpotSummary },
    {
      name: "pull requests",
      enabled: canDeliver || canReview,
      query: prsSummary,
    },
  ].filter(
    ({ enabled, query }) =>
      enabled && (query.isError || (query === prsSummary && prsUnavailable)),
  );

  const onboardingPending =
    Boolean(workspace) &&
    !workspace?.archivedAt &&
    (repositoriesSummary.isPending ||
      agentsSummary.isPending ||
      (hasDesignCapability && penpotConnection.isPending));
  const onboardingReady =
    Boolean(workspace) &&
    !workspace?.archivedAt &&
    repositoriesSummary.isSuccess &&
    agentsSummary.isSuccess &&
    (!hasDesignCapability || penpotConnection.isSuccess);
  const onboardingError =
    Boolean(workspace) &&
    !workspace?.archivedAt &&
    (repositoriesSummary.isError ||
      agentsSummary.isError ||
      (hasDesignCapability && penpotConnection.isError));
  const repoList = repositoriesSummary.data ?? [];
  const primaryApplication = repoList.find(
    (repo) => repo.kind === "primary_application",
  );
  const primaryRepositoryName =
    prsSummary.data?.repositoryFullName ??
    primaryApplication?.activeRepository?.fullName ??
    primaryApplication?.provider?.fullName;
  const contextReady = repoList.some(
    (repo) => repo.kind === "context" && repo.revision,
  );
  const storiesDisconnected =
    storiesSummary.error?.status === 409 &&
    repositoriesSummary.isSuccess &&
    !repoList.some((repo) => repo.kind === "context");
  const showPullRequestScope =
    hasDeliveryCapability &&
    (primaryRepositoryName || !noPullRequestRepository);
  const canImportCode = canImportWorkspaceCode(workspace);
  const canImportStories = canImportWorkspaceStories(workspace);
  const canImportAnything = canImportWorkspace(workspace);
  const importDismissKey = `werkli.importCalloutDismissed.${workspaceId}`;
  const [importCalloutDismissed, setImportCalloutDismissed] = useState(() => {
    try {
      return localStorage.getItem(importDismissKey) === "1";
    } catch {
      return false;
    }
  });
  const codePreflight =
    werkli.useGetApiWorkspacesWorkspaceIdImportsCodePreflight(workspaceId, {
      query: {
        enabled:
          canImportCode && !workspace?.archivedAt && !importCalloutDismissed,
        retry: false,
      },
    });
  const showImportCallout =
    canImportAnything &&
    !workspace?.archivedAt &&
    !importCalloutDismissed &&
    ((canImportStories && storiesSummary.isSuccess && storyCount === 0) ||
      (canImportCode && codePreflight.data?.state === "seed_only"));
  const repositoriesSynced =
    repoList.some(
      (repo) => repo.kind === "context" && repo.status === "current",
    ) &&
    repoList.some(
      (repo) =>
        repo.kind === "primary_application" &&
        repo.status === "current" &&
        repo.provider,
    );
  const hasEnabledAgent = (agentsSummary.data ?? []).some(
    (agent) => agent.enabled,
  );
  const penpotConnected =
    !hasDesignCapability || Boolean(penpotConnection.data?.connection);
  const onboardingItems = [
    {
      id: "repositories",
      label: "Set up repositories",
      description:
        repoList.length === 0
          ? "Connect a context repository for documents and a primary application repository for code."
          : "Check the context and primary application repositories in Sources. Sync any missing revisions.",
      done: repositoriesSynced,
      actionLabel: "Open Sources",
      to: "/$workspaceSlug/repositories" as const,
      canAct: canSetup,
      fallbackHint: "Ask a workspace admin to connect repositories in Sources.",
    },
    {
      id: "agents",
      label: "Configure an AI agent",
      description:
        "Enable a workspace bot or personal agent for Workbench and reviews.",
      done: hasEnabledAgent,
      actionLabel: "Configure agents",
      to: "/$workspaceSlug/agents" as const,
      canAct: canManageAgents,
      fallbackHint: "Ask a workspace admin to enable an AI agent.",
    },
    ...(hasDesignCapability
      ? [
          {
            id: "penpot",
            label: "Connect Penpot",
            description:
              "Import boards and design tokens from your Penpot workspace.",
            done: penpotConnected,
            actionLabel: "Connect Penpot",
            to: "/$workspaceSlug/repositories" as const,
            canAct: canSetup,
            fallbackHint: "Ask a workspace admin to connect Penpot in Sources.",
          },
        ]
      : []),
  ];
  const completedOnboardingCount = onboardingItems.filter(
    (item) => item.done,
  ).length;
  const showOnboardingChecklist =
    onboardingReady && completedOnboardingCount < onboardingItems.length;
  const firstSetupAction = onboardingItems.find(
    (item) => !item.done && item.canAct,
  );
  const countLink =
    "group flex justify-between gap-1 rounded-md p-2 no-underline hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring max-sm:items-center sm:flex-col";
  const checklistCoversWorkbench =
    showOnboardingChecklist &&
    (workbenchReadiness.missing === "agent"
      ? !hasEnabledAgent
      : (workbenchReadiness.missing === "application" ||
          workbenchReadiness.missing === "application-sync") &&
        !repositoriesSynced);

  return (
    <WorkspaceShell workspace={workspace} active="activity">
      <section className={`${pagePad} max-w-6xl`}>
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
          <h1 className={`${pageTitle} min-w-0 wrap-anywhere`}>
            {workspace?.name ?? "Workspace"}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            {canEditDrafts && repositoriesSummary.isSuccess && !contextReady ? (
              (!showOnboardingChecklist || repositoriesSynced) && (
                <WorkspaceSetupHint
                  workspaceId={workspaceId}
                  missing={canProduct ? "context" : "document-context"}
                />
              )
            ) : canEditDrafts && repositoriesSummary.isError ? (
              <WorkspaceSetupHint
                workspaceId={workspaceId}
                missing="check-failed"
                onRetry={() => void repositoriesSummary.refetch()}
              />
            ) : canProduct ? (
              <Button
                size="sm"
                disabled={
                  !createStory.canCreate ||
                  createStory.isPending ||
                  !contextReady
                }
                onClick={createStory.create}
              >
                {createStory.isPending ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <PlusIcon data-icon="inline-start" />
                )}
                {createStory.isPending ? "Creating..." : "New story"}
              </Button>
            ) : null}
            {canEditDrafts &&
              !workspace?.archivedAt &&
              repositoriesSummary.isSuccess &&
              repoList.some(hasDocumentSource) && (
                <Link
                  to="/$workspaceSlug/drafts/new"
                  params={{ workspaceSlug }}
                  className={buttonVariants({
                    size: "sm",
                    variant: canProduct ? "outline" : "default",
                  })}
                >
                  <PlusIcon data-icon="inline-start" />
                  New document
                </Link>
              )}
            {contextReady && canProduct && !workspace?.archivedAt && (
              <Link
                to="/$workspaceSlug/gaps"
                params={{ workspaceSlug }}
                className={buttonVariants({ size: "sm", variant: "ghost" })}
              >
                Triage gaps
              </Link>
            )}
            {canEngineer ? (
              <Link
                to="/$workspaceSlug/workbench"
                params={{ workspaceSlug }}
                className={buttonVariants({ size: "sm", variant: "outline" })}
              >
                <TerminalSquareIcon data-icon="inline-start" />
                Open Workbench
              </Link>
            ) : null}
            {canDeliver && !canEngineer ? (
              <Link
                to="/$workspaceSlug/delivery"
                params={{ workspaceSlug }}
                className={buttonVariants({ size: "sm", variant: "outline" })}
              >
                <GitPullRequestIcon data-icon="inline-start" />
                Open delivery
              </Link>
            ) : null}
          </div>
        </div>
        {canEngineer &&
        workbenchReadiness.missing &&
        !checklistCoversWorkbench &&
        !(canEditDrafts && repositoriesSummary.isError) ? (
          <div className="mb-4">
            <WorkspaceSetupHint
              workspaceId={workspaceId}
              missing={workbenchReadiness.missing}
              onRetry={workbenchReadiness.retry}
            />
          </div>
        ) : null}

        {showOnboardingChecklist && (
          <Card className="mb-5">
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b">
              <CardTitle variant="section">
                Finish setting up this workspace
              </CardTitle>
              <span className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
                <span aria-hidden className="flex gap-1">
                  {onboardingItems.map((item) => (
                    <span
                      key={item.id}
                      className={`h-1.5 w-6 rounded-full ${item.done ? "bg-success" : "bg-muted-foreground/30"}`}
                    />
                  ))}
                </span>
                {completedOnboardingCount} of {onboardingItems.length} complete
              </span>
            </CardHeader>
            <CardContent className="divide-y divide-border/70">
              {onboardingItems.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    {item.done ? (
                      <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
                    ) : (
                      <CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0">
                      <p
                        className={`text-sm font-medium ${item.done ? "text-muted-foreground line-through" : "text-foreground"}`}
                      >
                        {item.done && (
                          <span className="sr-only">Complete: </span>
                        )}
                        {item.label}
                      </p>
                      {!item.done ? (
                        <p className="mt-0.5 text-sm text-muted-foreground">
                          {item.canAct ? item.description : item.fallbackHint}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {!item.done && item.canAct ? (
                    <Link
                      to={item.to}
                      params={{ workspaceSlug }}
                      className={buttonVariants({
                        size: "sm",
                        variant:
                          item === firstSetupAction && !contextReady
                            ? "default"
                            : "outline",
                      })}
                    >
                      {item.actionLabel}
                      <ArrowRightIcon data-icon="inline-end" />
                    </Link>
                  ) : null}
                </div>
              ))}
            </CardContent>
          </Card>
        )}
        {showImportCallout ? (
          <Card data-testid="import-onboarding-callout" className="mb-6">
            <CardContent className="flex flex-wrap items-center justify-between gap-3 py-1">
              <div className="flex flex-col gap-0.5">
                <p className="text-sm font-medium text-foreground">
                  Import existing code or stories
                </p>
                <p className="text-xs text-muted-foreground">
                  Run a one-time import from an HTTPS Git repository, Jira,
                  GitHub or GitLab.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Link
                  to="/$workspaceSlug/repositories/import"
                  params={{ workspaceSlug }}
                  className={buttonVariants({
                    size: "sm",
                    variant: showOnboardingChecklist ? "outline" : "default",
                  })}
                >
                  Open import
                </Link>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setImportCalloutDismissed(true);
                    try {
                      localStorage.setItem(importDismissKey, "1");
                    } catch {}
                  }}
                >
                  Dismiss
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : null}
        <div className="grid gap-1 border-y py-1 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] lg:flex lg:[&>a]:flex-1">
          {workspace?.capabilities.includes("product") && (
            <Link
              to="/$workspaceSlug/product"
              params={{ workspaceSlug }}
              search={{}}
              className={countLink}
            >
              <OverviewCount
                label="Stories"
                count={
                  storiesDisconnected ? (
                    <span className="text-sm">Not connected</span>
                  ) : (
                    storyCount
                  )
                }
                pending={storiesSummary.isPending}
                unavailable={storiesSummary.isError && !storiesDisconnected}
              />
            </Link>
          )}

          {workspace?.capabilities.includes("design") && (
            <Link
              to="/$workspaceSlug/design"
              params={{ workspaceSlug }}
              className={countLink}
            >
              <OverviewCount
                label="Design files"
                count={designCount}
                pending={penpotSummary.isPending}
                unavailable={penpotSummary.isError}
              />
            </Link>
          )}

          <Link
            to="/$workspaceSlug/workbench"
            params={{ workspaceSlug }}
            className={countLink}
          >
            <OverviewCount
              label="Active threads"
              count={activeThreads.length}
              pending={threadsSummary.isPending}
              unavailable={threadsSummary.isError}
            />
          </Link>

          {workspace?.capabilities.includes("delivery") && (
            <Link
              to="/$workspaceSlug/delivery"
              params={{ workspaceSlug }}
              className={countLink}
              aria-describedby={
                showPullRequestScope ? "pull-request-scope" : undefined
              }
            >
              <OverviewCount
                label="Recent open pull requests"
                pending={prsSummary.isPending}
                unavailable={Boolean(prsUnavailable)}
                count={
                  noPullRequestRepository ? (
                    <span className="text-sm">Not connected</span>
                  ) : (
                    openPrs.length
                  )
                }
              />
            </Link>
          )}
        </div>
        {showPullRequestScope && (
          <p
            id="pull-request-scope"
            className="mt-2 text-xs wrap-anywhere text-muted-foreground"
          >
            The count includes open pull requests among the latest 30 pull
            requests in the primary application repository
            {primaryRepositoryName ? ` ${primaryRepositoryName}` : ""}.
          </p>
        )}

        <div className="mt-5 grid min-w-0 grid-cols-1 items-start gap-5 xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-6">
            <Card>
              <CardHeader className="border-b pb-4">
                <CardTitle variant="section">Needs your attention</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {blockedThreads.map((t) => {
                  const waitingOnDecision =
                    canEngineer && t.pendingQuestionCount > 0;
                  const waitingOnApproval =
                    (canReview || canEngineer) && t.pendingApprovalCount > 0;
                  return (
                    <Link
                      key={t.id}
                      to="/$workspaceSlug/workbench/$threadNumber"
                      params={{ workspaceSlug, threadNumber: String(t.number) }}
                      className="flex flex-col gap-2 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm no-underline transition-colors hover:border-primary"
                    >
                      <div className="min-w-0">
                        <p className="font-medium wrap-anywhere">{t.title}</p>
                        <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                          {t.branch}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {waitingOnDecision ? (
                          <Badge>Decision needed</Badge>
                        ) : null}
                        {waitingOnApproval ? (
                          <Badge
                            variant={
                              waitingOnDecision ? "secondary" : "default"
                            }
                          >
                            Command approval
                          </Badge>
                        ) : null}
                      </div>
                    </Link>
                  );
                })}
                {attentionSchedules.slice(0, 4).map((s) => {
                  const meta = s.attentionKind
                    ? SCHEDULE_ATTENTION_META[s.attentionKind]
                    : null;
                  const detailText =
                    meta?.detail ?? "Scheduled run needs attention";
                  return (
                    <Link
                      key={s.id}
                      to="/$workspaceSlug/schedules"
                      params={{ workspaceSlug }}
                      search={{ scheduleId: s.id }}
                      className="flex items-center justify-between gap-3 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm no-underline transition-colors hover:border-primary"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{s.name}</p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          {detailText} &middot; {s.cadenceSummary}
                        </p>
                      </div>
                      <Badge
                        variant={meta?.destructive ? "destructive" : "default"}
                        className="shrink-0"
                      >
                        Schedule
                      </Badge>
                    </Link>
                  );
                })}
                {attentionSchedules.length > 4 ? (
                  <Link
                    to="/$workspaceSlug/schedules"
                    params={{ workspaceSlug }}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    View all {attentionSchedules.length} schedules needing
                    attention
                  </Link>
                ) : null}
                {canReview &&
                  visiblePendingApprovalSessions
                    .slice(0, 4)
                    .map(({ session, threadId, threadNumber }) => (
                      <PendingApprovalLink
                        key={session.id}
                        workspaceId={workspaceId}
                        workspaceSlug={workspaceSlug}
                        threadId={threadId}
                        threadNumber={threadNumber}
                        headline={
                          splitInstruction(session.instruction).headline
                        }
                      />
                    ))}
                {canEditDrafts &&
                  activeDrafts.slice(0, 6).map((d) => (
                    <Link
                      key={d.id}
                      to="/$workspaceSlug/drafts/$draftNumber"
                      params={{ workspaceSlug, draftNumber: String(d.number) }}
                      search={{}}
                      className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm no-underline transition-colors hover:border-primary/50"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate font-medium">
                            {draftDisplayTitle(d)}
                          </p>
                          <Badge
                            variant="outline"
                            className="shrink-0 capitalize text-3xs"
                          >
                            {draftTypeLabel(d)}
                          </Badge>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {draftGuidance(d)}
                        </p>
                      </div>
                      <Badge
                        variant={
                          d.status === "conflicted" || d.status === "stale"
                            ? "destructive"
                            : "outline"
                        }
                        className="shrink-0 capitalize"
                      >
                        {d.artifact.type === "story" && d.status === "draft"
                          ? "Unpublished changes"
                          : d.status}
                      </Badge>
                    </Link>
                  ))}
                {(canDeliver || canReview) &&
                  openPrs.slice(0, 4).map((pr) => (
                    <div
                      key={pr.number}
                      className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm transition-colors hover:border-primary/50"
                    >
                      <div className="min-w-0">
                        {hasDeliveryCapability ? (
                          <Link
                            to="/$workspaceSlug/delivery"
                            params={{ workspaceSlug }}
                            search={deliveryPullRequestSearch({
                              ...pr,
                              connectionId: prsSummary.data?.connectionId,
                              sourceGeneration:
                                prsSummary.data?.sourceGeneration,
                            })}
                            className="block truncate font-medium text-primary hover:underline"
                          >
                            #{pr.number} {pr.title}
                          </Link>
                        ) : (
                          <a
                            href={browserForgeUrl(pr.url)}
                            target="_blank"
                            rel="noreferrer"
                            className="block truncate font-medium text-primary hover:underline"
                          >
                            #{pr.number} {pr.title}
                          </a>
                        )}
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                          <span className="truncate font-mono">
                            {pr.headRef}
                          </span>
                          {hasDeliveryCapability ? (
                            <a
                              href={browserForgeUrl(pr.url)}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 hover:text-foreground hover:underline"
                            >
                              {openInForgeLabel(prsSummary.data?.provider)}
                            </a>
                          ) : null}
                        </div>
                      </div>
                      <Badge className="shrink-0">Open PR</Badge>
                    </div>
                  ))}
                {canDesign &&
                  staleDesigns.slice(0, 3).map((src) => (
                    <Link
                      key={src.id}
                      to="/$workspaceSlug/design"
                      params={{ workspaceSlug }}
                      className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm no-underline transition-colors hover:border-primary/50"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{src.name}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          Design source needs sync
                        </p>
                      </div>
                      <Badge
                        variant={
                          src.status === "failed" ? "destructive" : "outline"
                        }
                        className="capitalize"
                      >
                        {src.status}
                      </Badge>
                    </Link>
                  ))}
                {failedChecks.map(({ name, query }) => (
                  <div
                    key={name}
                    role="alert"
                    className="flex items-center justify-between gap-2 text-sm"
                  >
                    Could not check {name}.
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={query.isFetching}
                      onClick={() => void query.refetch()}
                    >
                      Retry {name}
                    </Button>
                  </div>
                ))}
                {!hasAttentionItems &&
                (onboardingPending ||
                  (canManageSchedules && schedulesOverview.isPending) ||
                  (canReview && sessionsSummary.isPending) ||
                  (canEditDrafts && draftsSummary.isPending) ||
                  ((canEngineer || canReview) && threadsSummary.isPending) ||
                  ((canDeliver || canReview) && prsSummary.isPending) ||
                  (canDesign && penpotSummary.isPending)) ? (
                  <div className="flex flex-col gap-3">
                    <Skeleton className="h-14 w-full rounded-md" />
                    <Skeleton className="h-14 w-full rounded-md" />
                  </div>
                ) : !hasAttentionItems && !failedChecks.length ? (
                  <p className="py-4 text-sm text-muted-foreground">
                    {showOnboardingChecklist
                      ? "Complete the workspace setup checklist above to get started."
                      : onboardingError
                        ? "Could not check workspace setup status. Refresh to try again."
                        : (canDeliver || canReview) && noPullRequestRepository
                          ? "Pull requests are unavailable because the primary application repository is not connected."
                          : "You\u2019re all caught up. Nothing needs your attention right now."}
                  </p>
                ) : null}
              </CardContent>
            </Card>

            {canEngineer && unblockedActiveThreads.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle variant="section">Recent threads</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {unblockedActiveThreads.slice(0, 4).map((t) => (
                    <Link
                      key={t.id}
                      to="/$workspaceSlug/workbench/$threadNumber"
                      params={{ workspaceSlug, threadNumber: String(t.number) }}
                      className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm no-underline transition-colors hover:border-primary/50"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{t.title}</p>
                        <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                          {t.branch}
                        </p>
                      </div>
                      <Badge variant="secondary">Thread</Badge>
                    </Link>
                  ))}
                </CardContent>
              </Card>
            )}
            {overviewSchedules.length > 0 && (
              <Card>
                <CardHeader className="flex flex-row items-center justify-between border-b pb-3">
                  <div>
                    <CardTitle variant="section">Schedules</CardTitle>
                    <CardDescription>
                      {!canManageSchedules &&
                      overviewSchedules.some((s) => s.needsAttention)
                        ? `${overviewSchedules.filter((s) => s.needsAttention).length} needing attention`
                        : "Upcoming scheduled AI runs"}
                    </CardDescription>
                  </div>
                  <Link
                    to="/$workspaceSlug/schedules"
                    params={{ workspaceSlug }}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    View all
                  </Link>
                </CardHeader>
                <CardContent className="divide-y pt-2">
                  {overviewSchedules
                    .slice()
                    .sort((a, b) => {
                      if (a.needsAttention !== b.needsAttention) {
                        return a.needsAttention ? -1 : 1;
                      }
                      const aNext = a.nextRunAt
                        ? new Date(a.nextRunAt).getTime()
                        : Number.POSITIVE_INFINITY;
                      const bNext = b.nextRunAt
                        ? new Date(b.nextRunAt).getTime()
                        : Number.POSITIVE_INFINITY;
                      return aNext - bNext;
                    })
                    .slice(0, 4)
                    .map((s) => (
                      <Link
                        key={s.id}
                        to="/$workspaceSlug/schedules"
                        params={{ workspaceSlug }}
                        search={{ scheduleId: s.id }}
                        className="flex items-center justify-between gap-3 py-2.5 text-sm no-underline hover:text-primary"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium">{s.name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {s.cadenceSummary}
                          </p>
                        </div>
                        {s.needsAttention && !s.attentionProfileRestriction ? (
                          <Badge variant="outline" className="shrink-0">
                            Needs attention
                          </Badge>
                        ) : s.nextRunAt ? (
                          <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                            {new Date(s.nextRunAt).toLocaleString(undefined, {
                              month: "2-digit",
                              day: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        ) : (
                          <Badge
                            variant="outline"
                            className="shrink-0 capitalize"
                          >
                            {s.status}
                          </Badge>
                        )}
                      </Link>
                    ))}
                </CardContent>
              </Card>
            )}
          </div>

          <Card>
            <CardHeader className="border-b pb-4">
              <CardTitle variant="section">Team activity</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 wrap-anywhere">
              {activityFeed.isPending ? (
                <div className="flex flex-col gap-3">
                  <Skeleton className="h-11 w-full rounded-md" />
                  <Skeleton className="h-11 w-full rounded-md" />
                  <Skeleton className="h-11 w-full rounded-md" />
                </div>
              ) : (
                (activityFeed.data ?? []).slice(0, 12).map((item) => {
                  const initials =
                    item.actor.name
                      .split(/\s+/)
                      .map((p) => p[0])
                      .join("")
                      .slice(0, 2)
                      .toUpperCase() || "C";
                  const verbMap: Record<string, string> = {
                    "workspace.created": "created this workspace",
                    "workspace.ready": "finished repository setup",
                    "workspace.renamed": "renamed this workspace",
                    "workspace.capabilities_changed":
                      "updated workspace capabilities",
                    "workspace.archived": "archived this workspace",
                    "workspace.restored": "restored this workspace",
                    "workspace.workbench_permission_mode_changed":
                      "updated default Workbench permissions",
                    "context_draft.created": "started a draft",
                    "context_draft.published": "published a draft",
                    "story.deleted": "deleted a story",
                    "story.ai_reviewed": "ran an AI review on a story draft",
                    "story.implementation_pr_opened":
                      "opened an implementation PR",
                    "workbench.thread_started": "started coding in a worktree",
                    "workbench.thread_permission_mode_changed":
                      "changed Workbench thread permissions",
                    "analysis_session.created": "started an analysis session",
                    "pull_request.merged_in_tandem":
                      "merged a PR and updated the story",
                    "code_review.executed": "ran an AI code review",
                    "code_review.recorded": "recorded a code review",
                    "code_review.finding_decided": "updated a review finding",
                    "code_review.findings_auto_closed":
                      "auto-closed fixed review findings",
                    "command.approved": "approved a command",
                    "command.denied": "denied a command",
                    "agent_profile.created": "added an AI agent",
                    "agent_skill.created": "added an agent skill",
                    "member.added": "added a workspace member",
                    "schedule.created": "created a schedule",
                    "schedule.updated": "updated a schedule",
                    "schedule.paused": "paused a schedule",
                    "schedule.resumed": "resumed a schedule",
                    "schedule.deleted": "deleted a schedule",
                    "schedule.run_triggered": "triggered a schedule run",
                    "schedule.run_cancelled": "cancelled a schedule run",
                  };
                  const verb =
                    verbMap[item.action] ??
                    item.action.replaceAll(".", " ").replaceAll("_", " ");
                  const detail =
                    typeof item.metadata?.pullRequestNumber === "number"
                      ? `PR #${item.metadata.pullRequestNumber}`
                      : typeof item.metadata?.title === "string"
                        ? item.metadata.title
                        : typeof item.metadata?.path === "string"
                          ? item.metadata.path.split("/").pop()
                          : null;
                  return (
                    <div
                      key={item.id}
                      className="flex items-start gap-3 border-b pb-3 last:border-b-0 last:pb-0"
                    >
                      <Avatar className="mt-0.5 size-7 shrink-0">
                        {item.actor.id !== "system" ? (
                          <WorkspaceAvatarImage
                            workspaceId={workspaceId}
                            identity={item.actor.id}
                            avatarUrl={
                              session?.user.id === item.actor.id
                                ? (session.user.avatarUrl ?? null)
                                : undefined
                            }
                          />
                        ) : null}
                        <AvatarFallback
                          className={
                            item.actor.id === "system"
                              ? "bg-muted text-2xs font-medium text-muted-foreground"
                              : "bg-primary/10 text-2xs font-semibold text-primary"
                          }
                        >
                          {initials}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="leading-snug">
                          <span className="font-medium text-foreground">
                            {item.actor.name}
                          </span>{" "}
                          <span className="text-muted-foreground">{verb}</span>
                          {detail ? (
                            <span className="font-medium text-foreground">
                              {" "}
                              ({detail})
                            </span>
                          ) : null}
                        </p>
                        <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                          <RelativeTime iso={item.createdAt} />
                          {item.outcome !== "succeeded" ? (
                            <Badge
                              variant="destructive"
                              className="h-4 px-1.5 text-3xs capitalize"
                            >
                              {item.outcome}
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
              {activityFeed.isPending ? (
                <p className="text-sm text-muted-foreground">
                  Loading activity...
                </p>
              ) : null}
              {activityFeed.isError && (
                <ErrorAlert
                  title="Could not load team activity"
                  message="Try again to see recent actions."
                  onRetry={() => void activityFeed.refetch()}
                />
              )}
              {activityFeed.isSuccess &&
              (activityFeed.data?.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No workspace actions recorded yet.
                </p>
              ) : null}
              {canRetry ? (
                <div className="mt-2">
                  <Button
                    size="sm"
                    disabled={retryProvisioning.isPending}
                    onClick={() => retryProvisioning.mutate({ workspaceId })}
                  >
                    {retryProvisioning.isPending
                      ? "Retrying setup..."
                      : "Retry setup"}
                  </Button>
                  {retryProvisioning.isError ? (
                    <div className="mt-3">
                      <RequestErrorAlert error={retryProvisioning.error} />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </section>
    </WorkspaceShell>
  );
}

function activeWorkspaceTab(pathname: string): string | undefined {
  const segments = pathname.split("/").filter(Boolean);
  const section = segments[1] ?? "";
  if (!section) return "activity";
  if (section === "gaps") return section;
  if (section === "product" || section === "design" || section === "delivery")
    return section;
  if (section === "artifacts")
    return segments.length > 2 ? undefined : "artifacts";
  if (section === "context-evidence") return "artifacts";
  if (section === "changes" || section === "drafts") return undefined;
  if (section === "design-evidence") return "design";
  if (section === "code") return "code";
  if (section === "workbench") return "workbench";
  if (section === "schedules") return "schedules";
  if (section === "repositories") return "repositories";
  if (section === "agents") return "agents";
  if (section === "members") return "members";
  if (section === "suggestions") return "product";
  if (section === "settings") return section;
  return "activity";
}

const narrowWorkspace = window.matchMedia("(width < 40rem)");

function watchWorkspaceWidth(update: () => void) {
  narrowWorkspace.addEventListener("change", update);
  return () => narrowWorkspace.removeEventListener("change", update);
}

function useNarrowWorkspace() {
  return useSyncExternalStore(
    watchWorkspaceWidth,
    () => narrowWorkspace.matches,
  );
}

function WorkspaceLayout() {
  const { workspaceSlug } = workspaceLayoutRoute.useParams();
  const workspacesQuery = useQuery(workspaceListOptions);
  const workspace = workspacesQuery.data?.find(
    (item) => item.slug === workspaceSlug,
  );
  const schedulesSummary = werkli.useGetApiWorkspacesWorkspaceIdSchedules(
    workspace?.id ?? "",
    {
      query: {
        enabled: Boolean(workspace?.id && !workspace.inheritedOnly),
        refetchInterval: 30_000,
        retry: false,
      },
    },
  );
  const schedulesAttentionCount = schedulesSummary.data?.attentionCount ?? 0;
  const gaps = useGaps(workspace);
  const openCount = gaps.isError ? undefined : gaps.data?.openCount;
  const gapsLabel =
    openCount === undefined ? "Gaps" : `Gaps, ${openCount} open`;
  const { pathname, search } = useRouterState({
    select: (state) => ({
      pathname: state.location.pathname,
      search: state.location.search as Record<string, unknown>,
    }),
  });
  const routeTab = activeWorkspaceTab(pathname);
  const [editorTab, setEditorTab] = useState("artifacts");
  const active = routeTab ?? editorTab;
  const [mobileNavigationPath, setMobileNavigationPath] = useState<string>();
  const mobileNavigationOpen = mobileNavigationPath === pathname;
  const navigationSidebar = useRef<HTMLElement>(null);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const workspaceContent = useRef<HTMLElement>(null);
  const narrow = useNarrowWorkspace();
  const pointerFocus = useRef(false);
  useEffect(() => {
    if (!narrow || !mobileNavigationOpen) return;
    const markPointerFocus = () => {
      pointerFocus.current = true;
    };
    const clearPointerFocus = () => {
      pointerFocus.current = false;
    };
    const dismissOnOutsideClick = (event: MouseEvent) => {
      if (
        event.target instanceof Node &&
        !navigationSidebar.current?.contains(event.target)
      ) {
        setMobileNavigationPath(undefined);
      }
    };
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    document.addEventListener("pointerdown", markPointerFocus, options);
    document.addEventListener("pointercancel", clearPointerFocus, options);
    document.addEventListener("keydown", clearPointerFocus, options);
    document.addEventListener("click", clearPointerFocus, options);
    document.addEventListener("click", dismissOnOutsideClick, {
      signal: events.signal,
    });
    return () => {
      events.abort();
      clearPointerFocus();
    };
  }, [narrow, mobileNavigationOpen, pathname]);
  const activeLabel = (
    {
      activity: "Overview",
      product: "Stories",
      gaps: "Gaps",
      design: "Design",
      artifacts: "Documents",
      code: "Code",
      workbench: "Workbench",
      schedules: "Schedules",
      delivery: "Delivery",
      repositories: "Sources",
      agents: "Agents & skills",
      members: "Members",
      settings: "Settings",
    } as Record<string, string>
  )[active];
  const [sidebarCollapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("werkli.sidebar.collapsed") === "true";
    } catch {
      return false;
    }
  });
  const collapsed = !narrow && sidebarCollapsed;
  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("werkli.sidebar.collapsed", String(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  const navLink = (name: string) =>
    `flex shrink-0 items-center rounded-md text-sm no-underline transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
      collapsed
        ? "justify-center px-2 py-2"
        : "gap-2 px-2 py-2.5 sm:gap-2.5 sm:px-2.5 sm:py-1.5"
    } ${
      active === name
        ? "bg-primary/10 font-medium text-primary"
        : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
    }`;
  const groupLabel = collapsed
    ? "hidden sm:block my-2 border-t border-sidebar-border"
    : "col-span-full mt-2 mb-1 px-2 text-xs font-medium text-muted-foreground sm:mt-4 sm:px-2.5";
  const isFullHeightView = active === "workbench";
  const workbenchHeight = pathname
    .replace(/\/$/, "")
    .endsWith("/workbench/search")
    ? "h-[calc(100dvh-3.25rem)] overflow-hidden"
    : isFullHeightView
      ? "lg:h-[calc(100dvh-3.25rem)] lg:overflow-hidden"
      : "";
  if (!workspace && workspacesQuery.isPending) {
    return <PageSkeleton />;
  }
  if (!workspace) {
    return <RouteNotFound />;
  }
  return (
    <WorkspaceRouteContext.Provider
      value={{ workspaceId: workspace.id, workspaceSlug: workspace.slug }}
    >
      <div
        className={`grid min-h-[calc(100dvh-3.25rem)] min-w-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] bg-sidebar sm:grid-rows-1 motion-safe:transition-[grid-template-columns] motion-safe:duration-150 ${workbenchHeight} ${collapsed ? "sm:grid-cols-[3.5rem_minmax(0,1fr)]" : "sm:grid-cols-[14rem_minmax(0,1fr)]"}`}
      >
        <Button
          className="fixed -top-20 start-3 z-30 focus:top-3 sm:inset-x-0 sm:mx-auto sm:w-fit"
          onClick={() => workspaceContent.current?.focus()}
        >
          Skip to workspace content
        </Button>
        <aside
          ref={navigationSidebar}
          onBlur={(event) => {
            if (
              narrow &&
              mobileNavigationOpen &&
              !pointerFocus.current &&
              event.relatedTarget &&
              !event.currentTarget.contains(event.relatedTarget)
            ) {
              setMobileNavigationPath(undefined);
            }
          }}
          onKeyDown={(event) => {
            if (narrow && mobileNavigationOpen && event.key === "Escape") {
              setMobileNavigationPath(undefined);
              navigationToggle.current?.focus();
            }
          }}
          className={`min-w-0 border-b bg-sidebar py-2 max-sm:sticky max-sm:top-13 max-sm:z-10 sm:border-b-0 sm:py-3 ${isFullHeightView ? "lg:overflow-y-auto" : ""} ${collapsed ? "px-2" : "px-3"}`}
        >
          <div
            className={`sm:sticky sm:max-h-[calc(100dvh-4.5rem)] sm:overflow-y-auto ${isFullHeightView ? "sm:top-[4.5rem] lg:top-0" : "sm:top-[4.5rem]"}`}
          >
            <div className="flex items-center justify-between gap-1 sm:hidden">
              {narrow && <WorkspaceSwitcher />}
              <Button
                ref={navigationToggle}
                variant="outline"
                aria-label={`Workspace navigation: ${activeLabel}`}
                aria-expanded={mobileNavigationOpen}
                aria-controls="workspace-navigation"
                onClick={() =>
                  setMobileNavigationPath(
                    mobileNavigationOpen ? undefined : pathname,
                  )
                }
              >
                {activeLabel}
                <ChevronDownIcon
                  data-icon="inline-end"
                  className="motion-safe:transition-transform group-aria-expanded/button:rotate-180"
                />
              </Button>
            </div>
            <div
              className={`${mobileNavigationOpen ? "block" : "hidden"} max-sm:max-h-[calc(100dvh-7rem)] max-sm:overflow-y-auto sm:block`}
              id="workspace-navigation"
              onClick={(event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest("a")
                ) {
                  setMobileNavigationPath(undefined);
                  if (narrow) navigationToggle.current?.focus();
                }
              }}
            >
              <div
                className={`flex items-center ${collapsed ? "justify-center" : "justify-between px-2.5"}`}
              >
                {!collapsed ? (
                  <Link
                    to="/"
                    className="flex items-center gap-1.5 py-2 text-sm text-muted-foreground no-underline hover:text-foreground sm:text-xs"
                  >
                    <ArrowLeftIcon className="size-3.5" />
                    All workspaces
                  </Link>
                ) : null}
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-sm"
                  className="hidden sm:inline-flex"
                  aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  onClick={toggleCollapsed}
                >
                  {collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
                </Button>
              </div>
              <nav
                aria-label="Workspace"
                className="grid min-w-0 grid-cols-2 gap-0.5 p-0.5 sm:mt-2 sm:flex sm:flex-col"
              >
                {collapsed ? (
                  <Link
                    to="/"
                    title="All workspaces"
                    aria-label="All workspaces"
                    className={navLink("__workspaces")}
                  >
                    <ArrowLeftIcon className="size-4 shrink-0" />
                  </Link>
                ) : null}
                <Link
                  to="/$workspaceSlug"
                  params={{ workspaceSlug }}
                  title="Overview"
                  activeOptions={{ exact: true, includeSearch: false }}
                  className={navLink("activity")}
                >
                  <LayoutGridIcon className="size-4 shrink-0" />
                  {!collapsed ? "Overview" : null}
                </Link>
                {(() => {
                  const hasProduct = Boolean(
                    workspace.capabilities.includes("product"),
                  );
                  const hasDesign = Boolean(
                    workspace.capabilities.includes("design"),
                  );
                  const hasDelivery = Boolean(
                    workspace.capabilities.includes("delivery"),
                  );
                  const canManageSources = Boolean(
                    workspace.actions.includes("workspace.setup"),
                  );
                  const canImport = canImportWorkspace(workspace);
                  const canManageAgents = Boolean(
                    workspace.actions.some(
                      (a) =>
                        a === "engineering.use" ||
                        a === "product.use" ||
                        a === "workspace.setup",
                    ),
                  );
                  const canManageMembers = Boolean(
                    workspace.actions.includes("members.manage"),
                  );
                  const hasWorkspaceSettings =
                    canManageSources ||
                    canImport ||
                    canManageAgents ||
                    canManageMembers;
                  return (
                    <>
                      {!workspace.inheritedOnly ? (
                        <>
                          {collapsed ? (
                            <div className={groupLabel} aria-hidden />
                          ) : (
                            <p className={groupLabel}>Define</p>
                          )}
                          {hasProduct ? (
                            <Link
                              to="/$workspaceSlug/product"
                              params={{ workspaceSlug }}
                              search={
                                active === "product"
                                  ? productSearch(search)
                                  : {}
                              }
                              title="Stories"
                              aria-current={
                                active === "product" ? "location" : undefined
                              }
                              className={navLink("product")}
                            >
                              <BookOpenIcon className="size-4 shrink-0" />
                              {!collapsed ? "Stories" : null}
                            </Link>
                          ) : null}
                          {hasDesign ? (
                            <Link
                              to="/$workspaceSlug/design"
                              params={{ workspaceSlug }}
                              title="Design"
                              className={navLink("design")}
                            >
                              <PenToolIcon className="size-4 shrink-0" />
                              {!collapsed ? "Design" : null}
                            </Link>
                          ) : null}
                          <Link
                            to="/$workspaceSlug/artifacts"
                            params={{ workspaceSlug }}
                            search={{
                              q: "",
                              type: [],
                              status: [],
                              owner: [],
                              capability: [],
                            }}
                            title="Documents"
                            aria-current={
                              active === "artifacts" ? "location" : undefined
                            }
                            className={navLink("artifacts")}
                          >
                            <FileTextIcon className="size-4 shrink-0" />
                            {!collapsed ? "Documents" : null}
                          </Link>
                          {hasProduct ? (
                            <Link
                              to="/$workspaceSlug/gaps"
                              params={{ workspaceSlug }}
                              title={gapsLabel}
                              aria-label={gapsLabel}
                              className={navLink("gaps")}
                            >
                              <ScanSearchIcon className="size-4 shrink-0" />
                              {!collapsed && "Gaps"}
                              {!collapsed && openCount !== undefined && (
                                <span className="ms-auto rounded-full bg-muted px-2 text-xs tabular-nums">
                                  {openCount} open
                                </span>
                              )}
                            </Link>
                          ) : null}

                          {collapsed ? (
                            <div className={groupLabel} aria-hidden />
                          ) : (
                            <p className={groupLabel}>Build</p>
                          )}
                          <Link
                            to="/$workspaceSlug/code"
                            params={{ workspaceSlug }}
                            search={{ q: "" }}
                            title="Code"
                            className={navLink("code")}
                          >
                            <Code2Icon className="size-4 shrink-0" />
                            {!collapsed ? "Code" : null}
                          </Link>
                          <Link
                            to="/$workspaceSlug/workbench"
                            params={{ workspaceSlug }}
                            title="Workbench"
                            className={navLink("workbench")}
                          >
                            <TerminalSquareIcon className="size-4 shrink-0" />
                            {!collapsed ? "Workbench" : null}
                          </Link>
                          <Link
                            to="/$workspaceSlug/schedules"
                            params={{ workspaceSlug }}
                            title="Schedules"
                            className={navLink("schedules")}
                          >
                            <CalendarClockIcon className="size-4 shrink-0" />
                            {!collapsed ? (
                              <span className="flex flex-1 items-center justify-between gap-2">
                                <span>Schedules</span>
                                {schedulesAttentionCount > 0 ? (
                                  <span
                                    aria-label={`${schedulesAttentionCount} schedules need attention`}
                                    className="rounded-full bg-warning/15 px-1.5 py-0.5 font-mono text-3xs font-medium text-warning"
                                  >
                                    {schedulesAttentionCount}
                                  </span>
                                ) : null}
                              </span>
                            ) : null}
                          </Link>
                          {hasDelivery ? (
                            <Link
                              to="/$workspaceSlug/delivery"
                              params={{ workspaceSlug }}
                              title="Delivery"
                              className={navLink("delivery")}
                            >
                              <GitPullRequestIcon className="size-4 shrink-0" />
                              {!collapsed ? "Delivery" : null}
                            </Link>
                          ) : null}
                        </>
                      ) : null}
                      {hasWorkspaceSettings ? (
                        <>
                          {collapsed ? (
                            <div className={groupLabel} aria-hidden />
                          ) : (
                            <p className={groupLabel}>Workspace</p>
                          )}
                          {!workspace.inheritedOnly &&
                          (canManageSources || canImport) ? (
                            <Link
                              to={
                                canManageSources
                                  ? "/$workspaceSlug/repositories"
                                  : "/$workspaceSlug/repositories/import"
                              }
                              params={{ workspaceSlug }}
                              title="Sources"
                              className={navLink("repositories")}
                            >
                              <PlugIcon className="size-4 shrink-0" />
                              {!collapsed ? "Sources" : null}
                            </Link>
                          ) : null}
                          {!workspace.inheritedOnly && canManageAgents ? (
                            <Link
                              to="/$workspaceSlug/agents"
                              params={{ workspaceSlug }}
                              title="Agents & skills"
                              className={navLink("agents")}
                            >
                              <BotIcon className="size-4 shrink-0" />
                              {!collapsed ? "Agents & skills" : null}
                            </Link>
                          ) : null}
                          {canManageMembers ? (
                            <Link
                              to="/$workspaceSlug/members"
                              params={{ workspaceSlug }}
                              title="Members"
                              className={navLink("members")}
                            >
                              <UsersIcon className="size-4 shrink-0" />
                              {!collapsed ? "Members" : null}
                            </Link>
                          ) : null}
                          {canManageSources ? (
                            <Link
                              to="/$workspaceSlug/settings"
                              params={{ workspaceSlug }}
                              title="Settings"
                              className={navLink("settings")}
                            >
                              <SettingsIcon className="size-4 shrink-0" />
                              {!collapsed ? "Settings" : null}
                            </Link>
                          ) : null}
                        </>
                      ) : null}
                    </>
                  );
                })()}
              </nav>
            </div>
          </div>
        </aside>
        <main
          ref={workspaceContent}
          aria-label={activeLabel}
          tabIndex={-1}
          className="flex min-h-0 min-w-0 scroll-mt-28 flex-col focus-visible:-outline-offset-2 sm:scroll-mt-14 sm:pe-1 sm:pb-1"
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background sm:rounded-lg sm:border sm:border-border/70">
            {workspace.archivedAt ? (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/60 px-5 py-2.5 text-xs text-muted-foreground sm:px-8"
              >
                <span className="flex items-center gap-2 font-medium text-foreground">
                  <ArchiveIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  This workspace is archived and read-only.
                </span>
                {workspace.actions.includes("workspace.setup") &&
                active !== "settings" ? (
                  <Link
                    to="/$workspaceSlug/settings"
                    params={{ workspaceSlug }}
                    className="font-medium text-primary underline underline-offset-4"
                  >
                    Restore in Settings
                  </Link>
                ) : null}
              </div>
            ) : null}
            <Suspense fallback={<PageSkeleton />}>
              <WorkspaceTabContext.Provider
                value={routeTab ? null : setEditorTab}
              >
                <Outlet />
              </WorkspaceTabContext.Provider>
            </Suspense>
          </div>
        </main>
      </div>
    </WorkspaceRouteContext.Provider>
  );
}

const analysisStatusVariant = (status: AnalysisSession["status"]) =>
  status === "failed"
    ? ("destructive" as const)
    : status === "completed"
      ? ("default" as const)
      : ("outline" as const);
const analysisStatusLabel = (status: AnalysisSession["status"]) =>
  status[0]!.toUpperCase() + status.slice(1).replaceAll("_", " ");

function useWorkbenchThreadSelect(workspaceSlug: string) {
  const navigate = useNavigate();
  return useCallback<SelectWorkbenchThread>(
    (next, opts) => {
      if (next) {
        if (!next.number) return;
        void navigate({
          ...opts,
          to: "/$workspaceSlug/workbench/$threadNumber",
          params: {
            workspaceSlug,
            threadNumber: String(next.number),
          },
        });
        return;
      }
      void navigate({
        ...opts,
        to: "/$workspaceSlug/workbench",
        params: { workspaceSlug },
        search: {},
      });
    },
    [navigate, workspaceSlug],
  );
}

function WorkbenchPage() {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { draft, title, newThread } = workbenchRoute.useSearch();
  const navigate = useNavigate();
  const { data: workspace } = useWorkspace(workspaceId);
  const handleSelect = useWorkbenchThreadSelect(workspaceSlug);
  const handleClearDraftAndMessage = useCallback(() => {
    void navigate({
      to: "/$workspaceSlug/workbench",
      params: { workspaceSlug },
      search: {},
      replace: true,
    });
  }, [navigate, workspaceSlug]);
  return (
    <WorkspaceShell workspace={workspace} active="workbench">
      <AgentWorkbenchView
        workspace={workspace}
        workspaceId={workspaceId}
        search={{ draft, title, newThread }}
        onSelect={handleSelect}
        onClearDraftAndMessage={handleClearDraftAndMessage}
      />
    </WorkspaceShell>
  );
}

function WorkbenchThreadPage() {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const checkDraft = useLocation({
    select: (location) => location.state.browserCheckDraft,
  });
  const { threadNumber } = workbenchThreadRoute.useParams();
  const { draft, findingDraft, findingRequest, message, diff } =
    workbenchThreadRoute.useSearch();
  const navigate = useNavigate();
  const { data: workspace } = useWorkspace(workspaceId);
  const handleSelect = useWorkbenchThreadSelect(workspaceSlug);
  const handleClearDraftAndMessage = useCallback(() => {
    const to = "/$workspaceSlug/workbench/$threadNumber";
    const params = { workspaceSlug, threadNumber };
    if (!router.matchRoute({ to, params })) return;
    void navigate({
      to,
      params,
      ...latestThreadNavigation,
    });
  }, [navigate, workspaceSlug, threadNumber]);
  return (
    <WorkspaceShell workspace={workspace} active="workbench">
      <AgentWorkbenchView
        key={threadNumber}
        workspace={workspace}
        workspaceId={workspaceId}
        search={{
          thread: threadNumber,
          diff,
          draft: checkDraft ?? draft,
          findingDraft,
          findingRequest,
          message,
        }}
        onSelect={handleSelect}
        onClearDraftAndMessage={handleClearDraftAndMessage}
      />
    </WorkspaceShell>
  );
}

function WorkbenchSearchPage() {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { data: workspace } = useWorkspace(workspaceId);
  const { q, offset } = workbenchSearchRoute.useSearch();
  return (
    <WorkspaceShell workspace={workspace} active="workbench">
      <WorkbenchSearchView
        workspaceId={workspaceId}
        workspaceSlug={workspaceSlug}
        q={q ?? ""}
        offset={offset ?? 0}
      />
    </WorkspaceShell>
  );
}

function SchedulesPage() {
  const { workspaceId } = useWorkspaceRoute();
  const search = schedulesRoute.useSearch();
  const { data: workspace } = useWorkspace(workspaceId);
  const canManage = Boolean(workspace?.actions.includes("schedules.manage"));
  return (
    <WorkspaceShell workspace={workspace} active="schedules">
      <section className={`${pagePad} max-w-6xl`}>
        <SchedulesView
          key={search.scheduleId}
          workspaceId={workspaceId}
          canManage={canManage}
          initialScheduleId={search.scheduleId}
          runId={search.runId}
          openNewOnMount={Boolean(search.new)}
        />
      </section>
    </WorkspaceShell>
  );
}

function WorkspaceAgentsPage() {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { data: workspace } = useWorkspace(workspaceId);
  const { activeTab } = agentsRoute.useRouteContext();
  const navigate = useNavigate();
  return (
    <WorkspaceShell workspace={workspace} active="agents">
      <WorkspaceAgentsView
        workspace={workspace}
        workspaceId={workspaceId}
        activeTab={activeTab}
        onTabChange={(nextTab) => {
          void navigate({
            to: "/$workspaceSlug/agents",
            params: { workspaceSlug },
            search: nextTab === "providers" ? {} : { tab: nextTab },
            replace: true,
          });
        }}
      />
    </WorkspaceShell>
  );
}

function RepositoriesPage() {
  const { workspaceId } = useWorkspaceRoute();
  return <RepositoriesPageView workspaceId={workspaceId} />;
}

function ImportPage() {
  const { workspaceId } = useWorkspaceRoute();
  const workspaces = useAuthoringWorkspace(workspaceId);
  const workspace = workspaces.data;
  if (!workspace) return null;
  return (
    <Suspense
      fallback={
        <div className="p-6 text-sm text-muted-foreground">Loading import…</div>
      }
    >
      <ImportPageView
        key={workspace.id}
        workspace={workspace}
        workspaceCheckFailed={workspaces.isError}
        refreshWorkspace={() => workspaces.refetch()}
      />
    </Suspense>
  );
}

function WorkspaceSettingsPage() {
  const { workspaceId } = useWorkspaceRoute();
  return (
    <WorkspaceSettingsPageView key={workspaceId} workspaceId={workspaceId} />
  );
}

function SuggestedChangesPage() {
  const { workspaceId } = useWorkspaceRoute();
  const query = useAuthoringWorkspace(workspaceId);
  const workspace = query.data;
  if (query.isPending) return null;
  if (
    query.isError ||
    !workspace ||
    workspace.archivedAt ||
    !workspace.capabilities.includes("product") ||
    !workspace.actions.includes("product.use")
  )
    return <RouteNotFound />;
  return <SuggestedChangesPageView workspaceId={workspaceId} />;
}

function CodePage() {
  const { workspaceId } = useWorkspaceRoute();
  const search = codeRoute.useSearch();
  return <CodePageView workspaceId={workspaceId} search={search} />;
}

function CodeFolderPage() {
  const { workspaceId } = useWorkspaceRoute();
  const { _splat: directory } = codeFolderRoute.useParams();
  const search = codeFolderRoute.useSearch();
  return (
    <CodePageView
      workspaceId={workspaceId}
      directory={directory}
      search={search}
    />
  );
}

function CodeFilePage() {
  const { workspaceId } = useWorkspaceRoute();
  const { _splat } = codeFileRoute.useParams();
  const search = codeFileRoute.useSearch();
  const path =
    applicationRepositoryPathSchema.safeParse(_splat ?? "").data ?? "";
  return (
    <CodeFilePageView workspaceId={workspaceId} path={path} search={search} />
  );
}

function ArtifactsPage() {
  const { workspaceId } = useWorkspaceRoute();
  const search = artifactsRoute.useSearch();
  return <DocumentsPageView workspaceId={workspaceId} search={search} />;
}

function EvidenceBackLink({
  to,
  label,
}: {
  to: "/$workspaceSlug/design" | "/$workspaceSlug/artifacts";
  label: string;
}) {
  const { workspaceSlug } = useWorkspaceRoute();
  return (
    <Link
      to={to}
      params={{ workspaceSlug }}
      className="inline-flex w-fit items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeftIcon className="size-3.5" />
      {label}
    </Link>
  );
}

function EvidenceField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 font-mono text-xs break-all text-foreground">
        {children}
      </dd>
    </div>
  );
}

function DesignEvidencePage() {
  const { workspaceId } = useWorkspaceRoute();
  const search = designEvidenceRoute.useSearch();
  const { data: workspace } = useWorkspace(workspaceId);
  const history =
    werkli.useGetApiWorkspacesWorkspaceIdPenpotSourcesSourceIdSnapshots(
      workspaceId,
      search.source,
    );
  const snapshot = history.data?.snapshots.find(
    (item) => item.id === search.snapshot,
  );
  const object = snapshot?.objects.find((item) => item.id === search.object);
  return (
    <WorkspaceShell
      workspace={workspace}
      active="design"
      title="Pinned design evidence"
    >
      <section
        className={`${pagePad} flex max-w-5xl flex-col gap-6`}
        aria-label="Pinned design evidence"
      >
        <div className="flex flex-col gap-3">
          <EvidenceBackLink to="/$workspaceSlug/design" label="Design" />
          <PageHeading description="The exact Penpot snapshot an agent or review cited.">
            Pinned design evidence
          </PageHeading>
        </div>
        {history.isPending ? (
          <Skeleton
            role="status"
            aria-label="Loading evidence"
            className="h-40 w-full rounded-xl"
          />
        ) : history.isError ? (
          <RequestErrorAlert
            title="Could not load design evidence"
            error={history.error}
          />
        ) : !snapshot ? (
          <Alert>
            <AlertTitle>The cited snapshot is unavailable.</AlertTitle>
            <AlertDescription>
              It may have been pruned, or the source was removed.
            </AlertDescription>
          </Alert>
        ) : (
          <Card>
            <CardHeader divided>
              <CardTitle variant="subsection">
                {object ? `${object.kind} “${object.name}”` : "Object"}
              </CardTitle>
              <CardDescription>
                {object
                  ? `Page ${object.pageId ?? "not recorded"}`
                  : "Object absent from this snapshot."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <EvidenceField label="Object">{search.object}</EvidenceField>
                <EvidenceField label="Snapshot">{snapshot.id}</EvidenceField>
                <EvidenceField label="Source">{search.source}</EvidenceField>
                <EvidenceField label="Revision">
                  {snapshot.sourceRevision}
                </EvidenceField>
              </dl>
            </CardContent>
          </Card>
        )}
      </section>
    </WorkspaceShell>
  );
}

function ContextEvidencePage() {
  const { workspaceId } = useWorkspaceRoute();
  const search = contextEvidenceRoute.useSearch();
  const { data: workspace } = useWorkspace(workspaceId);
  const detail = werkli.useGetApiWorkspacesWorkspaceIdContextEvidence(
    workspaceId,
    search,
  );
  return (
    <WorkspaceShell
      workspace={workspace}
      active="artifacts"
      title="Pinned context evidence"
    >
      <section
        className={`${pagePad} flex max-w-5xl flex-col gap-6`}
        aria-label="Pinned context evidence"
      >
        <div className="flex flex-col gap-3">
          <EvidenceBackLink
            to="/$workspaceSlug/artifacts"
            label="All documents"
          />
          <PageHeading
            description={
              <code className="font-mono text-xs break-all">
                {search.path} @ {search.revision}
              </code>
            }
          >
            Pinned context evidence
          </PageHeading>
        </div>
        {detail.isPending ? (
          <Skeleton
            role="status"
            aria-label="Loading evidence"
            className="h-64 w-full rounded-xl"
          />
        ) : detail.isError ? (
          <RequestErrorAlert
            title="Could not load context evidence"
            error={detail.error}
          />
        ) : detail.data.artifact ? (
          <>
            <Card>
              <CardHeader divided>
                <CardTitle variant="subsection">
                  <h2>Recorded Markdown</h2>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <MarkdownPreview
                  className={markdownBody}
                  markdown={detail.data.artifact.markdown}
                  showSource
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader divided>
                <CardTitle variant="subsection">
                  <h2>Recorded properties and relationships</h2>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <pre className="font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
                  {JSON.stringify(detail.data.artifact.properties, null, 2)}
                </pre>
              </CardContent>
            </Card>
          </>
        ) : (
          <Alert>
            <AlertTitle>
              No visible artifact at this path in the cited revision.
            </AlertTitle>
            <AlertDescription>
              It may have been moved or deleted in that commit.
            </AlertDescription>
          </Alert>
        )}
      </section>
    </WorkspaceShell>
  );
}

const mergeOutcomes = {
  "open-work": "Other implementation work is still open.",
  unverified: "Werkli could not verify completion for this Story revision.",
  "requires-review": "The delivery update needs review.",
  "write-failed": "Werkli could not confirm the delivery update.",
};

function canManageDelivery(workspace: ReturnType<typeof useWorkspace>["data"]) {
  return Boolean(
    !workspace?.archivedAt &&
    workspace?.capabilities.includes("product") &&
    (workspace.actions.includes("product.use") ||
      workspace.actions.includes("engineering.use")),
  );
}

function ReviewedDeliveryUndo({
  until,
  onUndo,
}: {
  until: string;
  onUndo: () => void;
}) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setExpired(true),
      Math.max(0, Date.parse(until) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [until]);
  return expired ? null : (
    <Button size="sm" variant="outline" onClick={onUndo}>
      Undo delivery change
    </Button>
  );
}

function currentUndoWorkspace(workspaceId: string) {
  return router.state.matches.some(
    (match) =>
      "workspaceId" in match.context &&
      match.context.workspaceId === workspaceId,
  );
}
function canUndo(workspaceId: string) {
  if (currentUndoWorkspace(workspaceId)) return true;
  toast.error("Open the original workspace to undo this change.");
  return false;
}

function DeliveryUndoProvider({ children }: { children: React.ReactNode }) {
  const [notices] = useState<DeliveryNotices>(() => new Map());
  const [request, setRequest] = useState<DeliveryUndoConfirmation | null>(null);
  useEffect(
    () =>
      router.subscribe("onResolved", () => {
        setRequest((current) =>
          current && !currentUndoWorkspace(current.workspaceId)
            ? null
            : current,
        );
      }),
    [],
  );
  return (
    <DeliveryUndoContext.Provider
      value={{ canUndo, prompt: setRequest, notices }}
    >
      {children}
      <ConfirmDialog
        open={!!request}
        onOpenChange={(open) => {
          if (!open) setRequest(null);
        }}
        title={
          request?.retry
            ? "Could not undo delivery change"
            : "Mark this Story as Done?"
        }
        description={request?.description}
        confirmLabel={request?.retry ? "Retry" : "Mark Done anyway"}
        variant="default"
        onConfirm={() => {
          setRequest(null);
          if (request && canUndo(request.workspaceId)) request.confirm();
        }}
      />
    </DeliveryUndoContext.Provider>
  );
}

function StoryDelivery({
  workspaceId,
  board = false,
  detail,
  editable,
  refresh,
}: {
  workspaceId: string;
  detail: GetApiWorkspacesWorkspaceIdArtifact200;
  board?: boolean;
  editable: boolean;
  refresh: () => void;
}) {
  const { status, assignees, uncertain, scopeChanged, canRetry } =
    detail.delivery!;
  const review = detail.deliveryReview;
  const cleanup = detail.deliveryCleanup;
  const { list, loadingMembers } = useWorkspaceMembersDirectory(workspaceId);
  const { invalidate, latestDelivery } = useDeliveryCache(workspaceId);
  const path = detail.artifact.path;
  const workspace = useAuthoringWorkspace(workspaceId);
  const retryReview = werkli.usePostApiWorkspacesWorkspaceIdStoriesRetryReview({
    mutation: {
      onSettled: refresh,
      onError: (error) => toast.error(error.message),
    },
  });
  const confirmation = useDeliveryUndo(workspaceId);
  const noticeId = `delivery-${workspaceId}-${path}`;
  useEffect(() => {
    if (
      detail.reviewedPlacement &&
      detail.sourceStatus === "current" &&
      detail.indexStatus === "current" &&
      !detail.deliveryReview
    )
      confirmation.observe(noticeId, detail.reviewedPlacement);
  }, [confirmation, noticeId, detail]);
  const undo = werkli.usePostApiWorkspacesWorkspaceIdStoriesDelivery({
    mutation: {
      onSettled: () => invalidate(path),
      onSuccess: ({ reviewUrl }) => {
        toast({
          title: reviewUrl
            ? "Undo submitted for review"
            : "Delivery change undone",
        });
      },
      onError: (error, variables) => {
        if (
          confirmation.prompt(
            error,
            variables,
            detail.artifact.title ?? "This Story",
            undo.mutate,
          )
        )
          return;
        if (error.status === 409) void showConflict();
        else toast.error(error.message);
      },
    },
  });
  async function showConflict() {
    const latest = await latestDelivery(path);
    const current = latest?.delivery;
    const event = latest?.deliveryHistory?.[0];
    toast({
      type: "error",
      title: "Delivery change declined",
      description:
        current &&
        latest.indexStatus === "current" &&
        latest.sourceStatus === "current"
          ? `${event ? `Last change by ${event.actor ?? "Git"}. ` : ""}${deliveryLabels[current.status]}. ${current.assignees.join(", ") || "Unassigned"}.`
          : "Refresh the Story to check the latest change.",
    });
  }
  const [editingRevision, setEditingRevision] = useState(
    detail.indexedRevision,
  );
  const [selection, setSelection] = useState<string[] | null>(null);
  const changed =
    selection &&
    (selection.length !== assignees.length ||
      selection.some((handle) => !assignees.includes(handle)));
  const update = werkli.usePostApiWorkspacesWorkspaceIdStoriesDelivery({
    mutation: {
      onSuccess: ({ revision, reviewUrl, placementVersion }, { data }) => {
        setSelection(null);
        refresh();
        if (
          reviewUrl ||
          data.action === "reconcile" ||
          revision === data.baseRevision
        )
          return;
        const offer = (baseRevision: string, until?: string) => {
          const notice = toast({
            id: noticeId,
            title:
              data.action === "assign"
                ? "Assignees updated"
                : "Delivery status updated",
            description: detail.artifact.title,
            duration: until
              ? Math.min(12000, Math.max(1, Date.parse(until) - Date.now()))
              : 12000,
            action: {
              label: "Undo",
              onAction: () => {
                toast.dismiss(notice);
                if (until && Date.parse(until) <= Date.now()) return;
                if (!confirmation.canUndo()) return;
                undo.mutate({
                  workspaceId,
                  data: {
                    path,
                    baseRevision,
                    action: "undo",
                    ...(placementVersion && {
                      placement: { version: placementVersion },
                    }),
                  },
                });
              },
            },
          });
        };
        if (placementVersion) {
          confirmation.waitForPlacement(placementVersion, (receipt) =>
            offer(receipt.revision, receipt.until),
          );
        } else offer(revision);
      },
      onError: (error) => {
        if (error.code === "delivery_conflict" || error.code === "stale_base")
          void showConflict();
      },
    },
  });
  const stale =
    detail.sourceStatus !== "current" || detail.indexStatus !== "current";
  const waiting =
    update.data &&
    !update.data.reviewUrl &&
    update.data.revision !== detail.indexedRevision &&
    update.variables.data.baseRevision === detail.indexedRevision;
  const disabled =
    stale ||
    uncertain ||
    update.isPending ||
    !!waiting ||
    update.isError ||
    (!!review && review.state !== "closed" && review.state !== "rejected");
  function change(
    action: PostApiWorkspacesWorkspaceIdStoriesDeliveryBodyAction,
    confirmOpenWork = false,
  ) {
    if (confirmOpenWork) {
      const original = update.variables!;
      update.mutate({
        ...original,
        data: { ...original.data, confirmOpenWork: true },
      });
      return;
    }
    const target =
      action === "start" || action === "reopen" ? "in-progress" : action;
    update.mutate({
      workspaceId,
      data: {
        path: detail.artifact.path,
        baseRevision: selection ? editingRevision : detail.indexedRevision,
        ...(detail.priorityVersion &&
          target !== status &&
          action !== "assign" &&
          action !== "reconcile" && {
            placement: { version: detail.priorityVersion },
          }),
        ...(board && (action === "in-progress" || action === "reopen")
          ? boardTransition(status, "in-progress")
          : { action }),
        ...(action === "assign" && selection && { assignees: selection }),
        confirmOpenWork,
      },
    });
  }
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">Delivery status</span>
        {editable ? (
          <NativeSelect
            aria-label="Delivery status"
            size="sm"
            disabled={disabled || !!selection}
            value={status}
            onChange={(event) =>
              change(event.currentTarget.value as keyof typeof deliveryLabels)
            }
          >
            {Object.entries(deliveryLabels).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : (
          <Badge variant="secondary">{deliveryLabels[status]}</Badge>
        )}
      </div>
      {editable &&
        detail.reviewedUndoUntil &&
        !disabled &&
        !selection &&
        !undo.isPending &&
        !review && (
          <ReviewedDeliveryUndo
            key={detail.reviewedUndoUntil}
            until={detail.reviewedUndoUntil}
            onUndo={() =>
              undo.mutate({
                workspaceId,
                data: {
                  path,
                  baseRevision:
                    detail.reviewedUndoRevision ?? detail.indexedRevision,
                  ...(detail.reviewedUndoPlacementVersion && {
                    placement: { version: detail.reviewedUndoPlacementVersion },
                  }),
                  action: "undo",
                },
              })
            }
          />
        )}
      {scopeChanged && (
        <p role="status">
          {status === "done"
            ? "The specification changed after completion. Confirm whether the Story is still Done."
            : "The specification changed during implementation. Check the new scope before completing the Story."}
        </p>
      )}
      {scopeChanged && editable && status === "done" && (
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || !!selection}
          onClick={() => change("done")}
        >
          Keep Done
        </Button>
      )}
      {editable && (status === "done" || status === "not-started") && (
        <Button
          variant="outline"
          size="sm"
          disabled={
            disabled || !!selection || (status === "not-started" && !!cleanup)
          }
          onClick={() => change(status === "done" ? "reopen" : "start")}
        >
          {status === "done" ? "Reopen" : "Start work"}
        </Button>
      )}
      {update.error?.code === "open_work" ? (
        <div role="alert" className="flex flex-col gap-2">
          {update.error.message}
          <Button size="sm" onClick={() => change("done", true)}>
            Mark Done anyway
          </Button>
          <Button variant="outline" size="sm" onClick={() => update.reset()}>
            Cancel
          </Button>
        </div>
      ) : update.error ? (
        <div role="alert" className="flex flex-col gap-2">
          {update.error.message}
          {update.error.status === 503 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => update.mutate(update.variables!)}
            >
              Retry
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                update.reset();
                setSelection(null);
                refresh();
              }}
            >
              Refresh
            </Button>
          )}
        </div>
      ) : waiting ? (
        <p role="status">Updating the Story index…</p>
      ) : uncertain || (editable && stale) ? (
        <div role="status">
          Werkli could not verify the current delivery status.
          {detail.delivery?.needsRedelivery && (
            <p>
              Ask a repository manager to check Sources and redeliver the
              original signed webhook on the Git host.
            </p>
          )}
          {(stale || canRetry !== false) && (
            <Button
              variant="outline"
              size="sm"
              disabled={retryReview.isPending}
              onClick={() => {
                if (
                  uncertain &&
                  editable &&
                  !stale &&
                  workspace.data?.capabilities.includes("delivery")
                )
                  retryReview.mutate({ workspaceId, data: { path } });
                else refresh();
              }}
            >
              Retry
            </Button>
          )}
        </div>
      ) : null}
      <div className="flex flex-col gap-2">
        <span className="text-muted-foreground">Assignees</span>
        {detail.assignedBy && (
          <p role="status" className="wrap-anywhere">
            {detail.assignedBy} assigned you to this Story.
          </p>
        )}
        {editable && selection ? (
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="sr-only">Choose Assignees</legend>
            <div className="max-h-60 overflow-y-auto">
              {list.map(
                ({ id, name, handle }) =>
                  handle && (
                    <label
                      key={id}
                      className="flex cursor-pointer items-center gap-3 rounded-md p-2 hover:bg-muted"
                    >
                      <Checkbox
                        checked={selection.includes(handle)}
                        disabled={disabled}
                        onCheckedChange={(checked) =>
                          setSelection(
                            checked
                              ? [...selection, handle]
                              : selection.filter((item) => item !== handle),
                          )
                        }
                      />
                      <span className="min-w-0 wrap-anywhere">
                        <span className="block font-medium">{name}</span>
                        <span className="text-muted-foreground">{handle}</span>
                      </span>
                    </label>
                  ),
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={disabled || !changed}
                onClick={() => change("assign")}
              >
                Save Assignees
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={update.isPending || !!waiting}
                onClick={() => {
                  setSelection(null);
                  update.reset();
                }}
              >
                Cancel
              </Button>
            </div>
          </fieldset>
        ) : (
          <>
            {assignees.length
              ? assignees.map((handle) => {
                  const name = list.find(
                    (member) => member.handle === handle,
                  )?.name;
                  return (
                    <div key={handle} className="flex items-center gap-2">
                      <Avatar className="size-7" aria-hidden="true">
                        <AvatarFallback>
                          {(name ?? handle.slice(1)).slice(0, 1).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 wrap-anywhere">
                        {name && (
                          <span className="block font-medium">{name}</span>
                        )}
                        <span className="text-muted-foreground">{handle}</span>
                      </span>
                    </div>
                  );
                })
              : "Unassigned"}
            {editable && (
              <Button
                variant="outline"
                size="sm"
                disabled={
                  disabled ||
                  !!cleanup ||
                  loadingMembers ||
                  !list.some((member) => member.handle)
                }
                onClick={() => {
                  setEditingRevision(detail.indexedRevision);
                  setSelection(assignees);
                }}
              >
                Edit Assignees
              </Button>
            )}
          </>
        )}
      </div>
      {cleanup && (
        <div role="status" className="flex flex-col gap-2 wrap-anywhere">
          <p>
            These assignments ended when members left, but Git still lists their
            Handles: {cleanup.join(", ")}.
          </p>
          {editable &&
            (!review ||
              review.state === "closed" ||
              review.state === "rejected") && (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => change("reconcile")}
              >
                Remove from Git
              </Button>
            )}
        </div>
      )}
      {review && (
        <div
          role="status"
          className="flex flex-col gap-1 border-s-2 ps-3 wrap-anywhere"
        >
          <strong>
            {
              {
                pending: "Pending delivery review",
                closed: "Review closed without merging",
                rejected: "Delivery review rejected",
                "changes-requested": "Reviewer requested changes",
                conflict: "Delivery conflict",
                unavailable: "Cannot verify delivery review",
                merged: "Review merged. Waiting for the Story index.",
              }[review.state]
            }
          </strong>
          <span>Proposed status: {deliveryLabels[review.status]}</span>
          <span>
            Proposed Assignees: {review.assignees.join(", ") || "Unassigned"}
          </span>
          {review.state === "unavailable" && (
            <span>
              {review.url
                ? "Check the review on the Git host. If it merged, refresh after the merge commit appears on the target branch."
                : "Check the Git connection and restore the original review description on the Git host, then refresh."}
            </span>
          )}
          {(review.state === "conflict" ||
            review.state === "changes-requested") && (
            <span>
              Resolve or close the review on the Git host, then refresh.
            </span>
          )}
          {editable &&
            (review.state === "closed" || review.state === "rejected") && (
              <span>Check the published values and submit a new change.</span>
            )}
          {review.url && (
            <a
              className="underline"
              href={review.url}
              target="_blank"
              rel="noreferrer"
            >
              Open delivery review
            </a>
          )}
          {(review.state === "unavailable" ||
            review.state === "conflict" ||
            review.state === "changes-requested") && (
            <Button variant="outline" size="sm" onClick={refresh}>
              Refresh review
            </Button>
          )}
        </div>
      )}
      {editable && (
        <p className="text-muted-foreground">
          Anyone who can read the Git repository can see the status and
          Assignees.
        </p>
      )}
      {!!detail.deliveryHistory?.length && (
        <details>
          <summary className="cursor-pointer font-medium">
            Delivery history
          </summary>
          <ol className="divide-y">
            {detail.deliveryHistory.map((event) => (
              <li className="wrap-anywhere py-2" key={event.at}>
                <p>
                  {event.scopeChanged ? (
                    "The specification changed."
                  ) : event.scopeChanged === false ? (
                    event.cause === "git" ? (
                      `Git restored ${deliveryLabels[event.to]}.`
                    ) : (
                      `${event.actor ?? "An editor"} kept the Story Done.`
                    )
                  ) : event.mergeOutcome ? (
                    `${event.actor}: ${mergeOutcomes[event.mergeOutcome]}`
                  ) : (
                    <>
                      {event.actor ?? "Git"}{" "}
                      {event.cause === "undo"
                        ? event.from === event.to
                          ? "undid an assignment change"
                          : `undid a delivery change and restored ${deliveryLabels[event.to]}`
                        : event.cause === "coding"
                          ? "started coding"
                          : event.cause === "start"
                            ? "started work"
                            : event.cause === "departure"
                              ? "removed a workspace member"
                              : event.cause === "reopen"
                                ? "reopened the Story"
                                : event.from === event.to
                                  ? "changed Assignees"
                                  : `changed ${deliveryLabels[event.from]} to ${deliveryLabels[event.to]}`}
                      .
                    </>
                  )}
                </p>
                {!!event.added.length && (
                  <p>Assigned: {event.added.join(", ")}</p>
                )}
                {!!event.removed.length && (
                  <p>Removed: {event.removed.join(", ")}</p>
                )}
                <time className="text-muted-foreground" dateTime={event.at}>
                  {new Date(event.at).toLocaleString()}
                </time>
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

function ImplementationRequests({
  allowNew,
  workspaceId,
  storyArtifactId,
  path,
  baseRevision,
  repositories,
  target,
}: {
  allowNew: boolean;
  workspaceId: string;
  storyArtifactId: string;
  path: string;
  baseRevision: string;
  repositories: Awaited<
    ReturnType<
      typeof werkli.getApiWorkspacesWorkspaceIdStoriesStoryArtifactIdImplementationRequests
    >
  >;
  target: string | undefined;
}) {
  const [selected, setSelected] = useState<string>();
  const [number, setNumber] = useState("");
  const client = useQueryClient();
  const { invalidate } = useDeliveryCache(workspaceId);
  const change =
    werkli.usePostApiWorkspacesWorkspaceIdStoriesStoryArtifactIdImplementationRequests(
      {
        mutation: {
          onSuccess: ({ deliveryPending }) => {
            setSelected(undefined);
            setNumber("");
            if (deliveryPending)
              toast.error(
                "Request linked. Use Retry in Delivery to verify its status.",
              );
          },
          onSettled: () => {
            invalidate(path);
            void client.invalidateQueries({
              queryKey:
                werkli.getGetApiWorkspacesWorkspaceIdPullRequestsQueryKey(
                  workspaceId,
                ),
            });
            void client.invalidateQueries({
              queryKey:
                werkli.getGetApiWorkspacesWorkspaceIdStoriesStoryArtifactIdImplementationRequestsQueryKey(
                  workspaceId,
                  storyArtifactId,
                ),
            });
          },
        },
      },
    );
  const choices = repositories.filter(
    (repo) => allowNew && (!target || repo.connectionId === target),
  );
  const repo = choices.find((item) => item.connectionId === selected);
  function submit(
    { connectionId, sourceGeneration }: (typeof repositories)[number],
    requestNumber: number,
    unlink?: string,
  ) {
    change.mutate({
      workspaceId,
      storyArtifactId,
      data: {
        path,
        baseRevision,
        connectionId,
        sourceGeneration,
        number: requestNumber,
        ...(unlink && { unlink }),
      },
    });
  }
  return (
    <section
      aria-label="Implementation requests"
      className="flex flex-col gap-2 border-t border-border/70 pt-3.5"
    >
      {repositories.flatMap((item) =>
        item.links.map((link) => (
          <div
            key={link.linkId}
            className="flex items-center justify-between gap-2"
          >
            <span className="wrap-anywhere">
              {item.fullName} #{link.number}
            </span>
            <Button
              size="sm"
              variant="outline"
              aria-label={`Unlink ${item.fullName} #${link.number}`}
              disabled={change.isPending}
              onClick={() => submit(item, link.number, link.linkId)}
            >
              Unlink
            </Button>
          </div>
        )),
      )}
      {repo ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            submit(repo, Number(number));
          }}
        >
          <label className="flex flex-col gap-1.5">
            Application repository
            <NativeSelect
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
              disabled={change.isPending}
            >
              {choices.map((item) => (
                <NativeSelectOption
                  key={item.connectionId}
                  value={item.connectionId}
                >
                  {item.fullName}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-1.5">
            Pull request number
            <Input
              type="number"
              min={1}
              max={2147483647}
              required
              value={number}
              disabled={change.isPending}
              onChange={(event) => setNumber(event.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Werkli updates this Story’s delivery status when the request
            changes.
          </p>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={change.isPending}
              onClick={() => {
                setSelected(undefined);
                setNumber("");
                change.reset();
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={change.isPending || !number}
            >
              Link request
            </Button>
          </div>
        </form>
      ) : choices.length > 0 ? (
        <Button
          size="sm"
          variant="outline"
          disabled={change.isPending}
          onClick={() => setSelected(choices[0]!.connectionId)}
        >
          <GitPullRequestIcon />
          Link pull request
        </Button>
      ) : null}
      {change.error && (
        <p role="alert" className="text-destructive">
          {change.error.message}
        </p>
      )}
    </section>
  );
}

function ArtifactPage() {
  const hasReturnLink = useLocation({
    select: ({ state }) =>
      Boolean(
        state.returnToGap || state.returnToReview || state.returnToThread,
      ),
  });
  const { data: session } = werkli.useGetApiSession(sessionOptions);
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const hash = useRouterState({ select: (state) => state.location.hash });
  const { _splat } = artifactRoute.useParams();
  const path = _splat ?? "";
  const { view, ...overviewSearch } = artifactRoute.useSearch();
  const { rev: revision, mergeReceiptId } = overviewSearch;
  const { data: workspace } = useWorkspace(workspaceId);
  const detail = werkli.useGetApiWorkspacesWorkspaceIdArtifact(
    workspaceId,
    { path, ...(revision !== undefined ? { revision } : {}) },
    {
      query: {
        enabled: Boolean(path),
        retry: (count, error) =>
          error.code === "indexed_revision_pending" && count < 4,
        refetchInterval: (query) =>
          query.state.error?.code === "indexed_revision_pending"
            ? 3_000
            : query.state.data?.delivery && !revision
              ? query.state.data.indexStatus === "stale"
                ? 2000
                : 3000
              : false,
      },
    },
  );
  const artifact = detail.data?.artifact;
  const inProduct = Boolean(
    workspace?.actions.includes("product.use") &&
    authoringOrigin(
      overviewSearch,
      path.startsWith("context/product/stories/"),
    ) === "product",
  );
  const navigation = {
    ...productNavigation(router.state.location.search),
    ...(inProduct ? { product: true as const } : {}),
  };
  const [depth, setDepth] = useState(1);
  const neighborhood =
    werkli.useGetApiWorkspacesWorkspaceIdArtifactsArtifactIdNeighborhood(
      workspaceId,
      artifact?.artifactId ?? "",
      { depth: String(depth) },
      {
        query: {
          enabled: Boolean(artifact?.artifactId),
        },
      },
    );

  const isStoryOrFeature = Boolean(
    artifact?.id && (artifact.type === "story" || artifact.type === "feature"),
  );
  const canReadValidation = Boolean(
    workspace &&
    (decideAnalysisRead(workspace.roles, workspace.capabilities).outcome ===
      "allow" ||
      decideWorkspaceAction(
        workspace.roles,
        workspace.capabilities,
        "product.use",
      ).outcome === "allow"),
  );
  const canStartValidation = Boolean(
    !detail.data?.historical &&
    isStoryOrFeature &&
    workspace?.actions.some(
      (a) => a === "product.use" || a === "engineering.use",
    ),
  );
  const storySessionsQuery =
    werkli.useGetApiWorkspacesWorkspaceIdAnalysisSessions(
      workspaceId,
      artifact?.id ? { artifactId: artifact.id } : undefined,
      {
        query: {
          enabled: isStoryOrFeature && canReadValidation,
          retry: false,
          refetchInterval: (query) =>
            validationRefreshInterval(
              query.state.data?.sessions ?? [],
              query.state.error,
            ),
        },
      },
    );
  const storyThreadsQuery =
    werkli.useGetApiWorkspacesWorkspaceIdWorkbenchThreads(
      workspaceId,
      omitUndefined({
        storyArtifactId: artifact?.id ?? undefined,
        storyPath: artifact?.path,
      }),
      {
        query: {
          enabled: isStoryOrFeature,
          refetchInterval:
            artifact?.type === "story" && !revision ? 5000 : false,
          retry: false,
        },
      },
    );
  const storyThreads = storyThreadsQuery.data ?? [];
  const showDelivery = workspace?.capabilities.includes("delivery");
  const canReadLinks = Boolean(
    showDelivery &&
    workspace?.capabilities.includes("product") &&
    artifact?.type === "story" &&
    artifact.id &&
    !revision &&
    !detail.data?.historical &&
    detail.data?.indexStatus === "current" &&
    detail.data.sourceStatus === "current",
  );
  const canLink =
    canReadLinks &&
    workspace?.actions.includes("delivery.use") &&
    workspace.actions.includes("engineering.use") &&
    canManageDelivery(workspace);
  const implementation =
    werkli.useGetApiWorkspacesWorkspaceIdStoriesStoryArtifactIdImplementationRequests(
      workspaceId,
      artifact?.id ?? "",
      {
        query: { enabled: canReadLinks, retry: false, refetchInterval: 15000 },
      },
    );
  const sources = canReadLinks ? (implementation.data ?? []) : [];
  const storyLists = useStoryPullRequests(
    workspaceId,
    isStoryOrFeature && artifact
      ? [
          {
            path: artifact.path,
            threads: storyThreads,
            linkedSources: sources.filter((repo) => repo.links.length > 0),
          },
        ]
      : [],
    detail.data?.indexedRevision,
    showDelivery,
    detail.data?.historical,
  );
  const storyList = artifact ? storyLists.get(artifact.path) : undefined;
  const validationHistory = (
    canReadValidation && storySessionsQuery.isSuccess
      ? storySessionsQuery.data.sessions
      : []
  ).flatMap((session) => {
    const pin = storyValidationRevision(session, artifact?.id);
    if (
      !pin ||
      (detail.data?.historical && pin !== detail.data.indexedRevision)
    )
      return [];
    return [{ session, pin }];
  });
  const currentValidations = validationHistory.filter(
    ({ pin }) => pin === detail.data?.indexedRevision,
  );
  const [selectedValidation, selectValidation] = useState<string>();
  const displayedValidation =
    validationHistory.find(
      ({ session }) => session.id === selectedValidation,
    ) ?? currentValidations[0];
  const showValidationHistory =
    validationHistory.length > 1 ||
    (validationHistory.length === 1 && !currentValidations.length);
  const storyTargetRepositoryId =
    artifact?.type === "story" &&
    typeof artifact.properties.target_repository_id === "string"
      ? artifact.properties.target_repository_id
      : undefined;
  const activeStoryThread = storyThreads.find(
    (t) =>
      t.status === "active" &&
      ((!detail.data?.historical && !t.storyRevision) ||
        t.storyRevision === detail.data?.indexedRevision ||
        (!detail.data?.historical && t.storyMatchesCurrent)),
  );
  const storyPrs = (storyList?.pullRequests ?? []).filter(
    (pr) =>
      artifact &&
      matchesStoryPullRequest(pr, artifact, {
        revision: detail.data?.indexedRevision,
        historical: detail.data?.historical,
        threadIds: storyThreads.map((thread) => thread.id),
      }),
  );
  const openStoryPr = storyPrs.find((pr) => pr.state === "open");
  const mergedStoryPr = storyPrs.find((pr) => pr.state === "merged");
  const latestValidation = currentValidations[0]?.session;

  const countsByState = new Map<string, number>();
  for (const { state } of storyPrs) {
    countsByState.set(state, (countsByState.get(state) ?? 0) + 1);
  }
  const pullRequestSummary = [...countsByState]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([state, count]) => `${count} ${state}`)
    .join(", ");
  const lifecycle = pullRequestSummary
    ? {
        stage: `${storyList?.hasUnavailableSource ? "Partial pull request count" : "Pull requests"}: ${pullRequestSummary}`,
        dotClass: openStoryPr ? "bg-primary" : "bg-muted-foreground/70",
      }
    : storyList?.hasUnavailableSource
      ? {
          stage: storyList.hasAvailableSource
            ? "No pull requests found in available repositories"
            : "Pull requests unavailable",
          dotClass: "bg-muted-foreground/70",
        }
      : activeStoryThread
        ? { stage: "In progress", dotClass: "bg-warning" }
        : { stage: "Published", dotClass: "bg-muted-foreground/70" };

  const owners = artifact?.owners ?? [];
  const capabilities = Array.isArray(artifact?.properties?.capabilities)
    ? (artifact.properties.capabilities as string[])
    : [];
  const hasTraceability = Boolean(
    detail.data &&
    (detail.data.backlinks.length > 0 ||
      detail.data.incomingRelationships.length > 0 ||
      detail.data.outgoingRelationships.length > 0),
  );
  const isSourceHealthy =
    !detail.data?.historical &&
    detail.data?.indexStatus === "current" &&
    detail.data?.sourceStatus === "current";
  const [confirmingDeletePath, setConfirmingDeletePath] = useState<
    string | null
  >(null);
  const canDeleteStory = Boolean(
    !detail.data?.historical &&
    artifact?.type === "story" &&
    artifact.path.startsWith("context/product/stories/") &&
    workspace?.actions.includes("product.use"),
  );
  const confirmingDelete = Boolean(
    canDeleteStory && artifact && confirmingDeletePath === artifact.path,
  );
  const canEditDraft = Boolean(
    !detail.data?.historical &&
    artifact &&
    (artifact.authoritative ||
      (artifact.type === "story" &&
        artifact.id &&
        artifact.title &&
        artifact.status)) &&
    workspace?.actions.includes(
      `${artifact.path.split("/")[1]}.use` as WorkspaceAction,
    ),
  );
  const showContinueThread = Boolean(
    isStoryOrFeature &&
    workspace?.actions.includes("engineering.use") &&
    activeStoryThread,
  );
  const relatedDrafts = werkli.useGetApiWorkspacesWorkspaceIdDrafts(
    workspaceId,
    undefined,
    { query: { enabled: canEditDraft, refetchInterval: 5000 } },
  );
  const showReviewPr = Boolean(
    isStoryOrFeature &&
    (workspace?.actions.includes("delivery.use") ||
      workspace?.actions.includes("reviews.manage")) &&
    openStoryPr,
  );
  const hasPrimaryWorkflowAction = showContinueThread || showReviewPr;

  const isStory = artifact?.type === "story";
  const showValidationTab =
    isStory &&
    canReadValidation &&
    (!detail.data?.historical || validationHistory.length > 0);
  const showStoryValidation = showValidationTab && view === "validation";
  const showImplementCard = Boolean(
    isStoryOrFeature &&
    artifact?.authoritative &&
    workspace?.actions.includes("engineering.use"),
  );
  const showDesignLinksCard = Boolean(
    artifact?.id && workspace?.capabilities.includes("design"),
  );
  const showRequirementImpact = Boolean(
    artifact?.id &&
    artifact.type === "requirement" &&
    workspace?.actions.includes("product.use"),
  );
  const showImplementationPlan = Boolean(
    artifact?.type === "requirement" &&
    artifact.authoritative &&
    artifact.status === "approved" &&
    isSourceHealthy &&
    workspace?.actions.includes("delivery.use"),
  );
  const hasWorkflowPanels =
    (!isStory && (showValidationHistory || displayedValidation)) ||
    showImplementCard ||
    showDesignLinksCard ||
    showRequirementImpact ||
    showImplementationPlan;

  const validateAction = canStartValidation &&
    artifact?.id &&
    detail.data &&
    workspace && (
      <ValidateArtifactButton
        onQueued={() => selectValidation(undefined)}
        workspaceId={workspaceId}
        artifactId={artifact.id}
        revision={detail.data.indexedRevision}
        title={artifact.title ?? artifact.path}
        capabilities={workspace.capabilities}
      />
    );

  const validationPicker = showValidationHistory && (
    <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
      Validation history
      <NativeSelect
        value={displayedValidation?.session.id ?? ""}
        onChange={(event) => selectValidation(event.target.value)}
      >
        {!currentValidations.length && (
          <NativeSelectOption value="">
            No validation at this revision
          </NativeSelectOption>
        )}
        {validationHistory.map(({ session, pin }) => (
          <NativeSelectOption key={session.id} value={session.id}>
            #{session.number}: {analysisStatusLabel(session.status)}
            {pin !== detail.data?.indexedRevision
              ? ` at ${pin.slice(0, 7)}`
              : session.id === currentValidations[0]?.session.id
                ? " (latest)"
                : ""}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </label>
  );
  const validationReport = displayedValidation && artifact?.id && (
    <StoryValidationReport
      key={displayedValidation.session.id}
      workspaceId={workspaceId}
      sessionId={displayedValidation.session.id}
      storyId={artifact.id}
      story={artifact}
      drafts={relatedDrafts.data?.drafts}
      canEditDraft={canEditDraft}
      storyRevision={displayedValidation.pin}
      viewedRevision={detail.data?.indexedRevision}
      targetRepositoryId={
        displayedValidation.pin === detail.data?.indexedRevision
          ? storyTargetRepositoryId
          : undefined
      }
      canEngineer={workspace?.actions.includes("engineering.use") === true}
      canUseProduct={workspace?.actions.includes("product.use") === true}
      dedicated={isStory}
    />
  );

  return (
    <WorkspaceShell
      workspace={workspace}
      active={inProduct ? "product" : "artifacts"}
      title={artifact?.title ?? artifact?.path}
    >
      <section className={`${pagePad} ${studioContainer}`}>
        <nav
          aria-label="Breadcrumb"
          className="mb-5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          {hasReturnLink && (
            <>
              <ArtifactReturnLink />
              <span className="mx-1 h-4 border-s" aria-hidden="true" />
            </>
          )}
          {inProduct ? (
            <Link
              to="/$workspaceSlug/product"
              params={{ workspaceSlug }}
              search={productSearch(router.state.location.search)}
              className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
            >
              {!hasReturnLink && <ArrowLeftIcon className="size-3.5" />}
              Back to Stories
            </Link>
          ) : (
            <Link
              to="/$workspaceSlug/artifacts"
              params={{ workspaceSlug }}
              search={navigation.documents ?? documentFilters()}
              className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
            >
              {!hasReturnLink && <ArrowLeftIcon className="size-3.5" />}
              All documents
            </Link>
          )}
          {artifact ? (
            <>
              <ChevronRightIcon
                className="size-3 opacity-50"
                aria-hidden="true"
              />
              <span className="capitalize text-foreground/80">
                {artifact.type?.replaceAll("-", " ") ?? "Document"}
              </span>
            </>
          ) : null}
        </nav>

        {detail.isError ? <ErrorAlert message={detail.error.message} /> : null}
        {detail.isError &&
        revision &&
        detail.error.code !== "indexed_revision_changed" ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => void detail.refetch()}
          >
            Check this revision again
          </Button>
        ) : null}
        {detail.isError &&
        revision &&
        detail.error.code === "indexed_revision_changed" ? (
          <Link
            to="/$workspaceSlug/artifacts/$"
            params={{ workspaceSlug, _splat: path }}
            search={navigation}
            state
            className="mt-3 inline-block text-sm text-primary hover:underline"
          >
            Open current document
          </Link>
        ) : null}

        {detail.data && artifact ? (
          <div className="flex flex-col gap-7">
            {canEditDraft &&
              (relatedDrafts.data?.drafts ?? [])
                .filter(
                  (d) =>
                    d.path === artifact.path &&
                    !d.updatedReviewNumber &&
                    !["published", "abandoned"].includes(d.status),
                )
                .map((d) => (
                  <div key={d.id}>
                    <Link
                      to="/$workspaceSlug/drafts/$draftNumber"
                      params={{ workspaceSlug, draftNumber: String(d.number) }}
                      search={navigation}
                    >
                      {d.review || d.submitted
                        ? "View submission"
                        : isStory
                          ? "Unpublished changes"
                          : "Resume draft"}
                    </Link>
                    <span className="ms-2 text-sm text-muted-foreground">
                      {d.savedBy} {formatExactTime(d.updatedAt)}
                    </span>
                  </div>
                ))}
            {/* Authoritative Header: Title + single primary CTA + grouped AI validation + safe overflow */}
            <header className="flex flex-col gap-4 border-b border-border/80 pb-6 lg:flex-row lg:items-end lg:justify-between">
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <h1 className={`${pageTitle} break-words text-foreground`}>
                  {artifact.title ?? "Invalid artifact"}
                </h1>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                  {isStoryOrFeature ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground/90">
                      <span
                        className={`size-2 rounded-full ${lifecycle.dotClass}`}
                        aria-hidden="true"
                      />
                      {lifecycle.stage}
                    </span>
                  ) : artifact.status ? (
                    <span className="inline-flex items-center gap-1.5 font-medium capitalize text-foreground/90">
                      <span
                        className="size-1.5 rounded-full bg-primary/80"
                        aria-hidden="true"
                      />
                      {artifact.status}
                    </span>
                  ) : null}
                  {latestValidation && artifact.id && (
                    <ValidationSummary
                      workspaceId={workspaceId}
                      artifactId={artifact.id}
                      session={latestValidation}
                    />
                  )}
                  {artifact.type === "story" ? (
                    <StoryFeatureLink
                      artifact={artifact}
                      workspaceId={workspaceId}
                      revision={detail.data.indexedRevision}
                    />
                  ) : null}
                  {owners.length > 0 ? (
                    <span className="hidden items-center gap-3 sm:inline-flex">
                      {isStoryOrFeature || artifact.status ? (
                        <span
                          className="h-3 w-px bg-border"
                          aria-hidden="true"
                        />
                      ) : null}
                      <OwnerChips workspaceId={workspaceId} owners={owners} />
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {!isStory && validateAction}
                {showContinueThread && activeStoryThread ? (
                  <Link
                    to="/$workspaceSlug/workbench/$threadNumber"
                    params={{
                      workspaceSlug,
                      threadNumber: String(activeStoryThread.number),
                    }}
                    state={{ storyFilters: navigation }}
                    className={buttonVariants({
                      variant: showReviewPr ? "outline" : "default",
                    })}
                  >
                    <TerminalSquareIcon data-icon="inline-start" />
                    Resume thread
                  </Link>
                ) : null}
                {showReviewPr && openStoryPr ? (
                  showDelivery ? (
                    <>
                      <Link
                        to="/$workspaceSlug/delivery"
                        params={{ workspaceSlug }}
                        search={deliveryPullRequestSearch(openStoryPr)}
                        state={{ storyFilters: navigation }}
                        className={buttonVariants({ size: "default" })}
                      >
                        <GitPullRequestIcon data-icon="inline-start" />
                        Review PR #{openStoryPr.number}
                      </Link>
                      <a
                        href={browserForgeUrl(openStoryPr.url)}
                        target="_blank"
                        rel="noreferrer"
                        className={buttonVariants({
                          size: "default",
                          variant: "ghost",
                        })}
                      >
                        {openInForgeLabel(openStoryPr.provider)}
                      </a>
                    </>
                  ) : (
                    <a
                      href={browserForgeUrl(openStoryPr.url)}
                      target="_blank"
                      rel="noreferrer"
                      className={buttonVariants({ size: "default" })}
                    >
                      <GitPullRequestIcon data-icon="inline-start" />
                      Review PR #{openStoryPr.number}
                    </a>
                  )
                ) : null}
                {canEditDraft ? (
                  <Button
                    variant={hasPrimaryWorkflowAction ? "outline" : "default"}
                    onClick={() => {
                      void router.navigate({
                        to: "/$workspaceSlug/changes/$editId",
                        params: { workspaceSlug, editId: createUuid() },
                        search: {
                          ...navigation,
                          path: artifact.path,
                          revision: detail.data!.indexedRevision,
                          ...omitUndefined({ mergeReceiptId }),
                        },
                      });
                    }}
                  >
                    {artifact.type === "story" ? "Edit story" : "Edit document"}
                  </Button>
                ) : null}
                {canDeleteStory ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label="More actions"
                        />
                      }
                    >
                      <MoreHorizontalIcon className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setConfirmingDeletePath(artifact.path)}
                      >
                        <Trash2Icon className="size-4" />
                        Delete story
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            </header>

            {confirmingDelete ? (
              <DeleteStoryConfirmationBanner
                workspaceId={workspaceId}
                path={artifact.path}
                title={artifact.title ?? artifact.path}
                onCancel={() => setConfirmingDeletePath(null)}
              />
            ) : null}

            {/* Only surface sync banner when something actually needs attention */}
            {detail.data.historical ? (
              <Alert>
                <AlertTitle>
                  Published revision {detail.data.indexedRevision.slice(0, 7)}
                </AlertTitle>
                <AlertDescription>
                  <Link
                    to="/$workspaceSlug/artifacts/$"
                    params={{ workspaceSlug, _splat: path }}
                    search={navigation}
                    state
                    className="text-primary underline"
                  >
                    {isStory ? "Open current story" : "Open current document"}
                  </Link>
                </AlertDescription>
              </Alert>
            ) : !isSourceHealthy ? (
              <SourceNotice
                sourceStatus={detail.data.sourceStatus}
                errorCode={detail.data.sourceErrorCode}
                indexedRevision={detail.data.indexedRevision}
                sourceRevision={detail.data.sourceRevision}
                indexStatus={detail.data.indexStatus}
              />
            ) : null}

            {!artifact.authoritative ? (
              <Alert variant="destructive">
                <AlertTitle>Not authoritative</AlertTitle>
                <AlertDescription>
                  <p>
                    Fix these validation errors in the context repository before
                    relying on this artifact.
                  </p>
                  <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5">
                    {artifact.errors.map((item, index) => (
                      <li key={`${item.code}-${index}`}>
                        <code className="font-mono">
                          {item.field ?? artifact.path}
                        </code>{" "}
                        {item.message}
                      </li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : null}

            {showValidationTab && (
              <nav aria-label="Story views" className="flex gap-1 border-b">
                <Link
                  to="/$workspaceSlug/artifacts/$"
                  params={{ workspaceSlug, _splat: path }}
                  search={overviewSearch}
                  state
                  hash={hash}
                  activeOptions={{ exact: true }}
                  aria-current={showStoryValidation ? undefined : "page"}
                  className="border-b-2 border-transparent px-3 pb-2 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-medium aria-[current=page]:text-foreground"
                >
                  Overview
                </Link>
                <Link
                  to="/$workspaceSlug/artifacts/$"
                  params={{ workspaceSlug, _splat: path }}
                  search={{ ...overviewSearch, view: "validation" }}
                  state
                  hash={hash}
                  activeOptions={{ exact: true }}
                  aria-current={showStoryValidation ? "page" : undefined}
                  className="border-b-2 border-transparent px-3 pb-2 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-medium aria-[current=page]:text-foreground"
                >
                  Story validation
                </Link>
              </nav>
            )}

            {showStoryValidation && (
              <section
                aria-labelledby="story-validation-title"
                className="flex min-w-0 flex-col gap-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h2
                      id="story-validation-title"
                      className="text-xl font-semibold tracking-tight"
                    >
                      Story validation
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Check feasibility, acceptance criteria, and risks against
                      pinned sources.
                    </p>
                  </div>
                  {validateAction}
                </div>
                {storySessionsQuery.isError ? (
                  <RequestErrorAlert error={storySessionsQuery.error} />
                ) : storySessionsQuery.isPending ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    Loading validation history…
                  </p>
                ) : (
                  <>
                    {validationPicker}
                    {validationReport ?? (
                      <p className="rounded-lg border bg-card p-5 text-sm text-muted-foreground">
                        No validation has run for this revision.
                      </p>
                    )}
                  </>
                )}
              </section>
            )}

            {/* Studio 2-column layout: Elevated Editorial Document + Workflow on left, Sticky Inspector Rail on right */}
            <div
              hidden={showStoryValidation}
              className={
                showStoryValidation
                  ? "hidden"
                  : "grid min-w-0 grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_320px] xl:items-start"
              }
            >
              <div className="flex min-w-0 flex-col gap-7">
                {/* Elevated Document Reading Surface */}
                <article
                  className={`min-w-0 rounded-xl border ${surfaceCard} px-6 py-6 sm:px-9 sm:py-8`}
                >
                  <div className={`${markdownBody} min-w-0`}>
                    <ArtifactMarkdown
                      artifact={artifact}
                      workspaceId={workspaceId}
                      revision={detail.data.indexedRevision}
                      navigation={navigation}
                    />
                  </div>
                </article>

                {artifact.type === "story" &&
                  artifact.id &&
                  artifact.authoritative &&
                  !detail.data.historical &&
                  workspace?.actions.includes("delivery.use") && (
                    <ForgeIssueLinks
                      workspaceId={workspaceId}
                      selection={{ kind: "story", id: artifact.id }}
                    />
                  )}
                {artifact.type === "story" &&
                  session &&
                  artifact.authoritative &&
                  artifact.id &&
                  workspace?.capabilities.includes("product") && (
                    <StoryBrowserChecks
                      key={`${session.user.id}:${workspaceId}:${artifact.id}:${detail.data.indexedRevision}:${hash}`}
                      userId={session.user.id}
                      proposalFragment={hash}
                      workspaceId={workspaceId}
                      storyId={artifact.id}
                      storyPath={artifact.path}
                      threads={storyThreads}
                      revision={detail.data.indexedRevision}
                      canRun={
                        isSourceHealthy &&
                        !detail.data.historical &&
                        artifact.status !== "archived" &&
                        workspace.actions.includes("engineering.use")
                      }
                    />
                  )}
                {hasWorkflowPanels ? (
                  <div className="flex min-w-0 flex-col gap-5">
                    {!isStory && validationPicker}
                    {!isStory && validationReport}

                    {showImplementCard && artifact.id ? (
                      <ImplementStoryCard
                        trackDelivery={isStory && !detail.data.historical}
                        key={`${artifact.path}:${detail.data.indexedRevision}`}
                        targetRepositoryId={storyTargetRepositoryId}
                        workspaceId={workspaceId}
                        artifactId={artifact.id}
                        path={artifact.path}
                        title={artifact.title ?? artifact.path}
                        revision={detail.data.indexedRevision}
                        activeThreadNumber={activeStoryThread?.number}
                        relatedPrs={storyPrs}
                      />
                    ) : null}

                    {showDesignLinksCard && artifact.id && workspace ? (
                      <StoryDesignLinksCard
                        key={`${workspaceId}:${artifact.id}`}
                        workspaceId={workspaceId}
                        storyArtifactId={artifact.id}
                        artifactPath={artifact.path}
                        artifactRevision={detail.data.indexedRevision}
                        connectionId={detail.data.connectionId}
                        hasDesignCapability={workspace.capabilities.includes(
                          "design",
                        )}
                        canManageSources={workspace.actions.includes(
                          "workspace.setup",
                        )}
                        featurePath={
                          artifact.type === "feature"
                            ? artifact.path
                            : undefined
                        }
                        draftContext={
                          workspace.actions.includes("delivery.use")
                            ? {
                                workspaceId,
                                owners: artifact.owners,
                                capabilities: workspace.capabilities,
                              }
                            : undefined
                        }
                        canEdit={Boolean(
                          artifact.authoritative &&
                          isSourceHealthy &&
                          (workspace.actions.includes("product.use") ||
                            workspace.actions.includes("design.use")),
                        )}
                      />
                    ) : null}

                    {showRequirementImpact && artifact.id && workspace ? (
                      <RequirementImpactCard
                        key={`${workspaceId}:${artifact.id}`}
                        workspaceId={workspaceId}
                        stableId={artifact.id}
                        owners={artifact.owners}
                        workspace={workspace}
                      />
                    ) : null}

                    {showImplementationPlan && workspace ? (
                      <StartImplementationPlan
                        key={`${artifact.path}:${detail.data.indexedRevision}`}
                        workspaceId={workspaceId}
                        path={artifact.path}
                        revision={detail.data.indexedRevision}
                        hasDesign={workspace.capabilities.includes("design")}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* Dedicated Sticky Inspector Rail */}
              <aside className="flex min-w-0 flex-col gap-5 xl:sticky xl:top-6">
                <Card variant="inspector">
                  <CardHeader className="border-b border-border/70 pb-3">
                    <CardTitle className="text-xs font-semibold text-muted-foreground">
                      Properties
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3.5 pt-4 text-xs">
                    {isStoryOrFeature ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">Lifecycle</span>
                        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                          <span
                            className={`size-2 rounded-full ${lifecycle.dotClass}`}
                            aria-hidden="true"
                          />
                          {lifecycle.stage}
                        </span>
                      </div>
                    ) : null}

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">
                        {isStory ? "Artifact status" : "Status"}
                      </span>
                      <Badge variant="secondary" className="capitalize">
                        {artifact.status ?? "unknown"}
                      </Badge>
                    </div>

                    {detail.data.delivery && (
                      <StoryDelivery
                        key={path}
                        workspaceId={workspaceId}
                        detail={detail.data}
                        editable={
                          !revision &&
                          !detail.data.historical &&
                          canManageDelivery(workspace)
                        }
                        refresh={() => void detail.refetch()}
                      />
                    )}

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Type</span>
                      <span className="font-medium capitalize text-foreground">
                        {artifact.type?.replaceAll("-", " ") ?? "Artifact"}
                      </span>
                    </div>

                    {owners.length > 0 ? (
                      <div className="flex flex-col gap-2 border-t border-border/70 pt-3.5">
                        <span className="text-muted-foreground">Owners</span>
                        <OwnerChips workspaceId={workspaceId} owners={owners} />
                      </div>
                    ) : null}

                    {capabilities.length > 0 ? (
                      <div className="flex flex-col gap-2 border-t border-border/70 pt-3.5">
                        <span className="text-muted-foreground">
                          Capabilities
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {capabilities.map((cap) => (
                            <Badge
                              key={cap}
                              variant="outline"
                              className="capitalize"
                            >
                              {cap}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {canReadLinks && implementation.isError && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span role="status">
                          Could not load implementation requests.
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={implementation.isFetching}
                          onClick={() => void implementation.refetch()}
                        >
                          Retry loading requests
                        </Button>
                      </div>
                    )}
                    {canLink && sources.length > 0 && artifact.id && (
                      <ImplementationRequests
                        allowNew={!retiredStory(artifact.status)}
                        key={`${artifact.id}:${detail.data.indexedRevision}:${sources.map((repo) => `${repo.connectionId}:${repo.sourceGeneration}`).join(",")}`}
                        workspaceId={workspaceId}
                        storyArtifactId={artifact.id}
                        path={path}
                        baseRevision={detail.data.indexedRevision}
                        repositories={sources}
                        target={storyTargetRepositoryId}
                      />
                    )}
                    {showDelivery && storyList?.hasUnavailableSource && (
                      <p role="status">
                        {storyList.hasAvailableSource
                          ? "Pull requests from some repositories are unavailable."
                          : "Pull requests are unavailable."}
                      </p>
                    )}
                    {activeStoryThread ||
                    openStoryPr ||
                    mergedStoryPr ||
                    (showDelivery && storyPrs.length > 0) ? (
                      <div className="flex flex-col gap-2 border-t border-border/70 pt-3.5">
                        <span className="text-muted-foreground">Delivery</span>
                        {activeStoryThread ? (
                          <Link
                            to="/$workspaceSlug/workbench/$threadNumber"
                            params={{
                              workspaceSlug,
                              threadNumber: String(activeStoryThread.number),
                            }}
                            state={{ storyFilters: navigation }}
                            className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
                          >
                            <TerminalSquareIcon className="size-3.5 shrink-0" />
                            <span className="truncate">
                              Workbench thread #{activeStoryThread.number}
                            </span>
                          </Link>
                        ) : null}
                        {openStoryPr ? (
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            {showDelivery ? (
                              <>
                                <Link
                                  to="/$workspaceSlug/delivery"
                                  params={{ workspaceSlug }}
                                  search={deliveryPullRequestSearch(
                                    openStoryPr,
                                  )}
                                  state={{ storyFilters: navigation }}
                                  className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
                                >
                                  <GitPullRequestIcon className="size-3.5 shrink-0" />
                                  <span className="truncate">
                                    PR #{openStoryPr.number} open
                                  </span>
                                </Link>
                                <a
                                  href={browserForgeUrl(openStoryPr.url)}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                                >
                                  {openInForgeLabel(openStoryPr.provider)}
                                </a>
                              </>
                            ) : (
                              <a
                                href={browserForgeUrl(openStoryPr.url)}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
                              >
                                <GitPullRequestIcon className="size-3.5 shrink-0" />
                                <span className="truncate">
                                  PR #{openStoryPr.number} open
                                </span>
                              </a>
                            )}
                          </div>
                        ) : mergedStoryPr ? (
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                            <GitPullRequestIcon className="size-3.5 shrink-0 text-success" />
                            <span className="truncate">
                              PR #{mergedStoryPr.number} merged
                            </span>
                          </span>
                        ) : null}
                        {showDelivery &&
                          storyPrs.map((pr) => (
                            <div key={pr.url}>
                              <span className="text-xs">PR #{pr.number}</span>
                              <DeliveryRevision
                                pr={pr}
                                delivery={pr.delivery}
                              />
                            </div>
                          ))}
                      </div>
                    ) : null}

                    <details className="border-t border-border/70 pt-3.5">
                      <summary className="cursor-pointer select-none font-medium text-muted-foreground transition-colors hover:text-foreground">
                        Technical details
                      </summary>
                      <dl className="mt-3 flex flex-col gap-2.5">
                        <div>
                          <dt className="text-muted-foreground">Source path</dt>
                          <dd className="mt-0.5 wrap-anywhere font-mono text-2xs text-foreground/90">
                            {artifact.path}
                          </dd>
                        </div>
                        {artifact.id ? (
                          <div>
                            <dt className="text-muted-foreground">Stable ID</dt>
                            <dd className="mt-0.5 wrap-anywhere font-mono text-2xs text-foreground/90">
                              {artifact.id}
                            </dd>
                          </div>
                        ) : null}
                        <div>
                          <dt className="text-muted-foreground">
                            Indexed revision
                          </dt>
                          <dd className="mt-0.5 font-mono text-2xs text-foreground/90">
                            {detail.data.indexedRevision.slice(0, 7)}
                          </dd>
                        </div>
                      </dl>
                    </details>
                  </CardContent>
                </Card>

                {hasTraceability ? (
                  <Card variant="inspector">
                    <CardHeader className="border-b border-border/70 pb-3">
                      <CardTitle className="text-xs font-semibold text-muted-foreground">
                        Traceability
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-4 pt-4">
                      {detail.data.backlinks.length > 0 ||
                      detail.data.incomingRelationships.length > 0 ? (
                        <section aria-labelledby="incoming-traceability-heading">
                          <h2
                            id="incoming-traceability-heading"
                            className="mb-2.5 text-xs font-medium text-muted-foreground"
                          >
                            Incoming
                          </h2>
                          <TraceabilityList
                            workspaceId={workspaceId}
                            revision={detail.data.indexedRevision}
                            navigation={navigation}
                            backlinks={detail.data.backlinks}
                            relationships={detail.data.incomingRelationships}
                            direction="incoming"
                          />
                        </section>
                      ) : null}
                      {detail.data.outgoingRelationships.length > 0 ? (
                        <section
                          aria-labelledby="outgoing-relationships-heading"
                          className={
                            detail.data.backlinks.length > 0 ||
                            detail.data.incomingRelationships.length > 0
                              ? "border-t border-border/70 pt-4"
                              : ""
                          }
                        >
                          <h2
                            id="outgoing-relationships-heading"
                            className="mb-2.5 text-xs font-medium text-muted-foreground"
                          >
                            Outgoing
                          </h2>
                          <TraceabilityList
                            workspaceId={workspaceId}
                            revision={detail.data.indexedRevision}
                            navigation={navigation}
                            relationships={detail.data.outgoingRelationships}
                            direction="outgoing"
                          />
                        </section>
                      ) : null}
                    </CardContent>
                  </Card>
                ) : null}
              </aside>
            </div>

            {!showStoryValidation &&
            (neighborhood.data?.edges.length ?? 0) > 0 ? (
              <RelatedContext
                workspaceId={workspaceId}
                depth={depth}
                onDepthChange={setDepth}
                neighborhood={neighborhood}
                navigation={navigation}
              />
            ) : null}
          </div>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}

function TraceabilityList({
  workspaceId,
  revision,
  navigation,
  backlinks = [],
  relationships,
  direction,
}: {
  workspaceId: string;
  revision: string;
  navigation: ProductNavigationContext;
  backlinks?: ArtifactDetail["backlinks"];
  relationships:
    | ArtifactDetail["incomingRelationships"]
    | ArtifactDetail["outgoingRelationships"];
  direction: "incoming" | "outgoing";
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  if (!backlinks.length && !relationships.length)
    return (
      <p className="text-xs text-muted-foreground">
        No {direction} links or typed relationships.
      </p>
    );
  return (
    <ul className="flex min-w-0 flex-col gap-4">
      {backlinks.map((link, index) => (
        <li
          key={`${link.sourceArtifactId}-${link.start}-${index}`}
          className={traceabilityRow}
        >
          <span className="text-xs font-medium text-muted-foreground">
            {link.kind} backlink
          </span>
          <Link
            className="wrap-anywhere"
            to="/$workspaceSlug/artifacts/$"
            params={{ workspaceSlug, _splat: link.sourcePath }}
            search={artifactNavigationSearch(revision, navigation)}
          >
            {link.label || link.sourcePath}
          </Link>
          <code className="wrap-anywhere font-mono text-3xs text-muted-foreground">
            {link.sourcePath}
          </code>
          <code className="wrap-anywhere font-mono text-3xs text-muted-foreground">
            revision {revision}
          </code>
        </li>
      ))}
      {relationships.map((relationship, index) => {
        const path =
          direction === "incoming"
            ? relationship.sourcePath
            : relationship.resolvedTargetArtifactId
              ? relationship.targetPath
              : null;
        const label =
          direction === "incoming"
            ? relationship.sourcePath
            : relationship.target;
        return (
          <li
            key={`${relationship.sourceArtifactId}-${relationship.type}-${relationship.target}-${index}`}
            className={traceabilityRow}
          >
            <span className="text-xs font-medium text-muted-foreground">
              {relationship.type}
            </span>
            {path ? (
              <Link
                className="wrap-anywhere"
                to="/$workspaceSlug/artifacts/$"
                params={{ workspaceSlug, _splat: path }}
                search={artifactNavigationSearch(revision, navigation)}
              >
                {label}
              </Link>
            ) : (
              <span className="wrap-anywhere">
                <code>{label}</code>{" "}
                <Badge variant="destructive" className="ml-1">
                  Unresolved
                </Badge>
              </span>
            )}
            <code className="wrap-anywhere font-mono text-3xs text-muted-foreground">
              revision {revision}
            </code>
          </li>
        );
      })}
    </ul>
  );
}

function RelatedContext({
  workspaceId,
  depth,
  onDepthChange,
  neighborhood,
  navigation,
}: {
  workspaceId: string;
  depth: number;
  onDepthChange: (depth: number) => void;
  neighborhood: ReturnType<typeof useQuery<ArtifactNeighborhood, Error>>;
  navigation: ProductNavigationContext;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const nodes = new Map(
    neighborhood.data?.nodes.map((node) => [node.artifact.artifactId, node]) ??
      [],
  );
  const groups = Array.from({ length: depth }, (_, index) => index + 1)
    .map((distance) => ({
      distance,
      edges:
        neighborhood.data?.edges.filter((edge) => {
          const sourceDistance =
            nodes.get(edge.sourceArtifactId)?.distance ?? 0;
          const targetDistance = edge.resolvedTargetArtifactId
            ? (nodes.get(edge.resolvedTargetArtifactId)?.distance ?? 0)
            : sourceDistance;
          return Math.max(1, sourceDistance, targetDistance) === distance;
        }) ?? [],
    }))
    .filter((group) => group.edges.length > 0);
  return (
    <section
      className="mt-4 min-w-0 border-t border-border/80 pt-7"
      aria-labelledby="related-context-heading"
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="related-context-heading" className={sectionTitle}>
            Related context
          </h2>
          {neighborhood.data ? (
            <p className="mt-1 wrap-anywhere font-mono text-2xs text-muted-foreground">
              Indexed revision {neighborhood.data.indexedRevision.slice(0, 7)}
            </p>
          ) : null}
        </div>
        <Field className="w-28">
          <FieldLabel htmlFor="relationship-depth">Depth</FieldLabel>
          <NativeSelect
            id="relationship-depth"
            value={String(depth)}
            onChange={(event) => onDepthChange(Number(event.target.value))}
            className="w-full"
          >
            <NativeSelectOption value="1">1</NativeSelectOption>
            <NativeSelectOption value="2">2</NativeSelectOption>
            <NativeSelectOption value="3">3</NativeSelectOption>
          </NativeSelect>
        </Field>
      </div>
      {neighborhood.isError ? (
        <div className="mt-5">
          <RequestErrorAlert error={neighborhood.error} />
        </div>
      ) : null}
      {neighborhood.isPending ? (
        <p role="status" className="mt-5 text-sm text-muted-foreground">
          Loading related context...
        </p>
      ) : null}
      {neighborhood.data ? (
        <>
          {groups.map((group) => (
            <section
              key={group.distance}
              className="mt-5"
              aria-labelledby={`distance-${group.distance}`}
            >
              <h3
                id={`distance-${group.distance}`}
                className="mb-2 text-xs font-medium text-muted-foreground"
              >
                Distance {group.distance}
              </h3>
              <ul
                className={`divide-y divide-border/70 overflow-hidden rounded-lg border ${inspectorCard}`}
                aria-label={`Relationships at distance ${group.distance}`}
              >
                {group.edges.map((edge) => {
                  const source = nodes.get(edge.sourceArtifactId)?.artifact;
                  const target = edge.resolvedTargetArtifactId
                    ? nodes.get(edge.resolvedTargetArtifactId)?.artifact
                    : undefined;
                  return (
                    <li
                      key={edge.key}
                      className="grid min-w-0 *:min-w-0 grid-cols-1 gap-x-3 gap-y-1.5 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center"
                    >
                      <Link
                        className="wrap-anywhere font-medium hover:text-primary hover:underline"
                        to="/$workspaceSlug/artifacts/$"
                        params={{ workspaceSlug, _splat: edge.sourcePath }}
                        search={artifactNavigationSearch(
                          neighborhood.data.indexedRevision,
                          navigation,
                        )}
                      >
                        {source?.title ?? edge.sourcePath}
                      </Link>
                      <Badge
                        variant="outline"
                        className="w-fit font-mono text-3xs sm:mx-auto"
                      >
                        {edge.type}
                      </Badge>
                      {edge.resolvedTargetArtifactId && edge.targetPath ? (
                        <Link
                          className="wrap-anywhere font-medium hover:text-primary hover:underline sm:text-right"
                          to="/$workspaceSlug/artifacts/$"
                          params={{ workspaceSlug, _splat: edge.targetPath }}
                          search={artifactNavigationSearch(
                            neighborhood.data.indexedRevision,
                            navigation,
                          )}
                        >
                          {target?.title ?? edge.target}
                        </Link>
                      ) : (
                        <span className="wrap-anywhere sm:text-right">
                          <code>{edge.target}</code>{" "}
                          <Badge variant="destructive" className="ml-1">
                            Unresolved
                          </Badge>
                        </span>
                      )}
                      <code className="wrap-anywhere font-mono text-3xs text-muted-foreground sm:col-span-3">
                        revision {neighborhood.data.indexedRevision}
                      </code>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {groups.length === 0 ? (
            <p className="mt-5 text-sm text-muted-foreground">
              No typed relationships within depth {depth}.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function StartImplementationPlan({
  workspaceId,
  path,
  revision,
  hasDesign,
}: {
  workspaceId: string;
  path: string;
  revision: string;
  hasDesign: boolean;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [designPath, setDesignPath] = useState("");
  const designs = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    { capability: "design" },
    {
      query: {
        queryKey: [
          ...werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryKey(
            workspaceId,
            { capability: "design" },
          ),
          revision,
        ],
        enabled: hasDesign,
      },
    },
  );
  const start = werkli.usePostApiWorkspacesWorkspaceIdImplementationPlans({
    mutation: {
      onSuccess: async (draft) => {
        await queryClient.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
        });
        await router.navigate({
          to: "/$workspaceSlug/drafts/$draftNumber",
          params: { workspaceSlug, draftNumber: String(draft.number) },
          search: {},
        });
      },
    },
  });
  return (
    <section aria-label="Implementation planning">
      <Card variant="surface">
        <CardHeader divided>
          <CardTitle variant="subsection">
            <h2>Implementation planning</h2>
          </CardTitle>
          <CardDescription className="text-xs">
            Draft an implementation plan grounded in this approved requirement
            and optional design context.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 pt-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            {hasDesign ? (
              <Field className="min-w-0 flex-1">
                <FieldLabel htmlFor="plan-design">Design document</FieldLabel>
                <RichCombobox
                  id="plan-design"
                  value={designPath}
                  onValueChange={setDesignPath}
                  options={[
                    { value: "", label: "No design selected" },
                    ...(designs.data?.indexedRevision === revision
                      ? designs.data.artifacts
                          .filter(
                            (item) =>
                              item.authoritative &&
                              item.path.startsWith("context/design/"),
                          )
                          .map((item): RichComboboxOption => ({
                            value: item.path,
                            label: item.title ?? item.path,
                            badge: item.type?.replaceAll("-", " ") ?? "design",
                            subtitle: item.path,
                            keywords: [item.id, item.type, item.path]
                              .filter(Boolean)
                              .join(" "),
                          }))
                      : []),
                  ]}
                  popupLabel="Choose design document"
                  searchLabel="Search design documents"
                  listLabel="Design documents"
                  placeholder="No design selected"
                  searchPlaceholder="Search by title, path, or type…"
                  emptyText="No matching design documents."
                  className="w-full"
                />
              </Field>
            ) : null}
            <Button
              className="w-fit shrink-0"
              variant="secondary"
              disabled={start.isPending}
              onClick={() =>
                start.mutate({
                  workspaceId,
                  data: omitUndefined({
                    requirementPath: path,
                    baseRevision: revision,
                    designPath: designPath || undefined,
                  }),
                })
              }
            >
              Start implementation plan
            </Button>
          </div>
          {designs.isError && <RequestErrorAlert error={designs.error} />}
          {start.isError && <RequestErrorAlert error={start.error} />}
        </CardContent>
      </Card>
    </section>
  );
}

function ValidationSummary({
  workspaceId,
  artifactId,
  session,
}: {
  workspaceId: string;
  artifactId: string;
  session: Pick<AnalysisSession, "id" | "number" | "status" | "stale">;
}) {
  const completed = session.status === "completed";
  const detail = werkli.useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId(
    workspaceId,
    session.id,
    { artifactId },
    {
      query: {
        enabled: completed && !session.stale,
        staleTime: 0,
        retry: false,
      },
    },
  );
  let label = session.status.replaceAll("_", " ");
  if (completed && (session.stale || detail.data?.session.stale)) {
    label = "out of date";
  } else if (completed && detail.isError) {
    label = "results unavailable";
  } else if (completed && detail.data?.session.status === "completed") {
    const count = detail.data.findings.length;
    label = count
      ? `${count} ${count === 1 ? "finding" : "findings"}`
      : "no findings";
  }
  return (
    <span role="status" className="inline-flex items-center gap-1.5">
      <SparklesIcon className="size-3.5" />
      Latest validation #{session.number}: {label}
    </span>
  );
}

function StoryValidationReport({
  canEditDraft,
  story,
  drafts,
  workspaceId,
  sessionId,
  storyId,
  storyRevision,
  viewedRevision,
  targetRepositoryId,
  canEngineer,
  canUseProduct,
  dedicated,
}: {
  workspaceId: string;
  sessionId: string;
  storyId: string;
  story: ArtifactDetail["artifact"];
  drafts: ContextDraft[] | undefined;
  canEditDraft: boolean;
  storyRevision: string | undefined;
  viewedRevision: string | undefined;
  targetRepositoryId?: string | undefined;
  canEngineer: boolean;
  canUseProduct: boolean;
  dedicated: boolean;
}) {
  const client = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const account = werkli.useGetApiSession(sessionOptions);
  const [actionError, setActionError] = useState<string | null>(null);
  const detailKey =
    werkli.getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdQueryKey(
      workspaceId,
      sessionId,
    );
  const detail = werkli.useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId(
    workspaceId,
    sessionId,
    { artifactId: storyId },
    {
      query: {
        refetchInterval: (query) => {
          const session = query.state.data?.session;
          if (
            canUseProduct &&
            session?.status === "completed" &&
            !session.stale &&
            query.state.data?.findings.length
          )
            return 5000;
          return validationRefreshInterval(
            session ? [session] : [],
            query.state.error,
          );
        },
      },
    },
  );
  const refreshValidation = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: detailKey }),
      client.invalidateQueries({
        queryKey:
          werkli.getGetApiWorkspacesWorkspaceIdAnalysisSessionsQueryKey(
            workspaceId,
          ),
      }),
    ]);
  const validationMutationOptions = {
    onMutate: () => setActionError(null),
    onSuccess: () => void refreshValidation(),
    onError: (error: { message: string }) => setActionError(error.message),
  };
  const cancel =
    werkli.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCancel({
      mutation: validationMutationOptions,
    });
  const retry =
    werkli.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdRetry({
      mutation: validationMutationOptions,
    });
  const pending = useAnalysisContinuations(
    workspaceId,
    account.data?.user.id,
    storyId,
    storyRevision,
  );
  const [selectedRepository, setRepositoryOverride] = useState<string>();
  const repositoryOverride =
    selectedRepository ??
    pending.attempts.findLast((attempt) => attempt.sessionId === sessionId)
      ?.repositoryId;
  const continueInWorktree =
    werkli.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdContinue({
      mutation: {
        onMutate: () => setActionError(null),
        onSuccess: (res, variables) => {
          if (variables.data.requestId)
            pending.forget(variables.data.requestId);
          void router.navigate({
            to: "/$workspaceSlug/workbench/$threadNumber",
            params: { workspaceSlug, threadNumber: String(res.number) },
            state: {
              storyFilters: productNavigation(router.state.location.search),
            },
          });
        },
        onError: (error) => setActionError(error.message),
      },
    });

  const session = detail.data?.session;
  const codeSource = session?.sources.find((source) => source.kind === "code");
  const readiness = useWorkbenchReadiness(
    workspaceId,
    canEngineer && session?.status === "completed",
    false,
    repositoryOverride ||
      targetRepositoryId ||
      codeSource?.connectionId ||
      undefined,
  );
  const findings = detail.data?.findings ?? [];
  const [selected, setSelected] = useState<string[]>([]);
  const canPropose =
    dedicated &&
    canEditDraft &&
    canUseProduct &&
    session?.status === "completed";
  const stale = session?.stale || storyRevision !== viewedRevision;
  const isActive = Boolean(
    session &&
    ["queued", "running", "waiting_for_approval"].includes(session.status),
  );
  const canControlValidation = Boolean(
    (canEngineer || canUseProduct) &&
    session &&
    account.data?.user.id === session.requestedByUserId,
  );

  if (detail.isError) return <RequestErrorAlert error={detail.error} />;
  if (!session)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading validation…
      </p>
    );

  return (
    <Card variant="surface">
      <CardHeader divided>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle variant="subsection" className="flex items-center gap-2">
            <SparklesIcon className="size-4 text-muted-foreground" />
            {dedicated ? `Validation #${session.number}` : "AI validation"}
          </CardTitle>
          <Badge variant={analysisStatusVariant(session.status)}>
            {isActive ? <Spinner data-icon="inline-start" /> : null}
            {analysisStatusLabel(session.status)}
          </Badge>
          <Badge variant="outline" className="font-mono text-xs">
            {session.executionProvenance.model}
          </Badge>
        </div>
        <CardAction className="flex flex-wrap items-center gap-2">
          {canControlValidation &&
          (canEngineer || session.status === "queued") &&
          isActive &&
          !session.cancellation ? (
            <Button
              size="sm"
              variant="outline"
              disabled={cancel.isPending}
              onClick={() =>
                cancel.mutate({ workspaceId, sessionId, data: {} })
              }
            >
              {cancel.isPending ? "Cancelling..." : "Cancel"}
            </Button>
          ) : null}
          {canControlValidation &&
          detail.data?.canRetryValidation &&
          session.status === "failed" &&
          session.error?.retryable ? (
            <Button
              size="sm"
              variant="outline"
              disabled={retry.isPending}
              onClick={() => retry.mutate({ workspaceId, sessionId, data: {} })}
            >
              {retry.isPending ? "Retrying..." : "Retry"}
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 pt-4">
        {dedicated && storyRevision !== viewedRevision && (
          <p className="border-l-2 border-warning pl-3 text-sm">
            This validation covers an earlier story revision.
          </p>
        )}
        {canEngineer &&
          pending.attempts.map((attempt) => {
            const attemptLabel = `attempt ${attempt.requestId.slice(0, 8)}`;
            return (
              <div
                className="flex flex-wrap items-center gap-2"
                key={attempt.requestId}
              >
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Retry continuation in ${attempt.repositoryName}, ${attemptLabel}`}
                  disabled={continueInWorktree.isPending}
                  onClick={() =>
                    continueInWorktree.mutate({
                      workspaceId,
                      sessionId: attempt.sessionId,
                      data: {
                        requestId: attempt.requestId,
                        repositoryId: attempt.repositoryId,
                      },
                    })
                  }
                >
                  Retry continuation in {attempt.repositoryName}
                </Button>
                <span className="text-sm text-muted-foreground">
                  Validation #{attempt.sessionNumber}, {attemptLabel}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Dismiss retry for ${attempt.repositoryName}, ${attemptLabel}`}
                  disabled={continueInWorktree.isPending}
                  onClick={() => {
                    pending.forget(attempt.requestId);
                    const notice = toast({
                      title: `Dismissed retry for ${attempt.repositoryName}, ${attemptLabel}`,
                      action: {
                        label: "Undo",
                        onAction: () => {
                          pending.remember(attempt);
                          toast.dismiss(notice);
                        },
                      },
                    });
                  }}
                >
                  Dismiss
                </Button>
              </div>
            );
          })}
        {canEngineer && pending.readFailed && (
          <p role="status" className="text-sm text-muted-foreground">
            This tab couldn't read saved retries. Starting again creates a
            separate worktree.
            {pending.attempts.length > 0 && " Retry before reloading."}
          </p>
        )}
        {canEngineer && pending.storageFailed && (
          <p role="status" className="text-sm text-muted-foreground">
            {pending.attempts.length
              ? "This tab couldn't save your retry choices. Retry before reloading."
              : "This tab couldn't save the dismissal. The retry may reappear after reload."}
          </p>
        )}
        {canEngineer && session.status === "completed" ? (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm font-medium">
              Continue analysis in repository
              <WorkbenchRepositorySelect
                readiness={readiness}
                storyTarget={targetRepositoryId}
                onChange={setRepositoryOverride}
              />
            </label>
            <Button
              size="sm"
              variant="outline"
              disabled={
                continueInWorktree.isPending ||
                !account.data ||
                readiness.checking ||
                Boolean(readiness.missing) ||
                codeSource?.availability !== "available"
              }
              onClick={() => {
                const repository = readiness.application;
                if (!repository) return;
                const requestId = createUuid();
                const repositoryId = repository.id;
                pending.remember({
                  requestId,
                  repositoryId,
                  sessionId,
                  sessionNumber: session.number,
                  repositoryName:
                    repository.activeRepository?.fullName ??
                    repository.provider?.fullName ??
                    repository.url,
                });
                continueInWorktree.mutate({
                  workspaceId,
                  sessionId,
                  data: {
                    requestId,
                    repositoryId,
                  },
                });
              }}
            >
              {continueInWorktree.isPending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <PlayIcon data-icon="inline-start" />
              )}
              {pending.attempts.length
                ? "Start another worktree"
                : "Continue in worktree"}
            </Button>
            {readiness.missing && (
              <WorkspaceSetupHint
                workspaceId={workspaceId}
                missing={readiness.missing}
                onRetry={readiness.retry}
              />
            )}
            {codeSource?.availability !== "available" && (
              <p className="text-sm text-muted-foreground">
                This analysis has no pinned application revision to continue
                from.
              </p>
            )}
          </div>
        ) : null}
        {actionError ? (
          <Alert variant="destructive">
            <AlertTitle>Action failed</AlertTitle>
            <AlertDescription>{actionError}</AlertDescription>
          </Alert>
        ) : null}
        {session.error ? (
          <Alert variant="destructive">
            <AlertTitle>{session.error.code}</AlertTitle>
            <AlertDescription>{session.error.message}</AlertDescription>
          </Alert>
        ) : null}
        {isActive && findings.length === 0 ? (
          <div className="flex items-center gap-3 py-2 text-sm text-muted-foreground">
            <Spinner />
            <span>
              Validating story against pinned context, designs, and code...
            </span>
          </div>
        ) : null}
        <div className={dedicated ? "@container" : undefined}>
          <div
            className={
              dedicated
                ? "grid items-start gap-5 @min-[48rem]:grid-cols-[minmax(0,1fr)_15rem]"
                : undefined
            }
          >
            <div className="flex min-w-0 flex-col gap-3">
              {dedicated &&
                (findings.length > 0 || session.status === "completed") && (
                  <h3 className="text-base font-semibold">
                    {findings.length}{" "}
                    {findings.length === 1 ? "finding" : "findings"}
                  </h3>
                )}
              {findings.map((finding) => (
                <div key={finding.id} className="flex flex-col gap-2">
                  <AnalysisFindingCard finding={finding} compact={dedicated} />
                  {canPropose && (
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        aria-label={`${stale ? "Stale finding" : "Include in story"}: ${finding.title}`}
                        checked={selected.includes(finding.id)}
                        disabled={stale}
                        onCheckedChange={(checked) =>
                          setSelected((ids) =>
                            checked
                              ? [...ids, finding.id]
                              : ids.filter((id) => id !== finding.id),
                          )
                        }
                      />
                      {stale
                        ? "Stale finding. Run validation again."
                        : "Include in story"}
                    </label>
                  )}
                </div>
              ))}
              {canPropose && selected.length > 0 && storyRevision && (
                <FindingProposal
                  key={selected.join()}
                  story={story}
                  revision={storyRevision}
                  sessionId={sessionId}
                  drafts={drafts}
                  stale={Boolean(stale)}
                  findings={findings.filter((f) => selected.includes(f.id))}
                />
              )}
              {findings.length === 0 && session.status === "completed" && (
                <p className="text-sm text-muted-foreground">
                  Validation #{session.number} reported no findings.
                </p>
              )}
            </div>
            {dedicated && session.sources.length > 0 && (
              <aside className="min-w-0 rounded-lg border bg-muted/30 p-4">
                <h3 className="text-sm font-semibold">Pinned sources</h3>
                <dl className="mt-3 flex flex-col gap-3 text-sm">
                  {session.sources.map((source) => (
                    <div key={source.kind}>
                      <dt className="font-medium">
                        {source.kind === "code"
                          ? "Application code"
                          : "Canonical context"}
                      </dt>
                      {source.revision && (
                        <dd>
                          <code
                            title={source.revision}
                            className="font-mono text-xs text-muted-foreground"
                          >
                            {source.revision.slice(0, 7)}
                          </code>
                        </dd>
                      )}
                      {source.availability === "unavailable" && (
                        <dd className="wrap-anywhere text-xs text-muted-foreground">
                          {source.reason}
                        </dd>
                      )}
                    </div>
                  ))}
                </dl>
              </aside>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function ValidateArtifactButton({
  onQueued,
  workspaceId,
  artifactId,
  revision,
  title,
  capabilities,
}: {
  onQueued: () => void;
  workspaceId: string;
  artifactId: string;
  revision: string;
  title: string;
  capabilities: Capability[];
}) {
  const client = useQueryClient();
  const models = useWorkspaceModels(workspaceId);
  const [selectedModel, setSelectedModel] = useState<SelectedModel | null>(
    null,
  );
  const validate = werkli.usePostApiWorkspacesWorkspaceIdAnalysisSessions({
    mutation: {
      onSuccess: async () => {
        onQueued();
        await client.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdAnalysisSessionsQueryKey(
              workspaceId,
            ),
        });
      },
    },
  });
  const eligibleAgents =
    models.data?.filter(
      (agent) =>
        agent.models.length > 0 &&
        capabilities.every((capability) =>
          agent.allowedCapabilities?.includes(capability),
        ),
    ) ?? [];
  const defaultAgent = eligibleAgents[0];
  function submitValidate() {
    if (!defaultAgent) return;
    const model =
      selectedModel &&
      eligibleAgents.some(
        (agent) => agent.agentId === selectedModel.agentProfileId,
      )
        ? selectedModel
        : {
            agentProfileId: defaultAgent.agentId,
            model: defaultAgent.defaultModel || defaultAgent.models[0]!.id,
          };
    validate.mutate({
      workspaceId,
      data: {
        origin: { kind: "artifact", artifactId },
        expectedContextRevision: revision,
        instruction: `Validate "${title}" for feasibility, acceptance criteria gaps, affected code, and risks against pinned sources.`,
        capabilities,
        agentProfileId: model.agentProfileId,
        model: model.model,
      },
    });
  }
  const hasModels = eligibleAgents.length > 0;
  if (models.isError) {
    return (
      <WorkspaceSetupHint
        workspaceId={workspaceId}
        missing="check-failed"
        onRetry={() => void models.refetch()}
      />
    );
  }
  if (models.isSuccess && !hasModels) {
    return <WorkspaceSetupHint workspaceId={workspaceId} missing="agent" />;
  }
  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="inline-flex flex-wrap items-center gap-0.5 rounded-md border border-border/80 bg-card/60 p-0.5">
        <WorkspaceModelPicker
          workspaceId={workspaceId}

          value={selectedModel}
          onChange={setSelectedModel}
          allowedAgentIds={eligibleAgents.map((agent) => agent.agentId)}
          variant="composer"
          disabled={validate.isPending || models.isPending}
        />
        <Button
          variant="ghost"
          size="compact"
          className="font-medium text-foreground hover:bg-muted"
          disabled={validate.isPending || !hasModels}
          onClick={submitValidate}
        >
          {validate.isPending ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SparklesIcon data-icon="inline-start" />
          )}
          {validate.isPending ? "Validating..." : "Validate with AI"}
        </Button>
      </div>
      {validate.isError ? (
        <small className="text-destructive">{validate.error.message}</small>
      ) : null}
    </div>
  );
}

function DeleteStoryConfirmationBanner({
  workspaceId,
  path,
  title,
  onCancel,
}: {
  workspaceId: string;
  path: string;
  title: string;
  onCancel: () => void;
}) {
  const client = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const remove = werkli.usePostApiWorkspacesWorkspaceIdStoriesDelete({
    mutation: {
      onSuccess: async () => {
        await Promise.all([
          client.invalidateQueries({
            queryKey:
              werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryKey(
                workspaceId,
              ),
          }),
          client.invalidateQueries({
            queryKey:
              werkli.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(
                workspaceId,
              ),
          }),
          client.invalidateQueries({
            queryKey:
              werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
          }),
        ]);
        await router.navigate({
          to: "/$workspaceSlug/product",
          params: { workspaceSlug },
          search: {},
        });
      },
    },
  });
  return (
    <Alert
      variant="destructive"
      className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <AlertTitle>Delete story</AlertTitle>
        <AlertDescription>
          Remove “{title}” from the context repository. This creates a deletion
          commit and returns you to Stories.
          {remove.isError ? (
            <span className="mt-1 block font-medium">
              {remove.error.message}
            </span>
          ) : null}
        </AlertDescription>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={remove.isPending}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          variant="destructive"
          size="sm"
          disabled={remove.isPending}
          onClick={() => remove.mutate({ workspaceId, data: { path } })}
        >
          {remove.isPending ? "Deleting..." : "Confirm delete"}
        </Button>
      </div>
    </Alert>
  );
}

function artifactInput(data: FormData): DraftArtifactInput {
  const relationships = String(data.get("relationships") ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separator = line.indexOf(":");
      return {
        type: line.slice(0, separator).trim() as ArtifactRelationshipType,
        target: line.slice(separator + 1).trim(),
      };
    });
  return {
    id: String(data.get("id")),
    type: String(data.get("type")) as ArtifactType,
    title: String(data.get("title")),
    status: String(data.get("status")) as ArtifactStatus,
    owners: data.getAll("owner").map(String),
    capabilities: String(data.get("capabilities"))
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean) as Capability[],
    relationships,
    markdown: String(data.get("markdown")),
  };
}

function NewDraftPage() {
  const { workspaceId } = useWorkspaceRoute();
  return <NewDocumentDraftPageView workspaceId={workspaceId} />;
}

function discardStoryRequest(updatedAt?: string) {
  return updatedAt ? { headers: { "If-Match": `"${updatedAt}"` } } : {};
}

function NewStoryPage() {
  const { editId } = newStoryRoute.useParams();
  const { workspaceId } = useWorkspaceRoute();
  const sessionId = useLocation({
    select: (location) => location.state.editorSessionId ?? editId,
  });
  return <StoryEditSession key={`${workspaceId}:${sessionId}`} />;
}

function StoryEditSession() {
  const [generation, setGeneration] = useState(0);
  const [restoredNumber] = useState(
    () => router.state.location.state.savedStoryNumber,
  );
  if (restoredNumber) return <DraftPage draftNumber={String(restoredNumber)} />;
  return (
    <LocalChangeEditor
      key={generation}
      continuingEdit={
        generation > 0 ||
        router.state.location.state.continuedAtTimeOrigin ===
          performance.timeOrigin
      }
      onResume={() => setGeneration((value) => value + 1)}
    />
  );
}

function useInvalidateDraftLists(workspaceId: string) {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({
        queryKey:
          werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
      }),
      client.invalidateQueries({
        queryKey:
          werkli.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(
            workspaceId,
          ),
      }),
    ]);
}

function useStoryViews(
  workspaceId: string,
  enabled: boolean | undefined,
  current: Pick<ContextDraft, "id" | "updatedAt" | "artifact"> | undefined,
  preview?: ContextDraftPreview,
) {
  const [activeStoryFindingId, setActiveStoryFindingId] = useState<
    string | null
  >(null);
  const [storyView, setStoryView] = useState("edit");
  const storyViews: Pick<
    ComponentProps<typeof StoryForm>,
    "activeFindingId" | "onSelectFinding" | "onPreview" | "renderLayout"
  > = {
    activeFindingId: activeStoryFindingId,
    onSelectFinding(id) {
      setActiveStoryFindingId(id);
      setStoryView("review");
    },
    onPreview: () => setStoryView("review"),
    renderLayout: (editor, addFinding, dirty, focusPassage) => (
      <Tabs
        value={storyView}
        onValueChange={(view) => setStoryView(view ?? "edit")}
        className="gap-5"
      >
        {current && (
          <div className="border-b">
            <TabsList variant="line" aria-label="Story views">
              <TabsTrigger value="edit" className="px-3">
                Edit story
                {dirty && storyView === "review" && (
                  <span
                    className="size-2 rounded-full bg-warning"
                    title="Unsaved changes"
                  >
                    <span className="sr-only">Unsaved changes</span>
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="review" className="px-3">
                AI story review
              </TabsTrigger>
            </TabsList>
          </div>
        )}
        <TabsContent value="edit" keepMounted className="max-w-3xl">
          {editor}
        </TabsContent>
        {current && (
          <TabsContent value="review" keepMounted>
            <Suspense fallback={<Skeleton className="h-48 w-full" />}>
              <DraftAiReviewCard
                workspaceId={workspaceId}
                draftId={current.id}
                draftUpdatedAt={current.updatedAt}
                dirty={dirty}
                aiValidationEnabled={enabled === true}
                renderStory={(report, sourcesChanged) => (
                  <StoryPreview
                    workspaceId={workspaceId}
                    artifact={current.artifact}
                    preview={preview}
                    report={report}
                    sourcesChanged={sourcesChanged}
                    isStale={Boolean(
                      report &&
                      (dirty || report.draftUpdatedAt !== current.updatedAt),
                    )}
                    addFinding={addFinding}
                    activeFindingId={activeStoryFindingId}
                    onSelectFinding={setActiveStoryFindingId}
                    onFocusInEditor={(section, quote) => {
                      setStoryView("edit");
                      focusPassage(section, quote);
                    }}
                  />
                )}
              />
            </Suspense>
          </TabsContent>
        )}
      </Tabs>
    ),
  };
  return { storyView, storyViews };
}

function AuthoringBackLink({
  workspaceSlug,
  storySearch,
  documents,
}: {
  workspaceSlug: string;
  documents?: ReturnType<typeof documentFilters> | undefined;
  storySearch?: ReturnType<typeof productSearch>;
}) {
  return (
    <Link
      to={storySearch ? "/$workspaceSlug/product" : "/$workspaceSlug/artifacts"}
      params={{ workspaceSlug }}
      search={storySearch ?? documents ?? documentFilters()}
      className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeftIcon className="size-4" />
      {storySearch ? "All stories" : "All documents"}
    </Link>
  );
}

function LocalChangeEditor({
  continuingEdit,
  onResume,
}: {
  continuingEdit: boolean;
  onResume: () => void;
}) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { editId: routeId } = newStoryRoute.useParams();
  const search = newStoryRoute.useSearch();
  const returnSearch = useLocation({
    select: (location) => productNavigation(location.search),
    structuralSharing: true,
  });
  const draftDestination = useCallback(
    (number: number) => ({
      to: "/$workspaceSlug/drafts/$draftNumber" as const,
      params: { workspaceSlug, draftNumber: String(number) },
      search: returnSearch,
    }),
    [workspaceSlug, returnSearch],
  );
  const savedStory = useLocation({
    select: (location) => location.state.savedStoryNumber,
  });
  const idea = useLocation({
    select: (location) => location.state.productIdea,
  });
  const { data: workspace } = useWorkspace(workspaceId);
  const session = werkli.useGetApiSession(sessionOptions);
  const user = session.data?.user.email;
  const { currentUserHandle, loadingMembers } =
    useWorkspaceMembersDirectory(workspaceId);
  const [initialRouteId] = useState(routeId);
  const [mappedId] = useState(() => {
    try {
      return (
        sessionStorage.getItem(sessionKey(`werkli:story-copy:${routeId}`)) ??
        routeId
      );
    } catch {
      return routeId;
    }
  });
  const recoveredEntry = useMemo(() => {
    if (!user) return;
    const entries = recoverableEdits(workspaceId, user);
    return (
      entries.find((entry) => entry.storageId === mappedId) ??
      entries.find((entry) => entry.storageId === initialRouteId)
    );
  }, [workspaceId, user, initialRouteId, mappedId]);
  const originalId = recoveredEntry?.storageId ?? routeId;
  const recovered = recoveredEntry?.edit;
  const fallbackDraft =
    search.restore && user && !recovered ? search.draftNumber : undefined;
  const fallbackNewDocument = Boolean(search.newDocument && user && !recovered);
  useEffect(() => {
    if (fallbackDraft)
      void router.navigate({
        ...draftDestination(fallbackDraft),
        replace: true,
      });
    else if (fallbackNewDocument)
      void router.navigate({
        to: "/$workspaceSlug/drafts/new",
        params: { workspaceSlug },
        search: returnSearch,
        replace: true,
      });
  }, [
    fallbackDraft,
    draftDestination,
    fallbackNewDocument,
    workspaceSlug,
    returnSearch,
  ]);
  const lastSnapshot = useRecoverySnapshot(
    recovered?.artifact.type === "story" ? undefined : recoveredEntry?.snapshot,
    user && recovered
      ? submissionPending(workspaceId, user, recovered.requestId)
      : null,
    recovered?.artifact.type === "story" ? recoveredEntry?.snapshot : undefined,
  );
  const editId = useDocumentRequestId(
    { workspaceId, user, id: routeId, lastSnapshot },
    routeId !== initialRouteId ? routeId : (recovered?.requestId ?? routeId),
  );
  const { separateRequestId, handleConflict, recoveryExists, resetConflict } =
    useSeparateDraft(
      { workspaceId, user, id: routeId, lastSnapshot },
      recovered?.separateRequestId,
    );
  const [copyId] = useState(createUuid);
  const recoveredDocument =
    recovered?.existing && recovered.artifact.type !== "story"
      ? recovered
      : undefined;
  const path =
    recoveredDocument?.path ??
    search.path ??
    (recovered?.existing ? recovered.path : "");
  const source = werkli.useGetApiWorkspacesWorkspaceIdArtifact(
    workspaceId,
    {
      path,
      ...omitUndefined({
        revision: recoveredDocument?.baseRevision ?? search.revision,
      }),
    },
    { query: { enabled: Boolean(path) } },
  );
  const features = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(workspaceId);
  const repos = werkli.useGetApiWorkspacesWorkspaceIdRepositories(workspaceId);
  const saveDocument = werkli.usePostApiWorkspacesWorkspaceIdDrafts({
    mutation: {
      onMutate: recoveryExists,
      onError: (error, variables, hadRecovery) => {
        if (variables.data.artifact?.type !== "story")
          handleConflict(error.code, variables.data, hadRecovery);
      },
    },
    request: { headers: { "X-Werkli-Story-Autosave": "1" } },
  });
  const checkShared = Boolean(
    !recovered && path && source.data?.artifact?.type === "story",
  );
  const createConflict =
    saveDocument.error?.code === "story_edit_started" ||
    saveDocument.error?.code === "draft_changed";
  const concurrent = werkli.useGetApiWorkspacesWorkspaceIdStoriesDrafts(
    workspaceId,
    {
      query: { enabled: checkShared || createConflict, staleTime: 0 },
    },
  );
  const saveExisting = werkli.usePatchApiWorkspacesWorkspaceIdDraftsDraftId();
  const savedAssistance = useRef<string | undefined>(undefined);
  const [submissionId] = useState(createUuid);
  const [saved, setSaved] = useState<{
    number: number;
    openPublishedStory: boolean;
  }>();
  useEffect(() => {
    if (!saved) return;
    void router.navigate({
      ...draftDestination(saved.number),
      state: { openPublishedStory: saved.openPublishedStory },
      replace: true,
    });
  }, [saved, draftDestination]);
  const newPath = `context/product/stories/story-${editId}.md`;
  const initial =
    recovered || (path ? editableArtifactFields(source.data?.artifact) : null);
  const initialArtifact: DraftArtifactInput | null =
    initial && "artifact" in initial
      ? {
          ...initial.artifact,
          ...(initial.customCapabilities !== undefined && {
            capabilities: initial.customCapabilities
              .split(",")
              .map((value) => value.trim())
              .filter(Boolean) as Capability[],
          }),
        }
      : initial ||
        (path || !user || loadingMembers
          ? null
          : {
              id: `story-${editId}`,
              type: "story",
              title: idea?.title ?? "",
              status: "proposed",
              owners: currentUserHandle ? [currentUserHandle] : [],
              capabilities: ["product"],
              relationships: [],
              markdown: `## Description\n\n${idea ? `${idea.description}\n\n` : ""}## Acceptance criteria\n`,
            });
  const initialChange = initialArtifact && {
    requestId: editId,
    ...omitUndefined({
      mergeReceiptId: recovered?.mergeReceiptId ?? search.mergeReceiptId,
    }),
    existing: recovered?.existing ?? Boolean(path),
    path: recovered?.path || path || newPath,
    baseRevision:
      (recovered && recovered.baseRevision) ||
      source.data?.indexedRevision ||
      repos.data?.find((r) => r.kind === "context")?.revision ||
      "",
    artifact: initialArtifact,
    ...(recovered?.reviewUpdate && { reviewUpdate: recovered.reviewUpdate }),
    ...(recovered?.savedDraft && { savedDraft: recovered.savedDraft }),
  };
  const [change, setChange] = useState<typeof initialChange>(null);
  const [editing, setEditing] = useState(Boolean(recovered || idea));
  if (!change && initialChange?.baseRevision && user) setChange(initialChange);
  const baselineId =
    change?.savedDraft?.id ??
    (change?.artifact.type !== "story"
      ? change?.reviewUpdate?.draftId
      : undefined);
  const latest = werkli.useGetApiWorkspacesWorkspaceIdDraftsDraftId(
    workspaceId,
    baselineId ?? "",
    {
      query: { enabled: Boolean(baselineId), refetchInterval: 5000 },
    },
  );
  const competing =
    change?.savedDraft &&
    latest.data &&
    (latest.data.updatedAt !== change.savedDraft.updatedAt ||
      !["draft", "stale"].includes(latest.data.status));
  const baseChanged =
    change &&
    latest.data &&
    (latest.data.baseRevision !== change.baseRevision ||
      (latest.data.existing ?? true) !== change.existing);
  const separateSave =
    change?.savedDraft &&
    latest.data &&
    (baseChanged ||
      latest.data.reviewUpdate?.head !== change.reviewUpdate?.head);
  const story = change?.artifact.type === "story";
  const restoredNewDocument =
    recovered &&
    !recovered.existing &&
    !recovered.savedDraft &&
    !recovered.reviewUpdate &&
    recovered.artifact.type !== "story";
  useDocumentRecoveryGuard(
    { workspaceId, user, id: routeId, lastSnapshot },
    story || restoredNewDocument || recoveredEntry?.reverted,
  );
  const origin = authoringOrigin(returnSearch, story);
  const { storyViews } = useStoryViews(
    workspaceId,
    workspace?.aiValidationEnabled,
    change?.savedDraft
      ? { ...change.savedDraft, artifact: change.artifact }
      : undefined,
  );
  const storageId = story ? copyId : routeId;
  const receiptStorageId = () =>
    story && !lastSnapshot.current ? originalId : storageId;
  function clearOriginal() {
    if (story && recovered && user)
      return forgetRecoveredStory(workspaceId, user, originalId, recovered);
    return true;
  }
  function discardLocalStory() {
    if (!user) return false;
    const hasCopy = Boolean(lastSnapshot.current);
    if (hasCopy && !clearOriginal()) return false;
    return discardEdit(
      workspaceId,
      user,
      hasCopy ? storageId : originalId,
      hasCopy ? lastSnapshot.current : recoveredEntry?.snapshot,
      lastSnapshot,
    );
  }
  const existingEdit = concurrent.data?.drafts?.find(
    (item) => item.path === change?.path && isSharedStoryEdit(item),
  );
  const openingPublished = checkShared && !editing && !change?.savedDraft;
  const checkingShared =
    openingPublished && (concurrent.isFetching || !concurrent.isSuccess);
  const resumeShared = openingPublished && !checkingShared && existingEdit;
  const interrupted =
    createConflict && existingEdit?.id === editId ? existingEdit : undefined;
  const sharedNumber = resumeShared ? resumeShared.number : undefined;
  useEffect(() => {
    if (!sharedNumber) return;
    void router.navigate({
      ...draftDestination(sharedNumber),
      state: omitUndefined({ storyMergeReceiptId: search.mergeReceiptId }),
      replace: true,
    });
  }, [sharedNumber, search.mergeReceiptId, draftDestination]);
  const requestId = change?.savedDraft?.id === editId ? submissionId : editId;
  const pendingSubmission = usePendingSubmission(workspaceId, user, requestId);
  const awaitingReceipt = Boolean(
    story && user && submissionPending(workspaceId, user, requestId),
  );
  const receiptOnly = recoveredEntry?.reverted ?? false;
  const lookupMarker = useRef<string | null>(null);
  const receipt = useSubmissionStatus(
    workspaceId,
    requestId,
    Boolean(receiptOnly || (competing && (!story || awaitingReceipt))),
    () => {
      lookupMarker.current = user
        ? submissionPending(workspaceId, user, requestId)
        : null;
    },
  );
  const missingReceipt = !receipt.isFetching && receipt.error?.status === 404;
  useEffect(() => {
    if (!user || (!competing && !receiptOnly)) return;
    if (missingReceipt && lookupMarker.current) {
      if (
        lookupMarker.current === submissionPending(workspaceId, user, requestId)
      ) {
        if (
          !receiptOnly &&
          recoveredEntry &&
          recoveredEntry.snapshot === lookupMarker.current &&
          (story
            ? !lastSnapshot.current
            : lastSnapshot.current === recoveredEntry.snapshot) &&
          !lastSnapshot.conflicted &&
          !rememberEdit(workspaceId, user, recoveredEntry.edit, storageId, {
            origin: recoveredEntry.origin,
            lastSnapshot,
          })
        ) {
          retainMissingSubmission(
            workspaceId,
            user,
            lookupMarker.current,
            lastSnapshot,
          );
          return;
        }
        if (!clearSubmission(workspaceId, user, requestId)) return;
        if (receiptOnly && recoveredEntry)
          forgetEdit(workspaceId, user, originalId, recoveredEntry.snapshot);
      }
      lookupMarker.current = null;
    }
  }, [
    workspaceId,
    user,
    requestId,
    competing,
    receiptOnly,
    story,
    lastSnapshot,
    recoveredEntry,
    originalId,
    storageId,
    receipt.isFetching,
    missingReceipt,
  ]);
  useEffect(() => {
    if (
      receiptOnly ||
      !story ||
      !competing ||
      !latest.data ||
      (awaitingReceipt && !missingReceipt)
    )
      return;
    if (editing) return;
    void router.navigate({
      ...draftDestination(latest.data.number),
      replace: true,
    });
  }, [
    story,
    receiptOnly,
    competing,
    editing,
    awaitingReceipt,
    missingReceipt,
    user,
    workspaceId,
    requestId,
    latest.data,
    draftDestination,
  ]);
  const reviewId = change?.reviewUpdate?.draftId;
  const target = useReviewTarget(workspaceId, reviewId);
  const reviewDraft = target.data;
  const pendingRecovery = usePendingDraftRecoveries(
    workspaceId,
    story ? undefined : user,
    requestId,
  ).get(change?.savedDraft?.id ?? "");
  const mergedReview =
    reviewId && reviewDraft?.review?.state === "merged"
      ? reviewDraft
      : undefined;
  const reviewNotice =
    reviewId && reviewDraft && !canUpdateReview(reviewDraft)
      ? mergedReview
        ? "The review was merged."
        : reviewDraft.review?.state === "closed"
          ? "The review is closed."
          : "This review is unavailable for updates."
      : undefined;
  const saveLabel =
    separateSave || separateRequestId || reviewNotice
      ? "Save as separate draft"
      : "Save draft";
  const staleStory =
    story &&
    (saveDocument.error?.code === "stale_base" ||
      saveExisting.error?.code === "stale_base");
  const saveBlocked = Boolean(
    pendingRecovery ||
    (story && reviewNotice) ||
    (reviewId && (!reviewDraft || target.isError)) ||
    staleStory ||
    interrupted ||
    competing ||
    (change?.savedDraft && !latest.data),
  );
  const invalidateDraftLists = useInvalidateDraftLists(workspaceId);
  const discard = werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdAbandon({
    request: discardStoryRequest(change?.savedDraft?.updatedAt),
    mutation: {
      onError: () => void latest.refetch(),
      onSuccess: (result) => {
        queryClient.setQueryData(
          werkli.getGetApiWorkspacesWorkspaceIdDraftsDraftIdQueryKey(
            workspaceId,
            String(result.number),
          ),
          result,
        );
        done(result.number, false);
      },
    },
  });
  const title = `${path ? "Edit" : "New"} ${story ? "story" : "document"}`;
  const error =
    discard.error ??
    saveExisting.error ??
    (saveDocument.error?.code === "related_work_changed"
      ? null
      : saveDocument.error) ??
    latest.error ??
    (!recovered ? source.error : null);
  const done = (number: number, submitted = true) => {
    void invalidateDraftLists();
    clearOriginal();
    if (user) forgetEdit(workspaceId, user, storageId, lastSnapshot);
    setSaved({
      number,
      openPublishedStory: Boolean(
        submitted &&
        story &&
        change?.existing &&
        workspace?.contextPublicationMode === "direct",
      ),
    });
  };
  async function save(
    artifact: DraftArtifactInput,
    isCurrent: () => boolean = () => true,
    assistance?: LocalContextEdit["assistance"],
    confirmedRelated?: string,
  ) {
    if (!change || saveBlocked) return;
    const saved =
      change.savedDraft &&
      !reviewNotice &&
      (!separateSave || (story && !change.reviewUpdate))
        ? await saveExisting.mutateAsync(
            {
              workspaceId,
              draftId: change.savedDraft.id,
              data: omitUndefined({
                ...artifact,
                ...(separateSave && {
                  rebase: {
                    baseRevision: change.baseRevision,
                    existing: change.existing,
                  },
                }),
                mergeReceiptId: latest.data?.mergeReceipt
                  ? undefined
                  : change.mergeReceiptId,
                assistance:
                  savedAssistance.current === assistance?.signature
                    ? undefined
                    : assistance,
                expectedUpdatedAt: change.savedDraft.updatedAt,
              }),
            },
            { onError: () => void latest.refetch() },
          )
        : await saveDocument.mutateAsync(
            {
              workspaceId,
              data: {
                path: change.path,
                requestId: separateRequestId ?? editId,
                ...(assistance && { assistance }),
                ...(confirmedRelated && { confirmedRelated }),
                baseRevision:
                  mergedReview?.publishedRevision ?? change.baseRevision,
                ...omitUndefined({ mergeReceiptId: change.mergeReceiptId }),
                ...omitUndefined({
                  reviewUpdate: reviewNotice ? undefined : change.reviewUpdate,
                }),
                ...(mergedReview || change.existing
                  ? { existing: true as const }
                  : {}),
                artifact: omitUndefined(artifact),
              },
            },
            {
              onError: () => {
                if (story) void concurrent.refetch();
              },
            },
          );
    if (!story) {
      done(saved.number, false);
    } else {
      const savedDraft = { id: saved.id, updatedAt: saved.updatedAt };
      await Promise.all(
        [saved.id, String(saved.number)].map(async (id) => {
          const queryKey =
            werkli.getGetApiWorkspacesWorkspaceIdDraftsDraftIdQueryKey(
              workspaceId,
              id,
            );
          await queryClient.cancelQueries({ queryKey });
          queryClient.setQueryData(queryKey, saved);
        }),
      );
      const { mergeReceiptId: _receipt, ...savedChange } = change;
      savedAssistance.current = assistance?.signature;
      setChange({ ...savedChange, artifact, savedDraft });
      setEditing(!isCurrent());
      clearOriginal();
      if (user)
        reconcileStorySave(
          workspaceId,
          user,
          storageId,
          savedDraft,
          isCurrent(),
          lastSnapshot,
          savedAssistance.current,
        );
      if (
        (!change.savedDraft ||
          search.restore ||
          !router.state.location.state.savedStoryNumber) &&
        router.state.location.pathname.endsWith(`/${routeId}`)
      ) {
        void router.navigate({
          to: "/$workspaceSlug/changes/$editId",
          params: { workspaceSlug, editId: routeId },
          search: { ...returnSearch, ...search },
          state: {
            storySubmissionId: saved.id === editId ? submissionId : editId,
            savedStoryNumber: saved.number,
          },
          mask: {
            ...draftDestination(saved.number),
            state: {
              storySubmissionId: saved.id === editId ? submissionId : editId,
            },
            unmaskOnReload: true,
          },
          replace: true,
          resetScroll: false,
        });
      }
    }
    if (story) void invalidateDraftLists();
  }
  const cache = (
    artifact: DraftArtifactInput,
    assistance?: LocalContextEdit["assistance"],
  ) => {
    if (!user || !change) return;
    const kept = rememberEdit(
      workspaceId,
      user,
      {
        ...change,
        artifact,
        separateRequestId,
        assistance:
          assistance?.signature === savedAssistance.current
            ? undefined
            : assistance,
        requestId: submissionPending(workspaceId, user, requestId)
          ? requestId
          : editId,
      },
      storageId,
      { lastSnapshot, origin },
    );
    if (kept && story) {
      try {
        sessionStorage.setItem(
          sessionKey(`werkli:story-copy:${routeId}`),
          storageId,
        );
      } catch {
        return;
      }
      clearOriginal();
    }
  };
  function resumeStory(
    next: Omit<LocalContextEdit, "requestId">,
    separate = false,
  ) {
    const id = createUuid();
    if (
      !user ||
      !rememberEdit(
        workspaceId,
        user,
        { ...next, requestId: separate || next.existing ? id : editId },
        id,
        { origin },
      )
    )
      return;
    clearOriginal();
    forgetEdit(workspaceId, user, storageId, lastSnapshot);
    void router.navigate({
      to: "/$workspaceSlug/changes/$editId",
      params: { workspaceSlug, editId: id },
      search: restoreEditSearch(),
      state: { continuedAtTimeOrigin: performance.timeOrigin },
      replace: true,
      ignoreBlocker: true,
    });
  }
  function acceptSharedBaseline(shared: ContextDraft) {
    if (!change) return;
    setChange({
      ...change,
      artifact: shared.artifact,
      savedDraft: { id: shared.id, updatedAt: shared.updatedAt },
    });
    saveDocument.reset();
    saveExisting.reset();
  }
  const updatedDraft =
    change?.savedDraft &&
    !story &&
    !separateSave &&
    (!competing || missingReceipt) &&
    latest.data?.status === "draft"
      ? latest.data
      : undefined;
  const submitAction = (
    artifact: DraftArtifactInput,
    assistance?: LocalContextEdit["assistance"],
  ) =>
    pendingRecovery && !pendingSubmission && !receiptOnly ? (
      <Link
        className={buttonVariants()}
        to="/$workspaceSlug/changes/$editId"
        params={{ workspaceSlug, editId: pendingRecovery }}
        search={restoreEditSearch()}
      >
        Check submission status
      </Link>
    ) : reviewId &&
      (!reviewDraft || target.isError) &&
      !pendingSubmission &&
      !receiptOnly ? (
      <ReviewLookupStatus target={target} />
    ) : !receiptOnly && interrupted && change ? (
      <section aria-label="Compare shared changes">
        <ChangeComparison
          before={interrupted.artifact}
          after={artifact}
          previousLabel="Latest shared changes"
        />
        <Button type="button" onClick={() => acceptSharedBaseline(interrupted)}>
          Use my version on retry
        </Button>
      </section>
    ) : receiptOnly ||
      (competing && (!story || awaitingReceipt) && !missingReceipt) ? (
      <div role="status">
        {receipt.isSuccess && !receipt.isFetching ? (
          <Button
            type="button"
            onClick={() => {
              if (
                user &&
                keepEditsAfterSubmission(
                  workspaceId,
                  user,
                  requestId,
                  receiptStorageId(),
                  lastSnapshot,
                  lookupMarker.current,
                )
              ) {
                if (!clearSubmission(workspaceId, user, requestId)) return;
                done(receipt.data.number);
              }
            }}
          >
            View submission
          </Button>
        ) : receipt.isError ? (
          <>
            <p>{receipt.error.message}</p>
            <Button type="button" onClick={() => void receipt.refetch()}>
              Check submission status
            </Button>
          </>
        ) : (
          "Checking submission status..."
        )}
      </div>
    ) : competing && latest.data && user ? (
      <section
        className="w-full flex flex-col gap-3"
        aria-label="Compare shared draft"
      >
        <h2 className="font-semibold">
          {story ? "Another editor saved changes" : "The shared draft changed"}
        </h2>
        <ChangeComparison
          before={latest.data.artifact}
          after={artifact}
          previousLabel={
            story ? "Latest shared changes" : "Latest shared draft"
          }
        />
        {story &&
          editing &&
          latest.data.status === "draft" &&
          !separateSave && (
            <Button
              type="button"
              disabled={saveExisting.isPending}
              onClick={() => acceptSharedBaseline(latest.data!)}
            >
              Replace shared changes with my version
            </Button>
          )}
        {story &&
          latest.data.status === "published" &&
          latest.data.publishedRevision && (
            <Button
              type="button"
              onClick={() => {
                const published = latest.data;
                if (!published?.publishedRevision) return;
                resumeStory({
                  existing: true,
                  path: published.path,
                  baseRevision: published.publishedRevision,
                  artifact,
                });
              }}
            >
              Continue editing the published story
            </Button>
          )}
        {story ? (
          <Button
            type="button"
            onClick={() => {
              if (!discardLocalStory()) return;
              void router.navigate({
                ...draftDestination(latest.data!.number),
                replace: true,
                ignoreBlocker: true,
              });
            }}
          >
            Discard my edits and open shared changes
          </Button>
        ) : (
          <Button
            type="button"
            onClick={() => {
              const {
                savedDraft: _savedDraft,
                reviewUpdate: _reviewUpdate,
                ...originalProposal
              } = change;
              const separate = mergedReview?.publishedRevision
                ? {
                    ...originalProposal,
                    existing: true,
                    baseRevision: mergedReview.publishedRevision,
                  }
                : originalProposal;
              const currentCopy = localEdits(workspaceId, user).find(
                (entry) => entry.storageId === storageId,
              );
              if (
                !currentCopy ||
                currentCopy.snapshot !== lastSnapshot.current
              ) {
                const requestId = createUuid();
                if (
                  !rememberEdit(
                    workspaceId,
                    user,
                    { ...separate, artifact, requestId },
                    requestId,
                    { origin },
                  )
                )
                  return;
                void router.navigate({
                  to: "/$workspaceSlug/changes/$editId",
                  params: { workspaceSlug, editId: requestId },
                  search: restoreEditSearch(),
                  state: { continuedAtTimeOrigin: performance.timeOrigin },
                  replace: true,
                  ignoreBlocker: true,
                });
                return;
              }
              if (
                rememberEdit(
                  workspaceId,
                  user,
                  { ...separate, artifact },
                  storageId,
                  { lastSnapshot, origin },
                )
              )
                onResume();
            }}
          >
            Continue as a separate proposal
          </Button>
        )}
      </section>
    ) : (
      change && (
        <>
          {updatedDraft &&
            !documentChanges(
              updatedDraft.artifact,
              documentFields(artifact),
            ) && (
              <Link
                className="font-medium text-primary underline"
                {...draftDestination(updatedDraft.number)}
              >
                Open saved draft
              </Link>
            )}
          {mergedReview && (
            <ChangeComparison before={mergedReview.artifact} after={artifact} />
          )}
          {reviewNotice &&
            !pendingSubmission &&
            (story || saveDocument.error?.code === "stale_base") && (
              <>
                {story && <p role="status">{reviewNotice}</p>}
                <Button
                  type="button"
                  onClick={() =>
                    resumeStory(
                      {
                        artifact,
                        path: change.path,
                        existing: mergedReview ? true : change.existing,
                        baseRevision:
                          mergedReview?.publishedRevision ??
                          change.baseRevision,
                        ...omitUndefined({ assistance }),
                      },
                      true,
                    )
                  }
                >
                  Continue as a separate proposal
                </Button>
              </>
            )}
          <SubmitContextChange
            lastSnapshot={lastSnapshot}
            workspaceId={workspaceId}
            {...change}
            getRecoveryId={receiptStorageId}
            reviewOnly={Boolean(separateRequestId) || Boolean(reviewNotice)}
            compareSeparate={
              saveDocument.error?.code === "stale_base"
                ? separateRequestId
                : undefined
            }
            publishedRevision={mergedReview?.publishedRevision ?? undefined}
            requestId={requestId}
            artifact={artifact}
            mode={workspace?.contextPublicationMode}
            onSubmitted={done}
            {...(staleStory && {
              onRebase: (next) =>
                resumeStory({ ...next, ...omitUndefined({ assistance }) }),
            })}
            {...(requestId === editId && { onResume })}
          />
        </>
      )
    );
  const domain = change && editDomain(change);
  const allowed = workspace?.actions.some(
    (action) => action === `${domain}.use`,
  );
  if (allowed && receiptOnly && change)
    return (
      <WorkspaceShell
        workspace={workspace}
        active={origin}
        title="Submission status"
      >
        <section className={pagePad}>
          <AuthoringBackLink
            workspaceSlug={workspaceSlug}
            documents={returnSearch.documents}
            {...(origin === "product" && {
              storySearch: productSearch(returnSearch),
            })}
          />
          <h1 className={`${pageTitle} mb-4`}>{change.artifact.title}</h1>
          {missingReceipt ? (
            <>
              <p role="status">No submission was found.</p>
              {change.savedDraft && latest.isError && (
                <Button onClick={() => void latest.refetch()}>
                  Retry loading draft
                </Button>
              )}
              {change.savedDraft && latest.data && (
                <Link
                  className="font-medium text-primary underline"
                  {...draftDestination(latest.data.number)}
                >
                  Open saved draft
                </Link>
              )}
            </>
          ) : (
            submitAction(change.artifact)
          )}
        </section>
      </WorkspaceShell>
    );
  if (allowed && restoredNewDocument)
    return (
      <NewDocumentDraftPageView
        workspaceId={workspaceId}
        initial={recovered}
        initialSnapshot={recoveredEntry?.snapshot}
        recoveryId={routeId}
        continuingEdit={continuingEdit}
        onResume={onResume}
        key={initialRouteId}
      />
    );
  function documentBaseline() {
    if (!change) return null;
    if (!recovered) return change.artifact;
    if (change.savedDraft)
      return !competing &&
        !separateSave &&
        latest.data?.updatedAt === change.savedDraft.updatedAt
        ? latest.data.artifact
        : null;
    if (change.reviewUpdate)
      return !baseChanged &&
        latest.data?.review?.head.revision === change.reviewUpdate.head
        ? latest.data.artifact
        : null;
    return source.data?.indexedRevision === change.baseRevision
      ? editableArtifactFields(source.data.artifact)
      : null;
  }
  if (fallbackDraft || fallbackNewDocument) return null;
  function syncDocument(artifact: DraftArtifactInput, dirty: boolean) {
    if (!user || !change) return;
    if (dirty) return cache(artifact);
    const shared =
      competing && !pendingSubmission && !pendingRecovery
        ? updatedDraft
        : undefined;
    const refresh =
      shared && documentChanges(shared.artifact, documentFields(artifact));
    if (shared && !refresh) acceptSharedBaseline(shared);
    if (saveDocument.isError) saveDocument.reset();
    if (saveExisting.isError) saveExisting.reset();
    forgetRevertedEdit(
      { workspaceId, user, id: storageId, lastSnapshot, requestId },
      (replaced) => {
        if (shared && refresh) {
          void router.navigate({
            ...draftDestination(shared.number),
            replace: true,
          });
          return;
        }
        if (
          (separateRequestId || replaced) &&
          (baselineId ? latest.data : change.existing)
        ) {
          const next = createUuid();

          resetConflict();
          void router.navigate({
            to: "/$workspaceSlug/changes/$editId",
            params: { workspaceSlug, editId: next },
            search: {
              ...returnSearch,
              ...(baselineId && latest.data
                ? { restore: true as const, draftNumber: latest.data.number }
                : {
                    path: change.path,
                    revision: change.baseRevision,
                    ...omitUndefined({ mergeReceiptId: change.mergeReceiptId }),
                  }),
            },
            state: (previous) => ({
              ...previous,
              editorSessionId: previous.editorSessionId ?? routeId,
            }),
            replace: true,
            resetScroll: false,
          });
          return;
        }
        if (!recovered || routeId !== initialRouteId) return;
        const target = baselineId
          ? latest.data &&
            !search.draftNumber && {
              restore: true,
              draftNumber: latest.data.number,
            }
          : recoveredDocument &&
            (search.restore || search.revision !== change.baseRevision) && {
              path: change.path,
              revision: change.baseRevision,
            };
        if (target)
          void router.navigate({
            to: "/$workspaceSlug/changes/$editId",
            params: { workspaceSlug, editId: routeId },
            search: { ...returnSearch, ...target },
            replace: true,
            resetScroll: false,
          });
      },
    );
  }
  if (resumeShared) return null;
  const inStories = origin === "product";
  return (
    <WorkspaceShell workspace={workspace} active={origin} title={title}>
      {error && <ErrorAlert message={error.message} />}
      {(checkingShared || createConflict) && concurrent.error && (
        <ErrorAlert
          title="Could not load shared changes"
          message={concurrent.error.message}
          onRetry={() => void concurrent.refetch()}
        />
      )}
      {createConflict &&
        concurrent.data?.drafts
          ?.filter(
            (item) => item.path === change?.path && isSharedStoryEdit(item),
          )
          .map((item) => (
            <Link
              key={item.id}
              {...draftDestination(item.number)}
              target="_blank"
            >
              Open shared changes in a new tab
            </Link>
          ))}
      {workspace && change && !allowed && (
        <p>You do not have permission to edit this document.</p>
      )}
      {search.restore && user && !recovered && (
        <p>These unsaved edits are no longer available on this device.</p>
      )}
      {allowed &&
        !checkingShared &&
        change &&
        user &&
        !saved &&
        (!search.restore || recovered) && (
          <section className={`${pagePad} w-full max-w-[52rem]`}>
            <AuthoringBackLink
              workspaceSlug={workspaceSlug}
              documents={returnSearch.documents}
              {...(inStories && { storySearch: productSearch(returnSearch) })}
            />
            <h1 className={`${pageTitle} mb-4`}>{title}</h1>
            {story && latest.data?.mergeReceipt && (
              <DraftMergeReceipt receipt={latest.data.mergeReceipt} />
            )}
            {story && recovered && !continuingEdit && !savedStory && (
              <p
                role="status"
                className="mb-4 border-s-2 border-warning ps-3 text-sm"
              >
                Werkli restored your edits from this device.
              </p>
            )}
            <fieldset
              className="min-w-0"
              disabled={
                !story && (saveDocument.isPending || saveExisting.isPending)
              }
            >
              {story ? (
                <StoryForm
                  key={editId}
                  {...storyViews}
                  workspaceId={workspaceId}
                  draft={{
                    ...change,
                    ...omitUndefined({
                      id: change.savedDraft?.id,
                      number: latest.data?.number,
                    }),
                  }}
                  initialDirty={Boolean(recovered || idea)}
                  suggestId={
                    workspace?.aiValidationEnabled ? editId : undefined
                  }
                  authoring={
                    !change.existing &&
                    (!recovered?.savedDraft ||
                      recovered.savedDraft.id === editId) &&
                    !change.reviewUpdate
                      ? {
                          requestId: editId,
                          assistance: recovered?.assistance,
                          enabled: workspace?.aiValidationEnabled === true,
                        }
                      : undefined
                  }
                  features={features.data}
                  featureError={features.error}
                  pending={discard.isPending}
                  {...(!saveBlocked &&
                    !awaitingReceipt &&
                    (editing || change.savedDraft) && {
                      onDelete: () => {
                        if (change.savedDraft) {
                          discard.mutate({
                            workspaceId,
                            draftId: change.savedDraft.id,
                          });
                        } else {
                          if (!discardLocalStory()) return;
                          void router.navigate({
                            to: inStories
                              ? "/$workspaceSlug/product"
                              : "/$workspaceSlug/artifacts",
                            params: { workspaceSlug },
                            search:
                              returnSearch.documents ??
                              productSearch(returnSearch),
                            replace: true,
                            ignoreBlocker: true,
                          });
                        }
                      },
                    })}
                  publicationMode={workspace?.contextPublicationMode}
                  renderSubmission={submitAction}
                  onDraftChange={cache}
                  onChange={(fields) => {
                    setEditing(Boolean(fields));
                    if (!fields && user)
                      forgetRevertedEdit({
                        requestId,
                        workspaceId,
                        user,
                        id: storageId,
                        lastSnapshot,
                      });
                  }}
                  onSave={save}
                  saveDisabled={saveBlocked || awaitingReceipt}
                />
              ) : (
                <LocalDocumentForm
                  key={initialRouteId}
                  suggestEnabled={workspace?.aiValidationEnabled === true}
                  workspaceId={workspaceId}
                  change={change}
                  pendingSubmission={
                    pendingSubmission || Boolean(pendingRecovery)
                  }
                  restored={Boolean(recovered && !continuingEdit)}
                  baseline={documentBaseline()}
                  reviewNotice={reviewNotice}
                  updatedDraft={updatedDraft?.artifact}
                  onChange={syncDocument}
                  onSave={(artifact) => void save(artifact).catch(() => {})}
                  saving={
                    saveDocument.isPending ||
                    saveExisting.isPending ||
                    saveBlocked
                  }
                  saveLabel={saveLabel}
                  separateRetry={Boolean(separateRequestId)}
                  submitAction={submitAction}
                />
              )}
            </fieldset>
          </section>
        )}
    </WorkspaceShell>
  );
}

function LocalDocumentForm({
  pendingSubmission,
  separateRetry,
  baseline: loadedBaseline,
  reviewNotice,
  updatedDraft,
  restored,
  suggestEnabled,
  workspaceId,
  change,
  onChange,
  onSave,
  saving,
  saveLabel,
  submitAction,
}: {
  suggestEnabled: boolean;
  workspaceId: string;
  change: LocalContextEdit;
  baseline: DraftArtifactInput | null;
  reviewNotice: string | undefined;
  updatedDraft: DraftArtifactInput | undefined;
  restored: boolean;
  onChange: (artifact: DraftArtifactInput, dirty: boolean) => void;
  onSave: (artifact: DraftArtifactInput) => void;
  saving: boolean;
  saveLabel: string;
  pendingSubmission: boolean;
  separateRetry: boolean;
  submitAction: (artifact: DraftArtifactInput) => React.ReactNode;
}) {
  const [baseline, setBaseline] = useState(loadedBaseline);
  if (!baseline && loadedBaseline) setBaseline(loadedBaseline);
  const [artifact, setArtifact] = useState(change.artifact);
  const form = useRef<HTMLFormElement>(null);
  const matchesLatest =
    updatedDraft && !documentChanges(updatedDraft, documentFields(artifact));
  if (matchesLatest && baseline !== artifact) setBaseline(artifact);
  const dirty =
    !matchesLatest &&
    (!baseline || Boolean(documentChanges(baseline, documentFields(artifact))));
  const shared = !dirty && Boolean(change.savedDraft || change.reviewUpdate);
  const saveDisabled =
    pendingSubmission ||
    saving ||
    (separateRetry && !dirty) ||
    (shared && Boolean(change.savedDraft) && !reviewNotice);
  const syncLocalEdit = useEffectEvent(onChange);
  useEffect(() => {
    if (!dirty || artifact !== change.artifact) syncLocalEdit(artifact, dirty);
  }, [
    artifact,
    change.artifact,
    dirty,
    matchesLatest,
    updatedDraft,
    pendingSubmission,
  ]);
  return (
    <form
      ref={form}
      noValidate
      onChange={(event) =>
        setArtifact(artifactInput(new FormData(event.currentTarget)))
      }
      onSubmit={(event) => {
        event.preventDefault();
        if (!saveDisabled) onSave(artifact);
      }}
    >
      {suggestEnabled && (
        <DocumentEdits
          form={form}
          artifact={artifact}
          workspaceId={workspaceId}
          requestId={change.requestId}
          baseRevision={change.baseRevision}
          disabled={saving}
          onEdit={() => setArtifact(artifactInput(new FormData(form.current!)))}
        />
      )}
      <p role="status" className="mb-4 text-sm text-muted-foreground">
        {reviewNotice && `${reviewNotice} `}
        {reviewNotice && pendingSubmission
          ? "Check submission status before saving a separate draft."
          : dirty
            ? restored && artifact === change.artifact
              ? pendingSubmission
                ? "Werkli restored your submission. Check its status before publishing again."
                : "Werkli restored your unsaved edits from this device."
              : "Unsaved edits"
            : separateRetry
              ? "Make an edit to save a separate draft."
              : reviewNotice
                ? "You can save a separate draft."
                : shared && !loadedBaseline && !matchesLatest
                  ? "No local edits since you opened this version."
                  : change.savedDraft
                    ? "Matches the saved draft."
                    : change.reviewUpdate
                      ? "Matches the version in review."
                      : "Save a draft to share edits with workspace editors."}
      </p>
      <ArtifactFields
        workspaceId={workspaceId}
        artifact={artifact}
        owners={artifact.owners}
        relationships={artifact.relationships}
        onOwnersChange={(owners) => setArtifact({ ...artifact, owners })}
        onRelationshipsChange={(relationships) =>
          setArtifact({ ...artifact, relationships })
        }
      />
      <div className="mt-4 flex flex-wrap gap-3">
        <Button
          type="submit"
          variant={shared ? "outline" : "default"}
          disabled={saveDisabled}
        >
          {saveLabel}
        </Button>
        {submitAction(artifact)}
      </div>
    </form>
  );
}

function formatRelationships(
  relationships: DraftArtifactInput["relationships"],
) {
  return relationships
    .map(({ type, target }) => `${type}: ${target}`)
    .join("\n");
}

function documentFields(artifact: DraftArtifactInput) {
  return {
    ...artifact,
    owners: artifact.owners.join(", "),
    relationships: formatRelationships(artifact.relationships),
    capabilities: artifact.capabilities.join(", "),
    markdown: artifact.markdown.replace(/\r\n?/g, "\n"),
  };
}

function documentChanges(
  baseline: DraftArtifactInput,
  fields: Record<string, unknown>,
) {
  const saved: Record<string, unknown> = documentFields(baseline);
  const changes = Object.entries(fields).filter(
    ([name, value]) => value !== saved[name],
  );
  return changes.length ? Object.fromEntries(changes) : undefined;
}

function DocumentEdits({
  form,
  artifact,
  onEdit,
  ...props
}: Omit<
  React.ComponentProps<typeof ProposedEdits>,
  "type" | "fields" | "apply" | "inputs"
> & {
  form: React.RefObject<HTMLFormElement | null>;
  artifact: DraftArtifactInput;
  onEdit: () => void;
}) {
  return (
    <div className="mb-4">
      <ProposedEdits
        {...props}
        inputs={{ "draft-title": "title", "draft-markdown": "markdown" }}
        key={artifact.type}
        type={artifact.type}
        fields={{ title: artifact.title, markdown: artifact.markdown }}
        apply={(field, value) => {
          const input = form.current?.elements.namedItem(field);
          if (
            input instanceof HTMLInputElement ||
            input instanceof HTMLTextAreaElement
          ) {
            input.value = value;
            onEdit();
          }
        }}
      />
    </div>
  );
}

function ArtifactFields({
  workspaceId,
  artifact,
  owners: controlledOwners,
  onOwnersChange,
  relationships: controlledRelationships,
  onRelationshipsChange,
}: {
  workspaceId: string;
  artifact?: DraftArtifactInput;
  owners?: DraftArtifactInput["owners"];
  onOwnersChange?: (next: DraftArtifactInput["owners"]) => void;
  relationships?: DraftArtifactInput["relationships"];
  onRelationshipsChange?: (next: DraftArtifactInput["relationships"]) => void;
}) {
  const [uncontrolledOwners, setUncontrolledOwners] = useState<
    DraftArtifactInput["owners"]
  >(artifact?.owners ?? []);
  const [uncontrolledRelationships, setUncontrolledRelationships] = useState<
    DraftArtifactInput["relationships"]
  >(artifact?.relationships ?? []);
  const owners = controlledOwners ?? uncontrolledOwners;
  const setOwners = onOwnersChange ?? setUncontrolledOwners;
  const relationships = controlledRelationships ?? uncontrolledRelationships;
  const setRelationships =
    onRelationshipsChange ?? setUncontrolledRelationships;
  return (
    <FieldGroup>
      {!artifact ? (
        <Field>
          <FieldLabel htmlFor="draft-path">Repository path</FieldLabel>
          <Input
            id="draft-path"
            name="path"
            placeholder="context/product/features/checkout.md"
            required
          />
        </Field>
      ) : null}
      <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="draft-title">Title</FieldLabel>
          <Input
            id="draft-title"
            name="title"
            defaultValue={artifact?.title ?? ""}
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="draft-id">Stable ID</FieldLabel>
          <Input
            id="draft-id"
            name="id"
            defaultValue={artifact?.id ?? ""}
            pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
            required
          />
        </Field>
      </FieldGroup>
      <Field>
        <FieldLabel htmlFor="draft-markdown">Markdown body</FieldLabel>
        <MarkdownSource
          id="draft-markdown"
          name="markdown"
          defaultValue={artifact?.markdown}
          required
        />
      </Field>
      <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="draft-type">Type</FieldLabel>
          <NativeSelect
            id="draft-type"
            name="type"
            defaultValue={artifact?.type ?? "feature"}
          >
            {artifactTypes.map((type) => (
              <NativeSelectOption key={type} value={type}>
                {type.replaceAll("-", " ")}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="draft-status">Artifact status</FieldLabel>
          <NativeSelect
            id="draft-status"
            name="status"
            defaultValue={artifact?.status ?? "proposed"}
          >
            {artifactStatuses.map((status) => (
              <NativeSelectOption key={status} value={status}>
                {status}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      </FieldGroup>
      <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="draft-owners">Owners</FieldLabel>
          {owners.map((owner) => (
            <input key={owner} type="hidden" name="owner" value={owner} />
          ))}
          <OwnerPicker
            workspaceId={workspaceId}
            value={owners}
            onChange={setOwners}
            id="draft-owners"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="draft-capabilities">Capabilities</FieldLabel>
          <Input
            id="draft-capabilities"
            name="capabilities"
            defaultValue={artifact?.capabilities.join(", ") ?? "product"}
            placeholder="product"
            required
          />
        </Field>
      </FieldGroup>
      <Field>
        <FieldLabel htmlFor="draft-relationships">Relationships</FieldLabel>
        {workspaceId ? (
          <>
            <input
              type="hidden"
              name="relationships"
              value={relationships
                .map(({ type, target }) => `${type}: ${target}`)
                .join("\n")}
            />
            <RelationshipPicker
              workspaceId={workspaceId}
              value={relationships}
              onChange={setRelationships}
            />
          </>
        ) : (
          <Textarea
            id="draft-relationships"
            name="relationships"
            className="min-h-28 font-mono text-xs"
            defaultValue={artifact?.relationships
              .map(({ type, target }) => `${type}: ${target}`)
              .join("\n")}
            placeholder="implements: requirement-checkout"
          />
        )}
      </Field>
    </FieldGroup>
  );
}

function DraftRoutePage() {
  const { workspaceId } = useWorkspaceRoute();
  const { draftNumber } = draftRoute.useParams();
  return (
    <DraftPage
      key={`${workspaceId}:${draftNumber}`}
      draftNumber={draftNumber}
    />
  );
}

function DraftPage({ draftNumber }: { draftNumber: string }) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const receiptId = useLocation({
    select: (location) => location.state.storyMergeReceiptId,
  });
  const { search: routeSearch, state } = useLocation();
  const returnFilters = useMemo(
    () => productNavigation(routeSearch),
    [routeSearch],
  );
  const [openPublishedStory, setOpenPublishedStory] = useState(
    () => router.state.location.state.openPublishedStory === true,
  );
  const { data: workspace } = useWorkspace(workspaceId);
  const client = useQueryClient();
  const draft = werkli.useGetApiWorkspacesWorkspaceIdDraftsDraftId(
    workspaceId,
    draftNumber,
    {
      query: {
        staleTime: 0,
        refetchInterval: (query) =>
          query.state.data?.status === "publishing" ||
          query.state.data?.publicationError === "checking_branch" ||
          query.state.data?.publicationError === "branch_unavailable" ||
          query.state.data?.status === "reviewing" ||
          query.state.data?.review?.state === "unavailable"
            ? 1_500
            : query.state.data?.status === "draft"
              ? 5000
              : false,
      },
    },
  );
  const draftId = draft.data?.id ?? draftNumber;
  const [preview, setPreview] = useState<ContextDraftPreview>();
  const session = werkli.useGetApiSession(sessionOptions);
  const localUser = session.data?.user.email;
  const [submissionId, setSubmissionId] = useState(
    () => router.state.location.state.storySubmissionId ?? createUuid(),
  );
  const reviewId = draft.data?.reviewUpdate?.draftId;
  const reviewTarget = useReviewTarget(workspaceId, reviewId);
  const draftSnapshot = useRecoverySnapshot();
  const pendingRecovery = usePendingDraftRecoveries(
    workspaceId,
    draft.data?.artifact.type === "story" ? undefined : localUser,
    submissionId,
  ).get(draftId);
  const pendingSubmission = usePendingSubmission(
    workspaceId,
    localUser,
    submissionId,
  );
  useDocumentRecoveryGuard(
    {
      workspaceId,
      user: localUser,
      id: submissionId,
      lastSnapshot: draftSnapshot,
    },
    draft.data?.artifact.type === "story",
  );
  const [storyRecoveryId, setStoryRecoveryId] = useState(createUuid);
  const recoveryId =
    draft.data?.artifact.type === "story" ? storyRecoveryId : submissionId;
  const [liveArtifact, setLiveArtifact] = useState<DraftArtifactInput>();
  const [editedDraft, setEditedDraft] = useState<{
    base: ContextDraft;
    fields: Record<string, unknown>;
    artifact?: DraftArtifactInput;
    resolution?: DraftArtifactInput;
    attemptedSections?: Set<string>;
  }>();
  const draftKey = werkli.getGetApiWorkspacesWorkspaceIdDraftsDraftIdQueryKey(
    workspaceId,
    draftNumber,
  );
  const invalidateDraftLists = useInvalidateDraftLists(workspaceId);
  const previewStory =
    werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdPreview({
      mutation: {
        onMutate: () => setPreview(undefined),
        onSuccess: setPreview,
        onError: () => client.invalidateQueries({ queryKey: draftKey }),
      },
    });
  const save = useMutation({
    mutationFn: async (artifact: DraftArtifactInput) => {
      return werkli.patchApiWorkspacesWorkspaceIdDraftsDraftId(
        workspaceId,
        draftId,
        omitUndefined({
          ...artifact,
          expectedUpdatedAt:
            editedDraft?.base.updatedAt ?? draft.data!.updatedAt,
        }),
      );
    },
    onSuccess: async (result) => {
      toast({ title: "Draft saved" });
      if (localUser)
        forgetEdit(workspaceId, localUser, submissionId, draftSnapshot);
      setSubmissionId(createUuid());
      draftSnapshot.current = undefined;
      setEditedDraft(undefined);
      setPreview(undefined);
      client.setQueryData(draftKey, result);
      await Promise.all([
        client.invalidateQueries({ queryKey: draftKey }),
        invalidateDraftLists(),
      ]);
    },
    onError: () => client.invalidateQueries({ queryKey: draftKey }),
  });
  const publish = werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdPublish({
    mutation: {
      onSuccess: (result) => {
        setPreview(undefined);
        client.setQueryData(draftKey, result);
        void invalidateDraftLists();
      },
    },
  });
  const rebase = werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdRebase({
    mutation: {
      onMutate: () => setPreview(undefined),
      onSuccess: (rebased) => {
        client.setQueryData(draftKey, rebased);
        void invalidateDraftLists();
        if (rebased.status === "draft")
          previewStory.mutate({ workspaceId, draftId });
      },
    },
  });
  const resolve = werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdResolve({
    mutation: {
      onMutate: () => setPreview(undefined),
      onSuccess: (resolved) => {
        client.setQueryData(draftKey, resolved);
        void invalidateDraftLists();
        previewStory.mutate({ workspaceId, draftId });
      },
    },
  });
  function submitResolve(artifact: DraftArtifactInput) {
    const request = {
      workspaceId,
      draftId,
      data: {
        targetRevision: draft.data!.conflictRevision!,
        artifact: omitUndefined(artifact),
        restoreDeleted: restoringDeletedStory(draft.data!),
      },
    };
    if (resolve.error?.code === "target_changed") {
      rebase.mutate(
        { ...request, data: { resolution: request.data } },
        { onSuccess: () => resolve.reset() },
      );
    } else {
      resolve.mutate(request);
    }
  }
  const abandon = werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdAbandon({
    request: discardStoryRequest(
      draft.data?.artifact.type === "story" ? draft.data.updatedAt : undefined,
    ),
    mutation: {
      onError: () => client.invalidateQueries({ queryKey: draftKey }),
      onSuccess: (result) => {
        if (localUser)
          forgetEdit(workspaceId, localUser, recoveryId, draftSnapshot);
        setEditedDraft(undefined);
        setLiveArtifact(undefined);
        client.setQueryData(draftKey, result);
        setPreview(undefined);
        void invalidateDraftLists();
      },
    },
  });
  const savedDraftChanged =
    !!draft.data &&
    editedDraft?.base.id === draft.data.id &&
    (draft.data.status !== editedDraft.base.status ||
      draft.data.updatedAt !== editedDraft.base.updatedAt);
  const current = savedDraftChanged ? editedDraft.base : draft.data;
  const origin = authoringOrigin(
    returnFilters,
    current?.artifact.type === "story",
  );
  const backLink = state.returnToGap ? (
    <div className="mb-4">
      <ArtifactReturnLink />
    </div>
  ) : (
    <AuthoringBackLink
      workspaceSlug={workspaceSlug}
      documents={returnFilters.documents}
      {...(origin === "product" && {
        storySearch: productSearch(returnFilters),
      })}
    />
  );
  const mergeReceiptId = current?.mergeReceipt ? undefined : receiptId;
  function markDraftEdited(
    fields?: Record<string, unknown>,
    artifact?: DraftArtifactInput,
    attemptedSections?: Set<string>,
  ) {
    if (save.isError) save.reset();
    setPreview(undefined);
    setEditedDraft(
      current && fields
        ? {
            ...editedDraft,
            base: current,
            fields,
            ...omitUndefined({ artifact, attemptedSections }),
          }
        : undefined,
    );
    if (!fields) {
      setLiveArtifact(undefined);
      if (localUser)
        forgetRevertedEdit(
          {
            requestId: submissionId,
            workspaceId,
            user: localUser,
            id: recoveryId,
            lastSnapshot: draftSnapshot,
          },
          (replaced) => {
            if (!replaced) return;
            if (current?.artifact.type === "story")
              setStoryRecoveryId(createUuid());
            else setSubmissionId(createUuid());
          },
        );
    }
  }
  function rememberDraft(artifact: DraftArtifactInput, base = current) {
    if (!base || !localUser) return;
    return rememberEdit(
      workspaceId,
      localUser,
      {
        requestId: submissionPending(workspaceId, localUser, submissionId)
          ? submissionId
          : recoveryId,
        path: base.path,
        baseRevision: base.baseRevision,
        existing: base.existing ?? true,
        artifact,
        savedDraft: { id: base.id, updatedAt: base.updatedAt },
        ...omitUndefined({ reviewUpdate: base.reviewUpdate, mergeReceiptId }),
      },
      recoveryId,
      {
        lastSnapshot: draftSnapshot,
        origin,
      },
    );
  }
  const checkSource =
    werkli.usePostApiWorkspacesWorkspaceIdDraftsDraftIdCheckSource({
      mutation: {
        onSuccess: (checking) => client.setQueryData(draftKey, checking),
        onError: () => client.invalidateQueries({ queryKey: draftKey }),
      },
    });
  const [sawUnpublishedStory, setSawUnpublishedStory] = useState(false);
  if (
    !sawUnpublishedStory &&
    current?.artifact.type === "story" &&
    current.status !== "published"
  ) {
    setSawUnpublishedStory(true);
  }
  const draftRepositories = werkli.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId,
    {
      query: {
        enabled:
          workspace?.contextPublicationMode === "forge_review" ||
          current?.status === "reviewing",
      },
    },
  );
  const reviewProvider = draftRepositories.data?.find(
    (repo) => repo.kind === "context",
  )?.provider?.type;
  const features = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    undefined,
    {
      query: {
        queryKey: [
          ...werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryKey(
            workspaceId,
          ),
          current?.baseRevision,
        ],
        enabled: current?.artifact.type === "story",
      },
    },
  );
  const [ownSave, setOwnSave] = useState<{ updatedAt: string; key: string }>();
  const editorKey =
    ownSave && ownSave.updatedAt === current?.updatedAt
      ? ownSave.key
      : current?.updatedAt;
  const saveStory = werkli.usePatchApiWorkspacesWorkspaceIdDraftsDraftId({
    mutation: {
      onMutate: () => setPreview(undefined),
      onError: () => client.invalidateQueries({ queryKey: draftKey }),
    },
  });
  const error =
    draft.error ??
    save.error ??
    publish.error ??
    checkSource.error ??
    rebase.error ??
    resolve.error ??
    abandon.error ??
    previewStory.error;
  const denied =
    [error, saveStory.error, previewStory.error, features.error].some(
      (failure) =>
        failure instanceof ApiError && [401, 403, 404].includes(failure.status),
    ) ||
    (current?.artifact.type === "story" &&
      Boolean(workspace && !workspace.actions.includes("product.use")));
  const [accessRevoked, setAccessRevoked] = useState(false);
  const [confirmAbandonOpen, setConfirmAbandonOpen] = useState(false);
  const { storyView, storyViews } = useStoryViews(
    workspaceId,
    workspace?.aiValidationEnabled,
    current,
    preview,
  );
  const fallbackActive =
    !returnFilters.documents &&
    Object.keys(returnFilters).length > 0 &&
    workspace?.capabilities.includes("product")
      ? "product"
      : "artifacts";
  useEffect(() => {
    if (!denied) return;
    setAccessRevoked(true);
    setPreview(undefined);
    client.removeQueries({
      queryKey: werkli
        .getGetApiWorkspacesWorkspaceIdDraftsDraftIdQueryKey(
          workspaceId,
          draftId,
        )
        .slice(0, -1),
    });
    client.removeQueries({
      queryKey:
        werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
    });
    client.removeQueries({
      queryKey:
        werkli.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(workspaceId),
    });
    client.removeQueries({
      queryKey:
        werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryKey(workspaceId),
    });
  }, [denied, client, workspaceId, draftId]);
  useEffect(() => {
    if (
      denied ||
      accessRevoked ||
      !openPublishedStory ||
      current?.status !== "published" ||
      current.artifact.type !== "story" ||
      !current.publishedRevision
    )
      return;
    void router.navigate({
      replace: true,
      to: "/$workspaceSlug/artifacts/$",
      params: { workspaceSlug, _splat: current.path },
      search: artifactNavigationSearch(current.publishedRevision, {
        ...returnFilters,
        product: true,
      }),
    });
  }, [
    denied,
    accessRevoked,
    openPublishedStory,
    current,
    workspaceSlug,
    returnFilters,
  ]);
  if (denied || accessRevoked)
    return (
      <WorkspaceShell workspace={workspace} active={fallbackActive}>
        <section className="px-[clamp(1.2rem,6vw,6rem)] py-10">
          <Alert variant="destructive">
            <AlertTitle>Draft access unavailable</AlertTitle>
            <AlertDescription>
              You no longer have access. Reload once access is restored.
            </AlertDescription>
          </Alert>
          <ArtifactReturnLink />
        </section>
      </WorkspaceShell>
    );
  if (!current)
    return (
      <WorkspaceShell workspace={workspace} active={fallbackActive}>
        <section className="px-[clamp(1.2rem,6vw,6rem)] py-10">
          {draft.error ? (
            <>
              <ErrorAlert message={draft.error.message} />
              <ArtifactReturnLink />
              <Button
                variant="outline"
                className="w-fit"
                onClick={() => void draft.refetch()}
              >
                Retry draft
              </Button>
            </>
          ) : (
            <p role="status">Loading draft...</p>
          )}
        </section>
      </WorkspaceShell>
    );
  if (current.updatedReviewNumber)
    return (
      <WorkspaceShell
        workspace={workspace}
        active={origin}
        title="Review updated"
      >
        <p>Review updated.</p>
        <Link
          to="/$workspaceSlug/drafts/$draftNumber"
          params={{
            workspaceSlug,
            draftNumber: String(current.updatedReviewNumber),
          }}
          search={returnFilters}
          state={{ returnToGap: state.returnToGap }}
        >
          Open review
        </Link>
      </WorkspaceShell>
    );
  function submitSaved(artifact: DraftArtifactInput) {
    if (!current) return null;
    const blocked = Boolean(
      reviewId &&
      (!reviewTarget.data ||
        reviewTarget.isError ||
        !canUpdateReview(reviewTarget.data)),
    );
    const notice = () => {
      if (!blocked || pendingSubmission) return null;
      if (!reviewTarget.data || reviewTarget.isError)
        return <ReviewLookupStatus target={reviewTarget} />;
      if (!canUpdateReview(reviewTarget.data))
        return (
          <>
            <p role="status">This review can no longer be updated.</p>
            <Button
              type="button"
              onClick={() => {
                if (!rememberDraft(artifact)) return;
                void router.navigate({
                  to: "/$workspaceSlug/changes/$editId",
                  params: { workspaceSlug, editId: recoveryId },
                  search: restoreEditSearch(),
                  ignoreBlocker: true,
                });
              }}
            >
              Continue as a separate proposal
            </Button>
          </>
        );
      return null;
    };
    return (
      <>
        {notice()}
        <SubmitContextChange
          reviewOnly={blocked}
          publishedRevision={reviewTarget.data?.publishedRevision ?? undefined}
          lastSnapshot={draftSnapshot}
          getRecoveryId={() => recoveryId}
          workspaceId={workspaceId}
          requestId={submissionId}
          baseRevision={current.baseRevision}
          path={current.path}
          savedDraft={{ id: current.id, updatedAt: current.updatedAt }}
          prioritizeSave={
            current.artifact.type !== "story" && Boolean(editedDraft)
          }
          {...omitUndefined({
            reviewUpdate: current.reviewUpdate,
            mergeReceiptId,
          })}
          existing={current.existing ?? true}
          artifact={artifact}
          mode={workspace?.contextPublicationMode}
          onSubmitted={(number) => {
            if (number !== current.number) {
              void router.navigate({
                to: "/$workspaceSlug/drafts/$draftNumber",
                params: { workspaceSlug, draftNumber: String(number) },
                search: returnFilters,
                replace: true,
              });
            }
            setOpenPublishedStory(
              current.existing === true &&
                workspace?.contextPublicationMode === "direct",
            );
            if (localUser)
              forgetEdit(workspaceId, localUser, recoveryId, draftSnapshot);
            setSubmissionId(createUuid());
            setEditedDraft(undefined);
            setLiveArtifact(undefined);
            void client.invalidateQueries({ queryKey: draftKey });
            void invalidateDraftLists();
          }}
        />
      </>
    );
  }
  const savedAttribution =
    current.status === "draft" && current.savedBy ? (
      <p className="text-sm wrap-anywhere text-muted-foreground">
        Last saved by {current.savedBy} at {formatExactTime(current.updatedAt)}.
      </p>
    ) : null;
  const assistance = draft.data?.assistance;
  const assistanceHistory = assistance && (
    <details className="my-3 break-words text-sm text-muted-foreground">
      <summary className="cursor-pointer">
        AI draft requested by {assistance.requester}
      </summary>
      <p>Context revision: {assistance.revision}</p>
      {assistance.sources.length ? (
        <ul>
          {assistance.sources.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      ) : (
        <p>Based on the author's notes.</p>
      )}
    </details>
  );
  const competingStory =
    savedDraftChanged &&
    current.artifact.type === "story" &&
    draft.data?.status === "draft" &&
    draft.data.baseRevision === current.baseRevision
      ? draft.data
      : undefined;
  const localBody = editedDraft?.fields.markdown;
  const competingBody =
    competingStory &&
    typeof localBody === "string" &&
    competingStory.artifact.markdown !== current.artifact.markdown;
  const mergedBody = competingBody
    ? mergeStorySections(
        current.artifact.markdown,
        localBody,
        competingStory.artifact.markdown,
        editedDraft?.attemptedSections,
      )
    : undefined;
  const publicationNotice = savedDraftChanged ? (
    <Alert className="mb-4">
      <AlertTitle>
        {draft.data?.status === "stale"
          ? "The context branch changed"
          : "The saved draft changed"}
      </AlertTitle>
      <AlertDescription>
        {localUser &&
          submissionPending(workspaceId, localUser, submissionId) && (
            <Link
              to="/$workspaceSlug/changes/$editId"
              params={{
                workspaceSlug,
                editId:
                  recoverableEdits(workspaceId, localUser).find(
                    (entry) =>
                      entry.edit.requestId === submissionId &&
                      (entry.storageId === recoveryId ||
                        JSON.parse(entry.snapshot).attemptId),
                  )?.storageId ?? recoveryId,
              }}
              search={restoreEditSearch()}
              ignoreBlocker={
                current.artifact.type === "story" &&
                !draftSnapshot.conflicted &&
                localEdits(workspaceId, localUser).some(
                  (entry) =>
                    entry.storageId === recoveryId &&
                    entry.snapshot === draftSnapshot.current,
                )
              }
            >
              Check submission status
            </Link>
          )}
        {competingStory ? (
          <>
            <p>
              {competingStory.savedBy ?? "Another editor"} saved these changes.
              Compare them with your edits below.
            </p>
            <dl className="mb-3 max-h-52 overflow-auto rounded-md bg-muted p-3">
              {Object.entries(competingStory.artifact)
                .filter(
                  ([key, value]) =>
                    JSON.stringify(Reflect.get(current.artifact, key)) !==
                    JSON.stringify(value),
                )
                .map(([key, value]) => (
                  <div key={key}>
                    <dt className="font-medium capitalize">{key}</dt>
                    <dd className="whitespace-pre-wrap break-words text-foreground">
                      {typeof value === "string"
                        ? value
                        : JSON.stringify(value, null, 2)}
                    </dd>
                  </div>
                ))}
            </dl>
            <p>
              {competingBody && mergedBody === undefined
                ? "Your Markdown will replace the entire saved story body, including the description and acceptance criteria."
                : "Keep your version of fields you edited and take the other saved changes."}{" "}
              Werkli saves the result automatically.
            </p>
            <Button
              className="mb-2 me-2"
              disabled={
                saveStory.isPending || "description" in editedDraft.fields
              }
              onClick={() => {
                const artifact = {
                  ...competingStory.artifact,
                  ...editedDraft.fields,
                  ...omitUndefined({ markdown: mergedBody }),
                };
                setEditedDraft({
                  base: competingStory,
                  fields: changedStoryFields(competingStory.artifact, artifact),
                  artifact,
                  resolution: artifact,
                });
                setLiveArtifact(artifact);
                rememberDraft(artifact, competingStory);
                saveStory.reset();
              }}
            >
              Use my edits as the resolution
            </Button>
          </>
        ) : (
          <>
            <p>
              {draft.data?.status === "stale"
                ? "Copy your unsaved edits before rebasing the saved draft."
                : "Copy your unsaved edits before loading the latest saved draft."}
            </p>
            <Field className="mb-3">
              <FieldLabel htmlFor="unsaved-draft-fields">
                Unsaved draft fields
              </FieldLabel>
              <Textarea
                id="unsaved-draft-fields"
                className="max-h-48"
                readOnly
                value={Object.entries(editedDraft.fields)
                  .map(
                    ([name, value]) =>
                      `${name}:\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`,
                  )
                  .join("\n\n")}
              />
            </Field>
          </>
        )}
        <Button
          className="h-auto min-h-8 whitespace-normal"
          variant="outline"
          onClick={() => {
            if (
              !localUser ||
              !discardEdit(
                workspaceId,
                localUser,
                recoveryId,
                draftSnapshot.current,
                draftSnapshot,
              )
            )
              return;
            save.reset();
            draftSnapshot.current = undefined;
            draftSnapshot.conflicted = undefined;
            draftSnapshot.checkRecovery = false;
            if (current.artifact.type === "story")
              setStoryRecoveryId(createUuid());
            else setSubmissionId(createUuid());
            setEditedDraft(undefined);
            setLiveArtifact(undefined);
          }}
        >
          Discard unsaved edits and view saved draft
        </Button>
      </AlertDescription>
    </Alert>
  ) : current.publicationError === "checking_branch" ? (
    <p role="status">Checking the context branch…</p>
  ) : current.publicationError ? (
    <Alert variant="destructive" className="mb-4">
      <AlertTitle>Publication failed</AlertTitle>
      <AlertDescription>
        {current.publicationError === "branch_unavailable" ? (
          <>
            <p>
              Werkli could not verify the context branch. Your draft is saved.
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={checkSource.isPending}
              onClick={() => checkSource.mutate({ workspaceId, draftId })}
            >
              Retry branch check
            </Button>
          </>
        ) : (
          <p>
            {
              {
                stale_base:
                  "Git rejected the update. The context branch still matches your draft.",
                publication_conflict:
                  "Git could not create or verify the draft branch. The context branch still matches your draft.",
                invalid_snapshot:
                  "Git could not write the document at its saved path. Check that the path points to a regular file.",
                repository_unavailable:
                  "The repository was unavailable during publication. The context branch still matches your draft. Try publishing again.",
                publication_rejected:
                  "The context branch still matches your draft.",
                repository_change_pending:
                  "A pending context repository change interrupted publication. Preview your draft again after the change finishes.",
              }[current.publicationError]
            }
          </p>
        )}
      </AlertDescription>
    </Alert>
  ) : null;
  if (current.artifact.type === "story" && current.status === "abandoned")
    return (
      <WorkspaceShell
        workspace={workspace}
        active={origin}
        title={current.artifact.title || "Discarded story"}
      >
        <section className={`${pagePad} max-w-5xl`}>
          <ArtifactReturnLink />
          <PageHeading>
            {current.artifact.title || "Untitled story"}
          </PageHeading>
          <AbandonedDraftView
            workspaceId={workspaceId}
            draft={current}
            returnFilters={returnFilters}
          />
          {current.mergeReceipt && (
            <DraftMergeReceipt receipt={current.mergeReceipt} />
          )}
        </section>
      </WorkspaceShell>
    );
  if (current?.artifact.type === "story")
    return (
      <WorkspaceShell
        workspace={workspace}
        active={origin}
        title={current.artifact.title || "Untitled story"}
      >
        <section className={`${pagePad} max-w-6xl`}>
          {backLink}
          <h1 className={`${pageTitle} mb-2 wrap-anywhere`}>
            {(storyView === "review"
              ? current.artifact.title
              : (liveArtifact?.title ?? current.artifact.title)) ||
              "Untitled story"}
          </h1>
          {current.status !== "draft" && (
            <p className="mb-5 text-sm text-muted-foreground">
              {draftGuidance(current, reviewProvider)}
            </p>
          )}
          {publicationNotice}
          {!competingStory && savedAttribution}
          {assistanceHistory}
          {receiptId &&
            current.mergeReceipt &&
            current.mergeReceipt.receiptId !== receiptId && (
              <p>
                These changes are already linked to the merge below. Saving
                keeps that link.
              </p>
            )}
          {draft.data?.findingSources?.length ? (
            <DraftFindings draft={draft.data} />
          ) : null}
          {current.mergeReceipt && (
            <DraftMergeReceipt receipt={current.mergeReceipt} />
          )}
          {error || saveStory.error || previewStory.error ? (
            <div className="mt-4">
              <ErrorAlert
                message={
                  (error ?? saveStory.error ?? previewStory.error)!.message
                }
              />
            </div>
          ) : null}
          {current.status === "draft" ? (
            <fieldset
              disabled={savedDraftChanged && !competingStory}
              className="mt-4 min-w-0"
            >
              <StoryForm
                key={`${current.id}:${current.baseRevision}:${editorKey}`}
                {...(editedDraft?.resolution
                  ? {
                      initialArtifact: editedDraft.resolution,
                      initialDirty: true,
                    }
                  : {})}
                saveDisabled={savedDraftChanged}
                workspaceId={workspaceId}
                draft={current}
                suggestId={
                  workspace?.aiValidationEnabled ? current.id : undefined
                }
                publicationMode={workspace?.contextPublicationMode}
                provider={reviewProvider}
                features={features.data}
                featureError={features.error}
                pending={
                  previewStory.isPending ||
                  publish.isPending ||
                  abandon.isPending
                }
                preview={preview}
                onChange={markDraftEdited}
                onDraftChange={(artifact) => {
                  setLiveArtifact(artifact);
                  rememberDraft(artifact);
                }}
                renderSubmission={(artifact) =>
                  savedDraftChanged ? null : submitSaved(artifact)
                }
                onSave={async (artifact, isCurrent) => {
                  const result = await saveStory.mutateAsync({
                    workspaceId,
                    draftId,
                    data: omitUndefined({
                      ...artifact,
                      mergeReceiptId,
                      expectedUpdatedAt: current.updatedAt,
                    }),
                  });
                  await client.cancelQueries({ queryKey: draftKey });
                  setOwnSave({
                    updatedAt: result.updatedAt,
                    key: editorKey ?? current.updatedAt,
                  });
                  if (localUser)
                    reconcileStorySave(
                      workspaceId,
                      localUser,
                      recoveryId,
                      { id: result.id, updatedAt: result.updatedAt },
                      isCurrent(),
                      draftSnapshot,
                    );
                  if (isCurrent()) {
                    setEditedDraft(undefined);
                    setLiveArtifact(undefined);
                  } else {
                    setEditedDraft(
                      (edit) =>
                        edit && {
                          ...edit,
                          attemptedSections: new Set<string>(),
                          base: result,
                          fields:
                            edit.artifact && !("description" in edit.fields)
                              ? changedStoryFields(
                                  result.artifact,
                                  edit.artifact,
                                )
                              : edit.fields,
                        },
                    );
                  }
                  client.setQueryData(draftKey, result);
                  void invalidateDraftLists();
                }}
                {...(!savedDraftChanged && {
                  onDelete: () => {
                    setPreview(undefined);
                    abandon.mutate({ workspaceId, draftId });
                  },
                })}
                {...storyViews}
              />
            </fieldset>
          ) : current.status === "published" ? (
            <div className="mt-6 flex flex-col gap-4">
              <Link
                className={`${buttonVariants()} w-fit`}
                to="/$workspaceSlug/artifacts/$"
                params={{ workspaceSlug, _splat: current.path }}
                search={artifactNavigationSearch(current.publishedRevision!, {
                  ...returnFilters,
                  product: true,
                })}
              >
                View published story
              </Link>
              <PublishedDraft
                draft={current}
                animateCheck={sawUnpublishedStory}
              />
            </div>
          ) : current.status === "reviewing" && current.review ? (
            <ReviewDraft draft={current} provider={reviewProvider} />
          ) : current.status === "conflicted" ? (
            <ConflictDraft
              key={`${current.updatedAt}:${current.conflictRevision}`}
              draft={current}
              features={features.data}
              featureError={features.error}
              pending={
                resolve.isPending || rebase.isPending || abandon.isPending
              }
              refreshRequired={resolve.error?.code === "target_changed"}
              onResolve={(artifact) => submitResolve(artifact)}
              onAbandon={() => abandon.mutate({ workspaceId, draftId })}
            />
          ) : (
            <div className="mt-6 flex flex-col gap-4">
              <Alert>
                <AlertTitle>
                  {current.status === "stale"
                    ? "The source changed since you started"
                    : current.status === "publishing"
                      ? "Publishing your changes"
                      : "Draft closed without publishing"}
                </AlertTitle>
                <AlertDescription>
                  <p>
                    Your saved content is preserved.{" "}
                    {current.status === "publishing"
                      ? "Werkli is processing your request. This page updates automatically."
                      : "Update your draft to compare your work with the latest source. If changes overlap, you will choose what to keep."}
                  </p>
                  {current.status === "stale" ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={rebase.isPending}
                        onClick={() => {
                          setPreview(undefined);
                          rebase.mutate({
                            workspaceId,
                            draftId,
                            data: {},
                          });
                        }}
                      >
                        {rebase.isPending
                          ? "Updating..."
                          : "Update draft to latest version"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={rebase.isPending || abandon.isPending}
                        onClick={() => setConfirmAbandonOpen(true)}
                      >
                        Discard changes
                      </Button>
                    </div>
                  ) : null}
                </AlertDescription>
              </Alert>
            </div>
          )}
          {current.status === "reviewing" &&
          (current.review?.state === "closed" ||
            current.review?.state === "stale") ? (
            <ReviseReviewButton draft={current} />
          ) : null}
          <ConfirmDialog
            open={confirmAbandonOpen}
            onOpenChange={setConfirmAbandonOpen}
            {...discardStoryConfirmation}
            pending={abandon.isPending}
            onConfirm={() => {
              setConfirmAbandonOpen(false);
              setPreview(undefined);
              abandon.mutate({ workspaceId, draftId });
            }}
          />
        </section>
      </WorkspaceShell>
    );
  return (
    <WorkspaceShell
      workspace={workspace}
      active={origin}
      title={current.artifact.title || "Document draft"}
    >
      <section className={pagePad}>
        {backLink}
        {error ? <ErrorAlert message={error.message} /> : null}
        {publicationNotice}
        {current ? (
          <>
            <div className="mb-4 flex flex-col gap-2">
              <h1 className={`${pageTitle} wrap-anywhere`}>
                {draftDisplayTitle(current)}
              </h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {current.status !== "reviewing" && (
                  <p
                    role="status"
                    className="text-sm font-medium first-letter:uppercase"
                  >
                    {current.status === "draft"
                      ? save.isPending
                        ? "Saving..."
                        : save.isError
                          ? "Save failed"
                          : editedDraft
                            ? "Unsaved edits"
                            : "Draft saved"
                      : current.status}
                  </p>
                )}
                {savedAttribution}
                <code className="break-all font-mono text-xs text-muted-foreground">
                  base {current.baseRevision}
                </code>
              </div>
              {assistanceHistory}
            </div>
            <Separator />
            {current.status === "published" ? (
              <div className="mt-6 flex flex-col gap-4">
                <Link
                  className={`${buttonVariants()} w-fit`}
                  to="/$workspaceSlug/artifacts/$"
                  params={{ workspaceSlug, _splat: current.path }}
                  search={artifactNavigationSearch(
                    current.publishedRevision ?? undefined,
                    returnFilters,
                  )}
                >
                  View published document
                </Link>
                <PublishedDraft draft={current} />
              </div>
            ) : current.status === "abandoned" ? (
              <AbandonedDraftView
                workspaceId={workspaceId}
                draft={current}
                returnFilters={returnFilters}
              />
            ) : current.status === "stale" ? (
              <Alert variant="destructive" className="mt-8">
                <AlertTitle>Context repository changed</AlertTitle>
                <AlertDescription>
                  <p>
                    Your content is preserved. The source moved from{" "}
                    <code>{current.baseRevision}</code>
                    {current.conflictRevision ? (
                      <>
                        {" "}
                        to <code>{current.conflictRevision}</code>
                      </>
                    ) : null}{" "}
                    after this draft started.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-3">
                    <Button
                      disabled={rebase.isPending}
                      onClick={() =>
                        rebase.mutate({ workspaceId, draftId, data: {} })
                      }
                    >
                      {rebase.isPending
                        ? "Comparing revisions..."
                        : "Rebase draft"}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={abandon.isPending}
                      onClick={() => setConfirmAbandonOpen(true)}
                    >
                      Abandon draft
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : current.status === "conflicted" ? (
              <ConflictDraft
                key={`${current.updatedAt}:${current.conflictRevision}`}
                draft={current}
                pending={
                  resolve.isPending || rebase.isPending || abandon.isPending
                }
                refreshRequired={resolve.error?.code === "target_changed"}
                onResolve={(artifact) => submitResolve(artifact)}
                onAbandon={() => abandon.mutate({ workspaceId, draftId })}
              />
            ) : current.status === "publishing" ? (
              <>
                <Alert className="mt-8">
                  <AlertTitle>Publication queued</AlertTitle>
                  <AlertDescription>
                    Checking settings before creating the draft branch.
                  </AlertDescription>
                </Alert>
                <PublicationIntent
                  mode={workspace?.contextPublicationMode}
                  provider={reviewProvider}
                  artifactType={current.artifact.type}
                />
              </>
            ) : current.status === "reviewing" && current.review ? (
              <>
                <ReviewDraft draft={current} provider={reviewProvider} />
                {current.review.state === "closed" ||
                current.review.state === "stale" ? (
                  <ReviseReviewButton draft={current} />
                ) : null}
              </>
            ) : (
              <fieldset disabled={savedDraftChanged} className="min-w-0">
                <ArtifactDraftEditor
                  suggestEnabled={workspace?.aiValidationEnabled === true}
                  key={current.updatedAt}
                  draft={current}
                  mode={workspace?.contextPublicationMode}
                  provider={reviewProvider}
                  preview={preview}
                  saving={save.isPending}
                  pendingSubmission={
                    pendingSubmission || Boolean(pendingRecovery)
                  }
                  abandoning={abandon.isPending}
                  onSave={save.mutate}
                  renderSubmission={
                    pendingRecovery
                      ? () => (
                          <Link
                            className={buttonVariants()}
                            to="/$workspaceSlug/changes/$editId"
                            params={{ workspaceSlug, editId: pendingRecovery }}
                            search={restoreEditSearch()}
                          >
                            Check submission status
                          </Link>
                        )
                      : submitSaved
                  }
                  onArtifactChange={rememberDraft}
                  onAbandon={() => abandon.mutate({ workspaceId, draftId })}
                  onChange={markDraftEdited}
                />
              </fieldset>
            )}
            {current.status === "stale" && current.artifact.type === "plan" && (
              <SavedImplementationPlan draft={current} />
            )}
            <ConfirmDialog
              open={confirmAbandonOpen}
              onOpenChange={setConfirmAbandonOpen}
              title="Abandon document draft?"
              description="This draft will be closed without publishing. Your saved content stays in history and can be reopened in a new draft later."
              confirmLabel="Abandon draft"
              pending={abandon.isPending}
              onConfirm={() => {
                setConfirmAbandonOpen(false);
                abandon.mutate({ workspaceId, draftId });
              }}
            />
          </>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}

function SavedImplementationPlan({ draft }: { draft: ContextDraft }) {
  return (
    <section
      aria-label="Saved implementation plan"
      className={`${markdownBody} break-words`}
    >
      <h2>Saved implementation plan</h2>
      <MarkdownPreview markdown={draft.artifact.markdown} />
    </section>
  );
}

function ArtifactDraftEditor({
  pendingSubmission,
  suggestEnabled,
  draft,
  mode,
  provider,
  preview,
  saving,
  abandoning,
  onSave,
  renderSubmission,
  onArtifactChange,
  onAbandon,
  onChange,
}: {
  pendingSubmission: boolean;
  suggestEnabled: boolean;
  draft: ContextDraft;
  mode: Workspace["contextPublicationMode"] | undefined;
  provider?: string | null | undefined;
  preview?: ContextDraftPreview | undefined;
  saving: boolean;
  abandoning: boolean;
  onSave: (artifact: DraftArtifactInput) => void;
  renderSubmission: (artifact: DraftArtifactInput) => React.ReactNode;
  onArtifactChange: (artifact: DraftArtifactInput) => void;
  onAbandon: () => void;
  onChange: (fields?: Record<string, unknown>) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [live, setLive] = useState(draft.artifact);
  const [dirty, setDirty] = useState(false);
  const [confirmAbandonOpen, setConfirmAbandonOpen] = useState(false);
  if (pendingSubmission && confirmAbandonOpen) setConfirmAbandonOpen(false);
  const [owners, setOwners] = useState<DraftArtifactInput["owners"]>(
    draft.artifact.owners,
  );
  const [relationships, setRelationships] = useState<
    DraftArtifactInput["relationships"]
  >(draft.artifact.relationships);
  function markEdited(
    nextOwners: DraftArtifactInput["owners"] = owners,
    nextRelationships: DraftArtifactInput["relationships"] = relationships,
  ) {
    if (!form.current) return;
    const fields = Object.fromEntries(new FormData(form.current));
    delete fields.owner;
    const next = {
      ...artifactInput(new FormData(form.current)),
      owners: nextOwners,
      relationships: nextRelationships,
    };
    setLive(next);
    onArtifactChange(next);
    fields.owners = nextOwners.join(", ");
    fields.relationships = formatRelationships(nextRelationships);
    const changes = documentChanges(draft.artifact, fields);
    setDirty(Boolean(changes));
    onChange(changes);
  }
  function addFinding(_area: string, text: string) {
    const body = form.current?.elements.namedItem("markdown");
    if (!(body instanceof HTMLTextAreaElement)) return;
    body.value = [body.value.trimEnd(), text].filter(Boolean).join("\n\n");
    markEdited();
    body.focus();
  }
  function addDesignLink(target: string) {
    if (
      relationships.some(
        (rel) => rel.type === "represented-by" && rel.target === target,
      )
    ) {
      return;
    }
    const next = [
      ...relationships,
      { type: "represented-by" as const, target },
    ];
    setRelationships(next);
    markEdited(owners, next);
  }
  return (
    <div
      inert={saving || abandoning}
      className="mt-5 grid grid-cols-1 gap-6 2xl:grid-cols-[minmax(0,1fr)_minmax(420px,.85fr)]"
    >
      <form
        className="min-w-0 max-w-3xl"
        noValidate
        ref={form}
        onChange={() => markEdited()}
        onSubmit={(event) => {
          event.preventDefault();
          if (!pendingSubmission)
            onSave(artifactInput(new FormData(event.currentTarget)));
        }}
      >
        {suggestEnabled && (
          <DocumentEdits
            form={form}
            artifact={live}
            workspaceId={draft.workspaceId}
            requestId={draft.id}
            baseRevision={draft.baseRevision}
            disabled={saving || abandoning}
            onEdit={() => markEdited()}
          />
        )}
        <ArtifactFields
          workspaceId={draft.workspaceId}
          artifact={draft.artifact}
          owners={owners}
          onOwnersChange={(next) => {
            setOwners(next);
            markEdited(next, relationships);
          }}
          relationships={relationships}
          onRelationshipsChange={(next) => {
            setRelationships(next);
            markEdited(owners, next);
          }}
        />
        <PublicationIntent
          mode={mode}
          provider={provider}
          artifactType={draft.artifact.type}
        />
        {pendingSubmission && (
          <p role="status" className="mt-4 text-sm">
            Check the previous submission before saving or abandoning this
            draft.
          </p>
        )}
        <div className="mt-6 flex flex-wrap gap-3">
          <Button
            type="submit"
            variant={dirty ? "default" : "outline"}
            disabled={saving || pendingSubmission}
          >
            {saving ? "Saving..." : "Save draft"}
          </Button>
          {renderSubmission(live)}
          <Button
            type="button"
            variant="ghost"
            disabled={abandoning || pendingSubmission}
            onClick={() => setConfirmAbandonOpen(true)}
          >
            Abandon
          </Button>
        </div>
        <ConfirmDialog
          open={confirmAbandonOpen}
          onOpenChange={setConfirmAbandonOpen}
          title="Abandon document draft?"
          description={
            dirty
              ? "You have unsaved edits in this document. Abandoning closes the draft and discards unsaved edits, though previously saved content stays in history."
              : "This draft will be closed without publishing. Previously saved content stays in history and can be reopened later."
          }
          confirmLabel="Abandon draft"
          pending={abandoning || pendingSubmission}
          onConfirm={() => {
            setConfirmAbandonOpen(false);
            if (!pendingSubmission) onAbandon();
          }}
        />
      </form>
      <div className="min-w-0">
        {preview && (
          <DraftPreview preview={preview} artifactType={draft.artifact.type} />
        )}
        {draft.artifact.type === "plan" && (
          <SavedImplementationPlan draft={draft} />
        )}
        {draft.artifact.type === "feature" &&
        draft.path.startsWith("context/product/features/") &&
        draft.status === "draft" ? (
          <DraftAiReviewCard
            kind="feature"
            workspaceId={draft.workspaceId}
            draftId={draft.id}
            draftUpdatedAt={draft.updatedAt}
            dirty={dirty || saving}
            addFinding={addFinding}
            addDesignLink={addDesignLink}
          />
        ) : null}
      </div>
    </div>
  );
}

function PublicationIntent({
  mode,
  provider,
  artifactType,
}: {
  mode: Workspace["contextPublicationMode"] | undefined;
  provider?: string | null | undefined;
  artifactType?: ContextDraft["artifact"]["type"];
}) {
  const providerName = gitForgeDisplayName(provider);
  const noun = artifactType === "story" ? "story" : "document";
  return (
    <Alert className="mt-6">
      <AlertTitle>
        {!mode
          ? "Loading publication settings"
          : mode === "forge_review"
            ? "This workspace requires a review"
            : "You can publish directly"}
      </AlertTitle>
      <AlertDescription>
        {!mode
          ? "Wait for workspace settings before publishing."
          : mode === "forge_review"
            ? providerName
              ? `After checking your changes, request a review. Werkli opens a pull request in ${providerName}. A reviewer with merge permission must merge it before your ${noun} is published.`
              : `After checking your changes, request a review. Werkli opens a pull request on your git host. A reviewer with merge permission must merge it before your ${noun} is published.`
            : `Check your changes and confirm to publish the ${noun} to your team's repository.`}
      </AlertDescription>
    </Alert>
  );
}

function StoryPreview({
  workspaceId,
  artifact,
  preview,
  report,
  sourcesChanged,
  isStale,
  addFinding,
  activeFindingId,
  onSelectFinding,
  onFocusInEditor,
}: {
  workspaceId: string;
  artifact: DraftArtifactInput;
  preview?: ContextDraftPreview | undefined;
  report: StoryAiReport | undefined;
  sourcesChanged: boolean;
  isStale: boolean;
  addFinding?: ((area: string, text: string) => void) | undefined;
  activeFindingId?: string | null;
  onSelectFinding?: (id: string | null) => void;
  onFocusInEditor?: (section: StorySectionKey, quote: string) => void;
}) {
  const body = projectStoryMarkdown(artifact.markdown);

  return (
    <section
      id="story-preview"
      className="flex min-w-0 scroll-mt-6 flex-col gap-4"
      aria-label="Story preview"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">
          {report ? "Annotated story" : "Story preview"}
        </h2>
        {preview ? (
          <Badge variant={preview.errors.length ? "destructive" : "default"}>
            {preview.errors.length
              ? `${preview.errors.length} ${preview.errors.length === 1 ? "issue" : "issues"}`
              : "Checks passed"}
          </Badge>
        ) : null}
      </div>
      {preview ? (
        <Alert variant={preview.errors.length ? "destructive" : "default"}>
          <AlertTitle>
            {preview.errors.length
              ? "Changes need attention"
              : "Publication checks passed"}
          </AlertTitle>
          <AlertDescription>
            {preview.errors.length ? (
              <ul className="list-disc pl-4">
                {preview.errors.map((error, index) => (
                  <li key={index}>{error.message}</li>
                ))}
              </ul>
            ) : (
              "Format and links look good. You can publish when ready."
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      <Suspense fallback={<Skeleton className="h-48 w-full rounded-lg" />}>
        <AnnotatedStoryPreview
          workspaceId={workspaceId}
          title={artifact.title}
          description={body.description}
          acceptanceCriteria={body.acceptanceCriteria}
          report={report ?? null}
          isStale={isStale}
          sourcesChanged={sourcesChanged}
          addFinding={addFinding}
          activeFindingId={activeFindingId}
          onSelectFinding={onSelectFinding}
          onFocusInEditor={onFocusInEditor}
          markdownClassName={markdownBody}
        />
      </Suspense>
      {preview ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Technical details: checks, Git diff and Markdown
          </summary>
          <DraftPreview preview={preview} />
          <p className="mt-3 break-all text-xs">
            Preview content hash: {preview.contentHash}
          </p>
        </details>
      ) : null}
    </section>
  );
}

function getReviewStateCopy(provider?: string | null) {
  const host = gitForgeDisplayName(provider);
  return {
    open: {
      title: "Review open",
      action: host
        ? `Review and approve or merge the pull request in ${host}.`
        : "Review and approve or merge the pull request on your git host.",
    },
    approved: {
      title: "Approved, waiting for merge",
      action: host
        ? `A reviewer with merge permission must merge the pull request in ${host} to publish these changes.`
        : "A reviewer with merge permission must merge the pull request to publish these changes.",
    },
    merged: {
      title: "Review merged",
      action: "The changes are in the repository.",
    },
    closed: {
      title: "Review closed",
      action:
        "The submission and pull request remain in history. Choose Revise changes to edit the earlier wording.",
    },
    stale: {
      title: "Review stale",
      action: "The branch changed outside Werkli. Start a new draft.",
    },
    unavailable: {
      title: "Review temporarily unavailable",
      action: host
        ? `Werkli will keep checking. Restore ${host} access if this state persists.`
        : "Werkli will keep checking. Restore git host access if this state persists.",
    },
  } as const;
}

function ReviewDraft({
  draft,
  provider,
}: {
  draft: ContextDraft;
  provider?: string | null | undefined;
}) {
  const review = draft.review!;
  const copy = getReviewStateCopy(provider)[review.state];
  return (
    <section className="mt-8 flex min-w-0 flex-col gap-5">
      <Alert
        variant={
          review.state === "stale" || review.state === "unavailable"
            ? "destructive"
            : "default"
        }
      >
        <AlertTitle>{copy.title}</AlertTitle>
        <AlertDescription>
          {copy.action}
          {review.approval ? (
            <p>
              Approved by {review.approval.approvedBy} on{" "}
              {formatExactTime(review.approval.approvedAt)}.
            </p>
          ) : null}
          {review.error ? <p>{review.error.message}</p> : null}
        </AlertDescription>
      </Alert>
      {review.pullRequest ? (
        <a
          className={buttonVariants({ variant: "outline" })}
          href={browserForgeUrl(review.pullRequest.url)}
          target="_blank"
          rel="noreferrer"
        >
          {openInForgeLabel(
            provider,
            `pull request #${review.pullRequest.number}`,
          )}
        </a>
      ) : (
        <p role="status" className="text-sm">
          Werkli is opening the pull request. This page updates automatically.
        </p>
      )}
      <details>
        <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline text-sm">
          Review version details
        </summary>
        <ReviewDetails draft={draft} />
      </details>
      {canUpdateReview(draft) && <ReviseReviewButton draft={draft} update />}
    </section>
  );
}

function useReviewTarget(workspaceId: string, reviewId: string | undefined) {
  return werkli.useGetApiWorkspacesWorkspaceIdDraftsDraftId(
    workspaceId,
    reviewId ?? "",
    { query: { enabled: Boolean(reviewId), refetchInterval: 5000 } },
  );
}
function ReviewLookupStatus({
  target,
}: {
  target: ReturnType<typeof useReviewTarget>;
}) {
  return target.isError ? (
    <Button type="button" onClick={() => void target.refetch()}>
      Retry loading review status
    </Button>
  ) : (
    <p role="status">Checking review status...</p>
  );
}

function canUpdateReview(draft: ContextDraft) {
  const review = draft.review;
  return (
    draft.status === "reviewing" &&
    review?.pullRequest &&
    (review.state === "open" ||
      review.state === "approved" ||
      (review.state === "stale" && review.error?.code === "target_changed"))
  );
}

function ReviewDetails({ draft }: { draft: ContextDraft }) {
  const review = draft.review!;
  const details: Array<[string, string | undefined]> = [
    ["Review state", review.state],
    ["Review branch", review.head.branch],
    ["Head revision", review.head.revision ?? "Pending branch creation"],
    ["Target branch", review.target.branch],
    ["Target revision", review.target.revision],
    [
      "Pull request",
      review.pullRequest ? `#${review.pullRequest.number}` : "Pending",
    ],
    ["Authoritative revision", review.merge?.revision],
  ];
  return (
    <dl>
      {details
        .filter(([, value]) => value)
        .map(([term, value]) => (
          <div key={term} className="border-b py-3 last:border-b-0">
            <dt className="text-xs text-muted-foreground">{term}</dt>
            <dd
              className={`wrap-anywhere text-xs ${term.includes("revision") ? "font-mono text-pin" : term === "Review state" ? "capitalize" : ""}`}
            >
              {value}
            </dd>
          </div>
        ))}
      {review.updates?.length ? (
        <div className="py-3">
          <dt>Submitted updates</dt>
          <dd>
            <ol>
              {review.updates.map((item) => (
                <li key={item.revision} className="mt-2 text-sm">
                  <span>
                    {item.author ?? "Former workspace member"} ·{" "}
                    {formatExactTime(item.at)}
                  </span>
                  <p className="break-all font-mono text-xs">
                    {item.previous} → {item.revision}
                  </p>
                </li>
              ))}
            </ol>
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

function useCloneDraftFromSource(
  draft: ContextDraft,
  options?: {
    returnFilters?: ReturnType<typeof productNavigation>;
    successToast?: string;
  },
) {
  const workspaceSlug = useWorkspaceSlug(draft.workspaceId);
  const mutation = werkli.usePostApiWorkspacesWorkspaceIdDrafts({
    mutation: {
      onSuccess: async (next) => {
        if (options?.successToast) {
          toast({ title: options.successToast });
        }
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(
              draft.workspaceId,
            ),
          }),
          queryClient.invalidateQueries({
            queryKey:
              werkli.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(
                draft.workspaceId,
              ),
          }),
        ]);
        await router.navigate({
          to: "/$workspaceSlug/drafts/$draftNumber",
          params: { workspaceSlug, draftNumber: String(next.number) },
          search: productNavigation(
            options?.returnFilters ?? router.state.location.search,
          ),
        });
      },
    },
  });

  function clone(restoreDeleted: boolean) {
    mutation.mutate({
      workspaceId: draft.workspaceId,
      data: {
        path: draft.path,
        sourceDraftId: draft.id,
        restoreDeleted,
      },
    });
  }

  return {
    clone,
    isPending: mutation.isPending,
    error: mutation.error,
    needsRestoreConfirmation:
      mutation.error instanceof ApiError &&
      mutation.error.code === "restore_confirmation_required",
  };
}

function AbandonedDraftView({
  workspaceId,
  draft,
  returnFilters,
}: {
  workspaceId: string;
  draft: ContextDraft;
  returnFilters: ReturnType<typeof productNavigation>;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const isStory = draft.artifact.type === "story";
  const noun = isStory ? "story" : "document";
  const reopen = useCloneDraftFromSource(draft, {
    returnFilters,
    successToast: isStory
      ? "Changes restored"
      : `Reopened ${noun} in a new draft`,
  });

  return (
    <div className="mt-6 flex min-w-0 flex-col gap-6">
      <Alert>
        <AlertTitle>
          {isStory ? "Changes discarded" : "Draft abandoned"}
        </AlertTitle>
        <AlertDescription>
          Nothing was published to Git. You can reopen the saved changes below.
        </AlertDescription>
      </Alert>

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={reopen.isPending} onClick={() => reopen.clone(false)}>
          {reopen.isPending
            ? "Reopening..."
            : isStory
              ? "Restore changes"
              : "Reopen in new draft"}
        </Button>
        {reopen.needsRestoreConfirmation ? (
          <Button
            variant="outline"
            disabled={reopen.isPending}
            onClick={() => reopen.clone(true)}
          >
            {isStory
              ? "Restore deleted story"
              : "Restore deleted document in a new draft"}
          </Button>
        ) : null}
        {authoringOrigin(returnFilters, isStory) === "product" ? (
          <Link
            className={buttonVariants({ variant: "outline" })}
            to="/$workspaceSlug/product"
            params={{ workspaceSlug }}
            search={productSearch(returnFilters)}
          >
            Back to stories
          </Link>
        ) : (
          <Link
            className={buttonVariants({ variant: "outline" })}
            to="/$workspaceSlug/artifacts"
            params={{ workspaceSlug }}
            search={returnFilters.documents ?? documentFilters()}
          >
            Back to documents
          </Link>
        )}
      </div>

      {reopen.error ? <ErrorAlert message={reopen.error.message} /> : null}

      <Card className="min-w-0">
        <CardHeader className="border-b border-border/70 pb-4">
          <CardTitle className="text-base font-semibold">
            {isStory ? "Discarded changes" : "Saved draft content"}
          </CardTitle>
          <CardDescription className="font-mono text-xs">
            {draft.path}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5 pt-5">
          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-muted-foreground">Type</dt>
              <dd className="mt-0.5 font-medium capitalize text-foreground">
                {draft.artifact.type}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Status</dt>
              <dd className="mt-0.5 font-medium capitalize text-foreground">
                {draft.artifact.status}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Owners</dt>
              <dd className="mt-0.5 text-foreground">
                {draft.artifact.owners.length ? (
                  <OwnerChips
                    workspaceId={draft.workspaceId}
                    owners={draft.artifact.owners}
                  />
                ) : (
                  "None"
                )}
              </dd>
            </div>
          </dl>
          {draft.artifact.relationships.length > 0 ? (
            <div className="flex flex-col gap-1.5 text-xs">
              <p className="font-medium text-muted-foreground">Relationships</p>
              <ul className="flex flex-wrap gap-2">
                {draft.artifact.relationships.map((rel, index) => (
                  <li
                    key={`${rel.type}:${rel.target}:${index}`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1 font-mono"
                  >
                    <span className="text-muted-foreground">{rel.type}:</span>
                    <span>{rel.target}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="border-t border-border/70 pt-4">
            {draft.artifact.markdown.trim() ? (
              <MarkdownPreview
                className={markdownBody}
                markdown={draft.artifact.markdown}
              />
            ) : (
              <p className="text-sm italic text-muted-foreground">
                No body content saved in this draft.
              </p>
            )}
          </div>
          {draft.markdown ? (
            <details className="border-t border-border/70 pt-4">
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                View raw Markdown
              </summary>
              <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-secondary p-4 font-mono text-xs">
                {draft.markdown}
              </pre>
            </details>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

function ReviseReviewButton({
  draft,
  update = false,
}: {
  draft: ContextDraft;
  update?: boolean;
}) {
  const session = werkli.useGetApiSession(sessionOptions);
  const workspaceSlug = useWorkspaceSlug(draft.workspaceId);
  return (
    <Button
      className="w-fit"
      disabled={!session.data}
      onClick={() => {
        const requestId = createUuid();
        const kept = rememberEdit(draft.workspaceId, session.data!.user.email, {
          requestId,
          path: draft.path,
          baseRevision: draft.baseRevision,
          existing: draft.existing ?? true,
          artifact: draft.artifact,
          ...(update &&
            draft.review?.head.revision && {
              reviewUpdate: {
                draftId: draft.id,
                head: draft.review.head.revision,
              },
            }),
        });
        if (!kept) return;
        void router.navigate({
          to: "/$workspaceSlug/changes/$editId",
          params: { workspaceSlug, editId: requestId },
          search: restoreEditSearch(),
          state: { continuedAtTimeOrigin: performance.timeOrigin },
        });
      }}
    >
      {update ? "Edit review" : "Revise changes"}
    </Button>
  );
}

function restoringDeletedStory(draft: ContextDraft) {
  return (
    draft.artifact.type === "story" &&
    draft.conflicts.some(
      (conflict) =>
        conflict.field === "artifact" &&
        conflict.base !== null &&
        conflict.current === null,
    )
  );
}

function ConflictDraft({
  draft,
  features,
  featureError,
  pending,
  refreshRequired = false,
  onResolve,
  onAbandon,
}: {
  draft: ContextDraft;
  features?: ArtifactCollection | undefined;
  featureError?: Error | null;
  pending: boolean;
  refreshRequired?: boolean;
  onResolve: (artifact: DraftArtifactInput) => void;
  onAbandon: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [resolvedArtifact, setResolvedArtifact] = useState<DraftArtifactInput>(
    draft.artifact,
  );
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({});
  const [formVersion, setFormVersion] = useState(0);
  const [confirmAbandonOpen, setConfirmAbandonOpen] = useState(false);

  const isStory = draft.artifact.type === "story";
  const submitLabel = refreshRequired
    ? "Compare with latest source"
    : restoringDeletedStory(draft)
      ? "Restore deleted story"
      : "Validate resolution";

  function readCurrentArtifact(
    fallback: DraftArtifactInput,
  ): DraftArtifactInput {
    if (isStory || !formRef.current) return fallback;
    return artifactInput(new FormData(formRef.current));
  }

  function handleChoose(conflict: ConflictEntry, choice: ConflictChoice) {
    setResolvedArtifact((prev) =>
      applyConflictChoice(readCurrentArtifact(prev), conflict, choice),
    );
    setChoices((prev) => ({ ...prev, [conflict.field]: choice }));
    setFormVersion((v) => v + 1);
  }

  function handleChooseAll(choice: ConflictChoice) {
    setResolvedArtifact((prev) =>
      draft.conflicts.reduce(
        (acc, conflict) => applyConflictChoice(acc, conflict, choice),
        readCurrentArtifact(prev),
      ),
    );
    const nextChoices: Record<string, ConflictChoice> = {};
    for (const conflict of draft.conflicts) {
      nextChoices[conflict.field] = choice;
    }
    setChoices(nextChoices);
    setFormVersion((v) => v + 1);
  }

  return (
    <div className="mt-8 grid grid-cols-1 gap-8 2xl:grid-cols-[minmax(0,.9fr)_minmax(0,1.1fr)]">
      <ConflictComparisonCard
        draft={draft}
        choices={choices}
        onChoose={handleChoose}
        onChooseAll={handleChooseAll}
      />
      {isStory ? (
        <div className="min-w-0">
          <StoryForm
            key={`${draft.updatedAt}:${draft.conflictRevision}:${formVersion}`}
            workspaceId={draft.workspaceId}
            draft={draft}
            initialArtifact={resolvedArtifact}
            initialDirty={Object.keys(choices).length > 0}
            features={features}
            featureError={featureError}
            pending={pending}
            onDraftChange={setResolvedArtifact}
            resolveMode={{
              submitLabel,
              onSubmit: onResolve,
              onAbandon,
            }}
          />
        </div>
      ) : (
        <form
          ref={formRef}
          key={`${draft.updatedAt}:${draft.conflictRevision}:${formVersion}`}
          onSubmit={(event) => {
            event.preventDefault();
            onResolve(artifactInput(new FormData(event.currentTarget)));
          }}
        >
          <FieldSet>
            <FieldLegend>Resolved document</FieldLegend>
            <ArtifactFields
              workspaceId={draft.workspaceId}
              artifact={resolvedArtifact}
            />
          </FieldSet>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button type="submit" disabled={pending}>
              {submitLabel}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setConfirmAbandonOpen(true)}
            >
              Abandon draft
            </Button>
          </div>
          <ConfirmDialog
            open={confirmAbandonOpen}
            onOpenChange={setConfirmAbandonOpen}
            title="Abandon conflicted draft?"
            description="This draft will be closed without publishing. Your saved content stays in history and can be reopened later."
            confirmLabel="Abandon draft"
            pending={pending}
            onConfirm={() => {
              setConfirmAbandonOpen(false);
              onAbandon();
            }}
          />
        </form>
      )}
    </div>
  );
}

function DraftPreview({
  preview,
  artifactType,
}: {
  preview: ContextDraftPreview | undefined;
  artifactType?: ContextDraft["artifact"]["type"];
}) {
  const noun = artifactType === "story" ? "story" : "document";
  if (!preview)
    return (
      <Empty className="h-fit rounded-sm">
        <EmptyHeader>
          <EmptyTitle variant="section">Preview not prepared</EmptyTitle>
          <EmptyDescription>
            Save to check the {noun} and see the Git diff.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div className="min-w-0">
      <h2 className={sectionTitle}>Prepublication check</h2>
      {preview.errors.length ? (
        <Alert variant="destructive" className="my-5">
          <AlertTitle>
            {preview.errors.length} validation{" "}
            {preview.errors.length === 1 ? "error" : "errors"}
          </AlertTitle>
          <AlertDescription>
            <ul className="mt-2 list-disc pl-5">
              {preview.errors.map((item, index) => (
                <li key={`${item.code}-${index}`}>
                  <code>{item.field}</code> {item.message}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : (
        <Alert className="my-5">
          <AlertTitle>Snapshot valid</AlertTitle>
          <AlertDescription>All checks passed.</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-semibold">
            Exact Git diff
          </CardTitle>
        </CardHeader>
        <CardContent>
          <UnifiedDiffViewer diff={preview.diff} />
        </CardContent>
        <CardHeader>
          <CardTitle className="text-sm font-semibold">
            Exact Markdown
          </CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap bg-secondary p-4 font-mono text-xs">
            {preview.markdown}
          </pre>
        </CardContent>
      </Card>
    </div>
  );
}

function PublishedDraft({
  draft,
  animateCheck = false,
}: {
  draft: ContextDraft;
  animateCheck?: boolean;
}) {
  const reviewed = draft.review?.state === "merged";
  const noun = draft.artifact.type === "story" ? "story" : "document";
  return (
    <section className="mt-8 flex min-w-0 flex-col gap-5">
      <Alert>
        {draft.artifact.type === "story" && (
          <CheckIcon
            aria-hidden
            className={animateCheck ? "publication-check" : undefined}
          />
        )}
        <AlertTitle>Changes published</AlertTitle>
        <AlertDescription>
          {reviewed
            ? "The pull request was merged and Werkli confirmed the published version."
            : "Werkli saved your changes to the repository and confirmed the published version."}{" "}
          The {noun} list may take a moment to refresh.
        </AlertDescription>
      </Alert>
      <details>
        <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline text-sm">
          Publication receipt and exact Markdown
        </summary>
        <div className="mt-4 grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-2">
          {reviewed ? (
            <ReviewDetails draft={draft} />
          ) : (
            <dl className="min-w-0 text-sm">
              <dt>Branch</dt>
              <dd className="break-all">{draft.branch}</dd>
              <dt className="mt-4">Published revision</dt>
              <dd className="break-all">{draft.publishedRevision}</dd>
            </dl>
          )}
          <pre className="max-h-[60dvh] overflow-auto whitespace-pre-wrap bg-secondary p-5 font-mono text-xs">
            {draft.publishedMarkdown}
          </pre>
        </div>
      </details>
    </section>
  );
}

function MembersPage() {
  const { workspaceId } = useWorkspaceRoute();
  return <MembersPageView key={workspaceId} workspaceId={workspaceId} />;
}

function StoryReviewList({
  workspaceId,
  query,
  reviewerId,
  search,
}: {
  workspaceId: string;
  query: UseQueryResult<{ drafts: ContextDraft[] }>;
  reviewerId: string | undefined;
  search: ReturnType<typeof productSearch>;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const suggestions = useReviewSuggestions(workspaceId, reviewerId);
  return (
    <ContextReviewList
      workspaceSlug={workspaceSlug}
      query={query}
      drafts={query.data?.drafts ?? []}
      search={search}
    >
      {suggestions.isLoading ? (
        <Spinner aria-label="Loading suggestions" />
      ) : suggestions.isError ? (
        <ErrorAlert
          title="Could not load suggestions"
          message={suggestions.error.message}
          onRetry={() => void suggestions.refetch()}
        />
      ) : suggestions.data?.length ? (
        <Link
          to="/$workspaceSlug/suggestions"
          params={{ workspaceSlug }}
          className={buttonVariants({ variant: "outline" })}
        >
          <MessageSquareTextIcon data-icon="inline-start" />
          Suggested changes
          <Badge variant="secondary">{suggestions.data.length}</Badge>
        </Link>
      ) : null}
    </ContextReviewList>
  );
}

function ListDeliveryDialog({
  workspaceId,
  path,
  title,
  refresh,
}: {
  workspaceId: string;
  path: string;
  title: string;
  refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button size="sm" variant="outline" aria-label="Manage delivery" />
        }
      >
        Delivery
      </DialogTrigger>
      {open && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Manage delivery</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {title}
            </DialogDescription>
          </DialogHeader>
          <ListDeliveryEditor
            workspaceId={workspaceId}
            path={path}
            refresh={refresh}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}

function ListDeliveryEditor({
  workspaceId,
  board = false,
  path,
  refresh,
}: {
  workspaceId: string;
  path: string;
  board?: boolean;
  refresh: () => void;
}) {
  const detail = werkli.useGetApiWorkspacesWorkspaceIdArtifact(
    workspaceId,
    { path },
    {
      query: {
        retry: false,
        refetchOnMount: "always",
        refetchInterval: 3000,
      },
    },
  );
  if (detail.isPending) return <Spinner aria-label="Loading delivery" />;
  if (detail.isError || !detail.data.delivery || detail.data.historical)
    return (
      <ErrorAlert
        title="Could not load delivery"
        message={detail.error?.message ?? "The current Story is unavailable."}
        onRetry={() => void detail.refetch()}
      />
    );
  return (
    <StoryDelivery
      key={path}
      board={board}
      detail={detail.data}
      workspaceId={workspaceId}
      editable
      refresh={() => {
        void detail.refetch();
        refresh();
      }}
    />
  );
}

function ProductStories({
  workspaceId,
  canEdit,
}: {
  workspaceId: string;
  canEdit: boolean;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const session = werkli.useGetApiSession(sessionOptions);
  const {
    ownerLabel,
    resolveOwner,
    list: members,
    currentUserHandle,
  } = useWorkspaceMembersDirectory(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  const hasDeliveryCapability = Boolean(
    workspace?.capabilities.includes("delivery"),
  );
  const canStartCoding = Boolean(
    workspace?.actions.includes("engineering.use"),
  );
  const repositories = werkli.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId,
    { query: { enabled: canEdit } },
  );
  const contextReady = repositories.data?.some(
    (repo) => repo.kind === "context" && repo.revision,
  );
  const filters = productSearch(productModuleRoute.useSearch());
  const client = useQueryClient();
  const preference = werkli.useGetApiWorkspacesWorkspaceIdStoriesView(
    workspaceId,
    { query: { retry: false } },
  );
  const saveView = werkli.usePutApiWorkspacesWorkspaceIdStoriesView({
    mutation: {
      onSuccess: (value, { workspaceId }) => {
        client.setQueryData(
          werkli.getGetApiWorkspacesWorkspaceIdStoriesViewQueryKey(workspaceId),
          value,
        );
      },
    },
  });
  const layout = preference.data?.view ?? "list";
  const board = layout === "board";
  const [managing, setManaging] = useState<
    ArtifactCollection["artifacts"][number] | null
  >(null);
  const [searchInput, setSearchInput] = useState(filters.q ?? "");
  const tab = filters.tab ?? "stories";
  const [threadSeed, setThreadSeed] = useState<{
    title: string;
    prompt: string;
    story: ThreadStory;
  } | null>(null);
  useEffect(() => setSearchInput(filters.q ?? ""), [filters.q]);

  const newStory = useCreateStoryDraft(workspaceId);

  const drafts = werkli.useGetApiWorkspacesWorkspaceIdStoriesDrafts(
    workspaceId,
    {
      query: {
        enabled: canEdit,
        refetchInterval: 5000,
      },
    },
  );
  const stories = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    {
      type: "story",
      capability: "product",
      storyWork: "true",
      ...storyFilters(filters),
    },
    {
      query: {
        refetchInterval: 3000,
      },
    },
  );
  const featureFilters = { type: "feature", capability: "product" };
  const features = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    featureFilters,
    {
      query: {
        queryKey: [
          ...werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryKey(
            workspaceId,
            featureFilters,
          ),
          stories.data?.indexedRevision,
        ],
      },
    },
  );
  const searching = tab === "stories" && Boolean(filters.q);
  const allDrafts = canEdit ? (drafts.data?.drafts ?? []) : [];
  const draftsReady = !canEdit || drafts.isSuccess;
  const unfinished = allDrafts.filter(isUnfinishedDraft);
  const query = filters.q?.toLowerCase();
  function matchesText({ artifact }: ContextDraft) {
    return (
      !query ||
      `${artifact.title} ${artifact.markdown}`.toLowerCase().includes(query)
    );
  }
  const matchingPaths = new Set(
    unfinished
      .filter((draft) => searching && draft.existing && matchesText(draft))
      .map((draft) => draft.path),
  );
  const matchingStories = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    {
      type: "story",
      capability: "product",
      storyWork: "true",
      ...storyFilters({ ...filters, q: "" }),
    },
    {
      query: {
        enabled: searching && matchingPaths.size > 0,
        refetchInterval: 3000,
      },
    },
  );
  const hasDates =
    unfinished.length > 0 ||
    !stories.data?.artifacts.length ||
    stories.data.artifacts.some((story) => story.storyDates);
  const order =
    board || filters.sort === "priority"
      ? "priority"
      : searching && !filters.sort
        ? "relevance"
        : !hasDates && filters.sort !== "za"
          ? "az"
          : (filters.sort ?? "updated");
  const published = stories.data?.artifacts ?? [];
  const results = new Set(published.map((story) => story.path));
  const storyList = orderStories(
    [
      ...published,
      ...(matchingStories.data?.indexedRevision ===
      stories.data?.indexedRevision
        ? (matchingStories.data?.artifacts.filter(
            (story) =>
              matchingPaths.has(story.path) && !results.has(story.path),
          ) ?? [])
        : []),
    ],
    order,
  );
  const moves = useBoardMoves(
    workspaceId,
    stories.data && { ...stories.data, artifacts: storyList },
  );
  const membersByHandle = new Map(
    members.map((member) => [member.handle, member]),
  );

  const options =
    features.data?.indexedRevision === stories.data?.indexedRevision
      ? (features.data?.artifacts.filter(
          (item) => item.authoritative && item.id,
        ) ?? [])
      : [];

  const promptsQuery = werkli.useGetApiWorkspacesWorkspaceIdPrompts(
    workspaceId,
    {
      query: {
        staleTime: 60_000,
      },
    },
  );

  function submitStartCoding(story: (typeof storyList)[number]) {
    const pin =
      stories.data && threadStoryPin(story, stories.data.indexedRevision);
    if (!pin) return;
    const title = story.title ?? story.path;
    const workbenchTemplate =
      promptsQuery.data?.find((p) => p.key === "implement_workbench")
        ?.content ??
      WORKSPACE_PROMPT_DEFAULTS.implement_workbench.defaultContent;
    setThreadSeed({
      title: `Implement: ${title}`,
      story: pin,
      prompt: renderPromptTemplate(workbenchTemplate, {
        title,
        path: story.path,
      }),
    });
  }

  const publishedPaths = new Set(storyList.map((story) => story.path));
  const activeDrafts = unfinished.filter((draft) => {
    if (publishedPaths.has(draft.path)) return true;
    if (draft.existing && (filters.status || filters.owner || filters.feature))
      return false;
    const { artifact } = draft;
    const parent = artifact.relationships.find((r) => r.type === "part-of");
    return (
      (!filters.status || filters.status === artifact.status) &&
      (!filters.owner || artifact.owners.includes(filters.owner)) &&
      (!filters.feature ||
        (filters.feature === "@unlinked"
          ? !parent
          : parent?.target === filters.feature)) &&
      matchesText(draft)
    );
  });
  const byPath = new Map<string, ContextDraft[]>();
  for (const draft of orderStories(activeDrafts, "updated")) {
    const matches = byPath.get(draft.path) ?? [];
    matches.push(draft);
    byPath.set(draft.path, matches);
  }
  const owners = new Set([
    ...storyList.flatMap((story) => story.owners),
    ...unfinished.flatMap((draft) => draft.artifact.owners),
  ]);
  if (filters.owner) owners.add(filters.owner);
  const assignees = new Set(
    members.flatMap((member) => (member.handle ? [member.handle] : [])),
  );
  for (const story of storyList) {
    for (const handle of story.delivery?.assignees ?? []) assignees.add(handle);
  }
  const filteringDelivery = Boolean(filters.delivery || filters.assignee);
  const [previousList, setPreviousList] = useState(stories.data);
  const [completed, setCompleted] = useState(new Set<string>());
  if (previousList !== stories.data) {
    setPreviousList(stories.data);
    const active = new Map(
      previousList?.artifacts.map((story) => [
        story.path,
        story.delivery?.status,
      ]),
    );
    const paths = storyList
      .filter((story) => {
        const before = active.get(story.path);
        return (
          before &&
          before !== "done" &&
          story.delivery?.status === "done" &&
          (!filters.delivery || filters.delivery === before)
        );
      })
      .map((story) => story.path);
    if (paths.length) setCompleted(new Set(paths));
  }
  useEffect(() => {
    if (!completed.size) return;
    const timer = window.setTimeout(() => setCompleted(new Set()), 1400);
    return () => window.clearTimeout(timer);
  }, [completed]);
  const pendingEdits = new Map(
    allDrafts
      .filter(
        (draft) =>
          !isUnfinishedDraft(draft) &&
          draft.status !== "abandoned" &&
          draft.status !== "published" &&
          draft.review?.state !== "closed",
      )
      .map((draft) => [draft.path, draft]),
  );
  let doneCount = 0;
  let boardDoneCount = 0;
  const visibleStories = storyList.filter((story) => {
    const delivery = story.delivery;
    if (
      board &&
      (!story.authoritative ||
        !story.id ||
        !delivery ||
        retiredStory(story.status))
    )
      return false;
    if (!delivery) return !filteringDelivery;
    const finishing = delivery.status === "done" && completed.has(story.path);
    if (!finishing && filters.delivery && delivery.status !== filters.delivery)
      return false;
    if (filters.assignee === "unassigned") {
      if (delivery.assignees.length) return false;
    } else if (filters.assignee) {
      const handle =
        filters.assignee === "me" ? currentUserHandle : filters.assignee;
      if (!handle || !delivery.assignees.includes(handle)) return false;
    }
    if (delivery.status === "done") boardDoneCount++;
    if (
      delivery.status !== "done" ||
      delivery.uncertain ||
      story.scopeChanged ||
      byPath.has(story.path) ||
      pendingEdits.has(story.path) ||
      !draftsReady ||
      stories.data?.sourceStatus !== "current" ||
      stories.data.indexStatus !== "current" ||
      delivery.cleanup ||
      delivery.pending
    )
      return true;
    doneCount++;
    return finishing || filters.showDelivered || filters.delivery === "done";
  });
  const priority = useStoryPriority(workspaceId, canManageDelivery(workspace));
  const visiblePaths = new Set(visibleStories.map((story) => story.path));
  const visibleDrafts = filteringDelivery
    ? activeDrafts.filter((draft) => visiblePaths.has(draft.path))
    : activeDrafts;
  const rows = orderStories(
    [
      ...visibleStories.map((story) => {
        const latest = byPath.get(story.path)?.find(isSharedStoryEdit);
        return {
          ...story,
          latest,
          title: latest?.artifact.title.trim() || storyTitle(story),
          ...(latest &&
            story.storyDates &&
            latest.updatedAt > story.storyDates.updatedAt && {
              storyDates: { ...story.storyDates, updatedAt: latest.updatedAt },
            }),
        };
      }),
      ...visibleDrafts.filter(
        (draft) => !board && !publishedPaths.has(draft.path),
      ),
    ],
    order,
  );
  const threadIndex = new Map(
    storyList.map((story, index) => [story.path, index]),
  );
  const bulk = useBulkStoryEdit({
    workspaceId,
    publicationMode: workspace?.contextPublicationMode,
    enabled: !board && canEdit && !workspace?.archivedAt,
    scope: JSON.stringify([
      tab,
      storyFilters(filters),
      board,
      filters.showDelivered,
      filters.delivery,
      filters.assignee,
    ]),
    stories:
      tab === "stories" && stories.data
        ? { ...stories.data, artifacts: visibleStories }
        : undefined,
    drafts: tab === "stories" ? visibleDrafts : undefined,
    features: features.data,
  });
  const abandonedDrafts = allDrafts.filter((d) => d.status === "abandoned");
  const hasFilters = Boolean(
    filters.q ||
    filters.status ||
    filters.feature ||
    filters.owner ||
    filteringDelivery,
  );
  const localEdits = useLocalEditList({
    actions: workspace?.actions ?? [],
    workspaceId,
    workspaceSlug,
    user: canEdit ? session.data?.user.email : undefined,
    stories: true,
  });

  type Filters = ReturnType<typeof productSearch>;
  const updateFilter = (patch: {
    [K in keyof Filters]?: Filters[K] | undefined;
  }) => {
    const merged = { ...filters, ...patch };
    const cleaned = Object.fromEntries(
      Object.entries(merged).filter(([, v]) => Boolean(v)),
    );
    void router.navigate({
      to: "/$workspaceSlug/product",
      params: { workspaceSlug },
      search: productSearch(cleaned),
    });
  };

  const sortControl = (
    <StoryOrderSelect
      order={order}
      search={searching}
      hasDates={hasDates}
      onChange={(sort) => updateFilter({ sort })}
    />
  );
  const showCreated = order === "newest" || order === "oldest";
  const dateLabel = showCreated ? "Created" : "Updated";
  function mergeLink(draft: ContextDraft) {
    const receipt = draft.mergeReceipt;
    return (
      receipt && (
        <Link
          to="/$workspaceSlug/drafts/$draftNumber"
          params={{ workspaceSlug, draftNumber: String(draft.number) }}
          search={filters}
          hash={`merge-receipt-${receipt.receiptId}`}
          className="text-xs text-primary hover:underline"
        >
          Merge receipt: {receipt.repositoryFullName} #
          {receipt.pullRequestNumber}
        </Link>
      )
    );
  }
  function storyMetadata(story: ArtifactCollection["artifacts"][number]) {
    const { delivery, activeThread, openPr } = story;
    const changes = byPath.get(story.path) ?? [];
    const pending = pendingEdits.get(story.path);
    const latest = changes.find(isSharedStoryEdit);
    const parents = story.relationships.filter((r) => r.type === "part-of");
    return (
      <>
        {" "}
        {delivery?.status === "done" &&
          !activeThread &&
          !openPr &&
          (story.mergedPr || story.mergedThread) && (
            <span className="text-xs text-muted-foreground">
              {story.mergedPr
                ? `Merged PR #${story.mergedPr}`
                : `Merged in thread #${story.mergedThread}`}
            </span>
          )}
        {delivery && delivery.assignees.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            Assignees
            {delivery.assignees.map((handle) => {
              const member = membersByHandle.get(handle);
              const name = member?.name ?? handle;
              return (
                <Tooltip key={handle}>
                  <TooltipTrigger
                    aria-label={`Assignee: ${name}`}
                    render={<span tabIndex={0} />}
                  >
                    <Avatar className="size-6">
                      <WorkspaceAvatarImage
                        workspaceId={workspaceId}
                        identity={member?.id}
                      />
                      <AvatarFallback>
                        {name.replace(/^@/, "").slice(0, 1).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                  </TooltipTrigger>
                  <TooltipContent>{name}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        )}
        {pending && (
          <Link
            to="/$workspaceSlug/drafts/$draftNumber"
            params={{
              workspaceSlug,
              draftNumber: String(pending.number),
            }}
            search={filters}
            className="text-xs text-primary hover:underline"
          >
            Pending edits
          </Link>
        )}
        {changes.map((draft) => (
          <div key={draft.id} className="flex items-center gap-2">
            {!board && draft !== latest && bulk.checkbox(draft.id)}
            <Link
              to="/$workspaceSlug/drafts/$draftNumber"
              params={{
                workspaceSlug,
                draftNumber: String(draft.number),
              }}
              search={filters}
              className="text-xs text-primary hover:underline"
            >
              {draft.status === "draft"
                ? "Unpublished changes"
                : draftGuidance(draft)}
              {draft.savedBy && ` by ${draft.savedBy}`}
            </Link>
            {mergeLink(draft)}
          </div>
        ))}
        {delivery?.uncertain && (
          <span className="text-xs font-medium">Check delivery status</span>
        )}
        {delivery?.pending && (
          <span className="text-xs font-medium">Pending delivery review</span>
        )}
        {story.scopeChanged && (
          <span className="text-xs font-medium">Specification changed</span>
        )}
        {parents.map((parent, index) => (
          <span
            key={index}
            className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
          >
            {options.find(
              (item) =>
                item.id === parent.target || item.path === parent.targetPath,
            )?.title ?? parent.target}
          </span>
        ))}
        {story.errors.length > 0 ? (
          <Alert variant="destructive">
            <AlertDescription className="text-xs">
              {story.errors.map((e) => e.message).join(" ")}
            </AlertDescription>
          </Alert>
        ) : null}
        {activeThread || openPr ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {activeThread ? (
              <Link
                to="/$workspaceSlug/workbench/$threadNumber"
                params={{
                  workspaceSlug,
                  threadNumber: String(activeThread),
                }}
                state={{ storyFilters: filters }}
                className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-2xs text-primary no-underline hover:border-primary/50"
              >
                <TerminalSquareIcon className="size-3" />
                Thread #{activeThread}
              </Link>
            ) : null}
            {openPr ? (
              <>
                {hasDeliveryCapability ? (
                  <Link
                    to="/$workspaceSlug/delivery"
                    params={{ workspaceSlug }}
                    search={deliveryPullRequestSearch(openPr)}
                    state={{ storyFilters: filters }}
                    className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-2xs text-primary no-underline hover:border-primary/50"
                  >
                    <GitPullRequestIcon className="size-3" />
                    PR #{openPr.number}
                  </Link>
                ) : (
                  <a
                    href={browserForgeUrl(openPr.url)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-2xs text-primary no-underline hover:border-primary/50"
                  >
                    <GitPullRequestIcon className="size-3" />
                    PR #{openPr.number}
                  </a>
                )}
                {hasDeliveryCapability ? (
                  <a
                    href={browserForgeUrl(openPr.url)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-2xs text-muted-foreground hover:text-foreground hover:underline"
                  >
                    {openInForgeLabel(openPr.provider)}
                  </a>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </>
    );
  }
  return (
    <div className="flex min-w-0 max-w-6xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className={pageTitle}>Stories</h1>
        {canEdit && (
          <div className="flex items-center gap-2">
            <Button
              id="start-story"
              size="sm"
              disabled={
                newStory.isPending ||
                !session.data ||
                drafts.isError ||
                !contextReady
              }
              onClick={newStory.create}
            >
              {newStory.isPending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <PlusIcon data-icon="inline-start" />
              )}
              New story
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="More story actions"
                  />
                }
              >
                <MoreHorizontalIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    render={
                      <Link
                        to="/$workspaceSlug/repositories/import"
                        params={{ workspaceSlug }}
                      />
                    }
                  >
                    Import stories
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
      <div className={tab === "next" ? undefined : "border-b"}>
        <Tabs
          value={!canEdit && tab === "reviews" ? "stories" : tab}
          onValueChange={(v) =>
            updateFilter({
              tab: v === "reviews" || v === "next" ? v : undefined,
            })
          }
        >
          <TabsList variant="line" aria-label="Story views">
            <TabsTrigger value="stories">
              {board ? "Story board" : "Stories list"}
              <Badge variant="secondary">{rows.length}</Badge>
            </TabsTrigger>
            {canEdit && <TabsTrigger value="reviews">In review</TabsTrigger>}
            <TabsTrigger value="next">What's next?</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {canEdit && repositories.isSuccess && !contextReady ? (
        <WorkspaceSetupHint workspaceId={workspaceId} missing="context" />
      ) : canEdit && repositories.isError ? (
        <WorkspaceSetupHint
          workspaceId={workspaceId}
          missing="check-failed"
          onRetry={() => void repositories.refetch()}
        />
      ) : null}
      {threadSeed && (
        <NewThreadDialog
          workspaceId={workspaceId}
          open
          onOpenChange={(open) => {
            if (!open) setThreadSeed(null);
          }}
          initialTitle={threadSeed.title}
          initialPrompt={threadSeed.prompt}
          story={threadSeed.story}
          onCreated={(thread) =>
            void router.navigate({
              to: "/$workspaceSlug/workbench/$threadNumber",
              params: { workspaceSlug, threadNumber: String(thread.number) },
              state: { storyFilters: filters },
            })
          }
        />
      )}

      {localEdits}
      {bulk.dialog}
      {tab === "next" ? (
        <NextStory
          viewer={currentUserHandle}
          workspaceId={workspaceId}
          workspaceSlug={workspaceSlug}
          filters={filters}
          onGoalChange={(goal) => updateFilter({ goal })}
        />
      ) : canEdit && tab === "reviews" ? (
        <StoryReviewList
          workspaceId={workspaceId}
          reviewerId={
            contextReady &&
            !workspace?.archivedAt &&
            !session.isError &&
            !session.data?.impersonation
              ? session.data?.user.id
              : undefined
          }
          query={drafts}
          search={filters}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex gap-1" role="group" aria-label="Story layout">
            {(["list", "board"] as const).map((view) => (
              <Button
                key={view}
                size="sm"
                variant={layout === view ? "secondary" : "ghost"}
                aria-pressed={layout === view}
                disabled={
                  saveView.isPending || preference.isPending || bulk.selecting
                }
                onClick={() => {
                  if (view !== layout)
                    saveView.mutate({ workspaceId, data: { view } });
                }}
              >
                {view === "board" ? "Board" : "List"}
              </Button>
            ))}
          </div>
          {saveView.error && (
            <ErrorAlert
              title="Could not save Story view"
              message={saveView.error.message}
              onRetry={() => saveView.mutate(saveView.variables)}
            />
          )}
          {preference.error && (
            <ErrorAlert
              title="Could not load Story view"
              message={preference.error.message}
              onRetry={() => void preference.refetch()}
            />
          )}
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              updateFilter({
                q: searchInput.trim() || undefined,
                sort: undefined,
              });
            }}
          >
            <InputGroup className="basis-full sm:min-w-48 sm:flex-1 sm:max-w-sm">
              <InputGroupAddon align="inline-start">
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="Search stories"
                placeholder="Search stories..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </InputGroup>

            <NativeSelect
              aria-label="Filter by Artifact status"
              value={filters.status ?? ""}
              onChange={(e) =>
                updateFilter({
                  status: (e.target.value || undefined) as
                    ArtifactStatus | undefined,
                })
              }
              className="w-36 max-sm:flex-[1_1_9rem]"
            >
              <NativeSelectOption value="">Artifact status</NativeSelectOption>
              {artifactStatuses.map((status) => (
                <NativeSelectOption key={status} value={status}>
                  {status}
                </NativeSelectOption>
              ))}
            </NativeSelect>

            <NativeSelect
              aria-label="Filter by Delivery status"
              value={filters.delivery ?? ""}
              onChange={(event) =>
                updateFilter({
                  delivery: (event.target.value ||
                    undefined) as Filters["delivery"],
                })
              }
              className="w-36 max-sm:flex-[1_1_9rem]"
            >
              <NativeSelectOption value="">Delivery status</NativeSelectOption>
              {Object.entries(deliveryLabels).map(([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              aria-label="Filter by Assignee"
              value={filters.assignee ?? ""}
              onChange={(event) =>
                updateFilter({ assignee: event.target.value || undefined })
              }
              className="w-40 max-sm:flex-[1_1_9rem]"
            >
              <NativeSelectOption value="">All Assignees</NativeSelectOption>
              <NativeSelectOption value="me">Assigned to me</NativeSelectOption>
              <NativeSelectOption value="unassigned">
                Unassigned
              </NativeSelectOption>
              {[...assignees].map((handle) => (
                <NativeSelectOption key={handle} value={handle}>
                  {membersByHandle.get(handle)?.name ?? handle}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              aria-label="Filter by owner"
              value={filters.owner ?? ""}
              onChange={(event) =>
                updateFilter({ owner: event.target.value || undefined })
              }
              className="w-36 max-sm:flex-[1_1_9rem]"
            >
              <NativeSelectOption value="">All owners</NativeSelectOption>
              {[...owners].map((owner) => (
                <NativeSelectOption key={owner} value={owner}>
                  {ownerLabel(owner)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {options.length > 0 ? (
              <RichCombobox
                aria-label="Filter by feature"
                value={filters.feature ?? ""}
                onValueChange={(next) =>
                  updateFilter({ feature: next || undefined })
                }
                options={[
                  { value: "", label: "All features" },
                  { value: "@unlinked", label: "No feature" },
                  ...options.map(featureToRichOption),
                ]}
                popupLabel="Filter by feature"
                searchLabel="Search features"
                listLabel="Features"
                placeholder="All features"
                searchPlaceholder="Search features…"
                emptyText="No matching features."
                compact
                className="w-40 max-sm:flex-1 sm:w-44"
              />
            ) : null}

            {!board &&
            filters.delivery === undefined &&
            (doneCount > 0 || filters.showDelivered) ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  updateFilter({
                    showDelivered: filters.showDelivered ? undefined : true,
                  })
                }
              >
                {filters.showDelivered ? "Hide" : "Show"} done ({doneCount})
              </Button>
            ) : null}
            {hasFilters ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSearchInput("");
                  void router.navigate({
                    to: "/$workspaceSlug/product",
                    params: { workspaceSlug },
                    search: {},
                  });
                }}
              >
                <XIcon data-icon="inline-start" />
                Clear
              </Button>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2 max-sm:basis-full sm:ms-auto">
              {!board && sortControl}
              {!board && !bulk.selecting && bulk.toolbar}
            </div>
          </form>
          {bulk.selecting && bulk.toolbar}
          {canEdit && drafts.error && (
            <ErrorAlert
              title="Could not load unpublished changes"
              message={drafts.error.message}
              onRetry={() => void drafts.refetch()}
            />
          )}
          {matchingPaths.size > 0 && matchingStories.error && (
            <ErrorAlert
              title="Could not check published stories for matching changes"
              message={matchingStories.error.message}
              onRetry={() => void matchingStories.refetch()}
            />
          )}

          {stories.data && stories.data.indexStatus !== "current" ? (
            <Alert>
              <AlertTitle>Story index is {stories.data.indexStatus}</AlertTitle>
              <AlertDescription>
                Results may be slightly behind the latest commit.
              </AlertDescription>
            </Alert>
          ) : null}

          {!rows.length &&
          (stories.isPending ||
            (canEdit && drafts.isPending && stories.isSuccess)) ? (
            <ListSkeleton label="Loading stories" rowClassName="h-14" />
          ) : isNotIndexedError(stories.error) &&
            !rows.length &&
            draftsReady ? (
            <SourcesRequiredEmpty
              title={localEdits ? "Story index unavailable" : "No stories yet"}
              description="Stories are read from the context repository. They appear here once it is connected and indexed."
            />
          ) : stories.error ? (
            <ErrorAlert
              title="Could not load stories"
              message={stories.error.message}
              onRetry={() => void stories.refetch()}
            />
          ) : null}
          {managing && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) setManaging(null);
              }}
            >
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Manage delivery</DialogTitle>
                  <DialogDescription className="wrap-anywhere">
                    {managing.title}
                  </DialogDescription>
                </DialogHeader>
                <ListDeliveryEditor
                  board
                  workspaceId={workspaceId}
                  path={managing.path}
                  refresh={() => {
                    void stories.refetch();
                    if (matchingPaths.size) void matchingStories.refetch();
                  }}
                />
              </DialogContent>
            </Dialog>
          )}
          {moves.feedback}
          {board && stories.data ? (
            <StoryBoard
              key={workspaceId}
              move={canManageDelivery(workspace) ? moves.submit : undefined}
              priority={priority}
              stories={visibleStories}
              filter={filters.delivery}
              doneCount={boardDoneCount}
              expanded={Boolean(
                filters.showDelivered || filters.delivery === "done",
              )}
              toggleDone={
                filters.delivery
                  ? undefined
                  : () =>
                      updateFilter({
                        showDelivered: filters.showDelivered ? undefined : true,
                      })
              }
              positionKey={JSON.stringify([
                workspaceId,
                session.data?.user.id,
                filters,
              ])}
              renderCard={(story, drag, actions) => {
                const title = storyTitle(story);
                return (
                  <li
                    key={story.path}
                    {...drag}
                    className="grid min-w-0 gap-2 rounded-lg border bg-card p-3 text-card-foreground [overflow-wrap:anywhere] focus-within:border-primary data-[drop=before]:shadow-[0_-3px_var(--primary)] data-[drop=after]:shadow-[0_3px_var(--primary)] [&[draggable=true]]:cursor-grab motion-safe:animate-in motion-safe:fade-in"
                  >
                    <div className="flex items-start justify-between gap-1">
                      <h3 className="text-sm font-semibold">
                        <Link
                          to="/$workspaceSlug/artifacts/$"
                          params={{ workspaceSlug, _splat: story.path }}
                          search={artifactNavigationSearch(undefined, {
                            ...filters,
                            product: true,
                          })}
                          className="hover:text-primary"
                        >
                          {title}
                        </Link>
                      </h3>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Actions for ${title}`}
                            />
                          }
                        >
                          <MoreHorizontalIcon />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-max">
                          <DropdownMenuGroup>
                            <DropdownMenuItem
                              render={
                                <Link
                                  to="/$workspaceSlug/artifacts/$"
                                  params={{ workspaceSlug, _splat: story.path }}
                                  search={artifactNavigationSearch(undefined, {
                                    ...filters,
                                    product: true,
                                  })}
                                />
                              }
                            >
                              Open story
                            </DropdownMenuItem>
                            {actions}
                            {canManageDelivery(workspace) && (
                              <DropdownMenuItem
                                onSelect={() => setManaging(story)}
                              >
                                Manage delivery
                              </DropdownMenuItem>
                            )}
                            {story.activeThread ? (
                              <DropdownMenuItem
                                render={
                                  <Link
                                    to="/$workspaceSlug/workbench/$threadNumber"
                                    params={{
                                      workspaceSlug,
                                      threadNumber: String(story.activeThread),
                                    }}
                                    state={{ storyFilters: filters }}
                                  />
                                }
                              >
                                Resume thread
                              </DropdownMenuItem>
                            ) : (
                              canStartCoding && (
                                <DropdownMenuItem
                                  onSelect={() => submitStartCoding(story)}
                                >
                                  Start coding
                                </DropdownMenuItem>
                              )
                            )}
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <Badge variant="outline" className="capitalize">
                      <span className="sr-only">Artifact status: </span>
                      {story.status}
                    </Badge>
                    {storyMetadata(story)}
                    {!story.delivery?.assignees.length && (
                      <span className="text-xs text-muted-foreground">
                        Unassigned
                      </span>
                    )}
                  </li>
                );
              }}
            />
          ) : rows.length > 0 ? (
            <StoryList dateLabel={dateLabel}>
              {rows.map((story) => {
                if ("artifact" in story) {
                  return (
                    <StoryRow
                      key={story.id}
                      selected={bulk.selected.has(story.id)}
                      checkbox={bulk.checkbox(story.id)}
                      dateLabel={dateLabel}
                      date={showCreated ? story.createdAt : story.updatedAt}
                      status={story.existing ? null : story.artifact.status}
                      owner={
                        story.artifact.owners.map(ownerLabel).join(", ") ||
                        "Unassigned"
                      }
                      title={
                        <Link
                          to="/$workspaceSlug/drafts/$draftNumber"
                          params={{
                            workspaceSlug,
                            draftNumber: String(story.number),
                          }}
                          search={filters}
                          className="no-underline hover:text-primary"
                        >
                          {storyTitle(story)}
                        </Link>
                      }
                    >
                      <span className="text-xs text-muted-foreground">
                        {story.status === "draft"
                          ? "Unpublished changes"
                          : draftGuidance(story)}
                      </span>
                      {mergeLink(story)}
                      {story.existing && (
                        <Link
                          to="/$workspaceSlug/artifacts/$"
                          params={{ workspaceSlug, _splat: story.path }}
                          search={artifactNavigationSearch(undefined, {
                            ...filters,
                            product: true,
                          })}
                          className="text-xs text-primary hover:underline"
                        >
                          Open published story
                        </Link>
                      )}
                    </StoryRow>
                  );
                }
                const index = threadIndex.get(story.path)!;
                const { delivery, activeThread } = story;
                const justCompleted =
                  delivery?.status === "done" && completed.has(story.path);
                const { latest } = story;
                const selectionKey =
                  bulk.unpublished && latest ? latest.id : story.path;
                const owner = story.owners[0];
                const ownerIdentity = owner ? resolveOwner(owner) : undefined;
                const primaryOwner = ownerIdentity?.label ?? "Unassigned";
                const me = session.data?.user;
                const ownerInitials =
                  primaryOwner
                    .split(/[@.\s]+/)
                    .filter(Boolean)
                    .slice(0, 2)
                    .map((p) => p[0])
                    .join("")
                    .toUpperCase() || "?";
                return (
                  <StoryRow
                    key={story.path}
                    selected={bulk.selected.has(selectionKey)}
                    checkbox={bulk.checkbox(selectionKey)}
                    status={story.status ?? "proposed"}
                    delivery={
                      delivery && (
                        <>
                          {delivery.status !== "not-started" && (
                            <Badge
                              variant={justCompleted ? "success" : "secondary"}
                              role="status"
                              className={
                                justCompleted
                                  ? "motion-safe:animate-in motion-safe:fade-in"
                                  : undefined
                              }
                            >
                              <span className="sr-only">Delivery status: </span>
                              {deliveryLabels[delivery.status]}
                            </Badge>
                          )}
                          {canManageDelivery(workspace) && (
                            <ListDeliveryDialog
                              workspaceId={workspaceId}
                              path={story.path}
                              title={story.title}
                              refresh={() => {
                                void stories.refetch();
                                if (matchingPaths.size)
                                  void matchingStories.refetch();
                              }}
                            />
                          )}
                        </>
                      )
                    }
                    dateLabel={dateLabel}
                    date={
                      showCreated
                        ? story.storyDates?.createdAt
                        : story.storyDates?.updatedAt
                    }
                    title={
                      latest ? (
                        <Link
                          to="/$workspaceSlug/drafts/$draftNumber"
                          params={{
                            workspaceSlug,
                            draftNumber: String(latest.number),
                          }}
                          search={filters}
                          className="no-underline hover:text-primary"
                        >
                          {story.title}
                        </Link>
                      ) : (
                        <Link
                          to="/$workspaceSlug/artifacts/$"
                          params={{ workspaceSlug, _splat: story.path }}
                          search={artifactNavigationSearch(undefined, {
                            ...filters,
                            product: true,
                          })}
                          className="no-underline hover:text-primary"
                        >
                          {story.title}
                        </Link>
                      )
                    }
                    owner={
                      <>
                        <span className="sr-only">Owner: </span>
                        <Avatar className="size-4">
                          <WorkspaceAvatarImage
                            workspaceId={workspaceId}
                            identity={ownerIdentity?.id}
                            avatarUrl={
                              me && ownerIdentity?.id === me.id
                                ? (me.avatarUrl ?? null)
                                : undefined
                            }
                          />
                          <AvatarFallback className="bg-primary/10 text-4xs font-semibold text-primary">
                            {ownerInitials}
                          </AvatarFallback>
                        </Avatar>
                        <span className="truncate" title={primaryOwner}>
                          {primaryOwner}
                        </span>
                      </>
                    }
                    open={
                      <Link
                        to="/$workspaceSlug/artifacts/$"
                        params={{ workspaceSlug, _splat: story.path }}
                        search={artifactNavigationSearch(undefined, {
                          ...filters,
                          product: true,
                        })}
                        aria-label={
                          latest ? "Open published story" : "Open story"
                        }
                        title={latest ? "Open published story" : "Open story"}
                        className={buttonVariants({
                          size: "icon-sm",
                          variant: "ghost",
                        })}
                      >
                        <ChevronRightIcon className="rtl:rotate-180" />
                      </Link>
                    }
                    actions={
                      activeThread ? (
                        <Link
                          to="/$workspaceSlug/workbench/$threadNumber"
                          params={{
                            workspaceSlug,
                            threadNumber: String(activeThread),
                          }}
                          state={{ storyFilters: filters }}
                          className={buttonVariants({
                            size: "sm",
                            variant: "outline",
                          })}
                        >
                          <TerminalSquareIcon data-icon="inline-start" />
                          Resume thread
                        </Link>
                      ) : canStartCoding && story.id && story.authoritative ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => submitStartCoding(storyList[index]!)}
                        >
                          <PlayIcon data-icon="inline-start" />
                          Start coding
                        </Button>
                      ) : null
                    }
                  >
                    {storyMetadata(story)}
                  </StoryRow>
                );
              })}
            </StoryList>
          ) : doneCount > 0 ? (
            <p className="text-sm text-muted-foreground" role="status">
              All matching stories are Done.
            </p>
          ) : stories.isSuccess &&
            draftsReady &&
            (hasFilters || !localEdits) &&
            (!matchingPaths.size || matchingStories.isSuccess) ? (
            <Empty variant="outline">
              <EmptyHeader>
                <EmptyTitle>
                  {hasFilters ? "No matching stories" : "No stories yet"}
                </EmptyTitle>
                <EmptyDescription>
                  {hasFilters
                    ? "Try clearing or adjusting your search and status filters."
                    : "Describe what someone needs to do and how to check that it works."}
                </EmptyDescription>
              </EmptyHeader>
              {canEdit && !hasFilters && contextReady ? (
                <Link
                  to="/$workspaceSlug/repositories/import"
                  params={{ workspaceSlug }}
                  className={buttonVariants({
                    size: "sm",
                    variant: "outline",
                  })}
                >
                  Import stories
                </Link>
              ) : null}
            </Empty>
          ) : null}
          {!board && abandonedDrafts.length > 0 ? (
            <details className="group/discarded rounded-xl bg-card p-4 text-sm">
              <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm font-semibold text-foreground hover:text-primary [&::-webkit-details-marker]:hidden">
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 text-muted-foreground group-open/discarded:rotate-90 motion-safe:transition-transform"
                />
                Discarded changes
                <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                  {abandonedDrafts.length}
                </span>
              </summary>
              <p className="mt-2 text-muted-foreground">
                Open a draft to check the saved changes, then choose{" "}
                <strong className="font-medium text-foreground">
                  Restore changes
                </strong>
                .
              </p>
              <ul className="mt-4 flex flex-col gap-2">
                {abandonedDrafts.map((draft) => (
                  <li key={draft.id}>
                    <Link
                      className="group/draft grid gap-2 rounded-lg bg-muted/60 px-4 py-3 hover:bg-muted focus-visible:bg-muted lg:grid-cols-[1fr_1fr_auto] lg:items-center lg:gap-6"
                      to="/$workspaceSlug/drafts/$draftNumber"
                      params={{
                        workspaceSlug,
                        draftNumber: String(draft.number),
                      }}
                      search={filters}
                    >
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="font-semibold text-foreground [overflow-wrap:anywhere]">
                          {storyTitle(draft)}
                        </span>
                        <span className="text-xs tabular-nums text-muted-foreground">
                          Draft #{draft.number}
                        </span>
                      </span>
                      <span className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {draft.savedBy && <span>Saved by {draft.savedBy}</span>}
                        <span>
                          Discarded{" "}
                          <time dateTime={draft.updatedAt}>
                            {formatExactTime(draft.updatedAt)}
                          </time>
                        </span>
                      </span>
                      <span className="flex items-center gap-1 font-medium text-primary group-hover/draft:underline group-focus-visible/draft:underline">
                        Open draft
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="size-4"
                        />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      )}
    </div>
  );
}

function StoryFeatureLink({
  artifact,
  workspaceId,
  revision,
}: {
  artifact: IndexedContextArtifact;
  workspaceId: string;
  revision: string;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const parents = artifact.relationships
    .map((relationship, index) => ({ relationship, index }))
    .filter(({ relationship }) => relationship.type === "part-of");
  if (!parents.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <span className="h-3 w-px bg-border" aria-hidden="true" />
      {parents.map(({ relationship, index }) => (
        <span key={index}>
          Feature:{" "}
          {parents.length === 1 &&
          relationship.targetPath &&
          relationship.resolvedTargetArtifactId &&
          !artifact.errors.some(
            (error) =>
              error.field?.startsWith(`relationships.${index}.`) ||
              error.field === `relationships.${index}` ||
              error.code === "duplicate_story_parent",
          ) ? (
            <Link
              to="/$workspaceSlug/artifacts/$"
              params={{ workspaceSlug, _splat: relationship.targetPath }}
              search={artifactNavigationSearch(revision, {
                ...productNavigation(router.state.location.search),
                product: true,
              })}
              className="font-medium text-foreground/90 underline-offset-4 hover:text-primary hover:underline"
            >
              {relationship.target}
            </Link>
          ) : (
            <span>{relationship.target} (unavailable)</span>
          )}
        </span>
      ))}
    </span>
  );
}

function ModulePage({ module }: { module: "product" | "design" | "delivery" }) {
  const { workspaceId } = useWorkspaceRoute();
  const search =
    module === "product"
      ? productModuleRoute.useSearch()
      : module === "design"
        ? designModuleRoute.useSearch()
        : deliveryModuleRoute.useSearch();
  const workspaces = werkli.useGetApiWorkspaces();
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const moduleMeta =
    module === "product"
      ? {
          title: "Stories",
          description:
            "Write product requirements, link Penpot boards, and start coding threads.",
        }
      : module === "design"
        ? {
            title: "Design",
            description:
              "Edit Penpot files and sync boards into stories and coding agents.",
          }
        : {
            title: "Delivery",
            description:
              "Review application pull requests by story and see whether each merge updated the linked story.",
          };
  const capabilityEnabled = Boolean(
    workspace &&
    ((module === "delivery" && search.finding) ||
      workspace.capabilities.includes(
        module as "product" | "design" | "delivery",
      )),
  );
  return (
    <WorkspaceShell
      workspace={workspace}
      active={module}
      title={moduleMeta.title}
    >
      <section className={pagePad}>
        {module === "design" || !capabilityEnabled ? (
          <PageHeading description={moduleMeta.description}>
            {moduleMeta.title}
          </PageHeading>
        ) : null}
        {workspaces.isError ? (
          <ErrorAlert
            title="Could not check workspace access"
            message={workspaces.error.message}
            onRetry={() => void workspaces.refetch()}
          />
        ) : workspaces.isPending ? (
          <Skeleton
            role="status"
            aria-label="Checking workspace access"
            className="h-64 w-full rounded-xl"
          />
        ) : !capabilityEnabled ? (
          <Alert>
            <AlertTitle>{moduleMeta.title} unavailable</AlertTitle>
            <AlertDescription>
              {moduleMeta.title} is not enabled on this workspace.
            </AlertDescription>
          </Alert>
        ) : module === "product" ? (
          <ProductStories
            key={workspaceId}
            workspaceId={workspaceId}
            canEdit={Boolean(workspace?.actions.includes("product.use"))}
          />
        ) : module === "design" ? (
          <PenpotArea
            key={`${workspaceId}-${workspace?.roles.join(",")}`}
            workspace={workspace!}
          />
        ) : (
          <DeliveryHubView
            key={`${workspaceId}:${search.connectionId}:${search.sourceGeneration}:${search.repositoryKind}`}
            connectionId={search.connectionId}
            sourceGeneration={search.sourceGeneration}
            initialKind={search.repositoryKind}
            workspaceId={workspaceId}
            canEdit={Boolean(workspace?.actions.includes("delivery.use"))}
            canDecide={Boolean(
              workspace?.actions.includes("reviews.manage") ||
              workspace?.actions.includes("engineering.use"),
            )}
            productEnabled={Boolean(
              workspace?.capabilities.includes("product"),
            )}
            canUseEngineering={Boolean(
              workspace?.actions.includes("engineering.use"),
            )}
            initialPrNumber={search.pr}
            prState={search.prState}
            initialPrUrl={search.prUrl}
            initialFindingId={search.finding}
          />
        )}
      </section>
    </WorkspaceShell>
  );
}

createRoot(document.getElementById("root")!, reactErrorOptions).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Toaster>
        <DeliveryUndoProvider>
          <RouterProvider router={router} />
        </DeliveryUndoProvider>
      </Toaster>
    </QueryClientProvider>
  </StrictMode>,
);
