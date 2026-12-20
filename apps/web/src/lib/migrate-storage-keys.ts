import { v5 } from "uuid";
import { separateDraftSnapshot } from "./local-context-edit";

const legacyKey =
  /^(?:concord:(?:theme-boot:|context-edit:|review-input:|submission:|submitting:|story-copy:|impersonation-return-to$)|concord\.(?:sidebar\.collapsed$|diffSheetWidth$|importCalloutDismissed\.|workbench\.seen\.|finding-request-tab$|preload\.reloaded$)|\["concord\.(?:analysis-continuations|browser-check)",)/;

export function migrateStorageKeys(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
) {
  for (const key of Object.keys(storage)) {
    if (!legacyKey.test(key)) continue;
    try {
      const value = storage.getItem(key);
      if (value === null) continue;
      let target = key.replace("concord", "werkli");
      const current = storage.getItem(target);
      let copy = value;
      if (current !== null && current !== value) {
        if (key.startsWith("concord:context-edit:")) {
          const id = v5(key + value, v5.URL);
          target = target.slice(0, target.lastIndexOf(":") + 1) + id;
          copy = separateDraftSnapshot(value, id);
        } else {
          copy = current;
        }
      }
      if (storage.getItem(target) === null) storage.setItem(target, copy);
      if (storage.getItem(target) === copy && storage.getItem(key) === value)
        storage.removeItem(key);
    } catch {
      continue;
    }
  }
}
