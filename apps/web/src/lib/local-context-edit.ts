import { currentKey, legacyKey } from "./storage-key";
import {
  capabilitySchema,
  documentDirectories,
  contextChangeSchema,
  storyAssistanceSchema,
} from "@werkli/contracts";
import { useRef, useState, useEffect, useSyncExternalStore } from "react";
import {
  defaultParseSearch,
  useBlocker,
  useLocation,
} from "@tanstack/react-router";
import {
  productNavigation,
  type ProductNavigationContext,
} from "@/lib/artifact-navigation";
import { z } from "zod";
import type { PostApiWorkspacesWorkspaceIdDraftsBody } from "@/api/generated/models";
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
  assistanceRequestId: z.uuid().optional(),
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

function reviewInputKey(workspaceId: string, user: string, requestId: string) {
  return `werkli:review-input:${workspaceId}:${encodeURIComponent(user)}:${requestId}`;
}

export function retainedInputs(
  workspaceId: string,
  user: string,
  requestId: string,
): ReviewInput[] {
  const key = reviewInputKey(workspaceId, user, requestId);
  const inputs = new Map<string, ReviewInput>();
  for (const source of [key, legacyKey(key)]) {
    try {
      for (const record of z
        .array(reviewInputSchema)
        .parse(JSON.parse(localStorage.getItem(source) ?? "[]"))) {
        const existing = inputs.get(record.id);
        if (!existing || record.updatedAt > existing.updatedAt)
          inputs.set(record.id, record);
      }
    } catch {
      continue;
    }
  }
  return [...inputs.values()];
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
      storedKey(reviewInputKey(workspaceId, user, requestId)),
      JSON.stringify(inputs),
    );
  } catch {
    toast({ title: "This device could not keep a link to the AI review." });
  }
  return inputs;
}

function prefix(workspaceId: string, user: string) {
  return `werkli:context-edit:1:${workspaceId}:${encodeURIComponent(user)}:`;
}

function receiptPrefix(workspaceId: string, user: string) {
  return `werkli:submission:${workspaceId}:${encodeURIComponent(user)}:`;
}

const draftAliases = new WeakMap<object, Map<string, string>>();

export function registerDraftAlias(
  storage: object,
  key: string,
  alias: string,
) {
  const aliases = draftAliases.get(storage) ?? new Map<string, string>();
  aliases.set(alias, key);
  draftAliases.set(storage, aliases);
}

function storedKey(key: string) {
  if (localStorage.getItem(key) !== null) return key;
  const aliases = draftAliases.get(localStorage);
  const legacy = aliases?.get(key) ?? legacyKey(key);
  if (
    aliases?.get(key) === undefined &&
    aliases &&
    [...aliases.values()].includes(legacy)
  )
    return key;
  return localStorage.getItem(legacy) !== null ? legacy : key;
}

function editStorageKey(workspaceId: string, user: string, id: string) {
  return storedKey(prefix(workspaceId, user) + id);
}

function draftSnapshot(key: string, id: string) {
  const snapshot = localStorage.getItem(key);
  return snapshot && key.startsWith("concord:") && !key.endsWith(`:${id}`)
    ? separateDraftSnapshot(snapshot, id)
    : snapshot;
}

function canRemoveCopy(key: string) {
  if (
    !key.startsWith("werkli:") ||
    localStorage.getItem(legacyKey(key)) === null
  )
    return true;
  toast({
    title:
      "Free some browser storage and reload to recover the earlier edits before continuing.",
  });
  return false;
}

function submissionStorageKey(workspaceId: string, user: string, id: string) {
  return storedKey(receiptPrefix(workspaceId, user) + id);
}

function storedIds(start: string) {
  const legacy = legacyKey(start);
  const ids = new Set<string>();
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(start)) ids.add(key.slice(start.length));
    else if (key.startsWith(legacy)) ids.add(key.slice(legacy.length));
  }
  for (const [alias, key] of draftAliases.get(localStorage) ?? []) {
    if (alias.startsWith(start) && localStorage.getItem(key) !== null)
      ids.add(alias.slice(start.length));
  }
  return ids;
}

function validTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(new Date(value).getTime())
  );
}

export function statusOnly(record: { reverted?: boolean; saved?: boolean }) {
  return record.reverted === true || record.saved === true;
}

export function recoverableEdits(workspaceId: string, user: string) {
  const entries = localEdits(workspaceId, user).filter(
    (entry) =>
      !entry.reverted ||
      submissionPending(workspaceId, user, entry.edit.requestId),
  );
  const start = receiptPrefix(workspaceId, user);
  let ids: Set<string>;
  try {
    ids = storedIds(start);
  } catch {
    return entries;
  }
  for (const requestId of ids) {
    if (entries.some((entry) => entry.edit.requestId === requestId)) continue;
    try {
      const marker = localStorage.getItem(storedKey(start + requestId));
      if (!marker) continue;
      const {
        attemptId,
        savedAt,
        reverted,
        recoveryId,
        saved,
        origin,
        navigation,
      } = JSON.parse(marker);
      if (!z.uuid().safeParse(attemptId).success || !validTimestamp(savedAt))
        continue;
      const edit = submittedEdit(marker);
      entries.push({
        edit,
        savedAt,
        reverted: statusOnly({ reverted, saved }),
        storageId:
          z.uuid().safeParse(recoveryId).success &&
          !entries.some((item) => item.storageId === recoveryId)
            ? recoveryId
            : attemptId,
        snapshot: marker,
        navigation: navigation && productNavigation(navigation),
        origin:
          origin === "product" || origin === "artifacts" ? origin : undefined,
      });
    } catch {
      continue;
    }
  }
  return entries;
}

export function editDomain(edit: LocalContextEdit) {
  return edit.existing || edit.savedDraft || edit.reviewUpdate
    ? edit.path.split("/")[1]
    : documentDirectories[edit.artifact.type].capability;
}

export function localEdits(workspaceId: string, user: string) {
  const entries: {
    edit: LocalContextEdit;
    savedAt: number;
    reverted: boolean;

    storageId: string;
    snapshot: string;
    navigation?: ProductNavigationContext | undefined;
    origin: "product" | "artifacts" | undefined;
  }[] = [];
  const start = prefix(workspaceId, user);
  let ids: Set<string>;
  try {
    ids = storedIds(start);
  } catch {
    return entries;
  }
  for (const storageId of ids) {
    try {
      const key = storedKey(start + storageId);
      const snapshot = draftSnapshot(key, storageId);
      if (!snapshot) continue;
      const { edit, savedAt, origin, reverted, navigation } =
        JSON.parse(snapshot);
      const parsed = storedEditSchema.safeParse(edit);
      if (parsed.success && validTimestamp(savedAt))
        entries.push({
          edit: parsed.data,
          reverted: reverted === true,
          savedAt,
          storageId,
          snapshot,
          navigation: navigation && productNavigation(navigation),
          origin:
            origin === "product" || origin === "artifacts" ? origin : undefined,
        });
    } catch {
      continue;
    }
  }
  return entries.sort((a, b) => b.savedAt - a.savedAt);
}

type RecoveryCopy = {
  navigation?: ProductNavigationContext | undefined;
  reverted?: boolean;
  edit: LocalContextEdit;
  origin: "product" | "artifacts" | undefined;
};
export type SnapshotRef = {
  navigation?: ProductNavigationContext | undefined;
  current: string | undefined;
  attempt?: string | null | undefined;
  restoredStory?: string | undefined;
  conflicted?: RecoveryCopy | undefined;
  checkRecovery?: boolean;
  reverted?: boolean;
};

export function useRecoverySnapshot(
  initial?: string,
  attempt?: string | null,
  restoredStory?: string,
) {
  const navigation = useLocation({
    select: (location) => productNavigation(location.search),
    structuralSharing: true,
  });
  const snapshot = useRef<SnapshotRef>({
    navigation,
    current: initial,
    attempt,
    restoredStory,
    checkRecovery: Boolean(initial),
    reverted: Boolean(initial && JSON.parse(initial).reverted),
  });
  return snapshot.current;
}

export function useDocumentRecoveryGuard(
  { workspaceId, user, id, lastSnapshot }: RecoveryTarget,
  disabled = false,
) {
  function needsConfirmation() {
    if (disabled) return false;
    if (lastSnapshot.conflicted) return true;
    if (!lastSnapshot.checkRecovery) return false;
    if (!user || !lastSnapshot.current) return true;
    try {
      return (
        draftSnapshot(editStorageKey(workspaceId, user, id), id) !==
        lastSnapshot.current
      );
    } catch {
      return true;
    }
  }
  useBlocker({
    disabled,
    enableBeforeUnload: needsConfirmation,
    shouldBlockFn: ({ current, next }) =>
      needsConfirmation() &&
      current.pathname !== next.pathname &&
      !window.confirm("Leave without saving your edits in this tab?"),
  });
}

type RecoveryTarget = {
  workspaceId: string;
  user: string | undefined;
  id: string;
  lastSnapshot: SnapshotRef;
};

export function useDocumentRequestId(
  { workspaceId, user, id, lastSnapshot }: RecoveryTarget,
  requestId: string,
) {
  const [replacement, setReplacement] = useState<{
    id: string;
    requestId: string;
  }>();
  useEffect(() => {
    if (!user) return;
    const channel = new BroadcastChannel(prefix(workspaceId, user) + id);
    channel.onmessage = ({ data }) => {
      if (!lastSnapshot.current) return;
      const { edit } = JSON.parse(lastSnapshot.current);
      if (edit.requestId === data && edit.artifact.type !== "story") {
        setReplacement({ id, requestId: createUuid() });
      }
    };
    function changed(event: StorageEvent) {
      if (
        !user ||
        !lastSnapshot.current ||
        currentKey(event.key ?? "") !== prefix(workspaceId, user) + id ||
        event.oldValue !== lastSnapshot.current ||
        !event.newValue
      )
        return;
      const next = localEdits(workspaceId, user).find(
        (item) => item.storageId === id,
      );
      if (
        !next ||
        next.snapshot !== event.newValue ||
        next.edit.artifact.type === "story"
      )
        return;
      const previous = storedEditSchema.parse(
        JSON.parse(lastSnapshot.current).edit,
      );
      if (
        previous.requestId === next.edit.requestId ||
        submissionSnapshot(separateCopy(previous, next.edit.requestId)) !==
          JSON.stringify(next.edit)
      )
        return;
      lastSnapshot.current = next.snapshot;
      setReplacement({ id, requestId: next.edit.requestId });
    }
    window.addEventListener("storage", changed);
    return () => {
      channel.close();
      window.removeEventListener("storage", changed);
    };
  }, [workspaceId, user, id, lastSnapshot]);
  return replacement?.id === id ? replacement.requestId : requestId;
}

function subscribeToReceipts(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener("context-receipt-changed", notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener("context-receipt-changed", notify);
  };
}
export function usePendingDraftRecoveries(
  workspaceId: string,
  user: string | undefined,
  submissionId?: string,
) {
  const [, refresh] = useState(0);
  useEffect(() => subscribeToReceipts(() => refresh((n) => n + 1)), []);
  return pendingDraftRecoveries(workspaceId, user, submissionId);
}

export function pendingDraftRecoveries(
  workspaceId: string,
  user: string | undefined,
  submissionId?: string,
) {
  const pending = new Map<string, string>();
  if (user)
    for (const { edit, storageId } of recoverableEdits(workspaceId, user)) {
      if (
        edit.savedDraft &&
        edit.requestId !== submissionId &&
        submissionPending(workspaceId, user, edit.requestId)
      )
        pending.set(edit.savedDraft.id, storageId);
    }
  return pending;
}

export function usePendingSubmission(
  workspaceId: string,
  user: string | undefined,
  id: string,
) {
  return useSyncExternalStore(subscribeToReceipts, () =>
    Boolean(user && submissionPending(workspaceId, user, id)),
  );
}

export function useSeparateDraft(
  { workspaceId, user, id, lastSnapshot }: RecoveryTarget,
  initial?: string,
) {
  const [separateRequestId, setSeparateRequestId] = useState(initial);
  function recoveryExists({
    data,
  }: {
    data: PostApiWorkspacesWorkspaceIdDraftsBody;
  }) {
    if (!user || data.artifact?.type === "story") return false;
    return localEdits(workspaceId, user).some(
      (entry) => entry.storageId === id,
    );
  }
  function handleConflict(
    code: string | undefined,
    submitted: PostApiWorkspacesWorkspaceIdDraftsBody,
    hadRecovery: boolean | undefined,
  ) {
    if (code !== "draft_changed" || !user) return;
    const next = createUuid();
    const entry = localEdits(workspaceId, user).find(
      (item) => item.storageId === id,
    );
    setSeparateRequestId(next);
    if (!lastSnapshot.current) return;
    const { edit: previous, origin } = JSON.parse(lastSnapshot.current);
    const submittedEdit = storedEditSchema.safeParse({
      ...previous,
      path: submitted.path,
      baseRevision: submitted.baseRevision,
      artifact: submitted.artifact,
      assistance:
        submitted.requestId === id || submitted.assistance
          ? submitted.assistance
          : previous.assistance,
      separateRequestId: entry?.edit.separateRequestId,
    });
    if (!submittedEdit.success) return;
    const edit = { ...submittedEdit.data, separateRequestId: next };
    lastSnapshot.conflicted = { edit, origin };
    if (hadRecovery && !entry) return;
    if (
      entry &&
      JSON.stringify(submittedEdit.data) !== JSON.stringify(entry.edit)
    ) {
      snapshotChanged(entry.snapshot, lastSnapshot.current);
      return;
    }
    if (entry && entry.snapshot !== lastSnapshot.current) {
      if (
        entry.edit.separateRequestId &&
        entry.edit.separateRequestId !== submitted.requestId
      ) {
        lastSnapshot.current = entry.snapshot;
        lastSnapshot.conflicted = undefined;
        setSeparateRequestId(entry.edit.separateRequestId);
      } else snapshotChanged(entry.snapshot, lastSnapshot.current);
      return;
    }
    if (rememberEdit(workspaceId, user, edit, id, { lastSnapshot, origin }))
      window.dispatchEvent(new Event("context-edits-changed"));
  }
  return {
    separateRequestId,
    handleConflict,
    recoveryExists,
    resetConflict: () => setSeparateRequestId(undefined),
  };
}

function snapshotChanged(current: string | null, expected: string | undefined) {
  if (current === (expected ?? null)) return false;
  toast({
    title:
      current === null
        ? "Another tab removed the local copy. Your edits are still open here."
        : "Another tab changed these edits. Werkli kept the newer copy.",
  });
  return true;
}

export function ownsMissingSubmission(marker: string, snapshot: SnapshotRef) {
  if (marker === snapshot.current || marker === snapshot.attempt) return true;
  const attemptId = JSON.parse(marker).attemptId;
  return Boolean(
    attemptId &&
    snapshot.current &&
    JSON.parse(snapshot.current).replacesAttempt === attemptId,
  );
}

export function rememberEdit(
  workspaceId: string,
  user: string,
  edit: LocalContextEdit,
  storageId = edit.requestId,
  {
    lastSnapshot,
    origin,
    reverted,
    navigation = lastSnapshot?.navigation ??
      productNavigation(defaultParseSearch(window.location.search)),
  }: {
    navigation?: ProductNavigationContext | undefined;
    reverted?: boolean;
    lastSnapshot?: SnapshotRef;
    origin?: "product" | "artifacts" | undefined;
  } = {},
) {
  if (lastSnapshot) lastSnapshot.reverted = Boolean(reverted);
  try {
    const key = editStorageKey(workspaceId, user, storageId);
    const receiptKey = submissionStorageKey(workspaceId, user, edit.requestId);
    const marker = localStorage.getItem(receiptKey);
    const missing = marker && JSON.parse(marker).missing;
    if (
      marker &&
      missing &&
      lastSnapshot &&
      !ownsMissingSubmission(marker, lastSnapshot)
    ) {
      lastSnapshot.conflicted = { edit, origin };
      snapshotChanged(marker, lastSnapshot.current);
      return false;
    }
    if (lastSnapshot) {
      const current = draftSnapshot(key, storageId);
      if (current === null && lastSnapshot.current) {
        const previous = JSON.parse(lastSnapshot.current).edit;
        if (
          !reverted &&
          !JSON.parse(lastSnapshot.current).attemptId &&
          JSON.stringify(storedEditSchema.parse(previous)) ===
            JSON.stringify(storedEditSchema.parse(edit))
        )
          return false;
      } else if (snapshotChanged(current, lastSnapshot.current)) {
        lastSnapshot.conflicted = { edit, origin };
        return false;
      }
    }
    const snapshot = JSON.stringify({
      edit,
      savedAt: Date.now(),
      replacesAttempt:
        marker && missing ? JSON.parse(marker).attemptId : undefined,
      origin,
      navigation,
      reverted,
    });
    localStorage.setItem(key, snapshot);
    if (lastSnapshot) {
      lastSnapshot.current = snapshot;
      lastSnapshot.checkRecovery = true;
      lastSnapshot.conflicted = undefined;
      if (missing) {
        lastSnapshot.attempt = marker;
        try {
          if (
            localStorage.getItem(receiptKey) === marker &&
            canRemoveCopy(receiptKey)
          )
            localStorage.removeItem(receiptKey);
        } catch {
          toast({
            title:
              "Your edits are on this device, but Werkli could not clear the old submission status.",
          });
        }
      }
    }
    return true;
  } catch {
    if (lastSnapshot) lastSnapshot.conflicted = { edit, origin };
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
      { lastSnapshot, origin: pending.origin },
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
  discardedMarker?: string | null,
) {
  const expected = typeof snapshot === "string" ? snapshot : snapshot.current;
  if (typeof snapshot !== "string") {
    snapshot.conflicted = undefined;
    snapshot.checkRecovery = false;
  }
  try {
    const key = editStorageKey(workspaceId, user, id);
    const current = draftSnapshot(key, id);
    if (current !== null && snapshotChanged(current, expected)) return false;
    const requestId = expected ? JSON.parse(expected).edit.requestId : id;
    const receiptKey = submissionStorageKey(workspaceId, user, requestId);
    const marker = localStorage.getItem(receiptKey);
    if (
      expected &&
      JSON.parse(expected).attemptId &&
      marker &&
      snapshotChanged(marker, expected)
    )
      return false;
    const clearReceipt =
      marker &&
      (marker === expected || marker === discardedMarker) &&
      !localEdits(workspaceId, user).some(
        (item) => item.storageId !== id && item.edit.requestId === requestId,
      );
    if (
      (current !== null && !canRemoveCopy(key)) ||
      (clearReceipt && !canRemoveCopy(receiptKey))
    )
      return false;
    if (clearReceipt) localStorage.removeItem(receiptKey);
    try {
      if (current !== null) localStorage.removeItem(key);
    } catch (error) {
      if (clearReceipt && !localStorage.getItem(receiptKey))
        localStorage.setItem(receiptKey, marker);
      throw error;
    }
    if (typeof snapshot !== "string") snapshot.current = undefined;
    if (clearReceipt)
      window.dispatchEvent(new Event("context-receipt-changed"));
    if (current !== null)
      window.dispatchEvent(new Event("context-edits-changed"));
    return true;
  } catch {
    toast({
      title: "Werkli could not remove the local copy of your edits.",
      ...(retry && { action: { label: "Retry", onAction: retry } }),
    });
    return false;
  }
}

export function forgetRevertedEdit(
  {
    workspaceId,
    user,
    id,
    lastSnapshot,
    requestId,
  }: RecoveryTarget & { user: string; requestId: string },
  onCleared?: (replaced: boolean) => void,
) {
  const expected = lastSnapshot.current;
  const origin =
    lastSnapshot.conflicted?.origin ??
    (expected ? JSON.parse(expected).origin : undefined);
  lastSnapshot.conflicted = undefined;
  lastSnapshot.checkRecovery = false;
  const location = window.location.href;
  function clear() {
    if (lastSnapshot.conflicted || expected !== lastSnapshot.current) return;
    const pending = submissionPending(workspaceId, user, requestId);
    if (pending) {
      if (pending !== lastSnapshot.attempt && pending !== expected) {
        lastSnapshot.current = undefined;
        if (window.location.href === location) onCleared?.(true);
        return;
      }
      try {
        const submitted = submittedEdit(pending);
        lastSnapshot.reverted = true;
        if (
          !rememberEdit(workspaceId, user, submitted, id, {
            reverted: true,
            lastSnapshot,
            origin,
          }) &&
          submissionPending(workspaceId, user, requestId) === pending
        ) {
          submissionPending(
            workspaceId,
            user,
            requestId,
            JSON.stringify({ ...JSON.parse(pending), reverted: true }),
          );
        }
      } catch {
        toast({ title: "Werkli could not read the pending submission." });
      }
      return;
    }
    const copy = localEdits(workspaceId, user).find(
      (item) => item.storageId === id,
    );
    if (
      expected &&
      (!copy || copy.snapshot === expected) &&
      !forgetEdit(workspaceId, user, id, lastSnapshot, clear)
    )
      return;
    const replaced = Boolean(
      (copy && copy.snapshot !== expected) ||
      submissionRecord(workspaceId, user, requestId),
    );
    if (replaced) lastSnapshot.current = undefined;
    if (window.location.href === location) onCleared?.(replaced);
  }
  clear();
}

export function submissionRecord(
  workspaceId: string,
  user: string,
  id: string,
) {
  try {
    const raw = localStorage.getItem(
      submissionStorageKey(workspaceId, user, id),
    );
    return raw && JSON.parse(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function submitting(id: string) {
  try {
    return localStorage.getItem(`werkli:submitting:${id}`) !== null;
  } catch {
    return false;
  }
}

export function beginPublication(id: string) {
  const key = `werkli:submitting:${id}`;
  const token = createUuid();
  try {
    localStorage.setItem(key, token);
  } catch {
    return;
  }
  return () => {
    try {
      if (localStorage.getItem(key) === token) localStorage.removeItem(key);
    } catch {
      toast({ title: "Werkli could not clear the local submission marker." });
    }
  };
}

export function clearSubmission(workspaceId: string, user: string, id: string) {
  try {
    const key = submissionStorageKey(workspaceId, user, id);
    if (!canRemoveCopy(key)) return false;
    localStorage.removeItem(key);
    window.dispatchEvent(new Event("context-receipt-changed"));
    return true;
  } catch {
    toast({
      title: "Werkli could not clear the submission status. Check again.",
    });
    return false;
  }
}

export function submissionPending(
  workspaceId: string,
  user: string,
  id: string,
  pending?: string,
) {
  try {
    const key = submissionStorageKey(workspaceId, user, id);
    if (typeof pending === "string") localStorage.setItem(key, pending);
    if (pending !== undefined)
      window.dispatchEvent(new Event("context-receipt-changed"));
    const value = localStorage.getItem(key);
    return value && JSON.parse(value).missing ? null : value;
  } catch {
    if (typeof pending === "string")
      toast({ title: "This device could not save the submission status." });
    return null;
  }
}

export function retainMissingSubmission(
  workspaceId: string,
  user: string,
  marker: string,
  lastSnapshot: SnapshotRef,
) {
  const record = JSON.parse(marker);
  try {
    const key = submissionStorageKey(workspaceId, user, record.edit.requestId);
    if (localStorage.getItem(key) !== marker) return;
    const next = JSON.stringify({ ...record, missing: true });
    localStorage.setItem(key, next);
    lastSnapshot.attempt = next;
    if (!lastSnapshot.current || JSON.parse(lastSnapshot.current).attemptId)
      lastSnapshot.current = next;
    window.dispatchEvent(new Event("context-receipt-changed"));
  } catch {
    toast({
      title: "Werkli could not update the submission status. Check again.",
    });
  }
}

export function submissionAttempt(
  edit: LocalContextEdit,
  recoveryId: string,
  saved: boolean,
  origin: RecoveryCopy["origin"],
  navigation: RecoveryCopy["navigation"],
) {
  return JSON.stringify({
    edit: storedEditSchema.parse(edit),
    attemptId: createUuid(),
    saved,
    origin,
    navigation,
    recoveryId,
    savedAt: Date.now(),
  });
}

export function trackSubmission(
  workspaceId: string,
  user: string,
  id: string,
  lastSnapshot: SnapshotRef,
  attempt: string,
) {
  lastSnapshot.attempt = attempt;
  const previous = lastSnapshot.current;
  if (previous && !JSON.parse(previous).attemptId) {
    if (!lastSnapshot.conflicted) return;
    try {
      const key = editStorageKey(workspaceId, user, id);
      if (draftSnapshot(key, id) !== previous || !canRemoveCopy(key)) return;
      localStorage.removeItem(key);
      window.dispatchEvent(new Event("context-edits-changed"));
    } catch {
      toast({ title: "Werkli could not remove the earlier local copy." });
      return;
    }
  }
  if (previous || lastSnapshot.conflicted) lastSnapshot.current = attempt;
}

function submittedEdit(marker: string) {
  const record = JSON.parse(marker);
  return storedEditSchema.parse(record.attemptId ? record.edit : record);
}

function submissionSnapshot(edit: LocalContextEdit) {
  return JSON.stringify(
    storedEditSchema.parse({ ...edit, separateRequestId: undefined }),
  );
}

export function keepEditsAfterSubmission(
  workspaceId: string,
  user: string,
  requestId: string,
  storageId: string,
  lastSnapshot: SnapshotRef,
  marker: string | null,
) {
  let pending;
  try {
    pending = marker && submissionSnapshot(submittedEdit(marker));
  } catch {
    toast({ title: "Werkli could not read the pending submission." });
    return false;
  }
  const active = submissionRecord(workspaceId, user, requestId);
  if (active && active !== marker) {
    toast({
      title:
        "Submission confirmed. Another tab has newer changes. Check them before continuing.",
    });
    return false;
  }
  function confirmed() {
    const channel = new BroadcastChannel(prefix(workspaceId, user) + storageId);
    channel.postMessage(requestId);
    channel.close();
    return true;
  }
  const entry = localEdits(workspaceId, user).find(
    (item) => item.edit.requestId === requestId && item.storageId === storageId,
  );
  const local: RecoveryCopy | undefined =
    lastSnapshot.conflicted ??
    (lastSnapshot.current && lastSnapshot.current !== entry?.snapshot
      ? JSON.parse(lastSnapshot.current)
      : undefined);
  if (
    entry &&
    entry.snapshot !== lastSnapshot.current &&
    pending !== submissionSnapshot(entry.edit) &&
    entry.edit.artifact.type !== "story"
  ) {
    if (
      !rememberEdit(
        workspaceId,
        user,
        separateCopy(entry.edit, createUuid()),
        storageId,
        {
          origin: entry.origin,
          navigation: entry.navigation,
          lastSnapshot: { current: entry.snapshot },
        },
      )
    )
      return false;
    window.dispatchEvent(new Event("context-edits-changed"));
  }
  if (local && !lastSnapshot.reverted) {
    if (
      submissionSnapshot(local.edit) !== pending &&
      !rememberEdit(
        workspaceId,
        user,
        separateCopy(local.edit, createUuid()),
        undefined,
        {
          origin: local.origin,
          navigation: local.navigation ?? lastSnapshot.navigation,
        },
      )
    )
      return false;
    lastSnapshot.conflicted = undefined;
    return confirmed();
  }
  if (
    !entry ||
    lastSnapshot.reverted ||
    pending === submissionSnapshot(entry.edit)
  )
    return confirmed();
  const kept = rememberEdit(
    workspaceId,
    user,
    separateCopy(entry.edit, createUuid()),
    undefined,
    { origin: entry.origin, navigation: entry.navigation },
  );
  if (kept) forgetEdit(workspaceId, user, entry.storageId, entry.snapshot);
  return kept && confirmed();
}

export function discardEdit(
  workspaceId: string,
  user: string,
  id: string,
  expected: string | undefined,
  editor?: SnapshotRef,
  renderedMarker?: string | null,
) {
  if (expected) {
    const record = JSON.parse(expected);
    if (
      submitting(record.edit.requestId) &&
      submissionPending(workspaceId, user, record.edit.requestId)
    ) {
      toast({
        title:
          "Submission in progress. Wait for it to finish before discarding these edits.",
      });
      return false;
    }
    if (editor) {
      const marker = submissionRecord(workspaceId, user, record.edit.requestId);
      if (marker && marker !== editor.attempt && marker !== expected) {
        toast({
          title: "Check the pending submission before discarding these edits.",
        });
        return false;
      }
    }
    if (renderedMarker !== undefined) {
      try {
        const current = localStorage.getItem(
          submissionStorageKey(workspaceId, user, record.edit.requestId),
        );
        if (
          snapshotChanged(
            current,
            record.missing ? expected : (renderedMarker ?? undefined),
          )
        )
          return false;
      } catch {
        toast({
          title: "Werkli could not remove the local copy of your edits.",
        });
        return false;
      }
    }
    if (record.attemptId && !editor?.conflicted) {
      const requestId = record.edit.requestId;
      try {
        const key = submissionStorageKey(workspaceId, user, requestId);
        if (snapshotChanged(localStorage.getItem(key), expected)) return false;
        if (
          snapshotChanged(
            draftSnapshot(editStorageKey(workspaceId, user, id), id),
            undefined,
          )
        )
          return false;
        if (
          localEdits(workspaceId, user).some(
            (item) => item.edit.requestId === requestId,
          )
        ) {
          toast({
            title:
              "Another tab changed these edits. Werkli kept the newer copy.",
          });
          return false;
        }
        if (!clearSubmission(workspaceId, user, requestId)) return false;
      } catch {
        toast({
          title: "Werkli could not remove the local copy of your edits.",
        });
        return false;
      }
      toast({
        title: "Local copy discarded",
        action: {
          label: "Undo",
          onAction: function restore() {
            try {
              if (
                snapshotChanged(
                  localStorage.getItem(
                    submissionStorageKey(workspaceId, user, requestId),
                  ),
                  undefined,
                )
              )
                return;
              localStorage.setItem(
                submissionStorageKey(workspaceId, user, requestId),
                expected,
              );
              window.dispatchEvent(new Event("context-receipt-changed"));
              return;
            } catch {}
            toast({
              title: "Werkli could not restore the local copy.",
              action: { label: "Retry", onAction: restore },
            });
          },
        },
      });
      return true;
    }
  }
  const entry = localEdits(workspaceId, user).find(
    ({ storageId }) => storageId === id,
  );
  if (editor && (editor.conflicted || entry?.snapshot !== expected)) {
    const copy: RecoveryCopy | undefined =
      editor.conflicted ?? (expected && JSON.parse(expected));
    const pending =
      copy && submissionPending(workspaceId, user, copy.edit.requestId);
    if (
      expected &&
      (!entry || entry.snapshot === expected) &&
      !forgetEdit(workspaceId, user, id, expected, undefined, pending)
    )
      return false;
    if (copy) {
      const requestId = createUuid();
      offerUndo(
        workspaceId,
        user,
        requestId,
        {
          ...copy,
          edit:
            pending ||
            !entry ||
            entry.snapshot === expected ||
            copy.edit.artifact.type === "story"
              ? copy.edit
              : separateCopy(copy.edit, requestId),
        },
        pending,
      );
    }
    return true;
  }
  if (!entry) {
    if (!expected) return true;
    toast({ title: "Werkli could not remove the local copy of your edits." });
    return false;
  }
  if (snapshotChanged(entry.snapshot, expected)) return false;
  const pending = submissionPending(workspaceId, user, entry.edit.requestId);
  if (!forgetEdit(workspaceId, user, id, entry.snapshot, undefined, pending))
    return false;
  offerUndo(workspaceId, user, id, entry, pending);
  return true;
}

export function separateDraftSnapshot(snapshot: string, id: string) {
  const record = JSON.parse(snapshot);
  if (record.edit.requestId === id) return snapshot;
  return JSON.stringify({
    savedAt: record.savedAt,
    origin: record.origin,
    navigation: record.navigation,
    edit: separateCopy(record.edit, id),
  });
}

function separateCopy(
  edit: LocalContextEdit,
  requestId: string,
): LocalContextEdit {
  return {
    ...edit,
    requestId,
    assistanceRequestId: edit.assistance
      ? (edit.assistanceRequestId ?? edit.requestId)
      : undefined,
  };
}

function offerUndo(
  workspaceId: string,
  user: string,
  id: string,
  entry: RecoveryCopy,
  pending?: string | null,
) {
  function retry() {
    toast({
      title: "Werkli could not restore your edits on this device.",
      action: { label: "Retry", onAction: restore },
    });
  }
  function restore() {
    let currentPending;
    try {
      currentPending = localStorage.getItem(
        submissionStorageKey(workspaceId, user, entry.edit.requestId),
      );
    } catch {
      return retry();
    }
    const differentPending = Boolean(
      currentPending && currentPending !== pending,
    );
    if (differentPending && entry.reverted) {
      toast({
        title:
          "A newer submission replaced this one. Check its status on this device.",
      });
      return;
    }
    let occupied;
    try {
      occupied =
        draftSnapshot(editStorageKey(workspaceId, user, id), id) !== null;
    } catch {
      return retry();
    }
    const target = occupied || differentPending ? createUuid() : id;
    const edit =
      (differentPending || (occupied && !pending)) &&
      entry.edit.artifact.type !== "story"
        ? separateCopy(entry.edit, target)
        : entry.edit;
    if (
      pending &&
      !currentPending &&
      !submissionPending(workspaceId, user, edit.requestId, pending)
    )
      return retry();
    if (
      !rememberEdit(workspaceId, user, edit, target, {
        origin: entry.origin,
        navigation: entry.navigation,
        reverted: Boolean(entry.reverted && !differentPending),
      })
    ) {
      if (
        pending &&
        !currentPending &&
        submissionPending(workspaceId, user, edit.requestId) === pending
      )
        clearSubmission(workspaceId, user, edit.requestId);
      return retry();
    }
    window.dispatchEvent(new Event("context-edits-changed"));
  }
  toast({
    title: pending ? "Local copy discarded" : "Unsaved edits discarded",
    action: { label: "Undo", onAction: restore },
  });
}
