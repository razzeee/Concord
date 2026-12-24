import { afterEach, expect, test, vi } from "vitest";
import {
  forgeDelivery,
  forgejoDelivery,
  pendingReviewActions,
  reviewTransition,
  verifiedReviewAction,
} from "./delivery.js";

test.each([
  ["ready", 130, "draft", 120, "keep"],
  ["draft", 120, "ready", 130, undefined],
  ["ready", 130, "draft", 130, ["ready", "draft"]],
  ["draft", 130, "ready", 130, ["ready", "draft"]],
  ["ready", 130, "ready", 130, undefined],
  ["ready", 130, "synchronized", 140, "keep"],
  ["ready", 130, "draft", "invalid", ["ready", "draft"]],
  ["ready", 130, "draft", "", ["ready", "draft"]],
  ["ready", "invalid", "draft", 120, ["draft", "ready"]],
  ["closed", "", "draft", "", ["closed", "draft"]],
  ["closed", 130, "closed", "", "keep"],
  ["ready", 130, "closed", 140, undefined],
  ["closed", 130, "ready", 130, ["closed", "ready"]],
  ["ready", 130, "closed", 130, ["closed", "ready"]],
] as const)(
  "pending %s at %s against %s at %s",
  (prior, at, next, time, expected) => {
    const timestamp = (value: string | number) =>
      typeof value === "string" ? value : new Date(value * 1000).toISOString();
    const result = pendingReviewActions(
      { signedAction: prior, sourceTimestamp: timestamp(at) },
      next,
      timestamp(time),
    );
    expect(result).toEqual(
      Array.isArray(expected)
        ? expected.map((action) => {
            const value = action === prior ? at : time;
            return {
              action,
              timestamp: typeof value === "number" ? timestamp(value) : "",
            };
          })
        : expected,
    );
  },
);

test("pending actions retain only the latest dated ties and distinct undated evidence", () => {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const pending = {
    signedAction: "ready",
    sourceTimestamp: timestamp,
    tiedActions: ["ready", "draft"],
  };
  const alternatives = pendingReviewActions(pending, "closed", "");
  expect(alternatives).toEqual([
    { action: "ready", timestamp },
    { action: "draft", timestamp },
    { action: "closed", timestamp: "" },
  ]);
  const latest = { signedAction: "closed", sourceTimestamp: "", alternatives };
  expect(pendingReviewActions(latest, "closed", "")).toEqual(alternatives);
  expect(pendingReviewActions(latest, "opened", "2025-01-01T00:00:00Z")).toBe(
    "keep",
  );
  const newer = "2026-01-02T00:00:00.000Z";
  expect(pendingReviewActions(latest, "reopened", newer)).toEqual([
    { action: "reopened", timestamp: newer },
    { action: "closed", timestamp: "" },
  ]);
});

test.each([
  [null, "opened"],
  ["open", "ready"],
  ["closed", "ready"],
] as const)(
  "verified opening with previous state %s selects %s",
  (previous, expected) => {
    const opened = {
      action: "opened",
      timestamp: "2026-01-01T00:00:00.000Z",
    } as const;
    const ready = { action: "ready", timestamp: "" } as const;
    const selected = verifiedReviewAction([opened, ready], "ready", previous);
    expect(selected).toEqual(expected === "ready" ? ready : opened);
    expect(
      verifiedReviewAction([opened, ready], "closed", previous),
    ).toBeUndefined();
  },
);

test.each([
  ["opened", "done", null, 10, 5, "apply"],
  ["reopened", "done", "closed", 10, 5, "apply"],
  ["reopened", "done", "open", 10, 5, "apply"],
  ["reopened", "done", "open", 5, 10, "ignore"],
  ["synchronized", "done", "open", 10, 5, "ignore"],
  ["closed", "done", "open", 10, 5, "ignore"],
  ["reopened", "done", "closed", 5, 10, "ignore"],
  ["opened", "done", null, 5, 5, "verify"],
  ["synchronized", "in-progress", "open", 10, 5, "apply"],
  ["closed", "in-review", "open", 10, 5, "apply"],
] as const)(
  "%s after %s with prior state %s at %i vs %i",
  (action, status, previous, at, manual, expected) => {
    expect(
      reviewTransition({
        action,
        status,
        previous,
        at,
        manual,
        reviewChanged: true,
      }),
    ).toBe(expected);
  },
);

test.each([
  ["opened", "not-started", false, null, "apply"],
  ["reopened", "in-progress", false, null, "apply"],
  ["opened", "done", false, null, "ignore"],
  ["reopened", "done", false, 5, "ignore"],
  ["reopened", "in-progress", false, 5, "ignore"],
  ["closed", "in-review", false, null, "apply"],
  ["synchronized", "in-review", true, null, "apply"],
  ["synchronized", "in-progress", true, null, "apply"],
  ["synchronized", "in-progress", false, null, "ignore"],
  ["closed", "in-review", false, 5, "ignore"],
  ["closed", "done", false, null, "ignore"],
] as const)(
  "undated %s with status %s, signed readiness %s and manual time %s",
  (action, status, signedReadiness, manual, expected) => {
    const event = {
      action,
      status,
      signedReadiness,
      manual,
      at: Number.NaN,
      previous: "open",
      reviewChanged: true,
    };
    expect(reviewTransition(event)).toBe("verify");
    expect(reviewTransition({ ...event, verified: true })).toBe(expected);
  },
);

test.each(["", "bad-date", "2026-01-01T00:00:00Z"])(
  "verified readiness preserves a manual decision for timestamp %s",
  (timestamp) => {
    const event = {
      action: "synchronized",
      status: "in-progress",
      previous: null,
      at: Date.parse(timestamp),
      manual: Date.parse("2026-01-01T00:00:00Z"),
      reviewChanged: true,
      signedReadiness: true,
    } as const;
    expect(reviewTransition(event)).toBe("verify");
    expect(reviewTransition({ ...event, verified: true })).toBe("ignore");
  },
);

test.each([
  [false, true, "verify"],
  [true, false, "ignore"],
  [true, true, "apply"],
] as const)(
  "first readiness with verified=%s and signedReadiness=%s",
  (verified, signedReadiness, expected) => {
    expect(
      reviewTransition({
        action: "synchronized",
        status: "in-progress",
        previous: null,
        at: 10,
        manual: 5,
        reviewChanged: true,
        verified,
        signedReadiness,
      }),
    ).toBe(expected);
  },
);

test.each([true, false])(
  "a repeated close needs evidence of a new transition: %s",
  (reviewChanged) => {
    expect(
      reviewTransition({
        action: "closed",
        status: "not-started",
        previous: "closed",
        at: 10,
        manual: 5,
        reviewChanged,
      }),
    ).toBe(reviewChanged ? "apply" : "ignore");
  },
);

const head = "b".repeat(40);
const forge = forgejoDelivery(
  "https://forge.example",
  "team/app",
  "test-token",
);
const success = {
  sha: head,
  state: "success",
  total_count: 1,
  statuses: [{ status: "success" }],
};
afterEach(() => vi.unstubAllGlobals());

test.each([
  [success, "success"],
  [{ ...success, sha: "a".repeat(40) }, "unknown"],
  [{ ...success, statuses: [{ status: "pending" }] }, "unknown"],
  [{ ...success, statuses: [{ status: "unexpected" }] }, "unknown"],
  [{ ...success, total_count: 2 }, "unknown"],
  [{ sha: "", state: "", total_count: 0, statuses: null }, "none"],
  [{}, "unknown"],
] as const)(
  "reads the combined commit status for the listed head: %j",
  async (body, expected) => {
    const fetch = vi.fn().mockResolvedValue(Response.json(body));
    vi.stubGlobal("fetch", fetch);
    expect(await forge.commitStatus(head)).toBe(expected);
    expect(fetch).toHaveBeenCalledWith(
      `https://forge.example/api/v1/repos/team/app/commits/${head}/status?limit=50`,
      expect.objectContaining({ redirect: "error" }),
    );
  },
);

test("distinguishes a missing head, a failed request and a partial page of successful checks", async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(
      Response.json(success, { headers: { "x-total-count": "51" } }),
    );
  vi.stubGlobal("fetch", fetch);
  expect(await forge.commitStatus(null)).toBe("unknown");
  expect(fetch).not.toHaveBeenCalled();
  expect(await forge.commitStatus(head)).toBe("unavailable");
  expect(await forge.commitStatus(head)).toBe("unavailable");
  expect(await forge.commitStatus(head)).toBe("unknown");
});

test("loads pull request diff and normalized changed files with bounded diff size", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("diff --git a/a.ts b/a.ts\n+ok\n", { status: 200 }),
    )
    .mockResolvedValueOnce(
      Response.json([
        { filename: "a.ts", status: "added", additions: 3, deletions: 0 },
        { filename: "b.ts", status: "removed", additions: 0, deletions: 5 },
        { filename: "c.ts", status: "renamed", additions: 1, deletions: 1 },
        { status: "modified" },
      ]),
    );
  vi.stubGlobal("fetch", fetch);

  const result = await forge.pullRequestDiff(42);
  expect(result).toEqual({
    pullRequestNumber: 42,
    diff: "diff --git a/a.ts b/a.ts\n+ok\n",
    changedFiles: [
      { path: "a.ts", status: "A", additions: 3, deletions: 0 },
      { path: "b.ts", status: "D", additions: 0, deletions: 5 },
      { path: "c.ts", status: "R", additions: 1, deletions: 1 },
    ],
  });
  expect(fetch).toHaveBeenCalledWith(
    "https://forge.example/api/v1/repos/team/app/pulls/42.diff",
    expect.objectContaining({
      redirect: "error",
      headers: { Authorization: "token test-token", Accept: "text/plain" },
    }),
  );
  expect(fetch).toHaveBeenCalledWith(
    "https://forge.example/api/v1/repos/team/app/pulls/42/files?limit=100",
    expect.objectContaining({
      redirect: "error",
      headers: {
        Authorization: "token test-token",
        Accept: "application/json",
      },
    }),
  );
});

test("maps pull request diff 404, 502, and caps oversized diffs at 1 MB", async () => {
  const oversized = "x".repeat(1_050_000);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(oversized, { status: 200 }))
    .mockResolvedValueOnce(new Response("not-json", { status: 503 }));
  vi.stubGlobal("fetch", fetch);

  await expect(forge.pullRequestDiff(99)).rejects.toMatchObject({
    statusCode: 404,
    errorCode: "pull_request_not_found",
  });
  await expect(forge.pullRequestDiff(99)).rejects.toMatchObject({
    statusCode: 502,
    errorCode: "git_forge_unavailable",
  });

  const capped = await forge.pullRequestDiff(7);
  expect(capped.partial).toBe(true);
  expect(capped.diff.length).toBe(1_000_000);
  expect(capped.changedFiles).toEqual([]);
});

test("loads GitLab merge request diffs and CI pipeline status including nested subgroups and sub-paths", async () => {
  const gitlab = forgeDelivery(
    "gitlab",
    "https://git.company.test/gitlab",
    "org/platform/app",
    "glpat-token",
  );
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([
        {
          old_path: "src/index.ts",
          new_path: "src/index.ts",
          new_file: false,
          deleted_file: false,
          renamed_file: false,
          diff: "@@ -1 +1,2 @@\n const a = 1;\n+const b = 2;\n",
        },
      ]),
    )
    .mockResolvedValueOnce(Response.json([{ id: 10, status: "success" }]));
  vi.stubGlobal("fetch", fetch);

  const diff = await gitlab.pullRequestDiff(15);
  expect(diff).toEqual({
    pullRequestNumber: 15,
    diff: "diff --git a/src/index.ts b/src/index.ts\n@@ -1 +1,2 @@\n const a = 1;\n+const b = 2;\n",
    changedFiles: [
      { path: "src/index.ts", status: "M", additions: 1, deletions: 0 },
    ],
  });
  expect(await gitlab.commitStatus(head)).toBe("success");
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    "https://git.company.test/gitlab/api/v4/projects/org%2Fplatform%2Fapp/merge_requests/15/diffs?per_page=100",
    expect.objectContaining({ method: "GET" }),
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    `https://git.company.test/gitlab/api/v4/projects/org%2Fplatform%2Fapp/pipelines?sha=${head}&per_page=1&order_by=id&sort=desc`,
    expect.objectContaining({ method: "GET" }),
  );
});
