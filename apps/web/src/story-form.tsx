import { useMemo, useState } from "react";
import { ChevronDownIcon, FileCode2Icon, LayoutListIcon, Trash2Icon } from "lucide-react";
import type { ArtifactCollection, ContextDraft, ContextDraftPreview, DraftArtifactInput } from "@concord/contracts";
import { artifactStatusSchema } from "@concord/contracts";
import { createContextTargetResolver, projectStoryMarkdown, updateStoryMarkdown } from "@concord/context/story";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { RichCombobox, type RichComboboxOption } from "@/components/rich-combobox";
import { OwnerPicker, RelationshipPicker } from "@/pages/documents-pages";

export function StoryForm({
  workspaceId,
  draft,
  features,
  featureError,
  pending,
  preview,
  publicationMode,
  onChange,
  onDraftChange,
  onSave,
  onPreview,
  onPublish,
  onDelete,
  renderSidebar,
}: {
  workspaceId: string;
  renderSidebar: (addFinding: ((area: string, text: string) => void) | undefined, dirty: boolean) => React.ReactNode;
  publicationMode?: "direct" | "forgejo_review";
  draft: ContextDraft;
  features?: ArtifactCollection;
  featureError?: Error | null;
  pending: boolean;
  preview?: ContextDraftPreview;
  onChange: () => void;
  onDraftChange?: (artifact: DraftArtifactInput) => void;
  onSave: (artifact: DraftArtifactInput) => Promise<unknown>;
  onPreview: () => void;
  onPublish: () => void;
  onDelete?: () => void;
}) {
  const [artifact, setArtifact] = useState(draft.artifact);
  const [bodyFields, setBodyFields] = useState(() => projectStoryMarkdown(draft.artifact.markdown));
  const [dirty, setDirty] = useState(false);
  const [repair, setRepair] = useState(false);
  const [showMeta, setShowMeta] = useState(false);
  const [localError, setLocalError] = useState<string>();

  const projection = projectStoryMarkdown(artifact.markdown);
  const review = publicationMode === "forgejo_review";
  const ready = !dirty && Boolean(preview && !preview.errors.length);
  const hasErrors = !dirty && Boolean(preview && preview.errors.length > 0);
  const feature = artifact.relationships.find((item) => item.type === "part-of")?.target ?? "";
  const extraRelationships = artifact.relationships.filter((item) => item.type !== "part-of");
  const featureCurrent = features?.indexedRevision === draft.baseRevision && features.indexStatus === "current";
  const featureOptions = featureCurrent ? features.artifacts.filter((item) => item.type === "feature" && item.authoritative && item.id) : [];
  const resolveTarget = useMemo(() => createContextTargetResolver(features?.artifacts ?? []), [features?.artifacts]);
  const selectedOption = featureOptions.find((item) => item.path === resolveTarget(draft.path, feature));
  const displayedFeature = selectedOption?.id ?? feature;

  const change = (patch: Partial<DraftArtifactInput>) => {
    setArtifact((current) => {
      const next = { ...current, ...patch };
      onDraftChange?.(next);
      return next;
    });
    setDirty(true);
    onChange();
  };

  const errors = (field: string) =>
    preview?.errors.filter(
      (item) => item.field === `${draft.path}:${field}` || (field === "relationships" && item.field?.startsWith(`${draft.path}:relationships`)),
    ) ?? [];

  const markdownChange = (field: "description" | "acceptanceCriteria", value: string) => {
    setBodyFields((current) => ({ ...current, [field]: value }));
    setDirty(true);
    onChange();
    try {
      change({ markdown: updateStoryMarkdown(artifact.markdown, { ...bodyFields, [field]: value }) });
      setLocalError(undefined);
    } catch (error) {
      setLocalError((error as Error).message);
    }
  };

  const stateBadge = dirty
    ? { label: "Unsaved changes", variant: "secondary" as const }
    : hasErrors
      ? { label: `${preview!.errors.length} ${preview!.errors.length === 1 ? "issue" : "issues"}`, variant: "destructive" as const }
      : ready
        ? { label: review ? "Ready for review" : "Ready to publish", variant: "default" as const }
        : { label: "Draft saved", variant: "outline" as const };

  function addFinding(area: string, text: string) {
    const field = area === "acceptance_criteria" ? "acceptanceCriteria" : "description";
    markdownChange(field, [bodyFields[field].trimEnd(), text].filter(Boolean).join("\n\n"));
  }

  return (
    <>
      <form
        className="flex min-w-0 flex-col gap-5"
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending || localError) return;
          try {
            await onSave(artifact);
            setDirty(false);
          } catch {
            /* The parent displays the request error; keep the buffer. */
          }
        }}
      >
        {/* Status strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <Badge variant={stateBadge.variant}>{stateBadge.label}</Badge>
            <span className="text-xs text-muted-foreground">
              {!publicationMode
                ? "Loading publication settings..."
                : review
                  ? "Publishing opens a pull request for review in Forgejo."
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
              onClick={onDelete}
            >
              <Trash2Icon className="size-3.5" />
              Delete draft
            </Button>
          ) : null}
        </div>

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
                  onChange={(event) => change({ status: artifactStatusSchema.parse(event.target.value) })}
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

            {/* Feature + Additional relationships (aligned with New Document) */}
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
                      ...(next ? [{ type: "part-of" as const, target: next }] : []),
                    ],
                  })
                }
                options={[
                  { value: "", label: "Unlinked" },
                  ...(feature && !featureOptions.some((item) => item.id === displayedFeature)
                    ? [{
                        value: feature,
                        label: `${feature} (no longer available) in this snapshot`,
                        badge: "missing",
                      }]
                    : []),
                  ...featureOptions.map((item): RichComboboxOption => ({
                    value: item.id!,
                    label: item.title ?? item.id!,
                    badge: "feature",
                    subtitle: item.path,
                    keywords: [item.id, item.path].filter(Boolean).join(" "),
                  })),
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
                      ...(feature ? [{ type: "part-of" as const, target: feature }] : []),
                      ...next.filter((item) => item.type !== "part-of"),
                    ],
                  })
                }
              />
            </Field>

            {/* Story Content with Markdown mode toggle */}
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-4">
                <span className="text-xs font-medium text-muted-foreground">Story content</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    if (localError && !repair) {
                      change({ markdown: updateStoryMarkdown(artifact.markdown, bodyFields, { allowSectionBreaks: true }) });
                      setLocalError(undefined);
                    } else {
                      setBodyFields(projectStoryMarkdown(artifact.markdown));
                    }
                    setRepair(!repair);
                  }}
                >
                  {repair ? <LayoutListIcon className="size-3.5" /> : <FileCode2Icon className="size-3.5" />}
                  {repair ? "Return to story fields" : "Edit full Markdown"}
                </Button>
              </div>

              {projection.errors.length ? (
                <Alert variant="destructive">
                  <AlertTitle>Repair story sections</AlertTitle>
                  <AlertDescription>{projection.errors.map((item) => item.message).join(" ")}</AlertDescription>
                </Alert>
              ) : null}

              {repair ? (
                <Field>
                  <FieldLabel htmlFor="story-markdown">Markdown body</FieldLabel>
                  <Textarea
                    id="story-markdown"
                    className="min-h-72 font-mono text-sm"
                    value={artifact.markdown}
                    onChange={(event) => change({ markdown: event.target.value })}
                  />
                  <FieldDescription>Fix these headings. Other sections are left as they are.</FieldDescription>
                </Field>
              ) : (
                <>
                  <Field data-invalid={errors("description").length > 0}>
                    <FieldLabel htmlFor="story-description">Description</FieldLabel>
                    <Textarea
                      id="story-description"
                      className="min-h-36 font-mono text-sm"
                      placeholder="Describe the user problem, context, and intended outcome..."
                      disabled={projection.errors.length > 0}
                      value={bodyFields.description}
                      onChange={(event) => markdownChange("description", event.target.value)}
                      aria-invalid={errors("description").length > 0}
                    />
                    <FieldDescription>Markdown is supported.</FieldDescription>
                    <FieldError errors={errors("description")} />
                  </Field>
                  <Field data-invalid={errors("acceptanceCriteria").length > 0}>
                    <FieldLabel htmlFor="story-criteria">Acceptance criteria</FieldLabel>
                    <Textarea
                      id="story-criteria"
                      className="min-h-36 font-mono text-sm"
                      placeholder="- Given ... when ... then ..."
                      disabled={projection.errors.length > 0}
                      value={bodyFields.acceptanceCriteria}
                      onChange={(event) => markdownChange("acceptanceCriteria", event.target.value)}
                      aria-invalid={errors("acceptanceCriteria").length > 0}
                    />
                    <FieldDescription>What must be true when this is done. Markdown lists work.</FieldDescription>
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
                  Git metadata: <code className="font-mono text-foreground">{draft.path}</code>
                  {artifact.id ? (
                    <>
                      {" "}
                      (ID <code className="font-mono text-foreground">{artifact.id}</code>)
                    </>
                  ) : null}
                </span>
                <ChevronDownIcon className={`size-4 shrink-0 transition-transform ${showMeta ? "rotate-180" : ""}`} />
              </button>
              {showMeta ? (
                <dl className="mt-3 grid grid-cols-1 gap-3 border-t pt-3 text-xs sm:grid-cols-3">
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Repository path</dt>
                    <dd className="mt-0.5 break-all font-mono text-foreground">{draft.path}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Stable ID</dt>
                    <dd className="mt-0.5 break-all font-mono text-foreground">{artifact.id ?? "Assigned automatically"}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Base revision</dt>
                    <dd className="mt-0.5 font-mono text-pin">{draft.baseRevision.slice(0, 7)}</dd>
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

        <div id="story-actions" className="flex scroll-mt-6 flex-wrap items-center gap-3 border-t border-border pt-5">
          <Button type="submit" variant={dirty ? "default" : "outline"} disabled={pending || Boolean(localError)}>
            Save draft
          </Button>
          <Button type="button" variant={!dirty && !ready ? "default" : "outline"} disabled={dirty || pending} onClick={onPreview}>
            Check changes
          </Button>
          <Button type="button" variant={ready ? "default" : "outline"} disabled={!ready || pending || !publicationMode} onClick={onPublish}>
            {review ? "Request review" : "Publish story"}
          </Button>
          {preview ? (
            <a href="#story-preview" className="text-sm text-primary underline">
              Jump to preview
            </a>
          ) : null}
          <p role="status" className="w-full text-xs text-muted-foreground">
            {pending
              ? "Working. Please wait..."
              : localError
                ? "Repair the story sections before saving."
                : dirty
                  ? "Save your changes before checking or publishing."
                  : !preview
                    ? "Run Check changes to validate format and links before publishing."
                    : preview.errors.length
                      ? "Fix the issues shown above, save, then check again."
                      : !publicationMode
                        ? "Loading publication settings..."
                        : review
                          ? "Checks passed. Request a review; the story publishes after the pull request is merged."
                          : "Checks passed. Ready to publish for your team."}
          </p>
        </div>
      </form>
      {renderSidebar(pending || repair || localError || projection.errors.length ? undefined : addFinding, dirty)}
    </>
  );
}
