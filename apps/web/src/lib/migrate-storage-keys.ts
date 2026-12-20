import { currentKey } from "./storage-key";
import { v5 } from "uuid";
import {
  registerDraftAlias,
  separateDraftSnapshot,
  statusOnly,
} from "./local-context-edit";

const legacyKey =
  /^(?:concord:(?:theme-boot:|context-edit:|review-input:|submission:|story-copy:|impersonation-return-to$)|concord\.(?:sidebar\.collapsed$|diffSheetWidth$|importCalloutDismissed\.|workbench\.seen\.|finding-request-tab$|preload\.reloaded$)|\["concord\.(?:analysis-continuations|browser-check)",)/;

export function migrateStorageKeys(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
) {
  for (const key of Object.keys(storage)) {
    if (!legacyKey.test(key)) continue;
    try {
      const value = storage.getItem(key);
      if (value === null) continue;
      const destination = currentKey(key);
      let target = destination;
      const current = storage.getItem(target);
      let copy = value;
      const draft = key.startsWith("concord:context-edit:");
      const receipt = key.startsWith("concord:submission:");
      if (
        current !== null &&
        (draft || receipt) &&
        statusOnly(JSON.parse(value))
      ) {
        copy = current;
      } else if (draft || receipt) {
        const id = v5(key, v5.URL);
        if (
          (current !== null && current !== value) ||
          (draft && JSON.parse(value).edit?.requestId === id)
        ) {
          target =
            destination
              .slice(0, destination.lastIndexOf(":") + 1)
              .replace(/^werkli:submission:/, "werkli:context-edit:1:") + id;
          copy = separateDraftSnapshot(value, id);
        }
      } else if (current !== null && current !== value) {
        if (key.startsWith("concord:review-input:")) continue;
        copy = current;
      }
      try {
        if (storage.getItem(target) === null) storage.setItem(target, copy);
      } catch {
        if (draft && target !== destination)
          registerDraftAlias(storage, key, target);
        continue;
      }
      if (storage.getItem(target) === copy && storage.getItem(key) === value)
        storage.removeItem(key);
    } catch {
      continue;
    }
  }
}
