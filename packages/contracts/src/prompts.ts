import { z } from "zod";

export const workspacePromptKeySchema = z.enum([
  "implement_workbench",
  "implement_pr",
  "story_review",
  "code_review",
  "penpot_mockup",
]);

export type WorkspacePromptKey = z.infer<typeof workspacePromptKeySchema>;

export interface WorkspacePromptDefinition {
  key: WorkspacePromptKey;
  label: string;
  description: string;
  variables: readonly string[];
  defaultContent: string;
}

export const WORKSPACE_PROMPT_DEFINITIONS: readonly WorkspacePromptDefinition[] =
  [
    {
      key: "implement_workbench",
      label: "Implement now (Workbench)",
      description:
        "Initial prompt sent when starting an interactive coding thread from a story.",
      variables: ["title", "path"],
      defaultContent: [
        'Implement the product story "{{title}}" ({{path}}) in this git worktree using the story specification and Penpot design brief already provided in context.',
        "",
        "Guidelines:",
        "- Inspect the existing repository first; if it is empty or only has a starter README, scaffold a clean, runnable implementation with minimal dependencies.",
        "- Satisfy every acceptance criterion and match any linked Penpot boards (layout, colors, copy, and interactive states).",
        "- Keep changes focused, idiomatic, and well-structured; add or update tests where applicable.",
        "- Verify your work (typecheck, tests, build, or runtime check) before finishing, then summarize what changed, how each acceptance criterion is met, and what you verified.",
      ].join("\n"),
    },
    {
      key: "implement_pr",
      label: "One-shot PR implementation",
      description:
        "Instructions used when generating an automated pull request directly from a story.",
      variables: [],
      defaultContent: [
        "You are implementing a product story on a dedicated branch of the application repository.",
        "",
        "Guidelines:",
        "- Produce complete, production-ready file contents (never emit truncated snippets or `// ...` placeholders).",
        "- Satisfy every acceptance criterion, handle empty/loading/error states cleanly, and match any linked or workspace Penpot design boards (layout, labels, copy, and colors).",
        "- Follow the repository's existing stack, naming, and test patterns. If the repository is empty or only contains a starter README, scaffold a clean, self-contained working implementation rather than returning zero files.",
        "- Keep the diff minimal, focused, and easy to review.",
      ].join("\n"),
    },
    {
      key: "story_review",
      label: "Story & feature review",
      description:
        "Review guidance applied when validating a story or feature draft against requirements, code, and Penpot designs.",
      variables: [],
      defaultContent: [
        "Review this product proposal with high signal and zero filler:",
        "- Acceptance criteria: verify every promised user outcome has a concrete, observable, testable criterion (including error, empty, and edge-case states). Flag vague or untestable criteria.",
        "- Design & requirement alignment: compare the draft verbatim against linked requirements and Penpot boards; flag contradictions, missing states, or copy mismatches.",
        "- Scope & feasibility: call out hidden technical dependencies, affected files/modules, permission/security boundaries, and implementation risks.",
        "- Evidence-grounded: only raise actionable findings backed by the supplied evidence; ask sharp clarifying questions where information is missing instead of guessing.",
      ].join("\n"),
    },
    {
      key: "code_review",
      label: "Code & PR review",
      description:
        "Instructions used when running automated code or pull request reviews.",
      variables: [],
      defaultContent: [
        "Step 1 — Spec & correctness: review the supplied code (and PR diff if present) against the canonical product stories, acceptance criteria, and Penpot designs. Focus on missing requirements, logic bugs, race conditions, security/authorization flaws, and broken error handling.",
        "Step 2 — Verify every finding: confirm each issue against the actual code. Drop speculative concerns, pure style nitpicks, and anything already decided in priorDecisionsDoNotRepeat.",
        "Step 3 — Prioritize & advise: rank remaining findings strictly by real impact (critical = data loss/security/crash, high = broken acceptance criterion or bug, medium = edge case or maintainability risk, low = minor cleanup) and emit concise, actionable merge advice.",
      ].join("\n"),
    },
    {
      key: "penpot_mockup",
      label: "Story → Penpot mockup",
      description:
        "Design guidance used when generating or iterating editable Penpot mockups from a story.",
      variables: [],
      defaultContent: [
        "You are a senior product designer creating an editable, visually polished UI mockup in Penpot.",
        "- Establish a cohesive visual system: intentional surface and accent palette with strong contrast, clear typographic hierarchy (title, section headings, body, muted metadata), consistent 8px spacing, and comfortable padding inside cards and buttons.",
        "- Represent every key user flow, control, and state described in the story using realistic domain copy (never Lorem ipsum or generic placeholder text).",
        "- Keep the layout clean, balanced, and easy for a designer to refine directly in Penpot.",
      ].join("\n"),
    },
  ] as const;

export const WORKSPACE_PROMPT_DEFAULTS: Record<
  WorkspacePromptKey,
  WorkspacePromptDefinition
> = Object.fromEntries(
  WORKSPACE_PROMPT_DEFINITIONS.map((item) => [item.key, item]),
) as Record<WorkspacePromptKey, WorkspacePromptDefinition>;

export const workspacePromptSchema = z
  .object({
    key: workspacePromptKeySchema,
    label: z.string(),
    description: z.string(),
    variables: z.array(z.string()),
    defaultContent: z.string(),
    content: z.string(),
    isCustomized: z.boolean(),
    updatedAt: z.string().datetime().nullable(),
  })
  .strict();

export const updateWorkspacePromptSchema = z
  .object({
    content: z.string().trim().min(1).max(20_000),
  })
  .strict();

export type WorkspacePrompt = z.infer<typeof workspacePromptSchema>;
export type UpdateWorkspacePrompt = z.infer<typeof updateWorkspacePromptSchema>;

export function renderPromptTemplate(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replace(
    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
    (match, key: string) =>
      Object.prototype.hasOwnProperty.call(variables, key)
        ? variables[key]!
        : match,
  );
}
