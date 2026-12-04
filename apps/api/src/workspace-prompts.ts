import { and, eq } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import {
  WORKSPACE_PROMPT_DEFAULTS,
  WORKSPACE_PROMPT_DEFINITIONS,
  workspacePromptSchema,
  type WorkspacePrompt,
  type WorkspacePromptKey,
} from "@concord/contracts";
import { workspacePrompts, type createDatabase } from "@concord/database";

type Database = ReturnType<typeof createDatabase>["db"];

export async function listWorkspacePrompts(
  db: Database,
  workspaceId: string,
): Promise<WorkspacePrompt[]> {
  const rows = await db
    .select()
    .from(workspacePrompts)
    .where(eq(workspacePrompts.workspaceId, workspaceId));
  const byKey = new Map(rows.map((row) => [row.promptKey, row]));

  return WORKSPACE_PROMPT_DEFINITIONS.map((def) => {
    const row = byKey.get(def.key);
    return workspacePromptSchema.parse({
      key: def.key,
      label: def.label,
      description: def.description,
      variables: [...def.variables],
      defaultContent: def.defaultContent,
      content: row?.content ?? def.defaultContent,
      isCustomized: Boolean(row),
      updatedAt: row?.updatedAt.toISOString() ?? null,
    });
  });
}

export async function getWorkspacePrompt(
  db: Database,
  workspaceId: string,
  key: WorkspacePromptKey,
): Promise<string> {
  const [row] = await db
    .select({ content: workspacePrompts.content })
    .from(workspacePrompts)
    .where(
      and(
        eq(workspacePrompts.workspaceId, workspaceId),
        eq(workspacePrompts.promptKey, key),
      ),
    )
    .limit(1);
  return row?.content?.trim() || WORKSPACE_PROMPT_DEFAULTS[key].defaultContent;
}

export async function saveWorkspacePrompt(
  db: Database,
  input: {
    workspaceId: string;
    promptKey: WorkspacePromptKey;
    content: string;
    userId: string;
    requestId: string;
  },
): Promise<WorkspacePrompt> {
  const def = WORKSPACE_PROMPT_DEFAULTS[input.promptKey];
  const now = new Date();
  const saved = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(workspacePrompts)
      .values({
        workspaceId: input.workspaceId,
        promptKey: input.promptKey,
        content: input.content,
        updatedByUserId: input.userId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [workspacePrompts.workspaceId, workspacePrompts.promptKey],
        set: {
          content: input.content,
          updatedByUserId: input.userId,
          updatedAt: now,
        },
      })
      .returning();

    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: input.userId,
      action: "workspace_prompt.updated",
      targetType: "workspace_prompt",
      targetId: row!.id,
      requestId: input.requestId,
      outcome: "succeeded",
      metadata: { promptKey: input.promptKey },
    });
    return row!;
  });

  return workspacePromptSchema.parse({
    key: def.key,
    label: def.label,
    description: def.description,
    variables: [...def.variables],
    defaultContent: def.defaultContent,
    content: saved.content,
    isCustomized: true,
    updatedAt: saved.updatedAt.toISOString(),
  });
}

export async function resetWorkspacePrompt(
  db: Database,
  input: {
    workspaceId: string;
    promptKey: WorkspacePromptKey;
    userId: string;
    requestId: string;
  },
): Promise<WorkspacePrompt> {
  const def = WORKSPACE_PROMPT_DEFAULTS[input.promptKey];
  await db.transaction(async (tx) => {
    await tx
      .delete(workspacePrompts)
      .where(
        and(
          eq(workspacePrompts.workspaceId, input.workspaceId),
          eq(workspacePrompts.promptKey, input.promptKey),
        ),
      );
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: input.userId,
      action: "workspace_prompt.reset",
      targetType: "workspace",
      targetId: input.workspaceId,
      requestId: input.requestId,
      outcome: "succeeded",
      metadata: { promptKey: input.promptKey },
    });
  });

  return workspacePromptSchema.parse({
    key: def.key,
    label: def.label,
    description: def.description,
    variables: [...def.variables],
    defaultContent: def.defaultContent,
    content: def.defaultContent,
    isCustomized: false,
    updatedAt: null,
  });
}
