import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  XIcon,
} from "lucide-react";
import {
  workbenchClientTransport,
  type WorkspaceAccessToken,
  type WorkspaceAccessTokenScope,
} from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast";
import { RequestErrorAlert } from "@/lib/page-primitives";
import platforms from "@/acp-platforms.json";

const downloads = import.meta.glob<string>("../downloads/concord-acp-*.zip", {
  eager: true,
  import: "default",
  query: "?url",
});

const SCOPE_OPTIONS: Array<{
  id: WorkspaceAccessTokenScope;
  description: string;
}> = [
  {
    id: "workbench:read",
    description:
      "List Workbench threads, read history, inspect skills, and subscribe to live updates.",
  },
  {
    id: "workbench:write",
    description:
      "Create idle threads, send prompts, answer parked questions, and cancel runs.",
  },
  {
    id: "workbench:approve",
    description:
      "Approve or deny sandboxed command requests from external ACP clients.",
  },
  {
    id: "workbench:milestones",
    description:
      "Subscribe to thread and Run status changes without conversation history. This scope replaces all other scopes.",
  },
];

type ExpiryPreset = "none" | "7d" | "30d" | "90d" | "custom";

function resolveExpiresAt(
  preset: ExpiryPreset,
  customDate: string,
): string | null {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  if (preset === "7d") return new Date(now + 7 * dayMs).toISOString();
  if (preset === "30d") return new Date(now + 30 * dayMs).toISOString();
  if (preset === "90d") return new Date(now + 90 * dayMs).toISOString();
  if (preset === "custom" && customDate) {
    const parsed = new Date(`${customDate}T23:59:59.000Z`);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

function tokenStatus(
  token: WorkspaceAccessToken,
): "active" | "expired" | "revoked" {
  if (token.revokedAt) return "revoked";
  if (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now()) {
    return "expired";
  }
  return "active";
}

function CopyButton({
  value,
  label,
  text = "Copy",
}: {
  value: string;
  label: string;
  text?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast({ title: `Copied ${label}` });
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast({ title: `Could not copy ${label}` });
    }
  };

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label={!copied && text === "Copy" ? `Copy ${label}` : undefined}
      onClick={() => void handleCopy()}
      className="shrink-0"
    >
      {copied ? (
        <CheckIcon className="size-3.5" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
      {copied ? "Copied" : text}
    </Button>
  );
}

export function WorkspaceAccessTokensSection({
  workspaceId,
  canManageMembers,
  isArchived,
}: {
  workspaceId: string;
  canManageMembers: boolean;
  isArchived: boolean;
}) {
  const client = useQueryClient();
  const session = concord.useGetApiSession();
  const canMutateTokens =
    !isArchived && !!session.data && !session.data.impersonation;
  const tokensKey =
    concord.getGetApiWorkspacesWorkspaceIdAccessTokensQueryKey(workspaceId);

  const tokensQuery = concord.useGetApiWorkspacesWorkspaceIdAccessTokens(
    workspaceId,
    {
      query: {
        retry: false,
      },
    },
  );

  const [label, setLabel] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<
    WorkspaceAccessTokenScope[]
  >(["workbench:read"]);
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>("none");
  const [customExpiryDate, setCustomExpiryDate] = useState("");
  const [newToken, setNewToken] = useState<{
    secret: string;
    milestones: boolean;
  } | null>(null);
  const newTokenSecret = newToken?.secret;
  const [showSnippet, setShowSnippet] = useState(false);
  const [pendingRevoke, setPendingRevoke] =
    useState<WorkspaceAccessToken | null>(null);

  const createMutation = concord.usePostApiWorkspacesWorkspaceIdAccessTokens({
    mutation: {
      onSuccess: async (created) => {
        setNewToken({
          secret: created.secret,
          milestones: created.token.scopes.includes("workbench:milestones"),
        });
        setLabel("");
        setSelectedScopes(["workbench:read"]);
        setExpiryPreset("none");
        setCustomExpiryDate("");
        toast({ title: "Workspace access token created" });
        await client.invalidateQueries({ queryKey: tokensKey });
      },
    },
  });

  const revokeMutation =
    concord.useDeleteApiWorkspacesWorkspaceIdAccessTokensTokenId({
      mutation: {
        onSuccess: async () => {
          setPendingRevoke(null);
          toast({ title: "Workspace access token revoked" });
          await client.invalidateQueries({ queryKey: tokensKey });
        },
      },
    });

  const toggleScope = (scope: WorkspaceAccessTokenScope, checked: boolean) => {
    setSelectedScopes((prev) => {
      if (!checked) return prev.filter((item) => item !== scope);
      if (
        scope === "workbench:milestones" ||
        prev.includes("workbench:milestones")
      )
        return [scope];
      return [...new Set([...prev, scope])];
    });
  };

  const transport = workbenchClientTransport(window.location);
  const providerEnvironment = {
    CONCORD_URL: transport ? window.location.origin : "",
    CONCORD_WORKSPACE_ID: workspaceId,
  };
  const acpSnippet = JSON.stringify(
    {
      acpAgents: {
        concord: {
          command: "concord-acp",
          env: {
            ...providerEnvironment,
            CONCORD_URL:
              providerEnvironment.CONCORD_URL || "https://<your-concord-host>",
            CONCORD_TOKEN: newTokenSecret ?? "<YOUR_WORKSPACE_ACCESS_TOKEN>",
          },
        },
      },
    },
    null,
    2,
  );

  const tokens = tokensQuery.data ?? [];
  const activeCount = tokens.filter((t) => tokenStatus(t) === "active").length;

  return (
    <section
      id="workbench-clients"
      aria-labelledby="workspace-access-tokens-heading"
      className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2"
    >
      <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
        <div className="border-b border-border/80 px-5 py-4">
          <h2
            id="workspace-access-tokens-heading"
            className="text-[0.9375rem] font-semibold tracking-tight text-foreground"
          >
            Workbench clients (ACP)
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Connect T3 Code, Zed, or another ACP client to this Workbench.
          </p>
        </div>
        <div className="space-y-5 p-5">
          <div className="grid gap-3 text-xs">
            <h3 className="text-sm font-semibold">Set up T3 Code</h3>
            <ol className="ms-4 grid list-decimal gap-4 marker:font-semibold marker:text-muted-foreground">
              <li className="ps-1">
                <p className="font-medium">
                  Extract concord-acp on the T3 Code host.
                </p>
                {Object.keys(downloads).length > 0 ? (
                  <>
                    <div className="my-2 flex flex-wrap gap-x-4 gap-y-2 text-primary">
                      {Object.entries(platforms).map(([target, label]) => {
                        const filename = `concord-acp-${target}.zip`;
                        const url = downloads[`../downloads/${filename}`];
                        return url ? (
                          <a
                            key={target}
                            href={url}
                            download={filename}
                            className="underline"
                          >
                            {label}
                          </a>
                        ) : null;
                      })}
                    </div>
                    <p className="text-muted-foreground">
                      <a
                        className="underline"
                        href="https://support.apple.com/en-us/102445"
                      >
                        macOS won&apos;t open it?
                      </a>
                    </p>
                  </>
                ) : (
                  <p>
                    Download unavailable. Ask your Concord administrator for
                    concord-acp.
                  </p>
                )}
              </li>
              <li className="ps-1">
                <p className="font-medium">
                  Enter the executable&apos;s full path in T3 Code.
                </p>
                <p className="mt-1 text-muted-foreground">
                  Providers › Add provider › Show more › Local ACP command
                </p>
              </li>
              <li className="ps-1">
                <p className="font-medium">Set the provider environment.</p>
                <ul className="my-2 divide-y divide-border rounded-md border">
                  {Object.entries(providerEnvironment).map(([name, value]) => (
                    <li
                      key={name}
                      className="flex items-center justify-between gap-2 p-2"
                    >
                      <div className="min-w-0">
                        <p className="font-mono font-medium">{name}</p>
                        <p className="break-all text-muted-foreground">
                          {value || "Enter your Concord HTTPS address."}
                        </p>
                      </div>
                      {value ? <CopyButton value={value} label={name} /> : null}
                    </li>
                  ))}
                </ul>
                <p className="text-muted-foreground">
                  {transport === "loopback"
                    ? "On a remote T3 host, use a reachable HTTPS address instead of loopback."
                    : "The HTTPS address must be reachable from T3 Code."}
                </p>
                <p className="mt-2">
                  <code>CONCORD_TOKEN</code>: use a workspace token with{" "}
                  <code>workbench:read</code>. Add <code>workbench:write</code>{" "}
                  to send prompts.
                </p>
              </li>
            </ol>
          </div>
          {!canMutateTokens ? (
            <p className="text-xs text-muted-foreground">
              {isArchived
                ? "Workspace access tokens cannot be created or revoked while this workspace is archived. Existing tokens are rejected automatically."
                : "Token management requires an active, non-impersonated session."}
            </p>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = label.trim();
                if (!trimmed || selectedScopes.length === 0) return;
                const expiresAt = resolveExpiresAt(
                  expiryPreset,
                  customExpiryDate,
                );
                createMutation.mutate({
                  workspaceId,
                  data: {
                    name: trimmed,
                    scopes: selectedScopes,
                    expiresAt,
                  },
                });
              }}
            >
              <FieldGroup>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="access-token-name">
                      Token label
                    </FieldLabel>
                    <Input
                      id="access-token-name"
                      value={label}
                      onChange={(event) => setLabel(event.target.value)}
                      placeholder="e.g. T3 Code on MacBook"
                      maxLength={120}
                      required
                      disabled={createMutation.isPending}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="access-token-expiry">
                      Expiration
                    </FieldLabel>
                    <NativeSelect
                      id="access-token-expiry"
                      value={expiryPreset}
                      onChange={(event) =>
                        setExpiryPreset(event.target.value as ExpiryPreset)
                      }
                      disabled={createMutation.isPending}
                    >
                      <NativeSelectOption value="none">
                        No expiration
                      </NativeSelectOption>
                      <NativeSelectOption value="7d">7 days</NativeSelectOption>
                      <NativeSelectOption value="30d">
                        30 days
                      </NativeSelectOption>
                      <NativeSelectOption value="90d">
                        90 days
                      </NativeSelectOption>
                      <NativeSelectOption value="custom">
                        Custom date
                      </NativeSelectOption>
                    </NativeSelect>
                  </Field>
                </div>

                {expiryPreset === "custom" ? (
                  <Field>
                    <FieldLabel htmlFor="access-token-custom-expiry">
                      Expiry date (UTC)
                    </FieldLabel>
                    <Input
                      id="access-token-custom-expiry"
                      type="date"
                      value={customExpiryDate}
                      onChange={(event) =>
                        setCustomExpiryDate(event.target.value)
                      }
                      required
                      disabled={createMutation.isPending}
                    />
                  </Field>
                ) : null}

                <div className="space-y-2">
                  <p className="text-xs font-medium text-foreground">Scopes</p>
                  <div className="divide-y divide-border/70 rounded-md border border-border/80 px-3.5">
                    {SCOPE_OPTIONS.map((option) => {
                      const checked = selectedScopes.includes(option.id);
                      return (
                        <div
                          key={option.id}
                          className="flex items-start gap-3 py-3"
                        >
                          <Checkbox
                            id={`access-token-scope-${option.id}`}
                            checked={checked}
                            disabled={createMutation.isPending}
                            onCheckedChange={(value) =>
                              toggleScope(option.id, Boolean(value))
                            }
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <FieldLabel
                              htmlFor={`access-token-scope-${option.id}`}
                              className="font-mono text-xs font-medium text-foreground"
                            >
                              {option.id}
                            </FieldLabel>
                            <p className="text-xs text-muted-foreground">
                              {option.description}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {createMutation.isError ? (
                  <RequestErrorAlert error={createMutation.error} />
                ) : null}

                <div className="flex flex-wrap items-center gap-2.5">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      createMutation.isPending ||
                      label.trim().length === 0 ||
                      selectedScopes.length === 0 ||
                      (expiryPreset === "custom" && !customExpiryDate)
                    }
                  >
                    {createMutation.isPending ? "Creating..." : "Create token"}
                  </Button>
                </div>
              </FieldGroup>
            </form>
          )}

          {newTokenSecret ? (
            <div className="space-y-3 rounded-md border border-border bg-muted/35 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">
                    Copy this token now (shown once)
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Save it securely and use it as <code>CONCORD_TOKEN</code> in
                    your client.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss token secret"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setNewToken(null)}
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 rounded border border-border bg-background p-2.5">
                <code className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">
                  {newTokenSecret}
                </code>
                <CopyButton
                  value={newTokenSecret}
                  label="workspace access token"
                />
              </div>
            </div>
          ) : null}

          {newToken?.milestones ? (
            <p className="text-xs text-muted-foreground">
              Send this bearer token to{" "}
              <code className="break-all">
                GET /api/workspaces/{workspaceId}/workbench/milestones/
                {"{thread|run}/{id}"}
              </code>
              . Resume with the last event ID in <code>Last-Event-ID</code>.
              After HTTP 410, omit the header to get the current state.
            </p>
          ) : (
            <div className="border-t border-border/70 pt-4">
              <button
                type="button"
                onClick={() => setShowSnippet((prev) => !prev)}
                aria-expanded={showSnippet}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {showSnippet ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
                JSON for clients that use acpAgents
              </button>
              {showSnippet ? (
                <div className="mt-2.5 space-y-2">
                  <p className="text-xs text-muted-foreground">
                    If concord-acp is not on PATH, set <code>command</code> to
                    the executable&apos;s full path.
                  </p>
                  <pre className="overflow-x-auto rounded-md border border-border/80 bg-muted/35 p-3 font-mono text-[0.7rem] leading-5 text-foreground">
                    {acpSnippet}
                  </pre>
                  <CopyButton
                    value={acpSnippet}
                    label="ACP client config"
                    text="Copy JSON"
                  />
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
        <div className="border-b border-border/80 px-5 py-4">
          <h2 className="flex items-center gap-2 text-[0.9375rem] font-semibold tracking-tight text-foreground">
            Workspace access tokens
            {tokensQuery.data ? (
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {activeCount} active
              </span>
            ) : null}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {canManageMembers
              ? "You can see tokens created by any workspace member."
              : "You can see only the tokens you created."}
          </p>
        </div>
        {tokensQuery.isError ? (
          <div className="p-4">
            <RequestErrorAlert error={tokensQuery.error} />
          </div>
        ) : tokensQuery.isPending ? (
          <p className="p-5 text-xs text-muted-foreground">Loading tokens...</p>
        ) : tokens.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-muted-foreground">
            {canManageMembers
              ? "No workspace access tokens created yet."
              : "You haven't created a workspace access token yet."}
          </div>
        ) : (
          <ul className="divide-y divide-border/70">
            {tokens.map((tok) => {
              const status = tokenStatus(tok);
              return (
                <li
                  key={tok.id}
                  className="flex flex-col gap-3 px-4 py-3.5 text-xs sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-foreground">
                        {tok.name}
                      </span>
                      <Badge
                        variant={
                          status === "active"
                            ? "default"
                            : status === "expired"
                              ? "secondary"
                              : "outline"
                        }
                      >
                        {status === "active"
                          ? "Active"
                          : status === "expired"
                            ? "Expired"
                            : "Revoked"}
                      </Badge>
                    </div>

                    {canManageMembers ? (
                      <p className="text-xs text-muted-foreground">
                        {tok.userName} ({tok.userEmail})
                      </p>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-1.5">
                      {tok.scopes.map((scope) => (
                        <code
                          key={scope}
                          className="rounded border border-border/80 bg-muted/40 px-1.5 py-0.5 font-mono text-[0.68rem] text-foreground"
                        >
                          {scope}
                        </code>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.72rem] text-muted-foreground">
                      <span className="font-mono">{tok.tokenPrefix}…</span>
                      <span>
                        Created <RelativeTime iso={tok.createdAt} />
                      </span>
                      <span>
                        {tok.lastUsedAt ? (
                          <>
                            Last used <RelativeTime iso={tok.lastUsedAt} />
                          </>
                        ) : (
                          "Never used"
                        )}
                      </span>
                      <span>
                        {tok.expiresAt ? (
                          <>
                            Expires <RelativeTime iso={tok.expiresAt} />
                          </>
                        ) : (
                          "No expiration"
                        )}
                      </span>
                      {tok.revokedAt ? (
                        <span>
                          Revoked <RelativeTime iso={tok.revokedAt} />
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {canMutateTokens && !tok.revokedAt ? (
                    <div className="shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        disabled={revokeMutation.isPending}
                        onClick={() => setPendingRevoke(tok)}
                      >
                        Revoke
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={canMutateTokens && pendingRevoke !== null}
        onOpenChange={(open) => {
          if (!open) {
            revokeMutation.reset();
            setPendingRevoke(null);
          }
        }}
        title="Revoke workspace access token?"
        description={
          pendingRevoke
            ? `Revoking "${pendingRevoke.name}" (${pendingRevoke.tokenPrefix}…) immediately disconnects any ACP client using it.`
            : ""
        }
        confirmLabel="Revoke token"
        pending={revokeMutation.isPending}
        error={revokeMutation.error}
        onConfirm={() => {
          if (!pendingRevoke) return;
          revokeMutation.mutate({
            workspaceId,
            tokenId: pendingRevoke.id,
          });
        }}
      />
    </section>
  );
}
