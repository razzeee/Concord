import type { Locator } from "@playwright/test";

export async function selectComboboxOption(
  trigger: Locator,
  target: string | { label: string | RegExp } | { value: string },
) {
  await trigger.click();
  const popup = trigger.page().locator('[data-slot="combobox-content"]').last();
  await popup.waitFor({ state: "visible" });
  const option =
    typeof target === "string"
      ? popup
          .locator(
            `[data-slot="combobox-item"][data-value=${JSON.stringify(target)}]`,
          )
          .or(popup.getByRole("option", { name: target }))
      : "value" in target
        ? popup.locator(
            `[data-slot="combobox-item"][data-value=${JSON.stringify(target.value)}]`,
          )
        : popup.getByRole("option", { name: target.label });
  await option.first().click();
  await popup.waitFor({ state: "hidden" });
}
