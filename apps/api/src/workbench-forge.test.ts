import { afterEach, expect, test, vi } from "vitest";
import { createGitForgeOperations, gitForgeIssueUrl } from "@concord/git";
import {
  callForge as runForgeTool,
  forgeInput,
  forgeTools,
  inspectPullRequest,
  inspectLifecycle,
} from "./workbench-forge.js";
import { followupTools } from "./workbench-followups.js";
import { redactWorkbenchCredentials } from "./workbench-text.js";

test("Workbench distinguishes external forge issues from Story tracking in tool discovery", () => {
  const names = [...forgeTools, ...followupTools].map((tool) => tool.name);
  expect(names).toEqual(
    expect.arrayContaining(["create_forge_issue", "link_forge_issue"]),
  );
  for (const name of names.filter((name) =>
    /(?:^|_)issues?(?:_|$)/.test(name),
  )) {
    expect(name).toMatch(/(?:^|_)forge_issues?(?:_|$)/);
  }
});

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

function callForge(
  name: string,
  args: Record<string, unknown>,
  base: string,
  repository: string,
  token: string,
  reconcile = false,
) {
  return runForgeTool(
    name,
    args,
    createGitForgeOperations("forgejo", base, repository, token),
    token,
    reconcile,
  );
}
afterEach(() => vi.unstubAllGlobals());
const sha = "a".repeat(40);
const base = "https://forge.test/site";
const project = "org/team/repo";
const root = `${base}/api/v4/projects/org%2Fteam%2Frepo`;
const pin = { connectionId: crypto.randomUUID(), sourceGeneration: 1 };
const resource = {
  iid: 8,
  title: "Change",
  description: "Details",
  state: "opened",
  web_url: `${base}/${project}/-/issues/8`,
  updated_at: "now",
};

function gitlab(...responses: Response[]) {
  const send = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error("Unexpected request");
    return next;
  });
  const client = createGitForgeOperations(
    "gitlab",
    base,
    project,
    "private",
    send,
  );
  return {
    send,
    client,
    run(name: string, args: Record<string, unknown>, reconcile = false) {
      const { input } = forgeInput(name, { ...pin, ...args })!;
      return runForgeTool(name, input, client, "private", reconcile);
    },
  };
}

test("disabled GitLab merge requests explain why guides are unavailable and link to the project", async () => {
  const { run } = gitlab(Response.json({ merge_requests_enabled: false }));
  expect(await run("get_forge_capabilities", {})).toMatchObject({
    orderedPullRequestLinks: false,
    pullRequestGuides: false,
    pullRequestsUnavailable: expect.stringMatching(/disabled/),
    pullRequestsUrl: `${base}/${project}/-/merge_requests`,
  });
});

test("GitLab lifecycle reconciliation includes missed decisions and notes when the merge request closes", async () => {
  const note = {
    id: 3,
    body: "review",
    created_at: "now",
    system: false,
    author: { username: "reviewer" },
  };
  const { client, send } = gitlab(
    Response.json({ ...resource, sha, state: "merged", has_conflicts: false }),
    Response.json({ approved_by: [{ user: { id: 3, username: "reviewer" } }] }),
    Response.json([note, note]),
  );
  const outcome = await inspectLifecycle(client, 8, {
    head: sha,
    checks: "passed",
    conflicts: false,
    comments: [],
    reviews: {},
  });
  expect(outcome).toMatch(/^Merged: /);
  expect(outcome).toContain("Review #3: APPROVED");
  expect(String(outcome).match(/New comment #3/g)).toHaveLength(1);
  expect(send.mock.calls.every(([, init]) => init?.method === "GET")).toBe(
    true,
  );
});

test("GitLab repository capabilities and issue links respect subgroups and disabled features", async () => {
  const { run, send } = gitlab(
    Response.json({ builds_access_level: "disabled", issues_enabled: true }),
    Response.json(resource, { headers: { etag: '"opaque"' } }),
  );
  expect(await run("get_forge_capabilities", {})).toMatchObject({
    ci: false,
    retryScope: null,
    issues: true,
    conditionalIssueEdits: false,
    conditionalPullRequestEdits: false,
    pullRequestMetadata: [],
    pullRequestReviews: [],
  });
  expect(send).toHaveBeenCalledWith(
    root,
    expect.objectContaining({
      headers: { "PRIVATE-TOKEN": "private" },
      redirect: "error",
    }),
  );
  expect(gitForgeIssueUrl("gitlab", base, project, 8)).toBe(resource.web_url);
  expect(
    await run("set_forge_issue_state", {
      number: 8,
      state: "closed",
      updatedAt: "now",
    }),
  ).toMatchObject({ unavailable: expect.any(String), url: resource.web_url });
  expect(send.mock.calls.map(([, init]) => init?.method)).toEqual([
    "GET",
    "GET",
  ]);
});

test.each(["issue", "pull_request"])(
  "GitLab %s retries reconcile only the selected note collection",
  async (target) => {
    const requestId = crypto.randomUUID();
    const body = `Checked\n\n<!-- concord-request:${requestId} -->`;
    const note = { id: 32, body, created_at: "now" };
    const { run, send } = gitlab(
      Response.json(note),
      Response.json([{ ...note, body: "other" }], {
        headers: { "x-next-page": "2" },
      }),
      Response.json([note]),
    );
    const path = target === "issue" ? "issues/8" : "merge_requests/8";
    const input = { target, number: 8, body: "Checked", requestId };
    expect(await run("comment_on_forge_issue", input)).toMatchObject({
      id: 32,
      html_url: `${base}/${project}/-/${path}#note_32`,
    });
    expect(await run("comment_on_forge_issue", input, true)).toMatchObject({
      id: 32,
      html_url: `${base}/${project}/-/${path}#note_32`,
    });
    expect(send.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [`${root}/${path}/notes`, "POST"],
      [`${root}/${path}/notes?per_page=50&page=1`, "GET"],
      [`${root}/${path}/notes?per_page=50&page=2`, "GET"],
    ]);
    expect(send.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ body }));
  },
);

test("GitLab comments cannot run quick actions", async () => {
  const { run, send } = gitlab();
  await expect(
    run("comment_on_forge_issue", {
      number: 8,
      body: "Hello\n/close",
      requestId: crypto.randomUUID(),
    }),
  ).rejects.toThrow("Quick actions");
  expect(send).not.toHaveBeenCalled();
});

const mr = {
  ...resource,
  sha,
  source_project_id: 42,
  target_project_id: 7,
  source_branch: "feature/fix",
  web_url: `${base}/${project}/-/merge_requests/8`,
};
const branchUrl = `${base}/api/v4/projects/42/repository/branches/feature%2Ffix`;
const branch = (id: string) =>
  Response.json({ name: mr.source_branch, commit: { id } });

test("GitLab withholds the guide base when the diff lags behind the fork", async () => {
  const next = "b".repeat(40);
  const detail = {
    ...mr,
    diff_refs: { head_sha: sha, base_sha: "c".repeat(40) },
  };
  const { client } = gitlab(
    Response.json(detail),
    branch(next),
    Response.json({
      ...detail,
      diff_refs: { ...detail.diff_refs, head_sha: next },
    }),
    branch(next),
  );
  expect((await client.getPull(8)).diffBaseSha).toBeUndefined();
  expect((await client.getPull(8)).diffBaseSha).toBe("c".repeat(40));
});

test.each(["before", "during"])(
  "GitLab waits withhold old checks when the fork advances %s the status read",
  async (when) => {
    const next = "b".repeat(40);
    const { run, send } = gitlab();
    let head = when === "before" ? next : sha;
    send.mockImplementation(async (url) => {
      if (url === branchUrl) return branch(head);
      if (url === `${root}/merge_requests/8`) return Response.json(mr);
      head = next;
      return Response.json([
        {
          sha,
          name: "test",
          status: "failed",
          target_url: "https://forge.test/jobs/1",
        },
      ]);
    });
    expect(
      await run("wait_for_pull_request", {
        number: 8,
        expectedHeadRevision: sha,
      }),
    ).toEqual({ headChanged: true, sha: next });
    expect(send.mock.calls.at(-1)?.[0]).toBe(branchUrl);
  },
);

test("GitLab rejects delivery when the fork branch is inaccessible", async () => {
  const { client, send } = gitlab(
    Response.json(mr),
    new Response(null, { status: 404 }),
  );
  await expect(
    runForgeTool(
      "verify_pull_request_head",
      { ...pin, number: 8, expectedHeadRevision: sha },
      client,
      "private",
    ),
  ).rejects.toMatchObject({ status: 404 });
  expect(send.mock.calls[1]?.[0]).toBe(branchUrl);
});

test("GitLab waits read checks at the pinned head and reviews include approvals and notes", async () => {
  const user = { id: 4, username: "reviewer" };
  const { run, send } = gitlab(
    Response.json(mr),
    branch(sha),
    Response.json([
      { id: 9, sha, name: "test", status: "failed", target_url: null },
    ]),
    Response.json({
      id: 9,
      pipeline: { id: 7 },
      name: "test",
      commit: { id: sha },
      status: "failed",
      web_url: `${base}/${project}/-/jobs/9`,
    }),
    Response.json(mr),
    branch(sha),
    Response.json({ approved_by: [{ user }] }),
    Response.json([
      {
        id: 5,
        system: false,
        author: user,
        body: "Looks good",
        created_at: "now",
      },
    ]),
  );
  expect(
    await run("wait_for_pull_request", {
      number: 8,
      expectedHeadRevision: sha,
    }),
  ).toMatchObject({
    waiting: false,
    state: "open",
    checks: [
      {
        status: "failure",
        context: "test",
        target_url: `${base}/${project}/-/jobs/9`,
      },
    ],
  });
  expect(send.mock.calls[2]?.[0]).toBe(
    `${root}/repository/commits/${sha}/statuses?per_page=50&page=1`,
  );
  expect(send.mock.calls[3]?.[0]).toBe(`${root}/jobs/9`);
  expect(await run("list_pull_request_reviews", { number: 8 })).toMatchObject({
    partial: false,
    reviews: [
      { state: "APPROVED", user: { login: "reviewer" } },
      { state: "COMMENT", body: "Looks good" },
    ],
  });
});

test("GitLab pipeline jobs expose only matching traces and retry once", async () => {
  const pipeline = {
    id: 7,
    sha,
    web_url: "https://forge.test/run",
    status: "failed",
  };
  const job = {
    id: 9,
    pipeline,
    name: "test",
    commit: { id: sha },
    status: "failed",
    web_url: "https://forge.test/job",
  };
  const { run, send } = gitlab(
    Response.json([pipeline]),
    Response.json([job]),
    Response.json(job),
    Response.json(job),
    new Response("failed private"),
    Response.json(pipeline),
    Response.json(pipeline),
  );
  expect(await run("list_ci_runs", { headRevision: sha })).toMatchObject([
    { id: 7, commit_sha: sha },
  ]);
  expect(await run("list_ci_jobs", { runId: 7 })).toMatchObject([
    { id: 9, run_id: 7 },
  ]);
  expect(
    await run("get_ci_logs", {
      jobId: 9,
      expectedHeadRevision: "b".repeat(40),
    }),
  ).toMatchObject({ stale: true });
  expect(
    await run("get_ci_logs", { jobId: 9, expectedHeadRevision: sha }),
  ).toMatchObject({ excerpt: "failed [REDACTED]" });
  const input = { runId: 7, requestId: crypto.randomUUID() };
  await run("rerun_ci", input);
  await run("rerun_ci", input, true);
  expect(
    send.mock.calls.slice(4).map(([url, init]) => [url, init?.method]),
  ).toEqual([
    [`${root}/jobs/9/trace`, "GET"],
    [`${root}/pipelines/7/retry`, "POST"],
    [`${root}/pipelines/7`, "GET"],
  ]);
});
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
test("metadata changes require a conditional provider even with a proxy ETag", async () => {
  const { run, send } = gitlab(
    Response.json(
      {
        ...resource,
        state: "closed",
        sha,
        web_url: `${base}/${project}/-/merge_requests/8`,
      },
      { headers: { etag: '"proxy"' } },
    ),
  );
  const change = { field: "state", value: "open" };
  expect(
    await run("preview_pull_request_metadata", {
      number: 8,
      expectedHeadRevision: sha,
      change,
    }),
  ).toMatchObject({
    url: `${base}/${project}/-/merge_requests/8`,
    unavailable: expect.stringMatching(/head.*metadata/),
    change,
  });
  expect(send.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
});

test("Forgejo cannot protect edits even when a proxy supplies a strong ETag", async () => {
  const send = vi.fn(async () =>
    Response.json(pull, { headers: { etag: '"proxy"' } }),
  );
  const client = createGitForgeOperations(
    "forgejo",
    base,
    "org/repo",
    "private",
    send,
  );
  expect(
    await runForgeTool("get_forge_capabilities", pin, client, "private"),
  ).toMatchObject({
    conditionalIssueEdits: false,
    conditionalPullRequestEdits: false,
    pullRequestMetadata: [],
    pullRequestReviews: [],
  });
  for (const change of [
    { field: "reviewers", name: "alice", action: "remove" },
    { field: "draft", value: true },
    { field: "labels", name: "ready", action: "add" },
  ]) {
    expect(
      await runForgeTool(
        "preview_pull_request_metadata",
        { ...args, change },
        client,
        "private",
      ),
    ).toMatchObject({
      change,
      url: pull.html_url,
      unavailable: expect.any(String),
    });
  }
  expect(
    await runForgeTool(
      "set_forge_issue_state",
      { ...pin, number: 8, state: "closed", updatedAt: "now" },
      client,
      "private",
    ),
  ).toMatchObject({
    unavailable: expect.any(String),
    url: pull.html_url,
  });
  expect(send).toHaveBeenCalledTimes(5);
});
test("review publication offers a manual link without conditional writes", async () => {
  const send = vi.fn(async () => Response.json(pull));
  const client = createGitForgeOperations(
    "forgejo",
    "https://forge.test",
    "org/repo",
    "private",
    send,
  );
  const review = { action: "reply", commentId: "7", body: "Thanks" };
  expect(
    await runForgeTool(
      "preview_pull_request_review",
      { ...args, review },
      client,
      "private",
    ),
  ).toMatchObject({
    review,
    url: pull.html_url,
    unavailable: expect.any(String),
  });
  expect(send).toHaveBeenCalledTimes(1);
});
test("GitLab sends reviewers to the merge request for manual submission", async () => {
  const { run, send } = gitlab(Response.json(mr), branch(sha));
  const review = { action: "submit", decision: "approve", body: "Looks good" };
  expect(
    await run("preview_pull_request_review", { ...args, review }),
  ).toMatchObject({
    review,
    url: mr.web_url,
    unavailable: expect.any(String),
  });
  expect(send.mock.calls.map(([, init]) => init?.method)).toEqual([
    "GET",
    "GET",
  ]);
});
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
test.each([false, true])(
  "Forgejo rejects a pull request as an issue comment target during recovery=%s",
  async (reconcile) => {
    const send = vi.fn(async () =>
      Response.json({ ...pull, pull_request: {} }),
    );
    const client = createGitForgeOperations(
      "forgejo",
      base,
      "org/repo",
      "private",
      send,
    );
    await expect(
      runForgeTool(
        "comment_on_forge_issue",
        { ...pin, number: 8, body: "Checked", requestId: crypto.randomUUID() },
        client,
        "private",
        reconcile,
      ),
    ).rejects.toThrow("target");
    expect(send).toHaveBeenCalledOnce();
  },
);
test("reconciliation finds an edited comment by its marker on the second page", async () => {
  const requestId = crypto.randomUUID();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...pull, pull_request: {} }))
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
      "comment_on_forge_issue",
      {
        ...args,
        target: "pull_request",
        body: "Original",
        requestId: requestId.toUpperCase(),
      },
      "https://forge.test",
      "org/repo",
      "private",
      true,
    ),
  ).toMatchObject({ id: 51 });
  expect(fetch.mock.calls[2]![0]).toContain("page=2");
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
test("Forgejo reports the observed attempt from jobs when the run omits it", async () => {
  const workflow = {
    id: 9,
    status: "failure",
    html_url: "https://forge.test/run",
  };
  const job = { ...workflow, id: 21, run_id: 9, name: "check", attempt: 2 };
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json([job]))
    .mockResolvedValueOnce(Response.json(workflow))
    .mockResolvedValueOnce(Response.json([job]));
  const client = createGitForgeOperations(
    "forgejo",
    base,
    "org/repo",
    "private",
    send,
  );
  expect(
    await runForgeTool("list_ci_jobs", { ...pin, runId: 9 }, client, "private"),
  ).toMatchObject([{ attempt: 2 }]);
  expect(
    await runForgeTool(
      "rerun_ci",
      { ...pin, runId: 9, expectedAttempt: 1 },
      client,
      "private",
      true,
    ),
  ).toMatchObject({ run_attempt: 2 });
  expect(send.mock.calls.map(([, init]) => init.method)).toEqual([
    "GET",
    "GET",
    "GET",
  ]);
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
