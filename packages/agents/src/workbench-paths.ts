import { isAbsolute, join, relative } from "node:path";
import { workbenchAttachmentIdSchema } from "@concord/contracts";

export function claimedDir(storagePath: string) {
  return join(storagePath, "attachments", "claimed");
}

export function attachmentDataName(id: string) {
  if (!workbenchAttachmentIdSchema.safeParse(id).success) return undefined;
  return `${id}.${id.slice(id.lastIndexOf("-") + 1)}`;
}

export function isRelativePathWithinRoot(rel: string): boolean {
  if (rel === "") return true;
  if (isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\");
}

export function findProtectedWorktreePrefix(root: string, target: string) {
  const rel = relative(root, target);
  if (!rel || !isRelativePathWithinRoot(rel)) return undefined;
  const normalized = rel
    .split(/[\\/]+/)
    .filter(Boolean)
    .map((part) => part.normalize("NFC").toLowerCase())
    .join("/");
  return [".pi", ".agents/skills", ".git"].find(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}
