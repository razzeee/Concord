import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { hasUnsafeUrlChar } from "@werkli/contracts";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";

export type ImportSecurityErrorCode =
  "invalid_source_url" | "blocked_source_host";

export class ImportSecurityError extends Error {
  readonly code: ImportSecurityErrorCode;
  constructor(code: ImportSecurityErrorCode, message: string) {
    super(message);
    this.name = "ImportSecurityError";
    this.code = code;
  }
}

export interface AllowedPrivateHosts {
  hostnames: Set<string>;
  ipv4Cidrs: Array<[ipaddr.IPv4, number]>;
  ipv6Ips: Set<string>;
}

export interface ExternalUrlOptions {
  allowQuery?: boolean;
  allowHttp?: boolean;
  allowInsecureHttpForTests?: boolean;
}

export interface SafeExternalUrlOptions extends ExternalUrlOptions {
  allowedPrivateHosts?: AllowedPrivateHosts;
  allowLoopbackForTests?: boolean;
  allowLocalModelEndpoint?: boolean;
  lookup?: (
    hostname: string,
  ) => Promise<Array<{ address: string; family: number }>>;
}

const UNCONDITIONALLY_BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "forgejo",
  "api",
  "postgres",
  "runner",
  "worker",
  "web",
  "nginx",
  "redis",
  "valkey",
  "penpot-backend",
  "penpot-frontend",
  "penpot-exporter",
  "penpot-postgres",
  "penpot-valkey",
  "metadata.google.internal",
  "metadata",
]);

const importNetworks = {
  always_blocked: [
    "0.0.0.0/8",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "224.0.0.0/4",
    "240.0.0.0/4",
    "::/128",
    "::1/128",
    "fe80::/10",
    "ff00::/8",
  ].map(ipaddr.parseCIDR),
  private: [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "100.64.0.0/10",
    "fc00::/7",
  ].map(ipaddr.parseCIDR),
};

function parseAddress(raw: string) {
  const address = raw.trim().replace(/^\[|\]$/g, "");
  if (!isIP(address)) return null;
  return ipaddr.process(address.split("%", 1)[0]!);
}

export function parseAllowedPrivateHosts(
  raw: string | undefined,
): AllowedPrivateHosts {
  const hostnames = new Set<string>();
  const ipv4Cidrs: AllowedPrivateHosts["ipv4Cidrs"] = [];
  const ipv6Ips = new Set<string>();
  if (!raw) return { hostnames, ipv4Cidrs, ipv6Ips };

  for (const entry of raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)) {
    const cidrMatch = /^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/.exec(entry);
    if (cidrMatch?.[1]) {
      const base = cidrMatch[1].split(".").map(Number).join(".");
      const prefix = Number(cidrMatch[2] ?? 32);
      if (isIP(base) === 4 && prefix <= 32) {
        ipv4Cidrs.push([ipaddr.IPv4.parse(base), prefix]);
      }
      continue;
    }
    const address = parseAddress(entry);
    if (address instanceof ipaddr.IPv4) {
      ipv4Cidrs.push([address, 32]);
      continue;
    }
    if (address) {
      ipv6Ips.add(address.toString());
      continue;
    }
    hostnames.add(entry.replace(/\.$/, ""));
  }
  return { hostnames, ipv4Cidrs, ipv6Ips };
}

function isPrivateIpAllowlisted(
  hostname: string,
  ip: ipaddr.IPv4 | ipaddr.IPv6,
  allowlist: AllowedPrivateHosts | undefined,
): boolean {
  if (!allowlist) return false;
  const cleanHost = hostname.toLowerCase().replace(/\.$/, "");
  if (allowlist.hostnames.has(cleanHost)) return true;
  return ip instanceof ipaddr.IPv4
    ? allowlist.ipv4Cidrs.some((cidr) => ip.match(cidr))
    : allowlist.ipv6Ips.has(ip.toString());
}

export function validateExternalImportUrl(
  rawUrl: string,
  options: ExternalUrlOptions = {},
): URL {
  if (!rawUrl || hasUnsafeUrlChar(rawUrl)) {
    throw new ImportSecurityError(
      "invalid_source_url",
      "Source URL must not contain whitespace, backslashes, or control characters",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ImportSecurityError(
      "invalid_source_url",
      "Source URL is not a valid URL",
    );
  }
  const allowedProtocol =
    options.allowHttp || options.allowInsecureHttpForTests
      ? parsed.protocol === "https:" || parsed.protocol === "http:"
      : parsed.protocol === "https:";
  if (!allowedProtocol) {
    throw new ImportSecurityError(
      "invalid_source_url",
      "Source URL must use https://",
    );
  }
  if (parsed.username || parsed.password) {
    throw new ImportSecurityError(
      "invalid_source_url",
      "Source URL must not contain embedded credentials",
    );
  }
  if (parsed.hash) {
    throw new ImportSecurityError(
      "invalid_source_url",
      "Source URL must not contain a fragment",
    );
  }
  if (!options.allowQuery && parsed.search) {
    throw new ImportSecurityError(
      "invalid_source_url",
      "Source URL must not contain a query string",
    );
  }
  if (!parsed.hostname) {
    throw new ImportSecurityError(
      "invalid_source_url",
      "Source URL must include a hostname",
    );
  }
  return parsed;
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  options: SafeExternalUrlOptions = {},
  signal?: AbortSignal,
): Promise<URL> {
  return (await resolveBeforeAbort(rawUrl, options, signal)).url;
}

async function resolveSafeExternalUrl(
  rawUrl: string,
  options: SafeExternalUrlOptions,
) {
  const url = validateExternalImportUrl(rawUrl, options);
  const hostname = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

  const localModelHost =
    (options.allowLocalModelEndpoint || options.allowLoopbackForTests) &&
    (hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1");
  if (
    !localModelHost &&
    (UNCONDITIONALLY_BLOCKED_HOSTNAMES.has(hostname) ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".local"))
  ) {
    throw new ImportSecurityError(
      "blocked_source_host",
      "Source host is not permitted",
    );
  }

  const hostIpFamily = isIP(hostname);
  if (
    hostIpFamily === 0 &&
    !hostname.includes(".") &&
    !localModelHost &&
    !options.allowedPrivateHosts?.hostnames.has(hostname)
  ) {
    throw new ImportSecurityError(
      "blocked_source_host",
      "Single-label internal hostnames are not permitted",
    );
  }

  let addresses: Array<{ address: string; family: number }>;
  if (hostIpFamily !== 0) {
    addresses = [{ address: hostname, family: hostIpFamily }];
  } else {
    const lookupFn =
      options.lookup ??
      ((host: string) => dnsLookup(host, { all: true, verbatim: true }));
    try {
      addresses = await lookupFn(hostname);
    } catch {
      throw new ImportSecurityError(
        "blocked_source_host",
        "Source hostname could not be resolved",
      );
    }
    if (!addresses.length) {
      throw new ImportSecurityError(
        "blocked_source_host",
        "Source hostname resolved to no addresses",
      );
    }
  }

  for (const { address: addr } of addresses) {
    const address = parseAddress(addr);
    if (localModelHost) {
      if (addr === "127.0.0.1" || address?.toString() === "::1") continue;
      throw new ImportSecurityError(
        "blocked_source_host",
        "Local model hostname resolved outside loopback",
      );
    }
    const classification =
      address && ipaddr.subnetMatch(address, importNetworks, "public");
    if (!address || classification === "always_blocked") {
      throw new ImportSecurityError(
        "blocked_source_host",
        "Source host resolves to a blocked network address",
      );
    }
    if (
      classification === "private" &&
      !isPrivateIpAllowlisted(hostname, address, options.allowedPrivateHosts)
    ) {
      throw new ImportSecurityError(
        "blocked_source_host",
        "Source host resolves to a private network address",
      );
    }
  }

  return { url, addresses };
}

export function getEnvAllowedPrivateHosts(): AllowedPrivateHosts {
  return parseAllowedPrivateHosts(
    process.env.WERKLI_IMPORT_ALLOWED_PRIVATE_HOSTS,
  );
}

interface ExternalFetchOptions extends SafeExternalUrlOptions {
  fetchImpl?: typeof fetch;
}

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

export class ExternalResponseTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`External response exceeded ${maxBytes} byte limit`);
  }
}

async function resolveBeforeAbort(
  rawUrl: string,
  options: SafeExternalUrlOptions,
  signal: AbortSignal | null | undefined,
) {
  signal?.throwIfAborted();
  const validation = resolveSafeExternalUrl(rawUrl, options);
  if (!signal) return validation;
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([validation, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function fetchPinnedExternalUrl(
  rawUrl: string,
  init: Omit<RequestInit, "redirect">,
  options: ExternalFetchOptions,
  redirect: "error" | "manual" = "error",
): Promise<Response> {
  const { url, addresses } = await resolveBeforeAbort(
    rawUrl,
    options,
    init.signal,
  );
  init.signal?.throwIfAborted();
  // Use the validated DNS answers for the socket while retaining the URL's
  // hostname for HTTP and TLS. IP literals don't invoke lookup.
  const dispatcher = new Agent({
    connect: {
      lookup(_hostname, lookupOptions, callback) {
        const matching = addresses.filter(
          ({ family }) =>
            !lookupOptions.family || family === lookupOptions.family,
        );
        if (!matching[0]) {
          callback(new Error("No validated addresses for source host"), "", 0);
        } else if (lookupOptions.all) {
          callback(null, matching);
        } else {
          callback(null, matching[0].address, matching[0].family);
        }
      },
    },
  });
  try {
    const request = { ...init, redirect, dispatcher };
    return await (options.fetchImpl ?? fetch)(url.href, request);
  } finally {
    void dispatcher.close().catch(() => {});
  }
}

export async function fetchSafeExternalUrl(
  rawUrl: string,
  init: Pick<RequestInit, "headers" | "signal">,
  options: ExternalFetchOptions = {},
): Promise<Response> {
  const maxRedirects = 5;
  let current = rawUrl;
  let headers = new Headers(init.headers);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    init.signal?.throwIfAborted();
    const response = await fetchPinnedExternalUrl(
      current,
      { ...init, headers },
      options,
      "manual",
    );

    if (!REDIRECT_STATUS_CODES.has(response.status)) {
      return response;
    }

    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => {});

    if (!location) {
      throw new ImportSecurityError(
        "invalid_source_url",
        "Redirect response is missing a Location header",
      );
    }
    if (hop === maxRedirects) {
      throw new ImportSecurityError(
        "invalid_source_url",
        "Too many redirects while fetching external URL",
      );
    }

    const currentUrl = new URL(current);
    let nextUrl: URL;
    try {
      if (hasUnsafeUrlChar(location)) throw new Error("Invalid Location");
      nextUrl = new URL(location, currentUrl);
    } catch {
      throw new ImportSecurityError(
        "invalid_source_url",
        "Redirect target is not a valid URL",
      );
    }

    if (currentUrl.protocol === "https:" && nextUrl.protocol === "http:") {
      throw new ImportSecurityError(
        "invalid_source_url",
        "HTTPS-to-HTTP redirect downgrade is not permitted",
      );
    }

    if (nextUrl.origin !== currentUrl.origin) {
      const accept = headers.get("accept");
      headers = new Headers(accept === null ? undefined : { accept });
    }
    current = nextUrl.href;
  }

  throw new ImportSecurityError(
    "invalid_source_url",
    "Too many redirects while fetching external URL",
  );
}

/**
 * Reads a Response body as UTF-8 text while enforcing a strict byte ceiling so
 * oversized external responses cannot exhaust server memory.
 */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new ExternalResponseTooLargeError(maxBytes);
    }
  }

  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ExternalResponseTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return new TextDecoder().decode(Buffer.concat(chunks, totalBytes));
}
