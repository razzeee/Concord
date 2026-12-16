import { expect, type Page } from "@playwright/test";

export const models = ["gpt-6.2-sol-us", "gpt-6.2-sol-eu"].map((id) => ({
  id,
  name: id,
}));

export async function checkModelPicker(page: Page) {
  const trigger = page.getByRole("button", { name: /^Model: / });
  for (const id of ["gpt-6.2-sol-eu", "gpt-6.2-sol-us"]) {
    await trigger.click();
    const option = page.getByRole("menuitemradio", { name: new RegExp(id) });
    await expect(option.getByText(id, { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await option.click();
    await expect(trigger).toHaveAccessibleName(`Model: ${id}`);
    const label = trigger.getByText(id, { exact: true });
    await expect(label).toBeVisible();
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  }
}
