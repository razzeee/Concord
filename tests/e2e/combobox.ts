import type { Locator } from "@playwright/test";

export async function selectComboboxOption(
  trigger: Locator,
  target: string | { label: string | RegExp } | { value: string },
) {
  await trigger.click();
  const popup = trigger.page().locator('[data-slot="combobox-content"]').last();
  await popup.waitFor({ state: "visible" });
  if (typeof target === "string") {
    const byValue = popup.locator(`[data-slot="combobox-item"][data-value=${JSON.stringify(target)}]`);
    if ((await byValue.count()) > 0) {
      await byValue.first().click();
      await popup.waitFor({ state: "hidden" });
      return;
    }
    await popup.getByRole("option", { name: target }).first().click();
    await popup.waitFor({ state: "hidden" });
    return;
  }
  if ("value" in target) {
    await popup.locator(`[data-slot="combobox-item"][data-value=${JSON.stringify(target.value)}]`).first().click();
    await popup.waitFor({ state: "hidden" });
    return;
  }
  await popup.getByRole("option", { name: target.label }).first().click();
  await popup.waitFor({ state: "hidden" });
}
