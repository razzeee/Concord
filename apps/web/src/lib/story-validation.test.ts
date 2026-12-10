import { expect, test } from "vitest";
import {
  storyValidationRevision,
  validationRefreshInterval,
} from "./story-validation";
import { ApiError } from "./api-client";

test("validation refresh recovers from transport failures and stops on denied reads", () => {
  expect(validationRefreshInterval([{ status: "queued" }], null)).toBe(2_000);
  expect(validationRefreshInterval([], null)).toBe(15_000);
  expect(
    validationRefreshInterval(
      [{ status: "queued" }],
      new TypeError("fetch failed"),
    ),
  ).toBe(15_000);
  expect(
    validationRefreshInterval([], new ApiError("Forbidden", undefined, 403)),
  ).toBe(false);
});

test("validation history uses the story's available context pin", () => {
  const origin = { kind: "artifact", artifactId: "story" } as const;
  const available = {
    availability: "available",
    kind: "context",
    revision: "first",
    snapshotId: "snapshot",
    connectionId: "connection",
    sourceGeneration: 1,
  } as const;
  const session = {
    origin,
    sources: [
      available,
      { ...available, kind: "code" as const, revision: "second" },
    ],
  };
  expect(storyValidationRevision(session, "story")).toBe("first");
  expect(storyValidationRevision(session, "other-story")).toBeUndefined();
  expect(
    storyValidationRevision(
      {
        origin,
        sources: [
          {
            ...available,
            availability: "unavailable",
            reason: "Source unavailable",
          },
        ],
      },
      "story",
    ),
  ).toBeUndefined();
});
