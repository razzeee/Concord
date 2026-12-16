import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import type {
  ArtifactType,
  RelatedWork,
  StoryAssistance,
} from "@concord/contracts";
import {
  postApiWorkspacesWorkspaceIdChangesAuthoringContext as loadContext,
  usePostApiWorkspacesWorkspaceIdGaps,
} from "@/api/generated/concord";
import { useRefreshGaps } from "@/components/gap-triage";
import { useWorkspace } from "@/lib/page-primitives";
import { ApiError } from "@/lib/api-client";
import { createUuid } from "@/lib/uuid";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

type Context = Awaited<ReturnType<typeof loadContext>>;

function revealMatches(node: HTMLParagraphElement | null) {
  node?.scrollIntoView({ block: "center" });
}

function RelatedGap({
  workspaceId,
  revision,
  gap,
}: {
  workspaceId: string;
  revision: string;
  gap: NonNullable<RelatedWork["gaps"]>[number];
}) {
  const { data: workspace } = useWorkspace(workspaceId);
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const refresh = useRefreshGaps(workspaceId);
  const report = usePostApiWorkspacesWorkspaceIdGaps({
    mutation: { onSuccess: refresh },
  });
  const canReport =
    workspace?.actions.includes("product.use") && !workspace.archivedAt;
  return (
    <div className="grid gap-2 rounded-md border p-3 wrap-anywhere motion-safe:animate-in motion-safe:fade-in">
      <p className="font-medium">
        Unfinished item in{" "}
        <Link
          className="underline"
          to="/$workspaceSlug/artifacts/$"
          params={{ workspaceSlug, _splat: gap.path }}
          target="_blank"
          rel="noopener"
        >
          {gap.title}
        </Link>
      </p>
      <blockquote className="border-s-2 ps-3">{gap.quote}</blockquote>
      {report.isSuccess ? (
        <p role="status" className="motion-safe:animate-in motion-safe:fade-in">
          Added to gaps
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {canReport
              ? "Only you see this finding. Share the published passage without your notes."
              : "Only you see this finding."}
          </p>
          {canReport && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={report.isPending}
              onClick={() =>
                report.mutate({
                  workspaceId,
                  data: { path: gap.path, revision },
                })
              }
            >
              Add to gaps
            </Button>
          )}
        </div>
      )}
      {report.error && <p role="alert">{report.error.message}</p>}
    </div>
  );
}

function SuggestMatch({
  workspaceSlug,
  path,
  revision,
}: {
  workspaceSlug: string;
  path: string;
  revision: string;
}) {
  const [editId, setEditId] = useState(createUuid);
  return (
    <Link
      target="_blank"
      rel="noopener"
      className="font-medium underline"
      to="/$workspaceSlug/changes/$editId"
      params={{ workspaceSlug, editId }}
      search={{ path, revision }}
      onClick={() => setEditId(createUuid())}
    >
      Suggest changes
    </Link>
  );
}

export function useAuthoringContext(
  workspaceId: string,
  type: ArtifactType,
  baseRevision: string,
  draftNumber?: number,
) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [choices, setChoices] = useState<Context["references"]>();
  const [references, setReferences] = useState<string[]>([]);
  const [work, setRelated] = useState<RelatedWork>();
  const related =
    work && draftNumber
      ? {
          ...work,
          matches: work.matches.filter((match) => match.number !== draftNumber),
        }
      : work;
  const [confirmed, setConfirmed] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);

  function showMatches(work?: RelatedWork) {
    pending.current?.abort();
    setLoading(false);
    setChoices(undefined);
    setRelated(work);
    setRefreshed(false);
    setConfirmed(false);
    setError("");
  }
  async function load(outcome?: { title: string; markdown: string }) {
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError("");
    try {
      const context = await loadContext(
        workspaceId,
        {
          type,
          baseRevision,
          ...(outcome && { outcome }),
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return false;
      if (outcome) {
        showMatches(context.related);
        setRefreshed(true);
      } else {
        setChoices(context.references);
        setReferences((paths) =>
          paths.filter((path) =>
            context.references.some((item) => item.path === path),
          ),
        );
      }
      return true;
    } catch {
      if (!controller.signal.aborted)
        setError("Could not check sources and related work. Try again.");
      return false;
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  return {
    references,
    showMatches,
    reset() {
      showMatches();
      setReferences([]);
    },
    async onSaveError(
      error: unknown,
      { title, markdown }: { title: string; markdown: string },
    ) {
      if (error instanceof ApiError && error.code === "related_work_changed") {
        showMatches();
        return load({ title, markdown });
      }
      return false;
    },
    blocked: loading || Boolean(related?.matches.length && !confirmed),
    confirmedRelated: confirmed ? related?.version : undefined,
    picker: (drafting: boolean) => (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={drafting || loading || !baseRevision}
        aria-expanded={Boolean(choices)}
        onClick={() => (choices ? setChoices(undefined) : void load())}
      >
        {choices ? "Hide sources" : "Choose sources"}
        {references.length ? ` (${references.length})` : ""}
      </Button>
    ),
    panel: (
      <>
        {error && <p role="alert">{error}</p>}
        {refreshed && (
          <p role="status" ref={revealMatches}>
            Related work changed. Check the latest matches before saving.
          </p>
        )}
        {choices && (
          <div className="max-h-56 overflow-y-auto rounded-md border p-3 wrap-anywhere">
            <p className="text-xs text-muted-foreground">
              {choices.length
                ? "Add up to eight documents to the sources Concord finds."
                : "No published sources available."}
            </p>
            {choices.map(({ path, title }) => {
              const checked = references.includes(path);
              return (
                <label key={path} className="flex items-center gap-2 pt-2">
                  <Checkbox
                    checked={checked}
                    disabled={!checked && references.length >= 8}
                    onCheckedChange={(value) =>
                      setReferences(
                        value === true
                          ? [...references, path]
                          : references.filter((p) => p !== path),
                      )
                    }
                  />
                  <span>
                    {title}{" "}
                    <span className="text-xs text-muted-foreground">
                      {path}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        )}
        {related?.gaps?.map((gap) => (
          <RelatedGap
            key={`${baseRevision}:${gap.path}`}
            workspaceId={workspaceId}
            revision={baseRevision}
            gap={gap}
          />
        ))}
        {related && related.matches.length > 0 && (
          <div className="grid gap-2 rounded-md border p-3 wrap-anywhere motion-safe:animate-in motion-safe:fade-in">
            <p className="font-medium">Related work</p>
            {related.matches.map(({ path, title, kind, number }) => (
              <div key={`${path}:${number}`} className="flex flex-wrap gap-x-2">
                <span className="text-muted-foreground">
                  {
                    {
                      published: "Published",
                      draft: type === "story" ? "Unpublished changes" : "Draft",
                      review: "Pending review",
                    }[kind]
                  }
                </span>
                {number === null ? (
                  <Link
                    target="_blank"
                    rel="noopener"
                    className="underline"
                    to="/$workspaceSlug/artifacts/$"
                    params={{ workspaceSlug, _splat: path }}
                  >
                    {title || path}
                  </Link>
                ) : (
                  <Link
                    target="_blank"
                    rel="noopener"
                    className="underline"
                    to="/$workspaceSlug/drafts/$draftNumber"
                    params={{ workspaceSlug, draftNumber: String(number) }}
                    search={{}}
                  >
                    {title || path}
                  </Link>
                )}
                {number === null ? (
                  <SuggestMatch
                    workspaceSlug={workspaceSlug}
                    path={path}
                    revision={baseRevision}
                  />
                ) : (
                  <Link
                    target="_blank"
                    rel="noopener"
                    className="font-medium underline"
                    to="/$workspaceSlug/drafts/$draftNumber"
                    params={{ workspaceSlug, draftNumber: String(number) }}
                    search={{}}
                  >
                    {kind === "draft"
                      ? "Suggest changes"
                      : "Open review to suggest changes"}
                  </Link>
                )}
              </div>
            ))}
            <label className="flex items-center gap-2">
              <Checkbox
                checked={confirmed}
                onCheckedChange={(value) => setConfirmed(value === true)}
              />
              {type === "story"
                ? "Keep as a separate story"
                : "Save as a separate draft"}
            </label>
          </div>
        )}
      </>
    ),
  };
}

export function ConsultedSources({
  result,
}: {
  result: { assistance: StoryAssistance; citations: string[] };
}) {
  const { revision, sources } = result.assistance;
  return (
    <div className="text-xs text-muted-foreground wrap-anywhere">
      {sources.length ? (
        <>
          <p>
            Sources at <code>{revision}</code>
          </p>
          {sources.map((path) => (
            <p key={path}>
              {path}
              {result.citations.includes(path) ? " · Cited" : ""}
            </p>
          ))}
        </>
      ) : (
        "Based on your notes."
      )}
    </div>
  );
}
