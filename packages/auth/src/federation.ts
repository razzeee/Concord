import { createHmac, createPrivateKey } from "node:crypto";
import { importJwk, signRequest } from "@fedify/fedify";
import {
  fetchPinnedExternalUrl,
  type SafeExternalUrlOptions,
} from "@werkli/git";
import {
  federationHandles as handles,
  workspaceAvailable,
  workspaceFollows as follows,
  type createDatabase,
  publicStoryRevisions as stories,
  publicStoryVisible,
  publicProjectRevisions as projects,
  repositoryConnections as connections,
  workspaces,
} from "@werkli/database";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { contextVisibility } from "./repository-access.js";

type Database = ReturnType<typeof createDatabase>["db"];

export async function visibleProject(
  db: Pick<Database, "select" | "update" | "execute">,
  filter: ReturnType<typeof eq>,
  purpose: "read" | "discovery" = "read",
) {
  const active = and(filter, isNull(projects.withdrawnAt));
  const [current] = await db
    .select({
      id: projects.id,
      workspaceId: projects.workspaceId,
      publicContext: projects.publicContext,
      url: connections.url,
    })
    .from(projects)
    .leftJoin(
      connections,
      and(
        eq(connections.id, projects.connectionId),
        eq(connections.workspaceId, projects.workspaceId),
        eq(connections.kind, "context"),
        eq(connections.sourceGeneration, projects.sourceGeneration),
        isNull(connections.deletedAt),
        isNull(connections.pendingUrl),
      ),
    )
    .where(active);
  if (!current) return;
  const visibility = current.url
    ? await contextVisibility(db, current.workspaceId, current.url)
    : null;
  if (purpose === "discovery" && visibility === null) return;
  if (visibility !== current.publicContext) {
    await db
      .update(projects)
      .set({ withdrawnAt: new Date() })
      .where(and(active, eq(projects.id, current.id)));
    return;
  }
  const [verified] = await db
    .select({ row: projects, capabilities: workspaces.capabilities })
    .from(projects)
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .innerJoin(
      connections,
      and(
        eq(connections.id, projects.connectionId),
        eq(connections.sourceGeneration, projects.sourceGeneration),
        isNull(connections.deletedAt),
        isNull(connections.pendingUrl),
      ),
    )
    .where(
      and(active, eq(projects.id, current.id), isNull(workspaces.archivedAt)),
    );
  return verified?.capabilities.includes("product") ? verified.row : undefined;
}

export async function workspaceIsPublic(
  db: Pick<Database, "select" | "update" | "execute">,
  workspaceId: string,
) {
  const [story] = await db
    .select({ id: stories.id })
    .from(stories)
    .where(and(eq(stories.workspaceId, workspaceId), publicStoryVisible()))
    .limit(1);
  return (
    !!story ||
    !!(await visibleProject(
      db,
      eq(projects.workspaceId, workspaceId),
      "discovery",
    ))
  );
}

export function passphrase(secret: string, identifier: string) {
  const key = Buffer.from(secret, "base64");
  if (key.length !== 32) throw new Error("Missing encryption key");
  return createHmac("sha256", key).update(`federation:${identifier}`).digest();
}

export async function deliverWorkspaceAcceptance(
  db: Database,
  origin: string,
  secret: string,
  lookup?: SafeExternalUrlOptions["lookup"],
) {
  await db.transaction(async (tx) => {
    const [pending] = await tx
      .select({ follow: follows, key: handles.signingKeyEncrypted })
      .from(follows)
      .innerJoin(handles, eq(handles.workspaceId, follows.workspaceId))
      .innerJoin(workspaces, eq(workspaces.id, follows.workspaceId))
      .where(
        and(
          eq(follows.active, true),
          eq(follows.accepted, false),
          lte(follows.nextAttempt, sql`now()`),
          eq(handles.enabled, true),
          eq(handles.origin, origin),
          isNull(workspaces.archivedAt),
          workspaceAvailable(workspaces.id),
        ),
      )
      .orderBy(follows.nextAttempt)
      .limit(1)
      .for("update", { of: follows, skipLocked: true });
    if (!pending) return;
    const { id, workspaceId, actor, activity, inbox, attempts } =
      pending.follow;
    const local = `${origin}/api/federation/actors/${workspaceId}`;
    const body = JSON.stringify({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: `${local}/accepts/${id}`,
      type: "Accept",
      actor: local,
      to: actor,
      object: { id: activity, type: "Follow", actor, object: local },
    });
    let accepted = false;
    if (await workspaceIsPublic(tx, workspaceId)) {
      try {
        const key = createPrivateKey({
          key: pending.key,
          passphrase: passphrase(secret, workspaceId),
        });
        const privateKey = await importJwk(
          { ...key.export({ format: "jwk" }), alg: "RS256" },
          "private",
        );
        const signed = await signRequest(
          new Request(inbox, {
            method: "POST",
            headers: { "content-type": "application/activity+json" },
            body,
          }),
          privateKey,
          new URL(`${local}#main-key`),
        );
        const response = await fetchPinnedExternalUrl(
          inbox,
          {
            method: "POST",
            headers: signed.headers,
            body,
            signal: AbortSignal.timeout(5000),
          },
          lookup ? { lookup } : {},
        );
        accepted = response.ok && !response.redirected;
        await response.body?.cancel();
      } catch {
        accepted = false;
      }
    }
    const delay = Math.min(3600, 2 ** attempts);
    await tx
      .update(follows)
      .set({
        accepted,
        attempts: attempts + 1,
        nextAttempt: sql`now() + ${delay} * interval '1 second'`,
      })
      .where(eq(follows.id, id));
  });
}
