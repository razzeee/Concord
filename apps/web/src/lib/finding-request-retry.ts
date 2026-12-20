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
  const tabKey = "werkli.finding-request-tab";
  try {
    const stored =
      sessionStorage.getItem(tabKey) ??
      sessionStorage.getItem("concord.finding-request-tab");
    if (stored) return JSON.stringify([stored, workspaceId, userId, threadId]);
    const tabId = createUuid();
    sessionStorage.setItem(tabKey, tabId);
    return JSON.stringify([tabId, workspaceId, userId, threadId]);
  } catch {
    return null;
  }
}

const store = "expiring-requests";
const migrated = "migrated-concord";

async function openDrafts() {
  const db = await openDB("werkli.finding-requests", 1, {
    upgrade(db) {
      db.createObjectStore("expiring-requests").createIndex(
        "expiresAt",
        "expiresAt",
      );
    },
  });
  try {
    if (await db.get(store, migrated)) return db;
    if (
      indexedDB.databases &&
      !(await indexedDB.databases()).some(
        ({ name }) => name === "concord.finding-requests",
      )
    ) {
      await db.put(store, true, migrated);
      return db;
    }
    const legacy = await openDB("concord.finding-requests");
    try {
      if (legacy.objectStoreNames.contains(store)) {
        const source = legacy.transaction(store);
        const [keys, values] = await Promise.all([
          source.store.getAllKeys(),
          source.store.getAll(),
        ]);
        const tx = db.transaction(store, "readwrite");
        if (!(await tx.store.get(migrated))) {
          for (const [i, key] of keys.entries()) {
            if (
              values[i]?.expiresAt > Date.now() &&
              !(await tx.store.count(key))
            )
              await tx.store.put(values[i], key);
          }
          await tx.store.put(true, migrated);
        }
        await tx.done;
        await legacy.clear(store);
      } else {
        await db.put(store, true, migrated);
      }
    } finally {
      legacy.close();
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function readFindingSend(key: string) {
  const db = await openDrafts();
  try {
    const tx = db.transaction("expiring-requests", "readwrite");
    const expired = IDBKeyRange.upperBound(Date.now());
    const index = tx.store.index("expiresAt");
    for (
      let cursor = await index.openKeyCursor(expired);
      cursor;
      cursor = await cursor.continue()
    ) {
      await tx.store.delete(cursor.primaryKey);
    }
    const contents = await tx.store.get(key);
    await tx.done;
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
    const tx = db.transaction("expiring-requests", "readwrite");
    const previous = savedSendSchema.safeParse(await tx.store.get(key)).data;
    if (saved) {
      if (
        previous &&
        previous.expiresAt > Date.now() &&
        previous.data.requestId !== requestId
      )
        throw new FindingSendPendingError();
      await tx.store.put(saved, key);
    } else if (previous?.data.requestId === requestId) {
      await tx.store.delete(key);
    }
    await tx.done;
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
