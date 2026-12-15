import { describe, expect, test } from "vitest";
import {
  mergeTranscriptWindow,
  prependEarlierTranscriptPage,
  retainLiveTranscriptItems,
  type TranscriptPaginationState,
} from "./workbench-transcript";

interface FakeItem {
  id: string;
  text: string;
}

const item = (id: string, text = `Message ${id}`): FakeItem => ({ id, text });

describe("workbench transcript paging helpers", () => {
  test("keeps the start of an open thread when the live window advances", () => {
    const initial = retainLiveTranscriptItems(null, "thread-1", {
      items: [item("1"), item("2")],
      beforeEntryId: null,
      hasEarlier: false,
    });
    const next = {
      items: [item("2", "Updated"), item("3")],
      beforeEntryId: "1",
      hasEarlier: true,
    };
    expect(retainLiveTranscriptItems(initial, "thread-1", next)).toEqual({
      windowId: "thread-1",
      items: [item("1"), ...next.items],
      beforeEntryId: null,
      hasEarlier: false,
    });
  });

  test("allows paging across a gap after reconnecting", () => {
    const initial = retainLiveTranscriptItems(null, "thread-1", {
      items: [item("1")],
      beforeEntryId: null,
      hasEarlier: false,
    });
    const afterGap = {
      items: [item("4"), item("5")],
      beforeEntryId: "3",
      hasEarlier: true,
    };
    expect(retainLiveTranscriptItems(initial, "thread-1", afterGap)).toEqual({
      windowId: "thread-1",
      ...afterGap,
    });
  });

  test("prepends multiple older pages in chronological order and deduplicates overlapping live SSE items", () => {
    const live = {
      items: [item("51"), item("52"), item("53")],
      beforeEntryId: "50",
      hasEarlier: true,
    };
    let earlier: TranscriptPaginationState<FakeItem> | null = null;
    expect(mergeTranscriptWindow(earlier, "thread-1", live)).toEqual(live);
    earlier = prependEarlierTranscriptPage(earlier, "thread-1", {
      items: [item("31"), item("32"), item("51")],
      beforeEntryId: "30",
      hasEarlier: true,
    });

    const afterFirstPage = mergeTranscriptWindow(earlier, "thread-1", live);
    expect(afterFirstPage).toEqual({
      items: [item("31"), item("32"), item("51"), item("52"), item("53")],
      beforeEntryId: "30",
      hasEarlier: true,
    });

    earlier = prependEarlierTranscriptPage(earlier, "thread-1", {
      items: [item("1"), item("2"), item("31")],
      beforeEntryId: null,
      hasEarlier: false,
    });

    const afterSecondPage = mergeTranscriptWindow(earlier, "thread-1", {
      items: [item("52"), item("53"), item("54")],
      beforeEntryId: "51",
      hasEarlier: true,
    });
    expect(afterSecondPage).toEqual({
      items: [
        item("1"),
        item("2"),
        item("31"),
        item("32"),
        item("51"),
        item("52"),
        item("53"),
        item("54"),
      ],
      beforeEntryId: null,
      hasEarlier: false,
    });
  });

  test("ignores earlier pages belonging to another thread when switching threads", () => {
    const earlier = prependEarlierTranscriptPage<FakeItem>(null, "thread-1", {
      items: [item("1"), item("2")],
      beforeEntryId: null,
      hasEarlier: false,
    });

    const merged = mergeTranscriptWindow(earlier, "thread-2", {
      items: [item("100")],
      beforeEntryId: "99",
      hasEarlier: true,
    });
    expect(merged).toEqual({
      items: [item("100")],
      beforeEntryId: "99",
      hasEarlier: true,
    });
  });

  test("retains live entries without dropping items when SSE advances past the overlap boundary", () => {
    const initialLive = [item("51"), item("52"), item("53")];
    let earlier: TranscriptPaginationState<FakeItem> | null =
      prependEarlierTranscriptPage(
        null,
        "thread-1",
        {
          items: [item("49"), item("50")],
          beforeEntryId: "48",
          hasEarlier: true,
        },
        initialLive,
      );

    const sse1 = {
      items: [item("52"), item("53", "Updated 53"), item("54")],
      beforeEntryId: "51",
      hasEarlier: true,
    };
    earlier = retainLiveTranscriptItems(earlier, "thread-1", sse1);

    const sse2 = {
      items: [item("54", "Updated 54"), item("55"), item("56")],
      beforeEntryId: "53",
      hasEarlier: true,
    };
    earlier = retainLiveTranscriptItems(earlier, "thread-1", sse2);

    const merged = mergeTranscriptWindow(earlier, "thread-1", sse2);
    expect(merged).toEqual({
      items: [
        item("49"),
        item("50"),
        item("51"),
        item("52"),
        item("53", "Updated 53"),
        item("54", "Updated 54"),
        item("55"),
        item("56"),
      ],
      beforeEntryId: "48",
      hasEarlier: true,
    });
  });
});
