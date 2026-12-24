import { expect, test } from "vitest";
import { storyImplementation } from "./story-implementation";

const story = { path: "context/product/stories/upgrade.md" };
const revision = "a".repeat(40);
const thread = {
  id: "thread",
  number: 3,
  status: "active" as const,
  storyRevision: revision,
  pullRequestUrl: null,
};
const merged = {
  number: 42,
  storyRevision: revision,
  storyPath: story.path,
  state: "merged",
  url: "https://forge.example/team/app/pulls/42",
  title: "Upgrade",
  body: "",
  headRef: "upgrade",
  baseRef: "main",
  headSha: null,
  createdAt: "",
  updatedAt: "",
};

test("a collection request from another source takes priority over past merges", () => {
  const openPr = {
    number: 77,
    provider: null,
    url: "https://forge.example/team/secondary/pulls/77",
  };
  const linked = { ...story, openPr };
  expect(storyImplementation(linked, revision, [], [merged], false)).toEqual({
    state: "active",
    label: "Open PR #77",
    url: openPr.url,
  });
});

test.each([
  ["current merge", {}, false, "merged"],
  ["partial source", {}, true, "verify"],
  ["unverified receipt", { unverifiedMergeReceipt: true }, false, "verify"],
  ["legacy link", { storyRevision: null }, false, "verify"],
  ["old revision", { storyRevision: "previous" }, false, undefined],
  [
    "unchanged story",
    { storyRevision: "previous", storyMatchesCurrent: true },
    false,
    "merged",
  ],
  ["another story", { storyPath: "another.md" }, false, undefined],
  ["closed without merge", { state: "closed" }, false, undefined],
] as const)("%s", (_label, changes, partial, expected) => {
  expect(
    storyImplementation(
      story,
      revision,
      [],
      [{ ...merged, ...changes }],
      partial,
    )?.state,
  ).toBe(expected);
});

test("open work supersedes a merge and unrelated threads do not block", () => {
  expect(
    storyImplementation(story, revision, [thread], [merged], false)?.state,
  ).toBe("active");
  expect(
    storyImplementation(
      story,
      revision,
      [],
      [merged, { ...merged, state: "open", number: 43 }],
      false,
    )?.state,
  ).toBe("active");
  expect(
    storyImplementation(
      story,
      revision,
      [
        { ...thread, reviewHandoff: true },
        { ...thread, storyRevision: "previous" },
      ],
      [],
      false,
    ),
  ).toBeUndefined();
  expect(
    storyImplementation(
      story,
      revision,
      [{ ...thread, status: "merged", mergeRevision: "commit" }],
      [],
      false,
    )?.state,
  ).toBe("merged");
});
