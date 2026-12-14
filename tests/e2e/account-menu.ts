import type { Page } from "@playwright/test";

export async function openAccountSettings(page: Page) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Account settings" }).click();
}

export async function openAppearance(page: Page) {
  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("combobox")
    .fill("Customize appearance");
  await page.getByRole("option", { name: "Customize appearance" }).click();
}

export async function signOut(page: Page) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}
