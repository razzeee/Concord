import { sessionKey } from "./storage-key";
import { afterEach, expect, test, vi } from "vitest";
import { migrateStorageKeys } from "./migrate-storage-keys";
import {
  clearSubmission,
  discardEdit,
  rememberEdit,
  recoverableEdits,
  submitting,
  retainedInputs,
  localEdits,
  forgetEdit,
  submissionPending,
} from "./local-context-edit";

vi.mock("@/components/ui/toast", () => ({ toast: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const id = crypto.randomUUID();
const legacy = `concord:context-edit:1:w:u:${id}`;
const current = legacy.replace("concord", "werkli");
function snapshot(title: string, savedAt: number) {
  return JSON.stringify({
    savedAt,
    edit: {
      requestId: id,
      existing: true,
      path: "context/product/stories/refunds.md",
      baseRevision: "a".repeat(40),
      artifact: {
        id: "refunds",
        type: "story",
        title,
        status: "proposed",
        owners: ["author@example.com"],
        capabilities: ["product"],
        relationships: [],
        markdown: "Refund the order.",
      },
    },
  });
}

function draftStorage(
  values: Record<string, string> = { [legacy]: snapshot("Recovered", 1) },
) {
  const storage = Object.assign(values, {
    getItem: (key: string) => values[key] ?? null,
    setItem(key: string, value: string) {
      values[key] = value;
    },
    removeItem(key: string) {
      delete values[key];
    },
  });
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: { search: "" } }),
  );
  return storage;
}

function conflictingDrafts() {
  const storage = draftStorage();
  storage.setItem(current, snapshot("Current", 2));
  return storage;
}

function blockWrites(storage: ReturnType<typeof draftStorage>) {
  return vi.spyOn(storage, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
}

test("discard waits until the other draft has a persistent recovery link", () => {
  const storage = conflictingDrafts();
  const quota = blockWrites(storage);
  migrateStorageKeys(storage);
  const [active, copy] = localEdits("w", "u");
  expect(forgetEdit("w", "u", id, active!.snapshot)).toBe(false);
  quota.mockRestore();
  migrateStorageKeys(storage);
  expect(forgetEdit("w", "u", id, active!.snapshot)).toBe(true);
  migrateStorageKeys(storage);
  expect(localEdits("w", "u").map((entry) => entry.storageId)).toEqual([
    copy!.storageId,
  ]);
});

test("a full store still allows finding and discarding the original draft", () => {
  const storage = draftStorage();
  storage.setItem(`concord:submission:w:u:${id}`, '{"pending":true}');
  blockWrites(storage);
  migrateStorageKeys(storage);
  expect(submissionPending("w", "u", id)).toBe('{"pending":true}');
  const [entry] = localEdits("w", "u");
  expect(entry?.storageId).toBe(id);
  expect(forgetEdit("w", "u", id, entry!.snapshot)).toBe(true);
  expect(storage.getItem(legacy)).toBeNull();
});

test("a conflicting draft becomes a separate recoverable edit after a failed copy", () => {
  const storage = draftStorage();
  vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  migrateStorageKeys(storage);
  storage.setItem(current, snapshot("Current", 2));
  migrateStorageKeys(storage);
  migrateStorageKeys(storage);
  const edits = localEdits("w", "u");
  expect(edits.map(({ edit }) => edit.artifact.title)).toEqual([
    "Current",
    "Recovered",
  ]);
  expect(edits[1]?.storageId).not.toBe(id);
  expect(edits[1]?.edit.requestId).toBe(edits[1]?.storageId);
  expect(storage.getItem(legacy)).toBeNull();
  storage.removeItem(current);
  migrateStorageKeys(storage);
  expect(storage.getItem(current)).toBeNull();
});

test("moves structured keys, respects newer edits and retries failed writes", () => {
  const values: Record<string, string> = {
    '["concord.browser-check","concord"]': "check",
    "concord.sidebar.collapsed": "true",
    "werkli.sidebar.collapsed": "false",
    "concord.finding-request-tab": "tab",
    "concord.other": "untouched",
  };
  const storage = draftStorage(values);
  const write = storage.setItem;
  vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
    if (key.endsWith("-tab")) throw new Error("quota");
    write(key, value);
  });
  migrateStorageKeys(storage);
  expect(values["werkli.sidebar.collapsed"]).toBe("false");
  expect(values["concord.finding-request-tab"]).toBe("tab");
  expect(values['["werkli.browser-check","concord"]']).toBe("check");
  storage.removeItem("werkli.sidebar.collapsed");
  vi.restoreAllMocks();
  migrateStorageKeys(storage);
  expect(values["werkli.sidebar.collapsed"]).toBeUndefined();
  expect(values["werkli.finding-request-tab"]).toBe("tab");
  expect(values["concord.other"]).toBe("untouched");
});

test("both drafts remain available when the conflicting copy never fits", () => {
  const storage = conflictingDrafts();
  blockWrites(storage);
  migrateStorageKeys(storage);
  const edits = localEdits("w", "u");
  expect(edits.map(({ edit }) => edit.artifact.title)).toEqual([
    "Current",
    "Recovered",
  ]);
  const copy = edits[1]!;
  expect(copy.edit.requestId).not.toBe(id);
  expect(forgetEdit("w", "u", copy.storageId, copy.snapshot)).toBe(true);
  expect(storage.getItem(legacy)).toBeNull();
  expect(storage.getItem(current)).toBe(snapshot("Current", 2));
});

function attempt(
  title: string,
  flags: { saved?: boolean; reverted?: boolean } = {},
) {
  return JSON.stringify({
    ...JSON.parse(snapshot(title, 1)),
    attemptId: crypto.randomUUID(),
    ...flags,
  });
}

function conflictingReceipts(earlier: string) {
  const storage = draftStorage({});
  const receipt = attempt("Current");
  storage.setItem(`concord:submission:w:u:${id}`, earlier);
  storage.setItem(`werkli:submission:w:u:${id}`, receipt);
  return { storage, receipt };
}

test("an interrupted publication keeps its receipt without blocking recovery", () => {
  const storage = draftStorage();
  const receipt = attempt("Pending");
  storage.setItem(`concord:submission:w:u:${id}`, receipt);
  storage.setItem(`concord:submitting:${id}`, crypto.randomUUID());
  migrateStorageKeys(storage);
  expect(submitting(id)).toBe(false);
  expect(submissionPending("w", "u", id)).toBe(receipt);
});

test("an in-place edit keeps its recovery link after reload", () => {
  const storage = conflictingDrafts();
  const write = storage.setItem;
  vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
    if (key !== legacy) throw new DOMException("full", "QuotaExceededError");
    write(key, value);
  });
  migrateStorageKeys(storage);
  const copy = localEdits("w", "u")[1]!;
  copy.edit.artifact.title = "Short";
  expect(
    rememberEdit("w", "u", copy.edit, copy.storageId, {
      lastSnapshot: { current: copy.snapshot },
    }),
  ).toBe(true);
  const reloaded = draftStorage({
    [legacy]: storage.getItem(legacy)!,
    [current]: storage.getItem(current)!,
  });
  migrateStorageKeys(reloaded);
  expect(localEdits("w", "u")[0]).toMatchObject({
    storageId: copy.storageId,
    edit: { requestId: copy.storageId, artifact: { title: "Short" } },
  });
});

test.each(["saved", "reverted"])(
  "a conflicting %s receipt does not become an unsaved edit",
  (flag) => {
    const { storage } = conflictingReceipts(
      attempt("Earlier", { [flag]: true }),
    );
    const quota = blockWrites(storage);
    migrateStorageKeys(storage);
    expect(quota).not.toHaveBeenCalled();
    expect(clearSubmission("w", "u", id)).toBe(true);
    expect(localEdits("w", "u")).toEqual([]);
    expect(recoverableEdits("w", "u")).toEqual([]);
  },
);

test.each(["confirm", "discard"])(
  "conflicting receipts stay resolved after %s and reload",
  (action) => {
    const { storage, receipt } = conflictingReceipts(attempt("Earlier"));
    const resolve = () =>
      action === "confirm"
        ? clearSubmission("w", "u", id)
        : discardEdit("w", "u", JSON.parse(receipt).attemptId, receipt);
    const quota = blockWrites(storage);
    migrateStorageKeys(storage);
    expect(resolve()).toBe(false);
    expect(submissionPending("w", "u", id)).toBe(receipt);
    quota.mockRestore();
    migrateStorageKeys(storage);
    expect(resolve()).toBe(true);
    migrateStorageKeys(storage);
    expect(submissionPending("w", "u", id)).toBeNull();
    const [copy] = localEdits("w", "u");
    expect(copy?.edit.artifact.title).toBe("Earlier");
    expect(copy?.edit.requestId).not.toBe(id);
  },
);

test("reads both review histories", () => {
  const storage = draftStorage();
  const review = `concord:review-input:w:u:${id}`;
  const input = { id, updatedAt: new Date().toISOString(), input: "first" };
  storage.setItem(review, JSON.stringify([input]));
  storage.setItem(
    review.replace("concord:", "werkli:"),
    JSON.stringify([{ ...input, id: crypto.randomUUID(), input: "second" }]),
  );
  migrateStorageKeys(storage);
  expect(retainedInputs("w", "u", id).map((entry) => entry.input)).toEqual([
    "second",
    "first",
  ]);
});

test.each(["analysis-continuations", "browser-check"])(
  "keeps %s retries until resolved when storage is full",
  (name) => {
    const key = JSON.stringify([`werkli.${name}`, "workspace"]);
    const old = key.replace("werkli", "concord");
    const storage = draftStorage({ [old]: "pending" });
    vi.stubGlobal("sessionStorage", storage);
    const quota = blockWrites(storage);
    migrateStorageKeys(storage);
    expect(storage.getItem(sessionKey(key))).toBe("pending");
    storage.removeItem(sessionKey(key));
    quota.mockRestore();
    migrateStorageKeys(storage);
    expect(storage.getItem(sessionKey(key))).toBeNull();
  },
);
