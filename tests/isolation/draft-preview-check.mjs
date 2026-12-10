import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { loadBrowserRuntime } from "/opt/concord/browser-qa/node_modules/specpi-browser-qa/src/core.mjs";
import { startDraftPreview } from "./draft-preview.mjs";

const fixture = process.argv[2];
const server = await startDraftPreview(fixture);
const input = process.argv[4] ? JSON.parse(process.argv[4]) : null;
const viewport = input
  ? { width: input.width, height: input.height }
  : { width: 390, height: 844 };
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
    observation = persisted
      ? "The submitted draft is listed after reload."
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
  const screenshot =
    captureBytes && captureBytes.length <= 7 * 1024 * 1024
      ? captureBytes
      : null;
  if (
    !screenshot &&
    (capture === "required-unavailable" || capture === "required")
  ) {
    outcome = "Blocked";
    observation = "The required screenshot could not be captured.";
  }
  console.log(
    JSON.stringify({
      outcome,
      observation,
      viewport,
      ...(input && { id: input.id, revision: input.revision }),
      screenshot: screenshot?.toString("base64") ?? null,
    }),
  );
} finally {
  await browser?.close();
  server.close();
}
