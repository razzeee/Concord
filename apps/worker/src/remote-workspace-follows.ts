import { createPrivateKey, randomUUID } from "node:crypto";
import { importJwk, signRequest } from "@fedify/fedify";
import { deliverReplyRemoval, passphrase } from "@werkli/auth/federation";
import {
  type createDatabase,
  remoteWorkspaceFollows as follows,
  remoteReplies as replies,
  remoteStories as stories,
  federationHandles as handles,
  federationBlocks as blocks,
  users,
} from "@werkli/database";
import {
  fetchPinnedExternalUrl,
  type SafeExternalUrlOptions,
} from "@werkli/git";
import { and, eq, isNull, isNotNull, lte, or, sql } from "drizzle-orm";

export type FollowDeliveryOptions = {
  origin: string;
  lookup?: SafeExternalUrlOptions["lookup"];
};

export async function deliverRemoteFollow(
  db: ReturnType<typeof createDatabase>["db"],
  secret: string,
  { origin, lookup }: FollowDeliveryOptions,
) {
  if (await deliverReplyRemoval(db, origin, secret, lookup)) return;
  const attempt = randomUUID();
  const claim = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(follows)
      .where(
        and(
          eq(follows.delivery, "queued"),
          eq(follows.current, true),
          lte(follows.availableAt, sql`now()`),
        ),
      )
      .orderBy(follows.availableAt)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) {
      const [next] = await tx
        .select({ reply: replies, follow: follows })
        .from(replies)
        .innerJoin(follows, eq(follows.id, replies.followId))
        .where(
          and(
            eq(replies.delivery, "queued"),
            lte(replies.availableAt, sql`now()`),
          ),
        )
        .orderBy(replies.availableAt)
        .limit(1)
        .for("update", { skipLocked: true });
      if (!next) return;
      await tx
        .update(replies)
        .set({ attempt, availableAt: sql`now()+interval '30 seconds'` })
        .where(eq(replies.id, next.reply.id));
      return next;
    }
    await tx
      .update(follows)
      .set({ attempt, availableAt: sql`now()+interval '30 seconds'` })
      .where(eq(follows.id, row.id));
    return { follow: row, reply: null };
  });
  if (!claim) return;
  const { follow: destination, reply } = claim;
  const owned = reply
    ? and(
        eq(replies.id, reply.id),
        eq(replies.attempt, attempt),
        eq(replies.delivery, "queued"),
      )
    : and(
        eq(follows.id, destination.id),
        eq(follows.attempt, attempt),
        eq(follows.delivery, "queued"),
      );
  async function send() {
    const { actor, inbox, userId, status, id } = destination;
    if (
      new URL(origin).protocol !== "https:" ||
      new URL(actor).origin !== new URL(inbox).origin ||
      new URL(actor).origin === origin
    )
      return false;
    const [identity] = await db
      .select({
        person: handles.personalActorId,
        key: handles.signingKeyEncrypted,
      })
      .from(handles)
      .innerJoin(users, eq(users.id, handles.userId))
      .where(
        and(
          eq(handles.userId, userId),
          eq(handles.origin, origin),
          eq(handles.enabled, true),
          isNull(users.deactivatedAt),
          isNull(users.deletedAt),
          eq(users.suspended, false),
        ),
      );
    if (!identity?.person) return false;
    const personId = identity.person;
    const identifier = `person-${personId}`;
    const person = `${origin}/api/federation/actors/${identifier}`;
    const follow = {
      "@context": "https://www.w3.org/ns/activitystreams",
      id: `${person}/follows/${id}`,
      type: "Follow",
      actor: person,
      object: actor,
      to: [actor],
    };
    let body = JSON.stringify(
      status === "unfollowed"
        ? { ...follow, id: `${follow.id}/undo`, type: "Undo", object: follow }
        : follow,
    );
    let recipient = actor;
    if (reply) {
      if (reply.author !== person) return false;
      if (reply.parent !== reply.storyUri) {
        const [parent] = await db
          .select()
          .from(replies)
          .where(
            and(
              eq(replies.followId, id),
              eq(replies.storyUri, reply.storyUri),
              eq(replies.objectUri, reply.parent),
            ),
          );
        if (!parent || parent.deletedAt) return false;
        if (parent.author !== person) recipient = parent.author;
      }
      const to = [
        ...new Set([
          "https://www.w3.org/ns/activitystreams#Public",
          actor,
          recipient,
        ]),
      ];
      const text = reply.content
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      body = JSON.stringify({
        "@context": follow["@context"],
        type: "Create",
        id: reply.activity,
        actor: person,
        to,
        object: {
          type: "Note",
          id: reply.objectUri,
          attributedTo: person,
          to,
          inReplyTo: reply.parent,
          content: `<p>${text}</p>`,
          published: reply.createdAt.toISOString(),
          tag: [{ type: "Mention", href: recipient }],
        },
      });
    }
    const key = createPrivateKey({
      key: identity.key,
      passphrase: passphrase(secret, identifier),
    });
    const signer = await importJwk(
      { ...key.export({ format: "jwk" }), alg: "RS256" },
      "private",
    );
    const signed = await signRequest(
      new Request(inbox, {
        method: "POST",
        headers: { "content-type": "application/activity+json" },
        body,
      }),
      signer,
      new URL(`${person}#main-key`),
    );
    return db.transaction(async (tx) => {
      if (reply) {
        await tx.execute(
          sql`select pg_advisory_xact_lock_shared(hashtext('federation_blocks'))`,
        );
        await tx.execute(
          sql`select pg_advisory_xact_lock_shared(hashtext('federation_pauses'))`,
        );
      }
      const [blocked] = await tx
        .select({ id: blocks.id })
        .from(blocks)
        .where(
          and(
            isNull(blocks.workspaceId),
            or(
              and(
                eq(blocks.kind, "actor"),
                or(
                  eq(blocks.target, actor),
                  eq(blocks.target, inbox),
                  eq(blocks.target, recipient),
                ),
              ),
              and(
                eq(blocks.kind, "domain"),
                eq(blocks.target, new URL(actor).hostname),
              ),
            ),
          ),
        )
        .limit(1);
      if (blocked) return false;
      const [active] = reply
        ? await tx
            .select({ id: replies.id })
            .from(replies)
            .innerJoin(follows, eq(follows.id, replies.followId))
            .innerJoin(
              stories,
              and(
                eq(stories.followId, follows.id),
                eq(stories.objectUri, replies.storyUri),
              ),
            )
            .innerJoin(handles, eq(handles.userId, follows.userId))
            .where(
              and(
                owned,
                eq(handles.enabled, true),
                eq(handles.personalActorId, personId),
                sql`not exists (select from federation_pauses where workspace_id is null and paused)`,
                eq(follows.current, true),
                eq(follows.status, "accepted"),
                isNotNull(stories.story),
              ),
            )
            .for("share")
        : await tx
            .select({ id: follows.id })
            .from(follows)
            .where(owned)
            .for("update");
      if (!active) return false;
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
      if (!response.ok || response.redirected) return false;
      if (reply)
        await tx.update(replies).set({ delivery: "sent" }).where(owned);
      else
        await tx
          .update(follows)
          .set({ delivery: "sent", changedAt: new Date() })
          .where(owned);
      return true;
    });
  }
  const sent = await send().catch(() => false);
  if (sent) return;
  if (reply) {
    await db.update(replies).set({ delivery: "failed" }).where(owned);
    return;
  }
  await db
    .update(follows)
    .set({ delivery: "failed", changedAt: new Date() })
    .where(owned);
}
