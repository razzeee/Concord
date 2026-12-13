import { createHmac, timingSafeEqual } from "node:crypto";
import { isUtf8 } from "node:buffer";
import type { FastifyRequest } from "fastify";
import { redactWorkbenchCredentials } from "./workbench-text.js";

export function signingKey(
  encryptionKey: string,
  workspaceId: string,
  id: string,
  salt: string,
) {
  return createHmac("sha256", encryptionKey)
    .update(`schedule-webhook:${workspaceId}:${id}:${salt}`)
    .digest("hex");
}

export function signedSample(request: FastifyRequest, key: string) {
  const timestamp = request.headers["x-concord-timestamp"];
  const delivery = request.headers["x-concord-delivery"];
  const signature = request.headers["x-concord-signature"];
  if (
    !request.rawBody ||
    !isUtf8(request.rawBody) ||
    typeof timestamp !== "string" ||
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300 ||
    typeof delivery !== "string" ||
    !/^[\w-]{1,128}$/.test(delivery) ||
    typeof signature !== "string" ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    return false;
  const expected = createHmac("sha256", key)
    .update(`${timestamp}.${delivery}.`)
    .update(request.rawBody)
    .digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

const excluded =
  /password|passwd|passphrase|pwd|secret|token|key|cookie|auth|session|credential|prompt|profile|repo|tool|model|branch|instruction|capabilit|restriction|constructor|prototype/i;
export function webhookPreview(body: unknown, fields: string[]) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const entries = Object.entries(body);
  if (
    entries.length > 32 ||
    entries.some(([name]) => !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name))
  )
    return;
  const input: Record<string, string | number | boolean> = {};
  const sample = Object.fromEntries(
    entries.map(([name, value]) => {
      if (fields.includes(name) && !excluded.test(name)) {
        if (typeof value === "string")
          input[name] = redactWorkbenchCredentials(value, "log").slice(0, 256);
        if (
          typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value))
        )
          input[name] = value;
      }
      return [name, Object.hasOwn(input, name) ? input[name] : "[REDACTED]"];
    }),
  );
  return {
    receivedAt: new Date().toISOString(),
    sample: JSON.stringify(sample, null, 2),
    input: JSON.stringify(input, null, 2),
  };
}
