import { useState } from "react";
import { MarkdownPreview } from "@/components/markdown-editor";
import { useQueryClient } from "@tanstack/react-query";
import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ErrorAlert, useWorkspace } from "@/lib/page-primitives";

type Gap = werkli.GetApiWorkspacesWorkspaceIdGapsQueryResult["items"][number];
type Report = Extract<
  werkli.PostApiWorkspacesWorkspaceIdGapsMutationBody,
  { artifactId: string }
>;
type Action =
  werkli.PostApiWorkspacesWorkspaceIdGapsGapIdActionsMutationBody["action"];
type Workspace = { workspaceId: string };
const impacts = ["High", "Medium", "Low"] as const;
const kinds = ["missing", "incomplete", "inconsistent", "unlinked"] as const;

export function useRefreshGaps(workspaceId: string) {
  const client = useQueryClient();
  return () =>
    client.invalidateQueries({
      queryKey: werkli.getGetApiWorkspacesWorkspaceIdGapsQueryKey(workspaceId),
    });
}

export function ReportGapDialog({
  workspaceId,
  onReported,
}: Workspace & { onReported: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        Report a gap
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Report a gap</DialogTitle>
        </DialogHeader>
        <ReportGap
          workspaceId={workspaceId}
          onClose={(id) => {
            setOpen(false);
            if (id) onReported(id);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function ReportGap({
  workspaceId,
  onClose,
}: Workspace & { onClose: (id?: string) => void }) {
  const documents = werkli.useGetApiWorkspacesWorkspaceIdArtifacts(workspaceId);
  const options = documents.data?.artifacts.filter(
    (item) => item.authoritative && item.id && item.title,
  );
  const [draft, setDraft] = useState<Report>({
    artifactId: "",
    kind: "incomplete",
    quote: "",
    reason: "",
    impact: "Medium",
    impactReason: "",
  });
  const document = draft.artifactId
    ? options?.find((item) => item.artifactId === draft.artifactId)
    : options?.[0];
  const refresh = useRefreshGaps(workspaceId);
  const report = werkli.usePostApiWorkspacesWorkspaceIdGaps({
    mutation: { onSuccess: refresh },
  });
  if (documents.error) return <ErrorAlert message={documents.error.message} />;
  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (document)
          report.mutate(
            {
              workspaceId,
              data: { ...draft, artifactId: document.artifactId },
            },
            {
              onSuccess: ({ id }) => onClose(id),
            },
          );
      }}
    >
      <fieldset className="grid min-w-0 gap-3" disabled={report.isPending}>
        <label className="grid gap-1">
          Published document
          <NativeSelect
            className="w-full"
            value={document?.artifactId ?? ""}
            onChange={(event) =>
              setDraft({ ...draft, artifactId: event.target.value, quote: "" })
            }
          >
            {options?.map((item) => (
              <option key={item.artifactId} value={item.artifactId}>
                {item.title}
              </option>
            ))}
          </NativeSelect>
        </label>
        {document ? (
          <details>
            <summary className="cursor-pointer">Read published text</summary>
            <MarkdownPreview
              className="mt-2 max-h-36 overflow-auto text-muted-foreground"
              markdown={document.markdown}
              showSource
            />
          </details>
        ) : (
          <p role="status">
            {options
              ? "No published documents available."
              : "Loading documents..."}
          </p>
        )}
        <label className="grid gap-1">
          Evidence quote
          <Textarea
            required
            maxLength={2000}
            placeholder="Paste an exact passage from the document."
            value={draft.quote}
            onChange={(event) =>
              setDraft({ ...draft, quote: event.target.value })
            }
          />
        </label>
        <label className="grid gap-1">
          What is missing or incorrect?
          <Textarea
            required
            maxLength={2000}
            value={draft.reason}
            onChange={(event) =>
              setDraft({ ...draft, reason: event.target.value })
            }
          />
        </label>
        <div className="flex flex-wrap gap-4">
          <label className="grid gap-1">
            Kind
            <NativeSelect
              value={draft.kind}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  kind: event.target.value as Report["kind"],
                })
              }
            >
              {kinds.map((kind) => (
                <option key={kind} value={kind}>
                  {kind[0]?.toUpperCase() + kind.slice(1)}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="grid gap-1">
            Impact
            <NativeSelect
              value={draft.impact}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  impact: event.target.value as Report["impact"],
                })
              }
            >
              {impacts.map((impact) => (
                <option key={impact}>{impact}</option>
              ))}
            </NativeSelect>
          </label>
        </div>
        <label className="grid gap-1">
          Why this impact?
          <Input
            required
            maxLength={2000}
            value={draft.impactReason}
            onChange={(event) =>
              setDraft({ ...draft, impactReason: event.target.value })
            }
          />
        </label>
        {report.error && <ErrorAlert message={report.error.message} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={
              !document ||
              !draft.quote.trim() ||
              !draft.reason.trim() ||
              !draft.impactReason.trim()
            }
          >
            Submit report
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

function describe(action: Gap["activity"][number]["action"]) {
  switch (action.type) {
    case "found":
      return "found this gap in a scan.";
    case "evidence_changed":
      return "found changed evidence in a scan.";
    case "draft_created":
      return action.draftNumber
        ? `linked draft #${action.draftNumber}.`
        : "created the linked draft.";
    case "draft_discarded":
      return `discarded draft #${action.draftNumber}.`;
    case "report":
      return "reported the gap";
    case "assign":
      return action.member
        ? `assigned to ${action.member.name}`
        : "removed the assignment";
    case "impact":
      return `changed impact to ${action.impact}`;
    case "comment":
      return "commented";
    case "resolve":
      return "resolved the gap";
    case "dismiss":
      return "dismissed the gap";
    case "reopen":
      return "reopened the gap";
  }
}

export function GapActions({ workspaceId, gap }: Workspace & { gap: Gap }) {
  const { data: workspace } = useWorkspace(workspaceId);
  const editable =
    !!workspace?.actions.includes("product.use") && !workspace.archivedAt;
  const members = werkli.useGetApiWorkspacesWorkspaceIdGapAssignees(
    workspaceId,
    { query: { enabled: editable } },
  );
  const refresh = useRefreshGaps(workspaceId);
  const change = werkli.usePostApiWorkspacesWorkspaceIdGapsGapIdActions({
    mutation: { onSettled: refresh },
  });
  const [edit, setEdit] = useState<{ version: string; action: Action }>();
  const closed = gap.status === "resolved" || gap.status === "dismissed";
  const conflict = edit && edit.version !== gap.version;
  function begin(action: Action) {
    change.reset();
    setEdit({ version: gap.version, action });
  }
  function submit(action: Action) {
    change.mutate(
      {
        workspaceId,
        gapId: gap.id,
        data: { version: edit?.version ?? gap.version, action },
      },
      {
        onSuccess: () => setEdit(undefined),
      },
    );
  }
  const action = edit?.action;
  return (
    <section className="grid min-w-0 gap-3 text-sm wrap-anywhere">
      {editable && (
        <fieldset className="grid min-w-0 gap-3" disabled={change.isPending}>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 gap-1">
              Assignee
              <NativeSelect
                disabled={change.isPending || !!edit || !members.data}
                value={gap.assignee?.id ?? ""}
                onChange={(event) =>
                  submit({ type: "assign", userId: event.target.value || null })
                }
              >
                <option value="">Unassigned</option>
                {gap.assignee &&
                  !members.data?.some(
                    (member) => member.id === gap.assignee?.id,
                  ) && (
                    <option value={gap.assignee.id} disabled>
                      {gap.assignee.name}
                    </option>
                  )}
                {members.data?.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </NativeSelect>
            </label>
            {!edit && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    begin({ type: "impact", impact: gap.impact, reason: "" })
                  }
                >
                  Change impact
                </Button>
                {closed ? (
                  <Button size="sm" onClick={() => submit({ type: "reopen" })}>
                    Reopen
                  </Button>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => begin({ type: "dismiss" })}
                    >
                      Dismiss
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => submit({ type: "resolve" })}
                    >
                      Resolve
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
          {members.error && <ErrorAlert message={members.error.message} />}
          {!edit || action?.type === "comment" ? (
            <label className="grid gap-1">
              Comment
              <Textarea
                maxLength={2000}
                value={action?.type === "comment" ? action.text : ""}
                onChange={(event) =>
                  event.target.value
                    ? setEdit({
                        version: edit?.version ?? gap.version,
                        action: { type: "comment", text: event.target.value },
                      })
                    : setEdit(undefined)
                }
              />
            </label>
          ) : action?.type === "impact" ? (
            <>
              <label className="grid gap-1">
                New impact
                <NativeSelect
                  value={action.impact}
                  onChange={(event) =>
                    setEdit({
                      ...edit,
                      action: {
                        ...action,
                        impact: event.target.value as Gap["impact"],
                      },
                    })
                  }
                >
                  {impacts.map((impact) => (
                    <option key={impact}>{impact}</option>
                  ))}
                </NativeSelect>
              </label>
              <label className="grid gap-1">
                Why this impact?
                <Input
                  maxLength={2000}
                  value={action.reason}
                  onChange={(event) =>
                    setEdit({
                      ...edit,
                      action: { ...action, reason: event.target.value },
                    })
                  }
                />
              </label>
            </>
          ) : (
            action?.type === "dismiss" && (
              <label className="grid gap-1">
                Reason for dismissal (optional)
                <Input
                  maxLength={2000}
                  value={action.reason ?? ""}
                  onChange={(event) =>
                    setEdit({
                      ...edit,
                      action: {
                        type: "dismiss",
                        ...(event.target.value.trim() && {
                          reason: event.target.value,
                        }),
                      },
                    })
                  }
                />
              </label>
            )
          )}
          {change.error && <ErrorAlert message={change.error.message} />}
          {conflict && (
            <p role="alert">
              This gap changed. Check the latest activity before saving.
            </p>
          )}
          {action && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEdit(undefined);
                  change.reset();
                }}
              >
                Cancel
              </Button>
              {conflict ? (
                <Button
                  size="sm"
                  onClick={() => begin(action)}
                  disabled={closed && action.type === "dismiss"}
                >
                  Review changes
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={
                    (action.type === "impact" && !action.reason.trim()) ||
                    (action.type === "comment" && !action.text.trim())
                  }
                  onClick={() => submit(action)}
                >
                  {action.type === "impact"
                    ? "Save impact"
                    : action.type === "dismiss"
                      ? "Confirm dismissal"
                      : "Post comment"}
                </Button>
              )}
            </div>
          )}
        </fieldset>
      )}
      {!!gap.activity.length && (
        <div className="grid gap-2 border-t pt-3">
          <h2 className="font-semibold">Activity</h2>
          <ol className="grid gap-3" aria-live="polite">
            {gap.activity.toReversed().map(({ actor, at, action }, index) => (
              <li
                key={`${at}-${gap.activity.length - index}`}
                className="motion-safe:animate-in motion-safe:fade-in"
              >
                <div className="flex flex-wrap justify-between gap-x-2">
                  <span>
                    <strong>{actor.name}</strong> {describe(action)}
                  </span>
                  <time className="text-xs text-muted-foreground" dateTime={at}>
                    {new Date(at).toLocaleString()}
                  </time>
                </div>
                {action.type === "comment" ? (
                  <p className="whitespace-pre-wrap">{action.text}</p>
                ) : (
                  "reason" in action && <p>{action.reason}</p>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
