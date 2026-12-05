import { expect, test } from "vitest";
import { matchesStoryValidation } from "./story-validation";

test("only actions for the displayed story and its available context revision match", () => {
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
  expect(matchesStoryValidation(session, "story", "first")).toBe(true);
  expect(matchesStoryValidation(session, "story", "second")).toBe(false);
  expect(matchesStoryValidation(session, "other-story", "first")).toBe(false);
  expect(
    matchesStoryValidation(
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
      "first",
    ),
  ).toBe(false);
});
