import { contextChangeSchema } from "@concord/contracts";

export type LocalContextEdit = ReturnType<typeof contextChangeSchema.parse>;

function prefix(workspaceId: string, user: string) {
  return `concord:context-edit:1:${workspaceId}:${encodeURIComponent(user)}:`;
}

export function localEdits(workspaceId: string, user: string) {
  const entries: { edit: LocalContextEdit; savedAt: number }[] = [];
  const start = prefix(workspaceId, user);
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(start)) continue;
    try {
      const { edit, savedAt } = JSON.parse(localStorage.getItem(key) ?? "null");
      const parsed = contextChangeSchema.safeParse(edit);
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
  localStorage.setItem(
    prefix(workspaceId, user) + edit.requestId,
    JSON.stringify({ edit, savedAt: Date.now() }),
  );
}

export function forgetEdit(workspaceId: string, user: string, id: string) {
  localStorage.removeItem(prefix(workspaceId, user) + id);
}
