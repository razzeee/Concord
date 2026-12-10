import { expect, test } from "vitest";
import { formatExactTime, formatRelativeTime } from "./time";

test("pads single-digit days and months in exact and older relative timestamps", () => {
  const date = new Date(2001, 1, 3, 19, 24, 35);
  const timestamp = date.toISOString();
  const expectedDate = date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  for (const formatted of [
    formatExactTime(timestamp),
    formatRelativeTime(timestamp),
  ]) {
    expect(formatted).toContain(expectedDate);
  }
});
