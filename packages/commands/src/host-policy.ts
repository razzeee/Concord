import { statfs } from "node:fs/promises";

export function executionDisabled() {
  const mode = process.env.WERKLI_EXECUTION_MODE;
  if (mode === "off") return true;
  if (mode === undefined || mode === "standard") return false;
  throw new Error("WERKLI_EXECUTION_MODE must be standard or off");
}

export function storageGuard() {
  const value = process.env.WERKLI_STORAGE_RESERVE_BYTES;
  if (value === undefined) return;
  const reserve = Number(value);
  const path = process.env.WERKLI_ARTIFACT_DIR;
  if (!path || !Number.isSafeInteger(reserve) || reserve <= 0)
    throw new Error(
      "Set WERKLI_ARTIFACT_DIR and a positive WERKLI_STORAGE_RESERVE_BYTES",
    );
  return async () => {
    try {
      const { blocks, bavail, bsize, files, ffree } = await statfs(path);
      if (
        blocks <= 0 ||
        bsize <= 0 ||
        bavail <= blocks * 0.05 ||
        (files > 0 && ffree <= files * 0.05)
      )
        return "critical";
      if (
        bavail * bsize <= reserve ||
        bavail <= blocks * 0.2 ||
        (files > 0 && ffree <= files * 0.2)
      )
        return "low";
      return "normal";
    } catch {
      return "critical";
    }
  };
}
