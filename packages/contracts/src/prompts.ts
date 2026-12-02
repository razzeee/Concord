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

export const WORKSPACE_PROMPT_DEFINITIONS: readonly WorkspacePromptDefinition[] = [
  {
    key: "implement_workbench",
    label: "Implement now (Workbench)",
    description: "Initial prompt sent when starting an interactive coding thread from a story.",
    variables: ["title", "path"],
    defaultContent:
      'Implement the product story "{{title}}" ({{path}}) in this git worktree. Match any linked Penpot design boards and verify your changes before finishing.',
  },
  {
    key: "implement_pr",
    label: "One-shot PR implementation",
    description: "Instructions used when generating an automated pull request directly from a story.",
    variables: [],
    defaultContent: [
      "You are implementing a product story on a dedicated branch of the application repository.",
      "Propose clean, minimal, complete file changes to implement the story cleanly and idiomatically. Match any linked or workspace Penpot design boards (layout, labels, text copy, and colors).",
      "If the repository is empty or only contains a starter README, scaffold a clean, working starter implementation (for example HTML/CSS/JS or TypeScript/Node files) rather than returning zero files.",
    ].join("\n"),
  },
  {
    key: "story_review",
    label: "Story & feature review",
    description: "Review guidance applied when validating a story or feature draft against requirements, code, and Penpot designs.",
    variables: [],
    defaultContent:
      "Review this product proposal for completeness, clarity, testable acceptance criteria, contradictions against requirements or linked Penpot designs, and implementation risks.",
  },
  {
    key: "code_review",
    label: "Code & PR review",
    description: "Instructions used when running automated code or pull request reviews.",
    variables: [],
    defaultContent: [
      "Step 1: Review the supplied code (and PR diff if present) against the canonical product stories, Penpot designs, and engineering correctness.",
      "Step 2: Verify each finding against the actual code and drop any unsupported or previously decided finding.",
      "Step 3: Rank remaining findings by severity and emit merge advice.",
    ].join("\n"),
  },
  {
    key: "penpot_mockup",
    label: "Story → Penpot mockup",
    description: "Design guidance used when generating or iterating editable Penpot mockups from a story.",
    variables: [],
    defaultContent:
      "You are a senior product designer creating an editable UI mockup in Penpot. Create a clean, visually polished, realistic UI mockup with clear hierarchy (header, main content/canvas, controls/sidebar, buttons, status pills, labels) and strong text contrast.",
  },
] as const;

export const WORKSPACE_PROMPT_DEFAULTS: Record<WorkspacePromptKey, WorkspacePromptDefinition> = Object.fromEntries(
  WORKSPACE_PROMPT_DEFINITIONS.map((item) => [item.key, item]),
) as Record<WorkspacePromptKey, WorkspacePromptDefinition>;

export const workspacePromptSchema = z.object({
  key: workspacePromptKeySchema,
  label: z.string(),
  description: z.string(),
  variables: z.array(z.string()),
  defaultContent: z.string(),
  content: z.string(),
  isCustomized: z.boolean(),
  updatedAt: z.string().datetime().nullable(),
}).strict();

export const updateWorkspacePromptSchema = z.object({
  content: z.string().trim().min(1).max(20_000),
}).strict();

export type WorkspacePrompt = z.infer<typeof workspacePromptSchema>;
export type UpdateWorkspacePrompt = z.infer<typeof updateWorkspacePromptSchema>;

export function renderPromptTemplate(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(variables, key) ? variables[key]! : match,
  );
}
