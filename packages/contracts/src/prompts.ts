import { z } from "zod";

export const workspacePromptKeySchema = z.enum([
  "implement_workbench",
  "story_review",
  "code_review",
  "pull_request_description",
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
        "- Follow the acceptance criteria and linked Penpot boards by default. If the evidence supports a different implementation, flag the mismatch and explain why. Consider whether the story or design needs correction. Ask the user when the intended outcome is unclear.",
        "- Keep changes focused, idiomatic, and well-structured; add or update tests where applicable.",
        "- Verify your work before finishing. Summarize what changed, what you verified, and which acceptance criteria you met, left unmet or need clarified.",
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
        "Step 2 — Verify every finding: a mismatch alone does not establish a defect or an override. Check whether the story or design is ambiguous, outdated or incorrect. Confirm each issue against the actual code. Drop speculative concerns, pure style nitpicks, and anything already decided in priorDecisionsDoNotRepeat.",
        "Step 3 — Prioritize & advise: rank remaining findings strictly by real impact (critical = data loss/security/crash, high = broken acceptance criterion or bug, medium = edge case or maintainability risk, low = minor cleanup) and emit concise, actionable merge advice.",
      ].join("\n"),
    },
    {
      key: "pull_request_description",
      label: "Workbench pull request",
      description:
        "Instructions for writing the title and body of a new pull request from Workbench.",
      variables: [],
      defaultContent: [
        "Write a short, specific title that describes what the pull request changes.",
        "In the Markdown body, explain why the change was made and summarize the behavior a reviewer should check.",
        "Report checks only when the thread provides evidence they ran. Mention any relevant gaps in verification.",
        "Use the Git diff to verify what actually changed. Leave out abandoned work, private discussion, and credentials.",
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
