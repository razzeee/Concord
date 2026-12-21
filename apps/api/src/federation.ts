import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
} from "node:crypto";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { createFederation, importJwk, MemoryKvStore } from "@fedify/fedify";
import { CryptographicKey, Group } from "@fedify/fedify/vocab";
import {
  type createDatabase,
  federationHandles as handles,
  publicStoryRevisions as stories,
  publicStoryVisible,
  publicProjectRevisions as projects,
  workspaceAvailable,
  workspaces,
} from "@werkli/database";
import { idSchema } from "@werkli/contracts";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { visibleProject } from "./public-projects.js";
import type { SafeExternalUrlOptions } from "@werkli/git";
import { verifyPeer } from "./federation-peer.js";
import { peerBlocked } from "./federation-blocks.js";

type Database = ReturnType<typeof createDatabase>["db"];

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

function passphrase(secret: string, workspaceId: string) {
  const key = Buffer.from(secret, "base64");
  if (key.length !== 32) throw new Error("Missing encryption key");
  return createHmac("sha256", key).update(`federation:${workspaceId}`).digest();
}

export async function reserveSigningKey(secret: string, workspaceId: string) {
  const { privateKey } = await promisify(generateKeyPair)("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: {
      format: "pem",
      type: "pkcs8",
      cipher: "aes-256-cbc",
      passphrase: passphrase(secret, workspaceId),
    },
  });
  return privateKey;
}

export function registerDiscovery(
  app: FastifyInstance,
  db: Database,
  settings: ReturnType<typeof federationSettings>,
  secret: string,
) {
  const federation = createFederation<void>({
    kv: new MemoryKvStore(),
    origin: settings.origin,
  });
  const actorPath = "/api/federation/actors/{identifier}";
  federation
    .setActorDispatcher(actorPath, async (ctx, rawIdentifier) => {
      const parsed = idSchema.safeParse(rawIdentifier);
      if (!parsed.success) return null;
      const identifier = parsed.data.toLowerCase();
      const [row] = await db
        .select({
          name: workspaces.name,
          handle: handles.handle,
          encrypted: handles.signingKeyEncrypted,
        })
        .from(handles)
        .innerJoin(workspaces, eq(workspaces.id, handles.workspaceId))
        .where(
          and(
            eq(handles.workspaceId, identifier),
            eq(handles.origin, settings.origin),
            eq(handles.enabled, true),
            isNull(workspaces.archivedAt),
            workspaceAvailable(workspaces.id),
          ),
        );
      if (!row || !(await workspaceIsPublic(db, identifier))) return null;
      const id = ctx.getActorUri(identifier);
      try {
        const key = createPrivateKey({
          key: row.encrypted,
          passphrase: passphrase(secret, identifier),
        });
        const publicKey = await importJwk(
          { ...createPublicKey(key).export({ format: "jwk" }), alg: "RS256" },
          "public",
        );
        return new Group({
          id,
          name: row.name,
          preferredUsername: row.handle,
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
        .select({ id: handles.workspaceId })
        .from(handles)
        .where(eq(handles.handle, username));
      return row?.id ?? null;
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
      const blocked = (actor: string) => peerBlocked(db, identifier, actor);
      const actor = await verifyPeer(
        settings.origin,
        request.url,
        request.headers,
        settings.lookup,
        blocked,
      );
      if (!actor || (await blocked(actor))) return reply.code(403).send();
    }
    return reply
      .type(response.headers.get("content-type")!)
      .send(await response.text());
  }
  app.get("/.well-known/webfinger", { schema: { hide: true } }, discover);
  app.get(
    "/api/federation/actors/:identifier",
    {
      schema: { hide: true },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    discover,
  );
}
