import { describe, expect, test } from "vitest";
import { createThemeController, THEME_BOOT_STORAGE_KEY } from "./theme";
import { deriveThemeColors } from "./theme/color";

function themeHarness(initialDark = false) {
  let dark = false;
  let listener: (() => void) | undefined;
  const props = new Map<string, string>();
  const storageMap = new Map<string, string>();
  const media = {
    matches: initialDark,
    addEventListener: (_type: "change", next: () => void) => {
      listener = next;
    },
    removeEventListener: (_type: "change", next: () => void) => {
      if (listener === next) listener = undefined;
    },
  };
  const root = {
    classList: {
      toggle: (name: string, force: boolean) => {
        if (name === "dark") dark = force;
      },
      add: () => {},
      remove: () => {},
    },
    dataset: {} as Record<string, string>,
    style: {
      colorScheme: "",
      setProperty: (name: string, value: string) => {
        props.set(name, value);
      },
      removeProperty: (name: string) => {
        props.delete(name);
      },
    },
  };
  const storage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageMap.set(key, value);
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
  };
  const themeColor = { content: "" };
  return {
    media,
    root,
    props,
    storage,
    isDark: () => dark,
    changeSystem: (next: boolean) => {
      media.matches = next;
      listener?.();
    },
    hasListener: () => Boolean(listener),
    themeColor,
  };
}

describe("account theme controller", () => {
  test("system follows operating-system changes until an explicit preference is selected", () => {
    const harness = themeHarness(false);
    const controller = createThemeController(
      harness.root,
      () => harness.media,
      harness.themeColor,
      harness.storage,
    );

    controller.apply("system");
    expect(harness.isDark()).toBe(false);
    expect(harness.root.dataset.themePreference).toBe("system");
    expect(harness.root.dataset.themeId).toBe("default");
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

  test("applies paired light/dark presets, clears inline vars on default, and writes boot cache", () => {
    const harness = themeHarness(false);
    const controller = createThemeController(
      harness.root,
      () => harness.media,
      harness.themeColor,
      harness.storage,
    );

    controller.apply({
      themePreference: "system",
      themeConfig: {
        lightThemeId: "solarized",
        darkThemeId: "tokyo-night",
        customThemes: [],
      },
    });

    expect(harness.isDark()).toBe(false);
    expect(harness.root.dataset.themeId).toBe("solarized");
    expect(harness.props.get("--background")).toBe("#fdf6e3");
    expect(harness.props.get("--chart-1")).toBe("#1b6fa8");
    expect(harness.themeColor.content).toBe("#eee8d5");

    const cached = JSON.parse(
      harness.storage.getItem(THEME_BOOT_STORAGE_KEY) ?? "null",
    );
    expect(cached.lightId).toBe("solarized");
    expect(cached.darkId).toBe("tokyo-night");
    expect(cached.lightVars["--background"]).toBe("#fdf6e3");
    expect(cached.darkVars["--background"]).toBe("#1a1b26");

    harness.changeSystem(true);
    expect(harness.isDark()).toBe(true);
    expect(harness.root.dataset.themeId).toBe("tokyo-night");
    expect(harness.props.get("--background")).toBe("#1a1b26");

    controller.apply({
      themePreference: "dark",
      themeConfig: {
        lightThemeId: "default",
        darkThemeId: "default",
        customThemes: [],
      },
    });
    expect(harness.root.dataset.themeId).toBe("default");
    expect(harness.props.size).toBe(0);
    expect(harness.themeColor.content).toBe("#141415");
  });

  test("applies and reverts ephemeral live preview override without overwriting boot cache", () => {
    const harness = themeHarness(true);
    const controller = createThemeController(
      harness.root,
      () => harness.media,
      harness.themeColor,
      harness.storage,
    );

    controller.apply({
      themePreference: "dark",
      themeConfig: {
        lightThemeId: "default",
        darkThemeId: "nord",
        customThemes: [],
      },
    });
    expect(harness.props.get("--background")).toBe("#2e3440");

    const previewColors = deriveThemeColors("light", "#fff8ee", "#e11d48");
    controller.setPreview({
      id: "preview-custom",
      appearance: "light",
      colors: previewColors,
    });
    expect(harness.isDark()).toBe(false);
    expect(harness.root.dataset.themeId).toBe("preview-custom");
    expect(harness.props.get("--background")).toBe("#fff8ee");

    controller.setPreview(null);
    expect(harness.isDark()).toBe(true);
    expect(harness.root.dataset.themeId).toBe("nord");
    expect(harness.props.get("--background")).toBe("#2e3440");
  });

  test("preserveBootVars keeps index.html bootstrapped CSS variables intact before session loads", () => {
    const harness = themeHarness(true);
    harness.root.dataset.themeId = "catppuccin";
    harness.props.set("--background", "#1e1e2e");
    const controller = createThemeController(
      harness.root,
      () => harness.media,
      harness.themeColor,
      harness.storage,
    );

    controller.apply("dark", {
      persistBootCache: false,
      preserveBootVars: true,
    });
    expect(harness.root.dataset.themeId).toBe("catppuccin");
    expect(harness.props.get("--background")).toBe("#1e1e2e");
  });
});
