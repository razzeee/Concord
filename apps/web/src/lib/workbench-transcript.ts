import type { WorkbenchThreadSummary } from "@concord/contracts";

export function canReadTranscript(
  thread: Pick<
    WorkbenchThreadSummary,
    "canReadTranscript" | "profileRestriction"
  >,
) {
  return thread.canReadTranscript ?? !thread.profileRestriction;
}

export interface TranscriptPaginationState<TItem extends { id: string }> {
  windowId: string;
  items: TItem[];
  beforeEntryId: string | null;
  hasEarlier: boolean;
}

export interface TranscriptPagePayload<TItem extends { id: string }> {
  items: readonly TItem[];
  beforeEntryId: string | null;
  hasEarlier: boolean;
}

function dedupeOrderedItems<TItem extends { id: string }>(
  batches: readonly (readonly TItem[])[],
): TItem[] {
  const indexById = new Map<string, number>();
  const merged: TItem[] = [];
  for (const batch of batches) {
    for (const item of batch) {
      const existingIndex = indexById.get(item.id);
      if (existingIndex !== undefined) {
        merged[existingIndex] = item;
        continue;
      }
      indexById.set(item.id, merged.length);
      merged.push(item);
    }
  }
  return merged;
}

export function prependEarlierTranscriptPage<TItem extends { id: string }>(
  current: TranscriptPaginationState<TItem> | null,
  windowId: string,
  page: TranscriptPagePayload<TItem>,
  liveItems?: readonly TItem[],
): TranscriptPaginationState<TItem> {
  const existing = current?.windowId === windowId ? current.items : [];
  const batches: (readonly TItem[])[] = [page.items, existing];
  if (liveItems && liveItems.length > 0) {
    batches.push(liveItems);
  }
  return {
    windowId,
    items: dedupeOrderedItems(batches),
    beforeEntryId: page.beforeEntryId,
    hasEarlier: Boolean(page.hasEarlier && page.beforeEntryId),
  };
}

export function retainLiveTranscriptItems<TItem extends { id: string }>(
  current: TranscriptPaginationState<TItem> | null,
  windowId: string,
  liveView: TranscriptPagePayload<TItem>,
): TranscriptPaginationState<TItem> {
  const first = liveView.items[0];
  const contiguous =
    current?.windowId === windowId &&
    current.items.length > 0 &&
    (!first ||
      current.items.at(-1)?.id === liveView.beforeEntryId ||
      current.items.some((item) => item.id === first.id));
  return {
    windowId,
    ...mergeTranscriptWindow(contiguous ? current : null, windowId, liveView),
  };
}

export function mergeTranscriptWindow<TItem extends { id: string }>(
  earlier: TranscriptPaginationState<TItem> | null,
  windowId: string | null,
  liveView: {
    items: readonly TItem[];
    beforeEntryId?: string | null;
    hasEarlier?: boolean;
  } | null,
): {
  items: TItem[];
  beforeEntryId: string | null;
  hasEarlier: boolean;
} {
  const activeEarlier = earlier?.windowId === windowId ? earlier : null;
  if (!liveView) {
    if (activeEarlier) {
      return {
        items: activeEarlier.items,
        beforeEntryId: activeEarlier.beforeEntryId,
        hasEarlier: activeEarlier.hasEarlier,
      };
    }
    return { items: [], beforeEntryId: null, hasEarlier: false };
  }
  if (activeEarlier) {
    return {
      items: dedupeOrderedItems([activeEarlier.items, liveView.items]),
      beforeEntryId: activeEarlier.beforeEntryId,
      hasEarlier: activeEarlier.hasEarlier,
    };
  }
  const beforeEntryId = liveView.beforeEntryId ?? null;
  return {
    items: [...liveView.items],
    beforeEntryId,
    hasEarlier: Boolean(liveView.hasEarlier && beforeEntryId),
  };
}
