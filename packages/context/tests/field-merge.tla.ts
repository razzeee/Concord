import { fieldMergeDecision } from "../src/field-merge.ts";

type Title = "A" | "B" | "C";

let base: Title = "A";
let draft: Title = "A";
let current: Title = "A";
let resolved = false;

export function editDraft(title: Title) {
  draft = title;
}

export function editSource(title: Title) {
  current = title;
}

function decision() {
  return fieldMergeDecision(base, draft, current, resolved);
}

export function resolveConflict(title: Title) {
  if (decision() !== "diverged") return;
  base = current;
  draft = title;
  resolved = true;
}

export const independentSourceEditSurvives = () =>
  resolved || draft !== base || current === base || decision() === "current";

export const independentDraftEditSurvives = () =>
  current !== base || draft === base || decision() === "draft";

export const matchingEditsAgree = () =>
  draft !== current || decision() !== "diverged";

export const competingEditsRequireResolution = () =>
  current === base ||
  current === draft ||
  (!resolved && draft === base) ||
  decision() === "diverged";
