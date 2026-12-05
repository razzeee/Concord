import type { Page } from "@playwright/test";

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
