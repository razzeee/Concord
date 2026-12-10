import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { loadBrowserRuntime } from "/opt/concord/browser-qa/node_modules/specpi-browser-qa/src/core.mjs";
import { startDraftPreview } from "./draft-preview.mjs";

const fixture = process.argv[2];
const server = await startDraftPreview(fixture);
const viewport = { width: 390, height: 844 };
let browser;
try {
  const { playwright } = await loadBrowserRuntime();
  const manifest = JSON.parse(
    await readFile(
      "/opt/concord/browser-qa/node_modules/specpi-browser-qa/package.json",
      "utf8",
    ),
  );
  assert.equal(manifest.version, "0.3.0");
  browser = await playwright.chromium.launch();
  assert.equal(browser.version(), "151.0.7922.34");
  const page = await browser.newPage({ viewport });
  const url = `http://127.0.0.1:${server.address().port}/`;
  await page.goto(url);
  await page.getByRole("heading", { name: "Submitted drafts" }).waitFor();
  let outcome = "Blocked";
  let observation = "The contributor fixture is missing.";
  if (await page.getByLabel("Draft name").isVisible()) {
    const name = "Disposable contributor draft";
    await page.getByLabel("Draft name").fill(name);
    await page.getByRole("button", { name: "Submit draft" }).click();
    await page.getByRole("listitem").filter({ hasText: name }).waitFor();
    await page.reload();
    await page.getByRole("heading", { name: "Submitted drafts" }).waitFor();
    const persisted = await page
      .getByRole("listitem")
      .filter({ hasText: name })
      .isVisible();
    outcome = persisted ? "Passed" : "Failed";
    observation = persisted
      ? "The submitted draft is listed after reload."
      : "The list is empty after reload.";
  }
  const capture = process.argv[3];
  if (capture === "optional-unavailable" || capture === "required-unavailable")
    await page.close();
  const screenshot = await page.screenshot().catch(() => null);
  if (!screenshot && capture === "required-unavailable") {
    outcome = "Blocked";
    observation = "The required screenshot could not be captured.";
  }
  console.log(
    JSON.stringify({
      outcome,
      observation,
      viewport,
      screenshot: screenshot?.toString("base64") ?? null,
    }),
  );
} finally {
  await browser?.close();
  server.close();
}
