export type WorkbenchStorySummary = {
  id?: string | null;
  path: string;
  title?: string | null;
};

export type WorkbenchSearchableThread = {
  id: string;
  title: string;
  branch: string;
  storyArtifactId?: string | null;
  storyPath?: string | null;
};

export type WorkbenchSearchableAnalysis = {
  id: string;
  instruction: string;
  origin: {
    kind: string;
    artifactId?: string;
  };
};

export type WorkbenchTrackableThread = {
  id: string;
  updatedAt: string;
  pendingQuestionCount: number;
  pendingApprovalCount: number;
};

export type ThreadSeenRecord = {
  seenAt: number;
  pendingQuestionCount: number;
  pendingApprovalCount: number;
};

export type ThreadSeenState = {
  initializedAt: number;
  threads: Record<string, ThreadSeenRecord>;
};

export type ThreadUnreadStatus = {
  unread: boolean;
  reason: "blocked" | "activity" | null;
};

const MAX_SEEN_THREADS = 200;

export function workbenchSeenStorageKey(
  userId: string,
  workspaceId: string,
): string {
  return `concord.workbench.seen.v1:${userId}:${workspaceId}`;
}

export function findLinkedStory(
  thread: Pick<WorkbenchSearchableThread, "storyArtifactId" | "storyPath">,
  stories: readonly WorkbenchStorySummary[],
): WorkbenchStorySummary | undefined {
  return stories.find(
    (story) =>
      (Boolean(story.id) && thread.storyArtifactId === story.id) ||
      (Boolean(thread.storyPath) && thread.storyPath === story.path),
  );
}

function matchesStoryQuery(
  story: WorkbenchStorySummary | undefined,
  query: string,
): boolean {
  if (!story) return false;
  if (story.title && story.title.toLowerCase().includes(query)) return true;
  return story.path.toLowerCase().includes(query);
}

export function matchesWorkbenchThreadSearch(
  thread: WorkbenchSearchableThread,
  rawQuery: string,
  stories: readonly WorkbenchStorySummary[],
): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  if (thread.title.toLowerCase().includes(query)) return true;
  if (thread.branch.toLowerCase().includes(query)) return true;
  if (thread.storyPath && thread.storyPath.toLowerCase().includes(query)) {
    return true;
  }
  return matchesStoryQuery(findLinkedStory(thread, stories), query);
}

export function matchesWorkbenchAnalysisSearch(
  session: WorkbenchSearchableAnalysis,
  rawQuery: string,
  stories: readonly WorkbenchStorySummary[],
): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  if (session.instruction.toLowerCase().includes(query)) return true;
  if (session.origin.kind === "artifact" && session.origin.artifactId) {
    const linkedStory = stories.find(
      (story) => story.id === session.origin.artifactId,
    );
    return matchesStoryQuery(linkedStory, query);
  }
  return false;
}

function parseIsoMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function createInitialWorkbenchSeenState(
  now = Date.now(),
): ThreadSeenState {
  return { initializedAt: now, threads: {} };
}

export function readWorkbenchSeenState(
  storage: Pick<Storage, "getItem"> | null | undefined,
  userId: string,
  workspaceId: string,
  now = Date.now(),
): ThreadSeenState {
  if (!storage || !userId || !workspaceId) {
    return createInitialWorkbenchSeenState(now);
  }
  try {
    const raw = storage.getItem(workbenchSeenStorageKey(userId, workspaceId));
    if (!raw) return createInitialWorkbenchSeenState(now);
    const parsed = JSON.parse(raw) as Partial<ThreadSeenState> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.initializedAt !== "number" ||
      !Number.isFinite(parsed.initializedAt)
    ) {
      return createInitialWorkbenchSeenState(now);
    }
    const threads: Record<string, ThreadSeenRecord> = {};
    if (parsed.threads && typeof parsed.threads === "object") {
      for (const [id, rec] of Object.entries(parsed.threads)) {
        if (
          rec &&
          typeof rec === "object" &&
          typeof rec.seenAt === "number" &&
          Number.isFinite(rec.seenAt) &&
          typeof rec.pendingQuestionCount === "number" &&
          typeof rec.pendingApprovalCount === "number"
        ) {
          threads[id] = {
            seenAt: rec.seenAt,
            pendingQuestionCount: Math.max(0, rec.pendingQuestionCount),
            pendingApprovalCount: Math.max(0, rec.pendingApprovalCount),
          };
        }
      }
    }
    return { initializedAt: parsed.initializedAt, threads };
  } catch {
    return createInitialWorkbenchSeenState(now);
  }
}

export function writeWorkbenchSeenState(
  storage: Pick<Storage, "setItem"> | null | undefined,
  userId: string,
  workspaceId: string,
  state: ThreadSeenState,
): void {
  if (!storage || !userId || !workspaceId) return;
  try {
    storage.setItem(
      workbenchSeenStorageKey(userId, workspaceId),
      JSON.stringify(state),
    );
  } catch {}
}

export function markWorkbenchThreadSeen(
  state: ThreadSeenState,
  thread: WorkbenchTrackableThread,
): ThreadSeenState {
  const updatedMs = parseIsoMs(thread.updatedAt);
  const existing = state.threads[thread.id];
  const nextSeenAt = Math.max(updatedMs, existing?.seenAt ?? 0);
  if (
    existing &&
    existing.seenAt >= updatedMs &&
    existing.pendingQuestionCount === thread.pendingQuestionCount &&
    existing.pendingApprovalCount === thread.pendingApprovalCount
  ) {
    return state;
  }
  const nextThreads: Record<string, ThreadSeenRecord> = {
    ...state.threads,
    [thread.id]: {
      seenAt: nextSeenAt,
      pendingQuestionCount: Math.max(0, thread.pendingQuestionCount),
      pendingApprovalCount: Math.max(0, thread.pendingApprovalCount),
    },
  };
  const entries = Object.entries(nextThreads);
  if (entries.length > MAX_SEEN_THREADS) {
    entries.sort((a, b) => b[1].seenAt - a[1].seenAt);
    const trimmed: Record<string, ThreadSeenRecord> = {};
    for (const [id, rec] of entries.slice(0, MAX_SEEN_THREADS)) {
      trimmed[id] = rec;
    }
    return { initializedAt: state.initializedAt, threads: trimmed };
  }
  return { initializedAt: state.initializedAt, threads: nextThreads };
}

export function getWorkbenchThreadUnreadState(
  thread: WorkbenchTrackableThread,
  state: ThreadSeenState,
  isSelected: boolean,
): ThreadUnreadStatus {
  if (isSelected) return { unread: false, reason: null };
  const updatedMs = parseIsoMs(thread.updatedAt);
  const hasBlocked =
    thread.pendingQuestionCount > 0 || thread.pendingApprovalCount > 0;
  const seen = state.threads[thread.id];
  if (seen) {
    if (
      thread.pendingQuestionCount > seen.pendingQuestionCount ||
      thread.pendingApprovalCount > seen.pendingApprovalCount
    ) {
      return { unread: true, reason: "blocked" };
    }
    if (updatedMs > seen.seenAt) {
      return { unread: true, reason: hasBlocked ? "blocked" : "activity" };
    }
    return { unread: false, reason: null };
  }
  if (hasBlocked) {
    return { unread: true, reason: "blocked" };
  }
  if (updatedMs > state.initializedAt) {
    return { unread: true, reason: "activity" };
  }
  return { unread: false, reason: null };
}
