import { expect, test } from "vitest";
import { migrateStorageKeys } from "./migrate-storage-keys";

test("moves structured keys, respects newer edits and retries failed writes", () => {
  const values: Record<string, string> = {
    '["concord.browser-check","concord"]': "check",
    "concord:context-edit:1:id": "old",
    "werkli:context-edit:1:id": "new",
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
  expect(values["werkli:context-edit:1:id"]).toBe("new");
  expect(values["concord.finding-request-tab"]).toBe("tab");
  expect(values['["werkli.browser-check","concord"]']).toBe("check");
  storage.removeItem("werkli:context-edit:1:id");
  full = false;
  migrateStorageKeys(storage);
  expect(values["werkli:context-edit:1:id"]).toBeUndefined();
  expect(values["werkli.finding-request-tab"]).toBe("tab");
  expect(values["concord.other"]).toBe("untouched");
});
