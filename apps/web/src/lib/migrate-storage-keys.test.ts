import { afterEach, expect, test, vi } from "vitest";
import { migrateStorageKeys } from "./migrate-storage-keys";
import {
  localEdits,
  forgetEdit,
  submissionPending,
} from "./local-context-edit";

afterEach(() => vi.unstubAllGlobals());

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

function draftStorage() {
  const values: Record<string, string> = { [legacy]: snapshot("Recovered", 1) };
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
  vi.stubGlobal("window", new EventTarget());
  return storage;
}

test("a full store still allows finding and discarding the original draft", () => {
  const storage = draftStorage();
  storage.setItem(`concord:submission:w:u:${id}`, '{"pending":true}');
  vi.spyOn(storage, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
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
  let full = true;
  const storage = Object.assign(values, {
    getItem: (key: string) => values[key] ?? null,
    setItem(key: string, value: string) {
      if (full && key.endsWith("-tab")) throw new Error("quota");
      values[key] = value;
    },
    removeItem(key: string) {
      delete values[key];
    },
  });
  migrateStorageKeys(storage);
  expect(values["werkli.sidebar.collapsed"]).toBe("false");
  expect(values["concord.finding-request-tab"]).toBe("tab");
  expect(values['["werkli.browser-check","concord"]']).toBe("check");
  storage.removeItem("werkli.sidebar.collapsed");
  full = false;
  migrateStorageKeys(storage);
  expect(values["werkli.sidebar.collapsed"]).toBeUndefined();
  expect(values["werkli.finding-request-tab"]).toBe("tab");
  expect(values["concord.other"]).toBe("untouched");
});
