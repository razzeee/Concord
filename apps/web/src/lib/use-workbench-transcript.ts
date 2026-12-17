import {
  workbenchThreadPresenceEventSchema,
  workbenchThreadStreamErrorSchema,
} from "@concord/contracts";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import * as concord from "@/api/generated/concord";
import {
  mergeTranscriptWindow,
  prependEarlierTranscriptPage,
  retainLiveTranscriptItems,
  type TranscriptPaginationState,
} from "@/lib/workbench-transcript";

type ThreadDetail = Awaited<
  ReturnType<typeof concord.getApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId>
>;
type ThreadView = ThreadDetail["view"];
type TranscriptItem = ThreadView["items"][number];
type LinkedMessagePage = Awaited<
  ReturnType<
    typeof concord.getApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdEntriesEntryId
  >
>;

export function useWorkbenchTranscript({
  workspaceId,
  threadId,
  profileUnavailable,
  detail,
  detailUpdatedAt,
  detailKey,
  threadsKey,
  linkedMessage,
}: {
  workspaceId: string;
  threadId: string | null;
  profileUnavailable: boolean;
  detail: ThreadDetail | undefined;
  detailUpdatedAt: number;
  detailKey: QueryKey;
  threadsKey: QueryKey;
  linkedMessage:
    { key: string; page: LinkedMessagePage | undefined } | undefined;
}) {
  const client = useQueryClient();
  const showingLinkedMessage = Boolean(linkedMessage);
  const [liveView, setLiveView] = useState<{
    threadId: string;
    view: ThreadView;
    receivedAt: number;
  } | null>(null);
  const [livePresence, setLivePresence] = useState<{
    threadId: string;
    viewers: ThreadDetail["viewers"];
  } | null>(null);
  const [earlierTranscript, setEarlierTranscript] =
    useState<TranscriptPaginationState<TranscriptItem> | null>(null);
  const [streamState, setStreamState] = useState<
    "connecting" | "connected" | "reconnecting" | "error"
  >("connecting");
  const [streamError, setStreamError] = useState<string | null>(null);
  const [streamNonce, setStreamNonce] = useState(0);
  const streamEnabled =
    !profileUnavailable &&
    !!detail &&
    !detail.worktreeUnavailable &&
    !detail.thread.profileRestriction;

  const isCurrentSubscription = useEffectEvent(
    (key: QueryKey, nonce: number) => {
      return key === detailKey && nonce === streamNonce && streamEnabled;
    },
  );
  const invalidateThreadList = useEffectEvent(() =>
    client.invalidateQueries({ queryKey: threadsKey }),
  );

  const detailView = detail?.view;
  useEffect(() => {
    if (!threadId || profileUnavailable || showingLinkedMessage || !detailView)
      return;
    setEarlierTranscript((prev) =>
      retainLiveTranscriptItems(prev, threadId, detailView),
    );
  }, [threadId, profileUnavailable, showingLinkedMessage, detailView]);

  useEffect(() => {
    setLiveView(null);
    setLivePresence(null);
    setStreamError(null);
    setStreamState(threadId && streamEnabled ? "connecting" : "connected");
    if (!threadId || !streamEnabled) return;
    let disconnected = false;
    let closedForError = false;
    const isCurrent = () => isCurrentSubscription(detailKey, streamNonce);
    const refetchDetail = () =>
      client.refetchQueries({ queryKey: detailKey, exact: true });
    const source = new EventSource(
      concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdStreamUrl(
        workspaceId,
        threadId,
      ),
      { withCredentials: true },
    );
    const handleUpdate = (event: MessageEvent<string>) => {
      if (!isCurrent()) return;
      try {
        const parsed = JSON.parse(event.data) as ThreadView;
        disconnected = false;
        setStreamState("connected");
        setStreamError(null);
        setLiveView({ threadId, view: parsed, receivedAt: Date.now() });
        if (!showingLinkedMessage) {
          setEarlierTranscript((prev) =>
            retainLiveTranscriptItems(prev, threadId, parsed),
          );
        }
        if (!parsed.busy && !parsed.compacting)
          void client.invalidateQueries({ queryKey: detailKey });
      } catch {
        setStreamError("Received malformed live update payload.");
        void refetchDetail();
      }
    };
    const refreshIssues = () => {
      void client.invalidateQueries({
        queryKey:
          concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPrStackQueryKey(
            workspaceId,
            threadId,
          ),
      });
      void client.invalidateQueries({
        queryKey: concord.getGetApiWorkspacesWorkspaceIdForgeIssuesQueryKey(
          workspaceId,
          { kind: "thread", id: threadId },
        ),
      });
    };
    const handleThreadUpdated = () => {
      if (!isCurrent()) return;
      refreshIssues();
      void client.invalidateQueries({
        queryKey:
          concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdSkillsQueryKey(
            workspaceId,
            threadId,
          ),
      });
      void client.invalidateQueries({
        queryKey:
          concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdToolsQueryKey(
            workspaceId,
            threadId,
          ),
      });
      void client.invalidateQueries({
        queryKey:
          concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPreviewEvidenceQueryKey(
            workspaceId,
            threadId,
          ),
      });
      void client.invalidateQueries({ queryKey: detailKey });
      void invalidateThreadList();
    };
    const handlePresence = (event: MessageEvent<string>) => {
      if (!isCurrent()) return;
      try {
        const parsed = workbenchThreadPresenceEventSchema.safeParse(
          JSON.parse(event.data),
        );
        if (parsed.success && parsed.data.threadId === threadId) {
          setLivePresence({ threadId, viewers: parsed.data.viewers });
        }
      } catch {}
    };
    const handleStreamError = (event: MessageEvent<string>) => {
      if (!isCurrent()) return;
      refreshIssues();
      try {
        const { message, recoverable } = workbenchThreadStreamErrorSchema.parse(
          JSON.parse(event.data),
        );
        setStreamError(message.trim() || "Live update stream error");
        disconnected = true;
        if (!recoverable) {
          closedForError = true;
          setStreamState("error");
          source.close();
        } else {
          setStreamState("reconnecting");
        }
      } catch {
        setStreamError("Live update stream error");
        disconnected = true;
        setStreamState("reconnecting");
      }
      void refetchDetail();
    };
    source.onopen = () => {
      if (!isCurrent()) return;
      const recovering = disconnected;
      refreshIssues();
      disconnected = false;
      setStreamState("connected");
      setStreamError(null);
      if (recovering) void refetchDetail();
    };
    source.addEventListener("update", handleUpdate as EventListener);
    source.addEventListener("thread_updated", handleThreadUpdated);
    source.addEventListener("presence", handlePresence as EventListener);
    source.addEventListener("stream_error", handleStreamError as EventListener);
    source.onerror = () => {
      if (!isCurrent() || closedForError) return;
      refreshIssues();
      disconnected = true;
      if (source.readyState === EventSource.CLOSED) {
        setStreamState("error");
        setStreamError((prev) => prev ?? "Live update stream closed.");
      } else {
        setStreamState("reconnecting");
      }
      void refetchDetail();
    };
    const handleVisibilityChange = () => {
      if (
        !isCurrent() ||
        document.visibilityState !== "visible" ||
        closedForError
      )
        return;
      if (source.readyState === EventSource.CLOSED) {
        setStreamNonce((nonce) => nonce + 1);
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      source.removeEventListener("update", handleUpdate as EventListener);
      source.removeEventListener("thread_updated", handleThreadUpdated);
      source.removeEventListener("presence", handlePresence as EventListener);
      source.removeEventListener(
        "stream_error",
        handleStreamError as EventListener,
      );
      source.close();
    };
  }, [
    workspaceId,
    threadId,
    client,
    detailKey,
    streamNonce,
    streamEnabled,
    showingLinkedMessage,
  ]);

  const currentLiveView =
    streamEnabled && liveView?.threadId === threadId ? liveView : null;
  const view =
    currentLiveView && currentLiveView.receivedAt >= detailUpdatedAt
      ? currentLiveView.view
      : (detail?.view ?? currentLiveView?.view ?? null);
  const viewers =
    !profileUnavailable && livePresence?.threadId === threadId
      ? livePresence.viewers
      : (detail?.viewers ?? []);
  const transcriptView = linkedMessage ? (linkedMessage.page ?? null) : view;
  const windowId =
    threadId && linkedMessage ? `${threadId}:${linkedMessage.key}` : threadId;
  const transcript = useMemo(
    () =>
      mergeTranscriptWindow(
        profileUnavailable ? null : earlierTranscript,
        windowId,
        transcriptView,
      ),
    [profileUnavailable, earlierTranscript, windowId, transcriptView],
  );
  const [earlierRequest, setEarlierRequest] = useState<{
    windowId: string;
    before: string;
  } | null>(null);
  const earlierCursor =
    !profileUnavailable && earlierRequest?.windowId === windowId
      ? earlierRequest.before
      : undefined;
  const earlierPage =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdEntries(
      workspaceId,
      threadId ?? "",
      earlierCursor ? { before: earlierCursor, limit: 50 } : undefined,
      { query: { enabled: Boolean(earlierCursor) } },
    );
  const transcriptItems = useEffectEvent(() => transcriptView?.items ?? []);
  const page =
    earlierPage.isSuccess && earlierPage.fetchStatus === "idle"
      ? earlierPage.data
      : undefined;
  useEffect(() => {
    if (!windowId || !earlierCursor || !page) return;
    const items = transcriptItems();
    setEarlierTranscript((prev) =>
      prependEarlierTranscriptPage(prev, windowId, page, items),
    );
    setEarlierRequest(null);
  }, [windowId, earlierCursor, page]);

  const loadingEarlier =
    Boolean(earlierCursor) &&
    (!earlierPage.isError || earlierPage.fetchStatus !== "idle");
  const loadEarlierError =
    earlierCursor && !loadingEarlier && earlierPage.isError
      ? earlierPage.error instanceof Error
        ? earlierPage.error.message
        : "Failed to load earlier messages."
      : null;

  function loadEarlier() {
    const cursor = transcript.beforeEntryId;
    if (!windowId || !cursor || loadingEarlier || profileUnavailable) return;
    if (earlierCursor === cursor) void earlierPage.refetch();
    else setEarlierRequest({ windowId, before: cursor });
  }

  function reconnect() {
    setStreamError(null);
    setStreamNonce((nonce) => nonce + 1);
    void client.refetchQueries({ queryKey: detailKey, exact: true });
  }

  return {
    view,
    viewers,
    transcript,
    liveActivity: showingLinkedMessage ? null : view,
    streamState,
    streamError,
    reconnect,
    loadingEarlier,
    loadEarlierError,
    loadEarlier,
  };
}
