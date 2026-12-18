import * as concord from "@/api/generated/concord";
import type {
  GetApiAccountIdentities200Github,
  GetApiAccountRunners200ItemCapacity,
  PostApiAccountPenpotCredentials200,
} from "@/api/generated/models";
import { toast } from "@/components/ui/toast";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AdminUserOidcIdentity, Session } from "@concord/contracts";
import { runnerWaitMessage, runnerReservation } from "@concord/contracts";
import {
  KeyRoundIcon,
  LaptopIcon,
  TerminalIcon,
  Link2Icon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

import {
  CodeBlock,
  CodeBlockHeader,
  CodeBlockTitle,
  CodeBlockContent,
  CodeBlockActions,
  CodeBlockCopyButton,
} from "@/components/ui/code-block";

function RunnerCommand({ id }: { id?: string }) {
  const command = id
    ? `node scripts/personal-runner.mjs connect ${id}`
    : `pnpm --filter @concord/agents... build &&\nnode scripts/personal-runner.mjs pair '${window.location.origin.replaceAll("'", "'\\''")}'`;
  return (
    <CodeBlock className="bg-muted/50">
      <CodeBlockHeader>
        <CodeBlockTitle>
          <TerminalIcon />
          Linux terminal
        </CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton
            value={command}
            size="icon-sm"
            title="Copy command"
          />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap className="wrap-anywhere">
        {command}
      </CodeBlockContent>
    </CodeBlock>
  );
}

const runnerStatus = {
  https: "Connected via HTTPS",
  websocket: "Connected via WebSocket",
  offline: "Offline",
  revoked: "Revoked",
};
const limitFields = [
  ["cpu", "CPUs", 1, 256],
  ["concurrency", "Concurrent jobs", 1, 64],
  ["memoryMiB", "Memory in MiB", 1, 1048576],
  ["diskMiB", "Disk in MiB", 1, 16777216],
  ["startUtc", "Start hour UTC", 0, 23],
  ["endUtc", "End hour UTC", 1, 24],
] as const;

function RunnerCapacity({
  runnerId,
  capacity,
  refresh,
}: {
  runnerId: string;
  capacity: GetApiAccountRunners200ItemCapacity;
  refresh: () => Promise<void>;
}) {
  const { limits, active, blocked, failures, revision } = capacity;
  const [draft, setDraft] = useState<typeof capacity | null>(null);
  const save = concord.usePostApiAccountRunnersRunnerIdLimits({
    mutation: {
      onSuccess: async () => {
        setDraft(null);
        await refresh();
      },
      onError: refresh,
    },
  });
  const worktrees = active.filter((job) => job === "worktree").length;
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          Active jobs: {active.length} of {limits.concurrency}
          {active.length > 0 &&
            ` · Worktrees: ${worktrees} · Turns: ${active.length - worktrees}`}
        </p>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={save.isPending}
            onClick={() => {
              save.reset();
              setDraft(draft ? null : capacity);
            }}
          >
            {draft ? "Cancel edit" : "Edit limits"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={save.isPending || !!draft}
            onClick={() =>
              save.mutate({
                runnerId,
                data: {
                  revision,
                  limits: { ...limits, paused: !limits.paused },
                },
              })
            }
          >
            {limits.paused ? "Resume" : "Pause"}
          </Button>
        </div>
      </div>
      <p className="text-muted-foreground">
        {limits.cpu} {limits.cpu === 1 ? "CPU" : "CPUs"} · {limits.memoryMiB}{" "}
        MiB memory · {limits.diskMiB} MiB disk · {limits.startUtc}:00 to{" "}
        {limits.endUtc}:00 UTC
      </p>
      {blocked && (
        <p role="status">
          {blocked === "memory" || blocked === "disk"
            ? "Worktrees must wait. "
            : ""}
          {runnerWaitMessage[blocked]}
        </p>
      )}
      {save.error && <p role="alert">{save.error.message}</p>}
      {draft && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const next = { ...draft.limits };
            for (const [key] of limitFields)
              next[key] = Number(fields.get(key));
            save.mutate({
              runnerId,
              data: { limits: next, revision: draft.revision },
            });
          }}
        >
          <p>
            Each worktree reserves one CPU,{" "}
            {runnerReservation.worktree.memoryMiB} MiB of memory and{" "}
            {runnerReservation.worktree.diskMiB} MiB of disk. A turn reserves
            one CPU, {runnerReservation.turn.memoryMiB} MiB of memory and{" "}
            {runnerReservation.turn.diskMiB} MiB of disk.
          </p>
          <div className="grid grid-cols-2 gap-3">
            {limitFields.map(([key, label, min, max]) => (
              <Field key={key}>
                <FieldLabel htmlFor={`${runnerId}-${key}`}>{label}</FieldLabel>
                <Input
                  type="number"
                  id={`${runnerId}-${key}`}
                  name={key}
                  min={min}
                  max={max}
                  required
                  defaultValue={String(draft.limits[key])}
                />
              </Field>
            ))}
          </div>
          <p>
            Use 0 to 24 for all day. Pausing or changing limits lets active jobs
            finish.
          </p>
          {draft.revision !== revision && (
            <p role="alert">
              Someone changed these limits. Cancel this edit to see the new
              values.
            </p>
          )}
          <Button
            size="sm"
            type="submit"
            disabled={save.isPending || draft.revision !== revision}
          >
            Save limits
          </Button>
        </form>
      )}
      {!!failures.length && (
        <div>
          <p className="font-medium">Recent failures</p>
          {failures.map(({ kind, at }) => (
            <p key={`${kind}-${at}`}>
              {kind === "turn" ? "Turn" : "Worktree"} failed ·{" "}
              {new Date(at).toLocaleString()}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function AccountRunnersSection() {
  const organizations = concord.useGetApiOrganizations();
  const managed = organizations.data?.organizations.filter(
    (o) => o.role !== "member",
  );
  const workspaces = concord.useGetApiWorkspaces();
  const eligible = workspaces.data?.filter(
    (w) => !w.archivedAt && w.actions.includes("engineering.use"),
  );
  const [workspace, setWorkspace] = useState("");
  const workspaceId = eligible?.find((w) => w.id === workspace)?.id ?? "";
  const choices = concord.useGetApiWorkspacesWorkspaceIdPersonalRunners(
    workspaceId,
    { query: { enabled: Boolean(workspaceId), refetchInterval: 5000 } },
  );
  const access = workspaceId && !choices.isError ? choices.data : undefined;
  const [sharing, setSharing] = useState("");
  const [everyone, setEveryone] = useState(false);
  const mutation = {
    onSuccess: async () => {
      setSharing("");
      setError(null);
      await choices.refetch();
    },
    onError: (err: Error) => setError(err.message),
  };
  const grant = concord.usePostApiWorkspacesWorkspaceIdPersonalRunnersGrants({
    mutation,
  });
  const remove =
    concord.useDeleteApiWorkspacesWorkspaceIdPersonalRunnersGrantsGrantId({
      mutation,
    });
  const prefer =
    concord.usePostApiWorkspacesWorkspaceIdPersonalRunnersPreference({
      mutation,
    });
  const request =
    concord.usePostApiWorkspacesWorkspaceIdPersonalRunnersWorktrees({
      mutation: { onError: mutation.onError },
    });
  const runners = concord.useGetApiAccountRunners({
    query: { refetchInterval: 5000 },
  });
  const shareWorkspace = concord.usePostApiAccountRunnersRunnerIdWorkspaces({
    mutation: {
      onError: mutation.onError,
      onSuccess: async () => {
        setError(null);
        await runners.refetch();
        if (workspaceId) await choices.refetch();
      },
    },
  });
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revoke = concord.useDeleteApiAccountRunnersRunnerId({
    mutation: {
      onSuccess: async () => {
        setConfirmId(null);
        setError(null);
        toast({ title: "Runner revoked" });
        await runners.refetch();
        if (workspaceId) await choices.refetch();
      },
      onError: (err) => setError(err.message),
    },
  });
  return (
    <section
      className="flex min-w-0 flex-col gap-5"
      aria-labelledby="account-runners-heading"
    >
      <div className="flex flex-col gap-1.5">
        <h2 id="account-runners-heading" className="text-xl font-semibold">
          Runners
        </h2>
        <p className="text-sm leading-6 text-muted-foreground">
          Connect a Linux device you control. Pairing alone doesn’t grant
          workspace access or permission to run commands.
        </p>
      </div>
      <div className="grid min-w-0 gap-6 rounded-lg border bg-card p-4 sm:p-6">
        <div className="grid min-w-0 gap-3">
          <h3 className="flex items-center gap-2.5 text-sm font-semibold">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs text-primary">
              1
            </span>
            Run this on your Linux device
          </h3>
          <p className="text-sm text-muted-foreground">
            Open the Concord source directory with dependencies installed. Run
            this command and leave the terminal open.
          </p>
          {window.location.protocol === "https:" ||
          ["localhost", "127.0.0.1", "[::1]"].includes(
            window.location.hostname,
          ) ? (
            <RunnerCommand />
          ) : (
            <Alert>
              <AlertDescription>
                Open Concord over HTTPS to pair a runner.
              </AlertDescription>
            </Alert>
          )}
          <details className="text-sm">
            <summary className="cursor-pointer font-medium text-primary">
              First time using the CLI?
            </summary>
            <p className="mt-2 leading-6 text-muted-foreground">
              Get the Concord source for your installation from your
              administrator. Install Node.js 26 and pnpm 10, then run{" "}
              <code>pnpm install</code> in the project directory before running
              the command above.
            </p>
          </details>
        </div>
        <div className="grid min-w-0 gap-3 border-t pt-5">
          <h3 className="flex items-center gap-2.5 text-sm font-semibold">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs text-primary">
              2
            </span>
            Enter the pairing code
          </h3>
          <p className="text-sm text-muted-foreground" id="runner-code-help">
            Paste the 32-character code from your terminal within five minutes.
            If it expires, run the command again.
          </p>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              const code = String(data.get("code")).trim();
              const organizationId = String(data.get("organizationId") ?? "");
              setError(null);
              setPairing(true);
              try {
                await concord.postApiAccountRunners({
                  code,
                  ...(organizationId ? { organizationId } : {}),
                });
                form.reset();
                toast({ title: "Runner paired" });
                await runners.refetch();
              } catch (err) {
                setError(
                  err instanceof Error
                    ? err.message
                    : "Could not pair this runner",
                );
              } finally {
                setPairing(false);
              }
            }}
          >
            <FieldGroup className="min-w-0 flex-row flex-wrap items-end gap-2.5">
              {managed?.length ? (
                <Field data-disabled={pairing}>
                  <FieldLabel htmlFor="runner-owner">Runner owner</FieldLabel>
                  <NativeSelect
                    id="runner-owner"
                    name="organizationId"
                    className="w-full"
                    disabled={pairing}
                  >
                    <NativeSelectOption value="">My account</NativeSelectOption>
                    {managed.map((o) => (
                      <NativeSelectOption key={o.id} value={o.id}>
                        {o.name} · {o.id.slice(0, 8)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              ) : null}
              <Field className="min-w-40 flex-1" data-disabled={pairing}>
                <FieldLabel htmlFor="runner-code" className="sr-only">
                  Pairing code
                </FieldLabel>
                <Input
                  id="runner-code"
                  placeholder="Pairing code"
                  aria-describedby="runner-code-help"
                  autoCapitalize="none"
                  spellCheck={false}
                  name="code"
                  autoComplete="one-time-code"
                  required
                  pattern="[a-f0-9]{32}"
                  disabled={pairing}
                />
              </Field>
              <Button type="submit" disabled={pairing}>
                {pairing ? "Pairing..." : "Pair runner"}
              </Button>
            </FieldGroup>
          </form>
        </div>
      </div>
      {runners.data?.length ? (
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold">Paired devices</h3>
          <p className="text-sm text-muted-foreground">
            Compare the first eight characters of the Runner ID in your terminal
            with the ID below.
          </p>
        </div>
      ) : null}
      {eligible?.length ? (
        <NativeSelect
          aria-label="Runner workspace"
          className="w-full"
          value={workspaceId}
          onChange={(event) => {
            setWorkspace(event.target.value);
            request.reset();
            setSharing("");
            setError(null);
          }}
        >
          <NativeSelectOption value="">
            Choose a workspace for runner access
          </NativeSelectOption>
          {eligible.map((w) => (
            <NativeSelectOption key={w.id} value={w.id}>
              {w.name} · {w.slug}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : null}
      {choices.isError && workspaceId ? (
        <Alert variant="destructive">
          <AlertDescription>
            Cannot verify workspace or repository access. No runner was
            selected.
          </AlertDescription>
        </Alert>
      ) : null}
      {error || runners.error ? (
        <Alert variant="destructive">
          <AlertDescription>{error ?? runners.error?.message}</AlertDescription>
        </Alert>
      ) : null}
      {!runners.isError && runners.data?.length ? (
        <ul className="divide-y border-y">
          {runners.data.map(({ id, name, state, organization, capacity }) => (
            <li
              key={id}
              className="flex flex-wrap items-center justify-between gap-3 py-4"
            >
              <div className="flex min-w-0 items-center gap-3">
                <LaptopIcon className="size-5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex flex-col gap-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold wrap-anywhere">
                    {name}
                    <span className="text-xs font-normal text-muted-foreground">
                      ID {id.slice(0, 8)}
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {(state === "websocket" || state === "https") && (
                      <span className="me-1.5 inline-block size-2 rounded-full bg-success" />
                    )}
                    {organization ? `${organization.name} · ` : "Personal · "}
                    {runnerStatus[state]}
                  </p>
                </div>
              </div>
              {state === "revoked" ? null : confirmId === id ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setConfirmId(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate({ runnerId: id })}
                  >
                    Confirm revocation
                  </Button>
                </div>
              ) : (
                <div className="flex gap-2">
                  {access && !organization && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setSharing(sharing === id ? "" : id);
                        setEveryone(false);
                      }}
                    >
                      {sharing === id ? "Cancel" : "Share"}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setError(null);
                      setSharing("");
                      setConfirmId(id);
                    }}
                  >
                    Revoke
                  </Button>
                </div>
              )}
              {state === "offline" && confirmId !== id && (
                <details className="w-full min-w-0 text-sm">
                  <summary className="cursor-pointer font-medium text-primary">
                    Reconnect this runner
                  </summary>
                  <p className="my-2 text-muted-foreground">
                    Run this from the Concord directory on the original device,
                    using the same Linux account.
                  </p>
                  <RunnerCommand id={id} />
                </details>
              )}
              {capacity && confirmId !== id && (
                <RunnerCapacity
                  runnerId={id}
                  capacity={capacity}
                  refresh={async () => {
                    await runners.refetch();
                    if (workspaceId) await choices.refetch();
                  }}
                />
              )}
              {organization && state !== "revoked" && (
                <div className="flex w-full flex-col gap-2 text-xs">
                  <p className="text-muted-foreground wrap-anywhere">
                    {organization.workspaces.length
                      ? "Grant access to everyone with Workbench access in a workspace."
                      : "This organization has no available workspaces."}
                  </p>
                  {organization.workspaces.map((w) => (
                    <div
                      key={w.id}
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1 wrap-anywhere">
                        <p>
                          {w.name} · {w.id.slice(0, 8)}
                        </p>
                        {w.grantId && (
                          <p className="text-muted-foreground">
                            Shared with the entire workspace
                          </p>
                        )}
                        {w.schedules.length > 0 && (
                          <p>
                            Schedules with active Runs: {w.schedules.join(", ")}
                          </p>
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={shareWorkspace.isPending}
                        onClick={() =>
                          shareWorkspace.mutate({
                            runnerId: id,
                            data: { workspaceId: w.id, grantId: w.grantId },
                          })
                        }
                      >
                        {w.grantId ? "Remove access" : "Grant access"}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              {access && sharing === id && state !== "revoked" && (
                <form
                  className="flex w-full flex-wrap items-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    grant.mutate({
                      workspaceId,
                      data: {
                        runnerId: id,
                        email: everyone
                          ? null
                          : String(
                              new FormData(event.currentTarget).get("email"),
                            ).trim(),
                      },
                    });
                  }}
                >
                  <NativeSelect
                    aria-label="Grant access to"
                    value={everyone ? "workspace" : "member"}
                    onChange={(event) =>
                      setEveryone(event.target.value === "workspace")
                    }
                  >
                    <NativeSelectOption value="member">
                      One member
                    </NativeSelectOption>
                    <NativeSelectOption value="workspace">
                      Entire workspace
                    </NativeSelectOption>
                  </NativeSelect>
                  {!everyone && (
                    <Field className="min-w-40 flex-1">
                      <FieldLabel htmlFor="runner-member">
                        Member email
                      </FieldLabel>
                      <Input
                        type="email"
                        name="email"
                        id="runner-member"
                        required
                      />
                    </Field>
                  )}
                  <Button type="submit" size="sm" disabled={grant.isPending}>
                    Grant access
                  </Button>
                </form>
              )}
              {access?.grants
                .filter((g) => g.runnerId === id)
                .map((g) => (
                  <div
                    key={g.id}
                    className="flex w-full flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <span className="wrap-anywhere">
                      Shared with {g.memberName ?? "the entire workspace"}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={remove.isPending}
                      onClick={() =>
                        remove.mutate({ workspaceId, grantId: g.id })
                      }
                    >
                      Remove access
                    </Button>
                  </div>
                ))}
            </li>
          ))}
        </ul>
      ) : null}
      {access && (
        <div className="flex flex-col gap-2 text-xs">
          <h4 className="text-sm font-medium">Preferred runner</h4>
          <p className="text-muted-foreground">
            Local worktree only. Each copy uses the owner's disk space. No model
            or command runs.
          </p>
          {access.blocked && (
            <Alert variant="destructive">
              <AlertDescription>
                {access.blocked === "offline"
                  ? "Your preferred runner is offline."
                  : access.blocked === "capability"
                    ? "Your preferred runner cannot prepare worktrees."
                    : access.blocked === "access"
                      ? "You no longer have access to your preferred runner."
                      : runnerWaitMessage[access.blocked]}{" "}
                No other runner was selected.
              </AlertDescription>
            </Alert>
          )}
          {!access.available.length && !access.preferred && (
            <p>No one has granted you access in this workspace.</p>
          )}
          {access.available.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <div className="min-w-0 wrap-anywhere">
                <p className="font-medium">
                  {r.name} · {r.id.slice(0, 8)}
                </p>
                <p className="text-muted-foreground">
                  {r.owner} · {r.online ? "Online" : "Offline"}
                  {!r.worktree && " · Worktrees unavailable"}
                </p>
              </div>
              {access.preferred === r.id ? (
                <Badge>Preferred</Badge>
              ) : (
                <Button
                  size="sm"
                  disabled={!r.online || !r.worktree || prefer.isPending}
                  onClick={() => {
                    request.reset();
                    prefer.mutate({ workspaceId, data: { runnerId: r.id } });
                  }}
                >
                  Prefer
                </Button>
              )}
            </div>
          ))}
          {access.preferred && (
            <div className="flex flex-wrap gap-2">
              {!access.blocked && (
                <Button
                  size="sm"
                  disabled={request.isPending}
                  onClick={() =>
                    request.mutate({
                      workspaceId,
                      data: { runnerId: access.preferred! },
                    })
                  }
                >
                  Request worktree
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={prefer.isPending}
                onClick={() => {
                  request.reset();
                  prefer.mutate({ workspaceId, data: { runnerId: null } });
                }}
              >
                Clear preference
              </Button>
            </div>
          )}
          {request.data &&
            access.preferred &&
            !access.blocked &&
            request.variables?.data.runnerId === access.preferred && (
              <div className="flex flex-col gap-1">
                <p>
                  Ask the owner to run this once within five minutes. Replace
                  PATH with the local checkout. A new request replaces the
                  previous one.
                </p>
                <code className="wrap-anywhere">
                  node scripts/personal-runner.mjs prepare {access.preferred}{" "}
                  {request.data.threadId} PATH
                </code>
              </div>
            )}
        </div>
      )}
    </section>
  );
}

export function AccountProfileSection({
  user,
  onPatchUser,
  onError,
}: {
  user: Session["user"];
  onPatchUser: (patch: Partial<Session["user"]>) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const updateProfile = concord.usePatchApiAccountProfile({
    mutation: {
      onMutate: () => onError(null),
      onSuccess: async ({ name }) => {
        setNameDraft(null);
        toast({ title: "Display name updated" });
        await onPatchUser({ name });
      },
      onError: (err) => onError(err.message),
    },
  });

  const currentName = nameDraft ?? user.name;
  const nameChanged =
    currentName.trim().length > 0 && currentName.trim() !== user.name;

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="account-profile-heading"
    >
      <h2 id="account-profile-heading" className="text-xl font-semibold">
        Profile
      </h2>
      <p className="text-sm text-muted-foreground wrap-anywhere">
        {user.email}
      </p>
      <form
        className="flex flex-wrap items-end gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!nameChanged) return;
          updateProfile.mutate({ data: { name: currentName.trim() } });
        }}
      >
        <Field className="min-w-48 flex-1">
          <FieldLabel
            htmlFor="account-display-name"
            className="text-xs text-muted-foreground"
          >
            Display name
          </FieldLabel>
          <Input
            id="account-display-name"
            value={currentName}
            onChange={(event) => setNameDraft(event.target.value)}
            maxLength={120}
            required
            disabled={updateProfile.isPending}
          />
        </Field>
        <Button
          type="submit"
          size="sm"
          disabled={!nameChanged || updateProfile.isPending}
        >
          {updateProfile.isPending ? "Saving..." : "Save name"}
        </Button>
      </form>
    </section>
  );
}

export function AccountGithubSection({
  github,
}: {
  github: GetApiAccountIdentities200Github;
}) {
  const client = useQueryClient();
  const section = useRef<HTMLElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    new URLSearchParams(location.search).get("github") === "failed"
      ? "Could not link GitHub. Try again with an account that isn't linked to another user."
      : null,
  );
  useEffect(() => {
    const url = new URL(location.href);
    if (!url.searchParams.has("github")) return;
    section.current?.scrollIntoView({ block: "center" });
    url.searchParams.delete("github");
    history.replaceState(history.state, "", url);
  }, []);
  const onError = (err: Error) => setError(err.message);
  const link = concord.usePostApiAccountGithubLink({
    mutation: { onSuccess: ({ url }) => window.location.assign(url), onError },
  });
  const unlink = concord.usePostApiAccountGithubUnlink({
    mutation: {
      onSuccess: async () => {
        await client.invalidateQueries({
          queryKey: concord.getGetApiAccountIdentitiesQueryKey(),
        });
        toast({ title: "GitHub unlinked" });
      },
      onError,
    },
  });
  const pending = link.isPending || unlink.isPending;
  return (
    <section
      ref={section}
      className="flex flex-col gap-2.5"
      aria-labelledby="github-heading"
    >
      <h3
        id="github-heading"
        className="flex items-center gap-1.5 text-sm font-semibold"
      >
        <Link2Icon className="size-3.5 text-muted-foreground" />
        GitHub sign-in
      </h3>
      <p className="text-xs text-muted-foreground">
        {github.subject
          ? `Linked to GitHub account ID ${github.subject}.`
          : "Link your GitHub account to sign in without granting repository access."}
        {!github.enabled && " GitHub sign-in is disabled on this instance."}
      </p>
      {confirm && (
        <p className="text-sm">
          {github.subject
            ? "After you unlink GitHub, you must sign in another way."
            : "Choose your own GitHub account. Anyone who can sign in to that account can access your Concord account."}
        </p>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Could not update GitHub sign-in</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {confirm ? (
          <>
            <Button
              type="button"
              size="sm"
              disabled={pending}
              onClick={() => {
                setError(null);
                if (github.subject)
                  unlink.mutate({
                    data: { confirm: true, subject: github.subject },
                  });
                else link.mutate({ data: { confirm: true } });
              }}
            >
              {github.subject ? "Confirm unlink" : "Continue to GitHub"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => setConfirm(false)}
            >
              Cancel
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setConfirm(true)}
          >
            {github.subject ? "Unlink GitHub" : "Link GitHub"}
          </Button>
        )}
      </div>
    </section>
  );
}

export function AccountPasswordSection({
  hasLocalPassword,
  loading,
  error,
}: {
  hasLocalPassword: boolean;
  loading: boolean;
  error: Error | null;
}) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const changePassword = concord.usePostApiAccountPassword({
    mutation: {
      onMutate: () => setPasswordError(null),
      onSuccess: () => {
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        toast({ title: "Password updated" });
      },
      onError: (err) => setPasswordError(err.message),
    },
  });

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="account-password-heading"
    >
      <div className="flex flex-col gap-0.5">
        <h3
          id="account-password-heading"
          className="flex items-center gap-1.5 text-sm font-semibold"
        >
          <KeyRoundIcon className="size-3.5 text-muted-foreground" />
          Password
        </h3>
        {loading ? (
          <p className="text-xs text-muted-foreground">
            Checking account sign-in method...
          </p>
        ) : error ? null : hasLocalPassword ? (
          <p className="text-xs text-muted-foreground">
            Update your local Concord password. Other active sessions will be
            signed out.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            This account signs in with single sign-on. Manage your password
            through your identity provider.
          </p>
        )}
      </div>
      {!loading && error ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load password settings</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
      ) : !loading && hasLocalPassword ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (newPassword !== confirmPassword) {
              setPasswordError("New passwords do not match.");
              return;
            }
            changePassword.mutate({
              data: { currentPassword, newPassword },
            });
          }}
        >
          <Field>
            <FieldLabel
              htmlFor="account-current-password"
              className="text-xs text-muted-foreground"
            >
              Current password
            </FieldLabel>
            <Input
              id="account-current-password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => {
                setCurrentPassword(event.target.value);
                setPasswordError(null);
              }}
              required
              disabled={changePassword.isPending}
            />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel
                htmlFor="account-new-password"
                className="text-xs text-muted-foreground"
              >
                New password
              </FieldLabel>
              <Input
                id="account-new-password"
                type="password"
                autoComplete="new-password"
                placeholder="At least 12 characters"
                minLength={12}
                maxLength={256}
                value={newPassword}
                onChange={(event) => {
                  setNewPassword(event.target.value);
                  setPasswordError(null);
                }}
                required
                disabled={changePassword.isPending}
              />
            </Field>
            <Field>
              <FieldLabel
                htmlFor="account-confirm-password"
                className="text-xs text-muted-foreground"
              >
                Confirm new password
              </FieldLabel>
              <Input
                id="account-confirm-password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                value={confirmPassword}
                onChange={(event) => {
                  setConfirmPassword(event.target.value);
                  setPasswordError(null);
                }}
                required
                disabled={changePassword.isPending}
              />
            </Field>
          </div>
          {passwordError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not change password</AlertTitle>
              <AlertDescription>{passwordError}</AlertDescription>
            </Alert>
          ) : null}
          <div>
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={
                changePassword.isPending ||
                !currentPassword ||
                newPassword.length < 12 ||
                !confirmPassword
              }
            >
              {changePassword.isPending
                ? "Updating password..."
                : "Update password"}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

export function AccountIdentitiesSection({
  identities,
  loading,
  loaded,
  error,
  onRetry,
}: {
  identities: AdminUserOidcIdentity[];
  loading: boolean;
  loaded: boolean;
  error: Error | null;
  onRetry: () => void;
}) {
  return (
    <section
      className="flex flex-col gap-2.5"
      aria-labelledby="account-oidc-heading"
    >
      <div className="flex items-center justify-between gap-2">
        <h3
          id="account-oidc-heading"
          className="flex items-center gap-1.5 text-sm font-semibold"
        >
          <Link2Icon className="size-3.5 text-muted-foreground" />
          Linked single sign-on
        </h3>
        {loaded ? (
          <Badge variant="outline" className="tabular-nums">
            {identities.length} linked
          </Badge>
        ) : null}
      </div>
      {loading ? (
        <p className="text-xs text-muted-foreground">
          Loading linked identities...
        </p>
      ) : error ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load linked identities</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <p>{error.message}</p>
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : identities.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No single sign-on identities are linked to this account.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {identities.map((identity) => (
            <li
              key={`${identity.issuer}::${identity.subject}`}
              className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 font-mono text-xs"
            >
              <div
                className="truncate text-foreground"
                title={identity.subject}
              >
                <span className="text-muted-foreground">sub: </span>
                {identity.subject}
              </div>
              <div
                className="truncate text-2xs text-muted-foreground"
                title={identity.issuer}
              >
                <span>iss: </span>
                {identity.issuer}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AccountPenpotSection({ open }: { open: boolean }) {
  const client = useQueryClient();
  const [showCredentials, setShowCredentials] = useState(false);
  const [credentials, setCredentials] =
    useState<PostApiAccountPenpotCredentials200 | null>(null);
  const [busy, setBusy] = useState<"" | "provision" | "credentials">("");
  const [actionError, setActionError] = useState<string | null>(null);

  const penpotQueryKey = concord.getGetApiAccountPenpotQueryKey();
  const penpotQuery = concord.useGetApiAccountPenpot(undefined, {
    query: { enabled: open },
  });

  const handleProvision = async (baseUrl: string | undefined) => {
    if (busy) return;
    setBusy("provision");
    setActionError(null);
    try {
      const res = await concord.postApiAccountPenpotProvision(
        baseUrl ? { baseUrl } : {},
      );
      if (res.credentials) {
        setCredentials(res.credentials);
        setShowCredentials(true);
      }
      toast({ title: "Penpot account connected" });
      await client.invalidateQueries({ queryKey: penpotQueryKey });
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Could not connect Penpot account.",
      );
    } finally {
      setBusy("");
    }
  };

  const handleRevealCredentials = async () => {
    if (showCredentials) {
      setShowCredentials(false);
      return;
    }
    if (credentials) {
      setShowCredentials(true);
      return;
    }
    if (busy) return;
    setBusy("credentials");
    setActionError(null);
    try {
      const res = await concord.postApiAccountPenpotCredentials();
      setCredentials(res);
      setShowCredentials(true);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Could not load Penpot credentials.",
      );
    } finally {
      setBusy("");
    }
  };

  const copyValue = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: `Copied ${label}` });
    } catch {
      toast({
        title: "Copy failed",
        description: "Select and copy the value manually.",
      });
    }
  };

  const account = penpotQuery.data?.account ?? null;
  const defaultBaseUrl = penpotQuery.data?.defaultBaseUrl ?? null;

  return (
    <section
      className="flex flex-col gap-2.5"
      aria-labelledby="account-penpot-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="account-penpot-heading" className="text-xl font-semibold">
          Penpot account
        </h2>
        {penpotQuery.isSuccess ? (
          account ? (
            <Badge
              variant={account.status === "active" ? "default" : "destructive"}
              className="capitalize"
            >
              {account.status}
            </Badge>
          ) : (
            <Badge variant="outline">Not linked</Badge>
          )
        ) : null}
      </div>
      {penpotQuery.isPending ? (
        <p className="text-xs text-muted-foreground">
          Loading Penpot account status...
        </p>
      ) : penpotQuery.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load Penpot account</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <p>{penpotQuery.error.message}</p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void penpotQuery.refetch()}
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : account ? (
        <div className="flex flex-col gap-2.5">
          <p className="text-xs text-muted-foreground">
            Linked as{" "}
            <span className="font-medium text-foreground">
              {account.penpotFullname}
            </span>{" "}
            ({account.penpotEmail}) on{" "}
            <span className="font-mono">{account.baseUrl}</span>.
          </p>
          {account.errorMessage ? (
            <Alert variant="destructive">
              <AlertTitle>Penpot sync error</AlertTitle>
              <AlertDescription>{account.errorMessage}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {account.status === "error" &&
            (account.baseUrl || defaultBaseUrl) ? (
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busy)}
                onClick={() =>
                  void handleProvision(
                    account.baseUrl ?? defaultBaseUrl ?? undefined,
                  )
                }
              >
                {busy === "provision" ? (
                  <Spinner data-icon="inline-start" />
                ) : null}
                {busy === "provision" ? "Connecting..." : "Retry Penpot setup"}
              </Button>
            ) : null}
            {account.hasPassword ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void handleRevealCredentials()}
              >
                {showCredentials
                  ? "Hide login details"
                  : "Penpot login details"}
              </Button>
            ) : null}
          </div>
          {showCredentials && credentials ? (
            <div className="flex flex-col gap-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">Email:</span>
                <code className="font-mono">{credentials.email}</code>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void copyValue("email", credentials.email)}
                >
                  Copy
                </Button>
              </div>
              {credentials.password ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">Password:</span>
                  <code className="font-mono">{credentials.password}</code>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void copyValue("password", credentials.password!)
                    }
                  >
                    Copy
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <p className="text-xs text-muted-foreground">
            {defaultBaseUrl
              ? "Create your personal Penpot counterpart account so your design edits and comments are attributed to you."
              : "No Penpot instance is configured for your workspaces yet."}
          </p>
          {defaultBaseUrl ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(busy)}
              onClick={() => void handleProvision(defaultBaseUrl)}
            >
              {busy === "provision" ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              {busy === "provision"
                ? "Connecting..."
                : "Create my Penpot account"}
            </Button>
          ) : null}
        </div>
      )}
      {actionError ? (
        <Alert variant="destructive">
          <AlertTitle>Penpot request failed</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}
