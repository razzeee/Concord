import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { RemoteConnection } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { RelativeTime } from "@/components/relative-time";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";

export function RemoteCatalog({ workspaceId }: { workspaceId: string }) {
  const client = useQueryClient();
  const { data, refetch, error } =
    concord.useGetApiWorkspacesWorkspaceIdRemoteConnections(workspaceId);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const stream = new EventSource(
      concord.getGetApiWorkspacesWorkspaceIdEventsUrl(workspaceId),
      { withCredentials: true },
    );
    const refresh = () => void refetch();
    stream.addEventListener("workspace.remote_catalog_changed", refresh);
    const refreshSearch = () =>
      void client.invalidateQueries({
        queryKey:
          concord.getGetApiWorkspacesWorkspaceIdWebSearchQueryKey(workspaceId),
      });
    stream.addEventListener("workspace.web_search_changed", refreshSearch);
    stream.onopen = () => {
      refresh();
      refreshSearch();
    };
    return () => stream.close();
  }, [workspaceId, refetch, client]);
  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-col items-start gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = new FormData(form);
          const credential = String(fields.get("credential") ?? "");
          setSaving(true);
          try {
            await concord.postApiWorkspacesWorkspaceIdRemoteConnections(
              workspaceId,
              {
                endpoint: String(fields.get("endpoint")),
                ...(credential ? { credential } : {}),
              },
            );
            form.reset();
            await refetch();
            toast({ title: "Connection added" });
          } catch {
            toast({
              title:
                "Could not add the connection. Check the endpoint and token.",
            });
          } finally {
            setSaving(false);
          }
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="remote-endpoint">HTTPS endpoint</FieldLabel>
            <Input
              id="remote-endpoint"
              name="endpoint"
              type="url"
              pattern="https://.+"
              required
              placeholder="https://docs.example.com/mcp"
              autoComplete="off"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="remote-credential">
              Read-only bearer token
            </FieldLabel>
            <Input
              id="remote-credential"
              name="credential"
              type="password"
              autoComplete="new-password"
              placeholder="Leave blank for public access"
            />
          </Field>
        </FieldGroup>
        <Button type="submit" disabled={saving}>
          Add connection
        </Button>
      </form>
      {error ? (
        <p role="alert">Could not load connections. Refresh to try again.</p>
      ) : (
        data?.map((row) => (
          <Connection
            key={`${row.id}:${row.version}`}
            workspaceId={workspaceId}
            row={row}
            refresh={refetch}
          />
        ))
      )}
    </div>
  );
}

function Connection({
  workspaceId,
  row,
  refresh,
}: {
  workspaceId: string;
  row: RemoteConnection;
  refresh: () => Promise<unknown>;
}) {
  const { id, version, operations, credentialRef } = row;
  const approved = operations.filter((op) => op.approved);
  const enabled = row.status === "enabled";
  const repositories =
    concord.useGetApiWorkspacesWorkspaceIdRepositories(workspaceId);
  const profiles = concord.useGetApiWorkspacesWorkspaceIdAgents(workspaceId, {
    query: { enabled: approved.length > 0 },
  });
  const [profileIds, setProfiles] = useState(row.profileIds);
  const [repositoryIds, setRepositories] = useState(row.repositoryIds);
  const [selected, setSelected] = useState(() =>
    approved.map((op) => op.identity),
  );
  const [confirmed, setConfirmed] = useState(false);
  const [rotating, setRotating] = useState(false);
  const update =
    concord.usePatchApiWorkspacesWorkspaceIdRemoteConnectionsConnectionId({
      mutation: {
        onSuccess: (_, variables) => {
          if (variables.data.action === "review")
            toast({ title: "Review saved" });
          if (variables.data.action === "remove")
            toast({ title: "Connection removed" });
        },
        onError: (error) => toast({ title: error.message }),
        onSettled: async () => {
          await refresh();
        },
      },
    });
  const busy = rotating || update.isPending;
  async function rotate(credential: string | null) {
    setRotating(true);
    try {
      await concord.patchApiWorkspacesWorkspaceIdRemoteConnectionsConnectionId(
        workspaceId,
        id,
        { action: "rotate", version, credential },
      );
      toast({ title: "Access changed. Test the connection again." });
    } catch {
      toast({ title: "Could not change access. Check the latest settings." });
    } finally {
      await refresh();
      setRotating(false);
    }
  }
  return (
    <article className="flex min-w-0 flex-col gap-4 rounded-lg border bg-card p-5 text-sm wrap-anywhere">
      <header className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">{row.origin}</h3>
          <Badge variant="secondary">
            {row.status === "enabled" ? "Enabled" : "Disabled"}
          </Badge>
          {row.status !== "disabled" && row.status !== "enabled" && (
            <Badge variant="outline">
              {
                {
                  unreachable: "Unreachable",
                  unauthenticated: "Unauthenticated",
                  changed: "Catalog changed",
                }[row.status]
              }
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>
            Last check:{" "}
            {row.checkedAt ? <RelativeTime iso={row.checkedAt} /> : "Never"}
          </span>
          <span>{approved.length} approved</span>
          <span>
            Profiles:{" "}
            {profiles.data
              ?.filter((p) => row.affectedProfiles.includes(p.id))
              .map((p) => p.name)
              .join(", ") || "None"}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {credentialRef ? (
            <>
              Token {credentialRef} · Updated{" "}
              {row.rotatedAt && <RelativeTime iso={row.rotatedAt} />}
            </>
          ) : (
            "Public access"
          )}
        </p>
      </header>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          size="sm"
          variant="outline"
          onClick={() =>
            update.mutate({
              workspaceId,
              connectionId: id,
              data: { action: "test", version },
            })
          }
        >
          {enabled ? "Disable and test" : "Test connection"}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() =>
            update.mutate({
              workspaceId,
              connectionId: id,
              data: { action: "remove", version },
            })
          }
        >
          Remove connection
        </Button>
      </div>
      <details>
        <summary className="cursor-pointer">Change access</summary>
        <form
          className="mt-3 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const token = String(
              new FormData(event.currentTarget).get("token"),
            );
            event.currentTarget.reset();
            void rotate(token);
          }}
        >
          <Field>
            <FieldLabel htmlFor={`token-${id}`}>New read-only token</FieldLabel>
            <Input
              id={`token-${id}`}
              name="token"
              required
              type="password"
              autoComplete="new-password"
            />
          </Field>
          <p className="text-xs text-muted-foreground">
            Changing access clears the catalog and its approvals.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy} size="sm">
              Save token
            </Button>
            {credentialRef && (
              <Button
                type="button"
                disabled={busy}
                size="sm"
                variant="outline"
                onClick={() => void rotate(null)}
              >
                Use public access
              </Button>
            )}
          </div>
        </form>
      </details>
      {row.status === "unreachable" ? (
        <p role="status">
          Concord could not reach the server or verify its catalog. Check the
          endpoint and try again.
        </p>
      ) : row.status === "unauthenticated" ? (
        <p role="status">
          The server denied access. Check the token and try again.
        </p>
      ) : row.checkedAt && !operations.length ? (
        <p role="status">The server listed no operations.</p>
      ) : null}
      {operations.length > 0 && (
        <>
          <p className="text-xs text-muted-foreground">
            The server supplied these descriptions and contracts. Verify each
            operation with the service owner before approving it.
          </p>
          {operations.map((op) => (
            <div
              key={op.identity}
              className="flex flex-col gap-2 border-t pt-3"
            >
              <Field orientation="horizontal">
                <Checkbox
                  id={op.identity}
                  checked={selected.includes(op.identity)}
                  disabled={busy || enabled}
                  onCheckedChange={(checked) => {
                    setConfirmed(false);
                    setSelected((prev) =>
                      checked
                        ? [...prev, op.identity]
                        : prev.filter((item) => item !== op.identity),
                    );
                  }}
                />
                <FieldLabel htmlFor={op.identity}>{op.name}</FieldLabel>
                {op.approved && <Badge variant="outline">Approved</Badge>}
              </Field>
              <p
                className="whitespace-pre-wrap text-muted-foreground"
                dir="auto"
              >
                {op.description || "No description"}
              </p>
              <details>
                <summary className="cursor-pointer">View contracts</summary>
                <pre className="mt-2 max-h-64 overflow-auto rounded bg-muted p-3 text-xs whitespace-pre-wrap">
                  {JSON.stringify(
                    { input: op.inputSchema, output: op.outputSchema ?? null },
                    null,
                    2,
                  )}
                </pre>
              </details>
            </div>
          ))}
          {!enabled && (
            <>
              <Field orientation="horizontal">
                <Checkbox
                  id={`confirm-${id}`}
                  checked={confirmed}
                  disabled={busy}
                  onCheckedChange={(value) => setConfirmed(Boolean(value))}
                />
                <FieldLabel htmlFor={`confirm-${id}`}>
                  {credentialRef
                    ? "I verified that the token and selected operations only allow reads."
                    : "I verified that the selected operations are public and only read data."}
                </FieldLabel>
              </Field>
              <Button
                className="self-start"
                disabled={busy || !confirmed}
                onClick={() =>
                  update.mutate({
                    workspaceId,
                    connectionId: id,
                    data: {
                      action: "review",
                      version,
                      access: credentialRef ? "read-only" : "public",
                      operations: selected,
                      confirmReadOnly: true,
                    },
                  })
                }
              >
                Save review
              </Button>
            </>
          )}
          {approved.length > 0 && (row.status === "disabled" || enabled) && (
            <div className="flex flex-col gap-3 border-t pt-3">
              <p className="font-medium">Access to approved reads</p>
              {[
                {
                  title: "Application repositories",
                  items: repositories.data
                    ?.filter((repo) => repo.kind !== "context")
                    .map((repo) => ({ id: repo.id, name: repo.url })),
                  ids: repositoryIds,
                  set: setRepositories,
                },
                {
                  title: "Workspace profiles",
                  items: profiles.data?.filter(
                    (profile) =>
                      profile.enabled && profile.scope === "workspace_bot",
                  ),
                  ids: profileIds,
                  set: setProfiles,
                },
              ].map(({ title, items, ids, set }) => (
                <fieldset key={title} className="space-y-2">
                  <legend className="text-xs text-muted-foreground">
                    {title}
                  </legend>
                  {items?.length ? (
                    items.map((item) => (
                      <Field key={item.id} orientation="horizontal">
                        <Checkbox
                          id={`${id}-${title.split(" ")[0]}-${item.id}`}
                          checked={ids.includes(item.id)}
                          disabled={enabled || busy}
                          onCheckedChange={(value) =>
                            set(
                              value
                                ? [...ids, item.id]
                                : ids.filter((key) => key !== item.id),
                            )
                          }
                        />
                        <FieldLabel
                          htmlFor={`${id}-${title.split(" ")[0]}-${item.id}`}
                        >
                          {item.name}
                        </FieldLabel>
                      </Field>
                    ))
                  ) : (
                    <p>None available</p>
                  )}
                </fieldset>
              ))}
              <p className="text-xs text-muted-foreground">
                Disabling stops new requests and hides pending results. It
                cannot retract data already sent.
              </p>
              <Button
                className="self-start"
                disabled={
                  busy ||
                  (!enabled &&
                    (!profileIds.length ||
                      !repositoryIds.length ||
                      confirmed ||
                      selected.length !== approved.length ||
                      approved.some((op) => !selected.includes(op.identity))))
                }
                onClick={() =>
                  update.mutate({
                    workspaceId,
                    connectionId: id,
                    data: enabled
                      ? { action: "disable", version }
                      : {
                          action: "enable",
                          version,
                          profileIds,
                          repositoryIds,
                        },
                  })
                }
              >
                {enabled ? "Disable connection" : "Enable connection"}
              </Button>
            </div>
          )}
        </>
      )}
    </article>
  );
}
