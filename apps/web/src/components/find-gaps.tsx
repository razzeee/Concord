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

export function FindGaps({ workspaceId, documents, title }: Props) {
  const { data: workspace } = useWorkspace(workspaceId);
  const [open, setOpen] = useState(false);
  const initial = concord.usePostApiWorkspacesWorkspaceIdGapScansPreview();
  if (
    !workspace?.aiValidationEnabled ||
    workspace.archivedAt ||
    !workspace.actions.includes("product.use")
  )
    return null;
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
      <DialogTrigger render={<Button size="sm" variant="ghost" />}>
        Find gaps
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
        {initial.isPending && <p role="status">Checking sources...</p>}
        {initial.error && <ErrorAlert message={initial.error.message} />}
        {initial.data && (
          <Scope
            workspaceId={workspaceId}
            initial={initial.data}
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
}: {
  workspaceId: string;
  initial: concord.PostApiWorkspacesWorkspaceIdGapScansPreviewMutationResult;
  label: string | undefined;
  close: () => void;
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
        <p role="status">Scan queued</p>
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
            start.mutate({
              workspaceId,
              data: { ...input, previewId: preview.previewId },
            })
          }
        >
          Start scan
        </Button>
      </DialogFooter>
    </>
  );
}
