import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import type {
  ArtifactType,
  RelatedWork,
  StoryAssistance,
} from "@concord/contracts";
import { postApiWorkspacesWorkspaceIdChangesAuthoringContext as loadContext } from "@/api/generated/concord";
import { ApiError } from "@/lib/api-client";
import { createUuid } from "@/lib/uuid";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

type Context = Awaited<ReturnType<typeof loadContext>>;

function revealMatches(node: HTMLParagraphElement | null) {
  node?.scrollIntoView({ block: "center" });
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
) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [choices, setChoices] = useState<Context["references"]>();
  const [references, setReferences] = useState<string[]>([]);
  const [related, setRelated] = useState<RelatedWork>();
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
      if (controller.signal.aborted) return;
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
    } catch {
      if (!controller.signal.aborted)
        setError("Could not check sources and related work. Try again.");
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
    onSaveError(
      error: unknown,
      { title, markdown }: { title: string; markdown: string },
    ) {
      if (error instanceof ApiError && error.code === "related_work_changed") {
        showMatches();
        void load({ title, markdown });
      }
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
        {related && related.matches.length > 0 && (
          <div className="grid gap-2 rounded-md border p-3 wrap-anywhere motion-safe:animate-in motion-safe:fade-in">
            <p className="font-medium">Related work</p>
            {related.matches.map(({ path, title, kind, number }) => (
              <div key={`${path}:${number}`} className="flex flex-wrap gap-x-2">
                <span className="text-muted-foreground">
                  {
                    {
                      published: "Published",
                      draft: "Draft",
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
              Save as a separate draft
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
