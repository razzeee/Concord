import { useState } from "react";
import {
  artifactTypeSchema,
  documentDirectories,
  omitUndefined,
  type DraftArtifactInput,
} from "@concord/contracts";
import { editableArtifactFields } from "@concord/context/editable";
import {
  projectStoryMarkdown,
  updateStoryMarkdown,
} from "@concord/context/story";
import { useQueryClient } from "@tanstack/react-query";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ErrorAlert, useWorkspace } from "@/lib/page-primitives";
import { useRefreshGaps } from "./gap-triage";

type Gap = concord.GetApiWorkspacesWorkspaceIdGapsQueryResult["items"][number];
type Document =
  concord.GetApiWorkspacesWorkspaceIdArtifactsQueryResult["artifacts"][number];
type Remedy = "new" | "edit" | "criteria" | "link" | "choose";
type Preview = { remedy: Remedy; gap: Gap; requestId: string; label: string };

function missingType(gap: Gap) {
  return (
    artifactTypeSchema.options.find((type) =>
      gap.missingId?.startsWith(`${type}-`),
    ) ?? "story"
  );
}

function remedies(gap: Gap): [Remedy, string][] {
  if (gap.designEvidence || gap.deliveryEvidence) return [];
  if (
    gap.kind === "inconsistent" &&
    gap.documentType === "requirement" &&
    gap.relatedEvidence
  )
    return [
      ["edit", "Edit the requirement"],
      ["new", "Draft a corrective story"],
    ];
  if (gap.kind === "incomplete" && gap.relatedEvidence)
    return [["criteria", "Review acceptance criteria"]];
  if (gap.kind === "unlinked" && gap.relatedEvidence)
    return [["link", "Review the proposed link"]];
  if (gap.kind === "missing")
    return gap.missingId
      ? [
          ["new", `Draft a ${missingType(gap)}`],
          ["edit", "Check the reference"],
        ]
      : [
          ["new", "Draft a story"],
          ["choose", "Link an existing story"],
        ];
  return [["edit", "Edit the document"]];
}

export function GapRemedies({
  workspaceId,
  gap,
}: {
  workspaceId: string;
  gap: Gap;
}) {
  const { data: workspace } = useWorkspace(workspaceId);
  const [preview, setPreview] = useState<Preview>();
  const canEdit =
    workspace?.actions.includes("product.use") && !workspace.archivedAt;
  const available = remedies(gap).filter(([action]) => {
    const domain =
      action === "new"
        ? documentDirectories[missingType(gap)].capability
        : action === "choose"
          ? "product"
          : (action === "criteria"
              ? gap.relatedEvidence
              : gap.evidence
            )?.path.split("/")[1];
    return workspace?.actions.some(
      (permission) => permission === `${domain}.use`,
    );
  });
  if (
    !preview &&
    (!canEdit ||
      !available.length ||
      gap.status === "dismissed" ||
      gap.status === "resolved")
  )
    return gap.actions.length ? (
      <section>
        <h2 className="mb-1 font-semibold">Possible actions</h2>
        <ul className="list-disc ps-5">
          {gap.actions.map((action) => (
            <li key={action}>{action}</li>
          ))}
        </ul>
      </section>
    ) : null;
  return (
    <section className="grid gap-2">
      <h2 className="font-semibold">Possible actions</h2>
      <div className="flex flex-wrap gap-2">
        {available.map(([remedy, label]) => (
          <Button
            key={remedy}
            size="sm"
            variant="outline"
            onClick={() =>
              setPreview({ remedy, label, gap, requestId: crypto.randomUUID() })
            }
          >
            {label}
          </Button>
        ))}
      </div>
      <Dialog
        open={!!preview}
        onOpenChange={(open) => {
          if (!open) setPreview(undefined);
        }}
      >
        <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{preview?.label}</DialogTitle>
          </DialogHeader>
          {preview && (
            <Review
              workspaceId={workspaceId}
              preview={preview}
              changed={!canEdit || preview.gap.version !== gap.version}
              close={() => setPreview(undefined)}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function proposal(
  { gap, remedy, requestId }: Preview,
  documents: Document[],
  owner: string,
  selected: string,
) {
  const { evidence, relatedEvidence: other } = gap;
  if (remedy === "new") {
    const type = missingType(gap);
    const id = gap.missingId ?? `story-${requestId}`;
    const { folder, capability } = documentDirectories[type];
    const title =
      gap.missingId?.replaceAll("-", " ") ??
      (other ? `Correct the rule in "${other.title}"` : evidence.title);
    const artifact: DraftArtifactInput = {
      id,
      type,
      title,
      status: "proposed",
      capabilities: [capability],
      owners: [owner],
      relationships: [
        {
          type: type === "story" ? "implements" : "depends-on",
          target: evidence.stableId,
        },
      ],
      markdown:
        type === "story"
          ? `## Description\n\n${other ? `Update "${other.title}" to follow the rule in "${evidence.title}".` : evidence.title}\n\n## Acceptance criteria\n\n- ${evidence.quote}`
          : `## Overview\n\n${evidence.quote}`,
    };
    return { path: `${folder}/${id}.md`, artifact, existing: false };
  }
  const target =
    remedy === "choose"
      ? selected
      : remedy === "criteria"
        ? other?.stableId
        : evidence.stableId;
  const document = documents.find((d) => d.id === target);
  const artifact = editableArtifactFields(document);
  if (!artifact || !document) return;
  const original = artifact.markdown;
  if (remedy === "link" || remedy === "choose") {
    const link = remedy === "choose" ? evidence : other;
    if (
      !link ||
      !documents.some((d) => d.id === link.stableId) ||
      artifact.relationships.some((edge) => edge.target === link.stableId)
    )
      return;
    artifact.relationships.push({
      type: remedy === "choose" ? "implements" : "depends-on",
      target: link.stableId,
    });
  } else if (remedy === "criteria") {
    const story = projectStoryMarkdown(original);
    if (story.errors.length || !story.acceptanceCriteria) return;
    artifact.markdown = updateStoryMarkdown(original, {
      description: story.description,
      acceptanceCriteria: `${story.acceptanceCriteria}\n- ${evidence.quote}`,
    });
  } else if (gap.kind === "inconsistent" && other && !other.code) {
    if (original.split(evidence.quote).length !== 2) return;
    artifact.markdown = original.replace(evidence.quote, () => other.quote);
  }
  return { path: document.path, artifact, existing: true, original };
}

function Review({
  workspaceId,
  preview,
  changed,
  close,
}: {
  workspaceId: string;
  preview: Preview;
  changed: boolean;
  close: () => void;
}) {
  const { gap, requestId, remedy } = preview;
  const session = concord.useGetApiSession();
  const documents =
    concord.useGetApiWorkspacesWorkspaceIdArtifacts(workspaceId);
  const [selection, select] = useState("");
  const [text, edit] = useState<string>();
  const refresh = useRefreshGaps(workspaceId);
  const client = useQueryClient();
  const save = concord.usePostApiWorkspacesWorkspaceIdDrafts({
    mutation: {
      onSettled: refresh,
      onSuccess: () => {
        void client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
        });
        void client.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(
              workspaceId,
            ),
        });
        close();
      },
    },
  });
  const data = documents.data;
  const published =
    data?.artifacts.filter((d) => d.authoritative && d.id) ?? [];
  const stories = published.filter((d) => d.type === "story");
  const selected = selection || stories[0]?.id || "";
  const result =
    data &&
    session.data &&
    proposal(preview, published, session.data.user.email, selected);
  const link = remedy === "choose" || remedy === "link";
  const markdown = text ?? result?.artifact.markdown;
  const stale =
    changed ||
    (data &&
      (data.indexStatus !== "current" ||
        data.indexedRevision !==
          (gap.verification?.revision ?? gap.evidence.revision)));
  const error = documents.error ?? session.error ?? save.error;
  return (
    <fieldset
      disabled={save.isPending}
      className="grid min-w-0 gap-4 text-sm wrap-anywhere"
    >
      {remedy === "choose" && (
        <label className="grid gap-1">
          Published story
          <NativeSelect
            value={selected}
            onChange={(event) => select(event.target.value)}
          >
            {stories.map((story) => (
              <option key={story.id} value={story.id!}>
                {story.title}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      {result && (
        <>
          <div>
            <h3 className="font-medium">{result.artifact.title}</h3>
            <p className="text-muted-foreground">{result.path}</p>
          </div>
          {link || !result.existing ? (
            <p>
              {result.artifact.relationships.at(-1)?.type === "implements"
                ? "Implements"
                : "Depends on"}{" "}
              {result.artifact.relationships.at(-1)?.target}
            </p>
          ) : (
            <div>
              <h3 className="font-medium">Published text</h3>
              <p className="max-h-32 overflow-auto whitespace-pre-wrap text-muted-foreground">
                {result.original}
              </p>
            </div>
          )}
          {!link && (
            <label className="grid min-w-0 gap-2">
              Proposed text
              <Textarea
                className="max-h-64 min-h-28"
                value={markdown}
                onChange={(event) => edit(event.target.value)}
              />
            </label>
          )}
          <p className="text-muted-foreground">
            Saving links this draft to the gap. It does not publish changes.
          </p>
        </>
      )}
      {error ? (
        <ErrorAlert message={error.message} />
      ) : stale ? (
        <p role="alert">
          The gap or its source changed. Check the latest evidence before
          saving.
        </p>
      ) : (
        !result && (
          <p role="status">
            {documents.isPending || session.isPending
              ? "Loading documents..."
              : "No matching published document is available for this change."}
          </p>
        )
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={
            !!stale ||
            !result ||
            (!link && (!markdown?.trim() || markdown === result?.original))
          }
          onClick={() => {
            if (result && data)
              save.mutate({
                workspaceId,
                data: {
                  requestId,
                  baseRevision: data.indexedRevision,
                  path: result.path,
                  ...(result.existing && { existing: true }),
                  artifact: omitUndefined({
                    ...result.artifact,
                    markdown: markdown ?? result.artifact.markdown,
                  }),
                  gap: { id: gap.id, version: gap.version },
                },
              });
          }}
        >
          Save linked draft
        </Button>
      </div>
    </fieldset>
  );
}
