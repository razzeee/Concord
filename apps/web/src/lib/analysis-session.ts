import * as concord from "@/api/generated/concord";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AnalysisSessionEvent } from "@concord/contracts";
import { ApiError } from "@/lib/api-client";

const STREAM_EVENT_TYPES = [
  "lifecycle",
  "progress",
  "conversation",
  "finding",
  "failure",
] as const;

const ACTIVE_STATUSES = new Set(["queued", "running", "waiting_for_approval"]);

export function isAnalysisSessionActive(status: string | undefined): boolean {
  return Boolean(status && ACTIVE_STATUSES.has(status));
}

export function mergeAnalysisEvents(
  current: AnalysisSessionEvent[],
  incoming: AnalysisSessionEvent[],
): AnalysisSessionEvent[] {
  const byId = new Map(current.map((event) => [event.id, event]));
  for (const event of incoming) byId.set(event.id, event);
  return [...byId.values()].toSorted(
    (left, right) => right.sequence - left.sequence || right.id - left.id,
  );
}

export function useAnalysisSessionStream({
  workspaceId,
  sessionId,
  initialEvents,
  enabled,
  onLifecycleEvent,
}: {
  workspaceId: string;
  sessionId: string;
  initialEvents: AnalysisSessionEvent[];
  enabled: boolean;
  onLifecycleEvent?: () => void;
}): AnalysisSessionEvent[] {
  const client = useQueryClient();
  const [streamed, setStreamed] = useState<{
    sessionId: string;
    events: AnalysisSessionEvent[];
  }>({ sessionId, events: [] });

  useEffect(() => {
    if (!enabled || !sessionId) return;
    const detailKey =
      concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdQueryKey(
        workspaceId,
        sessionId,
      );
    const sessionsKey =
      concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsQueryKey(
        workspaceId,
      );
    const source = new EventSource(
      concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdEventsUrl(
        workspaceId,
        sessionId,
      ),
      { withCredentials: true },
    );
    const receive = (message: MessageEvent<string>) => {
      try {
        const event = JSON.parse(message.data) as AnalysisSessionEvent;
        setStreamed((current) => ({
          sessionId,
          events: mergeAnalysisEvents(
            current.sessionId === sessionId ? current.events : [],
            [event],
          ),
        }));
        if (event.type === "lifecycle") onLifecycleEvent?.();
        void client.invalidateQueries({ queryKey: detailKey });
        void client.invalidateQueries({ queryKey: sessionsKey, exact: true });
      } catch {
        return;
      }
    };
    for (const type of STREAM_EVENT_TYPES)
      source.addEventListener(type, receive as EventListener);
    source.onerror = () => {
      void concord.getApiSession().catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) {
          client.clear();
          window.location.assign("/login");
        }
      });
    };
    return () => source.close();
  }, [client, enabled, onLifecycleEvent, sessionId, workspaceId]);

  return useMemo(
    () =>
      mergeAnalysisEvents(
        initialEvents,
        streamed.sessionId === sessionId ? streamed.events : [],
      ),
    [initialEvents, sessionId, streamed],
  );
}

export function useAnalysisSessionActions({
  onRefresh,
  onRestarted,
}: {
  onRefresh: () => void | Promise<unknown>;
  onRestarted: (sessionId: string) => void | Promise<unknown>;
}) {
  const cancel =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdCancel({
      mutation: { onSuccess: () => void onRefresh() },
    });
  const retry =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdRetry({
      mutation: { onSuccess: () => void onRefresh() },
    });
  const restart =
    concord.usePostApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdRestart({
      mutation: {
        onSuccess: ({ session }) => void onRestarted(session.id),
      },
    });
  const transition = cancel.submittedAt > retry.submittedAt ? cancel : retry;
  return { cancel, retry, restart, transition };
}
