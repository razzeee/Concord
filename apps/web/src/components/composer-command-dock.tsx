import { formatExactTime } from "@/lib/time";
import { useEffect, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ShieldCheckIcon,
  ShieldIcon,
  TerminalIcon,
} from "lucide-react";
import type {
  WorkbenchCommandGrant,
  WorkbenchPermissionMode,
} from "@concord/contracts";
import type { GetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId200CommandsItem as CommandReceipt } from "@/api/generated/models";
import { CommandReceiptCard, commandRecoveryBlocker } from "@/command-receipts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
} from "@/components/ui/item";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function formatCommandLine(cmd: {
  request: { command: { executable: string; arguments: readonly string[] } };
}): string {
  return [
    cmd.request.command.executable,
    ...cmd.request.command.arguments,
  ].join(" ");
}

export function isCommandReviewExpired(
  cmd: { decision: { expiresAt: string | null } },
  nowMs: number,
): boolean {
  return (
    cmd.decision.expiresAt !== null &&
    nowMs >= Date.parse(cmd.decision.expiresAt)
  );
}

export function formatExpiryCountdown(
  expiresAt: string | null,
  nowMs: number,
): string | null {
  if (expiresAt === null) return null;
  const remainingMs = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return "Expired";
  const totalSeconds = Math.ceil(remainingMs / 1000);
  if (totalSeconds >= 3600) {
    const hours = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    return `${hours}h ${mins}m`;
  }
  if (totalSeconds >= 60) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}m ${secs}s`;
  }
  return `${totalSeconds}s`;
}

export function useCommandExpiryClock(
  commands: readonly {
    status: CommandReceipt["status"];
    review: unknown;
    decision: { expiresAt: string | null };
  }[],
): number {
  const [now, setNow] = useState(() => Date.now());
  const hasExpiringPending = commands.some(
    (cmd) =>
      cmd.status === "waiting_for_approval" &&
      !cmd.review &&
      cmd.decision.expiresAt !== null,
  );
  useEffect(() => {
    if (!hasExpiringPending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasExpiringPending]);
  return now;
}

export function canReviewCommand(
  cmd: Pick<
    CommandReceipt,
    "requestedDestination" | "requestedSecretName" | "requestedByUserId"
  >,
  permissions: {
    userId: string;
    canManageReviews: boolean;
    canUseEngineering: boolean;
  },
): boolean {
  if (!permissions.userId) return false;
  if (permissions.canManageReviews) return true;
  return (
    !cmd.requestedDestination &&
    !cmd.requestedSecretName &&
    permissions.userId === cmd.requestedByUserId &&
    permissions.canUseEngineering
  );
}

export function effectiveCommandStatus(
  cmd: {
    status: CommandReceipt["status"];
    audit?: readonly { action: string }[];
    decision: { expiresAt: string | null };
  },
  nowMs: number,
): CommandReceipt["status"] | "outcome_unknown" {
  if (commandRecoveryBlocker(cmd)) return "outcome_unknown";
  if (
    cmd.status === "waiting_for_approval" &&
    isCommandReviewExpired(cmd, nowMs)
  ) {
    return "review_expired";
  }
  return cmd.status;
}

export function partitionThreadCommands<
  T extends {
    status: CommandReceipt["status"];
    decision: { expiresAt: string | null };
    review: unknown;
  },
>(
  commands: readonly T[],
  nowMs: number,
  options?: { stale?: boolean; cancelled?: boolean },
): { pendingApprovals: T[]; backgroundCommands: T[] } {
  const pendingApprovals: T[] = [];
  const backgroundCommands: T[] = [];
  for (const cmd of commands) {
    const actionablePending =
      cmd.status === "waiting_for_approval" &&
      !cmd.review &&
      !isCommandReviewExpired(cmd, nowMs) &&
      !options?.stale &&
      !options?.cancelled;
    if (actionablePending) {
      pendingApprovals.push(cmd);
    } else {
      backgroundCommands.push(cmd);
    }
  }
  return { pendingApprovals, backgroundCommands };
}

export function summarizeBackgroundCommands(
  commands: readonly {
    status: CommandReceipt["status"];
    audit?: readonly { action: string }[];
  }[],
): {
  label: string;
  hasRunning: boolean;
} {
  let running = 0;
  let unknown = 0;
  let queued = 0;
  for (const cmd of commands) {
    if (commandRecoveryBlocker(cmd)) unknown += 1;
    else if (cmd.status === "running") running += 1;
    if (cmd.status === "execution_queued") queued += 1;
  }

  const parts = [
    `${commands.length} ${commands.length === 1 ? "command" : "commands"}`,
  ];
  if (running > 0) parts.push(`${running} running`);
  if (unknown > 0) parts.push(`${unknown} unknown`);
  if (queued > 0) parts.push(`${queued} queued`);

  return {
    label: parts.join(" · "),
    hasRunning: running > 0,
  };
}

function formatStatusLabel(
  status: ReturnType<typeof effectiveCommandStatus>,
  exitCode?: number | null,
): string {
  switch (status) {
    case "execution_queued":
      return "Queued";
    case "waiting_for_approval":
      return "Awaiting approval";
    case "review_expired":
      return "Expired";
    case "review_denied":
      return "Approval denied";
    case "policy_denied":
      return "Policy denied";
    case "timed_out":
      return "Timed out";
    case "failed":
      return exitCode ? `Exited with code ${exitCode}` : "Failed";
    default:
      return status.replaceAll("_", " ");
  }
}

function ApprovalExpiryCountdown({
  countdown,
  expiresAt,
}: {
  countdown: string;
  expiresAt: string | null;
}) {
  const badge = (
    <span
      tabIndex={expiresAt ? 0 : undefined}
      data-slot="approval-expiry-countdown"
      className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground tabular-nums"
    >
      <ClockIcon className="size-3 shrink-0" aria-hidden="true" />
      {countdown === "Expired" ? "Expired" : `Expires in ${countdown}`}
    </span>
  );

  if (!expiresAt) return badge;

  return (
    <Tooltip>
      <TooltipTrigger render={badge} />
      <TooltipContent>Expires at {formatExactTime(expiresAt)}</TooltipContent>
    </Tooltip>
  );
}

export function ComposerCommandDock({
  inspectCommandId,
  setInspectCommandId,
  commands,
  commandGrants = [],
  userId,
  canManageReviews,
  canUseEngineering,
  canAlwaysAllow = false,
  canRevokeGrants = false,
  permissionMode,
  stale = false,
  cancelled = false,
  attached = true,
  onReview,
  onCancel,
  onPrivateDecision,
  onRevokeGrant,
  onApproveAndAllowThread,
  onAccessRequest,
}: {
  inspectCommandId: string | null;
  setInspectCommandId: (id: string | null) => void;
  commands: readonly CommandReceipt[];
  commandGrants?: readonly WorkbenchCommandGrant[];
  userId: string;
  canManageReviews: boolean;
  canUseEngineering: boolean;
  canAlwaysAllow?: boolean;
  canRevokeGrants?: boolean;
  permissionMode?: WorkbenchPermissionMode;
  stale?: boolean;
  cancelled?: boolean;
  attached?: boolean;
  onCancel: (
    cmd: CommandReceipt,
    target: "command" | "wait",
  ) => Promise<unknown>;
  onReview: (
    cmd: CommandReceipt,
    action: "approve" | "deny",
    note: string,
    options?: { alwaysAllow?: boolean },
  ) => Promise<unknown>;
  onRevokeGrant?: (grantId: string) => Promise<unknown>;
  onPrivateDecision: (
    cmd: CommandReceipt,
    decision:
      { action: "decline" | "cancel" } | { action: "answer"; value: string },
  ) => Promise<unknown>;
  onApproveAndAllowThread?: (() => Promise<unknown>) | undefined;
  onAccessRequest?: (
    cmd: CommandReceipt,
    scope: { destination: string } | { secretName: string },
  ) => Promise<void>;
}) {
  const now = useCommandExpiryClock(commands);
  const [pendingIndex, setPendingIndex] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [busyCommandId, setBusyCommandId] = useState<string | null>(null);
  const [revokingGrantId, setRevokingGrantId] = useState<string | null>(null);

  if (commands.length === 0 && commandGrants.length === 0) return null;

  const { pendingApprovals, backgroundCommands } = partitionThreadCommands(
    commands,
    now,
    { stale, cancelled },
  );
  const safePendingIndex =
    pendingApprovals.length > 0
      ? Math.min(pendingIndex, pendingApprovals.length - 1)
      : 0;
  const activeApproval = pendingApprovals[safePendingIndex] ?? null;
  const inspectedCommand = inspectCommandId
    ? (commands.find((cmd) => cmd.id === inspectCommandId) ?? null)
    : null;
  const summary = summarizeBackgroundCommands(backgroundCommands);

  const permissions = { userId, canManageReviews, canUseEngineering };

  async function runDecision(
    cmd: CommandReceipt,
    action: "approve" | "deny",
    note = "",
    options?: { alwaysAllow?: boolean },
  ) {
    setBusyCommandId(cmd.id);
    try {
      return await onReview(cmd, action, note, options);
    } finally {
      setBusyCommandId(null);
    }
  }

  async function runRevokeGrant(grantId: string) {
    if (!onRevokeGrant) return;
    setRevokingGrantId(grantId);
    try {
      await onRevokeGrant(grantId);
    } finally {
      setRevokingGrantId(null);
    }
  }

  const privateRequest = activeApproval?.privateRequest;
  async function decidePrivate(
    decision: Parameters<typeof onPrivateDecision>[1],
  ) {
    if (!activeApproval || busyCommandId) return;
    setBusyCommandId(activeApproval.id);
    try {
      await onPrivateDecision(activeApproval, decision);
    } catch {
      toast({
        type: "error",
        title: "Could not record your decision. Review the current request.",
      });
    } finally {
      setBusyCommandId(null);
    }
  }
  const activeCanReview =
    activeApproval && !privateRequest
      ? canReviewCommand(activeApproval, permissions)
      : false;
  const activeCanAlwaysAllow = Boolean(
    activeApproval &&
    activeCanReview &&
    canAlwaysAllow &&
    !activeApproval.requestedDestination &&
    !activeApproval.requestedSecretName,
  );
  const activeCanAllowThread = Boolean(
    activeApproval &&
    activeCanReview &&
    canUseEngineering &&
    permissionMode === "supervised" &&
    !activeApproval.requestedDestination &&
    !activeApproval.requestedSecretName &&
    onApproveAndAllowThread,
  );
  const activeIsBusy = activeApproval
    ? busyCommandId === activeApproval.id
    : false;
  const activeCommandLine = activeApproval
    ? formatCommandLine(activeApproval)
    : "";
  const activeScopeLabel = activeApproval?.requestedSecretName
    ? `Secret ${activeApproval.requestedSecretName}`
    : activeApproval?.requestedDestination
      ? activeApproval.requestedDestination
      : activeApproval &&
          activeApproval.request.command.workingDirectory !== "."
        ? activeApproval.request.command.workingDirectory
        : null;
  const activeExpiryCountdown = activeApproval
    ? formatExpiryCountdown(activeApproval.decision.expiresAt, now)
    : null;

  const hasGrantsStrip = commandGrants.length > 0;
  const hasTopStrip = backgroundCommands.length > 0;
  const hasApproval = activeApproval !== null;
  const singleCommand =
    backgroundCommands.length === 1 ? backgroundCommands[0] : null;
  const privateStatus = singleCommand?.privateRequest
    ? singleCommand.status
    : null;

  return (
    <>
      <div
        data-slot="composer-command-dock"
        className={cn("flex min-w-0 flex-col", attached && "mx-3")}
      >
        {hasGrantsStrip ? (
          <div
            data-slot="composer-command-grants"
            className={cn(
              "min-w-0 border border-border bg-card/85 px-3 py-1.5 text-xs",
              "rounded-t-xl",
              hasTopStrip || hasApproval || attached
                ? "border-b-0"
                : "rounded-b-xl shadow-xs",
            )}
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <ShieldCheckIcon
                  className="size-3.5 text-success"
                  aria-hidden="true"
                />
                Always allow
              </span>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                {commandGrants.map((grant) => {
                  const isRevoking = revokingGrantId === grant.id;
                  return (
                    <div
                      key={grant.id}
                      className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border/80 bg-muted/40 px-2 py-0.5 text-[11px]"
                    >
                      <code className="truncate font-mono text-foreground">
                        {grant.commandPattern}
                      </code>
                      <span className="truncate text-muted-foreground">
                        · {grant.grantedBy.name}
                      </span>
                      {canRevokeGrants && onRevokeGrant ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={isRevoking}
                          aria-label={`Revoke always allow for ${grant.commandPattern}`}
                          className="h-5 px-1.5 text-[11px] text-muted-foreground hover:text-destructive"
                          onClick={() =>
                            void runRevokeGrant(grant.id).catch((err) =>
                              toast({
                                type: "error",
                                title: "Could not revoke grant",
                                description:
                                  err instanceof Error
                                    ? err.message
                                    : "Revocation failed",
                              }),
                            )
                          }
                        >
                          {isRevoking ? (
                            <Spinner className="size-3" />
                          ) : (
                            "Revoke"
                          )}
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}

        {hasTopStrip ? (
          <div
            data-slot="composer-commands-strip"
            className={cn(
              "min-w-0 border border-border bg-card/85 text-xs",
              !hasGrantsStrip && "rounded-t-xl",
              hasApproval || attached ? "border-b-0" : "rounded-b-xl shadow-xs",
            )}
          >
            <button
              type="button"
              onClick={() => setDrawerOpen((open) => !open)}
              aria-expanded={drawerOpen}
              className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-t-xl px-3 py-1.5 text-left text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
            >
              <span
                className="flex size-4 shrink-0 items-center justify-center"
                aria-hidden="true"
              >
                {summary.hasRunning ? (
                  <Spinner className="size-3 text-primary" />
                ) : (
                  <TerminalIcon className="size-3.5" />
                )}
              </span>
              <span className="min-w-0 flex-1 truncate font-medium text-foreground/85">
                {privateStatus &&
                singleCommand?.review?.outcome === "approved" ? (
                  <>
                    <span>Private request answered</span>. {summary.label}
                  </>
                ) : privateStatus === "review_denied" ? (
                  "Private request declined"
                ) : privateStatus === "cancelled" ? (
                  "Command cancelled"
                ) : (
                  summary.label
                )}
              </span>
              <ChevronDownIcon
                className={cn(
                  "size-3.5 shrink-0 transition-transform",
                  !drawerOpen && "rotate-180",
                )}
                aria-hidden="true"
              />
            </button>

            {drawerOpen ? (
              <div className="max-h-[min(15rem,30dvh)] overflow-y-auto border-t border-border/70 px-1.5 py-1 [scrollbar-width:thin]">
                <ItemGroup className="gap-0.5">
                  {backgroundCommands.map((cmd) => {
                    const status = effectiveCommandStatus(cmd, now);
                    const commandLine = formatCommandLine(cmd);
                    const isRunning = status === "running";
                    const isQueued = status === "execution_queued";
                    const isDone = status === "completed";
                    return (
                      <Item
                        key={cmd.id}
                        variant="interactive"
                        size="xs"
                        className="flex-nowrap"
                      >
                        <ItemMedia
                          variant="icon"
                          className="size-3.5"
                          aria-hidden="true"
                        >
                          {isRunning ? (
                            <Spinner className="size-3 text-primary" />
                          ) : isQueued ? (
                            <span className="size-1.5 rounded-full bg-primary/75" />
                          ) : isDone ? (
                            <CheckIcon className="size-3 text-success" />
                          ) : status === "waiting_for_approval" ? (
                            <ClockIcon className="size-3 text-muted-foreground/75" />
                          ) : (
                            <TerminalIcon className="size-3 text-muted-foreground/75" />
                          )}
                        </ItemMedia>
                        <ItemContent className="min-w-0">
                          <code className="truncate font-mono text-[11.5px] text-foreground/90">
                            {commandLine}
                          </code>
                        </ItemContent>
                        <ItemActions className="shrink-0 gap-1.5">
                          <span
                            className={cn(
                              "shrink-0 text-[11px] capitalize",
                              isDone ? "text-success" : "text-muted-foreground",
                            )}
                          >
                            {cmd.privateRequest &&
                            cmd.review?.outcome === "approved"
                              ? "Answered. "
                              : null}
                            {cmd.privateRequest && status === "review_denied"
                              ? "Declined"
                              : formatStatusLabel(
                                  status,
                                  cmd.execution?.result?.exitCode,
                                )}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            className="h-5 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                            onClick={() => setInspectCommandId(cmd.id)}
                          >
                            Details
                          </Button>
                        </ItemActions>
                      </Item>
                    );
                  })}
                </ItemGroup>
              </div>
            ) : null}
          </div>
        ) : null}

        {activeApproval ? (
          <div
            data-slot="composer-approval-banner"
            data-variant="warning"
            className={cn(
              "@container min-w-0 border border-warning/35 bg-[color-mix(in_srgb,var(--warning)_7%,var(--card))] text-xs",
              !hasGrantsStrip && !hasTopStrip && "rounded-t-xl",
              attached ? "border-b-0" : "rounded-b-xl shadow-xs",
            )}
          >
            <Item size="sm" className="items-start @max-[540px]:flex-col">
              <ItemMedia variant="icon" aria-hidden="true">
                <ShieldIcon className="text-warning" />
              </ItemMedia>

              <ItemContent
                role="group"
                aria-label="Command approval"
                className="min-w-0 gap-1"
              >
                <div className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="shrink-0 font-medium text-warning">
                    {privateRequest ? "Private request" : "Command approval"}
                  </span>
                  {activeScopeLabel ? (
                    <span className="min-w-0 truncate font-mono">
                      {activeScopeLabel}
                    </span>
                  ) : null}
                  {activeExpiryCountdown ? (
                    <ApprovalExpiryCountdown
                      countdown={activeExpiryCountdown}
                      expiresAt={activeApproval.decision.expiresAt}
                    />
                  ) : null}
                  {pendingApprovals.length > 1 ? (
                    <span className="ml-auto flex shrink-0 items-center gap-0.5 tabular-nums">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="size-5 text-muted-foreground hover:text-foreground"
                        aria-label="Previous pending approval"
                        onClick={() =>
                          setPendingIndex(
                            (safePendingIndex - 1 + pendingApprovals.length) %
                              pendingApprovals.length,
                          )
                        }
                      >
                        <ChevronLeftIcon className="size-3" />
                      </Button>
                      <span>
                        {safePendingIndex + 1}/{pendingApprovals.length}
                      </span>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="size-5 text-muted-foreground hover:text-foreground"
                        aria-label="Next pending approval"
                        onClick={() =>
                          setPendingIndex(
                            (safePendingIndex + 1) % pendingApprovals.length,
                          )
                        }
                      >
                        <ChevronRightIcon className="size-3" />
                      </Button>
                    </span>
                  ) : null}
                </div>

                <code
                  aria-label="Command"
                  data-approval-detail="complete"
                  tabIndex={0}
                  className="block max-h-20 w-full min-w-0 overflow-auto whitespace-pre font-mono text-xs text-foreground [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                >
                  {privateRequest
                    ? [
                        activeApproval.request.command.executable,
                        ...activeApproval.request.command.arguments,
                      ]
                        .map((part) =>
                          /^[a-zA-Z0-9._/-]+$/.test(part)
                            ? part
                            : JSON.stringify(part),
                        )
                        .join(" ")
                    : activeCommandLine}
                </code>

                {privateRequest ? (
                  <div className="grid gap-1 text-xs wrap-anywhere">
                    <span>
                      {privateRequest.requester} requested a private value for
                      this command.
                    </span>
                    <span>Purpose: {privateRequest.purpose}</span>
                    <span className="text-muted-foreground">
                      One use in the command above. No network access. Only
                      another admin or engineer can respond.
                    </span>
                    {activeApproval.decision.expiresAt ? (
                      <span>
                        Expires{" "}
                        {formatExactTime(activeApproval.decision.expiresAt)}
                      </span>
                    ) : null}
                    {privateRequest.canAnswer ? (
                      <form
                        key={activeApproval.id}
                        className="flex items-center gap-2"
                        autoComplete="off"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const field =
                            event.currentTarget.elements.namedItem(
                              "private-value",
                            );
                          if (!(field instanceof HTMLInputElement)) return;
                          const value = field.value;
                          field.value = "";
                          void decidePrivate({ action: "answer", value });
                        }}
                      >
                        <Input
                          id="private-value"
                          type="password"
                          autoComplete="off"
                          required
                          maxLength={8192}
                          aria-label="Private value"
                          placeholder="Private value"
                          disabled={activeIsBusy}
                        />
                        <Button type="submit" size="sm" disabled={activeIsBusy}>
                          Send once
                        </Button>
                      </form>
                    ) : privateRequest.canRespond ? (
                      <span>The command runner is unavailable.</span>
                    ) : null}
                  </div>
                ) : !activeCanReview ? (
                  <span className="text-[11px] text-muted-foreground">
                    {userId !== "" &&
                    userId === activeApproval.requestedByUserId
                      ? "Self-approval is disabled for scoped access. Another admin or engineer must decide."
                      : "Admin or engineer access is required to approve or deny this command."}
                  </span>
                ) : null}
              </ItemContent>

              <ItemActions className="flex-wrap justify-end gap-1.5 self-center @max-[540px]:self-start @max-[540px]:justify-start">
                {privateRequest?.canRespond
                  ? (["decline", "cancel"] as const).map((action) => (
                      <Button
                        key={action}
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={activeIsBusy}
                        onClick={() => void decidePrivate({ action })}
                      >
                        {action === "decline"
                          ? "Decline request"
                          : "Cancel command"}
                      </Button>
                    ))
                  : null}
                {activeCanReview ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={activeIsBusy}
                      onClick={() =>
                        void runDecision(activeApproval, "deny").catch((err) =>
                          toast({
                            type: "error",
                            title: "Denial failed",
                            description:
                              err instanceof Error
                                ? err.message
                                : "Could not deny command",
                          }),
                        )
                      }
                    >
                      Deny
                    </Button>
                    {activeCanAlwaysAllow ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={activeIsBusy}
                        title="Approve and always allow matching commands on this thread"
                        onClick={() =>
                          void runDecision(activeApproval, "approve", "", {
                            alwaysAllow: true,
                          }).catch((err) =>
                            toast({
                              type: "error",
                              title: "Approval failed",
                              description:
                                err instanceof Error
                                  ? err.message
                                  : "Could not approve command",
                            }),
                          )
                        }
                      >
                        Always allow
                      </Button>
                    ) : null}
                    {activeCanAllowThread ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={activeIsBusy}
                              onClick={() => {
                                if (!activeApproval || !onApproveAndAllowThread)
                                  return;
                                setBusyCommandId(activeApproval.id);
                                void onApproveAndAllowThread()
                                  .catch(() => {})
                                  .finally(() => setBusyCommandId(null));
                              }}
                            />
                          }
                        >
                          Approve &amp; allow thread
                        </TooltipTrigger>
                        <TooltipContent>
                          Approve and switch this thread to Full access for
                          sandboxed commands
                        </TooltipContent>
                      </Tooltip>
                    ) : null}
                    <Button
                      type="button"
                      size="xs"
                      variant="default"
                      disabled={activeIsBusy}
                      onClick={() =>
                        void runDecision(activeApproval, "approve").catch(
                          (err) =>
                            toast({
                              type: "error",
                              title: "Approval failed",
                              description:
                                err instanceof Error
                                  ? err.message
                                  : "Could not approve command",
                            }),
                        )
                      }
                    >
                      {activeIsBusy ? (
                        <Spinner data-icon="inline-start" />
                      ) : null}
                      Approve
                    </Button>
                  </>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setInspectCommandId(activeApproval.id)}
                >
                  Details
                </Button>
              </ItemActions>
            </Item>
          </div>
        ) : null}
      </div>

      <Sheet
        open={Boolean(inspectedCommand)}
        onOpenChange={(open) => {
          if (!open) setInspectCommandId(null);
        }}
      >
        <SheetContent className="flex flex-col gap-0 p-0 data-[side=right]:w-[92vw] data-[side=right]:sm:max-w-xl">
          {inspectedCommand ? (
            <>
              <SheetHeader className="shrink-0 border-b px-5 py-3.5">
                <div className="flex flex-wrap items-center gap-2 pr-8">
                  <SheetTitle className="truncate font-mono text-sm">
                    {formatCommandLine(inspectedCommand)}
                  </SheetTitle>
                  <Badge
                    variant="secondary"
                    className="h-5 shrink-0 px-1.5 text-[10px] capitalize"
                  >
                    {formatStatusLabel(
                      effectiveCommandStatus(inspectedCommand, now),
                      inspectedCommand.execution?.result?.exitCode,
                    )}
                  </Badge>
                </div>
                <SheetDescription className="text-xs">
                  Review policy details, frozen worktree diff, output receipts,
                  and audit trail.
                </SheetDescription>
              </SheetHeader>
              <div className="flex-1 overflow-y-auto p-4">
                <CommandReceiptCard
                  receipt={inspectedCommand}
                  onCancel={
                    canUseEngineering && canAlwaysAllow
                      ? (target) => onCancel(inspectedCommand, target)
                      : undefined
                  }
                  userId={userId}
                  canReview={canReviewCommand(inspectedCommand, permissions)}
                  stale={stale}
                  cancelled={cancelled}
                  onReview={(_commandId, action, note) =>
                    runDecision(inspectedCommand, action, note)
                  }
                  onAccessRequest={
                    onAccessRequest
                      ? (scope) => onAccessRequest(inspectedCommand, scope)
                      : undefined
                  }
                />
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}
