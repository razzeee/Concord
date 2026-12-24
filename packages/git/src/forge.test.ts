import { expect, test } from "vitest";
import { parseNextLink, parseRetryAt } from "./forge.js";
import { createGitForgeProvider, getGitForgeWebhookAdapter } from "./index.js";

test.each(["forgejo", "github", "gitlab"] as const)(
  "%s implementation links follow the webhook source policy",
  (provider) => {
    const adapter = getGitForgeWebhookAdapter(provider);
    expect(adapter.supportsImplementationSource(7, 7)).toBe(true);
    expect(adapter.supportsImplementationSource(7, 8)).toBe(
      provider !== "github",
    );
    expect(adapter.supportsImplementationSource(7, undefined)).toBe(
      provider !== "github",
    );
  },
);

test.each(["forgejo", "github", "gitlab"] as const)(
  "%s reports only explicit review readiness",
  async (provider) => {
    const sha = "a".repeat(40);
    const now = "2026-03-01T10:00:00Z";
    const url = `https://${provider}.com/team/app/pulls/3`;
    const row = {
      id: 1,
      number: 3,
      iid: 3,
      title: "Checkout",
      html_url: url,
      web_url: url,
      state: provider === "gitlab" ? "opened" : "open",
      created_at: now,
      updated_at: now,
      head: { ref: "topic", sha },
      base: { ref: "main", sha },
    };
    let draft: boolean | undefined;
    const client = createGitForgeProvider(
      provider,
      `https://${provider}.com`,
      "token",
      async () => Response.json({ ...row, draft }),
    );
    for (const [flag, readiness] of [
      [undefined, "unknown"],
      [true, "draft"],
      [false, "ready"],
    ] as const) {
      draft = flag;
      expect(await client.getPullRequest("team/app", 3)).toMatchObject({
        readiness,
      });
    }
  },
);

test("GitLab does not invent an event time for a review update", () => {
  const adapter = getGitForgeWebhookAdapter("gitlab");
  const event = adapter.implementationEvent("Merge Request Hook", {
    project: { id: 5 },
    object_attributes: {
      action: "update",
      id: 9,
      iid: 1,
      source_project_id: 8,
      target_project_id: 5,
      state: "opened",
      url: "https://gitlab.example/team/app/-/merge_requests/1",
      source_branch: "topic",
      target_branch: "main",
    },
  });
  expect(event?.sourceTimestamp).toBe("");
  expect(event?.repositoryId).toBe(5);
});

test.each([
  [{ draft: { previous: false, current: true } }, "draft"],
  [{ work_in_progress: { previous: false, current: true } }, "draft"],
  [{ title: { previous: "Checkout", current: "Draft: Checkout" } }, "draft"],
  [
    { title: { previous: "Draft: Cart", current: "Draft: Checkout" } },
    undefined,
  ],
  [{ description: { previous: "Before", current: "After" } }, undefined],
  [{ draft: { previous: true, current: true } }, undefined],
  [{ draft: { previous: true, current: false } }, undefined],
] as const)(
  "GitLab checks signed readiness changes against the request: %j",
  (changes, expected) => {
    const event = getGitForgeWebhookAdapter("gitlab").implementationEvent(
      "Merge Request Hook",
      {
        project: { id: 5 },
        changes,
        object_attributes: {
          action: "update",
          id: 9,
          iid: 1,
          state: "opened",
          draft: true,
          title: "Draft: Checkout",
          url: "https://gitlab.example/team/app/-/merge_requests/1",
          source_branch: "topic",
          target_branch: "main",
        },
      },
    );
    expect(event?.action).toBe("synchronized");
    expect(event?.readinessChange).toBe(expected);
  },
);

test.each(["forgejo", "github"] as const)(
  "%s recognizes readiness webhooks separately from context review events",
  (provider) => {
    const adapter = getGitForgeWebhookAdapter(provider);
    const sha = "a".repeat(40);
    const payload = {
      action: provider === "github" ? "ready_for_review" : "edited",
      changes: { title: { from: "WIP: Checkout" } },
      repository: { id: 3 },
      number: 4,
      pull_request: {
        id: 9,
        number: 4,
        title: "Checkout",
        draft: false,
        html_url: `https://${provider}.com/team/app/pulls/4`,
        state: "open",
        head: { ref: "topic", sha, repo: { id: 3 } },
        base: { ref: "main", sha },
        body: "",
        merged: false,
        merge_commit_sha: null,
        updated_at: "2026-03-01T10:00:00Z",
      },
    };
    expect(adapter.implementationEvent("pull_request", payload)).toMatchObject({
      action: "synchronized",
      readinessChange: "ready",
      repositoryId: 3,
      pullRequest: { number: 4 },
    });
    expect(
      adapter.implementationEvent("pull_request", {
        ...payload,
        action: provider === "github" ? "synchronize" : "edited",
        changes: { body: { from: "Before" } },
      })?.readinessChange,
    ).toBeUndefined();
    payload.pull_request.head.repo.id = 8;
    const fork = adapter.implementationEvent("pull_request", payload);
    if (provider === "github") expect(fork).toBeNull();
    else expect(fork?.repositoryId).toBe(3);
  },
);

test("next links ignore quoted delimiters and match whole relation names", () => {
  expect(
    parseNextLink(
      '<first>; title="a, b; rel=next"; rel=next-page, <second>; REL="prev next"',
    ),
  ).toBe("second");
  expect(parseNextLink('<first>; title="a, b; rel=next"; rel=prev')).toBeNull();
  expect(parseNextLink('<second>; foo; rel="next"')).toBe("second");
  expect(parseNextLink('<second>; rel="next", junk')).toBe("second");
});

test("retry delays take priority and invalid delays fall back to reset timestamps", () => {
  const now = 1_800_000_000_000;
  const headers = new Headers({
    "retry-after": "0",
    "x-ratelimit-reset": "1800000060",
  });
  expect(parseRetryAt(headers, now)).toEqual(new Date(now));
  headers.set("retry-after", "-1");
  expect(parseRetryAt(headers, now)).toEqual(new Date(now + 60_000));
  headers.delete("x-ratelimit-reset");
  headers.set("ratelimit-reset", "1800000060000");
  expect(parseRetryAt(headers, now)).toEqual(new Date(now + 60_000));
  headers.set("ratelimit-reset", "invalid");
  expect(parseRetryAt(headers, now)).toBeUndefined();
});
