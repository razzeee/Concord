import { afterEach, expect, test, vi } from "vitest";
import { callForge } from "./workbench-forge.js";

afterEach(() => vi.unstubAllGlobals());
const sha = "a".repeat(40);
const args = {
  connectionId: crypto.randomUUID(),
  sourceGeneration: 1,
  number: 8,
  expectedHeadRevision: sha,
};
const pull = {
  number: 8,
  title: "Change",
  state: "open",
  html_url: "https://forge.test/org/repo/pulls/8",
  updated_at: "now",
  merged: false,
  head: { sha },
};
const run = (input = args) =>
  callForge(
    "wait_for_pull_request",
    input,
    "https://forge.test/site",
    "org/repo",
    "private",
  );
test("an old head cannot satisfy a wait, and an empty check list is not success", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(pull))
    .mockResolvedValueOnce(Response.json(pull))
    .mockResolvedValueOnce(
      Response.json({ sha, total_count: 0, statuses: null }),
    )
    .mockResolvedValueOnce(Response.json(pull));
  vi.stubGlobal("fetch", fetch);
  expect(await run({ ...args, expectedHeadRevision: "b".repeat(40) })).toEqual({
    headChanged: true,
    sha,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await run()).toMatchObject({ waiting: true, checks: [] });
  expect(fetch.mock.calls[2]![0]).toBe(
    `https://forge.test/site/api/v1/repos/org/repo/commits/${sha}/status?limit=50`,
  );
});
test("an unfamiliar status cannot finish a wait", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(pull))
      .mockResolvedValueOnce(
        Response.json({
          sha,
          total_count: 1,
          statuses: [{ context: "build", status: "starting" }],
        }),
      )
      .mockResolvedValueOnce(Response.json(pull)),
  );
  expect(await run()).toMatchObject({
    waiting: true,
    checks: [{ status: "unknown" }],
  });
});
test("a failed check wakes a wait even while a second job is pending", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(pull))
    .mockResolvedValueOnce(
      Response.json({
        sha,
        total_count: 2,
        statuses: [
          {
            context: "build",
            status: "failure",
            target_url: "https://forge.test/job/1",
          },
          { context: "test", status: "pending" },
        ],
      }),
    )
    .mockResolvedValueOnce(Response.json(pull));
  vi.stubGlobal("fetch", fetch);
  expect(await run()).toMatchObject({
    waiting: false,
    checks: [{ target_url: "https://forge.test/job/1" }, { status: "pending" }],
  });
});
test("job output omits secrets and never follows a redirect with credentials", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        id: 42,
        status: "failure",
        html_url: "https://forge.test/job/42",
      }),
    )
    .mockResolvedValue(new Response("token=hidden\nfailed: private"));
  vi.stubGlobal("fetch", fetch);
  const result = await callForge(
    "get_ci_logs",
    { connectionId: args.connectionId, sourceGeneration: 1, jobId: 42 },
    "https://forge.test",
    "org/repo",
    "private",
  );
  expect(result).toMatchObject({
    jobUrl: "https://forge.test/job/42",
    excerpt: "[REDACTED]\nfailed: [REDACTED]",
  });
  expect(fetch.mock.calls[0]![1].redirect).toBe("error");
});
test("an edit at the same head cannot replace another participant's description", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...pull, body: "edited" }));
  vi.stubGlobal("fetch", fetch);
  expect(
    await callForge(
      "update_pull_request",
      {
        ...args,
        expectedContentDigest: "a".repeat(64),
        title: "New",
        body: "Old",
      },
      "https://forge.test",
      "org/repo",
      "private",
    ),
  ).toMatchObject({ conflict: true });
  expect(fetch).toHaveBeenCalledTimes(1);
});
