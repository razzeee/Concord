import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CameraIcon, ImagesIcon, VideoIcon } from "lucide-react";
import {
  recordingLimits,
  type PreviewEvidenceRequest,
} from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

type Thread = { workspaceId: string; threadId: string };

export function EvidenceControls({
  workspaceId,
  threadId,
  id,
  pending,
}: Thread & { id: string; pending: boolean }) {
  const client = useQueryClient();
  const action =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreviewEvidence();
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!recording) return;
    const timer = window.setTimeout(
      () => setNotice("Recording stopped. Share or discard the steps."),
      recordingLimits.durationMs,
    );
    return () => window.clearTimeout(timer);
  }, [recording]);
  function run(command: PreviewEvidenceRequest["action"]) {
    action.mutate(
      { workspaceId, threadId, data: { id, action: command } },
      {
        onSuccess() {
          setRecording(command === "start");
          if (command === "start")
            return setNotice(
              "Recording preview steps for up to 15 seconds or 12 MiB.",
            );
          if (command === "discard") return setNotice("Recording discarded.");
          setNotice(
            command === "finish"
              ? "Recording shared with the thread."
              : "Screenshot shared with the thread.",
          );
          void client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreviewEvidenceQueryKey(
                workspaceId,
                threadId,
              ),
          });
        },
        onError() {
          if (command === "finish") setRecording(false);
          setNotice(
            command === "finish"
              ? "Could not share. Record at least one step and try again."
              : "Could not update exploratory evidence. Try again.",
          );
        },
      },
    );
  }
  const disabled = pending || action.isPending;
  return (
    <section className="flex flex-wrap items-center gap-2 text-xs">
      <span className="font-medium">Exploratory evidence</span>
      {recording ? (
        <>
          <Button size="sm" disabled={disabled} onClick={() => run("finish")}>
            Share recording
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={action.isPending}
            onClick={() => run("discard")}
          >
            Discard
          </Button>
        </>
      ) : (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => run("screenshot")}
          >
            <CameraIcon data-icon="inline-start" />
            Share screenshot
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => run("start")}
          >
            <VideoIcon data-icon="inline-start" />
            Record steps
          </Button>
        </>
      )}
      <span role="status" className="text-muted-foreground">
        {notice}
      </span>
    </section>
  );
}

function Playback({ workspaceId, threadId, id }: Thread & { id: string }) {
  const frames =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreviewEvidenceEvidenceId(
      workspaceId,
      threadId,
      id,
      { query: { gcTime: 0, retry: false } },
    );
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const frame = frames.data?.[index];
  const next = frames.data?.[index + 1];
  useEffect(() => {
    if (!playing || !frame || !next) return;
    const timer = window.setTimeout(
      () => setIndex(index + 1),
      next.offsetMs - frame.offsetMs,
    );
    return () => window.clearTimeout(timer);
  }, [playing, frame, next, index]);
  if (frames.isError)
    return <p role="alert">Could not open this exploratory evidence.</p>;
  if (!frame || !frames.data)
    return <p role="status">Loading exploratory evidence...</p>;
  return (
    <>
      <img
        className="max-h-[50dvh] w-full rounded-md border object-contain"
        src={`data:image/png;base64,${frame.screenshot}`}
        alt="Exploratory evidence"
      />
      {frames.data.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              if (!next) setIndex(0);
              setPlaying(!next || !playing);
            }}
          >
            {!next ? "Replay" : playing ? "Pause" : "Play"}
          </Button>
          <input
            type="range"
            className="min-w-0 flex-1"
            aria-label="Recording step"
            min={0}
            max={frames.data.length - 1}
            value={index}
            onChange={(event) => {
              setPlaying(false);
              setIndex(event.target.valueAsNumber);
            }}
          />
          <span>
            Step {index + 1} of {frames.data.length}
          </span>
          <span>
            {frame.viewport.width} × {frame.viewport.height}, {frame.theme}
          </span>
        </div>
      )}
    </>
  );
}

function History({ workspaceId, threadId }: Thread) {
  const list =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreviewEvidence(
      workspaceId,
      threadId,
      { query: { gcTime: 0, retry: false } },
    );
  const [selected, setSelected] = useState<string>();
  if (list.isError)
    return <p role="alert">Could not load exploratory evidence.</p>;
  if (!list.data) return <p role="status">Loading exploratory evidence...</p>;
  if (!list.data.length)
    return (
      <p>No one has shared a screenshot or recording in this thread yet.</p>
    );
  return (
    <>
      <div className="grid max-h-52 gap-1 overflow-y-auto sm:grid-cols-2">
        {list.data.map((item) => (
          <button
            type="button"
            className="rounded-md border p-3 text-start text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:bg-muted"
            key={item.id}
            aria-pressed={selected === item.id}
            onClick={() => setSelected(item.id)}
          >
            <span className="block font-medium wrap-anywhere">
              {item.kind === "screenshot" ? "Screenshot" : "Recording"} by{" "}
              {item.author}
            </span>
            <span className="block text-muted-foreground">
              {new Date(item.createdAt).toLocaleString()} ·{" "}
              {item.viewport.width} × {item.viewport.height}, {item.theme}
            </span>
            <span className="block">
              Capture{" "}
              <code title={item.capture}>{item.capture.slice(0, 12)}</code>{" "}
              Revision{" "}
              <code title={item.revision}>{item.revision.slice(0, 12)}</code>
            </span>
          </button>
        ))}
      </div>
      {selected && (
        <Playback
          key={selected}
          id={selected}
          workspaceId={workspaceId}
          threadId={threadId}
        />
      )}
    </>
  );
}

export function EvidenceDialog({
  open,
  onOpenChange,
  showTrigger,
  finalFocus,
  ...thread
}: Thread & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showTrigger: boolean;
  finalFocus: () => HTMLElement | null;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {showTrigger && (
        <DialogTrigger
          render={<Button ref={triggerRef} size="compact" variant="ghost" />}
          aria-label="Exploratory evidence"
        >
          <ImagesIcon data-icon="inline-start" />
          Evidence
        </DialogTrigger>
      )}
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto overscroll-contain sm:max-w-4xl"
        finalFocus={() => finalFocus() ?? triggerRef.current}
      >
        <DialogHeader>
          <DialogTitle>Exploratory evidence</DialogTitle>
          <DialogDescription>
            These screenshots and recordings do not count as Browser checks.
          </DialogDescription>
        </DialogHeader>
        <History {...thread} />
      </DialogContent>
    </Dialog>
  );
}
