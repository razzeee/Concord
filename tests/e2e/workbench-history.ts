import { expect, type Page } from "@playwright/test";

export async function deleteThreadAndGoBack(
  page: Page,
  slug: string,
  thread: { id: string; number: number },
  { closedDiff = false } = {},
) {
  const list = "**/workbench/threads*";
  const detail = `**/threads/{${thread.id},${thread.number}}`;
  let deleted = false;
  await page.route(list, (route) => route.fulfill({ json: [] }));
  await page.route(detail, (route) => {
    if (route.request().method() === "DELETE") {
      deleted = true;
      return route.fulfill({ status: 204 });
    }
    if (!deleted) return route.fallback();
    return route.fulfill({
      status: 404,
      json: {
        error: { code: "thread_not_found", message: "Thread not found" },
      },
    });
  });
  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "Delete thread" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete thread" })
    .click();
  await expect(page).toHaveURL(`/${slug}/workbench`);
  if (closedDiff) {
    await page.goForward();
    await expect(page).toHaveURL(`/${slug}/workbench`);
    await page.goBack();
  }
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === `/${slug}/artifacts`);
  await page.unroute(list);
  await page.unroute(detail);
}
