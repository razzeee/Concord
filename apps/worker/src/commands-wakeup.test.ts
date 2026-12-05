import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { createHttpWorkbenchCommandNotifier } from "./commands.js";

test("createHttpWorkbenchCommandNotifier posts with bearer auth to internal endpoint", async () => {
  const token = "t".repeat(40);
  const commandId = randomUUID();
  let receivedMethod = "";
  let receivedUrl = "";
  let receivedAuth = "";

  const server = createServer((req, res) => {
    receivedMethod = req.method ?? "";
    receivedUrl = req.url ?? "";
    receivedAuth = req.headers.authorization ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ notified: true, delivered: true, status: "delivered" }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  try {
    const notify = createHttpWorkbenchCommandNotifier(
      `http://127.0.0.1:${port}/`,
      token,
    );
    await notify(commandId);
    expect(receivedMethod).toBe("POST");
    expect(receivedUrl).toBe(
      `/api/internal/workbench/commands/${commandId}/notify`,
    );
    expect(receivedAuth).toBe(`Bearer ${token}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("createHttpWorkbenchCommandNotifier throws on non-2xx response", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ notified: false, delivered: false }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  try {
    const notify = createHttpWorkbenchCommandNotifier(
      `http://127.0.0.1:${port}`,
      "t".repeat(40),
    );
    await expect(notify(randomUUID())).rejects.toThrow(
      /API Workbench command notify failed \(403\)/,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
