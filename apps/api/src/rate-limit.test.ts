import { expect, test } from "vitest";
import { createApp } from "./app.js";
import { rateLimitAddress } from "./rate-limit.js";

const nginx = "172.20.0.4";
const gateway = "172.20.0.1";
const options = {
  databaseUrl: "postgres://localhost/unused",
  webOrigin: "https://werkli.example.org",
  cookieSecure: true,
  repositoryEncryptionKey: Buffer.alloc(32).toString("base64"),
  logger: false,
};

test.each([
  "true",
  "172.20.0.0/16",
  `${nginx},`,
  `${nginx},${gateway},${gateway}`,
])("rejects invalid rate limit peers %s", (peers) => {
  expect(() => rateLimitAddress(peers)).toThrow("WERKLI_RATE_LIMIT_PROXIES");
});

test.each([
  ["configured chain", `${nginx},${gateway}`, nginx, gateway, 400],
  ["default", undefined, nginx, gateway, 429],
  ["unexpected API peer", `${nginx},${gateway}`, "172.20.0.5", gateway, 429],
  ["unexpected web peer", `${nginx},${gateway}`, nginx, "172.20.0.5", 429],
  ["extra address", `${nginx},${gateway}`, nginx, `192.0.2.1, ${gateway}`, 429],
] as const)(
  "signup limit with %s",
  async (_, rateLimitProxies, remoteAddress, peer, expected) => {
    const app = await createApp({ ...options, rateLimitProxies });
    try {
      async function request(client: string) {
        const response = await app.inject({
          method: "POST",
          url: "/api/auth/signup/request",
          remoteAddress,
          headers: { "x-forwarded-for": `${client}, ${peer}` },
          payload: {},
        });
        return response.statusCode;
      }
      for (let i = 0; i < 10; i++) expect(await request("192.0.2.2")).toBe(400);
      expect(await request("192.0.2.2")).toBe(429);
      expect(await request("2001:db8::1")).toBe(expected);
      if (expected === 400) {
        for (let i = 2; i <= 10; i++)
          expect(await request(`2001:db8::${i}`)).toBe(400);
        expect(await request("2001:db8::11")).toBe(429);
        for (let i = 0; i < 10; i++)
          expect(await request(`bad-${i}`)).toBe(400);
        expect(await request("bad-11")).toBe(429);
      }
    } finally {
      await app.close();
    }
  },
);
