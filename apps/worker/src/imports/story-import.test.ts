import { describe, expect, it, vi } from "vitest";
import { parseContextSnapshot } from "@werkli/context";
import {
  convertAdfToMarkdown,
  convertJiraWikiToMarkdown,
  normalizeImportedStoryBody,
} from "./markdown.js";
import { mapExternalIssuesToContextBatch } from "./mapper.js";
import { fetchGitHubIssues } from "./github.js";
import { fetchJiraIssues } from "./jira.js";
import { fetchGitLabIssues } from "./gitlab.js";
import type { ExternalIssueRecord } from "./types.js";

const lookup = async () => [{ address: "93.184.216.34", family: 4 }];

describe("story import markdown normalization", () => {
  it("converts Jira Cloud ADF JSON to normalized Markdown with demoted headings", () => {
    const adf = {
      version: 1,
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Overview" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            {
              type: "text",
              text: "API docs",
              marks: [
                { type: "link", attrs: { href: "https://example.com/docs" } },
              ],
            },
            { type: "text", text: " for " },
            { type: "text", text: "details", marks: [{ type: "strong" }] },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "First item" }],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Second item" }],
                },
              ],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [{ type: "text", text: "const x = 1;" }],
        },
      ],
    };
    const md = convertAdfToMarkdown(adf);
    expect(md).toContain("### Overview");
    expect(md).toContain("[API docs](https://example.com/docs)");
    expect(md).toContain("**details**");
    expect(md).toContain("- First item");
    expect(md).toContain("```ts\nconst x = 1;\n```");
  });

  it("converts Jira Data Center Wiki Markup to normalized Markdown", () => {
    const wiki = [
      "h1. Login Flow",
      "h2. Acceptance Criteria",
      "* User can sign in via [SSO|https://sso.example.com]",
      "* *Error* shown on invalid token",
      "{code:json}",
      '{"ok":true}',
      "{code}",
    ].join("\n");
    const md = convertJiraWikiToMarkdown(wiki);
    expect(md).toContain("### Login Flow");
    expect(md).toContain("[SSO](https://sso.example.com)");
    expect(md).toContain("**Error**");
    expect(md).toContain('```json\n{"ok":true}\n```');
  });

  it("extracts setext acceptance criteria without splitting on code samples", () => {
    const body = normalizeImportedStoryBody(
      "Context\n=======\n\n    ## Acceptance criteria\n\nAcceptance criteria\n----\n- Pay\n\n```\n# sample\n```\n\n  ## Notes\nKeep this",
      {
        provider: "github",
        externalId: "#12",
        externalUrl: "https://example.com/12",
      },
    );
    expect(body.acceptanceCriteria).toBe("- Pay\n\n```\n# sample\n```");
    expect(body.description).toContain("### Context");
    expect(body.description).toContain("    ## Acceptance criteria");
    expect(body.description).toContain("### Notes\nKeep this");
  });

  it("demotes H1/H2 headings, closes unclosed fences, truncates >500 KB bodies, and extracts or falls back on Acceptance criteria", () => {
    const rawWithAc = [
      "# Context",
      "Some intro with unclosed fence:",
      "```ts",
      "export const a = 1;",
      "```",
      "## Acceptance criteria",
      "- Works on desktop",
      "- Works on mobile",
    ].join("\n");
    const extracted = normalizeImportedStoryBody(rawWithAc, {
      provider: "github",
      externalId: "#12",
      externalUrl: "https://github.com/acme/app/issues/12",
    });
    expect(extracted.description).toContain("### Context");
    expect(extracted.description).not.toMatch(/^##?\s/m);
    expect(extracted.acceptanceCriteria).toContain("- Works on desktop");

    const unclosed = "Intro\n```bash\necho hi";
    const fixed = normalizeImportedStoryBody(unclosed, {
      provider: "github",
      externalId: "#13",
      externalUrl: "https://github.com/acme/app/issues/13",
    });
    expect(fixed.description.endsWith("```")).toBe(true);
    expect(fixed.acceptanceCriteria).toContain("To be defined");

    const huge = "x".repeat(520 * 1024);
    const truncated = normalizeImportedStoryBody(huge, {
      provider: "jira",
      externalId: "PROJ-99",
      externalUrl: "https://acme.atlassian.net/browse/PROJ-99",
    });
    expect(truncated.description.length).toBeLessThan(505 * 1024);
    expect(truncated.description).toContain(
      "https://acme.atlassian.net/browse/PROJ-99",
    );
    expect(truncated.truncated).toBe(true);
  });
});

describe("deterministic canonical-context batch mapper", () => {
  it.each(["github", "gitlab"] as const)(
    "assigns only linked %s accounts and keeps the importer as Story owner",
    async (provider) => {
      const assignees = [
        { id: 11, login: "alice", username: "alice" },
        { id: 12, login: "alice", username: "alice" },
        { login: "unknown", username: "unknown" },
      ];
      const options = {
        lookup,
        fetchImpl: async () =>
          Response.json([
            {
              number: 7,
              iid: 7,
              title: "Test",
              state: "closed",
              assignees,
              html_url: "https://github.com/acme/app/issues/7",
              web_url: "https://gitlab.com/acme/app/-/issues/7",
              milestone: { title: "Release" },
            },
          ]),
      };
      const records =
        provider === "github"
          ? await fetchGitHubIssues(
              { repository: "acme/app", token: "token" },
              options,
            )
          : await fetchGitLabIssues(
              { project: "acme/app", token: "token" },
              options,
            );
      const enabledCapabilities = ["core", "product"] as const;
      const batch = mapExternalIssuesToContextBatch(records, {
        existingFiles: [],
        importingUser: "importer",
        storyOwner: "@pm@werkli.test",
        verifiedAccounts: new Map([[11, "@dev@werkli.test"]]),
        enabledCapabilities,
      });
      const [story] = parseContextSnapshot(
        batch.files,
        enabledCapabilities,
      ).artifacts;
      expect(story?.owners).toEqual(["@pm@werkli.test"]);
      expect(story?.properties.delivery).toEqual({
        status: "not-started",
        assignees: ["@dev@werkli.test"],
      });
      expect(story?.properties).toMatchObject({
        external_source: provider,
        external_id: "#7",
        external_url: records[0]!.externalUrl,
      });
      expect(story?.properties).not.toHaveProperty("external_status");
      expect(story?.properties).not.toHaveProperty("external_milestone");
      expect(batch.files[0]?.workflow).toMatchObject({
        milestone: "Release",
        unresolvedAssignees: [{ name: "alice", id: 12 }, { name: "unknown" }],
      });
      expect(batch.warnings.map((w) => w.code)).toEqual([
        "unresolved_assignee",
        "unresolved_assignee",
      ]);
    },
  );
  it("drops an invalid parent without rewriting relationship examples in a Story", () => {
    const feature: ExternalIssueRecord = {
      provider: "github",
      externalId: "#1",
      keyPrefix: "gh-1",
      kind: "feature",
      title: "Setup",
      bodyMarkdown: "[Missing](missing.md)",
      status: "proposed",
      externalStatus: "open",
      externalUrl: "https://github.com/acme/app/issues/1",
      labels: ["true", "42", "a: b", "#tag"],
      milestone: "null",
      assignees: [{ name: "alice" }],
      reporter: null,
      parentExternalId: null,
    };
    const example =
      "```yaml\nrelationships:\n  - type: part-of\n    target: gh-1-setup\n```";
    const story = {
      ...feature,
      kind: "story" as const,
      keyPrefix: "gh-2",
      externalId: "#2",
      externalUrl: "https://github.com/acme/app/issues/2",
      title: "Example:\n---\nstatus: approved",
      bodyMarkdown: example,
    };
    const capabilities = ["core", "product"] as const;
    const { files, warnings } = mapExternalIssuesToContextBatch(
      [feature, story, { ...story, externalId: "#3", parentExternalId: "#1" }],
      {
        importingUser: "alice",
        storyOwner: "@pm@werkli.test",
        verifiedAccounts: new Map(),
        enabledCapabilities: capabilities,
        existingFiles: [],
      },
    );
    expect(warnings.map(({ externalId, code }) => [externalId, code])).toEqual([
      ["#2", "unresolved_assignee"],
      ["#3", "unresolved_assignee"],
      ["#1", "unresolved_link"],
      ["#3", "missing_parent_feature"],
    ]);
    const { artifacts } = parseContextSnapshot(files, capabilities);
    expect(artifacts).toHaveLength(2);
    for (const artifact of artifacts) {
      expect(artifact.errors).toEqual([]);
      expect(artifact.markdown).toContain(example);
      expect(artifact.relationships).toEqual([]);
      expect(artifact.properties).toMatchObject({
        title: story.title,
        status: "proposed",
        external_labels: story.labels,
      });
    }
  });

  it("maps Features, Stories with part-of, subtasks, milestones, conservative statuses, owners, collision slugs, and skips already-imported items", () => {
    const records: ExternalIssueRecord[] = [
      {
        provider: "jira",
        externalId: "PROJ-1",
        keyPrefix: "proj-1",
        kind: "feature",
        title: "Authentication",
        bodyMarkdown: "Auth epic",
        status: "proposed",
        externalStatus: "In Progress",
        externalUrl: "https://acme.atlassian.net/browse/PROJ-1",
        labels: ["security"],
        milestone: null,
        assignees: [{ name: "alice@example.com" }],
        reporter: "pm@example.com",
        parentExternalId: null,
      },
      {
        provider: "jira",
        externalId: "PROJ-2",
        keyPrefix: "proj-2",
        kind: "story",
        title: "User can reset password",
        bodyMarkdown:
          "Reset flow\n\n## Acceptance criteria\n- Email sent within 30s",
        status: "archived",
        externalStatus: "Done",
        externalUrl: "https://acme.atlassian.net/browse/PROJ-2",
        labels: ["auth"],
        milestone: "Sprint 1",
        assignees: [],
        reporter: "bob@example.com",
        parentExternalId: "PROJ-1",
      },
      {
        provider: "jira",
        externalId: "PROJ-3",
        keyPrefix: "proj-3",
        kind: "subtask",
        title: "Add rate limit to reset endpoint",
        bodyMarkdown: "Limit 5/min",
        status: "proposed",
        externalStatus: "To Do",
        externalUrl: "https://acme.atlassian.net/browse/PROJ-3",
        labels: [],
        milestone: null,
        assignees: [],
        reporter: null,
        parentExternalId: "PROJ-2",
      },
      {
        provider: "jira",
        externalId: "PROJ-4",
        keyPrefix: "proj-4",
        kind: "story",
        title: "Orphaned parent link",
        bodyMarkdown: "Still imports unlinked",
        status: "deprecated",
        externalStatus: "Won't Do",
        externalUrl: "https://acme.atlassian.net/browse/PROJ-4",
        labels: [],
        milestone: null,
        assignees: [],
        reporter: null,
        parentExternalId: "PROJ-MISSING",
      },
      {
        provider: "jira",
        externalId: "PROJ-EXISTING",
        keyPrefix: "proj-existing",
        kind: "story",
        title: "Already imported",
        bodyMarkdown: "Should be skipped",
        status: "proposed",
        externalStatus: "Open",
        externalUrl: "https://acme.atlassian.net/browse/PROJ-EXISTING",
        labels: [],
        milestone: null,
        assignees: [],
        reporter: null,
        parentExternalId: null,
      },
    ];

    const existingSnapshot = [
      {
        path: "context/product/stories/proj-existing-already-imported.md",
        content: [
          "---",
          "werkli_version: 1",
          "id: proj-existing-already-imported",
          "type: story",
          "title: Manually edited title",
          "status: approved",
          "owners:",
          "  - pm@example.com",
          "capabilities:",
          "  - product",
          "relationships: []",
          "external_source: jira",
          "external_id: PROJ-EXISTING",
          "---",
          "## Description",
          "",
          "Manual edits",
          "",
          "## Acceptance criteria",
          "",
          "- Preserved",
        ].join("\n"),
      },
    ];

    const result = mapExternalIssuesToContextBatch(records, {
      existingFiles: existingSnapshot,
      importingUser: "importer@example.com",
      storyOwner: "@importer@werkli.test",
      verifiedAccounts: new Map(),
      enabledCapabilities: ["core", "product"],
    });

    expect(result.skippedExistingCount).toBe(1);
    expect(result.importedFeatureCount).toBe(1);
    expect(result.importedStoryCount).toBe(2);
    expect(
      result.warnings.some(
        (w) => w.externalId === "PROJ-4" && w.code === "missing_parent_feature",
      ),
    ).toBe(true);

    const parsed = parseContextSnapshot(
      [...existingSnapshot, ...result.files],
      ["core", "product"],
    ).artifacts;
    for (const artifact of parsed) {
      expect(artifact.errors, artifact.path).toEqual([]);
    }

    const story2 = parsed.find((a) => a.properties.external_id === "PROJ-2")!;
    expect(story2.status).toBe("archived");
    expect(story2.owners).toEqual(["@importer@werkli.test"]);
    expect(
      result.files.find((f) => f.externalId === "PROJ-2")?.workflow,
    ).toMatchObject({ status: "Done", milestone: "Sprint 1" });
    expect(parsed.find((a) => a.type === "feature")?.owners).toEqual([
      "alice@example.com",
    ]);
    expect(story2.relationships).toEqual([
      expect.objectContaining({
        type: "part-of",
        target: "proj-1-authentication",
      }),
    ]);
    expect(story2.markdown).toContain("Add rate limit to reset endpoint");

    const story4 = parsed.find((a) => a.properties.external_id === "PROJ-4")!;
    expect(story4.status).toBe("deprecated");
    expect(story4.owners).toEqual(["@importer@werkli.test"]);
    expect(story4.relationships).toEqual([]);
  });
});

describe("provider adapters (GitHub, Jira Cloud v3, Jira DC v2, GitLab)", () => {
  it.each(["retry", "cancel", "over budget"])(
    "handles a long GitHub Retry-After: %s",
    async (scenario) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const start = Date.now();
        const requests: number[] = [];
        const result = fetchGitHubIssues(
          { repository: "acme/app", token: "gh-tok" },
          {
            lookup,
            budgetMs: scenario === "over budget" ? 90_000 : 180_000,
            isCancelled: async () =>
              scenario === "cancel" && Date.now() > start,
            sleep: async (ms) => {
              vi.setSystemTime(Date.now() + ms);
            },
            fetchImpl: async () => {
              requests.push(Date.now() - start);
              return requests.length === 1
                ? new Response(null, {
                    status: 429,
                    headers: { "Retry-After": "120" },
                  })
                : Response.json([]);
            },
          },
        );
        if (scenario === "retry") {
          await expect(result).resolves.toEqual([]);
          expect(requests).toEqual([0, 120_000]);
        } else {
          await expect(result).rejects.toMatchObject({
            code: scenario === "cancel" ? "import_cancelled" : "rate_limited",
          });
          expect(requests).toEqual([0]);
          expect(Date.now() - start).toBeLessThanOrEqual(5_000);
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("fetches GitHub issues with Link pagination, PR exclusion, parent/sub-issue hierarchy, and Retry-After handling", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      calls += 1;
      const url = String(input);
      expect(
        (init?.headers as Record<string, string> | undefined)?.[
          "Authorization"
        ],
      ).toBe("Bearer gh-tok");
      expect(
        (init?.headers as Record<string, string> | undefined)?.[
          "X-GitHub-Api-Version"
        ],
      ).toBe("2022-11-28");

      if (calls === 1) {
        return new Response("", {
          status: 429,
          headers: { "Retry-After": "0" },
        });
      }
      if (url.includes("page=2")) {
        return new Response(
          JSON.stringify([
            {
              number: 2,
              title: "Child story",
              body: "Story body",
              state: "closed",
              state_reason: "not_planned",
              html_url: "https://github.com/acme/app/issues/2",
              labels: [{ name: "bug" }],
              milestone: { title: "v1.0" },
              assignees: [{ login: "octocat" }],
              user: { login: "author1" },
              parent_issue_url:
                "https://api.github.com/repos/acme/app/issues/1",
            },
            {
              number: 3,
              title: "A PR to ignore",
              body: "PR body",
              state: "open",
              html_url: "https://github.com/acme/app/pull/3",
              pull_request: {
                url: "https://api.github.com/repos/acme/app/pulls/3",
              },
              labels: [],
              assignees: [],
              user: { login: "dev" },
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify([
          {
            number: 1,
            title: "Parent Epic",
            body: "Epic body",
            state: "open",
            state_reason: null,
            type: { name: "Epic" },
            sub_issues_summary: { total: 1 },
            html_url: "https://github.com/acme/app/issues/1",
            labels: [],
            milestone: null,
            assignees: [],
            user: { login: "pm" },
          },
        ]),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: '<https://api.github.com/repos/acme/app/issues?state=all&per_page=100&page=2>; type="application/json"; rel="next"',
          },
        },
      );
    };

    const isCancelled = vi.fn(async () => false);
    const issues = await fetchGitHubIssues(
      { repository: "acme/app", token: "gh-tok" },
      {
        isCancelled,
        fetchImpl: mockFetch,
        sleep: async () => {},
        lookup,
      },
    );

    expect(calls).toBe(3);
    expect(isCancelled).toHaveBeenCalledTimes(calls);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({
      externalId: "#1",
      kind: "feature",
      status: "proposed",
    });
    expect(issues[1]).toMatchObject({
      externalId: "#2",
      kind: "story",
      status: "deprecated",
      parentExternalId: "#1",
      milestone: "v1.0",
    });
  });

  it("rejects pagination outside the issue tracker origin before sending credentials", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("[]", {
          headers: { link: '<https://other.example.test/items>; rel="next"' },
        }),
    );
    await expect(
      fetchGitHubIssues(
        { repository: "acme/app", token: "gh-tok" },
        { fetchImpl, lookup },
      ),
    ).rejects.toMatchObject({ code: "blocked_source_host" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("fetches Jira Cloud v3 issues via POST /rest/api/3/search/jql with nextPageToken cursor", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      calls += 1;
      const url = String(input);
      expect(url).toBe("https://acme.atlassian.net/rest/api/3/search/jql");
      expect(init?.method).toBe("POST");
      expect(
        (init?.headers as Record<string, string> | undefined)?.[
          "Authorization"
        ],
      ).toBe(`Basic ${Buffer.from("pm@acme.com:jira-tok").toString("base64")}`);
      const body = JSON.parse(String(init?.body));
      expect(Array.isArray(body.fields)).toBe(true);
      if (!body.nextPageToken) {
        return new Response(
          JSON.stringify({
            isLast: false,
            nextPageToken: "tok-2",
            issues: [
              {
                key: "APP-1",
                fields: {
                  summary: "Auth Epic",
                  description: {
                    version: 1,
                    type: "doc",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "ADF text" }],
                      },
                    ],
                  },
                  status: {
                    name: "In Progress",
                    statusCategory: { key: "indeterminate" },
                  },
                  issuetype: {
                    name: "Epic",
                    subtask: false,
                    hierarchyLevel: 1,
                  },
                  labels: ["core"],
                  assignee: { displayName: "Alice" },
                  reporter: { displayName: "PM" },
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          isLast: true,
          issues: [
            {
              key: "APP-2",
              fields: {
                summary: "Login Story",
                description: null,
                status: { name: "Done", statusCategory: { key: "done" } },
                issuetype: { name: "Story", subtask: false, hierarchyLevel: 0 },
                parent: { key: "APP-1" },
                labels: [],
                assignee: { displayName: "Alice", accountId: "11" },
                reporter: { displayName: "PM" },
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const issues = await fetchJiraIssues(
      {
        deployment: "cloud",
        baseUrl: "https://acme.atlassian.net",
        projectKey: "APP",
        email: "pm@acme.com",
        token: "jira-tok",
      },
      {
        fetchImpl: mockFetch,
        sleep: async () => {},
        lookup,
      },
    );
    expect(calls).toBe(2);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({
      externalId: "APP-1",
      kind: "feature",
      bodyMarkdown: "ADF text",
      externalUrl: "https://acme.atlassian.net/browse/APP-1",
    });
    expect(issues[1]).toMatchObject({
      externalId: "APP-2",
      kind: "story",
      status: "archived",
      parentExternalId: "APP-1",
    });
    const batch = mapExternalIssuesToContextBatch(issues, {
      existingFiles: [],
      importingUser: "pm",
      storyOwner: "@pm@werkli.test",
      verifiedAccounts: new Map([[11, "@alice@werkli.test"]]),
      enabledCapabilities: ["core", "product"],
    });
    expect(batch.files[1]?.workflow).toEqual({
      status: "Done",
      milestone: null,
      unresolvedAssignees: [{ id: "11", name: "Alice" }],
    });
    expect(batch.files[1]?.content).toContain("assignees: []");
  });

  it("fetches Jira Data Center v2 issues with dynamic gh-epic-link discovery and offset pagination", async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      expect(
        (init?.headers as Record<string, string> | undefined)?.[
          "Authorization"
        ],
      ).toBe("Bearer dc-pat");
      if (url.endsWith("/rest/api/2/field")) {
        return new Response(
          JSON.stringify([
            {
              id: "customfield_10014",
              name: "Epic Link",
              schema: { custom: "com.pyxis.greenhopper.jira:gh-epic-link" },
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      expect(url).toBe("https://jira.corp.example/rest/api/2/search");
      const body = JSON.parse(String(init?.body));
      if (body.startAt === 0) {
        return new Response(
          JSON.stringify({
            startAt: 0,
            maxResults: 1,
            total: 2,
            issues: [
              {
                key: "DC-1",
                fields: {
                  summary: "DC Epic",
                  description: "h1. Heading\n* item",
                  status: { name: "Open", statusCategory: { key: "new" } },
                  issuetype: { name: "Epic", subtask: false },
                  labels: [],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          startAt: 1,
          maxResults: 1,
          total: 2,
          issues: [
            {
              key: "DC-2",
              fields: {
                summary: "DC Story",
                description: "Body",
                status: { name: "Done", statusCategory: { key: "done" } },
                issuetype: { name: "Story", subtask: false },
                customfield_10014: "DC-1",
                assignee: { displayName: "Alice", key: "JIRAUSER101" },
                labels: [],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const issues = await fetchJiraIssues(
      {
        deployment: "data_center",
        baseUrl: "https://jira.corp.example",
        projectKey: "DC",
        token: "dc-pat",
      },
      {
        fetchImpl: mockFetch,
        sleep: async () => {},
        lookup,
      },
    );
    expect(issues).toHaveLength(2);
    expect(issues[0]!.bodyMarkdown).toContain("### Heading");
    expect(issues[1]!.parentExternalId).toBe("DC-1");
    expect(issues[1]!.assignees).toEqual([
      { name: "Alice", id: "JIRAUSER101" },
    ]);
  });

  it("follows an unquoted next relation on GitLab keyset pages", async () => {
    const progress: number[] = [];
    const next =
      "https://gitlab.example.com/api/v4/projects/42/issues?cursor=a,b";
    const issues = await fetchGitLabIssues(
      {
        baseUrl: "https://gitlab.example.com",
        project: "grp/proj",
        token: "gl-pat",
      },
      {
        lookup,
        onProgress: async (count) => {
          progress.push(count);
        },
        fetchImpl: async (url) =>
          String(url) === next
            ? Response.json([{ iid: 2 }])
            : Response.json([{ iid: 1 }], {
                headers: {
                  link: `<https://gitlab.example.com/first>; rel=first, <${next}>; rel=next`,
                },
              }),
      },
    );
    expect(issues.map((issue) => issue.externalId)).toEqual(["#1", "#2"]);
    expect(progress).toEqual([1, 2]);
  });

  it("fetches GitLab issues with keyset pagination, automatic offset fallback, and Epic/Milestone mapping", async () => {
    const pages: (string | null)[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      expect(
        (init?.headers as Record<string, string> | undefined)?.[
          "PRIVATE-TOKEN"
        ],
      ).toBe("gl-pat");
      if (url.includes("pagination=keyset")) {
        return Response.json(
          { message: "Keyset pagination not supported" },
          { status: 400 },
        );
      }
      pages.push(new URL(url).searchParams.get("page"));
      if (url.includes("page=2")) {
        return Response.json([
          {
            id: 200,
            iid: 2,
            title: "Second issue",
            description: "GLFM body",
            state: "closed",
            web_url: "https://gitlab.example.com/grp/proj/-/issues/2",
            labels: ["backend"],
            milestone: { title: "M2" },
            epic: {
              id: 10,
              iid: 5,
              title: "Payments Epic",
              url: "/groups/grp/-/epics/5",
            },
            assignees: [{ username: "jdoe" }],
            author: { username: "pm" },
          },
        ]);
      }
      return Response.json(
        [
          {
            id: 100,
            iid: 1,
            title: "First issue",
            project_id: 42,
            references: { full: "grp/proj#1" },
            description: "First body",
            state: "opened",
            web_url: "https://gitlab.example.com/grp/proj/-/issues/1",
            labels: [],
            milestone: null,
            epic: null,
            assignees: [],
            author: { username: "pm" },
          },
        ],
        { headers: { "x-next-page": "2" } },
      );
    };

    const issues = await fetchGitLabIssues(
      {
        baseUrl: "https://gitlab.example.com",
        project: "grp/proj",
        token: "gl-pat",
      },
      {
        fetchImpl: mockFetch,
        sleep: async () => {},
        lookup,
      },
    );
    expect(pages).toEqual(["1", "2"]);
    expect(
      issues.find((issue) => issue.externalId === "#1")?.projectReferences,
    ).toEqual(["42", "grp/proj"]);
    expect(
      issues.some((i) => i.kind === "feature" && i.title === "Payments Epic"),
    ).toBe(true);
    const second = issues.find((i) => i.externalId === "#2")!;
    expect(second.milestone).toBe("M2");
    expect(second.status).toBe("archived");
    expect(second.parentExternalId).toBe("epic-10");
  });
});
