import { expect, type Page } from "@playwright/test";

export async function recoverImpactDraft(
  page: Page,
  afterFailure?: () => Promise<void>,
) {
  const endpoint = "**/impact-reports/drafts";
  let committedNumber: number | undefined;
  await page.route(
    endpoint,
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      committedNumber = (await response.json()).number;
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  const save = page.getByRole("button", {
    name: "Save impact report as draft",
  });
  await save.click();
  await expect(
    page.getByRole("alert").filter({ hasText: /fetch|network/i }),
  ).toBeVisible();
  await afterFailure?.();
  await save.click();
  expect(committedNumber).toBeGreaterThan(0);
  await expect(page).toHaveURL(new RegExp(`/drafts/${committedNumber}$`));
}

export async function checkChangedImpactDraft(
  page: Page,
  originalUrl: string,
  originalMarkdown: string,
  citation: string,
) {
  await page
    .getByRole("button", { name: "Save impact report as draft" })
    .click();
  await expect(page).toHaveURL(/\/drafts\/\d+$/);
  expect(page.url()).not.toBe(originalUrl);
  expect(await page.getByLabel("Markdown body").inputValue()).toContain(
    citation,
  );
  await page.goto(originalUrl);
  await expect(page.getByLabel("Markdown body")).toHaveValue(originalMarkdown);
}
