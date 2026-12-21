import { createHmac, createPrivateKey } from "node:crypto";
import { importJwk, signRequest } from "@fedify/fedify";
import {
  fetchPinnedExternalUrl,
  type SafeExternalUrlOptions,
} from "@werkli/git";
import {
  federationHandles as handles,
  federatedStories as posts,
  storyDeliveries as deliveries,
  users,
  workspaceAvailable,
  workspaceFollows as follows,
  type createDatabase,
  publicStoryRevisions as stories,
  publicStoryVisible,
  publicProjectRevisions as projects,
  repositoryConnections as connections,
  workspaces,
} from "@werkli/database";
import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { loadWorkspaceMembership } from "./index.js";
import { contextVisibility } from "./repository-access.js";

type Database = ReturnType<typeof createDatabase>["db"];

export function eligibleWorkspaceFollow() {
  return and(eq(follows.active, true), unblockedRecipient());
}

function unblockedRecipient() {
  return sql<boolean>`not exists (
      select from federation_blocks b
      where (b.workspace_id is null or b.workspace_id = ${follows.workspaceId})
        and ((b.kind = 'actor' and b.target = ${follows.actor})
          or (b.kind = 'domain' and b.target = split_part(${follows.actor}, '/', 3)))
    )`;
}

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
          eq(follows.acceptanceCancelled, false),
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
    const accepted =
      (await workspaceIsPublic(tx, workspaceId)) &&
      (await sendSignedActivity(
        pending.key,
        secret,
        workspaceId,
        local,
        inbox,
        body,
        lookup,
      ));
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

async function sendSignedActivity(
  encrypted: string,
  secret: string,
  workspaceId: string,
  local: string,
  inbox: string,
  body: string,
  lookup?: SafeExternalUrlOptions["lookup"],
) {
  try {
    const key = createPrivateKey({
      key: encrypted,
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
    await response.body?.cancel();
    return response.ok && !response.redirected;
  } catch {
    return false;
  }
}

type Membership = NonNullable<
  Awaited<ReturnType<typeof loadWorkspaceMembership>>
>;
type Decide = (
  roles: Membership["roles"],
  capabilities: Membership["capabilities"],
  action: "workspace.setup",
  archived: boolean,
  organization: Membership["organizationRole"],
) => { outcome: string };
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function storyRecipient(
  tx: Transaction,
  origin: string,
  objectUri: string,
  recipient: { actor: string } | { followId: string },
  decide: Decide,
) {
  const [row] = await tx
    .select({
      post: posts,
      follow: follows,
      key: handles.signingKeyEncrypted,
      version: handles.version,
    })
    .from(posts)
    .innerJoin(stories, eq(stories.id, posts.revision))
    .innerJoin(handles, eq(handles.workspaceId, stories.workspaceId))
    .innerJoin(deliveries, eq(deliveries.postId, posts.id))
    .innerJoin(
      follows,
      and(
        eq(follows.id, deliveries.followId),
        eq(follows.workspaceId, stories.workspaceId),
      ),
    )
    .innerJoin(users, eq(users.id, posts.approvedBy))
    .where(
      and(
        eq(posts.objectUri, objectUri),
        isNull(posts.retiredAt),
        publicStoryVisible(),
        eq(handles.enabled, true),
        eq(handles.origin, origin),
        isNull(users.deactivatedAt),
        isNull(users.deletedAt),
        eligibleWorkspaceFollow(),
        "actor" in recipient
          ? eq(follows.actor, recipient.actor)
          : eq(follows.id, recipient.followId),
        sql`${deliveries.status} <> 'cancelled'`,
      ),
    )
    .for("share", { of: [posts, stories, handles, follows, users] });
  if (
    !row ||
    ("followId" in recipient && row.version !== row.post.identityVersion)
  )
    return;
  const access = await loadWorkspaceMembership(
    tx,
    row.post.approvedBy,
    row.follow.workspaceId,
    { forShare: true, includeOrganization: true },
  );
  if (
    !access ||
    decide(
      access.roles,
      access.capabilities,
      "workspace.setup",
      access.archived,
      access.organizationRole,
    ).outcome !== "allow"
  )
    return;
  const {
    objectUri: id,
    actor: attributedTo,
    audience: to,
    title: name,
    summary,
    permalink: url,
    approvedAt,
    updatedAt,
  } = row.post;
  const escape = (text: string) =>
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const content = `<p>${escape(name)}</p><p>${escape(summary)}</p><p><a href="${escape(url)}">${escape(url)}</a></p>`;
  const note = {
    id,
    type: "Note",
    attributedTo,
    to,
    name,
    content,
    url,
    published: approvedAt.toISOString(),
    ...(updatedAt ? { updated: updatedAt.toISOString() } : {}),
  };
  return { note, follow: row.follow, key: row.key };
}

export async function deliverStoryRemoval(
  db: Database,
  origin: string,
  secret: string,
  lookup?: SafeExternalUrlOptions["lookup"],
) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        postId: posts.id,
        followId: follows.id,
        workspaceId: follows.workspaceId,
        inbox: follows.inbox,
        actor: posts.actor,
        uri: posts.objectUri,
        key: handles.signingKeyEncrypted,
        allowed: unblockedRecipient(),
      })
      .from(deliveries)
      .innerJoin(posts, eq(posts.id, deliveries.postId))
      .innerJoin(stories, eq(stories.id, posts.revision))
      .innerJoin(
        follows,
        and(
          eq(follows.id, deliveries.followId),
          eq(follows.workspaceId, stories.workspaceId),
        ),
      )
      .innerJoin(handles, eq(handles.workspaceId, stories.workspaceId))
      .where(
        and(
          eq(deliveries.removal, "pending"),
          sql`${posts.retiredAt} is not null`,
          eq(handles.origin, origin),
        ),
      )
      .orderBy(posts.retiredAt)
      .limit(1)
      .for("update", { of: deliveries, skipLocked: true });
    if (!row) return;
    const body = JSON.stringify({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: `${row.uri}/delete`,
      type: "Delete",
      actor: row.actor,
      object: row.uri,
      to: "https://www.w3.org/ns/activitystreams#Public",
    });
    const accepted =
      row.allowed &&
      row.actor === `${origin}/api/federation/actors/${row.workspaceId}` &&
      (await sendSignedActivity(
        row.key,
        secret,
        row.workspaceId,
        row.actor,
        row.inbox,
        body,
        lookup,
      ));
    await tx
      .update(deliveries)
      .set({ removal: accepted ? "accepted" : "failed" })
      .where(
        and(
          eq(deliveries.postId, row.postId),
          eq(deliveries.followId, row.followId),
        ),
      );
  });
}

export async function deliverStory(
  db: Database,
  origin: string,
  secret: string,
  decide: Decide,
  lookup?: SafeExternalUrlOptions["lookup"],
) {
  await db.transaction(async (tx) => {
    const [pending] = await tx
      .select({
        delivery: deliveries,
        uri: posts.objectUri,
        workspaceId: stories.workspaceId,
      })
      .from(deliveries)
      .innerJoin(posts, eq(posts.id, deliveries.postId))
      .innerJoin(stories, eq(stories.id, posts.revision))
      .where(
        and(
          inArray(deliveries.status, ["pending", "retrying"]),
          lte(deliveries.nextAttempt, sql`now()`),
        ),
      )
      .orderBy(deliveries.nextAttempt)
      .limit(1)
      .for("update", { of: deliveries, skipLocked: true });
    if (!pending) return;
    const [workspace] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, pending.workspaceId))
      .for("share", { skipLocked: true });
    if (!workspace) return;
    const { followId, postId, attempts } = pending.delivery;
    const recipient = await storyRecipient(
      tx,
      origin,
      pending.uri,
      { followId },
      decide,
    );
    let status: typeof deliveries.$inferSelect.status = "cancelled";
    if (recipient) {
      const { note, follow, key } = recipient;
      const body = JSON.stringify({
        "@context": "https://www.w3.org/ns/activitystreams",
        id: pending.delivery.isUpdate
          ? `${note.id}/updates/${note.updated}`
          : `${note.id}/create`,
        type: pending.delivery.isUpdate ? "Update" : "Create",
        actor: note.attributedTo,
        to: note.to,
        object: note,
      });
      status = (await sendSignedActivity(
        key,
        secret,
        pending.workspaceId,
        note.attributedTo,
        follow.inbox,
        body,
        lookup,
      ))
        ? "sent"
        : "retrying";
    }
    const delay = Math.min(3600, 2 ** attempts);
    await tx
      .update(deliveries)
      .set({
        status,
        attempts: attempts + 1,
        nextAttempt: sql`now()+${delay} * interval '1 second'`,
      })
      .where(
        and(eq(deliveries.postId, postId), eq(deliveries.followId, followId)),
      );
  });
}
