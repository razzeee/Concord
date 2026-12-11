import * as concord from "@/api/generated/concord";
import { useMemo, useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import { replaceEqualDeep } from "@tanstack/react-query";
import {
  ChevronDownIcon,
  FileCode2Icon,
  LayoutListIcon,
  Trash2Icon,
} from "lucide-react";
import type {
  ArtifactCollection,
  ContextDraft,
  ContextDraftPreview,
  ContextPublicationMode,
  DraftArtifactInput,
} from "@concord/contracts";
import { artifactStatusSchema } from "@concord/contracts";
import {
  createContextTargetResolver,
  projectStoryMarkdown,
  updateStoryMarkdown,
} from "@concord/context/story";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { RichCombobox } from "@/components/rich-combobox";
import {
  buildStoryInlineFindings,
  findQuoteInText,
  parseStoryBlocks,
  type StoryInlineFinding,
  type StorySectionKey,
} from "@/lib/story-annotations";
import {
  featureToRichOption,
  OwnerPicker,
  RelationshipPicker,
} from "@/components/document-pickers";
import { gitForgeDisplayName } from "@/lib/git-forge";

function SectionFindingPills({
  findings,
  ordinalById,
  activeFindingId,
  onSelectFinding,
}: {
  findings: StoryInlineFinding[];
  ordinalById: Map<string, number>;
  activeFindingId?: string | null | undefined;
  onSelectFinding?: ((id: string) => void) | undefined;
}) {
  if (findings.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {findings.map((finding) => {
        const isActive = activeFindingId === finding.id;
        const tone =
          finding.category === "requirement_conflict" ||
          finding.category === "design_conflict"
            ? "border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/15"
            : finding.category === "risk"
              ? "border-warning/35 bg-warning/10 text-warning hover:bg-warning/15"
              : finding.category === "acceptance_gap"
                ? "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15"
                : "border-border bg-secondary text-secondary-foreground hover:bg-accent";
        const shortLabel =
          finding.category === "acceptance_gap"
            ? "Gap"
            : finding.category === "requirement_conflict"
              ? "Conflict"
              : finding.category === "design_conflict"
                ? "Design"
                : finding.category === "risk"
                  ? "Risk"
                  : "Suggestion";
        const ordinal = ordinalById.get(finding.id);
        return (
          <button
            key={finding.id}
            type="button"
            aria-pressed={isActive}
            onClick={() => onSelectFinding?.(finding.id)}
            className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[0.68rem] font-medium transition-colors ${tone} ${isActive ? "ring-1 ring-current" : ""}`}
          >
            {ordinal !== undefined ? (
              <span className="font-mono font-semibold tabular-nums">
                {ordinal}
              </span>
            ) : null}
            <span>{shortLabel}</span>
          </button>
        );
      })}
    </span>
  );
}

export function StoryForm({
  workspaceId,
  draft,
  initialArtifact,
  initialDirty = false,
  features,
  featureError,
  pending,
  preview,
  publicationMode,
  provider,
  onChange,
  onDraftChange,
  onSave,
  saveLabel = "Save draft",
  saveDisabled = false,
  onDelete,
  resolveMode,
  activeFindingId,
  onSelectFinding,
  renderSidebar,
  renderSubmission,
}: {
  workspaceId: string;
  renderSubmission?: (artifact: DraftArtifactInput) => React.ReactNode;
  renderSidebar?: (
    addFinding: ((area: string, text: string) => void) | undefined,
    dirty: boolean,
    focusPassage: (section: StorySectionKey, quote: string) => void,
  ) => React.ReactNode;
  publicationMode?: ContextPublicationMode | undefined;
  provider?: string | null | undefined;
  draft: Pick<ContextDraft, "path" | "baseRevision" | "artifact"> & {
    id?: string;
  };
  initialArtifact?: DraftArtifactInput;
  initialDirty?: boolean;
  features?: ArtifactCollection | undefined;
  featureError?: Error | null | undefined;
  pending: boolean;
  preview?: ContextDraftPreview | undefined;
  onChange?: (fields?: Record<string, unknown>) => void;
  onDraftChange?: (artifact: DraftArtifactInput) => void;
  onSave?: (artifact: DraftArtifactInput) => Promise<unknown>;
  saveLabel?: string;
  saveDisabled?: boolean;
  onDelete?: () => void;
  resolveMode?: {
    submitLabel: string;
    onSubmit: (artifact: DraftArtifactInput) => void;
    onAbandon: () => void;
  };
  activeFindingId?: string | null;
  onSelectFinding?: (id: string) => void;
}) {
  const startingArtifact = initialArtifact ?? draft.artifact;
  const repositories =
    concord.useGetApiWorkspacesWorkspaceIdRepositories(workspaceId);
  const applications = (repositories.data ?? []).filter(
    (repo) =>
      repo.kind !== "context" &&
      (repo.activeGitHost || repo.provider?.fullName),
  );
  const primaryApplication = applications.find(
    (repo) => repo.kind === "primary_application",
  );
  const primaryRepositoryName =
    primaryApplication?.activeRepository?.fullName ??
    primaryApplication?.provider?.fullName ??
    primaryApplication?.url;
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const criteriaRef = useRef<HTMLTextAreaElement>(null);
  const [artifact, setArtifact] = useState(startingArtifact);
  const targetRepositoryId = artifact.targetRepositoryId;
  const pinsPrimaryApplication =
    primaryApplication !== undefined &&
    targetRepositoryId === primaryApplication.id;
  const [bodyFields, setBodyFields] = useState(() =>
    projectStoryMarkdown(startingArtifact.markdown),
  );
  const [sectionSource, setSectionSource] = useState(startingArtifact.markdown);
  const [dirty, setDirty] = useState(initialDirty);
  const editVersion = useRef(0);
  useBlocker({
    disabled: !dirty,
    enableBeforeUnload: dirty,
    shouldBlockFn: ({ current, next }) =>
      dirty &&
      current.pathname !== next.pathname &&
      !window.confirm("Leave this story without saving your changes?"),
  });
  const [repair, setRepair] = useState(false);
  const [showMeta, setShowMeta] = useState(false);
  const [localError, setLocalError] = useState<string>();
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);

  const aiReview = concord.useGetApiWorkspacesWorkspaceIdDraftsDraftIdAiReview(
    workspaceId,
    draft.id ?? "",
    {
      query: { staleTime: 10_000, enabled: Boolean(draft.id) && !resolveMode },
    },
  );
  const descriptionBlocks = useMemo(
    () => parseStoryBlocks(bodyFields.description, "description"),
    [bodyFields.description],
  );
  const criteriaBlocks = useMemo(
    () =>
      parseStoryBlocks(bodyFields.acceptanceCriteria, "acceptance_criteria"),
    [bodyFields.acceptanceCriteria],
  );
  const inlineFindings = useMemo(() => {
    const report = aiReview.data?.report;
    if (!report) return [];
    return buildStoryInlineFindings(report, descriptionBlocks, criteriaBlocks);
  }, [aiReview.data?.report, descriptionBlocks, criteriaBlocks]);
  const ordinalById = useMemo(() => {
    const map = new Map<string, number>();
    inlineFindings.forEach((f, idx) => map.set(f.id, idx + 1));
    return map;
  }, [inlineFindings]);
  const descriptionFindings = useMemo(
    () => inlineFindings.filter((f) => f.targetSection === "description"),
    [inlineFindings],
  );
  const criteriaFindings = useMemo(
    () =>
      inlineFindings.filter((f) => f.targetSection === "acceptance_criteria"),
    [inlineFindings],
  );

  function focusPassage(section: StorySectionKey, quote: string) {
    const isDescription = section === "description";
    const targetRef = isDescription ? descriptionRef : criteriaRef;
    const text = isDescription
      ? bodyFields.description
      : bodyFields.acceptanceCriteria;
    const range = findQuoteInText(text, quote);
    const applyFocus = () => {
      const el = targetRef.current;
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus();
      if (range) {
        el.setSelectionRange(range.start, range.end);
      }
    };
    if (repair) {
      setRepair(false);
      requestAnimationFrame(applyFocus);
    } else {
      applyFocus();
    }
  }

  const projection = projectStoryMarkdown(artifact.markdown);
  const review = publicationMode === "forge_review";
  const providerName = gitForgeDisplayName(provider);
  const ready = !dirty && Boolean(preview && !preview.errors.length);
  const hasErrors = !dirty && Boolean(preview && preview.errors.length > 0);
  const feature =
    artifact.relationships.find((item) => item.type === "part-of")?.target ??
    "";
  const extraRelationships = artifact.relationships.filter(
    (item) => item.type !== "part-of",
  );
  const featureCurrent =
    features &&
    features.indexedRevision === draft.baseRevision &&
    features.indexStatus === "current";
  const featureOptions = featureCurrent
    ? features.artifacts.filter(
        (item) => item.type === "feature" && item.authoritative && item.id,
      )
    : [];
  const resolveTarget = useMemo(
    () => createContextTargetResolver(features?.artifacts ?? []),
    [features?.artifacts],
  );
  const selectedOption = featureOptions.find(
    (item) => item.path === resolveTarget(draft.path, feature),
  );
  const displayedFeature = selectedOption?.id ?? feature;

  const change = (
    patch: Partial<DraftArtifactInput>,
    hasSectionError = Boolean(localError),
  ) => {
    editVersion.current += 1;
    const next = { ...artifact, ...patch };
    const baseline: Record<string, unknown> = {
      ...draft.artifact,
      targetRepositoryId: draft.artifact.targetRepositoryId ?? null,
    };
    const changedFields = Object.entries({
      ...next,
      targetRepositoryId: next.targetRepositoryId ?? null,
    }).filter(
      ([name, value]) =>
        replaceEqualDeep(baseline[name], value) !== baseline[name],
    );
    const changed = hasSectionError || initialDirty || changedFields.length > 0;
    setArtifact(next);
    onDraftChange?.(
      hasSectionError
        ? {
            ...next,
            markdown: updateStoryMarkdown(sectionSource, bodyFields, {
              allowSectionBreaks: true,
            }),
          }
        : next,
    );
    setDirty(changed);
    const fields = Object.fromEntries(changedFields);
    if (hasSectionError) {
      fields.description = bodyFields.description;
      fields.acceptanceCriteria = bodyFields.acceptanceCriteria;
    }
    onChange?.(changed ? fields : undefined);
  };

  const errors = (field: string) =>
    preview?.errors.filter(
      (item) =>
        item.field === `${draft.path}:${field}` ||
        (field === "relationships" &&
          item.field?.startsWith(`${draft.path}:relationships`)),
    ) ?? [];

  const markdownChange = (
    field: "description" | "acceptanceCriteria",
    value: string,
  ) => {
    setBodyFields((current) => ({ ...current, [field]: value }));
    try {
      change(
        {
          markdown: updateStoryMarkdown(sectionSource, {
            ...bodyFields,
            [field]: value,
          }),
        },
        false,
      );
      setLocalError(undefined);
    } catch (error) {
      editVersion.current += 1;
      setDirty(true);
      onDraftChange?.({
        ...artifact,
        markdown: updateStoryMarkdown(
          sectionSource,
          { ...bodyFields, [field]: value },
          { allowSectionBreaks: true },
        ),
      });
      onChange?.({
        ...artifact,
        description: bodyFields.description,
        acceptanceCriteria: bodyFields.acceptanceCriteria,
        [field]: value,
      });
      setLocalError((error as Error).message);
    }
  };

  const stateBadge = dirty
    ? { label: "Unsaved changes", variant: "secondary" as const }
    : hasErrors
      ? {
          label: `${preview!.errors.length} ${preview!.errors.length === 1 ? "issue" : "issues"}`,
          variant: "destructive" as const,
        }
      : ready
        ? {
            label: review ? "Ready for review" : "Ready to publish",
            variant: "default" as const,
          }
        : {
            label: draft.id ? "Draft saved" : "Not saved",
            variant: "outline" as const,
          };

  function addFinding(area: string, text: string) {
    const field =
      area === "acceptance_criteria" ? "acceptanceCriteria" : "description";
    markdownChange(
      field,
      [bodyFields[field].trimEnd(), text].filter(Boolean).join("\n\n"),
    );
  }

  return (
    <>
      <form
        className="flex min-w-0 flex-col gap-5"
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending || localError) return;
          if (resolveMode) {
            resolveMode.onSubmit(artifact);
            return;
          }
          if (!onSave) return;
          const savingVersion = editVersion.current;
          try {
            await onSave(artifact);
            if (savingVersion === editVersion.current) setDirty(false);
          } catch {
            /* The parent displays the request error; keep the buffer. */
          }
        }}
      >
        {/* Status strip */}
        {!resolveMode ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <Badge variant={stateBadge.variant}>{stateBadge.label}</Badge>
              <span className="text-xs text-muted-foreground">
                {!publicationMode
                  ? "Loading publication settings..."
                  : review
                    ? providerName
                      ? `Publishing opens a pull request for review in ${providerName}.`
                      : "Publishing opens a pull request for review."
                    : "Publishes directly to the context repository."}
              </span>
            </div>
            {onDelete ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                disabled={pending}
                onClick={() => setConfirmCloseOpen(true)}
              >
                <Trash2Icon className="size-3.5" />
                Delete draft
              </Button>
            ) : null}
          </div>
        ) : null}

        <FieldSet disabled={pending}>
          <FieldLegend className="sr-only">Story details</FieldLegend>
          <FieldGroup className="gap-5">
            {/* Title + Status row (aligned with New Document) */}
            <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
              <Field data-invalid={errors("title").length > 0}>
                <FieldLabel htmlFor="story-title">Title</FieldLabel>
                <Input
                  id="story-title"
                  value={artifact.title}
                  placeholder="e.g. Support partial refunds on settled invoices"
                  onChange={(event) => change({ title: event.target.value })}
                  aria-invalid={errors("title").length > 0}
                />
                <FieldError errors={errors("title")} />
              </Field>
              <Field>
                <FieldLabel htmlFor="story-status">Artifact status</FieldLabel>
                <NativeSelect
                  id="story-status"
                  value={artifact.status}
                  onChange={(event) =>
                    change({
                      status: artifactStatusSchema.parse(event.target.value),
                    })
                  }
                >
                  {artifactStatusSchema.options.map((status) => (
                    <NativeSelectOption key={status} value={status}>
                      {status}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </FieldGroup>

            {/* Owners (aligned with New Document's OwnerPicker) */}
            <Field data-invalid={errors("owners").length > 0}>
              <FieldLabel htmlFor="story-owner">Owner</FieldLabel>
              <OwnerPicker
                workspaceId={workspaceId}
                value={artifact.owners}
                onChange={(owners) => change({ owners })}
                id="story-owner"
              />
              <FieldError errors={errors("owners")} />
            </Field>

            <Field>
              <FieldLabel htmlFor="story-target">Target repository</FieldLabel>
              <NativeSelect
                id="story-target"
                value={targetRepositoryId ?? ""}
                disabled={!repositories.isSuccess}
                onChange={(event) =>
                  change({ targetRepositoryId: event.target.value || null })
                }
              >
                <NativeSelectOption
                  value={pinsPrimaryApplication ? targetRepositoryId : ""}
                >
                  {primaryRepositoryName
                    ? `${primaryRepositoryName}, workspace default`
                    : "Workspace default"}
                </NativeSelectOption>
                {targetRepositoryId &&
                !applications.some((repo) => repo.id === targetRepositoryId) ? (
                  <NativeSelectOption value={targetRepositoryId}>
                    Unavailable target repository
                  </NativeSelectOption>
                ) : null}
                {applications
                  .filter((repo) => repo.kind !== "primary_application")
                  .map((repo) => (
                    <NativeSelectOption key={repo.id} value={repo.id}>
                      {repo.activeRepository?.fullName ??
                        repo.provider?.fullName ??
                        repo.url}
                    </NativeSelectOption>
                  ))}
              </NativeSelect>
              <FieldDescription>
                {repositories.isError
                  ? "Could not load repositories. The current target is kept."
                  : pinsPrimaryApplication
                    ? "This story stays on this repository if the workspace default changes."
                    : "Default repository for Workbench threads started from this story."}
              </FieldDescription>
              {pinsPrimaryApplication && repositories.isSuccess ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={() => change({ targetRepositoryId: null })}
                >
                  Follow workspace default
                </Button>
              ) : null}
            </Field>
            <Field data-invalid={errors("relationships").length > 0}>
              <FieldLabel htmlFor="story-feature">Feature, optional</FieldLabel>
              <RichCombobox
                id="story-feature"
                value={displayedFeature}
                disabled={!featureCurrent}
                onValueChange={(next) =>
                  change({
                    relationships: [
                      ...extraRelationships,
                      ...(next
                        ? [{ type: "part-of" as const, target: next }]
                        : []),
                    ],
                  })
                }
                options={[
                  { value: "", label: "Unlinked" },
                  ...(feature &&
                  !featureOptions.some((item) => item.id === displayedFeature)
                    ? [
                        {
                          value: feature,
                          label: `${feature} (no longer available) in this snapshot`,
                          badge: "missing",
                        },
                      ]
                    : []),
                  ...featureOptions.map(featureToRichOption),
                ]}
                popupLabel="Choose a parent feature"
                searchLabel="Search features"
                listLabel="Features"
                placeholder="Unlinked"
                searchPlaceholder="Search features by title or path…"
                emptyText="No matching features."
                aria-invalid={errors("relationships").length > 0}
                className="w-full"
              />
              <FieldDescription>
                {featureError
                  ? featureError.message
                  : !features
                    ? "Loading features..."
                    : !featureCurrent
                      ? "Features aren't available for this draft. The current parent is kept."
                      : "Links this story to a parent feature from the draft's commit."}
              </FieldDescription>
              <FieldError errors={errors("relationships")} />
            </Field>

            <Field>
              <FieldLabel>Additional relationships (optional)</FieldLabel>
              <RelationshipPicker
                workspaceId={workspaceId}
                value={extraRelationships}
                onChange={(next) =>
                  change({
                    relationships: [
                      ...(feature
                        ? [{ type: "part-of" as const, target: feature }]
                        : []),
                      ...next.filter((item) => item.type !== "part-of"),
                    ],
                  })
                }
              />
            </Field>

            {/* Story Content with Markdown mode toggle */}
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-4">
                <span className="text-xs font-medium text-muted-foreground">
                  Story content
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    if (localError && !repair) {
                      const markdown = updateStoryMarkdown(
                        artifact.markdown,
                        bodyFields,
                        { allowSectionBreaks: true },
                      );
                      change({ markdown }, false);
                      setSectionSource(markdown);
                      setLocalError(undefined);
                    } else {
                      setBodyFields(projectStoryMarkdown(artifact.markdown));
                    }
                    setRepair(!repair);
                  }}
                >
                  {repair ? (
                    <LayoutListIcon className="size-3.5" />
                  ) : (
                    <FileCode2Icon className="size-3.5" />
                  )}
                  {repair ? "Return to story fields" : "Edit full Markdown"}
                </Button>
              </div>

              {projection.errors.length ? (
                <Alert variant="destructive">
                  <AlertTitle>Repair story sections</AlertTitle>
                  <AlertDescription>
                    {projection.errors.map((item) => item.message).join(" ")}
                  </AlertDescription>
                </Alert>
              ) : null}

              {repair ? (
                <Field>
                  <FieldLabel htmlFor="story-markdown">
                    Markdown body
                  </FieldLabel>
                  <Textarea
                    id="story-markdown"
                    className="min-h-72 font-mono text-sm"
                    value={artifact.markdown}
                    onChange={(event) => {
                      setSectionSource(event.target.value);
                      change({ markdown: event.target.value });
                    }}
                  />
                  <FieldDescription>
                    Fix these headings. Other sections are left as they are.
                  </FieldDescription>
                </Field>
              ) : (
                <>
                  <Field data-invalid={errors("description").length > 0}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <FieldLabel htmlFor="story-description">
                        Description
                      </FieldLabel>
                      <SectionFindingPills
                        findings={descriptionFindings}
                        ordinalById={ordinalById}
                        activeFindingId={activeFindingId}
                        onSelectFinding={onSelectFinding}
                      />
                    </div>
                    <Textarea
                      ref={descriptionRef}
                      id="story-description"
                      className="min-h-36 font-mono text-sm"
                      placeholder="Describe the user problem, context, and intended outcome..."
                      disabled={projection.errors.length > 0}
                      value={bodyFields.description}
                      onChange={(event) =>
                        markdownChange("description", event.target.value)
                      }
                      aria-invalid={errors("description").length > 0}
                    />
                    <FieldDescription>Markdown is supported.</FieldDescription>
                    <FieldError errors={errors("description")} />
                  </Field>
                  <Field data-invalid={errors("acceptanceCriteria").length > 0}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <FieldLabel htmlFor="story-criteria">
                        Acceptance criteria
                      </FieldLabel>
                      <SectionFindingPills
                        findings={criteriaFindings}
                        ordinalById={ordinalById}
                        activeFindingId={activeFindingId}
                        onSelectFinding={onSelectFinding}
                      />
                    </div>
                    <Textarea
                      ref={criteriaRef}
                      id="story-criteria"
                      className="min-h-36 font-mono text-sm"
                      placeholder="- Given ... when ... then ..."
                      disabled={projection.errors.length > 0}
                      value={bodyFields.acceptanceCriteria}
                      onChange={(event) =>
                        markdownChange("acceptanceCriteria", event.target.value)
                      }
                      aria-invalid={errors("acceptanceCriteria").length > 0}
                    />
                    <FieldDescription>
                      What must be true when this is done. Markdown lists work.
                    </FieldDescription>
                    <FieldError errors={errors("acceptanceCriteria")} />
                  </Field>
                </>
              )}
            </div>

            {/* Git metadata strip (aligned with New Document) */}
            <div className="rounded-md border bg-muted/20 p-3">
              <button
                type="button"
                onClick={() => setShowMeta((v) => !v)}
                className="flex w-full items-center justify-between gap-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                <span className="min-w-0 truncate">
                  Git metadata:{" "}
                  <code className="font-mono text-foreground">
                    {draft.path}
                  </code>
                  {artifact.id ? (
                    <>
                      {" "}
                      (ID{" "}
                      <code className="font-mono text-foreground">
                        {artifact.id}
                      </code>
                      )
                    </>
                  ) : null}
                </span>
                <ChevronDownIcon
                  className={`size-4 shrink-0 transition-transform ${showMeta ? "rotate-180" : ""}`}
                />
              </button>
              {showMeta ? (
                <dl className="mt-3 grid grid-cols-1 gap-3 border-t pt-3 text-xs sm:grid-cols-3">
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Repository path</dt>
                    <dd className="mt-0.5 break-all font-mono text-foreground">
                      {draft.path}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Stable ID</dt>
                    <dd className="mt-0.5 break-all font-mono text-foreground">
                      {artifact.id ?? "Assigned automatically"}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Base revision</dt>
                    <dd className="mt-0.5 font-mono text-pin">
                      {draft.baseRevision.slice(0, 7)}
                    </dd>
                  </div>
                </dl>
              ) : null}
            </div>
          </FieldGroup>
        </FieldSet>

        {localError ? (
          <Alert variant="destructive">
            <AlertTitle>Source preserved</AlertTitle>
            <AlertDescription>{localError}</AlertDescription>
          </Alert>
        ) : null}

        <div
          id="story-actions"
          className="flex scroll-mt-6 flex-wrap items-center gap-3 border-t border-border pt-5"
        >
          {resolveMode ? (
            <>
              <Button type="submit" disabled={pending || Boolean(localError)}>
                {resolveMode.submitLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setConfirmCloseOpen(true)}
              >
                Abandon draft
              </Button>
            </>
          ) : (
            <>
              <Button
                type="submit"
                variant={dirty || !ready ? "default" : "outline"}
                disabled={pending || saveDisabled || Boolean(localError)}
              >
                {pending ? "Saving..." : saveLabel}
              </Button>
              {!localError && renderSubmission?.(artifact)}
              {preview ? (
                <a
                  href="#story-preview"
                  className="text-sm text-primary underline"
                >
                  Jump to preview
                </a>
              ) : null}
              <p role="status" className="w-full text-xs text-muted-foreground">
                {localError
                  ? "Repair the story sections before saving."
                  : "Workspace editors can resume a saved draft."}
              </p>
            </>
          )}
        </div>
      </form>
      {renderSidebar?.(
        pending || repair || localError || projection.errors.length
          ? undefined
          : addFinding,
        dirty,
        focusPassage,
      )}
      <ConfirmDialog
        open={confirmCloseOpen}
        onOpenChange={setConfirmCloseOpen}
        title={
          resolveMode ? "Abandon conflicted draft?" : "Delete story draft?"
        }
        description={
          resolveMode
            ? "This draft will be closed without publishing. You can still inspect or reopen its saved content later."
            : dirty
              ? "You have unsaved edits in this story. Closing the draft discards unsaved edits, though previously saved content stays in history."
              : "This draft will be closed without publishing. Previously saved content stays in history and can be reopened later."
        }
        confirmLabel={resolveMode ? "Abandon draft" : "Delete draft"}
        pending={pending}
        onConfirm={() => {
          setConfirmCloseOpen(false);
          if (resolveMode) resolveMode.onAbandon();
          else onDelete?.();
        }}
      />
    </>
  );
}
