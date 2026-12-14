import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { commandCapabilitiesSchema } from "@concord/contracts";

function internalToken(encryptionKey: string, purpose: string) {
  const key = Buffer.from(encryptionKey, "base64");
  if (key.length !== 32)
    throw new Error(
      "REPOSITORY_ENCRYPTION_KEY must be a base64-encoded 32-byte key",
    );
  return createHmac("sha256", key).update(purpose).digest("hex");
}

export function workbenchNotificationToken(encryptionKey: string) {
  return internalToken(encryptionKey, "concord:workbench-command-notify:v1");
}

export function scheduleDispatchToken(encryptionKey: string) {
  return internalToken(encryptionKey, "concord:schedule-dispatch:v1");
}

export async function readRunnerCapabilities(
  url: string,
  token: string,
  timeoutMs: number,
) {
  const response = await fetch(new URL("/capabilities", url), {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) return null;
  return {
    runnerKind: "instance" as const,
    ...commandCapabilitiesSchema.parse(await response.json()),
  };
}

type Identity = {
  requestOperationId: string;
  executionOperationId: string;
  policyDecisionId: string;
};
type SignedInput = Identity & { body: string; method: string; route: string };
export type CommandSigningKey = { keyId: string; key: string };
export const commandBodyDigest = (body: string) =>
  createHash("sha256").update(body).digest("hex");

export function commandSigningKeys(
  current?: CommandSigningKey,
  additionalJson?: string,
): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = additionalJson ? JSON.parse(additionalJson) : {};
  } catch {
    throw new Error("command_signing_key_invalid");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("command_signing_key_invalid");
  const keys: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  for (const [id, value] of Object.entries(parsed)) {
    if (
      !/^[a-zA-Z0-9._-]{1,64}$/.test(id) ||
      typeof value !== "string" ||
      Buffer.from(value, "base64").length < 32 ||
      Buffer.from(value, "base64").toString("base64") !== value
    )
      throw new Error("command_signing_key_invalid");
    keys[id] = value;
  }
  if (current) {
    if (
      !/^[a-zA-Z0-9._-]{1,64}$/.test(current.keyId) ||
      Buffer.from(current.key, "base64").length < 32 ||
      Buffer.from(current.key, "base64").toString("base64") !== current.key ||
      (keys[current.keyId] && keys[current.keyId] !== current.key)
    )
      throw new Error("command_signing_key_invalid");
    keys[current.keyId] = current.key;
  }
  return keys;
}

function signatureDocument(
  input: SignedInput,
  version: string,
  keyId: string,
  timestamp: string,
  nonce: string,
  bodyHash: string,
) {
  const fields = [
    version,
    keyId,
    input.method,
    input.route,
    timestamp,
    nonce,
    bodyHash,
    input.requestOperationId,
    input.executionOperationId,
    input.policyDecisionId,
  ];
  if (fields.some((field) => /[\r\n]/.test(field)))
    throw new Error("command_authentication_failed");
  return fields.join("\n");
}

export function signCommandRequest(
  input: SignedInput,
  key: CommandSigningKey,
  now = Math.floor(Date.now() / 1000),
  nonce: string = randomUUID(),
) {
  if (
    !/^[a-zA-Z0-9._-]{1,64}$/.test(key.keyId) ||
    Buffer.from(key.key, "base64").length < 32
  )
    throw new Error("command_signing_key_invalid");
  const hash = commandBodyDigest(input.body);
  return {
    "x-concord-signature-version": "1",
    "x-concord-key-id": key.keyId,
    "x-concord-timestamp": String(now),
    "x-concord-nonce": nonce,
    "x-concord-body-sha256": hash,
    "x-concord-signature": createHmac("sha256", Buffer.from(key.key, "base64"))
      .update(
        signatureDocument(input, "1", key.keyId, String(now), nonce, hash),
      )
      .digest("hex"),
  };
}

export function verifyCommandSignature(
  input: SignedInput,
  headers: Record<string, string | string[] | undefined>,
  keys: Record<string, string>,
  now = Math.floor(Date.now() / 1000),
) {
  const version = headers["x-concord-signature-version"],
    keyId = headers["x-concord-key-id"],
    timestamp = headers["x-concord-timestamp"],
    nonce = headers["x-concord-nonce"],
    hash = headers["x-concord-body-sha256"],
    signature = headers["x-concord-signature"];
  const deny = () => {
    throw new Error("command_authentication_failed");
  };
  if (
    version !== "1" ||
    typeof keyId !== "string" ||
    !Object.hasOwn(keys, keyId) ||
    typeof timestamp !== "string" ||
    !/^[0-9]{1,12}$/.test(timestamp) ||
    Math.abs(now - Number(timestamp)) > 60 ||
    typeof nonce !== "string" ||
    !/^[0-9a-f-]{36}$/.test(nonce) ||
    typeof hash !== "string" ||
    !/^[0-9a-f]{64}$/.test(hash) ||
    typeof signature !== "string" ||
    !/^[0-9a-f]{64}$/.test(signature)
  )
    return deny();
  const routes = [
    "/commands/executions",
    "/commands/workbench-executions",
    "/commands/workbench-executions/recover",
    ...["cancel", "prepare", "prepare/fail"].map(
      (action) =>
        `/commands/executions/${input.executionOperationId}/${action}`,
    ),
  ];
  if (
    input.method !== "POST" ||
    !routes.includes(input.route) ||
    commandBodyDigest(input.body) !== hash ||
    Buffer.from(keys[keyId]!, "base64").length < 32
  )
    return deny();
  const expected = createHmac("sha256", Buffer.from(keys[keyId]!, "base64"))
    .update(signatureDocument(input, version, keyId, timestamp, nonce, hash))
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return deny();
  return { nonce, bodyDigest: hash, keyId };
}

export function signWorkbenchReceipt(
  key: string,
  dispatchDigest: string,
  receipt: string,
) {
  return createHmac("sha256", Buffer.from(key, "base64"))
    .update(`workbench-receipt-v1\n${dispatchDigest}\n`)
    .update(receipt)
    .digest("hex");
}

export function verifyWorkbenchReceipt(
  key: string,
  dispatchDigest: string,
  receipt: string,
  signature: string | null,
) {
  if (
    !signature ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(
      Buffer.from(signature, "hex"),
      Buffer.from(signWorkbenchReceipt(key, dispatchDigest, receipt), "hex"),
    )
  )
    throw Error("invalid_workbench_receipt");
}
