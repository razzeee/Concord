import { expect, test } from "vitest";
import { parseRetryAt } from "./forge.js";

test("retry delays take priority and invalid delays fall back to reset timestamps", () => {
  const now = 1_800_000_000_000;
  const headers = new Headers({
    "retry-after": "0",
    "x-ratelimit-reset": "1800000060",
  });
  expect(parseRetryAt(headers, now)).toEqual(new Date(now));
  headers.set("retry-after", "-1");
  expect(parseRetryAt(headers, now)).toEqual(new Date(now + 60_000));
  headers.delete("x-ratelimit-reset");
  headers.set("ratelimit-reset", "1800000060000");
  expect(parseRetryAt(headers, now)).toEqual(new Date(now + 60_000));
  headers.set("ratelimit-reset", "invalid");
  expect(parseRetryAt(headers, now)).toBeUndefined();
});
