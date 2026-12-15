import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  linkedSearchResults,
  pinnedDetailPage,
  workbenchDetailPage,
} from "./workbench-actions.js";

test("a diff continuation rejects a changed revision", () => {
  const diff = { headRevision: "a".repeat(40), patch: "+code\n".repeat(5000) };
  const first = pinnedDetailPage(diff, 0, undefined);
  if (!first.ok) throw new Error(first.message);
  const { resultDigest, nextTextOffset } = first.data as {
    resultDigest: string;
    nextTextOffset: number;
  };
  expect(nextTextOffset).toBeGreaterThan(0);
  expect(pinnedDetailPage(diff, nextTextOffset, resultDigest)).toMatchObject({
    ok: true,
    data: { text: expect.any(String) },
  });
  expect(
    pinnedDetailPage(
      { ...diff, headRevision: "b".repeat(40) },
      nextTextOffset,
      resultDigest,
    ),
  ).toMatchObject({ ok: false });
});

test("Workbench search links open the exact entry and resume at the first omitted match", () => {
  const linkId = `3.${"f".repeat(64)}`;
  const entry = {
    entryId: "3",
    linkId,
    kind: "user",
    speaker: "Ada",
    passage: "電".repeat(240),
    timestamp: new Date().toISOString(),
    thread: {
      id: randomUUID(),
      number: 42,
      title: "Billing",
      status: "active",
      scheduled: false,
    },
  };
  const page = linkedSearchResults(
    { items: Array(30).fill(entry), total: 36, complete: true },
    new URL("https://example.test/team/"),
    6,
  );
  expect(page.items[0]?.url).toBe(
    `https://example.test/team/workbench/42?message=${linkId}`,
  );
  expect(page.items.length).toBeLessThan(30);
  expect(page.nextOffset).toBe(6 + page.items.length);
  expect(Buffer.byteLength(JSON.stringify(page, null, 2))).toBeLessThan(20480);
});

test("large Workbench detail pages preserve the full document and redact before splitting", () => {
  const draft = { body: "📄".repeat(13000) + " concord_pat_private" };
  let offset = 0;
  let text = "";
  do {
    const page = workbenchDetailPage(draft, offset) as {
      text: string;
      nextTextOffset?: number;
    };
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(20480);
    text += page.text;
    offset = page.nextTextOffset ?? 0;
  } while (offset);
  expect(JSON.parse(text)).toEqual({
    body: "📄".repeat(13000) + " [REDACTED]",
  });
});
