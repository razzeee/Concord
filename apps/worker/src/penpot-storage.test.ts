import { createServer } from "node:http";
import { once } from "node:events";
import { expect, test } from "vitest";
import { createPenpotDocumentStorage } from "./penpot-storage.js";

test("missing Penpot storage configuration does not prevent unrelated worker startup", async () => {
  const storage = await createPenpotDocumentStorage({});
  await expect(storage.put("penpot/test.json", "{}")).rejects.toThrow("Penpot object storage is not configured");
});

test("a stalled storage endpoint is contacted only by a job and fails within a bounded attempt", async () => {
  let requests = 0;
  const server = createServer((_request, _reply) => { requests++; });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server address");
  try {
    const storage = await createPenpotDocumentStorage({
      S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
      S3_BUCKET: "test-snapshots",
      S3_ACCESS_KEY_ID: "test-access-key",
      S3_SECRET_ACCESS_KEY: "test-secret-key",
    });
    expect(requests).toBe(0);
    const startedAt = Date.now();
    await expect(storage.put("penpot/test.json", "{}")).rejects.toThrow("Penpot snapshot document could not be stored");
    expect(Date.now() - startedAt).toBeLessThan(35_000);
    expect(requests).toBeGreaterThan(0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 40_000);
