import {
  DEFAULT_THEME_CONFIG,
  normalizeThemeConfig,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeConfig,
  type ThemePreference,
} from "@concord/contracts";
import {
  ALL_THEME_CSS_VARS,
  resolveThemeColors,
  themeColorsToCssVars,
} from "./theme/palettes";

export const THEME_BOOT_STORAGE_KEY = "concord:theme-boot:v1";

export function resolvePreferenceAppearance(
  preference: ThemePreference,
  systemDark: boolean,
): ThemeAppearance {
  if (preference === "dark") return "dark";
  if (preference === "light") return "light";
  return systemDark ? "dark" : "light";
}

export type ThemePreviewOverride = {
  id?: string;
  appearance: ThemeAppearance;
  colors: ThemeColors;
};

export type ThemeApplyInput =
  | ThemePreference
  | {
      themePreference: ThemePreference;
      themeConfig?: ThemeConfig | undefined;
    };

type ThemeRoot = {
  classList: {
    toggle(name: string, force: boolean): unknown;
    add?: (...names: string[]) => void;
    remove?: (...names: string[]) => void;
  };
  dataset: Record<string, string | undefined>;
  style: {
    colorScheme: string;
    setProperty?: (name: string, value: string) => void;
    removeProperty?: (name: string) => void;
  };
};

type ColorSchemeQuery = {
  matches: boolean;
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
};

type BootStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

type ThemeBootCache = {
  themePreference: ThemePreference;
  lightId: string;
  darkId: string;
  lightVars: Record<string, string> | null;
  darkVars: Record<string, string> | null;
};

function defaultStorage(): BootStorage | undefined {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function createThemeController(
  root: ThemeRoot,
  matchMedia: (query: string) => ColorSchemeQuery,
  themeColor?: { content: string },
  storage: BootStorage | undefined = defaultStorage(),
) {
  const darkScheme = matchMedia("(prefers-color-scheme: dark)");
  let preference: ThemePreference = "system";
  let config: ThemeConfig = DEFAULT_THEME_CONFIG;
  let preview: ThemePreviewOverride | null = null;

  const suppressTransitions = () => {
    if (!root.classList.add || !root.classList.remove) return;
    root.classList.add("no-transitions");
    const clear = () => root.classList.remove?.("no-transitions");
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(clear));
    } else {
      clear();
    }
  };

  const writeBootCache = () => {
    if (!storage) return;
    try {
      const lightResolved = resolveThemeColors(
        config.lightThemeId,
        "light",
        config.customThemes,
      );
      const darkResolved = resolveThemeColors(
        config.darkThemeId,
        "dark",
        config.customThemes,
      );
      const payload: ThemeBootCache = {
        themePreference: preference,
        lightId: lightResolved?.id ?? "default",
        darkId: darkResolved?.id ?? "default",
        lightVars: lightResolved
          ? themeColorsToCssVars(lightResolved.colors)
          : null,
        darkVars: darkResolved
          ? themeColorsToCssVars(darkResolved.colors)
          : null,
      };
      storage.setItem(THEME_BOOT_STORAGE_KEY, JSON.stringify(payload));
    } catch {}
  };

  const applyCssVars = (colors: ThemeColors | null) => {
    if (!root.style.setProperty || !root.style.removeProperty) return;
    if (!colors) {
      for (const name of ALL_THEME_CSS_VARS) {
        root.style.removeProperty(name);
      }
      return;
    }
    const vars = themeColorsToCssVars(colors);
    for (const [name, value] of Object.entries(vars)) {
      root.style.setProperty(name, value);
    }
  };

  const render = (withTransitionGuard: boolean, preserveBootVars = false) => {
    if (withTransitionGuard) suppressTransitions();

    const appearance: ThemeAppearance = preview
      ? preview.appearance
      : resolvePreferenceAppearance(preference, darkScheme.matches);
    const dark = appearance === "dark";

    root.classList.toggle("dark", dark);
    root.dataset.themePreference = preference;
    root.style.colorScheme = appearance;

    if (preserveBootVars && !preview) {
      return;
    }

    let activeId = "default";
    let activeColors: ThemeColors | null = null;
    if (preview) {
      activeId = preview.id ?? "preview";
      activeColors = preview.colors;
    } else {
      const selectedId =
        appearance === "dark" ? config.darkThemeId : config.lightThemeId;
      const resolved = resolveThemeColors(
        selectedId,
        appearance,
        config.customThemes,
      );
      if (resolved) {
        activeId = resolved.id;
        activeColors = resolved.colors;
      }
    }

    root.dataset.themeId = activeId;
    applyCssVars(activeColors);

    if (themeColor) {
      themeColor.content = activeColors
        ? activeColors.sidebar
        : dark
          ? "#0b1917"
          : "#eef5f1";
    }
  };

  const handleSystemChange = () => {
    if (!preview && preference === "system") render(true);
  };
  darkScheme.addEventListener("change", handleSystemChange);

  return {
    apply(
      next: ThemeApplyInput,
      options?: { persistBootCache?: boolean; preserveBootVars?: boolean },
    ) {
      if (typeof next === "string") {
        preference = next;
      } else {
        preference = next.themePreference;
        if (next.themeConfig !== undefined) {
          config = normalizeThemeConfig(next.themeConfig);
        }
      }
      render(true, Boolean(options?.preserveBootVars));
      if (options?.persistBootCache !== false) {
        writeBootCache();
      }
    },
    setPreview(next: ThemePreviewOverride | null) {
      preview = next;
      render(false);
    },
    clearBootCache() {
      try {
        storage?.removeItem(THEME_BOOT_STORAGE_KEY);
      } catch {}
    },
    getResolvedAppearance(): ThemeAppearance {
      if (preview) return preview.appearance;
      return resolvePreferenceAppearance(preference, darkScheme.matches);
    },
  };
}
