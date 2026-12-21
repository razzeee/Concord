import { createPrivateKey, randomUUID } from "node:crypto";
import { importJwk, signRequest } from "@fedify/fedify";
import { passphrase } from "@werkli/auth/federation";
import {
  type createDatabase,
  remoteWorkspaceFollows as follows,
  federationHandles as handles,
  federationBlocks as blocks,
  users,
} from "@werkli/database";
import {
  fetchPinnedExternalUrl,
  type SafeExternalUrlOptions,
} from "@werkli/git";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";

export type FollowDeliveryOptions = {
  origin: string;
  lookup?: SafeExternalUrlOptions["lookup"];
};

export async function deliverRemoteFollow(
  db: ReturnType<typeof createDatabase>["db"],
  secret: string,
  { origin, lookup }: FollowDeliveryOptions,
) {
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
    if (!row) return;
    await tx
      .update(follows)
      .set({ attempt, availableAt: sql`now()+interval '30 seconds'` })
      .where(eq(follows.id, row.id));
    return row;
  });
  if (!claim) return;
  const owned = and(
    eq(follows.id, claim.id),
    eq(follows.attempt, attempt),
    eq(follows.delivery, "queued"),
  );
  async function send() {
    const { actor, inbox, userId, status, id } = claim!;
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
        ),
      );
    if (!identity?.person) return false;
    const identifier = `person-${identity.person}`;
    const person = `${origin}/api/federation/actors/${identifier}`;
    const follow = {
      "@context": "https://www.w3.org/ns/activitystreams",
      id: `${person}/follows/${id}`,
      type: "Follow",
      actor: person,
      object: actor,
      to: [actor],
    };
    const body = JSON.stringify(
      status === "unfollowed"
        ? { ...follow, id: `${follow.id}/undo`, type: "Undo", object: follow }
        : follow,
    );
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
    const [blocked] = await db
      .select({ id: blocks.id })
      .from(blocks)
      .where(
        and(
          isNull(blocks.workspaceId),
          or(
            and(
              eq(blocks.kind, "actor"),
              or(eq(blocks.target, actor), eq(blocks.target, inbox)),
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
    return db.transaction(async (tx) => {
      const [active] = await tx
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
      await tx
        .update(follows)
        .set({ delivery: "sent", changedAt: new Date() })
        .where(owned);
      return true;
    });
  }
  const sent = await send().catch(() => false);
  if (sent) return;
  await db
    .update(follows)
    .set({ delivery: "failed", changedAt: new Date() })
    .where(owned);
}
