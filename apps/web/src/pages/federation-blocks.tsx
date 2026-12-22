import { useState } from "react";
import * as werkli from "@/api/generated/werkli";
import type { PutApiAdminFederationBlocksBody } from "@/api/generated/models";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RequestErrorAlert } from "@/lib/page-primitives";
import type { ApiError } from "@/lib/api-client";

type Change = PutApiAdminFederationBlocksBody;

export function FederationBlocks({ workspaceId }: { workspaceId?: string }) {
  const options = { gcTime: 0, retry: false, refetchInterval: 10000 };
  const workspace = werkli.useGetApiWorkspacesWorkspaceIdFederationBlocks(
    workspaceId ?? "",
    {
      query: { ...options, enabled: !!workspaceId },
    },
  );
  const installation = werkli.useGetApiAdminFederationBlocks({
    query: { ...options, enabled: !workspaceId },
  });
  const query = workspaceId ? workspace : installation;
  const mutation = {
    gcTime: 0,
    onError: (error: ApiError) => {
      if (error.status === 409 && undo) {
        setUndo(null);
        setReason("");
      }
    },
    onSettled: async () => {
      await query.refetch();
    },
  };
  const local = werkli.usePutApiWorkspacesWorkspaceIdFederationBlocks({
    mutation,
  });
  const global = werkli.usePutApiAdminFederationBlocks({ mutation });
  const change = workspaceId ? local : global;
  const scope = workspaceId ? "workspace" : "installation";
  const [kind, setKind] = useState<Change["kind"]>("actor");
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [undo, setUndo] = useState<Omit<Change, "reason"> | null>(null);
  const status = query.data;
  if (query.error) return <RequestErrorAlert error={query.error} />;
  if (!status) return <p role="status">Loading blocks…</p>;
  function reset() {
    setUndo(null);
    setTarget("");
    setReason("");
    change.reset();
  }
  return (
    <section
      className="grid min-w-0 gap-4 text-sm wrap-anywhere"
      aria-label={workspaceId ? "Workspace blocks" : "Installation blocks"}
    >
      {status.active.length === 0 ? (
        <p>No active blocks.</p>
      ) : (
        <ul className="divide-y">
          {status.active.map((block) => (
            <li
              key={`${block.scope}:${block.target}`}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <span>
                {block.scope === "workspace" ? "Workspace" : "Installation"}:{" "}
                {block.target}
              </span>
              {block.scope === scope && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={change.isPending}
                  onClick={() => {
                    reset();
                    setUndo({
                      kind: block.kind,
                      target: block.target,
                      previous: status.version,
                      blocked: false,
                    });
                  }}
                >
                  Unblock
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (change.isPending) return;
          const data = {
            ...(undo ?? {
              kind,
              target,
              previous: status.version,
              blocked: true,
            }),
            reason,
          };
          const onSuccess = () => {
            setUndo(null);
            setReason("");
            setTarget("");
          };
          if (workspaceId) local.mutate({ workspaceId, data }, { onSuccess });
          else global.mutate({ data }, { onSuccess });
        }}
      >
        <fieldset className="grid min-w-0 gap-3" disabled={change.isPending}>
          {undo ? (
            <p>
              Unblock {undo.target}{" "}
              {workspaceId ? "in this workspace" : "across this installation"}?
              Other blocks still apply.
            </p>
          ) : (
            <>
              <div className="flex gap-4">
                {(["actor", "domain"] as const).map((value) => (
                  <label key={value} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="kind"
                      checked={kind === value}
                      onChange={() => {
                        reset();
                        setKind(value);
                      }}
                    />
                    {value === "actor" ? "Actor" : "Domain"}
                  </label>
                ))}
              </div>
              <label className="grid gap-1">
                {kind === "actor" ? "Actor URL" : "Domain name"}
                <Input
                  type={kind === "actor" ? "url" : "text"}
                  required
                  maxLength={2048}
                  value={target}
                  autoCapitalize="none"
                  placeholder={
                    kind === "actor"
                      ? "https://example.org/users/ada"
                      : "example.org"
                  }
                  onChange={(event) => setTarget(event.target.value)}
                />
              </label>
            </>
          )}
          <label className="grid gap-1">
            Reason
            <Input
              required
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={!reason.trim() || (!undo && !target.trim())}
            >
              {change.isPending
                ? "Saving…"
                : undo
                  ? "Confirm unblock"
                  : `Block ${kind}`}
            </Button>
            {undo && (
              <Button variant="outline" type="button" onClick={reset}>
                Cancel
              </Button>
            )}
          </div>
        </fieldset>
        {change.error && <RequestErrorAlert error={change.error} />}
        {change.isSuccess && <p role="status">Blocks updated.</p>}
      </form>
      {status.history.length > 0 && (
        <details>
          <summary className="cursor-pointer">Recent changes</summary>
          <ol className="divide-y">
            {status.history.map((item, index) => (
              <li key={`${item.at}:${index}`} className="py-2">
                <p>
                  {item.name ?? item.actorId ?? "Deleted account"}{" "}
                  {item.blocked ? "blocked" : "unblocked"} {item.target}
                </p>
                <p>{item.reason}</p>
                <time
                  dateTime={item.at}
                  className="text-xs text-muted-foreground"
                >
                  {new Date(item.at).toLocaleString()}
                </time>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
