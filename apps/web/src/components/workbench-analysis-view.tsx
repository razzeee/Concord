import * as concord from "@/api/generated/concord";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  PlayIcon,
  RefreshCwIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button, buttonVariants } from "@/components/ui/button";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import {
  Message,
  MessageContent,
  MessageHeader,
} from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Spinner } from "@/components/ui/spinner";
import { AiSourcesTrace } from "@/components/ai-elements";
import {
  ComposerCommandDock,
  partitionThreadCommands,
  useCommandExpiryClock,
} from "@/components/composer-command-dock";
import {
  ComposerMentionMenu,
  useComposerMentions,
} from "@/components/composer-mention-menu";
import { FormattedMessage, splitInstruction } from "@/formatted-message";
import {
  isAnalysisSessionActive,
  useAnalysisSessionActions,
  useAnalysisSessionStream,
} from "@/lib/analysis-session";
import { RequestErrorAlert } from "@/lib/page-primitives";
import type { GetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId200CommandsItem as CommandReceipt } from "@/api/generated/models";

const EMPTY_EVENTS: never[] = [];

export function WorkbenchAnalysisView({
  workspaceId,
  sessionId,
  canEdit,
  currentUserId,
  isAdmin,
  hasAccount,
  canManageReviews,
  canUseEngineering,
  composer,
  onComposerChange,
  onRefresh,
  onSelectSession,
  onContinue,
  continuePending,
  continueError,
  onReviewCommand,
  onAccessRequest,
}: {
  workspaceId: string;
  sessionId: string;
  canEdit: boolean;
  currentUserId: string;
  isAdmin: boolean;
  hasAccount: boolean;
  canManageReviews: boolean;
  canUseEngineering: boolean;
  composer: string;
  onComposerChange: (value: string) => void;
  onRefresh: () => Promise<unknown>;
  onSelectSession: (sessionId: string) => void;
  onContinue: (args: { sessionId: string; prompt?: string }) => void;
  continuePending: boolean;
  continueError: Error | null;
  onReviewCommand: (
    cmd: CommandReceipt,
    action: "approve" | "deny",
    note: string,
  ) => Promise<unknown>;
  onAccessRequest: (
    cmd: CommandReceipt,
    scope: { destination: string } | { secretName: string },
  ) => Promise<void>;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const [cancellationNote, setCancellationNote] = useState("");
  const [redriveReason, setRedriveReason] = useState("");

  const detailQuery =
    concord.useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionId(
      workspaceId,
      sessionId,
      {
        query: {
          refetchInterval: (q) =>
            isAnalysisSessionActive(q.state.data?.session.status)
              ? 2_000
              : false,
        },
      },
    );

  const events = useAnalysisSessionStream({
    workspaceId,
    sessionId,
    initialEvents: detailQuery.data?.events ?? EMPTY_EVENTS,
    enabled: detailQuery.isSuccess,
  });

  const { cancel, retry, restart, transition } = useAnalysisSessionActions({
    onRefresh,
    onRestarted: async (nextSessionId) => {
      await onRefresh();
      onSelectSession(nextSessionId);
    },
  });

  const mentions = useComposerMentions({
    workspaceId,
    value: composer,
    onChange: onComposerChange,
    enabled: canEdit,
  });
  const approvalNow = useCommandExpiryClock(detailQuery.data?.commands ?? []);

  if (detailQuery.isError) {
    return (
      <div className="flex flex-1 flex-col gap-3 bg-background p-6">
        <RequestErrorAlert error={detailQuery.error} />
      </div>
    );
  }

  if (!detailQuery.data) {
    return (
      <div
        role="status"
        className="flex flex-1 items-center justify-center gap-2 bg-background p-6 text-sm text-muted-foreground"
      >
        <Spinner />
        <span>Loading analysis session...</span>
      </div>
    );
  }

  const s = detailQuery.data.session;
  const findings = detailQuery.data.findings;
  const commands = detailQuery.data.commands ?? [];
  const { headline, details } = splitInstruction(s.instruction);
  const isAnalysisActive = isAnalysisSessionActive(s.status);
  const latestProgress = events.find(
    (ev) => ev.type === "progress" || ev.type === "lifecycle",
  );
  const progressMessage =
    latestProgress && "message" in latestProgress
      ? latestProgress.message
      : s.status === "queued"
        ? "Queued for analysis..."
        : s.status === "waiting_for_approval"
          ? "Waiting for command approval..."
          : "Analyzing pinned sources...";
  const codeAvailable = Boolean(
    s.sources.find(
      (item) => item.kind === "code" && item.availability === "available",
    ),
  );
  const originLabel =
    s.origin.kind === "task" ? s.origin.taskId : s.origin.artifactId;
  const canContinue = canEdit && s.status === "completed";

  return (
    <div className="flex min-h-[540px] flex-1 flex-col overflow-hidden bg-background lg:min-h-0">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card/60 px-4 py-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="outline">Analysis</Badge>
            <span className="font-mono text-[11px]">
              {s.executionProvenance.provider}/{s.executionProvenance.model}
            </span>
            {s.attemptCount > 1 ? (
              <Badge variant="secondary">Attempt {s.attemptCount}</Badge>
            ) : null}
            {s.stale ? <Badge variant="destructive">Stale inputs</Badge> : null}
          </div>
          <h2 className="truncate text-sm font-semibold tracking-tight text-foreground">
            {headline}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              s.status === "failed"
                ? "destructive"
                : s.status === "completed"
                  ? "default"
                  : "secondary"
            }
            className="capitalize"
            role="status"
            aria-label="Analysis status"
          >
            {isAnalysisActive ? <Spinner data-icon="inline-start" /> : null}
            {s.status.replaceAll("_", " ")}
          </Badge>
          <Link
            to="/$workspaceSlug/sessions/$sessionNumber"
            params={{ workspaceSlug, sessionNumber: String(s.number) }}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            Full session
          </Link>
          {canContinue ? (
            <Button
              size="sm"
              disabled={continuePending}
              onClick={() => onContinue({ sessionId: s.id })}
            >
              {continuePending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <PlayIcon data-icon="inline-start" />
              )}
              {continuePending
                ? "Starting worktree..."
                : "Continue in worktree"}
            </Button>
          ) : null}
        </div>
      </header>

      {s.sources.length > 0 ? (
        <Collapsible className="shrink-0 border-b bg-muted/25 px-4 py-2">
          <CollapsibleTrigger className="group flex w-full flex-wrap items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground">
            <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-90" />
            <span className="font-medium text-foreground">Pinned inputs</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {s.sources.map((src) => (
                <Badge
                  key={src.kind}
                  variant={
                    src.availability === "available" ? "secondary" : "outline"
                  }
                  className="gap-1 font-mono"
                >
                  <span className="capitalize">{src.kind}</span>
                  <span className="text-muted-foreground">
                    {src.availability === "available"
                      ? src.revision.slice(0, 7)
                      : "unavailable"}
                  </span>
                </Badge>
              ))}
            </div>
            <span className="ml-auto hidden font-mono text-[11px] text-muted-foreground sm:inline">
              {originLabel}
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2.5">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {s.sources.map((src) => (
                <div
                  key={src.kind}
                  className="rounded-md border bg-card px-2.5 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium capitalize text-foreground">
                      {src.kind}
                    </span>
                    <Badge
                      variant={
                        src.availability === "available" ? "default" : "outline"
                      }
                    >
                      {src.availability}
                    </Badge>
                  </div>
                  {src.availability === "available" ? (
                    <p
                      className="mt-1 truncate font-mono text-[11px] text-muted-foreground"
                      title={src.revision}
                    >
                      rev {src.revision}
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {src.reason}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-4">
        <div className="min-h-0 flex-1">
          <MessageScrollerProvider autoScroll>
            <MessageScroller>
              <MessageScrollerViewport className="pr-2">
                <MessageScrollerContent className="mx-auto max-w-3xl gap-4 pb-4">
                  {transition.isError ? (
                    <RequestErrorAlert error={transition.error} />
                  ) : null}
                  {restart.isError ? (
                    <RequestErrorAlert error={restart.error} />
                  ) : null}
                  {s.stale ? (
                    <Alert role="status">
                      <AlertTitle>Pinned inputs are stale</AlertTitle>
                      <AlertDescription>
                        Sources have changed since this ran. Findings below
                        refer to the pinned revisions above.
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {s.cancellation ? (
                    <Alert>
                      <AlertTitle>Cancellation recorded</AlertTitle>
                      <AlertDescription>
                        {s.cancellation.reason ?? "No reason was provided."}{" "}
                        Requested{" "}
                        {new Date(s.cancellation.requestedAt).toLocaleString()}.
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {s.status === "failed" || s.error ? (
                    <Alert variant="destructive">
                      <AlertCircleIcon className="size-4" />
                      <AlertTitle>
                        {s.error?.code ?? "Analysis failed"}
                      </AlertTitle>
                      <AlertDescription className="flex flex-col gap-3">
                        <p>
                          {s.error?.message ??
                            "The analysis run failed before completing."}
                          {s.error
                            ? s.error.retryable
                              ? " This failure can be retried."
                              : " This failure is not retryable."
                            : ""}
                        </p>
                        {canEdit && s.status === "failed" ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {isAdmin &&
                            s.error?.code ===
                              "pi_durable_dispatch_unconfirmed" ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={restart.isPending}
                                onClick={() =>
                                  restart.mutate({
                                    workspaceId,
                                    sessionId: s.id,
                                    data: {},
                                  })
                                }
                              >
                                {restart.isPending ? (
                                  <Spinner data-icon="inline-start" />
                                ) : null}
                                Start new session from recorded inputs
                              </Button>
                            ) : null}
                            {s.error?.retryable ? (
                              <>
                                {isAdmin ? (
                                  <Input
                                    aria-label="Redrive reason"
                                    placeholder="Redrive reason (required)"
                                    value={redriveReason}
                                    maxLength={1000}
                                    className="max-w-xs"
                                    onChange={(event) =>
                                      setRedriveReason(event.target.value)
                                    }
                                  />
                                ) : null}
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={
                                    !hasAccount ||
                                    transition.isPending ||
                                    (isAdmin && !redriveReason.trim())
                                  }
                                  onClick={() =>
                                    retry.mutate({
                                      workspaceId,
                                      sessionId: s.id,
                                      data: isAdmin
                                        ? {
                                            reason: redriveReason.trim(),
                                            expectedAttemptNumber:
                                              s.attemptCount,
                                          }
                                        : {},
                                    })
                                  }
                                >
                                  {retry.isPending ? (
                                    <Spinner data-icon="inline-start" />
                                  ) : (
                                    <RefreshCwIcon data-icon="inline-start" />
                                  )}
                                  Retry analysis
                                </Button>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  <MessageScrollerItem
                    messageId={`${s.id}-prompt`}
                    scrollAnchor
                  >
                    <Message align="end">
                      <MessageContent>
                        <MessageHeader>Prompt</MessageHeader>
                        <Bubble variant="default" align="end">
                          <BubbleContent>
                            <FormattedMessage
                              text={
                                details ? `${headline}\n${details}` : headline
                              }
                            />
                          </BubbleContent>
                        </Bubble>
                      </MessageContent>
                    </Message>
                  </MessageScrollerItem>

                  {findings.map((f) => {
                    const uncertaintyVariant =
                      f.uncertainty === "high"
                        ? "destructive"
                        : f.uncertainty === "medium"
                          ? "secondary"
                          : "outline";
                    return (
                      <MessageScrollerItem key={f.id} messageId={f.id}>
                        <Message align="start">
                          <MessageContent className="w-full max-w-full">
                            <MessageHeader className="flex flex-wrap items-center gap-2">
                              <span>{f.title}</span>
                              <Badge variant="outline" className="capitalize">
                                Coverage: {f.evidenceCoverage.level}
                              </Badge>
                              <Badge
                                variant={uncertaintyVariant}
                                className="capitalize"
                              >
                                Uncertainty: {f.uncertainty}
                              </Badge>
                            </MessageHeader>
                            <Bubble
                              variant="muted"
                              align="start"
                              className="w-full"
                            >
                              <BubbleContent className="flex flex-col gap-3">
                                <FormattedMessage text={f.summary} />
                                {f.evidenceReferences.length > 0 ? (
                                  <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
                                    <AiSourcesTrace
                                      sources={f.evidenceReferences}
                                      workspaceId={workspaceId}
                                      sessionId={s.id}
                                      codeAvailable={codeAvailable}
                                      defaultOpen
                                    />
                                    {f.evidenceCoverage.unavailableSources.map(
                                      (src) => (
                                        <p
                                          key={src.source}
                                          className="text-xs text-muted-foreground"
                                        >
                                          <strong className="capitalize">
                                            {src.source} unavailable:
                                          </strong>{" "}
                                          {src.reason}
                                        </p>
                                      ),
                                    )}
                                  </div>
                                ) : null}
                                {f.relationships.length > 0 ? (
                                  <ul className="flex flex-wrap gap-1.5 border-t border-border/60 pt-2.5">
                                    {f.relationships.map((rel, index) => (
                                      <li
                                        key={`${rel.source}-${rel.target}-${index}`}
                                        className="flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[11px]"
                                      >
                                        <Badge
                                          variant="outline"
                                          className="font-mono"
                                        >
                                          {rel.type}
                                        </Badge>
                                        <span className="font-mono text-muted-foreground">
                                          {rel.source}
                                        </span>
                                        <span
                                          aria-hidden
                                          className="text-muted-foreground"
                                        >
                                          →
                                        </span>
                                        <span className="font-mono text-foreground">
                                          {rel.target}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                ) : null}
                              </BubbleContent>
                            </Bubble>
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    );
                  })}

                  {isAnalysisActive ? (
                    <div
                      role="status"
                      className="flex flex-col gap-3 rounded-lg border bg-card p-3.5"
                    >
                      <div className="flex items-start gap-2.5">
                        <Spinner className="mt-0.5 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground">
                            {progressMessage}
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            Findings will appear here automatically as they are
                            recorded.
                          </p>
                        </div>
                      </div>
                      {canEdit && !s.cancellation ? (
                        <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
                          <Input
                            aria-label="Cancellation reason (optional)"
                            placeholder="Cancellation reason (optional)"
                            value={cancellationNote}
                            maxLength={1000}
                            className="max-w-xs"
                            onChange={(event) =>
                              setCancellationNote(event.target.value)
                            }
                          />
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={transition.isPending}
                            onClick={() =>
                              cancel.mutate({
                                workspaceId,
                                sessionId: s.id,
                                data: {
                                  reason: cancellationNote.trim() || undefined,
                                },
                              })
                            }
                          >
                            {cancel.isPending ? (
                              <Spinner data-icon="inline-start" />
                            ) : null}
                            Cancel analysis
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : findings.length === 0 && !s.error ? (
                    <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                      This analysis finished without recording structured
                      findings.
                    </p>
                  ) : null}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>
        </div>

        {canContinue || commands.length > 0 ? (
          <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col">
            <ComposerCommandDock
              key={s.id}
              workspaceId={workspaceId}
              commands={commands}
              userId={currentUserId}
              canManageReviews={canManageReviews}
              canUseEngineering={canUseEngineering}
              stale={s.stale}
              cancelled={Boolean(s.cancellation)}
              attached={canContinue}
              onReview={onReviewCommand}
              onAccessRequest={onAccessRequest}
            />
            {canContinue ? (
              <>
                <div className="relative">
                  {mentions.activeMention ? (
                    <ComposerMentionMenu
                      items={mentions.items}
                      activeIndex={mentions.activeIndex}
                      isFetching={mentions.isFetching}
                      query={mentions.activeMention.query}
                      onHover={mentions.setActiveIndex}
                      onSelect={mentions.select}
                    />
                  ) : null}
                  <InputGroup className="rounded-xl bg-card shadow-xs">
                    <InputGroupTextarea
                      ref={mentions.textareaRef}
                      rows={2}
                      placeholder={
                        partitionThreadCommands(commands, approvalNow, {
                          stale: s.stale,
                          cancelled: Boolean(s.cancellation),
                        }).pendingApprovals.length > 0
                          ? "Resolve this approval request to continue"
                          : "Continue this analysis session directly in an interactive git worktree... (@ to mention files or symbols)"
                      }
                      value={composer}
                      onChange={(e) =>
                        mentions.handleChange(
                          e.target.value,
                          e.target.selectionStart,
                        )
                      }
                      onClick={(e) =>
                        mentions.handleCursorSync(
                          e.currentTarget.selectionStart,
                        )
                      }
                      onKeyUp={mentions.handleKeyUp}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (mentions.handleKeyDown(e)) return;
                        if (
                          e.key === "Enter" &&
                          !e.shiftKey &&
                          composer.trim()
                        ) {
                          e.preventDefault();
                          onContinue({
                            sessionId: s.id,
                            prompt: composer.trim(),
                          });
                        }
                      }}
                    />
                    <InputGroupAddon
                      align="block-end"
                      className="justify-between"
                    >
                      <InputGroupText className="font-mono text-[.68rem]">
                        @ mention · Spawns a git worktree carrying forward this
                        session&apos;s findings
                      </InputGroupText>
                      <InputGroupButton
                        variant="default"
                        size="sm"
                        disabled={continuePending}
                        onClick={() =>
                          onContinue({
                            sessionId: s.id,
                            prompt: composer.trim() || undefined,
                          })
                        }
                      >
                        {continuePending ? (
                          <Spinner data-icon="inline-start" />
                        ) : (
                          <ArrowUpIcon data-icon="inline-start" />
                        )}
                        {continuePending
                          ? "Continuing..."
                          : "Continue in worktree"}
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                </div>
                {continueError ? (
                  <p className="mt-1.5 text-xs text-destructive">
                    {continueError.message}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
