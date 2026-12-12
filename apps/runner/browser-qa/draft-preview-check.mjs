import { mkdtemp, readFile, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { fork } from "node:child_process";

const fixture = process.argv[2];
const input = JSON.parse(process.argv[4]);
const viewport = { width: input.width, height: input.height };
let browser;
let page;
let server;
let outcome = "Blocked";
let observation = "The disposable preview could not start.";
let screenshot = null;
let profileRoot;
let listState;
let submissionStatus;
async function draftNames() {
  const heading = page.getByRole("heading", {
    name: "Submitted drafts",
    exact: true,
  });
  await heading.waitFor();
  const list = page
    .getByRole("list", { name: "Submitted drafts", exact: true })
    .and(page.locator(':not([aria-busy="true"])'));
  return list.evaluate((element) =>
    Array.from(
      element.querySelectorAll(':scope > li, :scope > [role="listitem"]'),
    )
      .filter(
        (item) =>
          !item.closest('[aria-hidden="true"]') &&
          item.checkVisibility({
            visibilityProperty: true,
            opacityProperty: true,
          }),
      )
      .map((item) => item.innerText.trim().replace(/\s+/g, " ")),
  );
}
try {
  profileRoot = await mkdtemp("/workspace/browser-");
  server = fork(new URL("./start-preview.mjs", import.meta.url), [fixture], {
    execArgv: [
      "--permission",
      "--allow-fs-read=/inputs/code",
      ...(process.allowedNodeEnvironmentFlags.has("--allow-net")
        ? ["--allow-net"]
        : []),
    ],
    env: {},
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Preview startup timed out")),
      15000,
    );
    server.once("error", reject);
    server.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Preview stopped"));
    });
    server.once("message", (message) => {
      clearTimeout(timer);
      resolve(message?.port);
    });
  });
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  observation = "The pinned browser QA runtime is unavailable.";
  process.env.PLAYWRIGHT_BROWSERS_PATH = "/opt/concord/browser-qa/browsers";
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
  page = await browser.newPage({ viewport });
  page.setDefaultTimeout(5000);
  const url = `http://127.0.0.1:${port}/`;
  if (input.steps) {
    await page
      .context()
      .route("**/*", (route) =>
        route.request().url().startsWith(url)
          ? route.continue()
          : route.abort(),
      );
  }
  observation = "The disposable preview did not become ready.";
  const response = await page.goto(url);
  if (input.mode === "screenshot") {
    assert.ok(response?.ok());
    for (const [index, step] of (input.steps ?? []).entries()) {
      observation = `Preview step ${index + 1} could not be completed.`;
      assert.ok(index < 10);
      switch (step.action) {
        case "click":
          await page.getByText(step.text, { exact: true }).click();
          break;
        case "wait":
          await page.getByText(step.text, { exact: true }).waitFor();
          break;
        case "fill":
          await page.getByLabel(step.label, { exact: true }).fill(step.value);
          break;
        case "select":
          await page
            .getByLabel(step.label, { exact: true })
            .selectOption(step.value);
          break;
        case "appearance":
          await page.emulateMedia({ colorScheme: step.scheme });
          break;
        case "reload":
          await page.reload();
          break;
        default:
          throw new Error("Unsupported preview action");
      }
      assert.ok(page.url().startsWith(url));
    }
    outcome = "Passed";
    observation = "The preview viewport was captured as a PNG.";
  } else {
    await page.getByRole("heading", { name: "Submitted drafts" }).waitFor();
    observation = "The preview did not identify the contributor.";
    const account = page.locator("#account");
    await account.waitFor();
    const contributor = (await account.innerText()).trim();
    const field = page.getByLabel("Draft name", { exact: true });
    const submit = page.getByRole("button", {
      name: "Submit draft",
      exact: true,
    });
    if (!["listed", "empty"].includes(input.expectedListState)) {
      observation =
        "This preview cannot test the confirmed action or expectation.";
    } else if (contributor === "No contributor") {
      observation = "The contributor fixture is missing.";
    } else if (contributor) {
      const name = process.argv[7] || "Disposable contributor draft";
      const displayedName = name.trim().replace(/\s+/g, " ");
      observation =
        "The preview did not show the draft form for the contributor.";
      await field.waitFor();
      await submit.waitFor();
      observation =
        "The browser could not read the submitted drafts before submission.";
      const before = await draftNames();
      observation =
        "A draft with the confirmed name already exists. Choose another name.";
      assert.ok(!before.includes(displayedName));
      observation = "The browser could not enter the confirmed draft name.";
      await field.fill(name);
      observation = "The disposable preview did not confirm draft submission.";
      const [submission] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url() === new URL("/drafts", url).href &&
            response.request().method() === "POST",
        ),
        submit.click(),
      ]);
      submissionStatus = submission.status();
      observation = "The browser could not read the draft list after reload.";
      await page.reload();
      await page.getByRole("heading", { name: "Submitted drafts" }).waitFor();
      const names = await draftNames();
      observation =
        "The preview did not keep the same contributor after reload.";
      assert.equal((await account.innerText()).trim(), contributor);
      const persisted = names.includes(displayedName);
      listState = persisted ? "listed" : names.length ? "missing" : "empty";
      observation = persisted
        ? "The submitted draft is listed after reload."
        : names.length
          ? "The submitted draft is missing from the list after reload."
          : "The list is empty after reload.";
      outcome =
        submission.ok() && listState === input.expectedListState
          ? "Passed"
          : "Failed";
    }
  }
} catch {
  outcome = "Blocked";
} finally {
  const capture = process.argv[3];
  const captureBytes =
    input.mode === "screenshot" && outcome === "Blocked"
      ? null
      : await page?.screenshot().catch(() => null);
  screenshot =
    captureBytes && captureBytes.length <= 7 * 1024 * 1024
      ? captureBytes
      : null;
  if (outcome !== "Blocked" && !screenshot && capture === "required") {
    outcome = "Blocked";
    observation = "The required screenshot could not be captured.";
  }
  await browser?.close();
  server?.kill("SIGKILL");
  if (profileRoot) await rm(profileRoot, { recursive: true, force: true });
}
console.log(
  JSON.stringify({
    mode: input.mode,
    completedSteps: outcome === "Passed" ? input.steps?.length : undefined,
    outcome,
    observation,
    listState,
    submissionStatus,
    viewport,
    id: input.id,
    revision: input.revision,
    screenshot: screenshot?.toString("base64") ?? null,
    draftName:
      input.mode === "screenshot"
        ? undefined
        : process.argv[7] || "Disposable contributor draft",
  }),
);
