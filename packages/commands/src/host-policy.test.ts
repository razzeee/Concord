import { afterEach, expect, test, vi } from "vitest";
import { storageGuard } from "./host-policy.js";

const statfs = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", () => ({ statfs }));

afterEach(() => {
  vi.unstubAllEnvs();
  statfs.mockReset();
});

test("the storage guard resumes after byte and inode pressure clears", async () => {
  vi.stubEnv("WERKLI_ARTIFACT_DIR", "/artifacts");
  vi.stubEnv("WERKLI_STORAGE_RESERVE_BYTES", "250");
  const check = storageGuard()!;
  for (const [bavail, ffree, expected] of [
    [26, 21, "normal"],
    [25, 21, "low"],
    [26, 20, "low"],
    [5, 21, "critical"],
    [26, 5, "critical"],
    [30, 30, "normal"],
  ] as const) {
    statfs.mockResolvedValueOnce({
      blocks: 100,
      bsize: 10,
      files: 100,
      bavail,
      ffree,
    });
    expect(await check()).toBe(expected);
  }
  statfs.mockRejectedValueOnce(new Error("unmounted"));
  expect(await check()).toBe("critical");
  expect(statfs).toHaveBeenCalledWith("/artifacts");
});
