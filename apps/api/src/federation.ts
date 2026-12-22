import {
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
} from "node:crypto";
import { isIP } from "node:net";
import { promisify } from "node:util";
import {
  type createDatabase,
  federationHandles as handles,
  users,
  workspaceAvailable,
  workspaces,
} from "@werkli/database";
import { idSchema } from "@werkli/contracts";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  passphrase,
  storyRecipient,
  workspaceIsPublic,
} from "@werkli/auth/federation";
import { decideWorkspaceAction } from "@werkli/policy";
import type { SafeExternalUrlOptions } from "@werkli/git";
import { verifyPeer } from "./federation-peer.js";
import { registerPersonalInbox } from "./personal-inbox.js";
import { peerBlocked } from "./federation-blocks.js";
import { registerWorkspaceInbox } from "./workspace-inbox.js";

type Database = ReturnType<typeof createDatabase>["db"];

export function federationSettings(
  origin: string,
  config?: {
    enabled: boolean;
    trustedProxy: string | undefined;
    lookup?: SafeExternalUrlOptions["lookup"];
  },
) {
  const url = URL.parse(origin);
  const domain = url?.host ?? null;
  const proxy = config?.trustedProxy;
  return {
    origin,
    lookup: config?.lookup,
    domain,
    operatorEnabled: config?.enabled === true,
    originReady:
      url?.protocol === "https:" &&
      origin === url.origin &&
      url.hostname.includes(".") &&
      !isIP(url.hostname),
    trusted(request: FastifyRequest) {
      return (
        !!proxy &&
        !!isIP(proxy) &&
        request.raw.socket.remoteAddress === proxy &&
        request.headers.host === domain &&
        request.headers["x-forwarded-proto"] === "https"
      );
    },
  };
}

export async function reserveSigningKey(secret: string, identifier: string) {
  const { privateKey } = await promisify(generateKeyPair)("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: {
      format: "pem",
      type: "pkcs8",
      cipher: "aes-256-cbc",
      passphrase: passphrase(secret, identifier),
    },
  });
  return privateKey;
}

export async function registerDiscovery(
  app: FastifyInstance,
  db: Database,
  settings: ReturnType<typeof federationSettings>,
  secret: string,
) {
  const { createFederation, importJwk, MemoryKvStore } =
    await import("@fedify/fedify");
  const { CryptographicKey, Group, Person } =
    await import("@fedify/fedify/vocab");
  const federation = createFederation<void>({
    kv: new MemoryKvStore(),
    origin: settings.origin,
  });
  const actorPath = "/api/federation/actors/{identifier}";
  federation
    .setActorDispatcher(actorPath, async (ctx, rawIdentifier) => {
      const personal = rawIdentifier.startsWith("person-");
      const parsed = idSchema.safeParse(
        personal ? rawIdentifier.slice(7) : rawIdentifier,
      );
      if (!parsed.success) return null;
      const uuid = parsed.data.toLowerCase();
      const identifier = personal ? `person-${uuid}` : uuid;
      const active = and(
        eq(handles.origin, settings.origin),
        eq(handles.enabled, true),
      );
      const [row] = personal
        ? await db
            .select({
              name: users.name,
              enabled: handles.enabled,
              handle: handles.handle,
              encrypted: handles.signingKeyEncrypted,
            })
            .from(handles)
            .innerJoin(users, eq(users.id, handles.userId))
            .where(
              and(
                eq(handles.origin, settings.origin),
                sql`(${handles.enabled} or exists (
                  select from reply_removals where user_id=${users.id} and status='pending'
                ))`,
                eq(handles.personalActorId, uuid),
                isNull(users.deactivatedAt),
              ),
            )
        : await db
            .select({
              name: workspaces.name,
              enabled: handles.enabled,
              handle: handles.handle,
              encrypted: handles.signingKeyEncrypted,
            })
            .from(handles)
            .innerJoin(workspaces, eq(workspaces.id, handles.workspaceId))
            .where(
              and(
                eq(handles.workspaceId, uuid),
                active,
                isNull(workspaces.archivedAt),
                workspaceAvailable(workspaces.id),
              ),
            );
      if (!row) return null;
      const id = ctx.getActorUri(identifier);
      const visible = personal
        ? row.enabled
        : await workspaceIsPublic(db, uuid);
      if (!personal && !visible) {
        if (ctx.url.href !== id.href) return null;
        const pending = await db.execute(sql`
          select 1 from story_deliveries d
          join workspace_follows f on f.id = d.follow_id
          where f.workspace_id = ${uuid} and d.removal = 'pending'
          limit 1
        `);
        if (!pending.rowCount) return null;
      }
      try {
        const key = createPrivateKey({
          key: row.encrypted,
          passphrase: passphrase(secret, identifier),
        });
        const publicKey = await importJwk(
          { ...createPublicKey(key).export({ format: "jwk" }), alg: "RS256" },
          "public",
        );
        const Actor = personal ? Person : Group;
        return new Actor({
          id,
          ...(visible ? { name: row.name, preferredUsername: row.handle } : {}),
          inbox: new URL(`${id}/inbox`),
          publicKey: new CryptographicKey({
            id: new URL("#main-key", id),
            owner: id,
            publicKey,
          }),
        });
      } catch {
        return null;
      }
    })
    .mapHandle(async (_, username) => {
      const [row] = await db
        .select({ id: handles.workspaceId, person: handles.personalActorId })
        .from(handles)
        .where(and(eq(handles.handle, username), eq(handles.enabled, true)));
      return row?.person ? `person-${row.person}` : (row?.id ?? null);
    });
  async function discover(request: FastifyRequest, reply: FastifyReply) {
    reply.header("Cache-Control", "no-store");
    if (!settings.trusted(request)) return reply.code(404).send();
    const response = await federation.fetch(
      new Request(settings.origin + request.url, {
        headers: {
          accept: request.headers.accept ?? "application/activity+json",
        },
      }),
      { contextData: undefined },
    );
    if (!response.ok) return reply.code(response.status).send();
    if (
      request.headers.signature !== undefined ||
      request.headers["signature-input"] !== undefined ||
      request.headers.authorization !== undefined
    ) {
      const { identifier } = request.params as { identifier?: string };
      if (!identifier || request.method !== "GET")
        return reply.code(401).send();
      const workspaceId = identifier.startsWith("person-") ? null : identifier;
      const blocked = (actor: string) => peerBlocked(db, workspaceId, actor);
      const actor = await verifyPeer(
        settings.origin,
        request.url,
        request.headers,
        settings.lookup,
        blocked,
      );
      if (!actor || (await blocked(actor.owner))) return reply.code(403).send();
    }
    return reply
      .type(response.headers.get("content-type")!)
      .send(await response.text());
  }
  await registerPersonalInbox(app, db, settings);
  app.get("/.well-known/webfinger", { schema: { hide: true } }, discover);
  await registerWorkspaceInbox(app, db, settings);
  app.get<{ Params: { workspaceId: string; postId: string } }>(
    "/api/federation/actors/:workspaceId/stories/:postId",
    {
      schema: { hide: true },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const { workspaceId, postId } = request.params;
      if (
        !settings.trusted(request) ||
        !idSchema.safeParse(workspaceId).success ||
        !idSchema.safeParse(postId).success ||
        request.url !==
          `/api/federation/actors/${workspaceId}/stories/${postId}`
      )
        return reply.code(404).send();
      const peer = await verifyPeer(
        settings.origin,
        request.url,
        request.headers,
        settings.lookup,
        (actor) => peerBlocked(db, workspaceId, actor),
      );
      if (!peer) return reply.code(403).send();
      const note = await db.transaction(
        async (tx) =>
          (
            await storyRecipient(
              tx,
              settings.origin,
              settings.origin + request.url,
              { actor: peer.owner },
              decideWorkspaceAction,
            )
          )?.note,
      );
      if (!note) return reply.code(404).send();
      return reply
        .type("application/activity+json")
        .send({ "@context": "https://www.w3.org/ns/activitystreams", ...note });
    },
  );
  app.get(
    "/api/federation/actors/:identifier",
    {
      schema: { hide: true },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    discover,
  );
}
