import { useEffect, useState } from "react";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ErrorAlert, useWorkspace } from "@/lib/page-primitives";

type Props = {
  workspaceId: string;
  documents?: readonly { artifactId: string; authoritative: boolean }[];
  title?: string;
};

type Scan = concord.GetApiWorkspacesWorkspaceIdGapScansQueryResult[number];
const labels = {
  queued: "Scan queued",
  running: "Scanning",
  completed: "Scan complete",
  failed: "Scan failed",
  partial: "Partial results",
  cancelled: "Scan cancelled",
};
const coverage: Record<string, string> = {
  design_unavailable: "Designs unavailable",
  repository_unavailable: "Repositories unavailable",
  sources_unavailable: "Repositories and designs unavailable",
  incomplete_coverage: "Some published stories were unavailable.",
  source_changed: "Published context changed. Preview a new scan.",
  access_denied: "Scan access changed.",
  scan_failed: "The scan stopped before it finished.",
};
function active(scan: Scan) {
  return scan.status === "queued" || scan.status === "running";
}

function ScanHistory({
  workspaceId,
  scans,
  refresh,
}: {
  workspaceId: string;
  scans: Scan[];
  refresh: () => void;
}) {
  const cancel = concord.usePostApiWorkspacesWorkspaceIdGapScansScanIdCancel();
  const retry = concord.usePostApiWorkspacesWorkspaceIdGapScansScanIdRetry();
  const error = cancel.error ?? retry.error;
  return (
    <section className="grid gap-2 border-b pb-3">
      <h3 className="font-medium">Your scan history</h3>
      <ul className="max-h-44 divide-y overflow-y-auto">
        {scans.map((scan) => {
          const action = active(scan) ? cancel : retry;
          return (
            <li
              key={scan.id}
              className="flex items-center justify-between gap-2 py-2"
            >
              <div className="grid gap-0.5">
                <p className="font-medium">{labels[scan.status]}</p>
                <p className="text-xs text-muted-foreground">
                  {new Date(scan.createdAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}{" "}
                  · {scan.revision.slice(0, 7)}
                </p>
                {scan.storyCount !== null && (
                  <p>
                    Checked {scan.storyCount} published{" "}
                    {scan.storyCount === 1 ? "story" : "stories"}
                  </p>
                )}
                {scan.errorCode && <p>{coverage[scan.errorCode]}</p>}
              </div>
              {scan.status !== "completed" && !scan.retryId && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={cancel.isPending || retry.isPending}
                  onClick={() => {
                    cancel.reset();
                    retry.reset();
                    action.mutate(
                      { workspaceId, scanId: scan.id },
                      { onSettled: refresh },
                    );
                  }}
                >
                  {active(scan) ? "Cancel scan" : "Retry scan"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {error && <ErrorAlert message={error.message} />}
    </section>
  );
}

export function FindGaps({ workspaceId, documents, title }: Props) {
  const { data: workspace } = useWorkspace(workspaceId);
  const [open, setOpen] = useState(false);
  const initial = concord.usePostApiWorkspacesWorkspaceIdGapScansPreview();
  const enabled =
    !!workspace?.aiValidationEnabled &&
    !workspace.archivedAt &&
    workspace.actions.includes("product.use");
  const history = concord.useGetApiWorkspacesWorkspaceIdGapScans(workspaceId, {
    query: {
      enabled,
      refetchInterval: (query) =>
        query.state.data?.some(active) ? 2000 : false,
    },
  });
  const scans = history.isError ? [] : (history.data ?? []);
  if (!enabled) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next)
          initial.mutate({
            workspaceId,
            data: documents
              ? {
                  documentIds: documents
                    .filter((d) => d.authoritative)
                    .map((d) => d.artifactId),
                }
              : {},
          });
        else initial.reset();
      }}
    >
      <DialogTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            className="h-auto flex-col gap-0.5"
          />
        }
      >
        Find gaps
        <span
          role="status"
          className="text-xs text-muted-foreground empty:hidden"
        >
          {scans[0] && labels[scans[0].status]}
        </span>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Find gaps</DialogTitle>
          <DialogDescription>
            Check selected documents against published context for missing
            documents, incomplete criteria, conflicting rules and missing links.
            This scan records repository and design revisions but does not
            compare them yet.
          </DialogDescription>
        </DialogHeader>
        {history.error && <ErrorAlert message={history.error.message} />}
        {scans.length > 0 && (
          <ScanHistory
            workspaceId={workspaceId}
            scans={scans}
            refresh={history.refetch}
          />
        )}
        {initial.isPending && <p role="status">Checking sources...</p>}
        {initial.error && <ErrorAlert message={initial.error.message} />}
        {initial.data && (
          <Scope
            workspaceId={workspaceId}
            initial={initial.data}
            refresh={history.refetch}
            label={documents ? (title ?? "Current list") : undefined}
            close={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Scope({
  workspaceId,
  initial,
  label,
  close,
  refresh,
}: {
  workspaceId: string;
  initial: concord.PostApiWorkspacesWorkspaceIdGapScansPreviewMutationResult;
  label: string | undefined;
  close: () => void;
  refresh: () => void;
}) {
  const [input, setInput] = useState({
    ...(label !== undefined && { documentIds: initial.documentIds }),
    focus: "",
    repositoryIds: initial.repositories.map((r) => r.id),
    designIds: initial.designs.map((d) => d.id),
  });
  const [original] = useState(input);
  const { mutate, data, variables, error } =
    concord.usePostApiWorkspacesWorkspaceIdGapScansPreview();
  const start = concord.usePostApiWorkspacesWorkspaceIdGapScans();
  useEffect(() => {
    if (input === original) return;
    const timer = setTimeout(() => mutate({ workspaceId, data: input }), 250);
    return () => clearTimeout(timer);
  }, [input, original, mutate, workspaceId]);
  const preview =
    input === original ? initial : variables?.data === input ? data : undefined;
  if (start.isSuccess)
    return (
      <>
        <p role="status">
          You can close this window and return to Find gaps to check progress.
        </p>
        <DialogFooter>
          <Button onClick={close}>Done</Button>
        </DialogFooter>
      </>
    );
  return (
    <>
      <fieldset disabled={start.isPending} className="grid min-w-0 gap-4">
        <p className="font-medium wrap-anywhere">{label ?? "Workspace"}</p>
        <label className="grid gap-1.5">
          Focus (optional)
          <Input
            placeholder="How do customers request refunds?"
            maxLength={500}
            value={input.focus}
            onChange={(event) =>
              setInput({ ...input, focus: event.target.value })
            }
          />
        </label>
        {(["repositoryIds", "designIds"] as const).map((key) => {
          const options =
            key === "repositoryIds" ? initial.repositories : initial.designs;
          if (!options.length) return null;
          const category = key === "repositoryIds" ? "Repositories" : "Designs";
          const all = input[key].length === options.length;
          return (
            <fieldset key={key} className="grid gap-2">
              <legend className="mb-2 w-full font-medium">
                <span className="flex items-center justify-between">
                  {category}
                  {options.length > 1 && (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={`${all ? "Clear" : "Select all"} ${category.toLowerCase()}`}
                      onClick={() =>
                        setInput({
                          ...input,
                          [key]: all ? [] : options.map((option) => option.id),
                        })
                      }
                    >
                      {all ? "Clear" : "Select all"}
                    </Button>
                  )}
                </span>
              </legend>
              {options.map(({ id, name }) => (
                <label
                  key={id}
                  className="flex items-center gap-2 wrap-anywhere"
                >
                  <Checkbox
                    checked={input[key].includes(id)}
                    onCheckedChange={(checked) =>
                      setInput({
                        ...input,
                        [key]: checked
                          ? [...input[key], id]
                          : input[key].filter((value) => value !== id),
                      })
                    }
                  />
                  {name}
                </label>
              ))}
            </fieldset>
          );
        })}
        <p role="status" className="text-muted-foreground tabular-nums">
          {preview
            ? `${preview.documentCount} document${preview.documentCount === 1 ? "" : "s"}, ${preview.repositories.length} ${preview.repositories.length === 1 ? "repository" : "repositories"}, ${preview.designs.length} design${preview.designs.length === 1 ? "" : "s"}`
            : error
              ? "Preview unavailable"
              : "Updating preview..."}
        </p>
      </fieldset>
      {error && <ErrorAlert message={error.message} />}
      {start.error && <ErrorAlert message={start.error.message} />}
      <DialogFooter>
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!preview?.documentCount || start.isPending}
          onClick={() =>
            preview &&
            start.mutate(
              {
                workspaceId,
                data: { ...input, previewId: preview.previewId },
              },
              { onSuccess: refresh },
            )
          }
        >
          Start scan
        </Button>
      </DialogFooter>
    </>
  );
}
