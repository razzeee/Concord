import { describe, expect, it } from "vitest";
import {
  BUILTIN_THEME_IDS,
  DEFAULT_THEME_CONFIG,
  customThemeSchema,
  normalizeThemeConfig,
  themeColorsSchema,
  themeConfigSchema,
  updateThemePreferenceSchema,
  validateThemeConfigReferences,
  type ThemeColors,
} from "./index.js";

const sampleColors: ThemeColors = {
  background: "#1e1e2e",
  foreground: "#cdd6f4",
  card: "#181825",
  cardForeground: "#cdd6f4",
  popover: "#181825",
  popoverForeground: "#cdd6f4",
  border: "#313244",
  input: "#45475a",
  ring: "#cba6f7",
  primary: "#cba6f7",
  primaryForeground: "#11111b",
  secondary: "#313244",
  secondaryForeground: "#cdd6f4",
  muted: "#181825",
  mutedForeground: "#a6adc8",
  accent: "#313244",
  accentForeground: "#cdd6f4",
  destructive: "#f38ba8",
  success: "#a6e3a1",
  warning: "#f9e2af",
  pin: "#f9e2af",
  pinSurface: "#3b3222",
  sidebar: "#11111b",
  sidebarForeground: "#cdd6f4",
  sidebarPrimary: "#cba6f7",
  sidebarPrimaryForeground: "#11111b",
  sidebarAccent: "#313244",
  sidebarAccentForeground: "#cdd6f4",
  sidebarBorder: "#313244",
  sidebarRing: "#cba6f7",
};

describe("theme contracts", () => {
  it("requires the canonical palette and identifies invalid colors by role", () => {
    expect(Object.keys(sampleColors)).toHaveLength(30);
    expect(themeColorsSchema.safeParse(sampleColors).success).toBe(true);
    const invalid = themeColorsSchema.safeParse({
      ...sampleColors,
      ring: "#0F172A",
      card: "#fff",
      border: "red",
      primary: "#000000; background: url(x)",
      extra: "#ffffff",
    });
    expect(invalid.error?.issues.map(({ path }) => path)).toEqual(
      expect.arrayContaining([["ring"], ["card"], ["border"], ["primary"], []]),
    );
  });

  it("rejects custom themes using built-in IDs or same-polarity variants", () => {
    for (const id of BUILTIN_THEME_IDS) {
      expect(
        customThemeSchema.safeParse({
          id,
          name: "Collision",
          appearance: "dark",
          colors: sampleColors,
        }).success,
      ).toBe(false);
    }

    expect(
      customThemeSchema.safeParse({
        id: "my-theme",
        name: "My Theme",
        appearance: "dark",
        colors: sampleColors,
        variants: { dark: sampleColors },
      }).success,
    ).toBe(false);

    expect(
      customThemeSchema.safeParse({
        id: "my-theme",
        name: "My Theme",
        appearance: "dark",
        colors: sampleColors,
        variants: { light: sampleColors },
      }).success,
    ).toBe(true);
  });

  it("rejects duplicate custom theme IDs and enforces max 24", () => {
    const theme = {
      id: "custom-a",
      name: "Custom A",
      appearance: "dark" as const,
      colors: sampleColors,
    };
    const customThemes = Array.from({ length: 24 }, (_, index) => ({
      ...theme,
      id: `custom-${index}`,
    }));
    const config = {
      lightThemeId: "default",
      darkThemeId: "custom-0",
      customThemes,
    };
    expect(themeConfigSchema.safeParse(config).success).toBe(true);
    const invalid = themeConfigSchema.safeParse({
      ...config,
      customThemes: [...customThemes, customThemes[0]],
    });
    expect(invalid.error?.issues.map(({ path }) => path)).toEqual(
      expect.arrayContaining([["customThemes"], ["customThemes", 24, "id"]]),
    );
  });

  it("requires at least one field in updateThemePreferenceSchema and keeps backward compatibility", () => {
    expect(updateThemePreferenceSchema.safeParse({}).success).toBe(false);
    expect(
      updateThemePreferenceSchema.parse({ themePreference: "dark" }),
    ).toEqual({ themePreference: "dark" });
    expect(
      updateThemePreferenceSchema.parse({ themeConfig: DEFAULT_THEME_CONFIG }),
    ).toEqual({ themeConfig: DEFAULT_THEME_CONFIG });
  });

  it("validates themeConfig references and polarity compatibility", () => {
    expect(validateThemeConfigReferences(DEFAULT_THEME_CONFIG)).toBeNull();
    expect(
      validateThemeConfigReferences({
        lightThemeId: "dracula",
        darkThemeId: "dracula",
        customThemes: [],
      }),
    ).toMatch(/light/i);
    expect(
      validateThemeConfigReferences({
        lightThemeId: "default",
        darkThemeId: "nonexistent",
        customThemes: [],
      }),
    ).toMatch(/nonexistent/);
    expect(
      validateThemeConfigReferences({
        lightThemeId: "my-dark-only",
        darkThemeId: "my-dark-only",
        customThemes: [
          {
            id: "my-dark-only",
            name: "Dark Only",
            appearance: "dark",
            colors: sampleColors,
          },
        ],
      }),
    ).toMatch(/light/i);
    expect(
      validateThemeConfigReferences({
        lightThemeId: "my-dual",
        darkThemeId: "my-dual",
        customThemes: [
          {
            id: "my-dual",
            name: "Dual",
            appearance: "dark",
            colors: sampleColors,
            variants: { light: sampleColors },
          },
        ],
      }),
    ).toBeNull();
  });

  it("normalizes invalid or stale themeConfig to default safely on read", () => {
    expect(normalizeThemeConfig(null)).toEqual(DEFAULT_THEME_CONFIG);
    expect(
      normalizeThemeConfig({
        lightThemeId: "deleted-theme",
        darkThemeId: "dracula",
        customThemes: [],
      }),
    ).toEqual({
      lightThemeId: "default",
      darkThemeId: "dracula",
      customThemes: [],
    });
  });
});
