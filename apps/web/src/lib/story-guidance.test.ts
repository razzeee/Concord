import { expect, test } from "vitest";
import { storyGuidance } from "./story-guidance";

function story(artifactId: string, ...targets: string[]) {
  return {
    artifactId,
    relationships: targets.map((target) => ({
      type: "depends-on" as const,
      target,
      targetPath: null,
      resolvedTargetArtifactId: target,
    })),
  };
}

test("follows a goal across branches and counts each dependent once", () => {
  const start = story("start");
  const left = story("left", "start", "start");
  const right = story("right", "start");
  const goal = story("goal", "left", "right");
  const plan = storyGuidance(
    [story("unrelated"), start, left, right, goal],
    goal,
  );
  expect(plan.candidates).toEqual([
    { story: start, following: [left, right], checks: [] },
  ]);
  expect(plan.ordered).toEqual([start, left, right, goal]);
  expect(plan.remaining.size).toBe(0);
});

test("ranks by external checks, then direct dependents, then input title order", () => {
  const external = story("external", "missing");
  const a = story("a");
  const b = story("b");
  const shared = story("shared");
  const goal = story("goal", "b", "a", "external", "shared", "other");
  const plan = storyGuidance(
    [a, b, external, goal, story("other", "shared"), shared],
    goal,
  );
  expect(plan.candidates.map((item) => item.story)).toEqual([
    shared,
    a,
    b,
    external,
  ]);
  expect(plan.checks.get(external)).toEqual(["missing"]);
});

test("does not suggest a story caught in a dependency cycle", () => {
  const a = story("a", "b");
  const b = story("b", "a");
  const goal = story("goal", "a");
  const plan = storyGuidance([a, b, goal], goal);
  expect(plan.candidates).toEqual([]);
  expect(new Set(plan.remaining.keys())).toEqual(new Set([goal, a, b]));
});

test("a merge satisfies a prerequisite but open work still blocks its dependents", () => {
  const a = story("a");
  const b = story("b", "a");
  const goal = story("goal", "b");
  const all = [a, b, goal];
  const waiting = storyGuidance(
    all,
    goal,
    new Map([
      ["a", "merged"],
      ["b", "active"],
    ]),
  );
  expect(waiting.candidates).toEqual([]);
  expect(waiting.inProgress).toEqual(new Set([b]));
  expect(waiting.remaining.size).toBe(0);
  const next = storyGuidance(all, goal, new Map([["b", "merged"]]));
  expect(next.candidates.map((item) => item.story)).toEqual([goal]);
  expect(next.satisfied).toEqual(new Set([b]));
  expect(
    storyGuidance(all, goal, new Map([["goal", "confirmed"]])).candidates,
  ).toEqual([]);
});
