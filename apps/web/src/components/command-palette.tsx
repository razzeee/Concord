import * as concord from "@/api/generated/concord";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { PaletteIcon, SearchIcon } from "lucide-react";
import type { Capability, Session, WorkspaceAction } from "@concord/contracts";
import { toast } from "@/components/ui/toast";
import { BUILTIN_THEMES } from "@/theme/palettes";
import { useAccountTheme } from "@/theme/use-account-theme";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { useCreateStoryDraft } from "@/lib/use-create-story-draft";
import { encodeRepoPath } from "@/lib/workspace-route";
import { hasDocumentSource } from "@/components/workspace-readiness";
import { isSharedStoryEdit } from "@/components/context-review-list";
import { orderStories, storyTitle } from "@/story-order";

const destinations: Array<{
  label: string;
  path: string;
  keywords?: string;
  capability?: Capability;
  actions?: WorkspaceAction[];
}> = [
  { label: "Overview", path: "" },
  { label: "Stories", path: "/product", capability: "product" },
  {
    label: "Suggested changes",
    path: "/suggestions",
    capability: "product",
    actions: ["product.use"],
  },
  { label: "Design", path: "/design", capability: "design" },
  { label: "Documents", path: "/artifacts" },
  { label: "Gaps", path: "/gaps", capability: "product" },
  { label: "Code", path: "/code" },
  { label: "Workbench", path: "/workbench" },
  { label: "Schedules", path: "/schedules" },
  { label: "Delivery", path: "/delivery", capability: "delivery" },
  { label: "Sources", path: "/repositories", actions: ["workspace.setup"] },
  {
    label: "Import code",
    path: "/repositories/import",
    actions: ["repositories.manage"],
  },
  {
    label: "Import stories",
    path: "/repositories/import",
    capability: "product",
    actions: ["product.use"],
  },
  {
    label: "Agents & skills",
    path: "/agents",
    actions: ["engineering.use", "product.use", "workspace.setup"],
  },
  {
    label: "AI usage",
    path: "/agents?tab=usage",
    keywords: "AgentsView usage spend tokens cost analytics",
    actions: ["engineering.use", "product.use", "workspace.setup"],
  },
  { label: "Members", path: "/members", actions: ["members.manage"] },
  { label: "Settings", path: "/settings", actions: ["workspace.setup"] },
];

export function CommandPalette({
  narrow,
  openSettings,
  isAdministrator = false,
  user,
  isImpersonating = false,
  onStopImpersonating,
}: {
  narrow: boolean;
  openSettings: (section?: string) => void;
  isAdministrator?: boolean;
  user?: Session["user"];
  isImpersonating?: boolean;
  onStopImpersonating?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const accountTheme = useAccountTheme(user, {
    onError: (msg) =>
      toast({ title: "Could not update theme", description: msg }),
  });
  const { workspaceSlug, threadNumber } = useParams({ strict: false });
  const navigate = useNavigate();
  const workspaces = concord.useGetApiWorkspaces({
    query: {
      enabled: open || Boolean(workspaceSlug),
    },
  });
  const workspace = workspaces.data?.find((w) => w.slug === workspaceSlug);
  const workspaceId = workspace?.id;
  const canBrowse = Boolean(workspace && !workspace.inheritedOnly);
  const base = workspace ? `/${workspace.slug}` : "";
  const canListStories =
    !workspace?.inheritedOnly && !!workspace?.capabilities.includes("product");
  const canCreateStory =
    canListStories && !!workspace?.actions.includes("product.use");
  const canUseEngineering = !!workspace?.actions.includes("engineering.use");
  const canEditDrafts = Boolean(
    workspace?.actions.some(
      (action) =>
        action === "product.use" ||
        action === "design.use" ||
        action === "delivery.use",
    ),
  );
  const createStory = useCreateStoryDraft(workspace?.id);
  const repositories = concord.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId ?? "",
    {
      query: {
        enabled:
          open && Boolean(workspaceId) && (canCreateStory || canEditDrafts),
        retry: false,
      },
    },
  );
  const storySourceReady = repositories.data?.some(
    (repo) => repo.kind === "context" && repo.revision,
  );
  const artifacts = concord.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId ?? "",
    undefined,
    {
      query: {
        enabled: open && canBrowse,
      },
    },
  );
  const drafts = concord.useGetApiWorkspacesWorkspaceIdDrafts(
    workspaceId ?? "",
    undefined,
    {
      query: {
        enabled: open && !!workspace && canEditDrafts,
      },
    },
  );
  const threads = concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreads(
    workspaceId ?? "",
    undefined,
    {
      query: {
        enabled: open && canBrowse,
      },
    },
  );
  const activeWorkbenchThread =
    threadNumber && threads.data
      ? threads.data.find(
          (thread) =>
            (String(thread.number) === String(threadNumber) ||
              thread.id === threadNumber) &&
            thread.status === "active",
        )
      : undefined;
  const activeThreadDetail =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId(
      workspaceId ?? "",
      activeWorkbenchThread?.id ?? "",
      {
        query: {
          enabled:
            open &&
            canUseEngineering &&
            Boolean(activeWorkbenchThread) &&
            !activeWorkbenchThread?.profileRestriction,
        },
      },
    );
  const publishedStories = (artifacts.data?.artifacts ?? []).filter(
    (item) => item.type === "story",
  );
  const publishedDocuments = (artifacts.data?.artifacts ?? []).filter(
    (item) => item.type !== "story",
  );
  const sharedStories = orderStories(
    (drafts.data?.drafts ?? []).filter(
      (draft) => canCreateStory && isSharedStoryEdit(draft),
    ),
    "updated",
  );
  const sharedPaths = new Set(sharedStories.map((draft) => draft.path));
  const publishedTitles = new Map(
    publishedStories.map((story) => [story.path, story.title]),
  );
  const activeDrafts = (drafts.data?.drafts ?? []).filter(
    (draft) =>
      !isSharedStoryEdit(draft) &&
      ["draft", "stale", "conflicted", "reviewing", "publishing"].includes(
        draft.status,
      ),
  );
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        !event.defaultPrevented &&
        !event.isComposing &&
        !event.altKey &&
        !event.shiftKey &&
        event.metaKey !== event.ctrlKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        if (!event.repeat) setOpen((value) => !value);
      }
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  function item(
    label: string,
    href: string,
    keywords?: string,
    detail?: string,
  ) {
    return (
      <CommandItem
        key={`${label}:${href}`}
        value={keywords ? `${label} ${keywords} ${href}` : `${label} ${href}`}
        onSelect={() => {
          setOpen(false);
          void navigate({ href });
        }}
      >
        <span>{label}</span>
        {detail && (
          <span className="ms-auto text-xs text-muted-foreground">
            {detail}
          </span>
        )}
      </CommandItem>
    );
  }
  const shortcutLabel = /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘K"
    : "Ctrl K";
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        aria-label="Search or jump to commands"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+k Meta+k"
        onClick={() => setOpen(true)}
        className="h-8 gap-2 bg-background/60 px-2.5 text-muted-foreground hover:text-foreground sm:w-56 sm:justify-between"
      >
        <span className="flex items-center gap-2 truncate">
          <SearchIcon className="size-3.5 shrink-0" />
          <span className="hidden text-xs font-normal sm:inline">
            Search or jump to…
          </span>
        </span>
        <Kbd className="hidden sm:inline-flex">{shortcutLabel}</Kbd>
      </Button>
      <CommandDialog
        showCloseButton
        open={open}
        onOpenChange={setOpen}
        className="top-[10dvh] sm:max-w-lg"
      >
        <Command
          onKeyDownCapture={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            }
          }}
        >
          <CommandInput
            aria-label="Search pages, documents, workspaces…"
            placeholder={
              narrow
                ? "Search pages, documents…"
                : "Search pages, documents, workspaces…"
            }
          />
          <CommandList className="max-h-[min(26rem,calc(80dvh-3rem))] wrap-anywhere">
            <CommandEmpty>No matches. Try a shorter search.</CommandEmpty>
            {workspace && (
              <CommandGroup heading={workspace.name}>
                {destinations
                  .filter(
                    ({ capability, actions, path }) =>
                      (canBrowse ||
                        ["", "/members", "/settings"].includes(path)) &&
                      (path !== "/suggestions" || !workspace.archivedAt) &&
                      (!capability ||
                        workspace.capabilities.includes(capability)) &&
                      (!actions ||
                        actions.some((a) => workspace.actions.includes(a))),
                  )
                  .map(({ label, path, keywords }) =>
                    item(label, base + path, keywords),
                  )}
              </CommandGroup>
            )}
            {workspaces.data?.some((w) => w.id !== workspaceId) && (
              <CommandGroup
                heading={workspace ? "Other workspaces" : "Workspaces"}
              >
                {workspaces.data
                  .filter((w) => w.id !== workspaceId)
                  .map((w) =>
                    item(
                      `${w.organizationName ? `${w.organizationName} / ` : ""}${w.name}${w.archivedAt ? " (archived)" : ""}`,
                      `/${w.slug}`,
                      "switch workspace",
                      `/${w.slug}`,
                    ),
                  )}
              </CommandGroup>
            )}
            <CommandGroup heading="Actions">
              {canBrowse
                ? item(
                    "Search messages",
                    `${base}/workbench/search`,
                    "workbench transcript conversation",
                  )
                : null}
              {canUseEngineering &&
              activeWorkbenchThread &&
              !activeWorkbenchThread.profileRestriction &&
              activeThreadDetail.data &&
              activeThreadDetail.data.view.runFailure?.reason !==
                "history_only" &&
              !activeThreadDetail.isError ? (
                <CommandItem
                  value="Reset context clear workbench thread handoff"
                  onSelect={() => {
                    setOpen(false);
                    window.dispatchEvent(
                      new CustomEvent("concord:workbench-reset-context"),
                    );
                  }}
                >
                  Reset context
                </CommandItem>
              ) : null}
              {item("All workspaces", "/", "switch workspace")}
              <CommandItem
                onSelect={() => {
                  setOpen(false);
                  openSettings();
                }}
              >
                Account settings
              </CommandItem>
              <CommandItem
                value="Personal runners connect device pair Linux CLI"
                onSelect={() => {
                  setOpen(false);
                  openSettings("runners");
                }}
              >
                Personal runners
              </CommandItem>
              {isImpersonating && onStopImpersonating ? (
                <CommandItem
                  value="Stop impersonating exit impersonation return admin"
                  onSelect={() => {
                    setOpen(false);
                    onStopImpersonating();
                  }}
                >
                  Stop impersonating
                </CommandItem>
              ) : null}
            </CommandGroup>
            {user ? (
              <CommandGroup heading="Themes">
                {BUILTIN_THEMES.map((preset) => (
                  <CommandItem
                    key={`theme:${preset.id}`}
                    value={`Theme ${preset.label} ${preset.id} appearance color`}
                    onSelect={() => {
                      setOpen(false);
                      accountTheme.selectTheme(preset.id, "both");
                    }}
                  >
                    <PaletteIcon className="size-3.5 text-muted-foreground" />
                    <span>Theme: {preset.label}</span>
                  </CommandItem>
                ))}
                {accountTheme.themeConfig.customThemes.map((custom) => (
                  <CommandItem
                    key={`theme:${custom.id}`}
                    value={`Theme ${custom.name} ${custom.id} custom appearance color`}
                    onSelect={() => {
                      setOpen(false);
                      accountTheme.selectTheme(custom.id, "both");
                    }}
                  >
                    <PaletteIcon className="size-3.5 text-muted-foreground" />
                    <span>Theme: {custom.name}</span>
                  </CommandItem>
                ))}
                <CommandItem
                  value="Customize appearance themes editor colors"
                  onSelect={() => {
                    setOpen(false);
                    openSettings("appearance");
                  }}
                >
                  <PaletteIcon className="size-3.5 text-muted-foreground" />
                  <span>Customize appearance</span>
                </CommandItem>
              </CommandGroup>
            ) : null}
            {isAdministrator ? (
              <CommandGroup heading="Admin">
                <CommandItem
                  key="/admin/users"
                  value="Admin Users user management accounts password /admin/users"
                  onSelect={() => {
                    setOpen(false);
                    void navigate({ to: "/admin/users" });
                  }}
                >
                  Users
                </CommandItem>
                <CommandItem
                  key="/admin/auth"
                  value="Admin Authentication SSO OIDC identity provider login /admin/auth"
                  onSelect={() => {
                    setOpen(false);
                    void navigate({ to: "/admin/auth" });
                  }}
                >
                  Authentication
                </CommandItem>
                <CommandItem
                  key="/admin/settings"
                  value="Admin System settings version commit build /admin/settings"
                  onSelect={() => {
                    setOpen(false);
                    void navigate({ to: "/admin/settings" });
                  }}
                >
                  System settings
                </CommandItem>
              </CommandGroup>
            ) : null}
            {workspace && (
              <CommandGroup heading="Create">
                {canCreateStory && (
                  <CommandItem
                    value="New story create draft"
                    disabled={
                      repositories.isPending ||
                      !createStory.canCreate ||
                      createStory.isPending
                    }
                    onSelect={() => {
                      setOpen(false);
                      if (storySourceReady) createStory.create();
                      else
                        void navigate({
                          to: "/$workspaceSlug",
                          params: { workspaceSlug: workspace.slug },
                        });
                    }}
                  >
                    {repositories.isError
                      ? "New story: check setup"
                      : repositories.isSuccess && !storySourceReady
                        ? "New story: set up context"
                        : "New story"}
                  </CommandItem>
                )}
                {canEditDrafts && (
                  <CommandItem
                    value="New document create artifact draft"
                    onSelect={() => {
                      setOpen(false);
                      void navigate({ href: `${base}/drafts/new` });
                    }}
                  >
                    New document
                    {repositories.isError ? (
                      <span className="text-muted-foreground">Check setup</span>
                    ) : repositories.isSuccess &&
                      !repositories.data.some(hasDocumentSource) ? (
                      <span className="text-muted-foreground">
                        Context repository required
                      </span>
                    ) : null}
                  </CommandItem>
                )}
                {workspace.actions.includes("schedules.manage") && (
                  <CommandItem
                    value="New schedule create recurring once"
                    onSelect={() => {
                      setOpen(false);
                      void navigate({
                        to: "/$workspaceSlug/schedules",
                        params: { workspaceSlug: workspace.slug },
                        search: { new: true },
                      });
                    }}
                  >
                    New schedule
                  </CommandItem>
                )}
              </CommandGroup>
            )}
            {canEditDrafts && activeDrafts.length > 0 && (
              <CommandGroup heading="Work in progress">
                {activeDrafts.map((draft) => {
                  const href = `${base}/drafts/${draft.number}`;
                  const label = draft.artifact.title || draft.path;
                  return (
                    <CommandItem
                      key={href}
                      value={`${label} ${draft.artifact.type} ${draft.status} ${draft.path} ${href}`}
                      onSelect={() => {
                        setOpen(false);
                        void navigate({ href });
                      }}
                    >
                      <span className="truncate">{label}</span>
                      <span className="ml-auto text-xs capitalize text-muted-foreground">
                        {draft.artifact.type} ·{" "}
                        {draft.artifact.type === "story" &&
                        draft.status === "draft"
                          ? "Unpublished changes"
                          : draft.status}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
            {canListStories &&
              (publishedStories.length > 0 || sharedStories.length > 0) && (
                <CommandGroup heading="Stories">
                  {sharedStories.map((draft) =>
                    item(
                      `${storyTitle(draft)} · Unpublished changes`,
                      `${base}/drafts/${draft.number}`,
                      publishedTitles.get(draft.path) ?? draft.path,
                    ),
                  )}
                  {publishedStories.map(
                    (story) =>
                      !sharedPaths.has(story.path) &&
                      item(
                        story.title ?? story.path,
                        `${base}/artifacts/${encodeRepoPath(story.path)}`,
                      ),
                  )}
                </CommandGroup>
              )}
            {publishedDocuments.length > 0 && (
              <CommandGroup heading="Documents">
                {publishedDocuments.map((doc) => {
                  const href = `${base}/artifacts/${encodeRepoPath(doc.path)}`;
                  const label = doc.title ?? doc.path;
                  return (
                    <CommandItem
                      key={href}
                      value={`${label} ${doc.type ?? ""} ${doc.path} ${href}`}
                      onSelect={() => {
                        setOpen(false);
                        void navigate({ href });
                      }}
                    >
                      <span className="truncate">{label}</span>
                      {doc.type ? (
                        <span className="ml-auto text-xs capitalize text-muted-foreground">
                          {doc.type}
                        </span>
                      ) : null}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
            {!!threads.data?.length && (
              <CommandGroup heading="Workbench threads">
                {threads.data
                  .filter((thread) => thread.status === "active")
                  .map((thread) =>
                    item(thread.title, `${base}/workbench/${thread.number}`),
                  )}
              </CommandGroup>
            )}
          </CommandList>
          <div className="hidden items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground sm:flex">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> Navigate
            <Kbd className="ms-2">Enter</Kbd> Select
            <Kbd className="ms-auto">Esc</Kbd> Close
          </div>
        </Command>
      </CommandDialog>
    </>
  );
}
