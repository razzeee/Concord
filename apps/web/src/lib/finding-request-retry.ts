import { omitUndefined, postWorkbenchMessageSchema } from "@concord/contracts";
import type { PostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdMessagesBody as MessageBody } from "@/api/generated/models";
import { createUuid } from "@/lib/uuid";
import { z } from "zod";

type FindingSend = MessageBody &
  Required<Pick<MessageBody, "finding" | "requestId">>;
export const findingSendLifetimeMs = 24 * 60 * 60 * 1000;
type SavedFindingSend = { data: FindingSend; expiresAt: number };
const savedSendSchema = z.object({
  expiresAt: z.number(),
  data: postWorkbenchMessageSchema,
});

export function findingSendKey(
  workspaceId: string,
  userId: string,
  threadId: string,
) {
  const tabKey = "concord.finding-request-tab";
  try {
    const tabId = sessionStorage.getItem(tabKey) ?? createUuid();
    sessionStorage.setItem(tabKey, tabId);
    return JSON.stringify([tabId, workspaceId, userId, threadId]);
  } catch {
    return null;
  }
}

async function openDrafts() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("concord.finding-requests", 1);
    request.onupgradeneeded = () =>
      request.result
        .createObjectStore("expiring-requests")
        .createIndex("expiresAt", "expiresAt");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readFindingSend(key: string) {
  const db = await openDrafts();
  try {
    const contents = await new Promise<unknown>((resolve, reject) => {
      const store = db
        .transaction("expiring-requests", "readwrite")
        .objectStore("expiring-requests");
      const expired = store
        .index("expiresAt")
        .openKeyCursor(IDBKeyRange.upperBound(Date.now()));
      expired.onsuccess = () => {
        if (!expired.result) return;
        store.delete(expired.result.primaryKey);
        expired.result.continue();
      };
      const request = store.get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const saved = savedSendSchema.safeParse(contents).data;
    if (!saved || saved.expiresAt <= Date.now()) return null;
    const { data } = saved;
    if (!data?.finding || !data.requestId) return null;
    return {
      data: {
        ...omitUndefined({ ...data, images: data.images?.map(omitUndefined) }),
        finding: data.finding,
        requestId: data.requestId,
      },
      expiresAt: saved.expiresAt,
    } satisfies SavedFindingSend;
  } finally {
    db.close();
  }
}

export class FindingSendPendingError extends Error {
  constructor() {
    super("Retry or discard the interrupted finding request first.");
  }
}

async function updateFindingSend(
  key: string,
  requestId: string,
  saved?: SavedFindingSend,
) {
  const db = await openDrafts();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("expiring-requests", "readwrite");
      const drafts = tx.objectStore("expiring-requests");
      const request = drafts.get(key);
      request.onsuccess = () => {
        const previous = savedSendSchema.safeParse(request.result).data;
        if (saved) {
          if (
            previous &&
            previous.expiresAt > Date.now() &&
            previous.data.requestId !== requestId
          ) {
            reject(new FindingSendPendingError());
            return;
          }
          drafts.put(saved, key);
        } else if (previous?.data.requestId === requestId) {
          drafts.delete(key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function writeFindingSend(key: string, saved: SavedFindingSend) {
  return updateFindingSend(key, saved.data.requestId, saved);
}

export function clearFindingSend(key: string, requestId: string) {
  return updateFindingSend(key, requestId);
}
