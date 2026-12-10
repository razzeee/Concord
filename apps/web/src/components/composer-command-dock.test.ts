import { describe, expect, it } from "vitest";
import {
  canReviewCommand,
  effectiveCommandStatus,
  formatCommandLine,
  formatExpiryCountdown,
  partitionThreadCommands,
  summarizeBackgroundCommands,
} from "./composer-command-dock";

const NOW = Date.parse("2026-12-03T18:00:00.000Z");

function makeCommand(
  overrides: {
    id?: string;
    status?:
      | "policy_denied"
      | "waiting_for_approval"
      | "review_denied"
      | "review_expired"
      | "stale"
      | "execution_queued"
      | "running"
      | "completed"
      | "failed"
      | "timed_out"
      | "cancelled";
    expiresAt?: string | null;
    review?: { outcome: "approved" | "denied" } | null;
    executable?: string;
    args?: string[];
    requestedByUserId?: string;
    requestedDestination?: string;
    requestedSecretName?: string;
  } = {},
) {
  return {
    id: overrides.id ?? "cmd-1",
    status: overrides.status ?? "waiting_for_approval",
    requestedByUserId: overrides.requestedByUserId ?? "user-1",
    ...(overrides.requestedDestination !== undefined
      ? { requestedDestination: overrides.requestedDestination }
      : {}),
    ...(overrides.requestedSecretName !== undefined
      ? { requestedSecretName: overrides.requestedSecretName }
      : {}),
    request: {
      command: {
        executable: overrides.executable ?? "node",
        arguments: overrides.args ?? ["--test"],
        workingDirectory: ".",
      },
    },
    decision: {
      expiresAt:
        overrides.expiresAt === undefined
          ? "2026-12-03T18:15:00.000Z"
          : overrides.expiresAt,
    },
    review: overrides.review ?? null,
  };
}

describe("composer-command-dock helpers", () => {
  it("formats the full command line without truncating arguments", () => {
    const cmd = makeCommand({
      executable: "node",
      args: ["--test", "test/cube.test.mjs", "--reporter=spec"],
    });
    expect(formatCommandLine(cmd)).toBe(
      "node --test test/cube.test.mjs --reporter=spec",
    );
  });

  it("partitions active approvals separately from queued, expired, and finished commands", () => {
    const active = makeCommand({
      id: "active",
      status: "waiting_for_approval",
    });
    const locallyExpired = makeCommand({
      id: "locally-expired",
      status: "waiting_for_approval",
      expiresAt: "2026-12-03T17:59:00.000Z",
    });
    const queued = makeCommand({
      id: "queued",
      status: "execution_queued",
      expiresAt: null,
    });
    const expired = makeCommand({
      id: "expired",
      status: "review_expired",
      expiresAt: "2026-12-03T17:00:00.000Z",
    });
    const done = makeCommand({
      id: "done",
      status: "completed",
      expiresAt: null,
    });

    const result = partitionThreadCommands(
      [active, locallyExpired, queued, expired, done],
      NOW,
    );
    expect(result.pendingApprovals.map((c) => c.id)).toEqual(["active"]);
    expect(result.backgroundCommands.map((c) => c.id)).toEqual([
      "locally-expired",
      "queued",
      "expired",
      "done",
    ]);
    expect(effectiveCommandStatus(locallyExpired, NOW)).toBe("review_expired");
  });

  it("moves pending approvals out of the actionable queue when the session is stale or cancelled", () => {
    const active = makeCommand({
      id: "active",
      status: "waiting_for_approval",
    });
    expect(
      partitionThreadCommands([active], NOW, { stale: true }).pendingApprovals,
    ).toHaveLength(0);
    expect(
      partitionThreadCommands([active], NOW, { cancelled: true })
        .pendingApprovals,
    ).toHaveLength(0);
  });

  it("summarizes background commands in priority order", () => {
    const commands = [
      makeCommand({ status: "execution_queued", expiresAt: null }),
      makeCommand({ status: "execution_queued", expiresAt: null }),
      makeCommand({
        status: "review_expired",
        expiresAt: "2026-12-03T17:00:00.000Z",
      }),
      makeCommand({
        status: "waiting_for_approval",
        expiresAt: "2026-12-03T17:55:00.000Z",
      }),
      makeCommand({ status: "failed", expiresAt: null }),
    ];

    const summary = summarizeBackgroundCommands(commands, NOW);
    expect(summary).toEqual({
      label: "2 queued · 1 failed · 2 expired",
      hasRunning: false,
      hasActive: true,
      hasFailure: true,
    });
  });

  it("enforces review permissions including cross-user review for scoped access", () => {
    const sandboxed = makeCommand({ requestedByUserId: "eng-1" });
    const scopedDest = makeCommand({
      requestedByUserId: "eng-1",
      requestedDestination: "https://registry.npmjs.org",
    });
    const scopedSecret = makeCommand({
      requestedByUserId: "eng-1",
      requestedSecretName: "NPM_TOKEN",
    });

    expect(
      canReviewCommand(sandboxed, {
        userId: "eng-1",
        canManageReviews: false,
        canUseEngineering: true,
      }),
    ).toBe(true);
    expect(
      canReviewCommand(sandboxed, {
        userId: "eng-2",
        canManageReviews: false,
        canUseEngineering: true,
      }),
    ).toBe(false);
    expect(
      canReviewCommand(sandboxed, {
        userId: "rev-1",
        canManageReviews: true,
        canUseEngineering: false,
      }),
    ).toBe(true);
    expect(
      canReviewCommand(scopedDest, {
        userId: "eng-1",
        canManageReviews: false,
        canUseEngineering: true,
      }),
    ).toBe(false);
    expect(
      canReviewCommand(scopedSecret, {
        userId: "eng-1",
        canManageReviews: false,
        canUseEngineering: true,
      }),
    ).toBe(false);
    expect(
      canReviewCommand(scopedSecret, {
        userId: "rev-1",
        canManageReviews: true,
        canUseEngineering: false,
      }),
    ).toBe(true);
  });

  it("formats approval expiry countdowns cleanly", () => {
    expect(formatExpiryCountdown(null, NOW)).toBeNull();
    expect(formatExpiryCountdown("2026-12-03T17:59:59.000Z", NOW)).toBe(
      "Expired",
    );
    expect(formatExpiryCountdown("2026-12-03T18:00:00.000Z", NOW)).toBe(
      "Expired",
    );
    expect(formatExpiryCountdown("2026-12-03T18:00:45.000Z", NOW)).toBe("45s");
    expect(formatExpiryCountdown("2026-12-03T18:14:32.000Z", NOW)).toBe(
      "14m 32s",
    );
    expect(formatExpiryCountdown("2026-12-03T19:05:00.000Z", NOW)).toBe(
      "1h 5m",
    );
  });
});
