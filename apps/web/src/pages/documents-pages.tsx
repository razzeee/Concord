import * as concord from "@/api/generated/concord";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  artifactRelationshipTypeSchema,
  artifactStatusSchema,
  artifactTypeSchema,
  type ArtifactCollection,
  type ArtifactRelationshipType,
  type ArtifactStatus,
  type ArtifactType,
  type Capability,
} from "@concord/contracts";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CompassIcon,
  FileTextIcon,
  GitBranchIcon,
  LayersIcon,
  ListChecksIcon,
  PlusIcon,
  SearchIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { RichCombobox, RichOptionContent, type RichComboboxOption } from "@/components/rich-combobox";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { ErrorAlert, pagePad, pageTitle, sectionTitle, sessionOptions, SourceNotice, studioContainer, surfaceCard, useWorkspace, WorkspaceShell } from "@/lib/page-primitives";
import { draftDisplayTitle, draftGuidance, draftTypeLabel } from "@/story-guidance";

const artifactTypes = artifactTypeSchema.options;
const artifactStatuses = artifactStatusSchema.options;
const relationshipTypes = artifactRelationshipTypeSchema.options;

export type DocumentsSearchParams = {
  q: string;
  type: ArtifactType[];
  status: ArtifactStatus[];
  owner: string[];
  capability: Capability[];
};

interface DocumentTemplate {
  type: ArtifactType;
  label: string;
  tagline: string;
  folder: string;
  capability: Capability;
  markdown: string;
  icon: typeof LayersIcon;
}

const PRIMARY_TEMPLATES: readonly DocumentTemplate[] = [
  {
    type: "feature",
    label: "Feature",
    tagline: "Product capability grouping stories, requirements, and designs.",
    folder: "context/product/features",
    capability: "product",
    icon: LayersIcon,
    markdown: "## Overview\n\nDescribe the user problem and goal this feature addresses.\n\n## Scope\n\n- In scope:\n- Out of scope:\n\n## Success criteria\n\n- ",
  },
  {
    type: "requirement",
    label: "Requirement",
    tagline: "Canonical business rule or constraint stories must respect.",
    folder: "context/product/requirements",
    capability: "product",
    icon: ListChecksIcon,
    markdown: "## Rule\n\nState the invariant or constraint clearly and unambiguously.\n\n## Rationale\n\nWhy this rule exists.\n\n## Verification\n\nHow compliance is verified.\n",
  },
  {
    type: "decision",
    label: "Decision (ADR)",
    tagline: "Architecture or product decision recording context and trade-offs.",
    folder: "context/decisions",
    capability: "core",
    icon: CompassIcon,
    markdown: "## Context\n\nWhat problem or force prompted this decision?\n\n## Decision\n\nWhat we decided to do.\n\n## Consequences\n\n- Positive:\n- Trade-offs:\n",
  },
  {
    type: "plan",
    label: "Plan",
    tagline: "Technical rollout, migration, or delivery plan.",
    folder: "context/delivery/plans",
    capability: "delivery",
    icon: GitBranchIcon,
    markdown: "## Goal\n\nWhat this plan delivers.\n\n## Milestones\n\n1. \n2. \n\n## Risks & rollback\n\n- ",
  },
];

function folderForType(type: ArtifactType): { folder: string; capability: Capability } {
  const match = PRIMARY_TEMPLATES.find((t) => t.type === type);
  if (match) return { folder: match.folder, capability: match.capability };
  if (["story", "initiative"].includes(type)) return { folder: `context/product/${type === "story" ? "stories" : "initiatives"}`, capability: "product" };
  if (["persona", "journey", "flow", "screen", "component", "research"].includes(type)) return { folder: `context/design/${type}`, capability: "design" };
  if (["impact-review", "acceptance-evidence"].includes(type)) return { folder: `context/delivery/${type}`, capability: "delivery" };
  return { folder: "context", capability: "core" };
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function useWorkspaceMembersDirectory(workspaceId: string) {
  const session = concord.useGetApiSession(sessionOptions);
  const membersQuery = concord.useGetApiWorkspacesWorkspaceIdMembers(workspaceId, { query: {
    retry: false,
    staleTime: 60_000,
  } });

  return useMemo(() => {
    const byEmail = new Map<string, { id: string; name: string; email: string; role?: string }>();
    for (const member of membersQuery.data ?? []) {
      byEmail.set(member.email.toLowerCase(), { id: member.id, name: member.name, email: member.email, role: member.role });
    }
    const me = session.data?.user;
    if (me && !byEmail.has(me.email.toLowerCase())) {
      byEmail.set(me.email.toLowerCase(), { id: me.id, name: me.name, email: me.email });
    }
    const list = [...byEmail.values()].sort((a, b) => a.name.localeCompare(b.name));
    return { list, byEmail, currentUserEmail: me?.email ?? "" };
  }, [membersQuery.data, session.data?.user]);
}

export function OwnerChips({
  workspaceId,
  owners,
  onSelectOwner,
}: {
  workspaceId: string;
  owners: string[];
  onSelectOwner?: (email: string) => void;
}) {
  const { byEmail } = useWorkspaceMembersDirectory(workspaceId);
  if (!owners.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {owners.map((email) => {
        const member = byEmail.get(email.toLowerCase());
        const label = member?.name || email;
        return onSelectOwner ? (
          <button
            key={email}
            type="button"
            title={email}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSelectOwner(email);
            }}
            className="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-[.68rem] font-medium text-foreground transition-colors hover:bg-muted"
          >
            <UserIcon className="size-2.5 text-muted-foreground" />
            <span>{label}</span>
          </button>
        ) : (
          <Badge key={email} variant="outline" title={email} className="gap-1 font-normal text-[.7rem]">
            <UserIcon className="size-2.5 text-muted-foreground" />
            {label}
          </Badge>
        );
      })}
    </span>
  );
}

export function OwnerPicker({
  workspaceId,
  value,
  onChange,
  id = "draft-owners",
}: {
  workspaceId: string;
  value: string[];
  onChange: (owners: string[]) => void;
  id?: string;
}) {
  const { list, byEmail } = useWorkspaceMembersDirectory(workspaceId);
  const [customEmail, setCustomEmail] = useState("");
  const normalizedSelected = new Set(value.map((e) => e.toLowerCase()));

  const toggle = (email: string) => {
    if (normalizedSelected.has(email.toLowerCase())) {
      onChange(value.filter((item) => item.toLowerCase() !== email.toLowerCase()));
    } else {
      onChange([...value, email]);
    }
  };

  const addCustom = () => {
    const trimmed = customEmail.trim();
    if (!trimmed) return;
    if (!normalizedSelected.has(trimmed.toLowerCase())) {
      onChange([...value, trimmed]);
    }
    setCustomEmail("");
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {list.map((member) => {
          const active = normalizedSelected.has(member.email.toLowerCase());
          return (
            <button
              key={member.email}
              type="button"
              onClick={() => toggle(member.email)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                active
                  ? "border-primary bg-primary/10 font-medium text-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              }`}
            >
              <UserIcon className="size-3" />
              <span>{member.name}</span>
              <span className="text-[.68rem] opacity-70">{member.email}</span>
            </button>
          );
        })}
        {value
          .filter((email) => !byEmail.has(email.toLowerCase()))
          .map((email) => (
            <Badge key={email} variant="secondary" className="gap-1">
              <span>{email}</span>
              <button
                type="button"
                aria-label={`Remove ${email}`}
                onClick={() => toggle(email)}
                className="ml-0.5 rounded hover:text-destructive"
              >
                <XIcon className="size-3" />
              </button>
            </Badge>
          ))}
      </div>
      <div className="flex gap-2">
        <Input
          id={id}
          value={customEmail}
          onChange={(e) => setCustomEmail(e.target.value)}
          placeholder="Add another owner email (optional)..."
          className="h-8 text-xs"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addCustom();
            }
          }}
        />
        <Button type="button" size="sm" variant="outline" disabled={!customEmail.trim()} onClick={addCustom}>
          Add
        </Button>
      </div>
    </div>
  );
}

type RelationshipDocument = ArtifactCollection["artifacts"][number];

function documentToRichOption(document: RelationshipDocument): RichComboboxOption {
  const title = document.title || document.path || document.id || "";
  const typeLabel = document.type?.replaceAll("-", " ") ?? "document";
  return {
    value: document.artifactId,
    label: title,
    badge: typeLabel,
    subtitle: document.path && document.path !== title ? document.path : undefined,
    keywords: [document.id, document.type, document.path].filter(Boolean).join(" "),
  };
}

export function featureToRichOption(item: Pick<RelationshipDocument, "id" | "title" | "path">): RichComboboxOption {
  return {
    value: item.id!,
    label: item.title ?? item.id!,
    badge: "feature",
    subtitle: item.path,
    keywords: [item.id, item.path].filter(Boolean).join(" "),
  };
}

export function RelationshipPicker({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string;
  value: Array<{ type: ArtifactRelationshipType; target: string }>;
  onChange: (next: Array<{ type: ArtifactRelationshipType; target: string }>) => void;
}) {
  const artifactsQuery = concord.useGetApiWorkspacesWorkspaceIdArtifacts(workspaceId, undefined, { query: {
    staleTime: 60_000,
  } });
  const [relType, setRelType] = useState<ArtifactRelationshipType>("part-of");
  const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(null);
  const [customTarget, setCustomTarget] = useState("");

  const availableArtifacts = useMemo(
    () => (artifactsQuery.data?.artifacts ?? []).filter((artifact) => artifact.id || artifact.path),
    [artifactsQuery.data],
  );
  const documentOptions = useMemo(
    () => availableArtifacts.map(documentToRichOption),
    [availableArtifacts],
  );
  const selectedDocument = availableArtifacts.find((artifact) => artifact.artifactId === selectedDocumentId) ?? null;
  const target = availableArtifacts.length > 0
    ? (selectedDocument?.id ?? selectedDocument?.path ?? "").trim()
    : customTarget.trim();

  const addRelationship = () => {
    if (!target) return;
    if (!value.some((r) => r.type === relType && r.target === target)) {
      onChange([...value, { type: relType, target }]);
    }
    setSelectedDocumentId(null);
    setCustomTarget("");
  };

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label="Relationship type"
          value={relType}
          onChange={(e) => setRelType(e.target.value as ArtifactRelationshipType)}
          className="w-40"
        >
          {relationshipTypes.map((type) => (
            <NativeSelectOption key={type} value={type}>{type}</NativeSelectOption>
          ))}
        </NativeSelect>
        {availableArtifacts.length > 0 ? (
          <RichCombobox
            value={selectedDocumentId ?? ""}
            onValueChange={(next) => setSelectedDocumentId(next || null)}
            options={documentOptions}
            aria-label="Target document"
            popupLabel="Choose a workspace document"
            searchLabel="Search workspace documents"
            listLabel="Workspace documents"
            placeholder="Select a workspace document…"
            searchPlaceholder="Search by title, path, or type…"
            emptyText="No matching documents."
            clearLabel="Clear selection"
            className="flex-[1_1_13rem]"
          />
        ) : (
          <Input
            aria-label="Target artifact ID"
            disabled={artifactsQuery.isLoading}
            value={customTarget}
            onChange={(e) => setCustomTarget(e.target.value)}
            placeholder={artifactsQuery.isLoading ? "Loading workspace documents…" : "Target artifact ID (e.g. feature-checkout)"}
            className="min-w-0 flex-[1_1_13rem]"
          />
        )}
        <Button type="button" size="sm" variant="outline" disabled={!target} onClick={addRelationship}>
          <PlusIcon className="size-3.5" />
          Link
        </Button>
      </div>
      {value.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {value.map((rel, index) => {
            const matched = availableArtifacts.find((artifact) => artifact.id === rel.target || artifact.path === rel.target);
            return (
              <li key={`${rel.type}:${rel.target}:${index}`} className="flex items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-sm">
                {matched ? (
                  <RichOptionContent option={documentToRichOption(matched)} />
                ) : (
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={rel.target}>{rel.target}</span>
                )}
                <Badge variant="outline">{rel.type}</Badge>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Remove relationship ${rel.target}`}
                  onClick={() => onChange(value.filter((_, i) => i !== index))}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export function DocumentsPage({
  workspaceId,
  search,
}: {
  workspaceId: string;
  search: DocumentsSearchParams;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: workspace } = useWorkspace(workspaceId);
  const [viewTab, setViewTab] = useState<"published" | "drafts">("published");
  const [abandoningDraftId, setAbandoningDraftId] = useState<string | null>(null);
  const artifacts = concord.useGetApiWorkspacesWorkspaceIdArtifacts(workspaceId, { ...search, q: search.q || undefined });

  const canEditDrafts = Boolean(workspace?.actions.some((action) => action === "product.use" || action === "design.use" || action === "delivery.use"));
  const drafts = concord.useGetApiWorkspacesWorkspaceIdDrafts(workspaceId, undefined, { query: {
    enabled: canEditDrafts,
  } });
  const abandonDraft = concord.usePostApiWorkspacesWorkspaceIdDraftsDraftIdAbandon({ mutation: {
    onSuccess: async () => {
      toast.add({ title: "Draft abandoned" });
      await queryClient.invalidateQueries({ queryKey: concord.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId) });
    },
    onSettled: () => setAbandoningDraftId(null),
  } });

  const nonStoryDrafts = (drafts.data?.drafts ?? []).filter((d) => d.artifact.type !== "story");
  const activeDrafts = nonStoryDrafts.filter((d) => !["published", "abandoned"].includes(d.status));
  const abandonedDrafts = nonStoryDrafts.filter((d) => d.status === "abandoned");
  const activeTab = canEditDrafts ? viewTab : "published";
  const activeTypeTab = search.type.length === 1 ? search.type[0]! : "all";
  const hasFilters = Boolean(search.q || search.type.length || search.status.length || search.owner.length || search.capability.length);

  const updateSearch = (patch: Partial<DocumentsSearchParams>) => {
    void navigate({
      to: "/workspaces/$workspaceId/artifacts",
      params: { workspaceId },
      search: { ...search, ...patch },
    });
  };

  return (
    <WorkspaceShell workspace={workspace} active="artifacts">
      <section className={`${pagePad} ${studioContainer} flex flex-col gap-6`}>
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border/80 pb-5">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2.5">
              <h1 className={pageTitle}>Documents</h1>
              {artifacts.data ? (
                <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                  {artifacts.data.artifacts.length}
                </span>
              ) : null}
            </div>
            <p className="max-w-[64ch] text-sm text-muted-foreground">
              Features, requirements, architecture decisions, and plans stored as versioned Markdown in Git.
            </p>
          </div>
          {canEditDrafts ? (
            <Button size="default" render={<Link to="/workspaces/$workspaceId/drafts/new" params={{ workspaceId }} />}>
              <PlusIcon data-icon="inline-start" />
              New document
            </Button>
          ) : null}
        </header>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <Tabs value={activeTab} onValueChange={(v) => setViewTab(v as "published" | "drafts")}>
            <TabsList>
              <TabsTrigger value="published">
                Published {artifacts.data ? <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{artifacts.data.artifacts.length}</Badge> : null}
              </TabsTrigger>
              {canEditDrafts ? (
                <TabsTrigger value="drafts">
                  Drafts {activeDrafts.length > 0 ? <Badge variant="default" className="ml-1.5 h-4 px-1.5 text-[.65rem] tabular-nums">{activeDrafts.length}</Badge> : null}
                </TabsTrigger>
              ) : null}
            </TabsList>
          </Tabs>
        </div>

        {activeTab === "published" ? (
          <>
            <div className="flex min-w-0 flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="min-w-0 max-w-full overflow-x-auto pb-0.5 xl:pb-0">
            <Tabs
              value={activeTypeTab}
              onValueChange={(val) => updateSearch({ type: val === "all" ? [] : [val as ArtifactType] })}
            >
              <TabsList>
                <TabsTrigger value="all">All</TabsTrigger>
                <TabsTrigger value="feature">Features</TabsTrigger>
                <TabsTrigger value="requirement">Requirements</TabsTrigger>
                <TabsTrigger value="decision">Decisions</TabsTrigger>
                <TabsTrigger value="plan">Plans</TabsTrigger>
                <TabsTrigger value="story">Stories</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <form
            aria-label="Search documents"
            className="w-full xl:w-auto xl:min-w-[420px]"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const rawStatus = String(data.get("status") ?? "");
              updateSearch({
                q: String(data.get("q") ?? "").trim(),
                status: rawStatus && artifactStatuses.includes(rawStatus as ArtifactStatus) ? [rawStatus as ArtifactStatus] : [],
              });
            }}
          >
            <div key={`${search.q}:${search.status.join(",")}`} className="flex flex-wrap items-center gap-2">
              <InputGroup className="min-w-52 flex-1 bg-card/60">
                <InputGroupAddon align="inline-start"><SearchIcon /></InputGroupAddon>
                <InputGroupInput
                  id="artifact-search"
                  name="q"
                  type="search"
                  aria-label="Search documents"
                  defaultValue={search.q}
                  maxLength={200}
                  placeholder="Search title, path, owner, or content..."
                />
              </InputGroup>
              <NativeSelect name="status" aria-label="Status" defaultValue={search.status[0] ?? ""} className="w-36">
                <NativeSelectOption value="">All statuses</NativeSelectOption>
                {artifactStatuses.map((status) => (
                  <NativeSelectOption key={status} value={status}>{status}</NativeSelectOption>
                ))}
              </NativeSelect>
              <Button type="submit" size="sm" variant="secondary">Apply</Button>
              {hasFilters ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => updateSearch({ q: "", type: [], status: [], owner: [], capability: [] })}
                >
                  <XIcon data-icon="inline-start" />
                  Clear
                </Button>
              ) : null}
            </div>
          </form>
        </div>

        {search.owner.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Filtered by owner:</span>
            {search.owner.map((email) => (
              <Badge key={email} variant="secondary" className="gap-1">
                {email}
                <button type="button" onClick={() => updateSearch({ owner: search.owner.filter((o) => o !== email) })}>
                  <XIcon className="size-3" />
                </button>
              </Badge>
            ))}
          </div>
        ) : null}

        {artifacts.isError ? <ErrorAlert message={artifacts.error.message} /> : null}

        {artifacts.data ? (
          <>
            <SourceNotice
              sourceStatus={artifacts.data.sourceStatus}
              errorCode={artifacts.data.sourceErrorCode}
              indexedRevision={artifacts.data.indexedRevision}
              sourceRevision={artifacts.data.sourceRevision}
              indexStatus={artifacts.data.indexStatus}
            />
            <Card className={`overflow-hidden ${surfaceCard}`}>
              <CardContent className="p-0">
                {artifacts.data.artifacts.length > 0 ? (
                  <ul className="divide-y divide-border/70">
                    {artifacts.data.artifacts.map((artifact) => (
                      <li key={artifact.path}>
                        <Link
                          to="/workspaces/$workspaceId/artifact"
                          params={{ workspaceId }}
                          search={{ path: artifact.path }}
                          className="grid grid-cols-1 items-center gap-3 px-5 py-4 no-underline transition-colors hover:bg-muted/35 sm:grid-cols-[minmax(0,1fr)_auto]"
                        >
                          <div className="min-w-0 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                              <span className="truncate text-[0.9375rem] font-medium text-foreground">
                                {artifact.title ?? artifact.path.split("/").at(-1)}
                              </span>
                              {artifact.type ? (
                                <Badge variant="outline" className="capitalize text-[0.65rem]">
                                  {artifact.type.replaceAll("-", " ")}
                                </Badge>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
                              <code className="truncate font-mono text-[0.68rem]">{artifact.path}</code>
                              <OwnerChips
                                workspaceId={workspaceId}
                                owners={artifact.owners}
                                onSelectOwner={(email) => updateSearch({ owner: [email] })}
                              />
                            </div>
                          </div>
                          <div className="flex items-center gap-2 text-xs text-muted-foreground sm:justify-end">
                            <Badge variant={artifact.authoritative ? "secondary" : "destructive"} className="capitalize">
                              {artifact.authoritative ? (artifact.status ?? "active") : `${artifact.errors.length} error${artifact.errors.length === 1 ? "" : "s"}`}
                            </Badge>
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty className="border-0 py-14">
                    <EmptyHeader>
                      <EmptyTitle className={sectionTitle}>No documents match</EmptyTitle>
                      <EmptyDescription>
                        {hasFilters
                          ? "Try clearing your filters or create a new document."
                          : "Create your first feature, requirement, decision, or plan."}
                      </EmptyDescription>
                    </EmptyHeader>
                    {canEditDrafts ? (
                      <Button size="sm" render={<Link to="/workspaces/$workspaceId/drafts/new" params={{ workspaceId }} />}>
                        <PlusIcon data-icon="inline-start" />
                        New document
                      </Button>
                    ) : null}
                  </Empty>
                )}
              </CardContent>
            </Card>
          </>
        ) : null}
          </>
        ) : (
          <div id="drafts" className="flex flex-col gap-5">
            {abandonDraft.error ? <ErrorAlert message={abandonDraft.error.message} /> : null}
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
                    {activeDrafts.map((draft) => {
                      const canAbandon = draft.status !== "publishing" && draft.status !== "published";
                      return (
                        <Card key={draft.id}>
                          <CardHeader className="pb-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 space-y-1">
                                <CardTitle className="text-base font-semibold">
                                  <Link
                                    to="/workspaces/$workspaceId/drafts/$draftId"
                                    params={{ workspaceId, draftId: draft.id }}
                                    search={{}}
                                    className="no-underline hover:text-primary"
                                  >
                                    {draftDisplayTitle(draft)}
                                  </Link>
                                </CardTitle>
                                <code className="block truncate font-mono text-[0.68rem] text-muted-foreground">{draft.path}</code>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <Badge variant="outline" className="capitalize text-[0.65rem]">{draftTypeLabel(draft)}</Badge>
                                <Badge variant={draft.status === "conflicted" || draft.status === "stale" ? "destructive" : "secondary"} className="capitalize">
                                  {draft.status}
                                </Badge>
                              </div>
                            </div>
                            <CardDescription>{draftGuidance(draft)}</CardDescription>
                          </CardHeader>
                          <CardFooter className="flex items-center justify-between gap-2 border-t pt-3">
                            <Link
                              to="/workspaces/$workspaceId/drafts/$draftId"
                              params={{ workspaceId, draftId: draft.id }}
                              search={{}}
                              className={buttonVariants({ size: "sm", variant: "outline" })}
                            >
                              Resume draft
                            </Link>
                            {canAbandon ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={abandonDraft.isPending}
                                onClick={() => {
                                  setAbandoningDraftId(draft.id);
                                  abandonDraft.mutate({ workspaceId, draftId: draft.id });
                                }}
                              >
                                {abandoningDraftId === draft.id ? "Abandoning..." : "Abandon"}
                              </Button>
                            ) : null}
                          </CardFooter>
                        </Card>
                      );
                    })}
                  </div>
                ) : (
                  <Empty className="border py-12">
                    <EmptyHeader>
                      <EmptyTitle>No active drafts</EmptyTitle>
                      <EmptyDescription>Create a new document or open a published document to draft an update.</EmptyDescription>
                    </EmptyHeader>
                    <Button size="sm" render={<Link to="/workspaces/$workspaceId/drafts/new" params={{ workspaceId }} />}>
                      <PlusIcon data-icon="inline-start" />
                      New document
                    </Button>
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
                          <div className="flex min-w-0 items-center gap-2">
                            <Link
                              className="truncate font-medium text-primary hover:underline"
                              to="/workspaces/$workspaceId/drafts/$draftId"
                              params={{ workspaceId, draftId: draft.id }}
                              search={{}}
                            >
                              {draftDisplayTitle(draft)}
                            </Link>
                            <Badge variant="outline" className="shrink-0 capitalize text-[0.65rem]">{draftTypeLabel(draft)}</Badge>
                          </div>
                          <Badge variant="outline" className="shrink-0 capitalize">{draft.status}</Badge>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </>
            )}
          </div>
        )}
      </section>
    </WorkspaceShell>
  );
}

export function NewDocumentDraftPage({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: workspace } = useWorkspace(workspaceId);
  const { currentUserEmail } = useWorkspaceMembersDirectory(workspaceId);

  const [docType, setDocType] = useState<ArtifactType>("feature");
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<ArtifactStatus>("proposed");
  const [owners, setOwners] = useState<string[]>([]);
  const [relationships, setRelationships] = useState<Array<{ type: ArtifactRelationshipType; target: string }>>([]);
  const [markdown, setMarkdown] = useState(PRIMARY_TEMPLATES[0]!.markdown);
  const [markdownEdited, setMarkdownEdited] = useState(false);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customId, setCustomId] = useState("");
  const [customPath, setCustomPath] = useState("");
  const [customCapabilities, setCustomCapabilities] = useState("");

  useEffect(() => {
    if (currentUserEmail && owners.length === 0) {
      setOwners([currentUserEmail]);
    }
  }, [currentUserEmail, owners.length]);

  const derivedSlug = slugify(title) || "untitled";
  const effectiveId = customId.trim() || `${docType}-${derivedSlug}`;
  const defaults = folderForType(docType);
  const effectivePath = customPath.trim() || `${defaults.folder}/${derivedSlug}.md`;
  const effectiveCapabilities: Capability[] = customCapabilities.trim()
    ? (customCapabilities.split(",").map((c) => c.trim()).filter(Boolean) as Capability[])
    : [workspace?.capabilities.includes(defaults.capability) ? defaults.capability : "core"];

  const selectTemplate = (nextType: ArtifactType) => {
    setDocType(nextType);
    if (!markdownEdited) {
      const tpl = PRIMARY_TEMPLATES.find((t) => t.type === nextType);
      if (tpl) setMarkdown(tpl.markdown);
    }
  };

  const create = concord.usePostApiWorkspacesWorkspaceIdDrafts({ mutation: {
    onSuccess: async (draft) => {
      await queryClient.invalidateQueries({ queryKey: concord.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId) });
      await navigate({ to: "/workspaces/$workspaceId/drafts/$draftId", params: { workspaceId, draftId: draft.id } });
    },
  } });

  return (
    <WorkspaceShell workspace={workspace} active="artifacts" title="New document">
      <section className={`${pagePad} mx-auto w-full max-w-4xl space-y-7`}>
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Link
            to="/workspaces/$workspaceId/artifacts"
            params={{ workspaceId }}
            search={{ q: "", type: [], status: [], owner: [], capability: [] }}
            className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
          >
            <ArrowLeftIcon className="size-3.5" />
            All documents
          </Link>
          <ChevronRightIcon className="size-3 opacity-50" aria-hidden="true" />
          <span className="text-foreground/80">New document</span>
        </nav>

        <header className="space-y-1.5 border-b border-border/80 pb-5">
          <h1 className={pageTitle}>New document draft</h1>
          <p className="max-w-[68ch] text-sm text-muted-foreground">
            Start from a template. Concord generates the Git file path, stable ID, and concord_version frontmatter automatically.
          </p>
        </header>

        <div className="space-y-3">
          <p className="text-xs font-medium text-muted-foreground">Choose a document type</p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {PRIMARY_TEMPLATES.map((tpl) => {
              const Icon = tpl.icon;
              const active = docType === tpl.type;
              return (
                <button
                  key={tpl.type}
                  type="button"
                  onClick={() => selectTemplate(tpl.type)}
                  className={`flex flex-col items-start gap-1.5 rounded-lg border p-3.5 text-left transition-colors ${
                    active ? "border-primary bg-primary/8 ring-1 ring-primary/30" : `${surfaceCard} hover:bg-muted/40`
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <Icon className="size-4 text-primary" />
                    <span>{tpl.label}</span>
                  </div>
                  <p className="text-xs leading-snug text-muted-foreground">{tpl.tagline}</p>
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Or pick another type:</span>
            <NativeSelect
              aria-label="Other document type"
              value={docType}
              onChange={(e) => selectTemplate(e.target.value as ArtifactType)}
              className="h-8 w-48 text-xs"
            >
              {artifactTypes.map((type) => (
                <NativeSelectOption key={type} value={type}>{type.replaceAll("-", " ")}</NativeSelectOption>
              ))}
            </NativeSelect>
            <Link
              to="/workspaces/$workspaceId/modules/$module"
              params={{ workspaceId, module: "product" }}
              search={{}}
              className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              <BookOpenIcon className="size-3.5" />
              Writing a user story? Use Stories
            </Link>
          </div>
        </div>

        <form
          className={`space-y-5 rounded-xl border ${surfaceCard} p-5 sm:p-7`}
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim() || owners.length === 0) return;
            create.mutate({ workspaceId, data: {
              path: effectivePath,
              artifact: {
                id: effectiveId,
                type: docType,
                title: title.trim(),
                status,
                owners,
                capabilities: effectiveCapabilities,
                relationships,
                markdown,
              },
            } });
          }}
        >
          <FieldGroup>
            <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
              <Field>
                <FieldLabel htmlFor="new-doc-title">Title</FieldLabel>
                <Input
                  id="new-doc-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={`e.g. ${docType === "decision" ? "Use local volume for command artifacts" : docType === "requirement" ? "Passwords must be at least 12 characters" : "Checkout flow"}`}
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-doc-status">Status</FieldLabel>
                <NativeSelect id="new-doc-status" value={status} onChange={(e) => setStatus(e.target.value as ArtifactStatus)}>
                  {artifactStatuses.map((s) => (
                    <NativeSelectOption key={s} value={s}>{s}</NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </FieldGroup>

            <Field>
              <FieldLabel htmlFor="new-doc-owners">Owners</FieldLabel>
              <OwnerPicker workspaceId={workspaceId} value={owners} onChange={setOwners} id="new-doc-owners" />
            </Field>

            <Field>
              <FieldLabel>Relationships (optional)</FieldLabel>
              <RelationshipPicker workspaceId={workspaceId} value={relationships} onChange={setRelationships} />
            </Field>

            <Field>
              <FieldLabel htmlFor="new-doc-markdown">Content (Markdown)</FieldLabel>
              <Textarea
                id="new-doc-markdown"
                value={markdown}
                onChange={(e) => {
                  setMarkdown(e.target.value);
                  setMarkdownEdited(true);
                }}
                className="min-h-64 font-mono text-sm"
                required
              />
            </Field>

            <div className="rounded-md border bg-muted/20 p-3">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex w-full items-center justify-between text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                <span>
                  Git metadata: <code className="font-mono text-foreground">{effectivePath}</code> · ID <code className="font-mono text-foreground">{effectiveId}</code>
                </span>
                <ChevronDownIcon className={`size-4 transition-transform ${showAdvanced ? "rotate-180" : ""}`} />
              </button>
              {showAdvanced ? (
                <div className="mt-3 grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="adv-id">Stable ID</FieldLabel>
                    <Input id="adv-id" value={customId} onChange={(e) => setCustomId(e.target.value)} placeholder={effectiveId} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="adv-path">Repository path</FieldLabel>
                    <Input id="adv-path" value={customPath} onChange={(e) => setCustomPath(e.target.value)} placeholder={effectivePath} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="adv-caps">Capabilities</FieldLabel>
                    <Input id="adv-caps" value={customCapabilities} onChange={(e) => setCustomCapabilities(e.target.value)} placeholder={effectiveCapabilities.join(", ")} />
                  </Field>
                </div>
              ) : null}
            </div>
          </FieldGroup>

          {create.isError ? <ErrorAlert message={create.error.message} /> : null}
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={create.isPending || !title.trim() || owners.length === 0}>
              {create.isPending ? "Creating draft..." : "Create draft"}
            </Button>
          </div>
        </form>
      </section>
    </WorkspaceShell>
  );
}
