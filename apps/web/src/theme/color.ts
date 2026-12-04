import type { ThemeAppearance, ThemeColors } from "@concord/contracts";

type Rgb = { r: number; g: number; b: number };
type Rgba = Rgb & { a: number };
type Oklch = { l: number; c: number; h: number };

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function toHexByte(channel: number): string {
  return clamp(Math.round(channel * 255), 0, 255)
    .toString(16)
    .padStart(2, "0");
}

export function rgbToHex({ r, g, b }: Rgb): string {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

export function hexToRgb(hex: string): Rgb | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const raw = match[1]!;
  return {
    r: Number.parseInt(raw.slice(0, 2), 16) / 255,
    g: Number.parseInt(raw.slice(2, 4), 16) / 255,
    b: Number.parseInt(raw.slice(4, 6), 16) / 255,
  };
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  const clamped = clamp(c, 0, 1);
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

function linearP3ToLinearSrgb({ r, g, b }: Rgb): Rgb {
  return {
    r: 1.2249401 * r - 0.2249401 * g,
    g: -0.0420569 * r + 1.0420569 * g,
    b: -0.0196376 * r - 0.0786361 * g + 1.0982737 * b,
  };
}

function parseRgba(input: string): Rgba | null {
  const trimmed = input.trim();
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(
    trimmed,
  );
  if (hexMatch) {
    const raw = hexMatch[1]!;
    if (raw.length === 3 || raw.length === 4) {
      const r = Number.parseInt(raw[0]! + raw[0]!, 16) / 255;
      const g = Number.parseInt(raw[1]! + raw[1]!, 16) / 255;
      const b = Number.parseInt(raw[2]! + raw[2]!, 16) / 255;
      const a =
        raw.length === 4 ? Number.parseInt(raw[3]! + raw[3]!, 16) / 255 : 1;
      return { r, g, b, a };
    }
    const r = Number.parseInt(raw.slice(0, 2), 16) / 255;
    const g = Number.parseInt(raw.slice(2, 4), 16) / 255;
    const b = Number.parseInt(raw.slice(4, 6), 16) / 255;
    const a = raw.length === 8 ? Number.parseInt(raw.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  const colorFnMatch =
    /^color\(\s*(srgb|display-p3)\s+([0-9.+-]+%?)\s+([0-9.+-]+%?)\s+([0-9.+-]+%?)(?:\s*\/\s*([0-9.+-]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (colorFnMatch) {
    const space = colorFnMatch[1]!.toLowerCase();
    const parseUnit = (raw: string) =>
      raw.endsWith("%") ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
    const c1 = parseUnit(colorFnMatch[2]!);
    const c2 = parseUnit(colorFnMatch[3]!);
    const c3 = parseUnit(colorFnMatch[4]!);
    const a = colorFnMatch[5] ? clamp(parseUnit(colorFnMatch[5]), 0, 1) : 1;
    if ([c1, c2, c3, a].some((n) => Number.isNaN(n))) return null;
    if (space === "display-p3") {
      const lin = linearP3ToLinearSrgb({
        r: srgbToLinear(clamp(c1, 0, 1)),
        g: srgbToLinear(clamp(c2, 0, 1)),
        b: srgbToLinear(clamp(c3, 0, 1)),
      });
      return {
        r: linearToSrgb(lin.r),
        g: linearToSrgb(lin.g),
        b: linearToSrgb(lin.b),
        a,
      };
    }
    return { r: clamp(c1, 0, 1), g: clamp(c2, 0, 1), b: clamp(c3, 0, 1), a };
  }

  const rgbFnMatch =
    /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (rgbFnMatch) {
    const r = clamp(Number.parseFloat(rgbFnMatch[1]!) / 255, 0, 1);
    const g = clamp(Number.parseFloat(rgbFnMatch[2]!) / 255, 0, 1);
    const b = clamp(Number.parseFloat(rgbFnMatch[3]!) / 255, 0, 1);
    const rawA = rgbFnMatch[4];
    const a = rawA
      ? clamp(
          rawA.endsWith("%")
            ? Number.parseFloat(rawA) / 100
            : Number.parseFloat(rawA),
          0,
          1,
        )
      : 1;
    if ([r, g, b, a].some((n) => Number.isNaN(n))) return null;
    return { r, g, b, a };
  }

  return null;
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

export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function hexToOklch(hex: string): Oklch {
  const rgb = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bLab = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const c = Math.sqrt(a * a + bLab * bLab);
  const h = c < 1e-6 ? 0 : ((Math.atan2(bLab, a) * 180) / Math.PI + 360) % 360;
  return { l: clamp(L, 0, 1), c, h };
}

export function oklchToHex({ l, c, h }: Oklch): string {
  const L = clamp(l, 0, 1);
  const C = Math.max(0, c);
  const rad = (h * Math.PI) / 180;
  const a = C * Math.cos(rad);
  const bLab = C * Math.sin(rad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * bLab;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * bLab;
  const s_ = L - 0.0894841775 * a - 1.291485548 * bLab;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const r = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const b = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  return rgbToHex({
    r: linearToSrgb(r),
    g: linearToSrgb(g),
    b: linearToSrgb(b),
  });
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
