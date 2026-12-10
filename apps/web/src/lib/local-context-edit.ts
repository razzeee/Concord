import { contextChangeSchema } from "@concord/contracts";
import { z } from "zod";
import { toast } from "@/components/ui/toast";

const localEditSchema = contextChangeSchema.extend({
  path: z.string(),
  baseRevision: z.string(),
  customCapabilities: z.string().optional(),
});
export type LocalContextEdit = ReturnType<typeof localEditSchema.parse>;

const reviewInputSchema = z.object({
  id: z.uuid(),
  updatedAt: z.iso.datetime(),
  input: z.string(),
});
type ReviewInput = z.infer<typeof reviewInputSchema>;

export function retainedInputs(
  workspaceId: string,
  user: string,
  requestId: string,
): ReviewInput[] {
  try {
    return z
      .array(reviewInputSchema)
      .parse(
        JSON.parse(
          localStorage.getItem(
            `concord:review-input:${workspaceId}:${encodeURIComponent(user)}:${requestId}`,
          ) ?? "[]",
        ),
      );
  } catch {
    return [];
  }
}

export function retainInput(
  workspaceId: string,
  user: string,
  requestId: string,
  record: ReviewInput,
) {
  const inputs = [
    record,
    ...retainedInputs(workspaceId, user, requestId).filter(
      (item) => item.id !== record.id,
    ),
  ];
  try {
    localStorage.setItem(
      `concord:review-input:${workspaceId}:${encodeURIComponent(user)}:${requestId}`,
      JSON.stringify(inputs),
    );
  } catch {
    toast({ title: "This device could not keep a link to the AI review." });
  }
  return inputs;
}

function prefix(workspaceId: string, user: string) {
  return `concord:context-edit:1:${workspaceId}:${encodeURIComponent(user)}:`;
}

export function localEdits(workspaceId: string, user: string) {
  const entries: { edit: LocalContextEdit; savedAt: number }[] = [];
  const start = prefix(workspaceId, user);
  let keys: string[];
  try {
    keys = Object.keys(localStorage);
  } catch {
    return entries;
  }
  for (const key of keys) {
    if (!key.startsWith(start)) continue;
    try {
      const { edit, savedAt } = JSON.parse(localStorage.getItem(key) ?? "null");
      const parsed = localEditSchema.safeParse(edit);
      if (parsed.success && typeof savedAt === "number")
        entries.push({ edit: parsed.data, savedAt });
    } catch {
      continue;
    }
  }
  return entries.sort((a, b) => b.savedAt - a.savedAt);
}

export function rememberEdit(
  workspaceId: string,
  user: string,
  edit: LocalContextEdit,
) {
  try {
    localStorage.setItem(
      prefix(workspaceId, user) + edit.requestId,
      JSON.stringify({ edit, savedAt: Date.now() }),
    );
    return true;
  } catch {
    toast({
      title:
        "This device could not keep your edits. Save a draft before leaving.",
    });
    return false;
  }
}

export function forgetEdit(workspaceId: string, user: string, id: string) {
  localStorage.removeItem(prefix(workspaceId, user) + id);
}
