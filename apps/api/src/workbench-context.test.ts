import { describe, expect, test, vi } from "vitest";
import {
  createWorkspaceContextLookup,
  formatWorkspaceContextSummary,
  isGlossaryArtifact,
  loadThreadSystemContext,
} from "./workbench-context.js";

function createSelectStub(responses: unknown[]) {
  let index = 0;
  const nextResult = () => responses[index++] ?? [];
  const makeChain = () => {
    const chain = {
      from: () => chain,
      where: () => {
        const result = Promise.resolve(nextResult());
        return Object.assign(result, {
          orderBy: () => ({ limit: () => result }),
          limit: () => result,
        });
      },
    };
    return chain;
  };
  return {
    select: vi.fn(() => makeChain()),
  };
}

describe("formatWorkspaceContextSummary", () => {
  test("formats a compact canonical context index and includes bounded glossary excerpts", () => {
    const summary = formatWorkspaceContextSummary({
      revision: "abcdef1234567890abcdef1234567890abcdef12",
      totalCount: 30,
      artifacts: [
        {
          path: "context/product/features/checkout.md",
          stableId: "FEAT-1",
          type: "feature",
          title: "Checkout Flow",
          status: "active",
        },
        {
          path: "context/product/stories/cart.md",
          stableId: "STORY-1",
          type: "story",
          title: "Cart Summary",
          status: "approved",
        },
        {
          path: "context/product/glossary.md",
          stableId: null,
          type: null,
          title: "Domain Glossary",
          status: "active",
          markdown: "## Cart\nA collection of items awaiting checkout.",
        },
      ],
    });

    expect(summary).toContain(
      "Workspace Canonical Context Index (revision abcdef123456, 30 authoritative artifacts):",
    );
    expect(summary).toContain(
      "- [feature] FEAT-1: Checkout Flow (context/product/features/checkout.md, active)",
    );
    expect(summary).toContain(
      "- [story] STORY-1: Cart Summary (context/product/stories/cart.md, approved)",
    );
    expect(summary).toContain("... and 27 more.");
    expect(summary).toContain(
      "Workspace Glossary (context/product/glossary.md):",
    );
    expect(summary).toContain("A collection of items awaiting checkout.");
  });

  test("returns empty string when there are no artifacts", () => {
    expect(
      formatWorkspaceContextSummary({ revision: "abc", artifacts: [] }),
    ).toBe("");
  });

  test("detects glossary artifacts by path or title", () => {
    expect(
      isGlossaryArtifact({ path: "context/GLOSSARY.md", title: null }),
    ).toBe(true);
    expect(
      isGlossaryArtifact({
        path: "context/terms.md",
        title: "Product Glossary",
      }),
    ).toBe(true);
    expect(
      isGlossaryArtifact({ path: "context/story.md", title: "Checkout" }),
    ).toBe(false);
  });
});

describe("createWorkspaceContextLookup", () => {
  const revision = "a".repeat(40);
  const run = { id: "run-1", revision };

  test("fails closed on design lookup when design capability is disabled", async () => {
    const lookup = createWorkspaceContextLookup({} as never, {
      workspaceId: "ws-1",
      capabilities: ["core", "product"],
      latestContextRun: async () => null,
    });
    const res = await lookup({ action: "design" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("Design capability is not enabled");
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

    const lookup = createWorkspaceContextLookup({} as never, {
      workspaceId: "ws-1",
      capabilities: ["core", "product", "design"],
      latestContextRun: async () => run,
      defaultStoryArtifactId: "STORY-1",
      loadDesignContext: loadDesignContext as never,
    });

    const res = await lookup({ action: "design" });
    expect(res.isError).toBeUndefined();
    expect(res.text).toContain("Penpot Design Brief: Checkout Board");
    expect(loadDesignContext).toHaveBeenCalledTimes(2);
    expect(loadDesignContext).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      "ws-1",
      {
        storyArtifactId: "STORY-1",
      },
    );
    expect(loadDesignContext).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      "ws-1",
    );
  });

  test("resolves a story path passed to action=design to its stableId", async () => {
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
      capabilities: ["core", "product", "design"],
      latestContextRun: async () => run,
      loadDesignContext: loadDesignContext as never,
    });

    const res = await lookup({
      action: "design",
      idOrPath: "context/product/stories/story-42.md",
    });
    expect(res.text).toContain("Penpot Design Brief: Story 42 Board");
    expect(loadDesignContext).toHaveBeenCalledWith(expect.anything(), "ws-1", {
      storyArtifactId: "STORY-42",
    });
  });

  test("returns a clear message when no canonical context index exists", async () => {
    const lookup = createWorkspaceContextLookup({} as never, {
      workspaceId: "ws-1",
      capabilities: ["core", "product"],
      latestContextRun: async () => null,
    });
    const res = await lookup({ action: "list" });
    expect(res.isError).toBeUndefined();
    expect(res.text).toContain("No indexed canonical context repository");
  });

  test("lists and searches artifacts with SQL-level type filtering", async () => {
    const db = createSelectStub([
      [
        {
          path: "context/product/stories/billing.md",
          stableId: "STORY-9",
          type: "story",
          title: "Billing Summary",
          status: "approved",
        },
      ],
      [
        {
          path: "context/product/glossary.md",
          stableId: null,
          type: null,
          title: "Glossary",
          status: "active",
        },
      ],
    ]);
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      capabilities: ["core", "product"],
      latestContextRun: async () => run,
    });

    const searched = await lookup({
      action: "search",
      query: "billing",
      type: "story",
    });
    expect(searched.isError).toBeUndefined();
    expect(searched.text).toContain("1 result");
    expect(searched.text).toContain("STORY-9: Billing Summary");

    const glossary = await lookup({ action: "list", type: "glossary" });
    expect(glossary.text).toContain("[glossary] Glossary");

    const unknown = await lookup({ action: "list", type: "not-a-type" });
    expect(unknown.text).toContain('for type "not-a-type"');
    expect(db.select).toHaveBeenCalledTimes(2);
  });

  test("requires idOrPath for action=get and returns artifact markdown with relationships", async () => {
    const db = createSelectStub([
      [
        {
          id: "art-1",
          path: "context/product/stories/billing.md",
          stableId: "STORY-9",
          type: "story",
          title: "Billing Summary",
          status: "approved",
          markdown: "## Acceptance Criteria\nShow monthly total.",
        },
      ],
      [
        {
          type: "part-of",
          target: "FEAT-2",
          targetPath: "context/product/features/billing.md",
        },
      ],
      [],
    ]);
    const lookup = createWorkspaceContextLookup(db as never, {
      workspaceId: "ws-1",
      capabilities: ["core", "product"],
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

    const notFound = await lookup({ action: "get", idOrPath: "MISSING" });
    expect(notFound.isError).toBe(true);
    expect(notFound.text).toContain('artifact "MISSING" was not found');
  });
});

describe("loadThreadSystemContext", () => {
  test("produces deterministic output across turns and orders linked-story lookups explicitly", async () => {
    const orderByCalls: unknown[][] = [];
    const buildDb = () => {
      const responses: unknown[] = [
        [{ capabilities: ["core", "product", "design"] }],
        [
          {
            path: "context/product/stories/checkout.md",
            title: "Checkout Flow",
            markdown: "## Goal\nAllow checkout.",
          },
        ],
        [
          {
            path: "context/product/features/checkout.md",
            stableId: "FEAT-1",
            type: "feature",
            title: "Checkout",
            status: "active",
          },
        ],
        [],
        [{ count: 1 }],
      ];
      let index = 0;
      const nextResult = () => responses[index++] ?? [];
      const makeChain = () => {
        const chain = {
          from: () => chain,
          where: () => {
            const result = Promise.resolve(nextResult());
            return Object.assign(result, {
              orderBy: (...cols: unknown[]) => {
                orderByCalls.push(cols);
                return { limit: () => result };
              },
              limit: () => result,
            });
          },
        };
        return chain;
      };
      return { select: vi.fn(() => makeChain()) };
    };

    const loadDesignContext = vi.fn().mockResolvedValue({
      objects: [],
      confirmedObjects: [],
      briefs: [{ boards: [{ name: "Checkout Board" }] }],
      gaps: [],
      promptBlock: "Penpot Design Brief: Checkout Board",
      linkedCount: 1,
    });
    const thread = {
      id: "thread-1",
      branch: "feat/checkout",
      baseBranch: "main",
      storyArtifactId: "STORY-1",
      storyPath: "context/product/stories/checkout.md",
    };

    const first = await loadThreadSystemContext(buildDb() as never, {
      workspaceId: "ws-1",
      thread,
      latestContextRun: async () => ({
        id: "run-1",
        revision: "abcdef1234567890abcdef1234567890abcdef12",
      }),
      loadDesignContext: loadDesignContext as never,
    });
    const orderCallsAfterFirst = orderByCalls.length;
    const second = await loadThreadSystemContext(buildDb() as never, {
      workspaceId: "ws-1",
      thread,
      latestContextRun: async () => ({
        id: "run-1",
        revision: "abcdef1234567890abcdef1234567890abcdef12",
      }),
      loadDesignContext: loadDesignContext as never,
    });

    expect(first).toBe(second);
    expect(first).toContain("Current Workbench thread ID: thread-1");
    expect(first).toContain(
      "Target Product Story (context/product/stories/checkout.md):",
    );
    expect(first).toContain(
      "Workspace Canonical Context Index (revision abcdef123456",
    );
    expect(first).toContain("Penpot Design Brief: Checkout Board");
    expect(orderCallsAfterFirst).toBe(3);
  });
});
