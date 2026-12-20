const legacyKey =
  /^(?:concord:(?:theme-boot:|context-edit:|review-input:|submission:|submitting:|story-copy:|impersonation-return-to$)|concord\.(?:sidebar\.collapsed$|diffSheetWidth$|importCalloutDismissed\.|workbench\.seen\.|finding-request-tab$|preload\.reloaded$)|\["concord\.(?:analysis-continuations|browser-check)",)/;

export function migrateStorageKeys(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
) {
  for (const key of Object.keys(storage)) {
    if (!legacyKey.test(key)) continue;
    const value = storage.getItem(key);
    if (value === null) continue;
    const target = key.replace("concord", "werkli");
    try {
      if (storage.getItem(target) === null) storage.setItem(target, value);
      if (storage.getItem(target) !== null && storage.getItem(key) === value)
        storage.removeItem(key);
    } catch {
      continue;
    }
  }
}
