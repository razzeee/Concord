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
let theme = "light";
const page = await browser.newPage({
  colorScheme: theme,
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
const inspect = async () =>
  (await page.locator("body").ariaSnapshot({ mode: "ai" })).slice(0, 65536);
async function frame(error) {
  assert.ok(allowed(page.url()));
  const title = (await page.title()).slice(0, 256);
  const body = await page.locator("body").elementHandle();
  const snapshot = await inspect();
  const snapshotId = crypto.randomUUID();
  const screenshot = (await page.screenshot()).toString("base64");
  process.stdout.write(
    JSON.stringify({
      title,
      screenshot,
      snapshot,
      snapshotId,
      error,
      viewport: page.viewportSize(),
      theme,
    }) + "\n",
  );
  return { body, snapshotId, snapshot };
}
async function act(step, current) {
  if (step.action === "appearance") {
    await page.setViewportSize(step.viewport);
    await page.emulateMedia({ colorScheme: step.theme });
    theme = step.theme;
  } else if (step.action === "reload") {
    assert.ok((await page.reload())?.ok());
  } else if (step.action === "wait") {
    try {
      await page
        .getByRole(step.role, { name: step.name, exact: true })
        .waitFor({ state: "visible" });
    } catch (error) {
      return error instanceof playwright.errors.TimeoutError
        ? "timeout"
        : "unavailable";
    }
  } else {
    const marker = `[ref=${step.ref}]`;
    if (
      current.snapshotId !== step.snapshotId ||
      !current.snapshot.includes(marker) ||
      !(await inspect()).includes(marker)
    )
      return "stale";
    const element = await current.body
      .$(`aria-ref=${step.ref}`)
      .catch(() => null);
    if (!element) return "stale";
    try {
      if (step.action === "click") await element.click();
      else if (step.action === "type") await element.fill(step.value);
      else if (step.action === "select")
        await element.selectOption({ label: step.value });
      else return "unavailable";
    } catch {
      return (await element.isVisible().catch(() => false))
        ? "unavailable"
        : "stale";
    } finally {
      await element.dispose();
    }
  }
}
let current = await frame();
for await (const line of createInterface({ input: process.stdin })) {
  const error = await act(JSON.parse(line), current);
  await current.body.dispose();
  current = await frame(error);
}
stop();
