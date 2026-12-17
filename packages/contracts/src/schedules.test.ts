import { expect, test } from "vitest";
import { scheduleInstant } from "./schedules.js";

test("one-off local times reject gaps and choose the first instant during an overlap", () => {
  expect(
    scheduleInstant(Date.UTC(2026, 2, 8, 2, 30), "America/New_York"),
  ).toBeNull();
  expect(
    scheduleInstant(Date.UTC(2026, 9, 25, 2, 30), "Europe/Berlin"),
  ).toEqual(new Date("2026-10-25T00:30:00Z"));
  expect(scheduleInstant(Date.UTC(2026, 0, 1, 0, 0), "Asia/Kathmandu")).toEqual(
    new Date("2025-12-31T18:15:00Z"),
  );
});
