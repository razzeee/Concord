import { describe, expect, test } from "vitest";
import { createThemeController } from "./theme";

function themeHarness(initialDark = false) {
  let dark = false;
  let listener: (() => void) | undefined;
  const media = {
    matches: initialDark,
    addEventListener: (_type: "change", next: () => void) => { listener = next; },
    removeEventListener: (_type: "change", next: () => void) => { if (listener === next) listener = undefined; },
  };
  const root = {
    classList: { toggle: (_name: string, force: boolean) => { dark = force; } },
    dataset: {} as Record<string, string>,
    style: { colorScheme: "" },
  };
  const themeColor = { content: "" };
  return {
    media,
    root,
    isDark: () => dark,
    changeSystem: (next: boolean) => { media.matches = next; listener?.(); },
    hasListener: () => Boolean(listener),
    themeColor,
  };
}

describe("account theme controller", () => {
  test("system follows operating-system changes until an explicit preference is selected", () => {
    const harness = themeHarness(false);
    const controller = createThemeController(harness.root, () => harness.media, harness.themeColor);

    controller.apply("system");
    expect(harness.isDark()).toBe(false);
    expect(harness.root.dataset.themePreference).toBe("system");
    harness.changeSystem(true);
    expect(harness.isDark()).toBe(true);

    controller.apply("light");
    harness.changeSystem(true);
    expect(harness.isDark()).toBe(false);
    expect(harness.root.style.colorScheme).toBe("light");

    controller.apply("dark");
    harness.changeSystem(false);
    expect(harness.isDark()).toBe(true);
    expect(harness.root.style.colorScheme).toBe("dark");
    expect(harness.themeColor.content).toBe("#141415");
  });

  test("applies the operating-system theme immediately", () => {
    const harness = themeHarness(true);
    const controller = createThemeController(harness.root, () => harness.media);
    expect(harness.hasListener()).toBe(true);
    controller.apply("system");
    expect(harness.isDark()).toBe(true);
  });
});
