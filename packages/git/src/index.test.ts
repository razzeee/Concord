import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createRunnerApplicationSnapshotReader,
  type ApplicationRepositorySnapshotReader,
} from "./index.js";

describe("runner application snapshot reader", () => {
  afterEach(() => vi.unstubAllGlobals());

  test.each([
    ["snapshot_too_large", "snapshot_too_large"],
    ["private_runner_detail", "application_repository_snapshot_unavailable"],
  ])("reports %s safely", async (code, expected) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(Response.json({ error: { code } }, { status: 422 })),
    );
    const reader = createRunnerApplicationSnapshotReader(
      "https://runner.example.test",
      "token",
    );
    await expect(
      reader({
        url: "https://git.example/app.git",
        revision: "a".repeat(40),
        isolationKey: "11111111-1111-4111-8111-111111111111",
      }),
    ).rejects.toThrow(expected);
  });

  test("sends the isolation key and parses the aggregate-only snapshot", async () => {
    const revision = "a".repeat(40);
    const isolationKey = "11111111-1111-4111-8111-111111111111";
    const snapshot = {
      revision,
      files: [
        {
          path: "src/main.ts",
          content: "export {};\n",
          byteCount: 11,
          language: "typescript",
        },
      ],
      coverage: {
        totalFileCount: 1,
        indexedFileCount: 1,
        excludedFileCount: 0,
        exclusionCounts: {
          binary: 0,
          oversized: 0,
          generated: 0,
          ignored: 0,
          policyDenied: 0,
          symlink: 0,
        },
      },
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(snapshot), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const reader: ApplicationRepositorySnapshotReader =
      createRunnerApplicationSnapshotReader(
        "https://runner.example.test/base",
        "runner-token",
      );

    await expect(
      reader({
        url: "https://git.example.test/app.git",
        revision,
        isolationKey,
      }),
    ).resolves.toEqual(snapshot);
    expect(fetchMock).toHaveBeenCalledWith(
      new URL("https://runner.example.test/repositories/application-snapshot"),
      expect.objectContaining({
        method: "POST",
        headers: {
          authorization: "Bearer runner-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          url: "https://git.example.test/app.git",
          revision,
          isolationKey,
        }),
      }),
    );
  });
});
