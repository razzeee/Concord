import { useState } from "react";
import * as concord from "@/api/generated/concord";
import { ApiError } from "@/lib/api-client";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { SelectedDraft, useSaveGapDraft } from "./gap-remedies";
import { useRefreshGaps } from "./gap-triage";
import { Textarea } from "./ui/textarea";

type Gap = concord.GetApiWorkspacesWorkspaceIdGapsQueryResult["items"][number];
export type SelectedGap = Pick<Gap, "id" | "version"> & { requestId: string };
type Draft = concord.PostApiWorkspacesWorkspaceIdDraftsMutationBody;
type Action = "Preview drafts" | "Dismiss" | "Resolve";

function failure(error: unknown) {
  if (error instanceof ApiError) {
    if ([401, 403, 404].includes(error.status))
      return { skipped: "Access is no longer available." };
    if (error.status === 409)
      return { skipped: "The gap or document changed." };
    if (error.status === 400 || error.status === 422)
      return { skipped: "Check the proposal or decision and try again." };
  }
  return "failed" as const;
}

export function GapSelection({
  workspaceId,
  selection,
  items,
  clear,
}: {
  workspaceId: string;
  selection: SelectedGap[];
  items: Gap[];
  clear: () => void;
}) {
  const [action, setAction] = useState<Action>();
  const [reason, setReason] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft | undefined>>({});
  const [results, setResults] = useState<
    Record<string, "saved" | "failed" | { skipped: string }>
  >({});
  const [busy, setBusy] = useState(false);
  const save = useSaveGapDraft(workspaceId);
  const refresh = useRefreshGaps(workspaceId);
  const change = concord.usePostApiWorkspacesWorkspaceIdGapsGapIdActions();
  const preview = action === "Preview drafts";
  const rows = selection.map(({ id, version, requestId }) => {
    const gap = items.find((item) => item.id === id);
    const result = results[id];
    const skip =
      typeof result === "object"
        ? result.skipped
        : !gap
          ? "Access is no longer available."
          : gap.version !== version
            ? "The gap changed. Select it again to review."
            : undefined;
    return { id, version, gap, requestId, skip, result };
  });
  const pending = rows.filter(
    ({ id, skip, result }) =>
      !skip && (!preview || drafts[id]) && (!result || result === "failed"),
  );
  const finished = Object.keys(results).length > 0;
  const success = preview
    ? "Draft saved"
    : action === "Dismiss"
      ? "Dismissed"
      : "Resolved";
  async function submit() {
    setBusy(true);
    for (const { id, version } of pending) {
      let result: (typeof results)[string] = "saved";
      try {
        if (preview) await save.mutateAsync({ workspaceId, data: drafts[id]! });
        else
          await change.mutateAsync({
            workspaceId,
            gapId: id,
            data: {
              version,
              action:
                action === "Dismiss"
                  ? {
                      type: "dismiss",
                      ...(reason.trim() && { reason: reason.trim() }),
                    }
                  : { type: "resolve" },
            },
          });
      } catch (error) {
        result = failure(error);
      }
      setResults((current) => ({ ...current, [id]: result }));
    }
    await refresh();
    setBusy(false);
  }
  function close() {
    if (busy) return;
    if (finished) clear();
    else {
      setAction(undefined);
      setDrafts({});
      setReason("");
    }
  }
  return (
    <div className="fixed inset-x-0 bottom-4 z-10 mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center justify-center gap-2 rounded-xl border bg-popover p-3 text-sm shadow-lg">
      <span className="me-auto">{selection.length} selected</span>
      {(["Preview drafts", "Dismiss", "Resolve"] as const).map((name) => (
        <Button
          key={name}
          size="sm"
          variant={name === "Preview drafts" ? "default" : "outline"}
          onClick={() => setAction(name)}
        >
          {name}
        </Button>
      ))}
      <Button size="sm" variant="ghost" onClick={clear}>
        Clear selection
      </Button>
      <Dialog
        open={!!action}
        onOpenChange={(value) => {
          if (!value) close();
        }}
      >
        <DialogContent
          showCloseButton={!busy}
          className="max-h-[90dvh] min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg"
        >
          <DialogHeader>
            <DialogTitle>
              {preview ? action : `${action} selected gaps`}
            </DialogTitle>
          </DialogHeader>
          <div className="grid min-w-0 gap-4 overflow-y-auto p-1">
            {action === "Dismiss" && (
              <label className="grid gap-2 text-sm">
                Reason for dismissal (optional)
                <Textarea
                  maxLength={2000}
                  disabled={busy || finished}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
            )}
            {rows.map(({ id, gap, requestId, skip, result }, i) => (
              <section
                key={id}
                className="grid min-w-0 gap-3 border-t pt-4 text-sm wrap-anywhere"
              >
                <h3 className="font-semibold">
                  {i + 1}. {gap && !skip ? gap.evidence.title : "Gap"}
                </h3>
                {result || skip || !gap ? (
                  <p role="status">
                    {result === "saved"
                      ? success
                      : skip
                        ? `Skipped: ${skip}`
                        : "Could not confirm the change. Retry this action."}
                  </p>
                ) : busy || finished ? (
                  <p>{preview && !drafts[id] ? "Not included" : "Pending"}</p>
                ) : preview ? (
                  <SelectedDraft
                    workspaceId={workspaceId}
                    gap={gap}
                    requestId={requestId}
                    included={!!drafts[id]}
                    include={(draft) =>
                      setDrafts((current) => ({ ...current, [id]: draft }))
                    }
                  />
                ) : (
                  <p>{gap.reason}</p>
                )}
              </section>
            ))}
          </div>
          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            <Button variant="outline" disabled={busy} onClick={close}>
              {finished ? "Done" : "Cancel"}
            </Button>
            {(!finished || pending.length > 0) && (
              <Button disabled={busy || !pending.length} onClick={submit}>
                {busy
                  ? "Saving..."
                  : finished
                    ? "Retry failed"
                    : `${preview ? "Save" : action} ${pending.length} ${preview ? "draft" : "gap"}${pending.length === 1 ? "" : "s"}`}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
