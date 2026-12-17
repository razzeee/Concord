import { expect, test } from "vitest";
import { parseNextLink, parseRetryAt } from "./forge.js";

test("next links ignore quoted delimiters and match whole relation names", () => {
  expect(
    parseNextLink(
      '<first>; title="a, b; rel=next"; rel=next-page, <second>; REL="prev next"',
    ),
  ).toBe("second");
  expect(parseNextLink('<first>; title="a, b; rel=next"; rel=prev')).toBeNull();
  expect(parseNextLink('<second>; foo; rel="next"')).toBe("second");
  expect(parseNextLink('<second>; rel="next", junk')).toBe("second");
});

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
