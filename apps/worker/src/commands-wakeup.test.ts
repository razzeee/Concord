import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { createHttpWorkbenchCommandNotifier } from "./commands.js";

test("the command notifier authenticates its POST and reports rejected credentials", async () => {
  const token = "t".repeat(40);
  const commandId = randomUUID();
  let receivedMethod = "";
  let receivedUrl = "";
  let receivedAuth = "";

  const server = createServer((req, res) => {
    receivedMethod = req.method ?? "";
    receivedUrl = req.url ?? "";
    receivedAuth = req.headers.authorization ?? "";
    if (receivedAuth === `Bearer ${token}`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          notified: true,
          delivered: true,
          status: "delivered",
        }),
      );
    } else res.writeHead(403).end();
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
    const unauthorized = createHttpWorkbenchCommandNotifier(
      `http://127.0.0.1:${port}`,
      "wrong-token",
    );
    await expect(unauthorized(commandId)).rejects.toThrow(
      /API Workbench command notify failed \(403\)/,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
