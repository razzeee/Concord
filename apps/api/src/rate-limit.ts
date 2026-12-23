import { isIP } from "node:net";
import type { FastifyRequest } from "fastify";

function validAddress(ip: string) {
  return !ip.includes("%") && isIP(ip) !== 0;
}

export function rateLimitAddress(proxies: string | undefined) {
  const peers = proxies?.split(",").map((ip) => ip.trim());
  if (proxies && (peers?.length !== 2 || !peers.every(validAddress))) {
    throw new Error(
      "WERKLI_RATE_LIMIT_PROXIES requires the web and ingress IP addresses",
    );
  }
  return (request: FastifyRequest) => {
    if (!proxies || request.ip !== peers?.[0]) return request.ip;
    const forwarded = request.headers["x-forwarded-for"];
    if (typeof forwarded !== "string") return request.ip;
    const chain = forwarded.split(",").map((ip) => ip.trim());
    const [client, ingress] = chain;
    return chain.length === 2 &&
      ingress === peers[1] &&
      client &&
      validAddress(client)
      ? client
      : request.ip;
  };
}
