import { useState } from "react";
import { MarkdownPreview } from "@/components/markdown-editor";
import { useNavigate, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  omitUndefined,
  applicationRepositoryPathSchema,
  type AnalysisSessionFinding,
  type AnalysisSessionPinnedSource,
  type ContextArtifact,
  type ContextDraft,
} from "@werkli/contracts";
import { editableArtifactFields } from "@werkli/context/editable";
import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import { isSharedStoryEdit } from "@/components/context-review-list";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { createUuid } from "@/lib/uuid";
import { useWorkspaceRoute } from "@/lib/workspace-route";

export function FindingProposal({
  story,
  revision,
  sessionId,
  findings,
  drafts,
  stale,
}: {
  story: ContextArtifact;
  revision: string;
  sessionId: string;
  findings: AnalysisSessionFinding[];
  drafts: ContextDraft[] | undefined;
  stale: boolean;
}) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const navigate = useNavigate();
  const client = useQueryClient();
  const create = werkli.usePostApiWorkspacesWorkspaceIdDrafts();
  const update = werkli.usePatchApiWorkspacesWorkspaceIdDraftsDraftId();
  const [target, setTarget] = useState<string>();
  const [preview, setPreview] = useState<{
    draft: ContextDraft | undefined;
    requestId: string;
  }>();
  const shared =
    drafts?.filter((d) => isSharedStoryEdit(d) && d.path === story.path) ?? [];
  const options = shared.filter(
    (d) =>
      d.existing &&
      d.artifact.id === story.id &&
      d.baseRevision === revision &&
      d.status === "draft",
  );
  const selected = options.find((d) => d.id === target)?.id ?? options[0]?.id;
  const current = options.find((d) => d.id === selected);
  const base = preview?.draft?.artifact ?? editableArtifactFields(story);
  if (!base || !findings.length) return null;
  const blocked = !current && shared[0];
  if (blocked)
    return (
      <p role="status" className="border-t pt-4 text-sm">
        <Link
          to="/$workspaceSlug/drafts/$draftNumber"
          params={{ workspaceSlug, draftNumber: String(blocked.number) }}
          className="underline"
        >
          Open shared changes #{blocked.number}
        </Link>{" "}
        and resolve them before adding findings to this story.
      </p>
    );
  const error = update.error ?? create.error;
  const conflict =
    preview &&
    (preview.draft?.id !== current?.id ||
      preview.draft?.updatedAt !== current?.updatedAt ||
      error?.code === "draft_changed");
  const pending = create.isPending || update.isPending;
  const markdown =
    [
      base.markdown.trimEnd(),
      "## Validation findings",
      ...findings.map((f) => `### ${f.title}\n\n${f.summary}`),
    ].join("\n\n") + "\n";
  function showPreview() {
    update.reset();
    create.reset();
    setPreview({ draft: current, requestId: createUuid() });
  }
  function save() {
    if (!base || !preview || conflict || stale) return;
    const artifact = omitUndefined({ ...base, markdown });
    const findingSelection = {
      sessionId,
      findingIds: findings.map((f) => f.id),
    };
    const handlers = {
      onSuccess: (saved: ContextDraft) => {
        void client.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
        });
        void client.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(
              workspaceId,
            ),
        });
        void client.invalidateQueries({
          queryKey: werkli.getGetApiWorkspacesWorkspaceIdDraftsDraftIdQueryKey(
            workspaceId,
            String(saved.number),
          ),
        });
        void navigate({
          to: "/$workspaceSlug/drafts/$draftNumber",
          params: { workspaceSlug, draftNumber: String(saved.number) },
        });
      },
      onError: () => {
        void client.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
        });
        void client.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdQueryKey(
              workspaceId,
              sessionId,
            ),
        });
      },
    };
    if (preview.draft)
      update.mutate(
        {
          workspaceId,
          draftId: preview.draft.id,
          data: {
            ...artifact,
            expectedUpdatedAt: preview.draft.updatedAt,
            findingSelection,
          },
        },
        handlers,
      );
    else
      create.mutate(
        {
          workspaceId,
          data: {
            requestId: preview.requestId,
            path: story.path,
            existing: true,
            baseRevision: revision,
            artifact,
            findingSelection,
          },
        },
        handlers,
      );
  }
  return (
    <section className="flex min-w-0 flex-col items-start gap-3 border-t pt-4 text-sm">
      {options.length > 1 && (
        <label className="flex flex-wrap items-center gap-2 font-medium">
          Add findings to
          <NativeSelect
            value={selected}
            disabled={pending}
            onChange={(event) => {
              setTarget(event.target.value);
              setPreview(undefined);
              update.reset();
              create.reset();
            }}
          >
            {options.map((draft) => (
              <NativeSelectOption key={draft.id} value={draft.id}>
                Shared changes #{draft.number}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      )}
      {preview && (
        <section
          aria-label="Proposed Markdown"
          className="max-h-80 w-full overflow-auto rounded-md bg-muted p-3 text-sm leading-5"
        >
          <MarkdownPreview markdown={markdown} />
        </section>
      )}
      {conflict ? (
        <p role="alert">
          Another editor saved changes. Preview the latest version before adding
          your findings.
        </p>
      ) : (
        error && <p role="alert">{error.message}</p>
      )}
      {preview && !conflict ? (
        <Button disabled={pending || stale} onClick={save}>
          Add findings to story
        </Button>
      ) : (
        <Button disabled={pending || stale || !drafts} onClick={showPreview}>
          {conflict ? "Preview latest changes" : "Preview changes"}
        </Button>
      )}
    </section>
  );
}

export function DraftFindings({ draft }: { draft: ContextDraft }) {
  return (
    <section
      aria-label="Findings behind these changes"
      className="my-4 flex flex-col gap-3 rounded-lg border p-4 text-sm"
    >
      <h2 className="font-semibold">Findings behind these changes</h2>
      {draft.findingSources?.map((source) => (
        <FindingSource
          key={source.sessionId}
          source={source}
          artifactId={draft.artifact.id}
        />
      ))}
    </section>
  );
}

function FindingSource({
  source,
  artifactId,
}: {
  source: NonNullable<ContextDraft["findingSources"]>[number];
  artifactId: string;
}) {
  const { workspaceId } = useWorkspaceRoute();
  const detail = werkli.useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId(
    workspaceId,
    source.sessionId,
    { artifactId },
    { query: { staleTime: 0, retry: false } },
  );
  if (detail.error) return <p>Validation unavailable.</p>;
  if (!detail.data) return <p>Loading findings...</p>;
  const { session, findings } = detail.data;
  return (
    <div className="flex flex-col gap-2 wrap-anywhere">
      <p>
        Validation #{session.number} at <code>{source.revision}</code>
      </p>
      {findings
        .filter((f) => source.findingIds.includes(f.id))
        .map((f) => (
          <div key={f.id}>
            <h3 className="font-medium">
              {f.title}
              {session.stale ? " (stale)" : ""}
            </h3>
            <p>{f.summary}</p>
            {f.evidenceReferences.map((ref, index) => {
              const pin = session.sources.find(
                (pin) =>
                  pin.kind === ref.source && pin.revision === ref.revision,
              );
              return pin?.availability === "available" ? (
                <Evidence key={index} pin={pin} path={ref.reference} />
              ) : null;
            })}
          </div>
        ))}
    </div>
  );
}

function Evidence({
  pin,
  path: reference,
}: {
  pin: Extract<AnalysisSessionPinnedSource, { availability: "available" }>;
  path: string;
}) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { connectionId, revision, sourceGeneration } = pin;
  const range = pin.kind === "code" && /:(\d+):\d+-\d+:\d+$/.exec(reference);
  const path = range ? reference.slice(0, range.index) : reference;
  const search = { connectionId, revision, path };
  const context = werkli.useGetApiWorkspacesWorkspaceIdContextEvidence(
    workspaceId,
    search,
    {
      query: {
        enabled: pin.kind === "context" && path.startsWith("context/"),
        staleTime: 0,
        retry: false,
      },
    },
  );
  const code = werkli.useGetApiWorkspacesWorkspaceIdCodeFile(
    workspaceId,
    { ...search, sourceGeneration: String(sourceGeneration) },
    {
      query: {
        enabled:
          pin.kind === "code" &&
          applicationRepositoryPathSchema.safeParse(path).success,
        staleTime: 0,
        retry: false,
      },
    },
  );
  if (
    pin.kind === "context" &&
    context.isSuccess &&
    !context.isFetching &&
    context.data.artifact
  )
    return (
      <Link
        className="block text-primary underline"
        to="/$workspaceSlug/context-evidence"
        params={{ workspaceSlug }}
        search={search}
      >
        {path}
      </Link>
    );
  if (
    pin.kind === "code" &&
    code.isSuccess &&
    !code.isFetching &&
    code.data.path === path &&
    code.data.revision === revision
  )
    return (
      <Link
        className="block text-primary underline"
        to="/$workspaceSlug/code/blob/$"
        params={{ workspaceSlug, _splat: path }}
        hash={range ? `L${range[1]}` : ""}
        search={{ connectionId, sourceGeneration, rev: revision }}
      >
        {reference}
      </Link>
    );
  return null;
}
