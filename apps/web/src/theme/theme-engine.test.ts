import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_THEME_IDS,
  BUILTIN_THEME_POLARITIES,
  themeColorsSchema,
} from "@concord/contracts";
import { contrastRatio, deriveThemeColors, parseColorToHex } from "./color";
import {
  BUILTIN_THEMES,
  CONCORD_DEFAULT_DARK,
  CONCORD_DEFAULT_LIGHT,
  THEME_CSS_VAR_MAP,
} from "./palettes";
import { exportConcordTheme, parseImportedTheme } from "./import-export";

describe("color math and theme derivation", () => {
  it("parses short hex, alpha hex, and color() syntax with alpha compositing", () => {
    expect(parseColorToHex("#fff")).toBe("#ffffff");
    expect(parseColorToHex("#0f172a")).toBe("#0f172a");
    expect(parseColorToHex("#ffffff80", "#000000")).toBe("#808080");
    expect(parseColorToHex("color(srgb 1 0 0)")).toBe("#ff0000");
    expect(parseColorToHex("rgb(100% 0% 0% / 50%)")).toBe("#800000");
    expect(parseColorToHex("rgb(1.2.3 0 0)")).toBeNull();
    expect(parseColorToHex("color(display-p3 0 0 1)")).toMatch(
      /^#[0-9a-f]{6}$/,
    );
    expect(parseColorToHex("not-a-color")).toBeNull();
  });

  it("derives valid WCAG AA contrast-safe 30-token palettes for light and dark", () => {
    const seeds = [
      { appearance: "dark" as const, bg: "#1e1e2e", accent: "#cba6f7" },
      { appearance: "dark" as const, bg: "#002b36", accent: "#268bd2" },
      { appearance: "light" as const, bg: "#eff1f5", accent: "#8839ef" },
      { appearance: "light" as const, bg: "#fdf6e3", accent: "#b58900" },
      { appearance: "light" as const, bg: "#1a1b26", accent: "#7aa2f7" },
      { appearance: "dark" as const, bg: "#f8f9fb", accent: "#1d4ed8" },
    ];
    for (const seed of seeds) {
      const colors = deriveThemeColors(seed.appearance, seed.bg, seed.accent);
      expect(themeColorsSchema.safeParse(colors).success).toBe(true);
      expect(
        contrastRatio(colors.foreground, colors.background),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.cardForeground, colors.card),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.sidebarForeground, colors.sidebar),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.primaryForeground, colors.primary),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.mutedForeground, colors.background),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(colors.border, colors.background),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(colors.input, colors.background),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(colors.sidebarBorder, colors.sidebar),
      ).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("built-in programmer presets", () => {
  it("covers all 9 built-in IDs with valid 30-token palettes meeting WCAG AA contrast", () => {
    expect(BUILTIN_THEMES.map((t) => t.id)).toEqual([...BUILTIN_THEME_IDS]);
    expect(Object.keys(THEME_CSS_VAR_MAP)).toHaveLength(30);

    for (const preset of BUILTIN_THEMES) {
      const actualPolarities = [
        ...(preset.light ? ["light"] : []),
        ...(preset.dark ? ["dark"] : []),
      ];
      expect(actualPolarities).toEqual([
        ...BUILTIN_THEME_POLARITIES[preset.id],
      ]);
      for (const polarity of ["light", "dark"] as const) {
        const palette = preset[polarity];
        if (!palette) continue;
        expect(
          themeColorsSchema.safeParse(palette).success,
          `${preset.id} ${polarity} schema`,
        ).toBe(true);
        expect(
          contrastRatio(palette.foreground, palette.background),
          `${preset.id} ${polarity} fg/bg`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(palette.cardForeground, palette.card),
          `${preset.id} ${polarity} cardFg/card`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(palette.sidebarForeground, palette.sidebar),
          `${preset.id} ${polarity} sidebarFg/sidebar`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(palette.primaryForeground, palette.primary),
          `${preset.id} ${polarity} primaryFg/primary`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(palette.mutedForeground, palette.background),
          `${preset.id} ${polarity} mutedFg/bg`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });
  it("distinguishes default input borders from form surfaces", () => {
    for (const palette of [CONCORD_DEFAULT_LIGHT, CONCORD_DEFAULT_DARK]) {
      for (const surface of [
        palette.background,
        palette.card,
        palette.popover,
        palette.muted,
      ]) {
        expect(contrastRatio(palette.input, surface)).toBeGreaterThanOrEqual(3);
      }
    }
  });
  it("keeps CONCORD_DEFAULT_LIGHT and CONCORD_DEFAULT_DARK in sync with styles.css", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const parseBlock = (selector: string) => {
      const match = css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`));
      expect(match).not.toBeNull();
      const map = new Map<string, string>();
      for (const line of match![1]!.split(";")) {
        const pair = /^\s*(--[a-z0-9-]+)\s*:\s*(#[0-9a-f]{6})\s*$/i.exec(line);
        if (pair) map.set(pair[1]!, pair[2]!.toLowerCase());
      }
      return map;
    };
    const rootVars = parseBlock(":root");
    const darkVars = parseBlock("\\.dark");
    for (const [key, cssVar] of Object.entries(THEME_CSS_VAR_MAP)) {
      expect(
        CONCORD_DEFAULT_LIGHT[key as keyof typeof CONCORD_DEFAULT_LIGHT],
      ).toBe(rootVars.get(cssVar));
      expect(
        CONCORD_DEFAULT_DARK[key as keyof typeof CONCORD_DEFAULT_DARK],
      ).toBe(darkVars.get(cssVar));
    }
  });
});

describe("VS Code and Concord JSON theme importer", () => {
  it("imports VS Code JSONC themes with comments, trailing commas, and alpha colors", () => {
    const vscodeJsonc = `{
      // Sample VS Code theme with comments and trailing commas
      "name": "Tokyo Storm Custom",
      "type": "dark",
      "colors": {
        "editor.background": "#24283b",
        "editor.foreground": "#c0caf5",
        "sideBar.background": "#1f2335",
        "sideBar.foreground": "#a9b1d6",
        "button.background": "#7aa2f7",
        "focusBorder": "#7aa2f780",
        "editorError.foreground": "#f7768e",
        "editorWarning.foreground": "#e0af68",
        "gitDecoration.addedResourceForeground": "#9ece6a",
      },
    }`;
    const result = parseImportedTheme(vscodeJsonc, []);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.source).toBe("vscode");
    expect(result.theme.id).toBe("tokyo-storm-custom");
    expect(result.theme.appearance).toBe("dark");
    expect(result.theme.colors.background).toBe("#24283b");
    expect(result.theme.colors.sidebar).toBe("#1f2335");
    expect(parseImportedTheme(`${vscodeJsonc} /* unfinished`, []).ok).toBe(
      false,
    );
    expect(themeColorsSchema.safeParse(result.theme.colors).success).toBe(true);
    expect(
      contrastRatio(
        result.theme.colors.primaryForeground,
        result.theme.colors.primary,
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("round-trips exported Concord theme JSON and avoids ID collisions", () => {
    const base = deriveThemeColors("light", "#fdf6e3", "#268bd2");
    const exported = exportConcordTheme({
      id: "solarized-custom",
      name: "Solarized Custom",
      appearance: "light",
      colors: base,
      managed: true,
    });
    const reimported = parseImportedTheme(exported, ["solarized-custom"]);
    expect(reimported.ok).toBe(true);
    if (!reimported.ok) return;
    expect(reimported.source).toBe("concord");
    expect(reimported.theme.id).toBe("solarized-custom-2");
    expect(reimported.theme.colors).toEqual(base);
  });

  it("returns actionable errors for invalid JSON or empty color maps", () => {
    expect(parseImportedTheme("{ bad json", []).ok).toBe(false);
    expect(parseImportedTheme("{}", []).ok).toBe(false);
    expect(parseImportedTheme('{"colors":{"foo":"not-a-color"}}', []).ok).toBe(
      false,
    );
  });
});
