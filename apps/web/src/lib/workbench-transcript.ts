export interface TranscriptPaginationState<TItem extends { id: string }> {
  threadId: string;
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
  threadId: string,
  page: TranscriptPagePayload<TItem>,
  liveItems?: readonly TItem[],
): TranscriptPaginationState<TItem> {
  const existing =
    current && current.threadId === threadId ? current.items : [];
  const batches: (readonly TItem[])[] = [page.items, existing];
  if (liveItems && liveItems.length > 0) {
    batches.push(liveItems);
  }
  return {
    threadId,
    items: dedupeOrderedItems(batches),
    beforeEntryId: page.beforeEntryId,
    hasEarlier: Boolean(page.hasEarlier && page.beforeEntryId),
  };
}

export function retainLiveTranscriptItems<TItem extends { id: string }>(
  current: TranscriptPaginationState<TItem> | null,
  threadId: string | null,
  liveItems: readonly TItem[],
): TranscriptPaginationState<TItem> | null {
  if (!current || !threadId || current.threadId !== threadId) {
    return current;
  }
  if (liveItems.length === 0) {
    return current;
  }
  return {
    ...current,
    items: dedupeOrderedItems([current.items, liveItems]),
  };
}

export function mergeTranscriptWindow<TItem extends { id: string }>(
  earlier: TranscriptPaginationState<TItem> | null,
  threadId: string | null,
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
  const activeEarlier =
    earlier && threadId && earlier.threadId === threadId ? earlier : null;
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
