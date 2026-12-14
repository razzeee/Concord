import { assert, describe, expect, test, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  createWorkspaceContextLookup,
  loadThreadSystemContext,
} from "./workbench-context.js";

function createSelectStub(responses: unknown[]) {
  let index = 0;
  const nextResult = () => responses[index++] ?? [];
  const conditions: SQL[] = [];
  const makeChain = () => {
    const chain = {
      from: () => chain,
      where: (condition: SQL) => {
        conditions.push(condition);
        const result = Promise.resolve(nextResult());
        return Object.assign(result, {
          orderBy: () => result,
          limit: () => result,
          offset: () => result,
        });
      },
    };
    return chain;
  };
  return {
    select: vi.fn(() => makeChain()),
    execute: vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          { capabilities: ["core", "product", "design"], archivedAt: null },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ roles: ["admin"] }] })
      .mockResolvedValueOnce({ rows: [] }),
    conditions,
  };
}

describe("createWorkspaceContextLookup", () => {
  const revision = "a".repeat(40);
  const run = { id: "run-1", revision };
  const actor = {
    kind: "user",
    userId: "b1f81802-5de3-43f2-b641-237319c9388a",
  } as const;
  const productWorkspace = [{ capabilities: ["core", "product"] }];

  test("rechecks design capability on each lookup", async () => {
    const db = createSelectStub([]);
    db.execute
      .mockResolvedValueOnce({
        rows: productWorkspace.map((workspace) => ({
          ...workspace,
          archivedAt: null,
        })),
      })
      .mockResolvedValueOnce({ rows: [{ roles: ["admin"] }] })
      .mockResolvedValueOnce({ rows: [] });
    const loadDesignContext = vi.fn().mockResolvedValue({
      briefs: [],
      gaps: [],
      promptBlock: "Design context",
    });
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: async () => null,
      loadDesignContext,
    });
    expect(await lookup({ action: "design" }, actor)).toEqual({
      text: "Design context",
    });
    const res = await lookup({ action: "design" }, actor);
    expect(res.isError).toBe(true);
    expect(res.text).toContain("cannot access Penpot design context");
    expect(loadDesignContext).toHaveBeenCalledTimes(1);
  });

  test("loads story-linked design briefs and falls back to workspace-wide briefs when story has no boards", async () => {
    const loadDesignContext = vi
      .fn()
      .mockResolvedValueOnce({
        objects: [],
        confirmedObjects: [],
        briefs: [],
        gaps: ["No pinned Penpot design is mapped to this artifact."],
        promptBlock: "",
        linkedCount: 0,
      })
      .mockResolvedValueOnce({
        objects: [],
        confirmedObjects: [],
        briefs: [{ boards: [{ name: "Checkout Board" }] }],
        gaps: [],
        promptBlock: "Penpot Design Brief: Checkout Board",
        linkedCount: 0,
      });

    const db = createSelectStub([]);
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: async () => run,
      defaultStoryArtifactId: "STORY-1",
      loadDesignContext: loadDesignContext as never,
    });

    const res = await lookup({ action: "design" }, actor);
    expect(res.isError).toBeUndefined();
    expect(res.text).toContain("Workspace-wide Penpot briefs (fallback;");
    expect(res.text).toContain("Penpot Design Brief: Checkout Board");
    expect(loadDesignContext).toHaveBeenCalledTimes(2);
    expect(loadDesignContext).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      "ws-1",
      {
        storyArtifactId: "STORY-1",
        fullBriefs: true,
      },
    );
    expect(loadDesignContext).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      "ws-1",
      { fullBriefs: true },
    );
  });

  test("resolves the legacy thread's story path for on-demand design context", async () => {
    const db = createSelectStub([[{ stableId: "STORY-42" }]]);
    const loadDesignContext = vi.fn().mockResolvedValue({
      objects: [],
      confirmedObjects: [],
      briefs: [{ boards: [{ name: "Story 42 Board" }] }],
      gaps: [],
      promptBlock: "Penpot Design Brief: Story 42 Board",
      linkedCount: 1,
    });

    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: async () => run,
      defaultStoryPath: "context/product/stories/story-42.md",
      loadDesignContext: loadDesignContext as never,
    });

    const res = await lookup({ action: "design" }, actor);
    expect(res.text).toContain("Penpot Design Brief: Story 42 Board");
    expect(loadDesignContext).toHaveBeenCalledWith(expect.anything(), "ws-1", {
      storyArtifactId: "STORY-42",
      fullBriefs: true,
    });
  });

  test("lists and searches artifacts by type once a context index is available", async () => {
    const db = createSelectStub([
      productWorkspace,
      productWorkspace,
      [
        {
          path: "context/product/stories/billing.md",
          stableId: "STORY-9",
          type: "story",
          title: "Billing Summary",
          status: "approved",
        },
      ],
      productWorkspace,
      [
        {
          path: "context/product/decisions/glossary.md",
          stableId: "decision-glossary",
          type: "decision",
          title: "Glossary",
          status: "active",
        },
      ],
      productWorkspace,
    ]);
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValue(run),
    });

    const empty = await lookup({ action: "list" });
    expect(empty.isError).toBeUndefined();
    expect(empty.text).toContain("No indexed canonical context repository");
    const searched = await lookup({
      action: "search",
      query: "billing",
      type: "story",
    });
    expect(searched.isError).toBeUndefined();
    expect(searched.text).toContain("1 result");
    expect(searched.text).toContain("STORY-9: Billing Summary");

    const glossary = await lookup({ action: "list", type: "glossary" });
    expect(glossary.text).toContain("[glossary] decision-glossary: Glossary");

    const unknown = await lookup({ action: "list", type: "not-a-type" });
    expect(unknown.text).toContain('for type "not-a-type"');
  });

  test("requires idOrPath for action=get and returns artifact markdown with relationships", async () => {
    const db = createSelectStub([
      productWorkspace,
      productWorkspace,
      [
        {
          id: "art-1",
          path: "context/product/stories/billing.md",
          stableId: "STORY-9",
          type: "story",
          title: "Billing Summary",
          status: "approved",
          markdown: "## Acceptance Criteria\nShow monthly total.",
          properties: { owners: ["billing-team"], custom: "kept" },
        },
      ],
      [
        {
          type: "part-of",
          target: "FEAT-2",
          targetPath: "context/product/features/billing.md",
        },
      ],
      productWorkspace,
      [],
    ]);
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: async () => run,
    });

    const missingArg = await lookup({ action: "get" });
    expect(missingArg.isError).toBe(true);
    expect(missingArg.text).toContain("idOrPath is required");

    const found = await lookup({ action: "get", idOrPath: "STORY-9" });
    expect(found.isError).toBeUndefined();
    expect(found.text).toContain("Path: context/product/stories/billing.md");
    expect(found.text).toContain(
      "- part-of: FEAT-2 (context/product/features/billing.md)",
    );
    expect(found.text).toContain("Show monthly total.");
    expect(found.text).toContain('"custom": "kept"');

    const notFound = await lookup({ action: "get", idOrPath: "MISSING" });
    expect(notFound.isError).toBe(true);
    expect(notFound.text).toContain('artifact "MISSING" was not found');
  });

  test("allows an engineer to read design context and requires an acting user", async () => {
    const db = createSelectStub([]);
    db.execute
      .mockReset()
      .mockResolvedValueOnce({
        rows: [{ capabilities: ["core", "design"], archivedAt: null }],
      })
      .mockImplementationOnce(async (query: SQL) => ({
        rows: [
          {
            roles: new PgDialect()
              .sqlToQuery(query)
              .params.includes(actor.userId)
              ? ["engineer"]
              : ["admin"],
          },
        ],
      }))
      .mockResolvedValueOnce({ rows: [] });
    const loadDesignContext = vi
      .fn()
      .mockResolvedValue({ briefs: [], promptBlock: "Design context" });
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: async () => run,
      loadDesignContext,
    });
    const result = await lookup({ action: "design" }, actor);
    expect(result).toEqual({ text: "Design context" });
    expect((await lookup({ action: "design" })).isError).toBe(true);
    expect(loadDesignContext).toHaveBeenCalledTimes(1);
  });

  test("provides a continuation for long artifacts without splitting a surrogate pair", async () => {
    const artifact = {
      id: "art-1",
      path: "story.md",
      markdown: `${"x".repeat(17999)}🏷remainder`,
    };
    const relationships = [{ type: "depends_on", target: "STORY-2" }];
    const db = createSelectStub([
      productWorkspace,
      [artifact],
      relationships,
      productWorkspace,
      [artifact],
      relationships,
      productWorkspace,
      [artifact],
      [],
    ]);
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: async () => run,
    });
    const first = await lookup({ action: "get", idOrPath: artifact.path });
    expect(first.text).toContain("offset=17999");
    const revision = /revision="([a-f0-9]+)"/.exec(first.text)?.[1];
    assert.isDefined(revision);
    const continuation = {
      action: "get",
      idOrPath: artifact.path,
      offset: 17999,
      revision,
    } as const;
    const next = await lookup(continuation);
    expect(next.text).toContain(
      "🏷remainder\n\nRelationships:\n- depends_on: STORY-2",
    );
    expect((await lookup(continuation)).isError).toBe(true);
  });

  test("paginates Penpot briefs and rejects a continuation after the briefs change", async () => {
    const db = createSelectStub([]);
    db.execute.mockReset().mockImplementation(async (query: SQL) => {
      const { sql } = new PgDialect().sqlToQuery(query);
      if (sql.includes("repository_access_sources")) return { rows: [] };
      return {
        rows: sql.includes("workspace_memberships")
          ? [{ roles: ["admin"] }]
          : [{ capabilities: ["core", "design"], archivedAt: null }],
      };
    });
    const promptBlock = `${"x".repeat(18_000)}Later brief`;
    const loadDesignContext = vi
      .fn()
      .mockResolvedValue({ briefs: [], gaps: [], promptBlock });
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: async () => run,
      loadDesignContext,
    });
    const first = await lookup({ action: "design" }, actor);
    const revision = /revision="([a-f0-9]+)"/.exec(first.text)?.[1];
    expect(first.text).toContain("offset=18000");
    assert.isDefined(revision);
    const continuation = {
      action: "design",
      offset: 18_000,
      revision,
    } as const;
    expect(await lookup(continuation, actor)).toEqual({ text: "Later brief" });
    loadDesignContext.mockResolvedValue({
      briefs: [],
      gaps: [],
      promptBlock: `${promptBlock} updated`,
    });
    expect((await lookup(continuation, actor)).isError).toBe(true);
  });

  test("offers a continuation when the index has more matches", async () => {
    const rows = Array.from({ length: 51 }, (_, index) => ({
      path: `story-${index}.md`,
      type: "story",
    }));
    const db = createSelectStub([
      productWorkspace,
      rows,
      productWorkspace,
      rows.slice(50),
      [{ capabilities: ["core"] }],
    ]);
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      latestContextRun: async () => run,
    });
    const first = await lookup({ action: "list", type: "story" });
    expect(first.text).toContain("offset=50");
    expect(first.text).not.toContain("story-50.md");
    const revision = /revision="([a-f0-9]+)"/.exec(first.text)?.[1];
    assert.isDefined(revision);
    const continuation = {
      action: "list",
      type: "story",
      offset: 50,
      revision,
    } as const;
    const next = await lookup(continuation);
    expect(next.text).toContain("story-50.md");
    expect(next.text).not.toContain("Next page:");
    expect((await lookup(continuation)).isError).toBe(true);
  });
});

describe("loadThreadSystemContext", () => {
  const revision = "abcdef1234567890abcdef1234567890abcdef12";
  const input = {
    workspaceId: "ws-1",
    latestContextRun: async () => ({ id: "run-1", revision }),
    thread: {
      id: "thread-1",
      branch: "feat/checkout",
      baseBranch: "main",
      storyArtifactId: "STORY-1",
      storyPath: "context/product/stories/old-checkout.md",
    },
  };
  const capabilities = ["core", "product", "design"];

  test("primes only a bounded, authoritative story from the current index by stable ID", async () => {
    const db = createSelectStub([
      [{ capabilities }],
      [
        {
          path: "context/product/stories/checkout.md",
          stableId: "STORY-1",
          title: "Checkout Flow".repeat(800),
          markdown: `${"x".repeat(3999)}🏷extra`,
        },
      ],
    ]);
    const prompt = await loadThreadSystemContext(db as never, input);
    expect(db.select).toHaveBeenCalledTimes(2);
    const { sql, params } = new PgDialect().sqlToQuery(db.conditions[1]!);
    expect(sql).toContain('"authoritative" =');
    expect(sql).toContain('"capabilities" <@');
    expect(sql).toContain('"type" in');
    expect(sql).toContain('"stable_id" =');
    expect(sql).not.toContain('"path" =');
    expect(params).toEqual([
      "run-1",
      true,
      '{"core","product","design"}',
      "story",
      "feature",
      "STORY-1",
    ]);
    expect(prompt).toContain("Current Workbench thread ID: thread-1");
    expect(prompt).toContain(
      "Target Product Story (context/product/stories/checkout.md):",
    );
    expect(prompt).toContain(`Indexed revision: ${revision}`);
    expect(prompt).toContain("🏷\n... (truncated; use `workspace_context`");
    expect(prompt).not.toContain("extra");
    expect(prompt.length).toBeLessThan(6_000);
  });

  test("uses the path for legacy threads and explicitly reports an unavailable story", async () => {
    const db = createSelectStub([[{ capabilities }], []]);
    const prompt = await loadThreadSystemContext(db as never, {
      ...input,
      thread: { ...input.thread, storyArtifactId: null },
    });
    const { sql, params } = new PgDialect().sqlToQuery(db.conditions[1]!);
    expect(sql).toContain('"path" =');
    expect(params).toContain(input.thread.storyPath);
    expect(prompt).toContain(
      `is unavailable as an authoritative story at indexed revision ${revision}`,
    );
    expect(prompt).not.toContain("Target Product Story");
  });

  test("skips the index for an unlinked thread and reports a missing index for a linked one", async () => {
    const db = createSelectStub([[{ capabilities }]]);
    const latestContextRun = vi.fn(async () => null);
    const unlinked = await loadThreadSystemContext(db as never, {
      ...input,
      latestContextRun,
      thread: { ...input.thread, storyArtifactId: null, storyPath: null },
    });
    expect(latestContextRun).not.toHaveBeenCalled();
    expect(db.select).not.toHaveBeenCalled();
    expect(unlinked).toContain("Current Workbench thread ID: thread-1");
    const linked = await loadThreadSystemContext(db as never, {
      ...input,
      latestContextRun,
    });
    expect(linked).toContain(
      'Linked product story "STORY-1" is unavailable: no canonical context index',
    );
    expect(db.select).toHaveBeenCalledTimes(1);
  });
});
