import { expect, test } from "vitest";
import {
  previewScheduleTimingInputSchema,
  scheduleInstant,
} from "./schedules.js";

test("one-off previews require a UTC instant rather than a server-local date", () => {
  const preview = { triggerKind: "once", timezone: "America/New_York" };
  expect(
    previewScheduleTimingInputSchema.safeParse({
      ...preview,
      runAt: "2030-03-10T02:30",
    }).success,
  ).toBe(false);
  expect(
    previewScheduleTimingInputSchema.safeParse({
      ...preview,
      runAt: "2030-03-10T07:30:00Z",
    }).success,
  ).toBe(true);
});

test("one-off local times reject gaps and choose the first instant during an overlap", () => {
  expect(scheduleInstant("2026-03-08T02:30", "America/New_York")).toBeNull();
  expect(scheduleInstant("2026-10-25T02:30", "Europe/Berlin")).toEqual(
    new Date("2026-10-25T00:30:00Z"),
  );
  expect(scheduleInstant("2026-01-01T00:00", "Asia/Kathmandu")).toEqual(
    new Date("2025-12-31T18:15:00Z"),
  );
});
