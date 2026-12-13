import { useEffect, useState } from "react";
import { WrenchIcon } from "lucide-react";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { InputGroupButton } from "@/components/ui/input-group";

export function ThreadTools({
  workspaceId,
  threadId,
}: {
  workspaceId: string;
  threadId: string;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const query =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdTools(
      workspaceId,
      threadId,
      { query: { enabled: open } },
    );
  const change =
    concord.usePatchApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdTools({
      mutation: {
        onSettled: async () => {
          await query.refetch();
        },
      },
    });
  const { data } = query;
  const { refetch } = query;
  useEffect(() => {
    if (!open) return;
    const stream = new EventSource(
      concord.getGetApiWorkspacesWorkspaceIdEventsUrl(workspaceId),
      { withCredentials: true },
    );
    const refresh = () => void refetch();
    stream.addEventListener("workspace.web_search_changed", refresh);
    stream.onopen = refresh;
    return () => stream.close();
  }, [workspaceId, open, refetch]);
  const tools = data?.tools.filter((tool) =>
    `${tool.source} ${tool.name} ${tool.reason ?? ""}`
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setFilter("");
        change.reset();
      }}
    >
      <DialogTrigger render={<InputGroupButton type="button" size="sm" />}>
        <WrenchIcon />
        Tools
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Thread tools</DialogTitle>
          <DialogDescription>
            Changes apply to everyone in this thread. Restore a tool to use its
            inherited setting.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Input
            aria-label="Filter tools"
            placeholder="Filter tools"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <div role="status" className="text-xs text-muted-foreground">
            {data?.changedBy ? `Last changed by ${data.changedBy.name}` : null}
          </div>
          {change.isError && (
            <p role="alert">
              Could not save this change. Check the latest settings and try
              again.
            </p>
          )}
        </div>
        <div className="divide-y overflow-y-auto">
          {query.isError ? (
            <Button variant="outline" onClick={() => void query.refetch()}>
              Retry loading tools
            </Button>
          ) : query.isPending ? (
            "Loading tools…"
          ) : tools?.length === 0 ? (
            "No matching tools"
          ) : (
            tools?.map((tool) => (
              <div
                className="flex items-center justify-between gap-3 py-3"
                key={tool.name}
              >
                <div className="min-w-0">
                  <div className="font-mono text-sm wrap-anywhere">
                    {tool.name}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {tool.source} · <span>{tool.reason ?? "Available"}</span>
                  </div>
                </div>
                {data?.canEdit && (tool.disabled || !tool.reason) && (
                  <Button
                    size="sm"
                    variant={tool.disabled ? "outline" : "ghost"}
                    aria-label={`${tool.disabled ? "Restore" : "Disable"} ${tool.name}`}
                    disabled={change.isPending}
                    onClick={() =>
                      change.mutate({
                        workspaceId,
                        threadId,
                        data: {
                          name: tool.name,
                          version: data.version,
                          disabled: !tool.disabled,
                        },
                      })
                    }
                  >
                    {tool.disabled ? "Restore" : "Disable"}
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
