import { createHash, createPublicKey } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { importJwk, verifyRequest } from "@fedify/fedify";
import { CryptographicKey } from "@fedify/fedify/vocab";
import {
  fetchPinnedExternalUrl,
  type SafeExternalUrlOptions,
} from "@werkli/git";
import { z } from "zod";
import { blockTarget } from "./federation-blocks.js";

const actorDocument = z.object({
  id: z.string(),
  inbox: z.string().optional(),
  type: z.enum(["Person", "Service", "Group", "Organization", "Application"]),
  publicKey: z.object({
    id: z.string(),
    owner: z.string(),
    publicKeyPem: z.string().max(4096),
  }),
});

async function loadKey(id: URL, lookup: SafeExternalUrlOptions["lookup"]) {
  const owner = new URL(id);
  owner.hash = "";
  if (!id.hash || blockTarget("actor", owner.href) !== owner.href) return null;
  const response = await fetchPinnedExternalUrl(
    owner.href,
    {
      headers: { accept: "application/activity+json" },
      signal: AbortSignal.timeout(5000),
    },
    lookup ? { lookup } : {},
  );
  if (!response.body) return null;
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(128 * 1024);
  let length = 0;
  try {
    if (!response.ok || response.redirected) return null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) return null;
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    await reader.cancel();
  }
  const actor = actorDocument.parse(
    JSON.parse(bytes.toString("utf8", 0, length)),
  );
  if (
    actor.id !== owner.href ||
    actor.publicKey.owner !== actor.id ||
    actor.publicKey.id !== id.href
  )
    return null;
  const key = createPublicKey(actor.publicKey.publicKeyPem);
  if (
    key.asymmetricKeyType !== "rsa" ||
    (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    return null;
  const publicKey = await importJwk(
    { ...key.export({ format: "jwk" }), alg: "RS256" },
    "public",
  );
  return {
    key: new CryptographicKey({ id, owner, publicKey }),
    inbox: actor.inbox,
    type: actor.type,
  };
}

export async function verifyPeer(
  origin: string,
  path: string,
  headers: IncomingHttpHeaders,
  lookup: SafeExternalUrlOptions["lookup"],
  blocked: (actor: string) => Promise<boolean>,
  body?: Buffer,
) {
  const { signature, date } = headers;
  if (
    typeof signature !== "string" ||
    signature.length > 4096 ||
    !date ||
    headers.authorization !== undefined ||
    headers["signature-input"] !== undefined ||
    path.includes("?") ||
    !path.startsWith("/api/federation/actors/")
  )
    return null;
  const parts = new Map<string, string>();
  for (const part of signature.split(",")) {
    const match = /^([a-zA-Z]+)="([^"\\]+)"$/.exec(part.trim());
    if (
      !match ||
      !["keyId", "algorithm", "headers", "signature"].includes(match[1]!) ||
      parts.has(match[1]!)
    )
      return null;
    parts.set(match[1]!, match[2]!);
  }
  const signed = parts.get("headers")?.split(" ");
  if (
    !signed?.includes("host") ||
    !signed.includes("date") ||
    !signed.includes("(request-target)") ||
    (body &&
      (!signed.includes("digest") ||
        headers.digest !==
          `SHA-256=${createHash("sha256").update(body).digest("base64")}`)) ||
    !parts.has("signature") ||
    !parts.has("keyId") ||
    !Number.isFinite(Date.parse(date)) ||
    Math.abs(Date.now() - Date.parse(date)) > 300000
  )
    return null;
  try {
    const id = new URL(parts.get("keyId")!);
    if (!id.hash || id.protocol !== "https:" || id.origin === origin)
      return null;
    const request = new Request(origin + path, {
      ...(body && { method: "POST", body: new Uint8Array(body) }),
      headers: { signature, date, host: new URL(origin).host },
    });
    for (const name of signed) {
      if (["(request-target)", "host", "date"].includes(name)) continue;
      const value = headers[name];
      if (
        ![
          "accept",
          "user-agent",
          ...(body ? ["content-type", "digest"] : []),
        ].includes(name) ||
        typeof value !== "string"
      )
        return null;
      request.headers.set(name, value);
    }
    const owner = id.href.split("#")[0]!;
    if (await blocked(owner)) return null;
    const peer = await loadKey(id, lookup);
    if (!peer) return null;
    const deny = async () => {
      throw new Error("Unexpected document");
    };
    const verified = await verifyRequest(request, {
      timeWindow: { minutes: 5 },
      maxSignatures: 1,
      keyCache: {
        get: async (keyId) => (keyId.href === id.href ? peer.key : null),
        set: deny,
      },
      contextLoader: deny,
      documentLoader: deny,
    });
    return verified?.ownerId?.href === owner
      ? { owner, inbox: peer.inbox, type: peer.type }
      : null;
  } catch {
    return null;
  }
}
