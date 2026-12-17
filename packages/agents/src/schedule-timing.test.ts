import { describe, expect, test } from "vitest";
import {
  ONE_OFF_GRACE_WINDOW_MS,
  computeNextRunTimes,
  evaluateDowntimeRecovery,
  formatCadenceSummary,
  parseCronExpression,
  validateScheduleTiming,
} from "./schedule-timing.js";

describe("schedule timing", () => {
  test("parses valid 5-field cron expressions and rejects invalid ones", () => {
    expect(parseCronExpression("0 * * * *").ok).toBe(true);
    expect(parseCronExpression("0 2 * * *").ok).toBe(true);
    expect(parseCronExpression("*/15 9-17 * * 1-5").ok).toBe(true);
    expect(parseCronExpression("0 0 1,15 * *").ok).toBe(true);

    const sundaySeven = parseCronExpression("0 9 * * 7");
    expect(sundaySeven.ok).toBe(true);
    if (sundaySeven.ok) {
      expect(sundaySeven.value.daysOfWeek.has(0)).toBe(true);
    }

    expect(parseCronExpression("0 * * *").ok).toBe(false);
    expect(parseCronExpression("0 0 * * * *").ok).toBe(false);
    expect(parseCronExpression("60 * * * *").ok).toBe(false);
    expect(parseCronExpression("0 24 * * *").ok).toBe(false);
    expect(parseCronExpression("*/0 * * * *").ok).toBe(false);
    expect(parseCronExpression("10-5 * * * *").ok).toBe(false);
    expect(parseCronExpression("foo bar baz qux quux").ok).toBe(false);
  });

  test("keeps weekday matches when the day of month cannot occur", () => {
    expect(
      computeNextRunTimes(
        {
          triggerKind: "recurring",
          cronExpression: "0 9 31 2 1/2",
          timezone: "UTC",
        },
        new Date("2026-01-31T12:00Z"),
        2,
      ),
    ).toEqual([new Date("2026-02-02T09:00Z"), new Date("2026-02-04T09:00Z")]);
  });

  test("skips a missing local hour rather than shifting a Run", () => {
    expect(
      computeNextRunTimes(
        {
          triggerKind: "recurring",
          cronExpression: "30 2 * * *",
          timezone: "America/New_York",
        },
        new Date("2026-03-08T00:00Z"),
        1,
      ),
    ).toEqual([new Date("2026-03-09T06:30Z")]);
  });

  test("computes next 3 runs for recurring presets in UTC", () => {
    const from = new Date("2026-12-04T12:10:00.000Z");
    const hourly = computeNextRunTimes(
      {
        triggerKind: "recurring",
        cronExpression: "0 * * * *",
        timezone: "UTC",
      },
      from,
      3,
    );
    expect(hourly.map((d) => d.toISOString())).toEqual([
      "2026-12-04T13:00:00.000Z",
      "2026-12-04T14:00:00.000Z",
      "2026-12-04T15:00:00.000Z",
    ]);

    const daily = computeNextRunTimes(
      {
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
      },
      from,
      3,
    );
    expect(daily.map((d) => d.toISOString())).toEqual([
      "2026-12-05T02:00:00.000Z",
      "2026-12-06T02:00:00.000Z",
      "2026-12-07T02:00:00.000Z",
    ]);

    const weeklyMonday = computeNextRunTimes(
      {
        triggerKind: "recurring",
        cronExpression: "0 7 * * 1",
        timezone: "UTC",
      },
      from,
      3,
    );
    expect(weeklyMonday.map((d) => d.toISOString())).toEqual([
      "2026-12-07T07:00:00.000Z",
      "2026-12-14T07:00:00.000Z",
      "2026-12-21T07:00:00.000Z",
    ]);
  });

  test("respects DST spring-forward transitions in America/New_York", () => {
    const from = new Date("2026-03-07T12:00:00.000Z");
    const runs = computeNextRunTimes(
      {
        triggerKind: "recurring",
        cronExpression: "0 9 * * *",
        timezone: "America/New_York",
      },
      from,
      3,
    );
    expect(runs.map((d) => d.toISOString())).toEqual([
      "2026-03-07T14:00:00.000Z",
      "2026-03-08T13:00:00.000Z",
      "2026-03-09T13:00:00.000Z",
    ]);
  });

  test("respects DST fall-back transitions without double-firing the repeated hour", () => {
    const from = new Date("2026-10-31T00:00:00.000Z");
    const runs = computeNextRunTimes(
      {
        triggerKind: "recurring",
        cronExpression: "30 1 * * *",
        timezone: "America/New_York",
      },
      from,
      3,
    );
    expect(runs.map((d) => d.toISOString())).toEqual([
      "2026-10-31T05:30:00.000Z",
      "2026-11-01T05:30:00.000Z",
      "2026-11-02T06:30:00.000Z",
    ]);
  });

  test("orders unsorted cron fields after the clock has moved back", () => {
    const runs = computeNextRunTimes(
      {
        triggerKind: "recurring",
        cronExpression: "45,15 2,1 * * *",
        timezone: "America/New_York",
      },
      new Date("2026-11-01T06:10:00Z"),
      3,
    );
    expect(runs.map((run) => run.toISOString())).toEqual([
      "2026-11-01T07:15:00.000Z",
      "2026-11-01T07:45:00.000Z",
      "2026-11-02T06:15:00.000Z",
    ]);
  });

  test("fires only at the first occurrence of a repeated half hour on Lord Howe Island", () => {
    const runs = computeNextRunTimes(
      {
        triggerKind: "recurring",
        cronExpression: "45 1 * * *",
        timezone: "Australia/Lord_Howe",
      },
      new Date("2026-04-04T14:00:00Z"),
      2,
    );
    expect(runs.map((run) => run.toISOString())).toEqual([
      "2026-04-04T14:45:00.000Z",
      "2026-04-05T15:15:00.000Z",
    ]);
  });

  test("computes next run for one-off schedules", () => {
    const future = new Date("2026-12-10T03:00:00.000Z");
    const before = new Date("2026-12-04T12:00:00.000Z");
    const after = new Date("2026-12-10T03:00:01.000Z");

    expect(
      computeNextRunTimes(
        { triggerKind: "once", runAt: future, timezone: "UTC" },
        before,
        3,
      ).map((d) => d.toISOString()),
    ).toEqual(["2026-12-10T03:00:00.000Z"]);

    expect(
      computeNextRunTimes(
        { triggerKind: "once", runAt: future, timezone: "UTC" },
        after,
        3,
      ),
    ).toEqual([]);
  });

  test("formats plain-English cadence descriptions", () => {
    expect(
      formatCadenceSummary({
        triggerKind: "recurring",
        cronExpression: "0 * * * *",
        timezone: "UTC",
      }),
    ).toBe("Every hour at :00 UTC");

    expect(
      formatCadenceSummary({
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
      }),
    ).toBe("Every day at 02:00 UTC");

    expect(
      formatCadenceSummary({
        triggerKind: "recurring",
        cronExpression: "0 7 * * 1",
        timezone: "America/New_York",
      }),
    ).toBe("Mondays at 07:00 America/New_York");

    expect(
      formatCadenceSummary({
        triggerKind: "recurring",
        cronExpression: "30 9 * * 1-5",
        timezone: "Europe/Berlin",
      }),
    ).toBe("Weekdays at 09:30 Europe/Berlin");

    expect(
      formatCadenceSummary({
        triggerKind: "once",
        runAt: new Date("2026-12-09T09:30:00.000Z"),
        timezone: "UTC",
      }),
    ).toContain("Once on Dec 09, 2026");
  });

  test("evaluates downtime recovery for recurring and one-off schedules", () => {
    const now = new Date("2026-12-04T14:30:00.000Z");
    const recurring = evaluateDowntimeRecovery(
      {
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        scheduledFor: new Date("2026-12-01T02:00:00.000Z"),
      },
      now,
    );
    expect(recurring.action).toBe("advance_only_missed_recurring");
    if (recurring.action === "advance_only_missed_recurring") {
      expect(recurring.nextRunAt.toISOString()).toBe(
        "2026-12-05T02:00:00.000Z",
      );
    }

    const onTimeRecurring = evaluateDowntimeRecovery(
      {
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        scheduledFor: new Date("2026-12-04T02:00:00.000Z"),
      },
      new Date("2026-12-04T02:00:45.000Z"),
    );
    expect(onTimeRecurring.action).toBe("fire");
    if (onTimeRecurring.action === "fire") {
      expect(onTimeRecurring.nextRunAt?.toISOString()).toBe(
        "2026-12-05T02:00:00.000Z",
      );
    }

    const runAt = new Date("2026-12-04T10:00:00.000Z");
    const withinGrace = evaluateDowntimeRecovery(
      {
        triggerKind: "once",
        runAt,
        timezone: "UTC",
        scheduledFor: runAt,
      },
      new Date(runAt.getTime() + ONE_OFF_GRACE_WINDOW_MS),
    );
    expect(withinGrace.action).toBe("fire");

    const pastGrace = evaluateDowntimeRecovery(
      {
        triggerKind: "once",
        runAt,
        timezone: "UTC",
        scheduledFor: runAt,
      },
      new Date(runAt.getTime() + ONE_OFF_GRACE_WINDOW_MS + 1000),
    );
    expect(pastGrace.action).toBe("missed");
  });

  test("validates schedule timing inputs cleanly", () => {
    const now = new Date("2026-12-04T12:00:00.000Z");
    for (const timezone of ["", "Mars/Olympus", "UTC+2"]) {
      expect(
        validateScheduleTiming(
          { triggerKind: "once", runAt: now, timezone },
          now,
        ),
      ).toEqual({ ok: false, error: `Invalid IANA timezone "${timezone}".` });
    }
    expect(
      validateScheduleTiming(
        {
          triggerKind: "recurring",
          cronExpression: "0 2 * * *",
          timezone: "UTC",
        },
        now,
      ).ok,
    ).toBe(true);

    expect(
      validateScheduleTiming(
        {
          triggerKind: "recurring",
          cronExpression: "bad cron",
          timezone: "UTC",
        },
        now,
      ).ok,
    ).toBe(false);

    expect(
      validateScheduleTiming(
        {
          triggerKind: "once",
          runAt: new Date("2026-12-04T11:59:00.000Z"),
          timezone: "UTC",
        },
        now,
        { requireFutureRunAt: true },
      ).ok,
    ).toBe(false);
  });
});
