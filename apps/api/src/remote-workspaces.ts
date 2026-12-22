import {
  assertSafeExternalUrl,
  fetchPinnedExternalUrl,
  readBoundedText,
} from "@werkli/git";
import { remoteWorkspaceSchema } from "@werkli/contracts";
import { z } from "zod";
import { blockTarget, peerBlocked } from "./federation-blocks.js";
import type { federationSettings } from "./federation.js";

const group = z.object({
  type: z.literal("Group"),
  id: z.string(),
  inbox: z.string(),
  name: z.string(),
  preferredUsername: z.string().regex(/^[a-z0-9_]{1,30}$/),
});
const discovery = z.object({
  subject: z.string(),
  links: z.array(
    z.object({
      rel: z.string(),
      type: z.string().optional(),
      href: z.string().optional(),
    }),
  ),
});

export async function resolveWorkspace(
  db: Parameters<typeof peerBlocked>[0],
  settings: ReturnType<typeof federationSettings>,
  address: string,
) {
  const options = settings.lookup ? { lookup: settings.lookup } : {};
  const signal = AbortSignal.timeout(5000);
  const invalid = new Error("Unverified workspace");
  async function check(url: string) {
    if (
      blockTarget("actor", url) !== url ||
      new URL(url).origin === settings.origin ||
      (await peerBlocked(db, null, url))
    )
      throw invalid;
  }
  async function read(url: string, accept: string) {
    const response = await fetchPinnedExternalUrl(
      url,
      { headers: { accept }, signal },
      { ...options, allowQuery: accept === "application/jrd+json" },
    );
    if (!response.ok || response.redirected) {
      await response.body?.cancel();
      throw invalid;
    }
    return JSON.parse(await readBoundedText(response, 128 * 1024));
  }
  async function webfinger(username: string, domain: string) {
    const origin = `https://${domain}`;
    await check(`${origin}/`);
    const resource = `acct:${username}@${domain}`;
    const result = discovery.parse(
      await read(
        `${origin}/.well-known/webfinger?${new URLSearchParams({ resource })}`,
        "application/jrd+json",
      ),
    );
    const self = result.links.filter(
      (link) =>
        link.rel === "self" && link.type === "application/activity+json",
    );
    const href = self[0]?.href;
    if (
      result.subject !== resource ||
      self.length !== 1 ||
      !href ||
      new URL(href).origin !== origin
    )
      throw invalid;
    return href;
  }
  const match = /^@?([a-z0-9_]{1,30})@([^@]+)$/.exec(address);
  const domain = match && blockTarget("domain", match[2]!);
  const actor = domain && match ? await webfinger(match[1]!, domain) : address;
  await check(actor);
  const { id, inbox, name, preferredUsername } = group.parse(
    await read(actor, "application/activity+json"),
  );
  const { hostname, origin } = new URL(actor);
  if (
    id !== actor ||
    new URL(inbox).origin !== origin ||
    (match
      ? preferredUsername !== match[1]
      : (await webfinger(preferredUsername, hostname)) !== actor)
  )
    throw invalid;
  await check(inbox);
  await assertSafeExternalUrl(inbox, options, signal);
  await check(actor);
  signal.throwIfAborted();
  return remoteWorkspaceSchema.parse({
    actor,
    inbox,
    name: name.trim(),
    handle: `@${preferredUsername}@${hostname}`,
  });
}
