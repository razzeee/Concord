import { workbenchThreadNextCursorHeader } from "@concord/contracts";
import { getApiWorkspacesWorkspaceIdWorkbenchThreads } from "@/api/generated/concord";
import type { GetApiWorkspacesWorkspaceIdWorkbenchThreadsParams } from "@/api/generated/models";

export function parseDiffMode(value: unknown) {
  return value === "split" || value === "full" ? value : undefined;
}

export function latestThreadSearch({
  diff,
}: {
  diff?: ReturnType<typeof parseDiffMode>;
}) {
  return { diff };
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
