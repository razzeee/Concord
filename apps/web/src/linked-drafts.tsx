import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  documentDirectories,
  type RelatedWork,
  type StoryAssistance,
} from "@werkli/contracts";
import * as werkli from "@/api/generated/werkli";
import type { PostApiWorkspacesWorkspaceIdChangesDraftStory200BreakdownItem as Proposal } from "@/api/generated/models";
import { Button } from "@/components/ui/button";
import { MarkdownPreview } from "@/components/markdown-editor";
import { Checkbox } from "@/components/ui/checkbox";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ApiError } from "@/lib/api-client";
import { useWorkspaceSlug } from "@/lib/workspace-route";

type Choice = Omit<Proposal, "feature"> & {
  feature?: number | undefined;
  selected: boolean;
  saved?: number;
  error?: string;
  related?: RelatedWork;
  confirmed?: boolean;
};

function body({ type, description, criteria }: Choice) {
  const [first, last] = {
    feature: ["Overview", "Scope\n\n## Success criteria"],
    story: ["Description", "Acceptance criteria"],
    requirement: ["Rule", "Rationale\n\n## Verification"],
  }[type];
  return `## ${first}\n\n${description}\n\n## ${last}\n\n${criteria ?? ""}\n`;
}

export function LinkedDrafts({
  workspaceId,
  proposals,
  assistance,
  owners,
}: {
  workspaceId: string;
  proposals: Proposal[];
  assistance: StoryAssistance;
  owners: string[];
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const client = useQueryClient();
  const create = werkli.usePostApiWorkspacesWorkspaceIdDrafts();
  const [choices, setChoices] = useState<Choice[]>(() =>
    proposals.map((item) => ({ ...item, selected: false })),
  );
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const selected = choices.filter((item) => item.selected);
  const pending = selected.filter((item) => !item.saved);
  const features = selected.filter((item) => item.type === "feature");
  function parent(item: Choice) {
    const target =
      item.feature === undefined ? undefined : choices[item.feature];
    return item.type !== "feature" &&
      target?.selected &&
      target.type === "feature"
      ? target
      : undefined;
  }
  function update(item: Choice, change: Partial<Choice>) {
    setChoices((current) =>
      current.map((row) =>
        row.requestId === item.requestId ? { ...row, ...change } : row,
      ),
    );
  }
  async function save() {
    setSaving(true);
    const failed = new Set<string>();
    for (const item of [
      ...pending.filter((row) => row.type === "feature"),
      ...pending.filter((row) => row.type !== "feature"),
    ]) {
      const { requestId, type, title, signature } = item;
      const feature = parent(item);
      if (feature && failed.has(feature.requestId)) {
        update(item, { error: "Save the feature first or remove its link." });
        continue;
      }
      const id = `${type}-${requestId}`;
      const markdown = body(item);
      try {
        const draft = await create.mutateAsync({
          workspaceId,
          data: {
            requestId,
            path: `${documentDirectories[type].folder}/${id}.md`,
            baseRevision: assistance.revision,
            assistance: { ...assistance, signature },
            ...(item.confirmed &&
              item.related && { confirmedRelated: item.related.version }),
            artifact: {
              id,
              type,
              title,
              markdown,
              owners,
              status: "proposed",
              capabilities: ["product"],
              relationships: feature
                ? [
                    {
                      type: type === "story" ? "part-of" : "depends-on",
                      target: `feature-${feature.requestId}`,
                    },
                  ]
                : [],
            },
          },
        });
        update(item, {
          saved: draft.number,
          feature: feature ? item.feature : undefined,
          error: "",
        });
      } catch (error) {
        failed.add(requestId);
        if (
          error instanceof ApiError &&
          error.code === "related_work_changed"
        ) {
          const context = await werkli
            .postApiWorkspacesWorkspaceIdChangesAuthoringContext(workspaceId, {
              type,
              baseRevision: assistance.revision,
              outcome: { title, markdown },
            })
            .catch(() => null);
          if (context) {
            update(item, {
              related: context.related,
              confirmed: false,
              error: "Check related work before retrying.",
            });
            continue;
          }
        }
        update(item, {
          error:
            error instanceof ApiError
              ? error.message
              : "Could not confirm the save. Try again.",
        });
      }
    }
    setSaving(false);
    for (const queryKey of [
      werkli.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
      werkli.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(workspaceId),
    ])
      void client.invalidateQueries({ queryKey });
  }
  return (
    <details className="mt-2 text-sm wrap-anywhere">
      <summary className="cursor-pointer font-medium">
        Review linked drafts
      </summary>
      <div
        key={preview ? "preview" : "selection"}
        className="mt-3 grid gap-3 motion-safe:animate-in motion-safe:fade-in"
      >
        <p className="text-muted-foreground">
          {preview
            ? `${selected.length} selected. Your original stays in the editor.`
            : "Keep the original or select drafts to create separately."}
        </p>
        {(preview ? selected : choices).map((item) => {
          const feature = parent(item);
          return (
            <div
              key={item.requestId}
              className="grid min-w-0 gap-2 border-t pt-3"
            >
              {preview ? (
                <>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{item.title}</span>
                    <span className="text-muted-foreground capitalize">
                      {item.type}
                    </span>
                  </div>
                  {item.type !== "feature" && (
                    <p className="text-xs text-muted-foreground">
                      {feature
                        ? `${item.type === "story" ? "Part of" : "Depends on"}: ${feature.title}`
                        : "Unlinked"}
                    </p>
                  )}
                  <MarkdownPreview markdown={item.description} />
                  {item.criteria && (
                    <>
                      <p className="font-medium">
                        {item.type === "requirement"
                          ? "Verification"
                          : item.type === "feature"
                            ? "Success criteria"
                            : "Acceptance criteria"}
                      </p>
                      <MarkdownPreview markdown={item.criteria} />
                    </>
                  )}
                </>
              ) : (
                <>
                  <label className="flex items-center gap-2 font-medium">
                    <Checkbox
                      checked={item.selected}
                      disabled={!!item.saved}
                      onCheckedChange={(v) =>
                        update(item, { selected: v === true })
                      }
                    />
                    {item.title}
                  </label>
                  <div className="flex min-w-0 flex-wrap gap-2">
                    <NativeSelect
                      aria-label={`Type for ${item.title}`}
                      disabled={!!item.saved}
                      value={item.type}
                      onChange={(event) =>
                        update(item, {
                          type: event.target.value as Proposal["type"],
                          confirmed: false,
                        })
                      }
                    >
                      <NativeSelectOption value="feature">
                        Feature
                      </NativeSelectOption>
                      <NativeSelectOption value="story">
                        Story
                      </NativeSelectOption>
                      <NativeSelectOption value="requirement">
                        Requirement
                      </NativeSelectOption>
                    </NativeSelect>
                    {item.type !== "feature" && (
                      <NativeSelect
                        className="max-w-full"
                        aria-label={`${item.type === "story" ? "Parent feature" : "Dependency"} for ${item.title}`}
                        disabled={!!item.saved}
                        value={feature ? choices.indexOf(feature) : ""}
                        onChange={(event) =>
                          update(item, {
                            feature:
                              event.target.value === ""
                                ? undefined
                                : Number(event.target.value),
                          })
                        }
                      >
                        <NativeSelectOption value="">
                          Unlinked
                        </NativeSelectOption>
                        {features.map((target) => (
                          <NativeSelectOption
                            key={target.requestId}
                            value={choices.indexOf(target)}
                          >
                            {target.title}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    )}
                  </div>
                </>
              )}
              {item.saved ? (
                <Link
                  className="underline"
                  target="_blank"
                  rel="noopener"
                  to="/$workspaceSlug/drafts/$draftNumber"
                  params={{ workspaceSlug, draftNumber: String(item.saved) }}
                  search={{}}
                >
                  Saved draft #{item.saved}
                </Link>
              ) : (
                item.error && (
                  <div role="alert">
                    <p className="text-destructive">{item.error}</p>
                    {!!item.related?.matches.length && (
                      <>
                        {item.related.matches.map((match) => (
                          <p key={`${match.path}:${match.number}`}>
                            {match.kind}: {match.title || match.path}
                          </p>
                        ))}
                        <label className="flex items-center gap-2">
                          <Checkbox
                            disabled={saving}
                            checked={!!item.confirmed}
                            onCheckedChange={(v) =>
                              update(item, { confirmed: v === true })
                            }
                          />
                          Save as a separate draft
                        </label>
                      </>
                    )}
                  </div>
                )
              )}
            </div>
          );
        })}
        <div className="flex flex-wrap gap-2">
          {!preview ? (
            <Button
              type="button"
              size="sm"
              disabled={!pending.length}
              onClick={() => setPreview(true)}
            >
              Preview selected drafts
            </Button>
          ) : (
            pending.length > 0 && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setPreview(false)}
                >
                  Edit selection
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    saving ||
                    pending.some(
                      (item) => item.related?.matches.length && !item.confirmed,
                    )
                  }
                  onClick={() => void save()}
                >
                  {saving
                    ? "Saving…"
                    : pending.every((item) => item.error)
                      ? "Retry failed drafts"
                      : "Create selected drafts"}
                </Button>
              </>
            )
          )}
        </div>
      </div>
    </details>
  );
}
