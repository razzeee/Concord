import type { ThemeAppearance, ThemeColors } from "@concord/contracts";
import {
  formatHex,
  modeRgb,
  modeLrgb,
  modeOklch,
  modeP3,
  useMode as registerColorMode,
  wcagContrast,
  wcagLuminance,
} from "culori/fn";

const rgb = registerColorMode(modeRgb);
const oklch = registerColorMode(modeOklch);
registerColorMode(modeLrgb);
registerColorMode(modeP3);

type Rgb = { r: number; g: number; b: number };
type Rgba = Rgb & { a: number };
type Oklch = { l: number; c: number; h: number };

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function rgbToHex({ r, g, b }: Rgb): string {
  return formatHex({ mode: "rgb", r, g, b });
}

export function hexToRgb(hex: string): Rgb | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex.trim())) return null;
  const { r, g, b } = rgb(hex.trim())!;
  return { r, g, b };
}

function parseRgba(input: string): Rgba | null {
  const value = input.trim();
  if (!/^(?:#|rgba?\(|color\(\s*(?:srgb|display-p3)\s)/i.test(value))
    return null;
  const color = rgb(value);
  if (!color) return null;
  const { r, g, b, alpha = 1 } = color;
  if (![r, g, b, alpha].every(Number.isFinite)) return null;
  return {
    r: clamp(r, 0, 1),
    g: clamp(g, 0, 1),
    b: clamp(b, 0, 1),
    a: clamp(alpha, 0, 1),
  };
}

export function compositeOver(fg: Rgba, bgHex: string): Rgb {
  if (fg.a >= 0.999) return { r: fg.r, g: fg.g, b: fg.b };
  const bg = hexToRgb(bgHex) ?? { r: 0, g: 0, b: 0 };
  const alpha = clamp(fg.a, 0, 1);
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

export function parseColorToHex(
  input: string | undefined,
  backdropHex = "#000000",
): string | null {
  if (!input || typeof input !== "string") return null;
  const rgba = parseRgba(input);
  if (!rgba) return null;
  return rgbToHex(compositeOver(rgba, backdropHex));
}

function themeRgb(hex: string) {
  return { mode: "rgb" as const, ...(hexToRgb(hex) ?? { r: 0, g: 0, b: 0 }) };
}

export function relativeLuminance(hex: string): number {
  return wcagLuminance(themeRgb(hex));
}

export function contrastRatio(hexA: string, hexB: string): number {
  return wcagContrast(themeRgb(hexA), themeRgb(hexB));
}

export function hexToOklch(hex: string): Oklch {
  const { l, c, h = 0 } = oklch(themeRgb(hex));
  return { l, c, h };
}

export function oklchToHex({ l, c, h }: Oklch): string {
  return formatHex({ mode: "oklch", l: clamp(l, 0, 1), c: Math.max(0, c), h });
}

export function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const a = hexToRgb(hexA) ?? { r: 0, g: 0, b: 0 };
  const b = hexToRgb(hexB) ?? { r: 0, g: 0, b: 0 };
  const t = clamp(ratioB, 0, 1);
  return rgbToHex({
    r: a.r * (1 - t) + b.r * t,
    g: a.g * (1 - t) + b.g * t,
    b: a.b * (1 - t) + b.b * t,
  });
}

export function ensureContrast(
  fgHex: string,
  bgHex: string,
  minRatio: number,
  preferLight?: boolean,
): string {
  if (contrastRatio(fgHex, bgHex) >= minRatio) return fgHex;
  const bgLum = relativeLuminance(bgHex);
  const whiteRatio = contrastRatio("#ffffff", bgHex);
  const blackRatio = contrastRatio("#000000", bgHex);
  let goLight = preferLight ?? bgLum < 0.35;
  if (goLight && whiteRatio < minRatio && blackRatio > whiteRatio) {
    goLight = false;
  } else if (!goLight && blackRatio < minRatio && whiteRatio > blackRatio) {
    goLight = true;
  }
  const start = hexToOklch(fgHex);

  let low = 0;
  let high = 1;
  let best = goLight ? "#ffffff" : "#000000";
  for (let i = 0; i < 16; i += 1) {
    const mid = (low + high) / 2;
    const nextL = goLight ? start.l + (1 - start.l) * mid : start.l * (1 - mid);
    const nextC = start.c * (1 - mid * 0.5);
    const candidate = oklchToHex({ l: nextL, c: nextC, h: start.h });
    if (contrastRatio(candidate, bgHex) >= minRatio) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

export function pickReadableForeground(bgHex: string, minRatio = 4.5): string {
  const lightCandidate = "#ffffff";
  const darkCandidate = "#0a101d";
  const lightRatio = contrastRatio(lightCandidate, bgHex);
  const darkRatio = contrastRatio(darkCandidate, bgHex);
  if (lightRatio >= minRatio && lightRatio >= darkRatio) return lightCandidate;
  if (darkRatio >= minRatio) return darkCandidate;
  return lightRatio >= darkRatio ? "#ffffff" : "#000000";
}

export function deriveThemeColors(
  appearance: ThemeAppearance,
  backgroundInput: string,
  accentInput: string,
): ThemeColors {
  const defaultDark = appearance === "dark";
  const bgRaw =
    parseColorToHex(backgroundInput) ?? (defaultDark ? "#0e1116" : "#f8f9fb");
  const accentRaw =
    parseColorToHex(accentInput) ?? (defaultDark ? "#60a5fa" : "#1d4ed8");
  const isDark = relativeLuminance(bgRaw) < 0.35;

  const bgLch = hexToOklch(bgRaw);
  const accLch = hexToOklch(accentRaw);

  const background = bgRaw;
  const surfaceHue = bgLch.c > 0.008 ? bgLch.h : accLch.h;
  const surfaceChroma = clamp(bgLch.c, 0, isDark ? 0.035 : 0.025);

  const stepSurface = (deltaL: number, chromaScale = 1) =>
    oklchToHex({
      l: clamp(bgLch.l + deltaL, isDark ? 0.06 : 0.72, isDark ? 0.42 : 1),
      c: clamp(surfaceChroma * chromaScale, 0, 0.04),
      h: surfaceHue,
    });

  const card = isDark ? stepSurface(0.035) : stepSurface(0.025, 0.5);
  const popover = card;
  const secondary = isDark ? stepSurface(0.075, 1.1) : stepSurface(-0.045, 1.1);
  const muted = isDark ? stepSurface(0.05, 0.9) : stepSurface(-0.03, 0.9);
  const sidebar = isDark ? stepSurface(-0.025, 0.95) : stepSurface(-0.03, 1.05);

  const accentSurface = mixHex(
    isDark ? stepSurface(0.085) : stepSurface(-0.05),
    accentRaw,
    isDark ? 0.14 : 0.12,
  );
  const sidebarAccent = mixHex(
    isDark ? stepSurface(0.06) : stepSurface(-0.06),
    accentRaw,
    isDark ? 0.12 : 0.1,
  );

  const border = ensureContrast(
    isDark ? stepSurface(0.12, 1.15) : stepSurface(-0.1, 1.15),
    background,
    3,
    isDark,
  );
  const input = ensureContrast(
    isDark ? stepSurface(0.17, 1.15) : stepSurface(-0.16, 1.15),
    background,
    3,
    isDark,
  );
  const sidebarBorder = ensureContrast(
    isDark ? stepSurface(0.09, 1.1) : stepSurface(-0.09, 1.1),
    sidebar,
    3,
    isDark,
  );

  const rawFg = oklchToHex({
    l: isDark ? 0.93 : 0.21,
    c: clamp(surfaceChroma * 0.65, 0, 0.025),
    h: surfaceHue,
  });
  const foreground = ensureContrast(rawFg, background, 7, isDark);
  const cardForeground = ensureContrast(foreground, card, 4.5, isDark);
  const popoverForeground = ensureContrast(foreground, popover, 4.5, isDark);
  const secondaryForeground = ensureContrast(
    foreground,
    secondary,
    4.5,
    isDark,
  );
  const accentForeground = ensureContrast(
    foreground,
    accentSurface,
    4.5,
    isDark,
  );
  const sidebarForeground = ensureContrast(foreground, sidebar, 4.5, isDark);
  const sidebarAccentForeground = ensureContrast(
    foreground,
    sidebarAccent,
    4.5,
    isDark,
  );

  const rawMutedFg = oklchToHex({
    l: isDark ? 0.72 : 0.46,
    c: clamp(surfaceChroma * 0.85, 0, 0.03),
    h: surfaceHue,
  });
  const mutedForeground = ensureContrast(
    ensureContrast(rawMutedFg, background, 4.5, isDark),
    muted,
    4.5,
    isDark,
  );

  const primary = ensureContrast(
    accentRaw,
    background,
    isDark ? 4.5 : 3.5,
    isDark,
  );
  const primaryForeground = pickReadableForeground(primary, 4.5);

  const destructive = ensureContrast(
    isDark ? "#f87171" : "#c81e1e",
    background,
    4.5,
    isDark,
  );
  const success = ensureContrast(
    isDark ? "#4ade80" : "#15803d",
    background,
    4.5,
    isDark,
  );
  const warning = ensureContrast(
    isDark ? "#fbbf24" : "#b45309",
    background,
    4.5,
    isDark,
  );
  const pin = ensureContrast(
    isDark ? "#fbbf24" : "#9a5b07",
    background,
    4.5,
    isDark,
  );
  const pinSurface = isDark
    ? mixHex(background, "#fbbf24", 0.16)
    : mixHex(background, "#fde68a", 0.55);

  return {
    background,
    foreground,
    card,
    cardForeground,
    popover,
    popoverForeground,
    border,
    input,
    ring: primary,
    primary,
    primaryForeground,
    secondary,
    secondaryForeground,
    muted,
    mutedForeground,
    accent: accentSurface,
    accentForeground,
    destructive,
    success,
    warning,
    pin,
    pinSurface,
    sidebar,
    sidebarForeground,
    sidebarPrimary: primary,
    sidebarPrimaryForeground: primaryForeground,
    sidebarAccent,
    sidebarAccentForeground,
    sidebarBorder,
    sidebarRing: primary,
  };
}
