import "fake-indexeddb/auto";
import { openDB } from "idb";
import { expect, test, vi } from "vitest";
import {
  clearFindingSend,
  FindingSendPendingError,
  findingSendKey,
  findingSendLifetimeMs,
  readFindingSend,
  writeFindingSend,
} from "./finding-request-retry";

test("keeps the original tab identity when session storage cannot copy it", () => {
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) =>
      key === "concord.finding-request-tab" ? "original" : null,
    setItem() {
      throw new DOMException("full", "QuotaExceededError");
    },
  });
  try {
    expect(findingSendKey("workspace", "user", "thread")).toBe(
      JSON.stringify(["original", "workspace", "user", "thread"]),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

function request(expiresAt = Date.now() + findingSendLifetimeMs) {
  return {
    expiresAt,
    data: {
      requestId: crypto.randomUUID(),
      finding: {
        findingId: crypto.randomUUID(),
        expectedHeadRevision: "a".repeat(40),
        expectedDecisionVersion: 1,
      },
    },
  };
}

test("recovers pending sends in place without copying or clearing another tab's writes", async () => {
  const legacy = await openDB("concord.finding-requests", 1, {
    upgrade(db) {
      db.createObjectStore("expiring-requests").createIndex(
        "expiresAt",
        "expiresAt",
      );
    },
  });
  const send = request();
  await legacy.put("expiring-requests", send, "pending");
  await legacy.put("expiring-requests", request(1), "expired");
  const put = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  try {
    expect(
      await Promise.all([
        readFindingSend("pending"),
        readFindingSend("pending"),
      ]),
    ).toEqual([send, send]);
    expect(put).not.toHaveBeenCalled();
    put.mockRestore();
    const later = request();
    await legacy.put("expiring-requests", later, "other-tab");
    await clearFindingSend("pending", send.data.requestId);
    expect(await readFindingSend("pending")).toBeNull();
    expect(await readFindingSend("other-tab")).toEqual(later);
    expect(await readFindingSend("expired")).toBeNull();
    expect(await legacy.count("expiring-requests")).toBe(1);
    await writeFindingSend("fresh", request());
    expect(await legacy.get("expiring-requests", "fresh")).toBeUndefined();
  } finally {
    put.mockRestore();
    legacy.close();
  }
});

test("concurrent finding requests leave exactly one recoverable send", async () => {
  const key = crypto.randomUUID();
  const sends = [request(), request()];
  const results = await Promise.allSettled(
    sends.map((send) => writeFindingSend(key, send)),
  );
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  const rejected = results.find((result) => result.status === "rejected");
  expect(rejected?.reason).toBeInstanceOf(FindingSendPendingError);
  expect(await readFindingSend(key)).toEqual(
    sends[results.findIndex((result) => result.status === "fulfilled")],
  );
});

test("late cleanup cannot discard a replacement for an expired request", async () => {
  const key = crypto.randomUUID();
  const expired = request(Date.now() - 1);
  const replacement = request();
  await writeFindingSend(key, expired);
  await writeFindingSend(key, replacement);
  await clearFindingSend(key, expired.data.requestId);
  expect(await readFindingSend(key)).toEqual(replacement);
  await clearFindingSend(key, replacement.data.requestId);
  expect(await readFindingSend(key)).toBeNull();
});

test("expired finding requests are not offered for retry", async () => {
  const key = crypto.randomUUID();
  await writeFindingSend(key, request(Date.now() - 1));
  expect(await readFindingSend(key)).toBeNull();
});
