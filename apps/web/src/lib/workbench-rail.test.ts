import { describe, expect, test } from "vitest";
import {
  createInitialWorkbenchSeenState,
  getWorkbenchThreadUnreadState,
  markWorkbenchThreadSeen,
  matchesWorkbenchAnalysisSearch,
  matchesWorkbenchThreadSearch,
  readWorkbenchSeenState,
  workbenchSeenStorageKey,
  writeWorkbenchSeenState,
} from "./workbench-rail";

const stories = [
  {
    id: "story-1",
    path: "product/stories/checkout-flow.md",
    title: "Checkout Flow Redesign",
  },
  {
    id: "story-2",
    path: "product/stories/sso-login.md",
    title: "SSO Login",
  },
];

describe("matchesWorkbenchThreadSearch", () => {
  const thread = {
    id: "t-1",
    title: "Implement cart totals",
    branch: "concord/impl-cart-totals",
    storyArtifactId: "story-1",
    storyPath: "product/stories/checkout-flow.md",
  };

  test("matches empty or whitespace query", () => {
    expect(matchesWorkbenchThreadSearch(thread, "", stories)).toBe(true);
    expect(matchesWorkbenchThreadSearch(thread, "   ", stories)).toBe(true);
  });

  test("matches title, branch, story path, and linked story title case-insensitively", () => {
    expect(matchesWorkbenchThreadSearch(thread, "CART TOTALS", stories)).toBe(
      true,
    );
    expect(matchesWorkbenchThreadSearch(thread, "impl-cart", stories)).toBe(
      true,
    );
    expect(matchesWorkbenchThreadSearch(thread, "checkout-flow", stories)).toBe(
      true,
    );
    expect(matchesWorkbenchThreadSearch(thread, "Redesign", stories)).toBe(
      true,
    );
    expect(matchesWorkbenchThreadSearch(thread, "sso-login", stories)).toBe(
      false,
    );
  });
});

describe("matchesWorkbenchAnalysisSearch", () => {
  test("matches instruction text or linked story title/path", () => {
    const session = {
      id: "s-1",
      instruction: "Audit authentication error handling",
      origin: { kind: "artifact", artifactId: "story-2" },
    };
    expect(matchesWorkbenchAnalysisSearch(session, "audit auth", stories)).toBe(
      true,
    );
    expect(matchesWorkbenchAnalysisSearch(session, "SSO Login", stories)).toBe(
      true,
    );
    expect(matchesWorkbenchAnalysisSearch(session, "sso-login", stories)).toBe(
      true,
    );
    expect(matchesWorkbenchAnalysisSearch(session, "checkout", stories)).toBe(
      false,
    );
  });
});

describe("workbench unread state persistence", () => {
  function createMemoryStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
    };
  }

  test("persists seen state isolated per user and workspace", () => {
    const storage = createMemoryStorage();
    const base = createInitialWorkbenchSeenState(1_000);
    const updated = markWorkbenchThreadSeen(base, {
      id: "t-1",
      updatedAt: new Date(2_000).toISOString(),
      pendingQuestionCount: 1,
      pendingApprovalCount: 0,
    });
    writeWorkbenchSeenState(storage, "user-a", "ws-1", updated);

    const loadedSame = readWorkbenchSeenState(storage, "user-a", "ws-1", 5_000);
    expect(loadedSame.threads["t-1"]).toEqual({
      seenAt: 2_000,
      pendingQuestionCount: 1,
      pendingApprovalCount: 0,
    });

    const loadedOtherUser = readWorkbenchSeenState(
      storage,
      "user-b",
      "ws-1",
      5_000,
    );
    expect(loadedOtherUser.threads).toEqual({});
    expect(loadedOtherUser.initializedAt).toBe(5_000);

    expect(workbenchSeenStorageKey("user-a", "ws-1")).not.toBe(
      workbenchSeenStorageKey("user-a", "ws-2"),
    );
  });

  test("detects new activity, blocked questions/approvals, and clears when viewed", () => {
    let state = createInitialWorkbenchSeenState(10_000);

    expect(
      getWorkbenchThreadUnreadState(
        {
          id: "t-old",
          updatedAt: new Date(5_000).toISOString(),
          pendingQuestionCount: 0,
          pendingApprovalCount: 0,
        },
        state,
        false,
      ),
    ).toEqual({ unread: false, reason: null });

    expect(
      getWorkbenchThreadUnreadState(
        {
          id: "t-new",
          updatedAt: new Date(15_000).toISOString(),
          pendingQuestionCount: 0,
          pendingApprovalCount: 0,
        },
        state,
        false,
      ),
    ).toEqual({ unread: true, reason: "activity" });

    expect(
      getWorkbenchThreadUnreadState(
        {
          id: "t-blocked",
          updatedAt: new Date(5_000).toISOString(),
          pendingQuestionCount: 0,
          pendingApprovalCount: 1,
        },
        state,
        false,
      ),
    ).toEqual({ unread: true, reason: "blocked" });

    state = markWorkbenchThreadSeen(state, {
      id: "t-new",
      updatedAt: new Date(15_000).toISOString(),
      pendingQuestionCount: 0,
      pendingApprovalCount: 0,
    });
    expect(
      getWorkbenchThreadUnreadState(
        {
          id: "t-new",
          updatedAt: new Date(15_000).toISOString(),
          pendingQuestionCount: 0,
          pendingApprovalCount: 0,
        },
        state,
        false,
      ),
    ).toEqual({ unread: false, reason: null });

    expect(
      getWorkbenchThreadUnreadState(
        {
          id: "t-new",
          updatedAt: new Date(20_000).toISOString(),
          pendingQuestionCount: 0,
          pendingApprovalCount: 0,
        },
        state,
        false,
      ),
    ).toEqual({ unread: true, reason: "activity" });

    expect(
      getWorkbenchThreadUnreadState(
        {
          id: "t-new",
          updatedAt: new Date(20_000).toISOString(),
          pendingQuestionCount: 2,
          pendingApprovalCount: 1,
        },
        state,
        true,
      ),
    ).toEqual({ unread: false, reason: null });

    expect(
      getWorkbenchThreadUnreadState(
        {
          id: "t-new",
          updatedAt: new Date(15_000).toISOString(),
          pendingQuestionCount: 1,
          pendingApprovalCount: 0,
        },
        state,
        false,
      ),
    ).toEqual({ unread: true, reason: "blocked" });

    state = markWorkbenchThreadSeen(state, {
      id: "t-new",
      updatedAt: new Date(15_000).toISOString(),
      pendingQuestionCount: 1,
      pendingApprovalCount: 0,
    });
    expect(
      getWorkbenchThreadUnreadState(
        {
          id: "t-new",
          updatedAt: new Date(25_000).toISOString(),
          pendingQuestionCount: 1,
          pendingApprovalCount: 0,
        },
        state,
        false,
      ),
    ).toEqual({ unread: true, reason: "blocked" });
  });
});
