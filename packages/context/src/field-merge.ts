export function same(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function fieldMergeDecision(
  base: unknown,
  draft: unknown,
  current: unknown,
  resolved: boolean,
) {
  if (same(draft, base) && !resolved) return "current";
  if (same(current, base) || same(draft, current)) return "draft";
  return "diverged";
}
