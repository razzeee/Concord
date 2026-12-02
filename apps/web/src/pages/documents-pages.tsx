import { useEffect, useId, useMemo, useState } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { useMutation, useQuery } from "@tanstack/react-query";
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
  type ContextDraft,
  type DraftArtifactInput,
  type WorkspaceMember,
} from "@concord/contracts";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api-client";
import { ErrorAlert, pagePad, PageHeading, sectionTitle, sessionQuery, SourceNotice, workspaceFor, WorkspaceShell } from "@/lib/page-primitives";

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
  const session = useQuery(sessionQuery());
  const membersQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "members"],
    queryFn: () => api<WorkspaceMember[]>(`/api/workspaces/${workspaceId}/members`),
    retry: false,
    staleTime: 60_000,
  });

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

function relationshipDocumentTitle(document: RelationshipDocument) {
  return document.title || document.path || document.id;
}

function relationshipDocumentType(document: RelationshipDocument) {
  return document.type?.replaceAll("-", " ") ?? "document";
}

function RelationshipDocumentDetails({ document, id }: { document: RelationshipDocument; id?: string }) {
  const title = relationshipDocumentTitle(document);
  return (
    <span id={id} className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium" title={title ?? undefined}>{title}</span>
        <Badge variant="secondary">{relationshipDocumentType(document)}</Badge>
      </span>
      {document.path && document.path !== title ? (
        <span className="truncate font-mono text-xs font-normal text-muted-foreground" title={document.path}>
          {document.path}
        </span>
      ) : null}
    </span>
  );
}

function RelationshipDocumentPicker({
  documents,
  selectedDocument,
  onSelect,
}: {
  documents: RelationshipDocument[];
  selectedDocument: RelationshipDocument | null;
  onSelect: (document: RelationshipDocument | null) => void;
}) {
  const { contains } = Combobox.useFilter();
  const selectedDetailsId = useId();

  return (
    <Combobox.Root
      items={documents}
      value={selectedDocument}
      onValueChange={onSelect}
      itemToStringLabel={(document) => relationshipDocumentTitle(document) ?? ""}
      filter={(document, query) => contains(
        [document.title, document.path, document.id, document.type, relationshipDocumentType(document)].join(" "),
        query,
      )}
      autoHighlight
    >
      <Combobox.Trigger
        render={<Button type="button" variant="outline" />}
        aria-label="Target document"
        aria-describedby={selectedDocument ? selectedDetailsId : undefined}
        className="h-auto min-h-8 min-w-0 flex-[1_1_13rem] justify-between gap-2 py-1.5 text-left"
      >
        {selectedDocument ? (
          <RelationshipDocumentDetails document={selectedDocument} id={selectedDetailsId} />
        ) : (
          <span className="truncate font-normal text-muted-foreground">Select a workspace document…</span>
        )}
        <ChevronDownIcon aria-hidden="true" data-icon="inline-end" className="text-muted-foreground" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={4} className="isolate z-50 outline-none">
          <Combobox.Popup
            aria-label="Choose a workspace document"
            className="flex max-h-(--available-height) w-[min(max(var(--anchor-width),22rem),var(--available-width))] flex-col gap-1 overflow-hidden rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none"
          >
            <InputGroup className="shrink-0">
              <Combobox.Input
                render={<InputGroupInput />}
                aria-label="Search workspace documents"
                placeholder="Search by title, path, or type…"
              />
              <InputGroupAddon><SearchIcon aria-hidden="true" /></InputGroupAddon>
            </InputGroup>
            {selectedDocument ? (
              <Combobox.Clear render={<Button type="button" variant="ghost" size="sm" />} tabIndex={0} className="self-start">
                Clear selection
              </Combobox.Clear>
            ) : null}
            <Combobox.Empty className="px-2 py-4 text-center text-sm text-muted-foreground empty:hidden">
              No matching documents.
            </Combobox.Empty>
            <Combobox.List aria-label="Workspace documents" className="max-h-72 overflow-y-auto overscroll-contain">
              {(document: RelationshipDocument) => (
                <Combobox.Item
                  key={document.artifactId}
                  value={document}
                  className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  <RelationshipDocumentDetails document={document} />
                  <span className="size-4 shrink-0" aria-hidden="true">
                    <Combobox.ItemIndicator><CheckIcon className="size-4" /></Combobox.ItemIndicator>
                  </span>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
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
  const artifactsQuery = useQuery({
    queryKey: ["workspaces", workspaceId, "artifacts", "picker"],
    queryFn: () => api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts`),
    staleTime: 60_000,
  });
  const [relType, setRelType] = useState<ArtifactRelationshipType>("part-of");
  const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(null);
  const [customTarget, setCustomTarget] = useState("");

  const availableArtifacts = useMemo(
    () => (artifactsQuery.data?.artifacts ?? []).filter((artifact) => artifact.id || artifact.path),
    [artifactsQuery.data],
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
          <RelationshipDocumentPicker
            documents={availableArtifacts}
            selectedDocument={selectedDocument}
            onSelect={(document) => setSelectedDocumentId(document?.artifactId ?? null)}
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
                  <RelationshipDocumentDetails document={matched} />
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
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
  const artifacts = useQuery({
    queryKey: ["workspaces", workspaceId, "artifacts", search],
    queryFn: () => {
      const query = new URLSearchParams();
      if (search.q) query.set("q", search.q);
      search.type.forEach((value) => query.append("type", value));
      search.status.forEach((value) => query.append("status", value));
      search.owner.forEach((value) => query.append("owner", value));
      search.capability.forEach((value) => query.append("capability", value));
      const suffix = query.size ? `?${query}` : "";
      return api<ArtifactCollection>(`/api/workspaces/${workspaceId}/artifacts${suffix}`);
    },
  });

  const canCreate = Boolean(workspace?.actions.some((action) => action === "product.use" || action === "design.use" || action === "delivery.use"));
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
      <section className={`${pagePad} flex max-w-6xl flex-col gap-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Documents</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Features, requirements, architecture decisions, and plans stored as versioned Markdown in Git.
            </p>
          </div>
          {canCreate ? (
            <Button size="sm" render={<Link to="/workspaces/$workspaceId/drafts/new" params={{ workspaceId }} />}>
              <PlusIcon data-icon="inline-start" />
              New document
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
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
            <InputGroup className="min-w-60 flex-1">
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
            <Button type="submit" size="sm">Apply</Button>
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
            <Card>
              <CardContent className="p-0">
                {artifacts.data.artifacts.length > 0 ? (
                  <ul className="divide-y">
                    {artifacts.data.artifacts.map((artifact) => (
                      <li key={artifact.path}>
                        <Link
                          to="/workspaces/$workspaceId/artifact"
                          params={{ workspaceId }}
                          search={{ path: artifact.path }}
                          className="grid grid-cols-1 items-center gap-3 px-4 py-3.5 no-underline transition-colors hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_auto]"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                              <span className="truncate text-sm font-medium text-foreground">
                                {artifact.title ?? artifact.path.split("/").at(-1)}
                              </span>
                              {artifact.type ? (
                                <Badge variant="outline" className="capitalize text-[.65rem]">
                                  {artifact.type.replaceAll("-", " ")}
                                </Badge>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
                              <code className="truncate font-mono text-[.68rem]">{artifact.path}</code>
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
                    {canCreate ? (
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
      </section>
    </WorkspaceShell>
  );
}

export function NewDocumentDraftPage({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate();
  const { data: workspace } = useQuery(workspaceFor(workspaceId));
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

  const create = useMutation({
    mutationFn: ({ path, artifact }: { path: string; artifact: DraftArtifactInput }) =>
      api<ContextDraft>(`/api/workspaces/${workspaceId}/drafts`, {
        method: "POST",
        body: JSON.stringify({ path, artifact }),
      }),
    onSuccess: (draft) =>
      navigate({ to: "/workspaces/$workspaceId/drafts/$draftId", params: { workspaceId, draftId: draft.id } }),
  });

  return (
    <WorkspaceShell workspace={workspace} active="artifacts" title="New document">
      <section className={`${pagePad} max-w-4xl space-y-6`}>
        <Link
          to="/workspaces/$workspaceId/artifacts"
          params={{ workspaceId }}
          search={{ q: "", type: [], status: [], owner: [], capability: [] }}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
          All documents
        </Link>

        <PageHeading description="Start from a template. Concord generates the Git file path, stable ID, and concord_version frontmatter automatically.">
          New document draft
        </PageHeading>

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
                  className={`flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-colors ${
                    active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border bg-card hover:bg-muted/40"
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
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim() || owners.length === 0) return;
            create.mutate({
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
            });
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
