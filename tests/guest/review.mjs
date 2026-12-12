import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const { API, REVIEWER, WORKSPACE } = process.env;
const [action, threadId, digest] = process.argv.slice(2);
const origin = "http://web.test";
const root = `/api/workspaces/${WORKSPACE}`;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport:
      action === "Approve"
        ? { width: 1280, height: 800 }
        : { width: 390, height: 844 },
  });
  const [name, value] = REVIEWER.split("=");
  await page.context().addCookies([{ name, value, url: API }]);
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch({
      headers: { ...route.request().headers(), origin },
    });
    await route.fulfill({ response });
  });
  const web = join(import.meta.dirname, "../../apps/web/dist");
  await page.route(/\/assets\/[\w.-]+$/, (route) =>
    route.fulfill({ path: join(web, new URL(route.request().url()).pathname) }),
  );
  await page.route("**/workbench/*", (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({ path: join(web, "index.html") })
      : route.continue(),
  );
  const read = async (path) => {
    const response = await page.request.get(API + path, {
      headers: { cookie: REVIEWER, origin },
    });
    assert(response.ok(), `${path}: ${response.status()}`);
    return response.json();
  };
  const { slug } = (await read("/api/workspaces")).find(
    (workspace) => workspace.id === WORKSPACE,
  );
  const { thread } = await read(`${root}/workbench/threads/${threadId}`);
  await page.goto(`${API}/${slug}/workbench/${thread.number}`);
  const [response] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().endsWith(`/${action.toLowerCase()}`),
    ),
    page
      .getByRole("button", { name: action, exact: true })
      .click({ timeout: 10000 }),
  ]);
  assert.equal(response.request().postDataJSON().expectedDigest, digest);
  if (!response.ok())
    throw Error(
      `${action}: ${response.status()} ${(await response.json()).error.code}`,
    );
} finally {
  await browser.close();
}
