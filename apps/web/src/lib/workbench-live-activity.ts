import type {
  InteractiveActiveTool,
  InteractiveNestedTool,
} from "@concord/contracts";

export function groupNestedToolsByParent<T extends InteractiveNestedTool>(
  activeTools: readonly Pick<InteractiveActiveTool, "id">[],
  nestedTools: readonly T[] | undefined,
): {
  byParentId: Map<string, T[]>;
  orphanNestedTools: T[];
} {
  const byParentId = new Map<string, T[]>();
  const orphanNestedTools: T[] = [];
  if (!nestedTools || nestedTools.length === 0) {
    return { byParentId, orphanNestedTools };
  }

  const activeIds = new Set(activeTools.map((tool) => tool.id));
  const rootByNestedId = new Map<string, string>();

  for (const nested of nestedTools) {
    let rootId: string | undefined;
    if (activeIds.has(nested.parentCallId)) {
      rootId = nested.parentCallId;
    } else if (rootByNestedId.has(nested.parentCallId)) {
      rootId = rootByNestedId.get(nested.parentCallId);
    }

    if (rootId) {
      rootByNestedId.set(nested.id, rootId);
      const list = byParentId.get(rootId);
      if (list) {
        list.push(nested);
      } else {
        byParentId.set(rootId, [nested]);
      }
    } else {
      orphanNestedTools.push(nested);
    }
  }

  return { byParentId, orphanNestedTools };
}

function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(Math.round(durationMs / 100) / 10).toFixed(1)}s`;
}

export function formatNestedToolStatus(tool: InteractiveNestedTool): string {
  const duration =
    typeof tool.summary?.durationMs === "number"
      ? formatDurationMs(tool.summary.durationMs)
      : undefined;

  if (tool.summary?.isError) {
    return duration ? `failed · ${duration}` : "failed";
  }
  if (tool.status === "done") {
    return duration ? `done · ${duration}` : "done";
  }
  return tool.status;
}

export function formatRetryCountdown(atMs: number, nowMs: number): string {
  const remainingMs = atMs - nowMs;
  if (remainingMs <= 0) {
    return "Retrying now…";
  }
  const totalSeconds = Math.ceil(remainingMs / 1000);
  if (totalSeconds < 60) {
    return `Retrying in ${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0
    ? `Retrying in ${minutes}m ${seconds}s`
    : `Retrying in ${minutes}m`;
}
