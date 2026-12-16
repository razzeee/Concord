import { CronExpressionParser } from "cron-parser";

export const ONE_OFF_GRACE_WINDOW_MS = 15 * 60 * 1000;
export const RECURRING_TICK_GRACE_WINDOW_MS = 5 * 60 * 1000;

export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  dayOfMonthWildcard: boolean;
  dayOfWeekWildcard: boolean;
  raw: string;
}

export type ScheduleTimingConfig =
  | { triggerKind: "webhook"; timezone: string }
  | {
      triggerKind: "recurring";
      cronExpression: string;
      timezone: string;
    }
  | {
      triggerKind: "once";
      runAt: Date | string;
      timezone: string;
    };

export type DowntimeRecoveryInput =
  | {
      triggerKind: "recurring";
      cronExpression: string;
      timezone: string;
      scheduledFor: Date;
    }
  | {
      triggerKind: "once";
      runAt: Date;
      timezone: string;
      scheduledFor: Date;
    };

export type DowntimeRecoveryDecision =
  | { action: "fire"; nextRunAt: Date | null }
  | { action: "advance_only_missed_recurring"; nextRunAt: Date }
  | { action: "missed"; reason: string };

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const WEEKDAY_NAMES = [
  "Sundays",
  "Mondays",
  "Tuesdays",
  "Wednesdays",
  "Thursdays",
  "Fridays",
  "Saturdays",
] as const;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

export function isValidIanaTimezone(timezone: string): boolean {
  const trimmed = timezone.trim();
  if (!trimmed || trimmed !== timezone) return false;
  // Reject fixed-offset strings like "UTC+2" that some engines reject or misparse
  if (/^[+-]/.test(trimmed) || /^UTC[+-]/i.test(trimmed)) return false;
  try {
    const resolved = new Intl.DateTimeFormat("en-US", {
      timeZone: trimmed,
    }).resolvedOptions().timeZone;
    return Boolean(resolved);
  } catch {
    return false;
  }
}

export function parseCronExpression(expression: string): Result<ParsedCron> {
  const normalized = expression.trim().replace(/\s+/g, " ");
  const fields = normalized.split(" ");
  if (fields.length !== 5) {
    return {
      ok: false,
      error:
        "Cron expression must have exactly 5 fields (minute hour day month weekday).",
    };
  }

  for (const field of fields) {
    if (
      field
        .split(",")
        .some((part) => !/^(?:\*|\d+(?:-\d+)?)(?:\/\d+)?$/.test(part))
    ) {
      return { ok: false, error: `Invalid cron field "${field}"` };
    }
  }
  const [minute, hour, dom, month, dow] = fields;
  try {
    const weekdays = dow!.replace(/(^|,)(\d+)\//g, "$1$2-6/");
    const calendar = CronExpressionParser.parse(
      `${minute} ${hour} * ${month} ${weekdays}`,
    ).fields;
    const { dayOfMonth } = CronExpressionParser.parse(`0 0 ${dom} * *`).fields;
    return {
      ok: true,
      value: {
        minutes: new Set(calendar.minute.values),
        hours: new Set(calendar.hour.values),
        daysOfMonth: new Set(dayOfMonth.values.map(Number)),
        months: new Set(calendar.month.values),
        daysOfWeek: new Set(
          calendar.dayOfWeek.values.map((value) => Number(value) % 7),
        ),
        dayOfMonthWildcard: dom === "*",
        dayOfWeekWildcard: dow === "*",
        raw: normalized,
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid cron expression",
    };
  }
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function getWallClock(date: Date, timezone: string): WallClock {
  const parts = getPartsFormatter(timezone).formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    if (part.type === "year") year = Number.parseInt(part.value, 10);
    else if (part.type === "month") month = Number.parseInt(part.value, 10);
    else if (part.type === "day") day = Number.parseInt(part.value, 10);
    else if (part.type === "hour") {
      hour = Number.parseInt(part.value, 10);
      if (hour === 24) hour = 0;
    } else if (part.type === "minute") {
      minute = Number.parseInt(part.value, 10);
    }
  }

  return { year, month, day, hour, minute };
}

function sameWallClock(a: WallClock, b: WallClock): boolean {
  return (
    a.year === b.year &&
    a.month === b.month &&
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute
  );
}

function wallClockToUtc(target: WallClock, timezone: string): Date | null {
  const targetUtcMs = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
    0,
    0,
  );

  let candidateMs = targetUtcMs;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const actual = getWallClock(new Date(candidateMs), timezone);
    if (sameWallClock(actual, target)) {
      const earlierMs = candidateMs - 60 * 60 * 1000;
      if (sameWallClock(getWallClock(new Date(earlierMs), timezone), target)) {
        return new Date(earlierMs);
      }
      return new Date(candidateMs);
    }
    const actualUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      0,
      0,
    );
    candidateMs += targetUtcMs - actualUtcMs;
  }

  return null;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayOfWeekUtc(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function matchesDay(
  parsed: ParsedCron,
  year: number,
  month: number,
  day: number,
): boolean {
  const domMatch = parsed.daysOfMonth.has(day);
  const dowMatch = parsed.daysOfWeek.has(dayOfWeekUtc(year, month, day));

  if (parsed.dayOfMonthWildcard && parsed.dayOfWeekWildcard) return true;
  if (parsed.dayOfMonthWildcard) return dowMatch;
  if (parsed.dayOfWeekWildcard) return domMatch;
  return domMatch || dowMatch;
}

export function computeNextRunTimes(
  config: ScheduleTimingConfig,
  fromDate: Date,
  count: number,
): Date[] {
  if (count <= 0 || config.triggerKind === "webhook") return [];
  if (!isValidIanaTimezone(config.timezone)) return [];

  if (config.triggerKind === "once") {
    const runAt =
      config.runAt instanceof Date ? config.runAt : new Date(config.runAt);
    if (Number.isNaN(runAt.getTime())) return [];
    return runAt.getTime() > fromDate.getTime() ? [runAt] : [];
  }

  const parsedResult = parseCronExpression(config.cronExpression);
  if (!parsedResult.ok) return [];
  const parsed = parsedResult.value;

  const sortedHours = [...parsed.hours].sort((a, b) => a - b);
  const sortedMinutes = [...parsed.minutes].sort((a, b) => a - b);

  const startWall = getWallClock(fromDate, config.timezone);
  let year = startWall.year;
  let month = startWall.month;
  let day = startWall.day;

  const results: Date[] = [];
  const maxDaysToScan = 366 * 5;

  for (let scannedDays = 0; scannedDays < maxDaysToScan; scannedDays += 1) {
    if (parsed.months.has(month) && matchesDay(parsed, year, month, day)) {
      for (const hour of sortedHours) {
        for (const minute of sortedMinutes) {
          const candidate = wallClockToUtc(
            { year, month, day, hour, minute },
            config.timezone,
          );
          if (candidate && candidate.getTime() > fromDate.getTime()) {
            results.push(candidate);
            if (results.length >= count) {
              return results;
            }
          }
        }
      }
    }

    day += 1;
    if (day > daysInMonth(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
  }

  return results;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatCadenceSummary(config: ScheduleTimingConfig): string {
  if (config.triggerKind === "webhook") return "Webhook only";
  if (config.triggerKind === "once") {
    const runAt =
      config.runAt instanceof Date ? config.runAt : new Date(config.runAt);
    if (Number.isNaN(runAt.getTime())) return "Invalid one-off date";
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone: isValidIanaTimezone(config.timezone) ? config.timezone : "UTC",
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(runAt);
    return `Once on ${formatted} ${config.timezone}`;
  }

  const parsedResult = parseCronExpression(config.cronExpression);
  if (!parsedResult.ok) return config.cronExpression;
  const parsed = parsedResult.value;
  const fields = parsed.raw.split(" ");
  const [minField, hourField, domField, monthField, dowField] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];

  if (
    minField.startsWith("*/") &&
    hourField === "*" &&
    domField === "*" &&
    monthField === "*" &&
    dowField === "*"
  ) {
    const step = Number.parseInt(minField.slice(2), 10);
    return `Every ${step} minutes (${config.timezone})`;
  }

  if (
    parsed.minutes.size === 1 &&
    hourField === "*" &&
    domField === "*" &&
    monthField === "*" &&
    dowField === "*"
  ) {
    const minute = [...parsed.minutes][0]!;
    return `Every hour at :${pad2(minute)} ${config.timezone}`;
  }

  if (
    parsed.minutes.size === 1 &&
    parsed.hours.size === 1 &&
    domField === "*" &&
    monthField === "*"
  ) {
    const minute = [...parsed.minutes][0]!;
    const hour = [...parsed.hours][0]!;
    const time = `${pad2(hour)}:${pad2(minute)}`;

    if (dowField === "*") {
      return `Every day at ${time} ${config.timezone}`;
    }
    if (dowField === "1-5") {
      return `Weekdays at ${time} ${config.timezone}`;
    }
    if (parsed.daysOfWeek.size === 1) {
      const dayIndex = [...parsed.daysOfWeek][0]!;
      return `${WEEKDAY_NAMES[dayIndex]} at ${time} ${config.timezone}`;
    }
  }

  return `${parsed.raw} (${config.timezone})`;
}

export function validateScheduleTiming(
  config: ScheduleTimingConfig,
  now = new Date(),
  options: { requireFutureRunAt?: boolean } = {},
): Result<{ nextRunAt: Date | null; cadenceSummary: string }> {
  if (!isValidIanaTimezone(config.timezone)) {
    return {
      ok: false,
      error: `Invalid IANA timezone "${config.timezone}".`,
    };
  }

  if (config.triggerKind === "webhook")
    return {
      ok: true,
      value: { nextRunAt: null, cadenceSummary: formatCadenceSummary(config) },
    };
  if (config.triggerKind === "recurring") {
    const parsed = parseCronExpression(config.cronExpression);
    if (!parsed.ok) return parsed;
    const nextRuns = computeNextRunTimes(config, now, 1);
    if (nextRuns.length === 0) {
      return {
        ok: false,
        error:
          "Cron expression has no upcoming run times within the next 5 years.",
      };
    }
    return {
      ok: true,
      value: {
        nextRunAt: nextRuns[0]!,
        cadenceSummary: formatCadenceSummary(config),
      },
    };
  }

  const runAt =
    config.runAt instanceof Date ? config.runAt : new Date(config.runAt);
  if (Number.isNaN(runAt.getTime())) {
    return { ok: false, error: "Invalid one-off runAt timestamp." };
  }
  if (options.requireFutureRunAt && runAt.getTime() <= now.getTime()) {
    return {
      ok: false,
      error: "One-off schedule time must be in the future.",
    };
  }

  return {
    ok: true,
    value: {
      nextRunAt: runAt.getTime() > now.getTime() ? runAt : null,
      cadenceSummary: formatCadenceSummary(config),
    },
  };
}

export function evaluateDowntimeRecovery(
  input: DowntimeRecoveryInput,
  now: Date,
): DowntimeRecoveryDecision {
  const delayMs = now.getTime() - input.scheduledFor.getTime();

  if (input.triggerKind === "once") {
    if (delayMs > ONE_OFF_GRACE_WINDOW_MS) {
      return {
        action: "missed",
        reason:
          "Missed scheduled time beyond the 15-minute recovery grace window.",
      };
    }
    return { action: "fire", nextRunAt: null };
  }

  const nextRuns = computeNextRunTimes(
    {
      triggerKind: "recurring",
      cronExpression: input.cronExpression,
      timezone: input.timezone,
    },
    now,
    1,
  );
  const nextRunAt = nextRuns[0]!;

  if (delayMs > RECURRING_TICK_GRACE_WINDOW_MS) {
    return {
      action: "advance_only_missed_recurring",
      nextRunAt,
    };
  }

  return {
    action: "fire",
    nextRunAt,
  };
}
