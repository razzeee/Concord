import { z } from "zod";

export const MAX_CUSTOM_THEMES = 24;
export const MAX_THEME_NAME_LENGTH = 48;

export const themePreferenceSchema = z.enum(["system", "light", "dark"]);
export type ThemePreference = z.infer<typeof themePreferenceSchema>;

export const themeAppearanceSchema = z.enum(["light", "dark"]);
export type ThemeAppearance = z.infer<typeof themeAppearanceSchema>;

export const BUILTIN_THEME_IDS = [
  "default",
  "catppuccin",
  "tokyo-night",
  "gruvbox",
  "nord",
  "solarized",
  "dracula",
  "rose-pine",
  "one-dark",
] as const;

export type BuiltinThemeId = (typeof BUILTIN_THEME_IDS)[number];

export const BUILTIN_THEME_POLARITIES: Record<
  BuiltinThemeId,
  readonly ThemeAppearance[]
> = {
  default: ["light", "dark"],
  catppuccin: ["light", "dark"],
  "tokyo-night": ["light", "dark"],
  gruvbox: ["light", "dark"],
  nord: ["light", "dark"],
  solarized: ["light", "dark"],
  dracula: ["dark"],
  "rose-pine": ["light", "dark"],
  "one-dark": ["light", "dark"],
};

const builtinThemeIdSet = new Set<string>(BUILTIN_THEME_IDS);

export function isBuiltinThemeId(id: string): id is BuiltinThemeId {
  return builtinThemeIdSet.has(id);
}

export const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-f]{6}$/, "Color must be a lowercase 6-digit hex value");

export const themeColorsSchema = z
  .object({
    background: hexColorSchema,
    foreground: hexColorSchema,
    card: hexColorSchema,
    cardForeground: hexColorSchema,
    popover: hexColorSchema,
    popoverForeground: hexColorSchema,
    border: hexColorSchema,
    input: hexColorSchema,
    ring: hexColorSchema,
    primary: hexColorSchema,
    primaryForeground: hexColorSchema,
    secondary: hexColorSchema,
    secondaryForeground: hexColorSchema,
    muted: hexColorSchema,
    mutedForeground: hexColorSchema,
    accent: hexColorSchema,
    accentForeground: hexColorSchema,
    destructive: hexColorSchema,
    success: hexColorSchema,
    warning: hexColorSchema,
    pin: hexColorSchema,
    pinSurface: hexColorSchema,
    sidebar: hexColorSchema,
    sidebarForeground: hexColorSchema,
    sidebarPrimary: hexColorSchema,
    sidebarPrimaryForeground: hexColorSchema,
    sidebarAccent: hexColorSchema,
    sidebarAccentForeground: hexColorSchema,
    sidebarBorder: hexColorSchema,
    sidebarRing: hexColorSchema,
  })
  .strict();

export type ThemeColors = z.infer<typeof themeColorsSchema>;
export type ThemeColorKey = keyof ThemeColors;

export const customThemeSchema = z
  .object({
    id: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9-]{0,47}$/,
        "Theme ID must be lowercase alphanumeric and hyphens",
      )
      .refine((id) => !builtinThemeIdSet.has(id), {
        message: "Theme ID conflicts with a built-in theme",
      }),
    name: z.string().trim().min(1).max(MAX_THEME_NAME_LENGTH),
    appearance: themeAppearanceSchema,
    colors: themeColorsSchema,
    variants: z
      .object({
        light: themeColorsSchema.optional(),
        dark: themeColorsSchema.optional(),
      })
      .strict()
      .optional(),
    managed: z.boolean().optional(),
  })
  .strict()
  .superRefine((theme, ctx) => {
    if (theme.variants && theme.variants[theme.appearance]) {
      ctx.addIssue({
        code: "custom",
        path: ["variants", theme.appearance],
        message: `Variant cannot duplicate the base "${theme.appearance}" appearance`,
      });
    }
  });

export type CustomTheme = z.infer<typeof customThemeSchema>;

export const DEFAULT_THEME_CONFIG: ThemeConfig = {
  lightThemeId: "default",
  darkThemeId: "default",
  customThemes: [],
};

export const themeConfigSchema = z
  .object({
    lightThemeId: z.string().min(1).max(48).default("default"),
    darkThemeId: z.string().min(1).max(48).default("default"),
    customThemes: z.array(customThemeSchema).max(MAX_CUSTOM_THEMES).default([]),
  })
  .strict()
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    config.customThemes.forEach((theme, index) => {
      if (seen.has(theme.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["customThemes", index, "id"],
          message: `Duplicate custom theme ID "${theme.id}"`,
        });
      }
      seen.add(theme.id);
    });
  });

export type ThemeConfig = z.infer<typeof themeConfigSchema>;

export const accountThemeSchema = z
  .object({
    themePreference: themePreferenceSchema,
    themeConfig: themeConfigSchema,
  })
  .strict();

export type AccountTheme = z.infer<typeof accountThemeSchema>;

export const updateThemePreferenceSchema = z
  .object({
    themePreference: themePreferenceSchema.optional(),
    themeConfig: themeConfigSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.themePreference !== undefined || value.themeConfig !== undefined,
    {
      message: "At least one of themePreference or themeConfig is required",
    },
  );

export type UpdateThemePreference = z.infer<typeof updateThemePreferenceSchema>;

export function themeSupportsAppearance(
  id: string,
  appearance: ThemeAppearance,
  customThemes: readonly CustomTheme[],
): "ok" | "missing" | "unsupported_appearance" {
  if (isBuiltinThemeId(id)) {
    return BUILTIN_THEME_POLARITIES[id].includes(appearance)
      ? "ok"
      : "unsupported_appearance";
  }
  const custom = customThemes.find((t) => t.id === id);
  if (!custom) return "missing";
  if (custom.appearance === appearance || custom.variants?.[appearance]) {
    return "ok";
  }
  return "unsupported_appearance";
}

export function validateThemeConfigReferences(
  config: ThemeConfig,
): string | null {
  for (const [appearance, id] of [
    ["light", config.lightThemeId],
    ["dark", config.darkThemeId],
  ] as const) {
    const status = themeSupportsAppearance(id, appearance, config.customThemes);
    if (status === "missing") {
      return `Theme "${id}" does not exist`;
    }
    if (status === "unsupported_appearance") {
      return `Theme "${id}" does not support ${appearance} appearance`;
    }
  }
  return null;
}

export function normalizeThemeConfig(raw: unknown): ThemeConfig {
  const parsed = themeConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return { ...DEFAULT_THEME_CONFIG, customThemes: [] };
  }
  const config = parsed.data;
  const lightThemeId =
    themeSupportsAppearance(
      config.lightThemeId,
      "light",
      config.customThemes,
    ) === "ok"
      ? config.lightThemeId
      : "default";
  const darkThemeId =
    themeSupportsAppearance(
      config.darkThemeId,
      "dark",
      config.customThemes,
    ) === "ok"
      ? config.darkThemeId
      : "default";
  return {
    lightThemeId,
    darkThemeId,
    customThemes: config.customThemes,
  };
}
