import { idSchema } from "@werkli/contracts";
import {
  type createDatabase,
  remoteWorkspaceFollows as follows,
  federationHandles as handles,
  users,
} from "@werkli/database";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { peerBlocked } from "./federation-blocks.js";
import { pauseStatus } from "./federation-pause.js";
import { verifyPeer } from "./federation-peer.js";
import type { federationSettings } from "./federation.js";
import { receiveStory, storyActivity } from "./remote-stories.js";
import { answerActivity, deleteAnswer, receiveAnswer } from "./home-replies.js";

const uri = z.string().max(2048).url();
const acknowledgement = z.object({
  id: uri,
  type: z.enum(["Accept", "Reject"]),
  actor: uri,
  object: z.union([
    uri,
    z.object({ type: z.literal("Follow"), id: uri, actor: uri, object: uri }),
  ]),
});

export async function registerPersonalInbox(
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
    inbox.post<{ Params: { person: string } }>(
      "/api/federation/actors/person-:person/inbox",
      {
        schema: { hide: true },
        bodyLimit: 64 * 1024,
        config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      },
      async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const { person } = request.params;
        const path = `/api/federation/actors/person-${person}`;
        if (
          !settings.trusted(request) ||
          !idSchema.safeParse(person).success ||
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
        const parsed = z
          .union([
            acknowledgement,
            storyActivity,
            answerActivity.transform((answer) => ({
              actor: answer.actor,
              id: answer.id,
              answer,
            })),
          ])
          .safeParse(raw);
        if (!parsed.success) return reply.code(400).send();
        const activity = parsed.data;
        const { actor, id } = activity;
        if (
          id.length + actor.length > 2500 ||
          new URL(id).origin !== new URL(actor).origin
        )
          return reply.code(400).send();
        const peer = await verifyPeer(
          settings.origin,
          request.url,
          request.headers,
          settings.lookup,
          (owner) =>
            owner !== actor
              ? Promise.resolve(true)
              : peerBlocked(db, null, owner),
          body,
        );
        if (peer?.owner !== actor) return reply.code(403).send();
        const code = await db.transaction(async (tx) => {
          const [owner] = await tx
            .select({ id: users.id })
            .from(handles)
            .innerJoin(users, eq(users.id, handles.userId))
            .where(
              and(
                eq(handles.personalActorId, person),
                eq(handles.origin, settings.origin),
                "type" in activity &&
                  activity.type === "Delete" &&
                  peer.type === "Person"
                  ? undefined
                  : eq(handles.enabled, true),
                isNull(users.deactivatedAt),
                isNull(users.deletedAt),
                eq(users.suspended, false),
              ),
            )
            .for("share");
          if (!owner) return 404;
          if (
            "type" in activity &&
            activity.type === "Accept" &&
            (await pauseStatus(tx, null)).paused
          )
            return 403;
          await tx.execute(
            sql`select pg_advisory_xact_lock_shared(hashtext('federation_blocks'))`,
          );
          if (await peerBlocked(tx, null, actor)) return 403;
          if (
            "type" in activity &&
            activity.type === "Delete" &&
            peer.type === "Person"
          )
            return deleteAnswer(
              tx,
              owner.id,
              actor,
              typeof activity.object === "string"
                ? activity.object
                : activity.object.id,
            );
          if ("answer" in activity)
            return peer.type === "Person"
              ? receiveAnswer(
                  tx,
                  owner.id,
                  settings.origin + path,
                  activity.answer,
                )
              : 403;
          if (
            activity.type === "Create" ||
            activity.type === "Update" ||
            activity.type === "Delete"
          )
            return peer.type === "Group"
              ? receiveStory(tx, owner.id, activity)
              : 403;
          const { type, object } = activity;
          const local = settings.origin + path;
          const follow = typeof object === "string" ? object : object.id;
          const prefix = `${local}/follows/`;
          const cycle = idSchema.safeParse(follow.slice(prefix.length));
          if (
            !follow.startsWith(prefix) ||
            !cycle.success ||
            (typeof object !== "string" &&
              (object.actor !== local || object.object !== actor))
          )
            return 400;
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${actor}),hashtext(${id}))`,
          );
          const [duplicate] = await tx
            .select({ id: follows.id })
            .from(follows)
            .where(
              and(eq(follows.actor, actor), eq(follows.acknowledgement, id)),
            );
          if (!duplicate)
            await tx
              .update(follows)
              .set({
                acknowledgement: id,
                status: type === "Accept" ? "accepted" : "rejected",
                delivery: "sent",
                changedAt: new Date(),
              })
              .where(
                and(
                  eq(follows.userId, owner.id),
                  eq(follows.actor, actor),
                  eq(follows.id, cycle.data),
                  eq(follows.current, true),
                  eq(follows.status, "pending"),
                ),
              );
          return 202;
        });
        return reply.code(code).send();
      },
    );
  });
}
