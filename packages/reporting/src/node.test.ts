import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { expect, test, vi } from "vitest";
import { initReporting, reportException, flushReporting } from "./node.js";

test("sends a sanitized SDK envelope to a configured receiver only", async () => {
  const envelopes: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    envelopes.push(Buffer.concat(chunks).toString());
    res.end("{}");
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    vi.stubEnv("SENTRY_DSN", "");
    await initReporting("api");
    reportException(new Error("disabled"));
    await flushReporting();
    vi.stubEnv("SENTRY_RELEASE", "test-release");
    vi.stubEnv(
      "SENTRY_DSN",
      `http://public@127.0.0.1:${(server.address() as AddressInfo).port}/1`,
    );
    await initReporting("api");
    const requestId = crypto.randomUUID();
    reportException(new TypeError("secret-callback-path"), { requestId });
    await flushReporting();
    expect(envelopes).toHaveLength(1);
    const envelope = envelopes[0]!;
    expect(envelope).not.toContain("secret-callback-path");
    const [, item, event] = envelope
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(item).toMatchObject({ type: "event" });
    expect(event).toMatchObject({
      release: "test-release",
      sdk: { settings: { infer_ip: "never" } },
      tags: { service: "api", requestId },
      exception: {
        values: [
          {
            type: "TypeError",
            stacktrace: {
              frames: expect.arrayContaining([
                expect.objectContaining({
                  filename: "packages/reporting/src/node.test.ts",
                }),
              ]),
            },
          },
        ],
      },
    });
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
});
