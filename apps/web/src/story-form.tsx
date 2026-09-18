import { useMemo, useState } from "react";
import type { ArtifactCollection, ContextDraft, ContextDraftPreview, DraftArtifactInput } from "@concord/contracts";
import { artifactStatusSchema } from "@concord/contracts";
import { createContextTargetResolver, projectStoryMarkdown, updateStoryMarkdown } from "@concord/context/story";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { StorySteps } from "@/story-guidance";

export function StoryForm({ draft, features, featureError, pending, preview, publicationMode, onChange, onSave, onPreview, onPublish }: {
  publicationMode?: "direct" | "forgejo_review";
  draft: ContextDraft; features?: ArtifactCollection; featureError?: Error | null; pending: boolean; preview?: ContextDraftPreview;
  onChange: () => void; onSave: (artifact: DraftArtifactInput) => Promise<unknown>; onPreview: () => void; onPublish: () => void;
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
  const feature = artifact.relationships.find((item) => item.type === "part-of")?.target ?? "";
  const featureCurrent = features?.indexedRevision === draft.baseRevision && features.indexStatus === "current";
  const featureOptions = featureCurrent ? features.artifacts.filter((item) => item.type === "feature" && item.authoritative && item.id) : [];
  const resolveTarget = useMemo(() => createContextTargetResolver(features?.artifacts ?? []), [features?.artifacts]);
  const selectedOption = featureOptions.find((item) => item.path === resolveTarget(draft.path, feature));
  const displayedFeature = selectedOption?.id ?? feature;
  const change = (patch: Partial<DraftArtifactInput>) => { setArtifact((current) => ({ ...current, ...patch })); setDirty(true); onChange(); };
  const errors = (field: string) => preview?.errors.filter((item) => item.field === `${draft.path}:${field}` || (field === "relationships" && item.field?.startsWith(`${draft.path}:relationships`))) ?? [];
  const markdownChange = (field: "description" | "acceptanceCriteria", value: string) => {
    setBodyFields((current) => ({ ...current, [field]: value }));
    setDirty(true);
    onChange();
    try { change({ markdown: updateStoryMarkdown(artifact.markdown, { ...bodyFields, [field]: value }) }); setLocalError(undefined); }
    catch (error) { setLocalError((error as Error).message); }
  };
  return <form className="flex min-w-0 flex-col gap-8" onSubmit={async (event) => { event.preventDefault(); if (pending || localError) return; try { await onSave(artifact); setDirty(false); } catch { /* The parent displays the request error; keep the buffer. */ } }}>
    <StorySteps stage={dirty ? 0 : ready ? 2 : 1} review={review} />
    <FieldSet disabled={pending}>
      <FieldLegend className="font-heading text-3xl font-medium">Story details</FieldLegend>
      <FieldDescription className="max-w-2xl text-[.95rem] leading-6">{dirty ? "Unsaved changes. Save before leaving this page." : "Draft saved. It is not published yet."} You can save unfinished work. Before publication, complete the title, description, acceptance criteria and owner.</FieldDescription>
      <FieldGroup>
        <Field data-invalid={errors("title").length > 0}><FieldLabel htmlFor="story-title">Title</FieldLabel><Input id="story-title" value={artifact.title} onChange={(event) => change({ title: event.target.value })} aria-invalid={errors("title").length > 0} /><FieldError errors={errors("title")} /></Field>
        {projection.errors.length ? <Alert variant="destructive"><AlertTitle>Repair story sections</AlertTitle><AlertDescription>{projection.errors.map((item) => item.message).join(" ")}</AlertDescription></Alert> : null}
        {repair ? <Field><FieldLabel htmlFor="story-markdown">Markdown body</FieldLabel><Textarea id="story-markdown" className="min-h-72" value={artifact.markdown} onChange={(event) => change({ markdown: event.target.value })} /><FieldDescription>Repair the owned headings explicitly. Other sections remain in this source.</FieldDescription></Field> : <>
          <Field data-invalid={errors("description").length > 0}><FieldLabel htmlFor="story-description">Description</FieldLabel><Textarea id="story-description" className="min-h-40" disabled={projection.errors.length > 0} value={bodyFields.description} onChange={(event) => markdownChange("description", event.target.value)} aria-invalid={errors("description").length > 0} /><FieldDescription>Markdown is supported.</FieldDescription><FieldError errors={errors("description")} /></Field>
          <Field data-invalid={errors("acceptanceCriteria").length > 0}><FieldLabel htmlFor="story-criteria">Acceptance criteria</FieldLabel><Textarea id="story-criteria" className="min-h-40" disabled={projection.errors.length > 0} value={bodyFields.acceptanceCriteria} onChange={(event) => markdownChange("acceptanceCriteria", event.target.value)} aria-invalid={errors("acceptanceCriteria").length > 0} /><FieldDescription>Describe observable conditions. Markdown lists are welcome.</FieldDescription><FieldError errors={errors("acceptanceCriteria")} /></Field>
        </>}
         <Button type="button" variant="ghost" className="justify-start px-0 text-primary hover:bg-transparent hover:underline" onClick={() => {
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
          {feature && !featureOptions.some((item) => item.id === displayedFeature) ? <NativeSelectOption value={feature}>{feature} · retained target unavailable in this snapshot</NativeSelectOption> : null}
          {featureOptions.map((item) => <NativeSelectOption key={item.path} value={item.id!}>{item.title}</NativeSelectOption>)}
        </NativeSelect><FieldDescription>{featureError ? featureError.message : !features ? "Loading features..." : !featureCurrent ? "Features are not indexed at this draft's base revision. The existing parent is preserved." : "Features from the draft's pinned revision."}</FieldDescription><FieldError errors={errors("relationships")} /></Field>
      </FieldGroup>
    </FieldSet>
    {localError ? <Alert variant="destructive"><AlertTitle>Source preserved</AlertTitle><AlertDescription>{localError}</AlertDescription></Alert> : null}
     <div id="story-actions" className="flex scroll-mt-6 flex-wrap items-center gap-3 border-t border-border pt-5">
       <Button type="submit" variant={dirty ? "default" : "outline"} disabled={pending || Boolean(localError)}>Save draft</Button>
       <Button type="button" variant={!dirty && !ready ? "default" : "outline"} disabled={dirty || pending} onClick={onPreview}>Check changes</Button>
       <Button type="button" variant={ready ? "default" : "outline"} disabled={!ready || pending || !publicationMode} onClick={onPublish}>{review ? "Request review" : "Publish story"}</Button>
       {preview ? <a href="#story-preview" className="text-sm text-primary underline">Read saved story preview</a> : null}
       <p role="status" className="w-full text-sm text-muted-foreground">{pending ? "Working. Please wait..." : localError ? "Repair the story sections before saving." : dirty ? "Next: save your changes, then check them before publishing." : !preview ? "Next: check your saved changes to see a preview and any issues." : preview.errors.length ? "Fix the issues shown above, save, then check again." : !publicationMode ? "Loading publication settings..." : review ? "Checks passed. Request a review; the story publishes only after the pull request is merged." : "Checks passed. Review the preview, then publish the story for your team."}</p>
     </div>
  </form>;
}
