import { idSchema } from "@werkli/contracts";
import {
  type createDatabase,
  federationHandles as handles,
  workspaceFollows as follows,
  workspaceAvailable,
  workspaces,
} from "@werkli/database";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { blockTarget, peerBlocked } from "./federation-blocks.js";
import { verifyPeer } from "./federation-peer.js";
import { pauseStatus } from "./federation-pause.js";
import type { federationSettings } from "./federation.js";
import { workspaceIsPublic } from "@werkli/auth/federation";
import { receiveReply, replyActivity } from "./remote-replies.js";

const uri = z
  .string()
  .max(2048)
  .url()
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.href === value
    );
  });
const follow = z.object({
  type: z.literal("Follow"),
  id: uri,
  actor: uri,
  object: uri,
});
const incoming = z.discriminatedUnion("type", [
  replyActivity(uri),
  follow,
  follow.extend({
    type: z.literal("Undo"),
    object: z.union([uri, follow]),
  }),
]);

export async function registerWorkspaceInbox(
  app: FastifyInstance,
  db: ReturnType<typeof createDatabase>["db"],
  settings: ReturnType<typeof federationSettings>,
) {
  await app.register(async (inbox) => {
    inbox.addContentTypeParser(
      ["application/activity+json", "application/ld+json"],
      { parseAs: "buffer" },
      (request, body, done) => {
        request.rawBody = Buffer.from(body);
        done(null, body);
      },
    );
    inbox.post<{ Params: { workspaceId: string } }>(
      "/api/federation/actors/:workspaceId(^[0-9a-f-]{36})/inbox",
      {
        schema: { hide: true },
        bodyLimit: 64 * 1024,
        config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      },
      async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const { workspaceId } = request.params;
        const path = `/api/federation/actors/${workspaceId}`;
        if (
          !settings.trusted(request) ||
          !idSchema.safeParse(workspaceId).success ||
          request.url !== `${path}/inbox`
        )
          return reply.code(404).send();
        const body = request.rawBody;
        if (!body) return reply.code(400).send();
        let raw: unknown;
        try {
          raw = JSON.parse(body.toString("utf8"));
        } catch {
          return reply.code(400).send();
        }
        const parsed = incoming.safeParse(raw);
        if (!parsed.success) return reply.code(400).send();
        const { actor, id, object, type } = parsed.data;
        const origin = new URL(actor).origin;
        if (
          (type === "Follow" && object !== settings.origin + path) ||
          new URL(id).origin !== origin
        )
          return reply.code(400).send();
        if (
          type === "Undo" &&
          typeof object !== "string" &&
          (object.actor !== actor || object.object !== settings.origin + path)
        )
          return reply.code(403).send();
        const enabled = and(
          eq(handles.workspaceId, workspaceId),
          eq(handles.origin, settings.origin),
          type === "Delete" ? undefined : eq(handles.enabled, true),
        );
        const [target] = await db
          .select({ id: handles.workspaceId })
          .from(handles)
          .where(enabled);
        if (!target) return reply.code(404).send();
        const blocked = (owner: string) =>
          owner !== actor
            ? Promise.resolve(true)
            : peerBlocked(db, workspaceId, owner);
        const peer = await verifyPeer(
          settings.origin,
          request.url,
          request.headers,
          settings.lookup,
          blocked,
          body,
        );
        if (
          !peer ||
          peer.owner !== actor ||
          !peer.inbox ||
          blockTarget("actor", peer.inbox) !== peer.inbox ||
          new URL(peer.inbox).origin !== new URL(actor).origin
        )
          return reply.code(403).send();
        const destination = peer.inbox;
        if (parsed.data.type !== "Follow" && parsed.data.type !== "Undo")
          return reply
            .code(
              await receiveReply(
                db,
                workspaceId,
                settings.origin,
                parsed.data,
                destination,
              ),
            )
            .send();
        const active = parsed.data.type === "Follow";
        const activity = active
          ? id
          : typeof parsed.data.object === "string"
            ? parsed.data.object
            : parsed.data.object.id;
        if (
          new URL(activity).origin !== origin ||
          activity.length + actor.length > 2500
        )
          return reply.code(400).send();
        const result = await db.transaction(async (tx) => {
          const [identity] = await tx
            .select({ id: handles.workspaceId })
            .from(handles)
            .innerJoin(workspaces, eq(workspaces.id, handles.workspaceId))
            .where(
              and(
                enabled,
                isNull(workspaces.archivedAt),
                workspaceAvailable(workspaces.id),
              ),
            )
            .for("update", { of: handles });
          if (
            !identity ||
            (active && !(await workspaceIsPublic(tx, workspaceId)))
          )
            return 404;
          await tx.execute(
            sql`select pg_advisory_xact_lock_shared(hashtext('federation_blocks'))`,
          );
          if (active && (await pauseStatus(tx, workspaceId)).paused) return 403;
          if (await peerBlocked(tx, workspaceId, actor)) return 403;
          const owner = and(
            eq(follows.workspaceId, workspaceId),
            eq(follows.actor, actor),
          );
          const same = and(owner, eq(follows.activity, activity));
          const [existing] = await tx
            .select({
              active: follows.active,
              cancelled: follows.acceptanceCancelled,
            })
            .from(follows)
            .where(same);
          if (existing && active) {
            if (!existing.active) return 409;
            if (existing.cancelled)
              await tx
                .update(follows)
                .set({
                  acceptanceCancelled: false,
                  attempts: 0,
                  nextAttempt: sql`now()`,
                  inbox: destination,
                })
                .where(same);
            return 202;
          }
          if (existing || active)
            await tx
              .update(follows)
              .set({ active: false })
              .where(and(active ? owner : same, eq(follows.active, true)));
          if (!existing)
            await tx.insert(follows).values({
              workspaceId,
              actor,
              activity,
              inbox: destination,
              active,
            });
          return 202;
        });
        return reply.code(result).send();
      },
    );
  });
}
