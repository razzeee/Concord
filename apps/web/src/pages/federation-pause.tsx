import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import { RequestErrorAlert } from "@/lib/page-primitives";

export function useFederationPause(workspaceId?: string, enabled = true) {
  const options = { gcTime: 0, retry: false, refetchInterval: 10000 };
  const workspace = werkli.useGetApiWorkspacesWorkspaceIdFederationPause(
    workspaceId ?? "",
    { query: { ...options, enabled: enabled && !!workspaceId } },
  );
  const installation = werkli.useGetApiAdminFederationPause({
    query: { ...options, enabled: enabled && !workspaceId },
  });
  return workspaceId ? workspace : installation;
}

export function FederationPause({
  workspaceId,
  query,
}: {
  workspaceId?: string;
  query: ReturnType<typeof useFederationPause>;
}) {
  const mutation = {
    gcTime: 0,
    onSettled: async () => {
      await query.refetch();
    },
  };
  const local = werkli.usePutApiWorkspacesWorkspaceIdFederationPause({
    mutation,
  });
  const global = werkli.usePutApiAdminFederationPause({ mutation });
  const change = workspaceId ? local : global;
  const status = query.data;
  if (query.error) return <RequestErrorAlert error={query.error} />;
  if (!status) return <p role="status">Checking federation status…</p>;
  const inherited = workspaceId && status.installationPaused;
  return (
    <section
      aria-label="Federation pause"
      className="my-4 grid max-w-2xl gap-2 text-sm wrap-anywhere"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="font-medium">
          <span
            key={status.version}
            className="motion-safe:animate-in motion-safe:fade-in"
          >
            {inherited
              ? "Federation is paused across this installation."
              : `${workspaceId ? "Workspace" : "Installation"} federation: ${status.paused ? "paused" : "not paused"}`}
          </span>
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={!!inherited || change.isPending}
          onClick={() => {
            const data = { previous: status.version, paused: !status.paused };
            if (workspaceId) local.mutate({ workspaceId, data });
            else global.mutate({ data });
          }}
        >
          {change.isPending
            ? "Saving…"
            : status.paused
              ? "Resume federation"
              : "Pause federation"}
        </Button>
      </div>
      <p className="text-muted-foreground">
        {status.paused
          ? "Existing posts stay public. You can still request removal. Skipped posts stay cancelled when federation resumes."
          : "Pausing stops new posts, follows and replies. It cancels queued posts and keeps existing posts public."}
      </p>
      {!inherited && status.changedBy && (
        <p>Last changed by {status.changedBy}</p>
      )}
      {change.error && <RequestErrorAlert error={change.error} />}
    </section>
  );
}
