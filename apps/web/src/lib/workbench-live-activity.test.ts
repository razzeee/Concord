import { describe, expect, test } from "vitest";
import {
  formatNestedToolStatus,
  formatRetryCountdown,
  groupNestedToolsByParent,
} from "./workbench-live-activity";

describe("groupNestedToolsByParent", () => {
  test("groups direct and deeply nested tools under their root active tool and collects orphans", () => {
    const activeTools = [
      { id: "call_cm_1", name: "codemode", status: "running" },
      { id: "call_read_2", name: "read", status: "running" },
    ];
    const nestedTools = [
      {
        id: "call_cm_1/0",
        parentCallId: "call_cm_1",
        name: "grep",
        status: "done",
        summary: { isError: false, durationMs: 42 },
      },
      {
        id: "call_cm_1/0/sub",
        parentCallId: "call_cm_1/0",
        name: "read",
        status: "running",
      },
      {
        id: "call_unknown/0",
        parentCallId: "call_unknown",
        name: "ls",
        status: "running",
      },
    ];

    const grouped = groupNestedToolsByParent(activeTools, nestedTools);
    expect(grouped.byParentId.get("call_cm_1")?.map((t) => t.id)).toEqual([
      "call_cm_1/0",
      "call_cm_1/0/sub",
    ]);
    expect(grouped.byParentId.get("call_read_2")).toBeUndefined();
    expect(grouped.orphanNestedTools.map((t) => t.id)).toEqual([
      "call_unknown/0",
    ]);
  });
});

describe("formatNestedToolStatus", () => {
  test("formats running, done with duration, and failed summaries", () => {
    expect(
      formatNestedToolStatus({
        id: "1",
        parentCallId: "p",
        name: "grep",
        status: "running",
      }),
    ).toBe("running");

    expect(
      formatNestedToolStatus({
        id: "2",
        parentCallId: "p",
        name: "read",
        status: "done",
        summary: { isError: false, durationMs: 45 },
      }),
    ).toBe("done · 45ms");

    expect(
      formatNestedToolStatus({
        id: "3",
        parentCallId: "p",
        name: "bash",
        status: "done",
        summary: { isError: true, durationMs: 1450, error: "exit 1" },
      }),
    ).toBe("failed · 1.5s");
  });
});

describe("formatRetryCountdown", () => {
  test("formats seconds, minutes, and due-now retry states", () => {
    const now = 1_770_000_000_000;
    expect(formatRetryCountdown(now + 12_300, now)).toBe("Retrying in 13s");
    expect(formatRetryCountdown(now + 75_000, now)).toBe("Retrying in 1m 15s");
    expect(formatRetryCountdown(now + 120_000, now)).toBe("Retrying in 2m");
    expect(formatRetryCountdown(now - 500, now)).toBe("Retrying now…");
  });
});
