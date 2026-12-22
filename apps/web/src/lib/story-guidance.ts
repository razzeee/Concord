import type { IndexedContextArtifact } from "@werkli/contracts";

type Story = Pick<IndexedContextArtifact, "artifactId" | "relationships">;
export type StoryWork = "merged" | "active" | "confirmed" | "verify";

export function storyGuidance<T extends Story>(
  stories: T[],
  goal?: T,
  work: ReadonlyMap<string, StoryWork> = new Map(),
) {
  const byId = new Map(stories.map((story) => [story.artifactId, story]));
  const scope = new Set(goal ? [goal] : stories);
  const remaining = new Map<T, Set<T>>();
  const dependents = new Map<T, Set<T>>();
  const checks = new Map<T, string[]>();
  const satisfied = new Set<T>();
  const completed = new Map<T, Set<T>>();
  const inProgress = new Set<T>();
  function delivered(story: T) {
    const state = work.get(story.artifactId);
    return state === "merged" || state === "confirmed";
  }

  for (const story of scope) {
    if (delivered(story)) {
      satisfied.add(story);
      continue;
    }
    if (work.has(story.artifactId)) inProgress.add(story);
    const required = new Set<T>();
    const other: string[] = [];
    for (const link of story.relationships) {
      if (link.type !== "depends-on") continue;
      const target =
        link.resolvedTargetArtifactId &&
        byId.get(link.resolvedTargetArtifactId);
      if (!target) {
        other.push(link.target);
        continue;
      }
      if (delivered(target)) {
        satisfied.add(target);
        const done = completed.get(story) ?? new Set<T>();
        done.add(target);
        completed.set(story, done);
        continue;
      }
      required.add(target);
      scope.add(target);
      const following = dependents.get(target) ?? new Set<T>();
      following.add(story);
      dependents.set(target, following);
    }
    remaining.set(story, required);
    checks.set(story, other);
  }

  const starts = stories.filter((story) => remaining.get(story)?.size === 0);
  const ordered = [...starts];
  for (const story of ordered) {
    remaining.delete(story);
    for (const next of dependents.get(story) ?? []) {
      const required = remaining.get(next);
      required?.delete(story);
      if (required?.size === 0) ordered.push(next);
    }
  }
  const candidates = starts
    .filter((story) => !inProgress.has(story))
    .map((story) => ({
      story,
      following: [...(dependents.get(story) ?? [])],
      checks: checks.get(story) ?? [],
    }))
    .sort(
      (a, b) =>
        a.checks.length - b.checks.length ||
        b.following.length - a.following.length,
    );
  return {
    completed,
    candidates,
    remaining,
    ordered,
    dependents,
    checks,
    satisfied,
    inProgress,
  };
}
