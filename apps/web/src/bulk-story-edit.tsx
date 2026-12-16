import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ListChecksIcon, XIcon } from "lucide-react";
import {
  artifactStatusSchema,
  contextDraftPathSchema,
  omitUndefined,
  type ArtifactCollection,
  type ContextDraft,
  type ContextPublicationMode,
  type DraftArtifactInput,
} from "@concord/contracts";
import {
  applyStoryEdit,
  editableArtifactFields,
} from "@concord/context/editable";
import * as concord from "@/api/generated/concord";
import {
  featureToRichOption,
  OwnerPicker,
} from "@/components/document-pickers";
import { RichCombobox } from "@/components/rich-combobox";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api-client";
import { useWorkspaceRoute } from "@/lib/workspace-route";
import { productSearch } from "@/story-order";

type StoryEdit = {
  path: string;
  baseRevision: string;
  artifact: DraftArtifactInput;
  draft?: ContextDraft;
};

function editKey({ draft, path }: StoryEdit) {
  return draft?.id ?? path;
}

export function useBulkStoryEdit({
  workspaceId,
  publicationMode,
  enabled,
  scope,
  stories,
  drafts,
  features,
}: {
  workspaceId: string;
  publicationMode: ContextPublicationMode | undefined;
  enabled: boolean;
  scope: string;
  stories: ArtifactCollection | undefined;
  drafts: ContextDraft[] | undefined;
  features: ArtifactCollection | undefined;
}) {
  const [selection, setSelection] = useState<{
    scope: string;
    keys: Set<string>;
    unpublished: boolean;
  }>();
  const [editing, setEditing] = useState<StoryEdit[]>();
  if (selection && (selection.scope !== scope || !enabled)) {
    setSelection(undefined);
    setEditing(undefined);
  }
  const hasChanges = drafts?.some((draft) => draft.status === "draft");
  const unpublished = Boolean(
    hasChanges && (selection?.unpublished ?? !stories?.artifacts.length),
  );
  const candidates = useMemo(() => {
    const items = new Map<string, StoryEdit>();
    if (enabled && !unpublished && stories?.indexStatus === "current") {
      for (const story of stories.artifacts) {
        if (
          !story.authoritative ||
          story.type !== "story" ||
          !contextDraftPathSchema.safeParse(story.path).success
        )
          continue;
        const artifact = editableArtifactFields(story);
        if (artifact)
          items.set(story.path, {
            path: story.path,
            baseRevision: stories.indexedRevision,
            artifact,
          });
      }
    }
    if (enabled && unpublished && drafts) {
      for (const draft of drafts) {
        if (draft.status === "draft")
          items.set(draft.id, {
            path: draft.path,
            baseRevision: draft.baseRevision,
            artifact: draft.artifact,
            draft,
          });
      }
    }
    return items;
  }, [enabled, stories, drafts, unpublished]);
  const selected = new Set(
    [...candidates.keys()].filter((key) => selection?.keys.has(key)),
  );
  const all = selected.size === candidates.size;
  function select(keys: Set<string>) {
    setSelection({ scope, keys, unpublished });
  }
  function checkbox(key: string) {
    const item = candidates.get(key);
    return selection && item ? (
      <Checkbox
        className="mt-1"
        aria-label={`Select ${item.artifact.title || item.path}`}
        checked={selected.has(key)}
        onCheckedChange={(checked) => {
          const next = new Set(selected);
          if (checked) next.add(key);
          else next.delete(key);
          select(next);
        }}
      />
    ) : null;
  }
  const toolbar =
    !selection && candidates.size === 0 && !hasChanges ? null : selection ? (
      <div className="sticky top-16 z-10 flex flex-wrap items-center gap-1 rounded-lg bg-accent p-2 motion-safe:animate-in motion-safe:fade-in sm:gap-2">
        {hasChanges && Boolean(stories?.artifacts.length) && (
          <NativeSelect
            aria-label="Bulk edit target"
            value={unpublished ? "changes" : "published"}
            onChange={(event) =>
              setSelection({
                scope,
                keys: new Set(),
                unpublished: event.target.value === "changes",
              })
            }
          >
            <NativeSelectOption value="published">
              Published stories
            </NativeSelectOption>
            <NativeSelectOption value="changes">
              Unpublished changes
            </NativeSelectOption>
          </NativeSelect>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => select(all ? new Set() : new Set(candidates.keys()))}
        >
          {all ? "Deselect all" : "Select all"}
        </Button>
        <Button
          type="button"
          size="sm"
          className="ms-auto"
          disabled={!selected.size}
          onClick={() =>
            setEditing([...selected].map((key) => candidates.get(key)!))
          }
        >
          Edit selected ({selected.size})
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Cancel selection"
          title="Cancel selection"
          onClick={() => setSelection(undefined)}
        >
          <XIcon />
        </Button>
      </div>
    ) : (
      <Button
        type="button"
        className="w-fit"
        size="sm"
        variant="outline"
        onClick={() => select(new Set())}
      >
        <ListChecksIcon data-icon="inline-start" /> Select stories
      </Button>
    );
  const dialog = editing && (
    <BulkStoryDialog
      workspaceId={workspaceId}
      publicationMode={publicationMode}
      edits={editing}
      features={features}
      onClose={(finished) => {
        setEditing(undefined);
        if (finished) setSelection(undefined);
      }}
    />
  );
  return {
    selected,
    selecting: Boolean(selection),
    unpublished,
    checkbox,
    toolbar,
    dialog,
  };
}

type SaveFailure = {
  edit: StoryEdit;
  message: string;
  retryable: boolean;
  conflict?: boolean;
};

function subscribeOnline(listener: () => void) {
  return onlineManager.subscribe(listener);
}

function unconfirmed(error: unknown) {
  return (
    !(error instanceof ApiError) || error.status >= 500 || error.status === 408
  );
}

function BulkStoryDialog({
  workspaceId,
  publicationMode,
  edits,
  features,
  onClose,
}: {
  workspaceId: string;
  publicationMode: ContextPublicationMode | undefined;
  edits: StoryEdit[];
  features: ArtifactCollection | undefined;
  onClose: (finished: boolean) => void;
}) {
  const client = useQueryClient();
  const { workspaceSlug } = useWorkspaceRoute();
  const dialog = useRef<HTMLDivElement>(null);
  const online = useSyncExternalStore(subscribeOnline, () =>
    onlineManager.isOnline(),
  );
  const publish = concord.usePostApiWorkspacesWorkspaceIdStoriesBulkEdit({
    mutation: { networkMode: "always" },
  });
  const update = concord.usePatchApiWorkspacesWorkspaceIdDraftsDraftId({
    mutation: { networkMode: "always" },
  });
  const [status, setStatus] = useState("");
  const [feature, setFeature] = useState("");
  const [owners, setOwners] = useState<string[]>([]);
  const [progress, setProgress] = useState<number>();
  const [failures, setFailures] = useState<SaveFailure[]>();
  const current =
    features?.indexStatus === "current" &&
    edits.every((edit) => edit.baseRevision === features.indexedRevision);
  const drafts = Boolean(edits[0]?.draft);
  const review = publicationMode === "forge_review";
  const fields = omitUndefined({
    status: status ? artifactStatusSchema.parse(status) : undefined,
    owners: owners.length ? owners : undefined,
    feature: feature === "@unlinked" ? null : feature || undefined,
  });
  const changes = edits.flatMap((edit) => {
    const original = edit.artifact;
    const artifact = applyStoryEdit(original, fields);
    return artifact === original ? [] : [{ ...edit, artifact }];
  });
  const saving = progress !== undefined || publish.isPending;
  const changedKeys = new Set(changes.map(editKey));
  const selectionList = useRef<HTMLUListElement>(null);
  const selection = useVirtualizer({
    count: edits.length,
    getScrollElement: () => selectionList.current,
    initialRect: { width: 0, height: 128 },
    getItemKey: (index) => editKey(edits[index]!),
    estimateSize: () => 37,
  });
  const rows = selection.getVirtualItems();
  const retries = failures?.filter((failure) => failure.retryable);
  const reviewUrl = publish.data?.reviewUrl;
  const uncertain = publish.isError && unconfirmed(publish.error);
  const locked = saving || uncertain;
  const storyCount =
    changes.length === 1 ? "1 story" : `${changes.length} stories`;
  function submitBatch() {
    if (!publicationMode || !changes.length) return;
    publish.mutate(
      {
        workspaceId,
        data: {
          publicationMode,
          baseRevision: changes[0]!.baseRevision,
          paths: changes.map((edit) => edit.path),
          changes: fields,
        },
      },
      {
        onSuccess: (result) => {
          if (result.reviewUrl) return;
          void client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdArtifactsQueryKey(
                workspaceId,
              ),
          });
          void client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdRepositoriesQueryKey(
                workspaceId,
              ),
          });
          toast({ title: `Published ${storyCount}` });
          onClose(true);
        },
      },
    );
  }
  async function save() {
    const errors = failures?.filter((failure) => !failure.retryable) ?? [];
    const pending = retries ?? changes.map((edit) => ({ edit }));
    setProgress(0);
    let accessDenied = false;
    for (const { edit } of pending) {
      if (!dialog.current) break;
      const { draft, artifact } = edit;
      if (accessDenied || !onlineManager.isOnline()) {
        errors.push({
          edit,
          retryable: !accessDenied,
          message: "Not attempted.",
        });
        continue;
      }
      try {
        await update.mutateAsync({
          workspaceId,
          draftId: draft!.id,
          data: omitUndefined({
            ...artifact,
            expectedUpdatedAt: draft!.updatedAt,
          }),
        });
      } catch (error) {
        accessDenied =
          error instanceof ApiError && [401, 403].includes(error.status);
        const retryable =
          unconfirmed(error) ||
          (error instanceof ApiError && error.status === 429);
        errors.push({
          edit,
          retryable,
          conflict: error instanceof ApiError && error.code === "draft_changed",
          message:
            error instanceof ApiError && !retryable
              ? error.message
              : "Could not confirm the save.",
        });
      }
      setProgress((count) => (count ?? 0) + 1);
    }
    void client.invalidateQueries({
      queryKey:
        concord.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(
          workspaceId,
        ),
    });
    void client.invalidateQueries({
      queryKey:
        concord.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
    });
    if (!dialog.current) return;
    setProgress(undefined);
    if (errors.length)
      setFailures(
        accessDenied
          ? errors.map((error) => ({ ...error, retryable: false }))
          : errors,
      );
    else {
      toast({
        title: changes.length === 1 ? "Draft saved" : `Updated ${storyCount}`,
      });
      onClose(true);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose(Boolean(failures || reviewUrl));
      }}
    >
      <DialogContent
        ref={dialog}
        className="max-h-[90dvh] overflow-y-auto sm:max-w-md"
        showCloseButton={!saving}
      >
        <DialogHeader>
          <DialogTitle>
            {reviewUrl
              ? "Review requested"
              : failures
                ? `Updated ${changes.length - failures.length} of ${changes.length} stories`
                : `Edit ${edits.length === 1 ? "1 story" : `${edits.length} stories`}`}
          </DialogTitle>
          <DialogDescription>
            {reviewUrl
              ? "The published stories will change when the review is merged."
              : failures
                ? retries?.length
                  ? "Retry skips saved stories and conflicts."
                  : failures.some(({ conflict }) => conflict)
                    ? "Open the latest draft by selecting its title."
                    : "Check these stories before trying again."
                : drafts
                  ? "These changes stay unpublished."
                  : review
                    ? "Submit all changes for review together."
                    : "Publish all changes in one commit."}
          </DialogDescription>
        </DialogHeader>
        {reviewUrl ? (
          <a
            href={reviewUrl}
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            Open review
          </a>
        ) : failures ? (
          <ul
            role="alert"
            className="flex flex-col gap-2 wrap-anywhere text-sm"
          >
            {failures.map(({ edit, message, conflict }) => (
              <li key={edit.draft?.id}>
                {conflict && edit.draft ? (
                  <Link
                    to="/$workspaceSlug/drafts/$draftNumber"
                    params={{
                      workspaceSlug,
                      draftNumber: String(edit.draft.number),
                    }}
                    search={productSearch}
                    className="block font-medium text-primary underline underline-offset-4"
                  >
                    {edit.artifact.title || edit.path}
                  </Link>
                ) : (
                  `${edit.artifact.title || edit.path}: `
                )}
                {message}
              </li>
            ))}
          </ul>
        ) : (
          <>
            <ul
              ref={selectionList}
              aria-label="Selected stories"
              tabIndex={0}
              style={
                {
                  "--rows-before": `${rows[0]?.start ?? 0}px`,
                  "--rows-after": `${selection.getTotalSize() - (rows.at(-1)?.end ?? 0)}px`,
                } as React.CSSProperties
              }
              className="max-h-32 divide-y overflow-y-auto rounded-md bg-muted px-3 text-sm focus-visible:outline-ring"
            >
              {rows.map((row) => {
                const edit = edits[row.index]!;
                return (
                  <li
                    key={row.key}
                    ref={selection.measureElement}
                    data-index={row.index}
                    aria-posinset={row.index + 1}
                    aria-setsize={edits.length}
                    className="flex items-baseline justify-between gap-3 py-2 first:mt-(--rows-before) last:mb-(--rows-after)"
                  >
                    <span className="min-w-0 wrap-anywhere">
                      {edit.artifact.title || edit.path}
                    </span>
                    {(status || feature || owners.length > 0) &&
                      !changedKeys.has(editKey(edit)) && (
                        <Badge variant="secondary">Unchanged</Badge>
                      )}
                  </li>
                );
              })}
            </ul>
            <fieldset disabled={locked} className="min-w-0">
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor="bulk-status">Artifact status</FieldLabel>
                  <NativeSelect
                    className="w-full"
                    id="bulk-status"
                    value={status}
                    onChange={(event) => setStatus(event.target.value)}
                  >
                    <NativeSelectOption value="">
                      Keep current status
                    </NativeSelectOption>
                    {artifactStatusSchema.options.map((value) => (
                      <NativeSelectOption key={value} value={value}>
                        {value}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="bulk-feature">Parent feature</FieldLabel>
                  <RichCombobox
                    id="bulk-feature"
                    value={feature}
                    onValueChange={setFeature}
                    disabled={!current || locked}
                    options={[
                      { value: "", label: "Keep current feature" },
                      { value: "@unlinked", label: "Unlinked" },
                      ...(current
                        ? features.artifacts
                            .filter((item) => item.authoritative && item.id)
                            .map(featureToRichOption)
                        : []),
                    ]}
                    popupLabel="Choose a parent feature"
                    searchLabel="Search features"
                    listLabel="Features"
                    placeholder="Keep current feature"
                    searchPlaceholder="Search features…"
                    emptyText="No matching features."
                  />
                  {!current && (
                    <FieldDescription>
                      To change the parent feature, select stories from the
                      current revision.
                    </FieldDescription>
                  )}
                </Field>
                <Field>
                  <FieldLabel htmlFor="bulk-owners">Replace owners</FieldLabel>
                  <OwnerPicker
                    workspaceId={workspaceId}
                    id="bulk-owners"
                    value={owners}
                    onChange={setOwners}
                  />
                </Field>
              </FieldGroup>
            </fieldset>
          </>
        )}
        {publish.error && (
          <p role="alert" className="wrap-anywhere text-sm text-destructive">
            {publish.error instanceof ApiError
              ? publish.error.message
              : "Could not confirm the submission."}
            {uncertain &&
              (publish.variables?.data.publicationMode === "forge_review"
                ? " Check open reviews on your Git host before requesting another review."
                : " Check the published stories before publishing again.")}
          </p>
        )}
        {!online &&
          !reviewUrl &&
          !uncertain &&
          (!failures || Boolean(retries?.length)) && (
            <p role="alert" className="text-sm text-destructive">
              Reconnect to submit your changes. Nothing will be sent
              automatically.
            </p>
          )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => onClose(Boolean(failures || reviewUrl))}
          >
            {failures || reviewUrl ? "Done" : "Cancel"}
          </Button>
          {!drafts ? (
            !reviewUrl && (
              <Button
                disabled={
                  locked ||
                  !online ||
                  !publicationMode ||
                  !changes.length ||
                  Boolean(feature && !current)
                }
                onClick={submitBatch}
              >
                {review
                  ? saving
                    ? "Requesting review…"
                    : "Request review"
                  : saving
                    ? "Publishing…"
                    : changes.length
                      ? `Publish ${storyCount}`
                      : "Publish changes"}
              </Button>
            )
          ) : retries?.length ? (
            <Button disabled={saving || !online} onClick={() => void save()}>
              {saving
                ? `Retrying ${progress} of ${retries.length}`
                : "Retry failed saves"}
            </Button>
          ) : (
            !failures && (
              <Button
                disabled={
                  saving ||
                  !online ||
                  !changes.length ||
                  Boolean(feature && !current)
                }
                onClick={() => void save()}
              >
                {saving
                  ? `Saving ${progress} of ${changes.length}`
                  : changes.length
                    ? `Update ${storyCount}`
                    : "Apply changes"}
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
