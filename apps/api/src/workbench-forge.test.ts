import { afterEach, expect, test, vi } from "vitest";
import { callForge, inspectPullRequest } from "./workbench-forge.js";
import { redactWorkbenchCredentials } from "./workbench-text.js";

test.each([
  '<server password="\nfixture\n"/>',
  "<session>\nfixture\n</session>",
  "password:\n  fixture",
  '<password name="password">\nfixture\n</password>',
  '<add value="a>fixture"\n key="ClearTextPassword" />',
  "<key>password</key>\n<string>fixture</string>",
  '<add value="a>fixture"',
])("CI logs exclude sensitive or incomplete markup: %s", (markup) => {
  expect(redactWorkbenchCredentials(`build failed\n${markup}`, "log")).toBe(
    "build failed\n[REDACTED]",
  );
});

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
test("pull request details put failed checks and their links before long successful checks", async () => {
  const failed = {
    context: "lint",
    status: "failure",
    target_url: "https://forge.test/jobs/4",
  };
  const statuses = [
    { context: "build", status: "success", description: "x".repeat(22000) },
    failed,
  ];
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(pull))
      .mockResolvedValueOnce(Response.json({ sha, total_count: 2, statuses }))
      .mockResolvedValueOnce(Response.json(pull)),
  );
  const result = await callForge(
    "get_pull_request",
    args,
    "https://forge.test",
    "org/repo",
    "private",
  );
  expect(result).toMatchObject({ checks: [failed, statuses[0]] });
});
test("a push during review retrieval invalidates the review change", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(
        Response.json({ ...pull, head: { sha: "b".repeat(40) } }),
      ),
  );
  expect(
    await inspectPullRequest(
      (name, input) =>
        callForge(name, input, "https://forge.test", "org/repo", "private"),
      { ...args, kind: "pull_request", reviewDigest: "0".repeat(64) },
    ),
  ).toBe("Head changed");
});
test("reconciliation finds an edited comment by its marker on the second page", async () => {
  const requestId = crypto.randomUUID();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        Array.from({ length: 50 }, (_, id) => ({ id, body: "other" })),
      ),
    )
    .mockResolvedValueOnce(
      Response.json([
        { id: 51, body: `Edited\n\n<!-- concord-request:${requestId} -->` },
      ]),
    );
  vi.stubGlobal("fetch", fetch);
  expect(
    await callForge(
      "comment_on_issue",
      { ...args, body: "Original", requestId: requestId.toUpperCase() },
      "https://forge.test",
      "org/repo",
      "private",
      true,
    ),
  ).toMatchObject({ id: 51 });
  expect(fetch.mock.calls[1]![0]).toContain("page=2");
});
test("review watches detect edits beyond the first page", async () => {
  const first = Array.from({ length: 50 }, (_, id) => ({
    id,
    state: "APPROVED",
    body: "text".repeat(500),
  }));
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const read = async (state: string) => {
    fetch
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json([{ id: 51, state }]));
    const result = await callForge(
      "list_pull_request_reviews",
      { connectionId: args.connectionId, sourceGeneration: 1, number: 8 },
      "https://forge.test",
      "org/repo",
      "private",
    );
    if (!result || !("reviewDigest" in result))
      throw new Error("Missing digest");
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(20480);
    return result.reviewDigest;
  };
  expect(await read("APPROVED")).not.toBe(await read("REQUEST_CHANGES"));
  expect(fetch.mock.calls[1]![0]).toContain("page=2");
});
test("a running workflow cannot confirm who requested a rerun", async () => {
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      id: 9,
      status: "running",
      html_url: "https://forge.test/run",
    }),
  );
  vi.stubGlobal("fetch", fetch);
  expect(
    await callForge(
      "rerun_ci",
      { connectionId: args.connectionId, sourceGeneration: 1, runId: 9 },
      "https://forge.test",
      "org/repo",
      "private",
      true,
    ),
  ).toEqual({ id: 9, status: "running", html_url: "https://forge.test/run" });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "https://forge.test/api/v1/repos/org/repo/actions/runs/9",
    expect.objectContaining({ method: "GET" }),
  );
});
test("a stale job cannot supply evidence for a new commit", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        id: 42,
        run_id: 3,
        status: "failure",
        html_url: "https://forge.test/jobs/42",
      }),
    )
    .mockResolvedValueOnce(Response.json({ id: 3, commit_sha: sha }));
  vi.stubGlobal("fetch", fetch);
  const result = await callForge(
    "get_ci_logs",
    {
      connectionId: args.connectionId,
      sourceGeneration: 1,
      jobId: 42,
      expectedHeadRevision: "b".repeat(40),
    },
    "https://forge.test",
    "org/repo",
    "private",
  );
  expect(result).toMatchObject({ stale: true, sha });
  expect(fetch).toHaveBeenCalledTimes(2);
});
test("a broken log stream preserves the job link and discards partial output", async () => {
  const jobUrl = "https://forge.test/job/42";
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          id: 42,
          head_sha: sha,
          status: "failure",
          html_url: jobUrl,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new Error("offline"));
            },
          }),
        ),
      ),
  );
  const result = await callForge(
    "get_ci_logs",
    {
      connectionId: args.connectionId,
      sourceGeneration: 1,
      jobId: 42,
      expectedHeadRevision: sha,
    },
    "https://forge.test",
    "org/repo",
    "private",
  );
  expect(result).toMatchObject({ jobUrl, unavailable: expect.any(String) });
  expect(result).not.toHaveProperty("excerpt");
});
test("missing job metadata links to Actions instead of the API", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
  );
  expect(
    await callForge(
      "get_ci_logs",
      {
        connectionId: args.connectionId,
        sourceGeneration: 1,
        jobId: 42,
        expectedHeadRevision: sha,
      },
      "https://forge.test/site",
      "org/repo",
      "private",
    ),
  ).toMatchObject({
    jobUrl: null,
    actionsUrl: "https://forge.test/site/org/repo/actions",
    unavailable: expect.stringContaining("job link"),
  });
});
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
test("a failure beyond the first status page wakes the thread with a job link", async () => {
  const first = Array.from({ length: 50 }, (_, i) => ({
    context: `job${i}`,
    status: "pending",
  }));
  const job = "https://forge.test/jobs/51";
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json(pull))
      .mockResolvedValueOnce(
        Response.json({ sha, total_count: 51, statuses: first }),
      )
      .mockResolvedValueOnce(
        Response.json({
          sha,
          total_count: 51,
          statuses: [{ context: "last", status: "failure", target_url: job }],
        }),
      )
      .mockResolvedValueOnce(Response.json(pull)),
  );
  expect(
    await inspectPullRequest(
      (name, input) =>
        callForge(name, input, "https://forge.test", "org/repo", "private"),
      { ...args, kind: "pull_request", reviewDigest: "0".repeat(64) },
    ),
  ).toContain(`failure ${job}`);
});
test("reading a pull request discards checks superseded during the read", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(pull))
      .mockResolvedValueOnce(
        Response.json({ sha, total_count: 0, statuses: [] }),
      )
      .mockResolvedValueOnce(
        Response.json({ ...pull, head: { sha: "b".repeat(40) } }),
      ),
  );
  expect(
    await callForge(
      "get_pull_request",
      args,
      "https://forge.test",
      "org/repo",
      "private",
    ),
  ).toEqual({ headChanged: true, sha: "b".repeat(40) });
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
        head_sha: sha,
        status: "failure",
        html_url: "https://forge.test/job/42",
      }),
    )
    .mockResolvedValue(
      new Response(
        'token=hidden\nAPI_KEY=hidden\n-----BEGIN RSA PRIVATE KEY-----\nhidden\n-----END RSA PRIVATE KEY-----\nconcord_pat_hidden concord_mcp_hidden\nsession=fixture\nfailed: private\n<add value="fixture"\n key="ClearTextPassword" />',
      ),
    );
  vi.stubGlobal("fetch", fetch);
  const result = await callForge(
    "get_ci_logs",
    {
      connectionId: args.connectionId,
      sourceGeneration: 1,
      jobId: 42,
      expectedHeadRevision: sha,
    },
    "https://forge.test",
    "org/repo",
    "private",
  );
  expect(result).toMatchObject({
    jobUrl: "https://forge.test/job/42",
    excerpt:
      "[REDACTED]\n[REDACTED]\n[REDACTED]\n[REDACTED] [REDACTED]\n[REDACTED]\nfailed: [REDACTED]\n[REDACTED]",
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
