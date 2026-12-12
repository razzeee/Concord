import { useEffect, useRef, useState } from "react";
import { MonitorIcon, RotateCwIcon } from "lucide-react";
import {
  previewFrames,
  previewRoles,
  type PreviewStep,
  workbenchPreviewSchema,
  type WorkbenchPreview,
} from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { EvidenceControls } from "@/components/workbench-evidence";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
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

const viewports = {
  desktop: { width: 1280, height: 720 },
  narrow: { width: 390, height: 844 },
};
const errors = {
  stale: "The control changed. Choose a control from the new snapshot.",
  timeout:
    "Timed out after 5 seconds. Check the role and name, then try again.",
  unavailable: "Could not complete the step. Check the control and action.",
};

function PreviewControls({
  frame,
  send,
}: {
  frame: WorkbenchPreview;
  send: (step: PreviewStep) => void;
}) {
  const [action, setAction] = useState("click");
  const names = new Set<string>();
  const duplicates = new Set<string>();
  const controls = frame.snapshot.split("\n").flatMap((line) => {
    const match = line.match(
      /^\s*- (\w+)( ".*?")?(?: \[[^\]]+\])*? \[ref=((?:f\d+)?e\d+)\]/,
    );
    if (!match || !previewRoles.safeParse(match[1]).success) return [];
    const label = match[1] + (match[2] ?? "");
    if (names.has(label)) duplicates.add(label);
    names.add(label);
    return [{ ref: match[3], label }];
  });
  return (
    <form
      className="grid min-w-0 content-start gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const value = String(data.get("value") ?? "");
        const id = frame.id;
        if (action === "wait") {
          send({
            id,
            action,
            role: previewRoles.parse(data.get("role")),
            name: value,
          });
        } else {
          const target = {
            id,
            snapshotId: frame.snapshotId,
            ref: String(data.get("ref")),
          };
          if (action === "click") send({ ...target, action });
          else if (action === "type" || action === "select")
            send({ ...target, action, value });
        }
      }}
    >
      <div className="grid gap-1.5">
        <span className="font-medium">Accessibility snapshot</span>
        <pre
          aria-label="Accessibility snapshot"
          tabIndex={0}
          className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {frame.snapshot}
        </pre>
      </div>
      <div className="flex min-w-0 gap-2">
        <label className="grid gap-1">
          Action
          <NativeSelect
            value={action}
            onChange={(event) => setAction(event.target.value)}
          >
            <option value="click">Click</option>
            <option value="type">Type</option>
            <option value="select">Select</option>
            <option value="wait">Wait</option>
          </NativeSelect>
        </label>
        {action === "wait" ? (
          <label className="grid flex-1 gap-1">
            Role
            <NativeSelect className="w-full" name="role">
              {previewRoles.options.map((role) => (
                <option key={role}>{role}</option>
              ))}
            </NativeSelect>
          </label>
        ) : (
          <label className="grid min-w-0 flex-1 gap-1">
            Control
            <NativeSelect
              key={frame.snapshotId}
              name="ref"
              className="w-full min-w-0"
              required
              defaultValue=""
            >
              <option value="" disabled>
                Choose a control
              </option>
              {controls.map(({ ref, label }) => (
                <option value={ref} key={ref}>
                  {duplicates.has(label) ? `${label} [ref=${ref}]` : label}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
      </div>
      {action !== "click" && (
        <label className="grid gap-1">
          {action === "wait"
            ? "Accessible name"
            : action === "type"
              ? "Text to type"
              : "Option label"}
          <Input
            key={action}
            name="value"
            required={action !== "type"}
            pattern={action === "wait" ? ".*\\S.*" : undefined}
            maxLength={action === "type" ? 2000 : 256}
            autoComplete="off"
          />
        </label>
      )}
      {frame.error && (
        <p role="alert" className="text-sm text-destructive">
          {errors[frame.error]}
        </p>
      )}
      <Button type="submit">Run step</Button>
    </form>
  );
}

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
  function send(data: PreviewStep) {
    const controller = session.current;
    if (
      !frame ||
      pending ||
      !frame.remaining ||
      !controller ||
      controller.signal.aborted
    )
      return;
    setPending(true);
    void concord
      .postApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreviewStep(
        workspaceId,
        threadId,
        data,
        { signal: controller.signal },
      )
      .catch(() => controller.abort());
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
        className="max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-6xl"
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
            <fieldset
              disabled={pending || !frame.remaining}
              className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]"
            >
              <div className="grid min-w-0 content-start gap-3">
                <div className="flex flex-wrap gap-2">
                  <NativeSelect
                    aria-label="Viewport"
                    value={frame.viewport.width === 390 ? "narrow" : "desktop"}
                    onChange={(event) =>
                      send({
                        id: frame.id,
                        action: "appearance",
                        theme: frame.theme,
                        viewport:
                          event.target.value === "narrow"
                            ? viewports.narrow
                            : viewports.desktop,
                      })
                    }
                  >
                    <option value="desktop">Desktop 1280 × 720</option>
                    <option value="narrow">Narrow 390 × 844</option>
                  </NativeSelect>
                  <NativeSelect
                    aria-label="Preview theme"
                    value={frame.theme}
                    onChange={(event) =>
                      send({
                        id: frame.id,
                        action: "appearance",
                        viewport: frame.viewport,
                        theme: event.target.value === "dark" ? "dark" : "light",
                      })
                    }
                  >
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                  </NativeSelect>
                </div>
                <img
                  className="mx-auto max-h-[45dvh] max-w-full rounded-md border object-contain"
                  src={`data:image/png;base64,${frame.screenshot}`}
                  alt={frame.title || "Preview page"}
                />
              </div>
              <PreviewControls frame={frame} send={send} />
            </fieldset>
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
                onClick={() => send({ id: frame.id, action: "reload" })}
              >
                <RotateCwIcon data-icon="inline-start" />
                Reload
              </Button>
              <span role="status" className="text-xs text-muted-foreground">
                {pending ? "Running step..." : `${frame.remaining} steps left`}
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
