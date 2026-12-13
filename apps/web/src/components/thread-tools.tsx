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
  const [profileId, setProfileId] = useState<string>();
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
  const { data, refetch } = query;
  useEffect(() => {
    if (!open) return;
    const stream = new EventSource(
      concord.getGetApiWorkspacesWorkspaceIdEventsUrl(workspaceId),
      { withCredentials: true },
    );
    const refresh = () => void refetch();
    stream.addEventListener("workspace.web_search_changed", refresh);
    stream.addEventListener("workspace.remote_catalog_changed", refresh);
    stream.onopen = refresh;
    return () => stream.close();
  }, [workspaceId, open, refetch]);
  const profile =
    data?.profile?.canEdit && data.profile.id === profileId
      ? data.profile
      : undefined;
  const scope = profile ?? data;
  const tools = data?.tools
    .map((tool) =>
      profile
        ? {
            ...tool,
            disabled: tool.profileDisabled,
            reason: tool.profileDisabled ? "Disabled by profile" : "Inherited",
          }
        : tool,
    )
    .filter((tool) =>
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
        setProfileId(undefined);
        change.reset();
      }}
    >
      <DialogTrigger render={<InputGroupButton type="button" size="sm" />}>
        <WrenchIcon />
        Tools
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Tools and skills</DialogTitle>
          <DialogDescription>
            {profile
              ? "Changes apply to every thread and Run that uses this profile."
              : "Changes apply to everyone in this thread. Restore a setting to inherit the profile's limits."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {data?.profile?.canEdit && (
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant={profile ? "ghost" : "secondary"}
                aria-pressed={!profile}
                onClick={() => setProfileId(undefined)}
              >
                This thread
              </Button>
              <Button
                size="sm"
                className="min-w-0"
                variant={profile ? "secondary" : "ghost"}
                aria-pressed={Boolean(profile)}
                onClick={() => setProfileId(data.profile.id)}
              >
                <span className="truncate">Profile: {data.profile.name}</span>
              </Button>
            </div>
          )}
          <Input
            aria-label="Filter tools and skills"
            placeholder="Filter tools and skills"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <div role="status" className="text-xs text-muted-foreground">
            {scope?.changedBy
              ? `Last changed by ${scope.changedBy.name}`
              : null}
            {!profile && data?.profile?.changedBy && (
              <div>Profile changed by {data.profile.changedBy.name}</div>
            )}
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
            "No matching tools or skills"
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
                    {tool.origin ?? tool.source} ·{" "}
                    <span>{tool.reason ?? "Available"}</span>
                  </div>
                </div>
                {scope?.canEdit &&
                  (profile || tool.disabled || !tool.reason) && (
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
                            version: scope.version,
                            ...(profile ? { profileId: profile.id } : {}),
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
