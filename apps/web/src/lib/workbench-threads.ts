import { workbenchThreadNextCursorHeader } from "@concord/contracts";
import type { HistoryState, RouterHistory } from "@tanstack/react-router";
import { getApiWorkspacesWorkspaceIdWorkbenchThreads } from "@/api/generated/concord";
import type { GetApiWorkspacesWorkspaceIdWorkbenchThreadsParams } from "@/api/generated/models";

export function parseDiffMode(value: unknown) {
  return value === "split" || value === "full" ? value : undefined;
}

export const latestThreadNavigation = {
  search: ({ diff }: { diff?: ReturnType<typeof parseDiffMode> }) => ({ diff }),
  state: ({ diffFromThread = false }: HistoryState) => ({ diffFromThread }),
  replace: true,
};

export function watchDiffReturn(history: RouterHistory, onReturn: () => void) {
  const { pathname, state } = history.location;
  if (!state.diffFromThread || !history.canGoBack()) return;
  const unsubscribe = history.subscribe(({ action, location }) => {
    if (action.type === "REPLACE") return;
    unsubscribe();
    if (action.type === "BACK" && location.pathname === pathname) onReturn();
  });
  return unsubscribe;
}

export async function loadWorkbenchThreads(
  workspaceId: string,
  params: GetApiWorkspacesWorkspaceIdWorkbenchThreadsParams,
  signal: AbortSignal,
) {
  const threads = [];
  let cursor: string | null = null;
  do {
    const page = await getApiWorkspacesWorkspaceIdWorkbenchThreads(
      workspaceId,
      cursor ? { ...params, cursor } : params,
      {
        signal,
        onHeaders(headers) {
          cursor = headers.get(workbenchThreadNextCursorHeader);
        },
      },
    );
    threads.push(...page);
  } while (cursor);
  return threads;
}
