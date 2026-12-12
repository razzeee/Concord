import { useEffect, useRef, useState } from "react";
import { MonitorIcon, RotateCwIcon } from "lucide-react";
import {
  previewFrames,
  workbenchPreviewSchema,
  type WorkbenchPreview,
} from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { EvidenceControls } from "@/components/workbench-evidence";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function PreviewDialog({
  workspaceId,
  threadId,
}: {
  workspaceId: string;
  threadId: string;
}) {
  const session = useRef<AbortController | null>(null);
  const [frame, setFrame] = useState<WorkbenchPreview>();
  const [notice, setNotice] = useState<string>();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const close = () => session.current?.abort();
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, []);
  async function start() {
    session.current?.abort();
    const controller = new AbortController();
    session.current = controller;
    setFrame(undefined);
    setPending(false);
    setNotice(undefined);
    let expiry: number | undefined;
    try {
      const response =
        await concord.postApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreview(
          workspaceId,
          threadId,
          { signal: controller.signal },
        );
      for await (const line of previewFrames(response)) {
        if (controller.signal.aborted) return;
        const next = workbenchPreviewSchema.parse(line);
        expiry ??= window.setTimeout(
          () => controller.abort(),
          Date.parse(next.expiresAt) - Date.now(),
        );
        setFrame(next);
        setPending(false);
      }
    } catch {
      controller.abort();
    } finally {
      window.clearTimeout(expiry);
      if (session.current === controller) {
        setFrame(undefined);
        setNotice(
          expiry
            ? "Preview closed. Open a new preview to see the latest changes."
            : "Could not open the preview. Check the preview files and runner, then try again.",
        );
      }
    }
  }
  const step =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreviewStep();
  function reload() {
    if (!frame) return;
    const controller = session.current;
    setPending(true);
    step.mutate(
      { workspaceId, threadId, data: { id: frame.id, action: "reload" } },
      { onError: () => controller?.abort() },
    );
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) void start();
        else session.current?.abort();
      }}
    >
      <DialogTrigger
        render={
          <Button size="sm" variant="ghost" className="h-7 px-2.5 text-xs" />
        }
        aria-label="Open preview"
      >
        <MonitorIcon data-icon="inline-start" />
        Preview
      </DialogTrigger>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>Exploratory preview</DialogTitle>
          <DialogDescription>
            This browser uses a disposable account. Exploring does not create a
            Browser check.
          </DialogDescription>
        </DialogHeader>
        {frame ? (
          <>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
              <span>
                Capture{" "}
                <code title={frame.capture}>{frame.capture.slice(0, 12)}</code>
              </span>
              <span>
                Revision{" "}
                <code title={frame.revision}>
                  {frame.revision.slice(0, 12)}
                </code>
              </span>
              <span>
                Expires{" "}
                <time dateTime={frame.expiresAt}>
                  {new Date(frame.expiresAt).toLocaleTimeString()}
                </time>
              </span>
            </div>
            <img
              className="w-full rounded-md border"
              src={`data:image/png;base64,${frame.screenshot}`}
              alt={frame.title || "Preview page"}
            />
            <EvidenceControls
              key={frame.id}
              workspaceId={workspaceId}
              threadId={threadId}
              id={frame.id}
              pending={pending}
            />
          </>
        ) : (
          <p role="status">{notice ?? "Opening an isolated browser..."}</p>
        )}
        <DialogFooter>
          {frame ? (
            <div className="flex items-center justify-between gap-3 sm:me-auto">
              <Button
                variant="outline"
                disabled={pending || !frame.remaining}
                onClick={reload}
              >
                <RotateCwIcon data-icon="inline-start" />
                {pending ? "Reloading..." : "Reload"}
              </Button>
              <span className="text-xs text-muted-foreground">
                {frame.remaining} steps left
              </span>
            </div>
          ) : (
            notice && <Button onClick={start}>Open new preview</Button>
          )}
          <DialogClose render={<Button variant="outline" />}>
            Close preview
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
