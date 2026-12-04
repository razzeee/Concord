import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { hasUnsafeUrlChar } from "@concord/contracts";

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
  ipv4Cidrs: Array<{ base: number; mask: number }>;
  ipv6Ips: Set<string>;
}

export interface ExternalUrlOptions {
  allowQuery?: boolean;
  allowInsecureHttpForTests?: boolean;
}

export interface SafeExternalUrlOptions extends ExternalUrlOptions {
  allowedPrivateHosts?: AllowedPrivateHosts;
  allowLoopbackForTests?: boolean;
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

function parseIpv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function ipv4InCidr(ipNum: number, base: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (base & mask);
}

function normalizeIpv6(ip: string): string {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = clean.indexOf("%");
  return zoneIdx >= 0 ? clean.slice(0, zoneIdx) : clean;
}

function extractMappedIpv4(ip: string): string | null {
  const norm = normalizeIpv6(ip);
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(norm);
  if (dotted?.[1]) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(norm);
  if (hex?.[1] && hex[2]) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

const IPV4_UNSPECIFIED = { base: 0x00000000, prefix: 8 } as const;
const IPV4_LOOPBACK = { base: 0x7f000000, prefix: 8 } as const;
const IPV4_LINK_LOCAL_METADATA = { base: 0xa9fe0000, prefix: 16 } as const;
const IPV4_MULTICAST = { base: 0xe0000000, prefix: 4 } as const;
const IPV4_RESERVED = { base: 0xf0000000, prefix: 4 } as const;

const IPV4_RFC1918_10 = { base: 0x0a000000, prefix: 8 } as const;
const IPV4_RFC1918_172 = { base: 0xac100000, prefix: 12 } as const;
const IPV4_RFC1918_192 = { base: 0xc0a80000, prefix: 16 } as const;
const IPV4_CGNAT = { base: 0x64400000, prefix: 10 } as const;

const IPV4_ALWAYS_BLOCKED_CIDRS = [
  IPV4_UNSPECIFIED,
  IPV4_LOOPBACK,
  IPV4_LINK_LOCAL_METADATA,
  IPV4_MULTICAST,
  IPV4_RESERVED,
] as const;

const IPV4_PRIVATE_CIDRS = [
  IPV4_RFC1918_10,
  IPV4_RFC1918_172,
  IPV4_RFC1918_192,
  IPV4_CGNAT,
] as const;

const IPV6_LINK_LOCAL_PATTERN = /^fe[89ab][0-9a-f]:/;
const IPV6_MULTICAST_PATTERN = /^ff[0-9a-f]{2}:/;
const IPV6_ULA_PATTERN = /^f[cd][0-9a-f]{2}:/;

type IpClassification = "public" | "private" | "always_blocked";

function classifyIp(rawIp: string): IpClassification {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, "");
  const mappedV4 = extractMappedIpv4(trimmed);
  const effective = mappedV4 ?? trimmed;
  const family = isIP(effective);
  if (family === 4) {
    const num = parseIpv4(effective);
    if (num === null) return "always_blocked";
    if (
      IPV4_ALWAYS_BLOCKED_CIDRS.some((c) => ipv4InCidr(num, c.base, c.prefix))
    ) {
      return "always_blocked";
    }
    if (IPV4_PRIVATE_CIDRS.some((c) => ipv4InCidr(num, c.base, c.prefix))) {
      return "private";
    }
    return "public";
  }

  if (family === 6) {
    const norm = normalizeIpv6(effective);
    if (
      norm === "::" ||
      norm === "::1" ||
      IPV6_LINK_LOCAL_PATTERN.test(norm) ||
      IPV6_MULTICAST_PATTERN.test(norm)
    ) {
      return "always_blocked";
    }
    if (IPV6_ULA_PATTERN.test(norm)) {
      return "private";
    }
    return "public";
  }

  return "always_blocked";
}

export function parseAllowedPrivateHosts(
  raw: string | undefined,
): AllowedPrivateHosts {
  const hostnames = new Set<string>();
  const ipv4Cidrs: Array<{ base: number; mask: number }> = [];
  const ipv6Ips = new Set<string>();
  if (!raw) return { hostnames, ipv4Cidrs, ipv6Ips };

  for (const entry of raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)) {
    const cidrMatch = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/(\d{1,2})$/.exec(
      entry,
    );
    if (cidrMatch?.[1] && cidrMatch[2]) {
      const base = parseIpv4(cidrMatch[1]);
      const prefix = Number(cidrMatch[2]);
      if (base !== null && prefix >= 0 && prefix <= 32) {
        const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
        ipv4Cidrs.push({ base: (base & mask) >>> 0, mask });
      }
      continue;
    }
    const v4 = parseIpv4(entry);
    if (v4 !== null) {
      ipv4Cidrs.push({ base: v4, mask: 0xffffffff >>> 0 });
      continue;
    }
    const clean = entry.replace(/^\[|\]$/g, "");
    if (isIP(clean) === 6) {
      ipv6Ips.add(normalizeIpv6(clean));
      continue;
    }
    hostnames.add(entry.replace(/\.$/, ""));
  }
  return { hostnames, ipv4Cidrs, ipv6Ips };
}

function isPrivateIpAllowlisted(
  hostname: string,
  ip: string,
  allowlist: AllowedPrivateHosts | undefined,
): boolean {
  if (!allowlist) return false;
  const cleanHost = hostname.toLowerCase().replace(/\.$/, "");
  if (allowlist.hostnames.has(cleanHost)) return true;
  const mappedV4 = extractMappedIpv4(ip);
  const effective = mappedV4 ?? ip.trim().replace(/^\[|\]$/g, "");
  const v4 = parseIpv4(effective);
  if (v4 !== null) {
    return allowlist.ipv4Cidrs.some(
      ({ base, mask }) => (v4 & mask) >>> 0 === base,
    );
  }
  if (isIP(effective) === 6) {
    return allowlist.ipv6Ips.has(normalizeIpv6(effective));
  }
  return false;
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
  const allowedProtocol = options.allowInsecureHttpForTests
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
): Promise<URL> {
  const parsed = validateExternalImportUrl(rawUrl, options);
  const hostname = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

  if (
    options.allowLoopbackForTests &&
    (hostname === "127.0.0.1" || hostname === "::1" || hostname === "localhost")
  ) {
    return parsed;
  }

  if (
    UNCONDITIONALLY_BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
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
    !options.allowedPrivateHosts?.hostnames.has(hostname)
  ) {
    throw new ImportSecurityError(
      "blocked_source_host",
      "Single-label internal hostnames are not permitted",
    );
  }

  const addresses: string[] = [];
  if (hostIpFamily !== 0) {
    addresses.push(hostname);
  } else {
    const lookupFn =
      options.lookup ??
      ((host: string) => dnsLookup(host, { all: true, verbatim: true }));
    let results: Array<{ address: string; family: number }>;
    try {
      results = await lookupFn(hostname);
    } catch {
      throw new ImportSecurityError(
        "blocked_source_host",
        "Source hostname could not be resolved",
      );
    }
    if (!results.length) {
      throw new ImportSecurityError(
        "blocked_source_host",
        "Source hostname resolved to no addresses",
      );
    }
    for (const r of results) addresses.push(r.address);
  }

  for (const addr of addresses) {
    const classification = classifyIp(addr);
    if (classification === "always_blocked") {
      throw new ImportSecurityError(
        "blocked_source_host",
        "Source host resolves to a blocked network address",
      );
    }
    if (
      classification === "private" &&
      !isPrivateIpAllowlisted(hostname, addr, options.allowedPrivateHosts)
    ) {
      throw new ImportSecurityError(
        "blocked_source_host",
        "Source host resolves to a private network address",
      );
    }
  }

  return parsed;
}

export function getEnvAllowedPrivateHosts(): AllowedPrivateHosts {
  return parseAllowedPrivateHosts(
    process.env.CONCORD_IMPORT_ALLOWED_PRIVATE_HOSTS,
  );
}
