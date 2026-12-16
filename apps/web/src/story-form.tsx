import * as concord from "@/api/generated/concord";
import { useAuthoringContext } from "@/authoring-context";
import { RefineDraft } from "@/refine-draft";
import { ProposedEdits } from "@/proposed-edits";
import { LinkedDrafts } from "@/linked-drafts";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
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
  StoryAssistance,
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
import { ConfirmDialog } from "@/components/confirm-dialog";
import { MarkdownSource } from "@/components/markdown-editor";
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
            className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-2xs font-medium transition-colors ${tone} ${isActive ? "ring-1 ring-current" : ""}`}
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

export const discardStoryConfirmation = {
  title: "Discard changes?",
  description:
    "This removes the unpublished changes for all editors. You can reopen them from the story list.",
  confirmLabel: "Discard changes",
};

export function mergeStorySections(
  base: string,
  local: string,
  saved: string,
  attempted = new Set<string>(),
) {
  const before = projectStoryMarkdown(base);
  const mine = projectStoryMarkdown(local);
  const latest = projectStoryMarkdown(saved);
  if (before.errors.length || mine.errors.length || latest.errors.length)
    return;
  if (updateStoryMarkdown(base, mine) !== local) return;
  return updateStoryMarkdown(saved, {
    description:
      mine.description === before.description && !attempted.has("description")
        ? latest.description
        : mine.description,
    acceptanceCriteria:
      mine.acceptanceCriteria === before.acceptanceCriteria &&
      !attempted.has("acceptanceCriteria")
        ? latest.acceptanceCriteria
        : mine.acceptanceCriteria,
  });
}

export function changedStoryFields(
  before: DraftArtifactInput,
  after: DraftArtifactInput,
) {
  const baseline: Record<string, unknown> = {
    ...before,
    targetRepositoryId: before.targetRepositoryId ?? null,
  };
  return Object.fromEntries(
    Object.entries({
      ...after,
      targetRepositoryId: after.targetRepositoryId ?? null,
    }).filter(
      ([name, value]) =>
        replaceEqualDeep(baseline[name], value) !== baseline[name],
    ),
  );
}

export function StoryForm({
  workspaceId,
  authoring,
  suggestId,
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
  saveDisabled = false,
  onDelete,
  resolveMode,
  activeFindingId,
  onSelectFinding,
  onPreview,
  renderLayout,
  renderSubmission,
}: {
  workspaceId: string;
  suggestId?: string | undefined;
  authoring?:
    | {
        requestId: string;
        assistance: StoryAssistance | undefined;
        enabled: boolean;
      }
    | undefined;
  renderSubmission?: (
    artifact: DraftArtifactInput,
    assistance?: StoryAssistance,
  ) => React.ReactNode;
  renderLayout?: (
    editor: React.ReactNode,
    addFinding: ((area: string, text: string) => void) | undefined,
    dirty: boolean,
    focusPassage: (section: StorySectionKey, quote: string) => void,
  ) => React.ReactNode;
  publicationMode?: ContextPublicationMode | undefined;
  provider?: string | null | undefined;
  draft: Pick<ContextDraft, "path" | "baseRevision" | "artifact"> & {
    id?: string;
    number?: number;
  };
  initialArtifact?: DraftArtifactInput;
  initialDirty?: boolean;
  features?: ArtifactCollection | undefined;
  featureError?: Error | null | undefined;
  pending: boolean;
  preview?: ContextDraftPreview | undefined;
  onChange?: (
    fields?: Record<string, unknown>,
    artifact?: DraftArtifactInput,
    attemptedSections?: Set<string>,
  ) => void;
  onDraftChange?: (
    artifact: DraftArtifactInput,
    assistance?: StoryAssistance,
  ) => void;
  onSave?: (
    artifact: DraftArtifactInput,
    isCurrent: () => boolean,
    assistance?: StoryAssistance,
    confirmedRelated?: string,
  ) => Promise<unknown>;
  saveDisabled?: boolean;
  onDelete?: () => void;
  resolveMode?: {
    submitLabel: string;
    onSubmit: (artifact: DraftArtifactInput) => void;
    onAbandon: () => void;
  };
  activeFindingId?: string | null;
  onSelectFinding?: (id: string) => void;
  onPreview?: () => void;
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
  const unconfirmed = useRef(initialDirty);
  const attemptedFields = useRef(new Set<string>());
  const attemptedSections = useRef(new Set<string>());
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const editVersion = useRef(0);
  const assistance = useRef(authoring?.assistance);
  const context = useAuthoringContext(
    workspaceId,
    "story",
    draft.baseRevision,
    draft.number,
  );
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);
  const [drafting, setDrafting] = useState(false);
  const [notice, setNotice] = useState("");
  const [suggestion, setSuggestion] = useState<{
    result: Awaited<
      ReturnType<typeof concord.postApiWorkspacesWorkspaceIdChangesDraftStory>
    >;
    before: DraftArtifactInput;
    previous: StoryAssistance | undefined;
    version: number;
  }>();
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
      el.scrollIntoView({ block: "center" });
      el.focus({ preventScroll: true });
      if (range) {
        el.setSelectionRange(range.start, range.end);
      }
    };
    if (repair) setRepair(false);
    requestAnimationFrame(applyFocus);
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
    const fields = {
      ...Object.fromEntries(
        Object.entries(next).filter(([key]) =>
          attemptedFields.current.has(key),
        ),
      ),
      ...changedStoryFields(draft.artifact, next),
    };
    const changed =
      unconfirmed.current ||
      hasSectionError ||
      saving ||
      Object.keys(fields).length > 0;
    setFailed(false);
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
      assistance.current,
    );
    setDirty(changed);
    if (hasSectionError) {
      fields.description = bodyFields.description;
      fields.acceptanceCriteria = bodyFields.acceptanceCriteria;
    }
    onChange?.(
      changed ? fields : undefined,
      next,
      new Set(attemptedSections.current),
    );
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
      onDraftChange?.(
        {
          ...artifact,
          markdown: updateStoryMarkdown(
            sectionSource,
            { ...bodyFields, [field]: value },
            { allowSectionBreaks: true },
          ),
        },
        assistance.current,
      );
      onChange?.({
        ...artifact,
        description: bodyFields.description,
        acceptanceCriteria: bodyFields.acceptanceCriteria,
        [field]: value,
      });
      setLocalError((error as Error).message);
    }
  };

  function cancelDrafting() {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setDrafting(false);
  }
  async function draftStory() {
    if (!authoring || activeRequest.current) return;
    const version = editVersion.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    setDrafting(true);
    setNotice("");
    try {
      const result =
        await concord.postApiWorkspacesWorkspaceIdChangesDraftStory(
          workspaceId,
          {
            requestId: authoring.requestId,
            references: context.references,
            baseRevision: draft.baseRevision,
            title: artifact.title,
            description: bodyFields.description,
            acceptanceCriteria: bodyFields.acceptanceCriteria,
            feature,
          },
          { signal: controller.signal },
        );
      if (controller.signal.aborted) return;
      if (version !== editVersion.current) {
        setNotice("Your notes changed. Draft again to include your edits.");
        return;
      }
      const markdown = updateStoryMarkdown(sectionSource, result);
      setSuggestion({
        before: artifact,
        previous: assistance.current,
        result,
        version: version + 1,
      });
      assistance.current = result.assistance;
      context.showMatches(result.related);
      setBodyFields(projectStoryMarkdown(markdown));
      change({ title: result.title, markdown });
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(
          error instanceof Error && "status" in error && error.status === 403
            ? error.message
            : "AI could not draft this story. Try again or keep writing.",
        );
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setDrafting(false);
      }
    }
  }

  const paused =
    confirmCloseOpen ||
    pending ||
    saveDisabled ||
    context.blocked ||
    drafting ||
    Boolean(localError) ||
    !onSave;
  const autosave = useEffectEvent(async () => {
    if (!onSave || paused || saving || !dirty) return;
    const version = editVersion.current;
    const isCurrent = () => version === editVersion.current;
    for (const key of Object.keys(changedStoryFields(draft.artifact, artifact)))
      attemptedFields.current.add(key);
    const before = projectStoryMarkdown(draft.artifact.markdown);
    for (const section of ["description", "acceptanceCriteria"] as const)
      if (before[section] !== projection[section])
        attemptedSections.current.add(section);
    setSaving(true);
    try {
      await onSave(
        artifact,
        isCurrent,
        assistance.current,
        context.confirmedRelated,
      );
      unconfirmed.current = false;
      attemptedFields.current.clear();
      attemptedSections.current = new Set();
      if (isCurrent()) setDirty(false);
    } catch (error) {
      unconfirmed.current = true;
      const refreshed = await context.onSaveError(error, artifact);
      if (isCurrent() && !refreshed) setFailed(true);
    } finally {
      setSaving(false);
    }
  });
  useEffect(() => {
    if (!dirty || paused || saving || failed) return;
    const timer = window.setTimeout(() => void autosave(), 650);
    return () => window.clearTimeout(timer);
  }, [artifact, dirty, paused, saving, failed]);

  const stateBadge = failed
    ? { label: "Save failed", variant: "destructive" as const }
    : dirty
      ? {
          label: paused ? "Unsaved changes" : "Saving...",
          variant: "secondary" as const,
        }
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
              label: draft.id ? "Saved" : "No changes",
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

  const editor = (
    <>
      <form
        className="flex min-w-0 flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending || localError || saveDisabled) return;
          if (resolveMode) {
            resolveMode.onSubmit(artifact);
            return;
          }
        }}
      >
        {!resolveMode ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <Badge role="status" variant={stateBadge.variant}>
                {stateBadge.label}
              </Badge>
              {failed && !paused && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setFailed(false)}
                >
                  Retry
                </Button>
              )}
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
                variant="ghost-destructive"
                className="text-muted-foreground"
                disabled={pending || saving}
                onClick={() => setConfirmCloseOpen(true)}
              >
                <Trash2Icon data-icon="inline-start" />
                Discard changes
              </Button>
            ) : null}
          </div>
        ) : null}

        {authoring?.enabled && !repair && (
          <div className="flex flex-col gap-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  !drafting &&
                  (Boolean(localError || projection.errors.length) ||
                    ![
                      artifact.title,
                      bodyFields.description,
                      bodyFields.acceptanceCriteria,
                    ].some((value) => value.trim()))
                }
                onClick={drafting ? cancelDrafting : () => void draftStory()}
              >
                {drafting ? "Cancel drafting" : "Draft with AI"}
              </Button>
              {context.picker(drafting)}
              {suggestion &&
                !drafting &&
                suggestion.version === editVersion.current && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      assistance.current = suggestion.previous;
                      context.showMatches();
                      change(suggestion.before);
                      setBodyFields(
                        projectStoryMarkdown(suggestion.before.markdown),
                      );
                      setSuggestion(undefined);
                      setNotice("Notes restored.");
                    }}
                  >
                    Undo
                  </Button>
                )}
              <span role="status" className="text-muted-foreground">
                {drafting
                  ? "Drafting…"
                  : notice ||
                    (!suggestion
                      ? "Use the title, description or acceptance criteria as notes."
                      : "")}
              </span>
            </div>
            {suggestion && (
              <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3 break-words motion-safe:animate-in motion-safe:fade-in">
                <RefineDraft
                  key={`refine-${suggestion.result.assistance.runId}`}
                  artifact={artifact}
                  workspaceId={workspaceId}
                  result={suggestion.result}
                  assistance={assistance.current}
                  request={{
                    requestId: authoring.requestId,
                    type: "story",
                    baseRevision: draft.baseRevision,
                    references: context.references,
                    fields: {
                      title: artifact.title,
                      description: bodyFields.description,
                      acceptanceCriteria: bodyFields.acceptanceCriteria,
                    },
                  }}
                  disabled={
                    drafting ||
                    pending ||
                    Boolean(localError || projection.errors.length)
                  }
                  apply={(field, value, source) => {
                    if (field === "title") {
                      assistance.current = source;
                      change({ title: value });
                    } else {
                      const next = { ...bodyFields, [field]: value };
                      const markdown = updateStoryMarkdown(
                        artifact.markdown,
                        next,
                      );
                      assistance.current = source;
                      setBodyFields(next);
                      change({ markdown });
                    }
                  }}
                />
                {!!suggestion.result.breakdown?.length && (
                  <LinkedDrafts
                    key={suggestion.result.assistance.runId}
                    workspaceId={workspaceId}
                    proposals={suggestion.result.breakdown}
                    assistance={suggestion.result.assistance}
                    owners={artifact.owners}
                  />
                )}
              </div>
            )}
            {context.panel}
          </div>
        )}
        {suggestId && !repair && (
          <ProposedEdits
            workspaceId={workspaceId}
            requestId={suggestId}
            type="story"
            baseRevision={draft.baseRevision}
            references={context.references}
            fields={{
              title: artifact.title,
              description: bodyFields.description,
              acceptanceCriteria: bodyFields.acceptanceCriteria,
            }}
            inputs={{
              "story-title": "title",
              "story-description": "description",
              "story-criteria": "acceptanceCriteria",
            }}
            disabled={
              drafting ||
              pending ||
              saveDisabled ||
              Boolean(localError || projection.errors.length)
            }
            apply={(field, value, source) => {
              if (authoring) assistance.current = source;
              if (field === "title") change({ title: value });
              else if (field !== "markdown") markdownChange(field, value);
            }}
          />
        )}
        <FieldSet disabled={pending}>
          <FieldLegend className="sr-only">Story details</FieldLegend>
          <FieldGroup className="gap-5">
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
                      ? "Features are unavailable. The current parent stays linked."
                      : "Choose the parent feature for this story."}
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

            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-4">
                <span className="text-xs font-medium text-muted-foreground">
                  Story content
                </span>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="compact"

                  onClick={() => {
                    cancelDrafting();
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
                    <LayoutListIcon data-icon="inline-start" />
                  ) : (
                    <FileCode2Icon data-icon="inline-start" />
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
                  <MarkdownSource
                    id="story-markdown"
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
                    <MarkdownSource
                      ref={descriptionRef}
                      id="story-description"
                      className="min-h-36"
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
                    <MarkdownSource
                      ref={criteriaRef}
                      id="story-criteria"
                      className="min-h-36"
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
                Discard changes
              </Button>
            </>
          ) : (
            <>
              {!localError &&
                ((!dirty && !saving) || saveDisabled) &&
                renderSubmission?.(artifact, assistance.current)}
              {preview && onPreview ? (
                <Button type="button" variant="link" onClick={onPreview}>
                  View publication checks
                </Button>
              ) : null}
              <p role="status" className="w-full text-xs text-muted-foreground">
                {localError
                  ? "Repair the story sections before saving."
                  : "Changes save automatically for workspace editors. Publishing is separate."}
              </p>
            </>
          )}
        </div>
      </form>
    </>
  );

  return (
    <>
      {renderLayout
        ? renderLayout(
            editor,
            pending || repair || localError || projection.errors.length
              ? undefined
              : addFinding,
            dirty,
            focusPassage,
          )
        : editor}
      <ConfirmDialog
        open={confirmCloseOpen}
        onOpenChange={setConfirmCloseOpen}
        {...discardStoryConfirmation}
        description={
          !draft.id && !resolveMode
            ? "You can't restore these unsaved edits. Shared changes stay available."
            : dirty
              ? "This removes unpublished changes for all editors. You can restore the last saved version, but not your unsaved edits."
              : discardStoryConfirmation.description
        }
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
