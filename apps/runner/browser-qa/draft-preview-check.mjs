import { mkdtemp, readFile, rm } from "node:fs/promises";
import assert from "node:assert/strict";

const fixture = process.argv[2];
const input = process.argv[4] ? JSON.parse(process.argv[4]) : null;
const viewport = input
  ? { width: input.width, height: input.height }
  : { width: 390, height: 844 };
let browser;
let server;
let outcome = "Blocked";
let observation = "The disposable preview could not start.";
let screenshot = null;
let profileRoot;
try {
  const { startDraftPreview } = await import("/inputs/code/draft-preview.mjs");
  server = await startDraftPreview(fixture);
  observation = "The pinned browser QA runtime is unavailable.";
  process.env.PLAYWRIGHT_BROWSERS_PATH = "/opt/concord/browser-qa/browsers";
  profileRoot = await mkdtemp("/workspace/browser-");
  process.env.TMPDIR = profileRoot;
  process.env.HOME = profileRoot;
  const { loadBrowserRuntime } =
    await import("/opt/concord/browser-qa/node_modules/specpi-browser-qa/src/core.mjs");
  const { playwright } = await loadBrowserRuntime();
  const manifest = JSON.parse(
    await readFile(
      "/opt/concord/browser-qa/node_modules/specpi-browser-qa/package.json",
      "utf8",
    ),
  );
  observation =
    "The installed browser QA runtime does not match the pinned version.";
  assert.equal(manifest.version, "0.3.0");
  observation = "The pinned Chromium browser could not start.";
  browser = await playwright.chromium.launch();
  observation =
    "The installed Chromium browser does not match the pinned version.";
  assert.equal(browser.version(), "151.0.7922.34");
  observation = "Chromium could not open the preview viewport.";
  const page = await browser.newPage({ viewport });
  const url = `http://127.0.0.1:${server.address().port}/`;
  observation = "The disposable preview did not become ready.";
  await page.goto(url);
  await page.getByRole("heading", { name: "Submitted drafts" }).waitFor();
  observation = "The contributor fixture is missing.";
  if (
    input &&
    (process.argv[5] !== "Submit a named draft and reload." ||
      ![
        "The submitted draft is listed after reload.",
        "The list is empty after reload.",
      ].includes(process.argv[6]))
  ) {
    observation =
      "This preview cannot test the confirmed action or expectation.";
  } else if (await page.getByLabel("Draft name").isVisible()) {
    const name = process.argv[7] || "Disposable contributor draft";
    observation = "The disposable preview did not confirm draft submission.";
    await page.getByLabel("Draft name").fill(name);
    const [submission] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === new URL("/drafts", url).href &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Submit draft" }).click(),
    ]);
    assert.ok(submission.ok());
    observation = "The browser could not read the draft list after reload.";
    await page.reload();
    await page.getByRole("heading", { name: "Submitted drafts" }).waitFor();
    const names = await page.getByRole("listitem").allTextContents();
    const persisted = names.includes(name);
    observation = persisted
      ? "The submitted draft is listed after reload."
      : names.length
        ? "The submitted draft is missing from the list after reload."
        : "The list is empty after reload.";
    outcome =
      observation ===
      (process.argv[6] ?? "The submitted draft is listed after reload.")
        ? "Passed"
        : "Failed";
  }
  const capture = process.argv[3];
  if (capture === "optional-unavailable" || capture === "required-unavailable")
    await page.close();
  const captureBytes = await page.screenshot().catch(() => null);
  screenshot =
    captureBytes && captureBytes.length <= 7 * 1024 * 1024
      ? captureBytes
      : null;
  if (
    outcome !== "Blocked" &&
    !screenshot &&
    (capture === "required-unavailable" || capture === "required")
  ) {
    outcome = "Blocked";
    observation = "The required screenshot could not be captured.";
  }
} catch {
  outcome = "Blocked";
} finally {
  await browser?.close();
  server?.close();
  if (profileRoot) await rm(profileRoot, { recursive: true, force: true });
}
console.log(
  JSON.stringify({
    outcome,
    observation,
    viewport,
    ...(input && { id: input.id, revision: input.revision }),
    screenshot: screenshot?.toString("base64") ?? null,
    draftName: process.argv[7] || "Disposable contributor draft",
  }),
);
