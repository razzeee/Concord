import { useEffect, useState } from "react";
import { useDebouncedValue } from "@tanstack/react-pacer";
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
import { useCreateStoryDraft } from "@/lib/use-create-story-draft";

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
  repository_unavailable: "The scan could not check all selected code.",
  sources_unavailable: "Some code and designs were unavailable.",
  multiple_sources_unavailable: "Delivery checks and other sources unavailable",
  delivery_unavailable: "Delivery history or acceptance evidence unavailable",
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
  const [selected, setSelected] = useState<string | null>();
  const ideas = scans.find(
    (scan) =>
      scan.id === (selected === undefined ? scans[0]?.id : selected) &&
      scan.includeIdeas &&
      scan.status === "completed",
  );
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
                {scan.comparison && (
                  <p className="text-xs text-muted-foreground">
                    {scan.comparison.baselineId
                      ? "Changes since the last matching scan"
                      : "Full scan"}
                    {" · "}
                    {scan.comparison.checked}{" "}
                    {scan.comparison.checked === 1 ? "document" : "documents"}{" "}
                    checked
                  </p>
                )}
                {scan.errorCode && <p>{coverage[scan.errorCode]}</p>}
              </div>
              {scan.status === "completed" && scan.includeIdeas && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-expanded={ideas?.id === scan.id}
                  onClick={() =>
                    setSelected(ideas?.id === scan.id ? null : scan.id)
                  }
                >
                  {ideas?.id === scan.id ? "Hide ideas" : "Show ideas"}
                </Button>
              )}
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
      {ideas && <ProductIdeas workspaceId={workspaceId} scanId={ideas.id} />}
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
            Concord suggests links when story and screen titles match Penpot
            object names. In indexed JavaScript and TypeScript, the scan
            compares static JSX control labels and duration constants with
            published text.
          </DialogDescription>
        </DialogHeader>
        {history.error && <ErrorAlert message={history.error.message} />}
        {scans.length > 0 && (
          <ScanHistory
            key={scans[0]?.id}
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
    fullScan: false,
    ...(label !== undefined && { documentIds: initial.documentIds }),
    focus: "",
    ...(initial.includeDelivery && { includeDelivery: true }),
    includeIdeas: false,
    repositoryIds: initial.repositories.map((r) => r.id),
    designIds: initial.designs.map((d) => d.id),
  });
  const [original] = useState(input);
  const { mutate, data, variables, error } =
    concord.usePostApiWorkspacesWorkspaceIdGapScansPreview();
  const start = concord.usePostApiWorkspacesWorkspaceIdGapScans();
  const [scope] = useDebouncedValue(input, { wait: 250 });
  useEffect(() => {
    if (scope !== original) mutate({ workspaceId, data: scope });
  }, [scope, original, mutate, workspaceId]);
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
        <div className="grid gap-1">
          <label className="flex items-center gap-2">
            <Checkbox
              checked={input.fullScan}
              onCheckedChange={(checked) =>
                setInput({ ...input, fullScan: checked === true })
              }
            />
            Full scan
          </label>
          <p className="text-xs text-muted-foreground">
            {input.fullScan
              ? "Check every selected document."
              : "Check changes since the last matching scan. If none matches, run a full scan."}
          </p>
        </div>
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
        {initial.includeDelivery && (
          <label className="flex items-start gap-2">
            <Checkbox
              disabled={!input.repositoryIds.length}
              checked={!!input.repositoryIds.length && !!input.includeDelivery}
              onCheckedChange={(checked) =>
                setInput({ ...input, includeDelivery: checked === true })
              }
            />
            Check merge receipts in selected repositories for stories without
            linked acceptance evidence
          </label>
        )}
        <label className="flex items-center gap-2">
          <Checkbox
            checked={input.includeIdeas}
            onCheckedChange={(includeIdeas) =>
              setInput({ ...input, includeIdeas: includeIdeas === true })
            }
          />
          Include product ideas
        </label>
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

function ProductIdeas({
  workspaceId,
  scanId,
}: {
  workspaceId: string;
  scanId: string;
}) {
  const scan = concord.useGetApiWorkspacesWorkspaceIdGapScansScanId(
    workspaceId,
    scanId,
  );
  if (scan.error) return <ErrorAlert message={scan.error.message} />;
  if (!scan.data) return <p role="status">Waiting for scan results...</p>;
  return (
    <section className="grid gap-3">
      <h3 className="font-medium">Product ideas</h3>
      <p className="text-muted-foreground" role="status">
        {!scan.data.selection?.includeIdeas || scan.data.ideasUnavailable
          ? "Product ideas are unavailable. You can still review the gaps."
          : scan.data.ideas.length
            ? "These suggestions stay in this scan and do not count as gaps."
            : "No product ideas for this scan."}
      </p>
      {scan.data.ideas.map((idea, index) => (
        <Idea key={index} workspaceId={workspaceId} idea={idea} />
      ))}
    </section>
  );
}

function Idea({
  workspaceId,
  idea,
}: {
  workspaceId: string;
  idea: concord.GetApiWorkspacesWorkspaceIdGapScansScanIdQueryResult["ideas"][number];
}) {
  const draft = useCreateStoryDraft(workspaceId, idea);
  return (
    <div className="grid gap-2 border-t pt-3 wrap-anywhere">
      <h4 className="font-medium">{idea.title}</h4>
      <p className="text-muted-foreground">Based on {idea.sourceTitle}</p>
      <p>{idea.description}</p>
      <Button
        variant="outline"
        className="justify-self-start"
        disabled={draft.isPending}
        onClick={draft.create}
      >
        Preview story
      </Button>
    </div>
  );
}
