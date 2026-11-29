import { useMemo, useState } from "react";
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

export function StoryForm({ draft, features, featureError, pending, preview, publicationMode, onChange, onDraftChange, onSave, onPreview, onPublish, onDelete, renderSidebar }: {
  renderSidebar: (addFinding: ((area: string, text: string) => void) | undefined, dirty: boolean) => React.ReactNode;
  publicationMode?: "direct" | "forgejo_review";
  draft: ContextDraft; features?: ArtifactCollection; featureError?: Error | null; pending: boolean; preview?: ContextDraftPreview;
  onChange: () => void; onDraftChange?: (artifact: DraftArtifactInput) => void; onSave: (artifact: DraftArtifactInput) => Promise<unknown>; onPreview: () => void; onPublish: () => void; onDelete?: () => void;
}) {
  const [artifact, setArtifact] = useState(draft.artifact);
  const [ownerText, setOwnerText] = useState(draft.artifact.owners.join(", "));
  const [bodyFields, setBodyFields] = useState(() => projectStoryMarkdown(draft.artifact.markdown));
  const [dirty, setDirty] = useState(false);
  const [repair, setRepair] = useState(false);
  const [localError, setLocalError] = useState<string>();
  const projection = projectStoryMarkdown(artifact.markdown);
  const review = publicationMode === "forgejo_review";
  const ready = !dirty && Boolean(preview && !preview.errors.length);
  const hasErrors = !dirty && Boolean(preview && preview.errors.length > 0);
  const feature = artifact.relationships.find((item) => item.type === "part-of")?.target ?? "";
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
  const errors = (field: string) => preview?.errors.filter((item) => item.field === `${draft.path}:${field}` || (field === "relationships" && item.field?.startsWith(`${draft.path}:relationships`))) ?? [];
  const markdownChange = (field: "description" | "acceptanceCriteria", value: string) => {
    setBodyFields((current) => ({ ...current, [field]: value }));
    setDirty(true);
    onChange();
    try { change({ markdown: updateStoryMarkdown(artifact.markdown, { ...bodyFields, [field]: value }) }); setLocalError(undefined); }
    catch (error) { setLocalError((error as Error).message); }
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
  return <><form className="flex min-w-0 flex-col gap-6" onSubmit={async (event) => { event.preventDefault(); if (pending || localError) return; try { await onSave(artifact); setDirty(false); } catch { /* The parent displays the request error; keep the buffer. */ } }}>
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
        <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={pending} onClick={onDelete}>
          Delete draft
        </Button>
      ) : null}
    </div>
    <FieldSet disabled={pending}>
      <FieldLegend className="sr-only">Story details</FieldLegend>
      <FieldGroup>
        <Field data-invalid={errors("title").length > 0}><FieldLabel htmlFor="story-title">Title</FieldLabel><Input id="story-title" value={artifact.title} onChange={(event) => change({ title: event.target.value })} aria-invalid={errors("title").length > 0} /><FieldError errors={errors("title")} /></Field>
        {projection.errors.length ? <Alert variant="destructive"><AlertTitle>Repair story sections</AlertTitle><AlertDescription>{projection.errors.map((item) => item.message).join(" ")}</AlertDescription></Alert> : null}
        {repair ? <Field><FieldLabel htmlFor="story-markdown">Markdown body</FieldLabel><Textarea id="story-markdown" className="min-h-72" value={artifact.markdown} onChange={(event) => change({ markdown: event.target.value })} /><FieldDescription>Fix these headings. Other sections are left as they are.</FieldDescription></Field> : <>
          <Field data-invalid={errors("description").length > 0}><FieldLabel htmlFor="story-description">Description</FieldLabel><Textarea id="story-description" className="min-h-36" disabled={projection.errors.length > 0} value={bodyFields.description} onChange={(event) => markdownChange("description", event.target.value)} aria-invalid={errors("description").length > 0} /><FieldDescription>Markdown is supported.</FieldDescription><FieldError errors={errors("description")} /></Field>
          <Field data-invalid={errors("acceptanceCriteria").length > 0}><FieldLabel htmlFor="story-criteria">Acceptance criteria</FieldLabel><Textarea id="story-criteria" className="min-h-36" disabled={projection.errors.length > 0} value={bodyFields.acceptanceCriteria} onChange={(event) => markdownChange("acceptanceCriteria", event.target.value)} aria-invalid={errors("acceptanceCriteria").length > 0} /><FieldDescription>What must be true when this is done. Markdown lists work.</FieldDescription><FieldError errors={errors("acceptanceCriteria")} /></Field>
        </>}
         <Button type="button" variant="ghost" size="sm" className="w-fit justify-start px-0 text-primary hover:bg-transparent hover:underline" onClick={() => {
          if (localError && !repair) { change({ markdown: updateStoryMarkdown(artifact.markdown, bodyFields, { allowSectionBreaks: true }) }); setLocalError(undefined); }
          else setBodyFields(projectStoryMarkdown(artifact.markdown));
          setRepair(!repair);
        }}>{repair ? "Return to story fields" : "Edit full Markdown"}</Button>
        <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field data-invalid={errors("owners").length > 0}><FieldLabel htmlFor="story-owner">Owner</FieldLabel><Input id="story-owner" value={ownerText} onChange={(event) => { setOwnerText(event.target.value); change({ owners: event.target.value.split(",").map((owner) => owner.trim()).filter(Boolean) }); }} aria-invalid={errors("owners").length > 0} /><FieldDescription>Separate multiple owners with commas.</FieldDescription><FieldError errors={errors("owners")} /></Field>
          <Field><FieldLabel htmlFor="story-status">Artifact status</FieldLabel><NativeSelect id="story-status" value={artifact.status} onChange={(event) => change({ status: artifactStatusSchema.parse(event.target.value) })}>{artifactStatusSchema.options.map((status) => <NativeSelectOption key={status} value={status}>{status}</NativeSelectOption>)}</NativeSelect><FieldDescription>Independent of draft and publication status.</FieldDescription></Field>
        </FieldGroup>
        <Field data-invalid={errors("relationships").length > 0}><FieldLabel htmlFor="story-feature">Feature, optional</FieldLabel><NativeSelect id="story-feature" value={displayedFeature} disabled={!featureCurrent} onChange={(event) => change({ relationships: [...artifact.relationships.filter((item) => item.type !== "part-of"), ...(event.target.value ? [{ type: "part-of" as const, target: event.target.value }] : [])] })} aria-invalid={errors("relationships").length > 0}>
          <NativeSelectOption value="">Unlinked</NativeSelectOption>
          {feature && !featureOptions.some((item) => item.id === displayedFeature) ? <NativeSelectOption value={feature}>{feature} (no longer available) in this snapshot</NativeSelectOption> : null}
          {featureOptions.map((item) => <NativeSelectOption key={item.path} value={item.id!}>{item.title}</NativeSelectOption>)}
        </NativeSelect><FieldDescription>{featureError ? featureError.message : !features ? "Loading features..." : !featureCurrent ? "Features aren't available for this draft. The current parent is kept." : "Features from this draft's commit."}</FieldDescription><FieldError errors={errors("relationships")} /></Field>
      </FieldGroup>
    </FieldSet>
    {localError ? <Alert variant="destructive"><AlertTitle>Source preserved</AlertTitle><AlertDescription>{localError}</AlertDescription></Alert> : null}
     <div id="story-actions" className="flex scroll-mt-6 flex-wrap items-center gap-3 border-t border-border pt-5">
       <Button type="submit" variant={dirty ? "default" : "outline"} disabled={pending || Boolean(localError)}>Save draft</Button>
       <Button type="button" variant={!dirty && !ready ? "default" : "outline"} disabled={dirty || pending} onClick={onPreview}>Check changes</Button>
       <Button type="button" variant={ready ? "default" : "outline"} disabled={!ready || pending || !publicationMode} onClick={onPublish}>{review ? "Request review" : "Publish story"}</Button>
       {preview ? <a href="#story-preview" className="text-sm text-primary underline">Jump to preview</a> : null}
       <p role="status" className="w-full text-xs text-muted-foreground">{pending ? "Working. Please wait..." : localError ? "Repair the story sections before saving." : dirty ? "Save your changes before checking or publishing." : !preview ? "Run Check changes to validate format and links before publishing." : preview.errors.length ? "Fix the issues shown above, save, then check again." : !publicationMode ? "Loading publication settings..." : review ? "Checks passed. Request a review; the story publishes after the pull request is merged." : "Checks passed. Ready to publish for your team."}</p>
     </div>
  </form>{renderSidebar(pending || repair || localError || projection.errors.length ? undefined : addFinding, dirty)}</>;
}
