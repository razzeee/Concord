import { sessionKey } from "@/lib/storage-key";
import { omitUndefined, postWorkbenchMessageSchema } from "@werkli/contracts";
import type { PostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdMessagesBody as MessageBody } from "@/api/generated/models";
import { createUuid } from "@/lib/uuid";
import { openDB } from "idb";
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
  try {
    const tabKey = sessionKey("werkli.finding-request-tab");
    const stored = sessionStorage.getItem(tabKey);
    if (stored) return JSON.stringify([stored, workspaceId, userId, threadId]);
    const tabId = createUuid();
    sessionStorage.setItem(tabKey, tabId);
    return JSON.stringify([tabId, workspaceId, userId, threadId]);
  } catch {
    return null;
  }
}

const store = "expiring-requests";
const legacyDatabase = "concord.finding-requests";

type Change = { save: SavedFindingSend } | { clear: string };

async function accessFindingSend(key: string, change?: Change) {
  const databases = indexedDB.databases
    ? await indexedDB.databases()
    : undefined;
  for (const name of [legacyDatabase, "werkli.finding-requests"]) {
    const legacy = name === legacyDatabase;
    if (legacy && databases && !databases.some((db) => db.name === name))
      continue;
    const db = await openDB(name, 1, {
      upgrade(db) {
        db.createObjectStore(store).createIndex("expiresAt", "expiresAt");
      },
    });
    try {
      if (legacy && !db.objectStoreNames.contains(store)) continue;
      const tx = db.transaction(store, "readwrite");
      const expired = IDBKeyRange.upperBound(Date.now());
      const index = tx.store.index("expiresAt");
      for (
        let cursor = await index.openKeyCursor(expired);
        cursor;
        cursor = await cursor.continue()
      ) {
        await tx.store.delete(cursor.primaryKey);
      }
      const previous = savedSendSchema.safeParse(await tx.store.get(key)).data;
      const clearing = change && "clear" in change ? change.clear : undefined;
      if (
        legacy &&
        (!previous || (clearing && previous.data.requestId !== clearing))
      ) {
        await tx.done;
        continue;
      }
      if (change && "save" in change) {
        if (
          previous &&
          previous.expiresAt > Date.now() &&
          previous.data.requestId !== change.save.data.requestId
        ) {
          await tx.done;
          throw new FindingSendPendingError();
        }
        await tx.store.put(change.save, key);
      } else if (clearing && previous?.data.requestId === clearing) {
        await tx.store.delete(key);
      }
      await tx.done;
      return previous;
    } finally {
      db.close();
    }
  }
  throw new Error("Finding request storage is unavailable");
}

export async function readFindingSend(key: string) {
  const saved = await accessFindingSend(key);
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
}

export class FindingSendPendingError extends Error {
  constructor() {
    super("Retry or discard the interrupted finding request first.");
  }
}

export async function writeFindingSend(key: string, saved: SavedFindingSend) {
  await accessFindingSend(key, { save: saved });
}

export async function clearFindingSend(key: string, requestId: string) {
  await accessFindingSend(key, { clear: requestId });
}
