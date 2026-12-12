import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { loadBrowserRuntime } from "/opt/concord/browser-qa/node_modules/specpi-browser-qa/src/core.mjs";

const server = spawn(
  process.execPath,
  [
    "--permission",
    "--allow-fs-read=/workspace",
    ...(process.allowedNodeEnvironmentFlags.has("--allow-net")
      ? ["--allow-net"]
      : []),
    "--input-type=module",
    "-e",
    `import { startDraftPreview } from "/workspace/draft-preview.mjs";
   const server = await startDraftPreview("persistent", {
     id: crypto.randomUUID(), name: "Disposable contributor", email: "contributor@preview.invalid"
   });
   process.send(server.address().port);`,
  ],
  { cwd: "/workspace", env: {}, stdio: ["ignore", "ignore", "ignore", "ipc"] },
);
const stop = () => process.exit(1);
server.once("exit", stop);
const [port] = await once(server, "message");
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
const origin = `http://127.0.0.1:${port}`;
const { playwright } = await loadBrowserRuntime();
const browser = await playwright.chromium.launch();
assert.equal(browser.version(), "151.0.7922.34");
browser.once("disconnected", stop);
const page = await browser.newPage({
  serviceWorkers: "block",
  acceptDownloads: false,
});
const context = page.context();
page.setDefaultTimeout(5000);
context.on("page", stop);
page.once("close", stop);
page.once("crash", stop);
const allowed = (url) => new URL(url).origin === origin;
page.on("framenavigated", (frame) => {
  if (!allowed(frame.url())) stop();
});
await context.routeWebSocket("**/*", (socket) => socket.close());
await context.route("**/*", async (route) => {
  const request = route.request();
  if (!allowed(request.url())) {
    if (request.isNavigationRequest()) stop();
    return route.abort();
  }
  const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
  try {
    if (response.status() >= 300 && response.status() < 400)
      return await route.abort();
    await route.fulfill({ response });
  } finally {
    await response.dispose();
  }
});
assert.ok((await page.goto(origin))?.ok());
async function frame() {
  assert.ok(allowed(page.url()));
  const title = (await page.title()).slice(0, 256);
  const screenshot = (await page.screenshot()).toString("base64");
  process.stdout.write(JSON.stringify({ title, screenshot }) + "\n");
}
await frame();
for await (const line of createInterface({ input: process.stdin })) {
  assert.equal(JSON.parse(line).action, "reload");
  assert.ok((await page.reload())?.ok());
  await frame();
}
stop();
