import { expect, type Page } from "@playwright/test";

export async function expectWorkspaceNameFocus(page: Page) {
  const dialog = page.getByRole("dialog", { name: "New workspace" });
  await expect(dialog).toBeVisible();
  const owner = dialog.getByLabel("Workspace owner");
  const name = dialog.getByLabel("Name", { exact: true });
  const focused = page.locator(":focus");
  await expect(owner.or(name).and(focused)).toBeVisible();
  if (await owner.and(focused).isVisible()) await page.keyboard.press("Tab");
  await expect(name).toBeFocused();
}

export async function workspaceNavigation(page: Page) {
  const toggle = page.getByRole("button", { name: /^Workspace navigation:/ });
  const navigation = page.getByRole("navigation", {
    name: "Workspace",
    exact: true,
  });
  await toggle.or(navigation).filter({ visible: true }).first().waitFor();
  if (
    (await toggle.isVisible()) &&
    (await toggle.getAttribute("aria-expanded")) === "false"
  ) {
    await toggle.click();
  }
  return navigation;
}
