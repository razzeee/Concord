import {
  capabilitySchema,
  contextChangeSchema,
  storyAssistanceSchema,
} from "@concord/contracts";
import { useState } from "react";
import { z } from "zod";
import { toast } from "@/components/ui/toast";
import { createUuid } from "@/lib/uuid";

const localEditSchema = contextChangeSchema.extend({
  assistance: storyAssistanceSchema.optional(),
  path: z.string(),
  baseRevision: z.string(),
  customCapabilities: z.string().optional(),
  customId: z.string().optional(),
  customPath: z.string().optional(),
  separateRequestId: z.uuid().optional(),
});
export type LocalContextEdit = ReturnType<typeof localEditSchema.parse>;
const storedEditSchema = localEditSchema
  .extend({
    artifact: localEditSchema.shape.artifact.extend({
      capabilities: z.array(z.string()),
      markdown: z.string(),
    }),
  })
  .transform(({ artifact, ...edit }) => ({
    ...edit,
    customCapabilities:
      edit.customCapabilities ?? artifact.capabilities.join(", "),
    artifact: {
      ...artifact,
      capabilities: artifact.capabilities.filter(
        (value) => capabilitySchema.safeParse(value).success,
      ) as LocalContextEdit["artifact"]["capabilities"],
    },
  }));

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
  const entries: {
    edit: LocalContextEdit;
    savedAt: number;
    storageId: string;
    snapshot: string;
    fromDocuments: boolean;
  }[] = [];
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
      const snapshot = localStorage.getItem(key);
      if (!snapshot) continue;
      const { edit, savedAt, fromDocuments } = JSON.parse(snapshot);
      const parsed = storedEditSchema.safeParse(edit);
      if (parsed.success && typeof savedAt === "number")
        entries.push({
          edit: parsed.data,
          savedAt,
          storageId: key.slice(start.length),
          snapshot,
          fromDocuments: fromDocuments === true,
        });
    } catch {
      continue;
    }
  }
  return entries.sort((a, b) => b.savedAt - a.savedAt);
}

export type SnapshotRef = { current: string | undefined };

type RecoveryTarget = {
  workspaceId: string;
  user: string | undefined;
  id: string;
  lastSnapshot: SnapshotRef;
};

export function useSeparateDraft(
  { workspaceId, user, id, lastSnapshot }: RecoveryTarget,
  initial?: string,
) {
  const [separateRequestId, setSeparateRequestId] = useState(initial);
  function handleConflict(code: string | undefined) {
    if (code !== "draft_changed" || !user) return;
    const next = createUuid();
    const entry = localEdits(workspaceId, user).find(
      (item) => item.storageId === id,
    );
    if (entry && entry.snapshot === lastSnapshot.current)
      rememberEdit(
        workspaceId,
        user,
        { ...entry.edit, separateRequestId: next },
        id,
        { lastSnapshot, fromDocuments: entry.fromDocuments },
      );
    setSeparateRequestId(next);
  }
  return { separateRequestId, handleConflict };
}

function snapshotChanged(current: string | null, expected: string | undefined) {
  if (current === (expected ?? null)) return false;
  toast({
    title:
      current === null
        ? "Another tab removed the local copy. Your edits are still open here."
        : "Another tab changed these edits. Concord kept the newer copy.",
  });
  return true;
}

export function rememberEdit(
  workspaceId: string,
  user: string,
  edit: LocalContextEdit,
  storageId = edit.requestId,
  {
    lastSnapshot,
    fromDocuments,
  }: { lastSnapshot?: SnapshotRef; fromDocuments?: boolean } = {},
) {
  try {
    const key = prefix(workspaceId, user) + storageId;
    if (
      lastSnapshot &&
      snapshotChanged(localStorage.getItem(key), lastSnapshot.current)
    )
      return false;
    const snapshot = JSON.stringify({
      edit,
      savedAt: Date.now(),
      fromDocuments,
    });
    localStorage.setItem(key, snapshot);
    if (lastSnapshot) lastSnapshot.current = snapshot;
    return true;
  } catch {
    toast({
      title:
        "This device could not keep your edits. Wait for a successful save before leaving.",
    });
    return false;
  }
}

export function reconcileStorySave(
  workspaceId: string,
  user: string,
  id: string,
  savedDraft: NonNullable<LocalContextEdit["savedDraft"]>,
  current: boolean,
  lastSnapshot: SnapshotRef,
  savedSignature?: string,
) {
  if (current) {
    forgetEdit(workspaceId, user, id, lastSnapshot);
    return;
  }
  const pending = localEdits(workspaceId, user).find(
    ({ storageId }) => storageId === id,
  );
  if (pending && pending.snapshot === lastSnapshot.current) {
    const { assistance, mergeReceiptId: _receipt, ...edit } = pending.edit;
    rememberEdit(
      workspaceId,
      user,
      {
        ...edit,
        savedDraft,
        assistance:
          assistance?.signature === savedSignature ? undefined : assistance,
      },
      id,
      { lastSnapshot, fromDocuments: pending.fromDocuments },
    );
  }
}

export function forgetRecoveredStory(
  workspaceId: string,
  user: string,
  storageId: string,
  recovered: LocalContextEdit,
) {
  const entry = localEdits(workspaceId, user).find(
    (item) => item.storageId === storageId,
  );
  if (entry && JSON.stringify(entry.edit) === JSON.stringify(recovered))
    return forgetEdit(workspaceId, user, storageId, entry.snapshot);
  return true;
}

export function forgetEdit(
  workspaceId: string,
  user: string,
  id: string,
  snapshot: string | SnapshotRef,
  retry?: () => void,
) {
  const expected = typeof snapshot === "string" ? snapshot : snapshot.current;
  try {
    const key = prefix(workspaceId, user) + id;
    const current = localStorage.getItem(key);
    if (current !== null && snapshotChanged(current, expected)) return false;
    if (current !== null) localStorage.removeItem(key);
    if (typeof snapshot !== "string") snapshot.current = undefined;
    submissionPending(workspaceId, user, id, false);
    return true;
  } catch {
    toast({
      title: "Concord could not remove the local copy of your edits.",
      ...(retry && { action: { label: "Retry", onAction: retry } }),
    });
    return false;
  }
}

export function forgetRevertedEdit(
  { workspaceId, user, id, lastSnapshot }: RecoveryTarget & { user: string },
  onCleared?: () => void,
) {
  const expected = lastSnapshot.current;
  const location = window.location.href;
  function clear() {
    if (
      expected !== lastSnapshot.current ||
      submissionPending(workspaceId, user, id)
    )
      return;
    if (expected && !forgetEdit(workspaceId, user, id, lastSnapshot, clear))
      return;
    if (window.location.href === location) onCleared?.();
  }
  clear();
}

export function submissionPending(
  workspaceId: string,
  user: string,
  id: string,
  pending?: string | false,
) {
  const key = `concord:submission:${workspaceId}:${encodeURIComponent(user)}:${id}`;
  try {
    if (typeof pending === "string") localStorage.setItem(key, pending);
    if (pending === false) localStorage.removeItem(key);
    return localStorage.getItem(key);
  } catch {
    if (typeof pending === "string")
      toast({ title: "This device could not save the submission status." });
    return null;
  }
}

export function submissionSnapshot(edit: LocalContextEdit) {
  return JSON.stringify(storedEditSchema.parse(edit));
}

export function keepEditsAfterSubmission(
  workspaceId: string,
  user: string,
  requestId: string,
) {
  const entry = localEdits(workspaceId, user).find(
    ({ edit }) => edit.requestId === requestId,
  );
  if (
    !entry ||
    submissionPending(workspaceId, user, requestId) ===
      JSON.stringify(entry.edit)
  )
    return true;
  const kept = rememberEdit(
    workspaceId,
    user,
    {
      ...entry.edit,
      requestId: createUuid(),
    },
    undefined,
    { fromDocuments: entry.fromDocuments },
  );
  if (kept) forgetEdit(workspaceId, user, entry.storageId, entry.snapshot);
  return kept;
}

export function discardEdit(
  workspaceId: string,
  user: string,
  id: string,
  expected: string | undefined,
) {
  const entry = localEdits(workspaceId, user).find(
    ({ storageId }) => storageId === id,
  );
  if (!entry) {
    if (!expected) return true;
    return forgetEdit(workspaceId, user, id, expected);
  }
  if (snapshotChanged(entry.snapshot, expected)) return false;
  const pending = submissionPending(workspaceId, user, id);
  if (!forgetEdit(workspaceId, user, id, entry.snapshot)) return false;
  window.dispatchEvent(new Event("context-edits-changed"));
  toast({
    title: "Unsaved edits discarded",
    action: {
      label: "Undo",
      onAction: () => {
        if (
          !localEdits(workspaceId, user).some(
            ({ storageId }) => storageId === id,
          )
        ) {
          if (pending && !submissionPending(workspaceId, user, id, pending))
            return;
          if (
            !rememberEdit(workspaceId, user, entry.edit, id, {
              fromDocuments: entry.fromDocuments,
            })
          )
            submissionPending(workspaceId, user, id, false);
        }
        window.dispatchEvent(new Event("context-edits-changed"));
      },
    },
  });
  return true;
}
