import {
  BUILTIN_THEME_IDS,
  MAX_THEME_NAME_LENGTH,
  customThemeSchema,
  isBuiltinThemeId,
  type CustomTheme,
  type ThemeAppearance,
  type ThemeColors,
} from "@concord/contracts";
import {
  deriveThemeColors,
  ensureContrast,
  parseColorToHex,
  pickReadableForeground,
  relativeLuminance,
} from "./color";

export function slugifyThemeId(
  name: string,
  existingIds: readonly string[],
): string {
  const used = new Set<string>([...BUILTIN_THEME_IDS, ...existingIds]);
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "custom-theme";

  const candidate = isBuiltinThemeId(base) ? `${base}-custom` : base;
  if (!used.has(candidate)) return candidate;

  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const next = `${candidate.slice(0, 44)}-${suffix}`;
    if (!used.has(next)) return next;
  }
  return `custom-${Date.now().toString(36).slice(-8)}`;
}

function scanJsonText(
  input: string,
  onOutsideChar: (
    index: number,
    ch: string,
  ) => { skipTo?: number; drop?: boolean },
): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    const action = onOutsideChar(i, ch);
    if (action.skipTo !== undefined) {
      i = action.skipTo;
      continue;
    }
    if (!action.drop) out += ch;
    i += 1;
  }
  return out;
}

export function stripJsonc(input: string): string {
  const withoutComments = scanJsonText(input, (i, ch) => {
    const next = input[i + 1];
    if (ch === "/" && next === "/") {
      let end = i + 2;
      while (end < input.length && input[end] !== "\n") end += 1;
      return { skipTo: end };
    }
    if (ch === "/" && next === "*") {
      let end = i + 2;
      while (
        end < input.length &&
        !(input[end] === "*" && input[end + 1] === "/")
      ) {
        end += 1;
      }
      return { skipTo: end + 2 };
    }
    return {};
  });

  return scanJsonText(withoutComments, (i, ch) => {
    if (ch !== ",") return {};
    let k = i + 1;
    while (k < withoutComments.length && /\s/.test(withoutComments[k]!)) k += 1;
    return withoutComments[k] === "}" || withoutComments[k] === "]"
      ? { drop: true }
      : {};
  });
}

export function exportConcordTheme(theme: CustomTheme): string {
  return JSON.stringify({ version: 1, ...theme }, null, 2);
}

type ImportResult =
  | { ok: true; theme: CustomTheme; source: "concord" | "vscode" }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstColor(
  map: Record<string, unknown>,
  keys: readonly string[],
  backdrop: string,
): string | null {
  for (const key of keys) {
    const raw = map[key];
    if (typeof raw === "string") {
      const hex = parseColorToHex(raw, backdrop);
      if (hex) return hex;
    }
  }
  return null;
}

function parseConcordTheme(
  parsed: Record<string, unknown>,
  existingIds: readonly string[],
  fallbackName: string,
): ImportResult {
  const { version: _v, ...rest } = parsed;
  const rawName =
    typeof rest.name === "string" && rest.name.trim()
      ? rest.name.trim().slice(0, MAX_THEME_NAME_LENGTH)
      : fallbackName;
  const rawId =
    typeof rest.id === "string"
      ? rest.id
      : slugifyThemeId(rawName, existingIds);
  const id =
    existingIds.includes(rawId) || isBuiltinThemeId(rawId)
      ? slugifyThemeId(rawName, existingIds)
      : rawId;

  const validated = customThemeSchema.safeParse({
    ...rest,
    id,
    name: rawName,
  });
  if (!validated.success) {
    return {
      ok: false,
      error: `Invalid Concord theme file: ${validated.error.issues[0]?.message ?? "schema mismatch"}`,
    };
  }
  return { ok: true, theme: validated.data, source: "concord" };
}

function parseVsCodeTheme(
  parsed: Record<string, unknown>,
  existingIds: readonly string[],
  fallbackName: string,
): ImportResult {
  const colorsMap = isPlainObject(parsed.colors) ? parsed.colors : null;
  const hasUsableColor =
    colorsMap !== null &&
    Object.values(colorsMap).some(
      (value) => typeof value === "string" && parseColorToHex(value) !== null,
    );
  if (!colorsMap || !hasUsableColor) {
    return {
      ok: false,
      error:
        'No usable color definitions found. Expected a VS Code color theme with valid hex colors in "colors" or a Concord v1 theme file.',
    };
  }

  const rawType = typeof parsed.type === "string" ? parsed.type : "";
  const typeIsLight = rawType === "light" || rawType === "hcLight";
  const typeIsDark = rawType === "dark" || rawType === "hcDark";
  const initialBackdrop = typeIsLight ? "#f8f9fb" : "#1e1e2e";
  const rawBg = firstColor(
    colorsMap,
    ["editor.background", "workbench.colorCustomizations.editor.background"],
    initialBackdrop,
  );
  let appearance: ThemeAppearance;
  if (typeIsLight) {
    appearance = "light";
  } else if (typeIsDark) {
    appearance = "dark";
  } else if (rawBg) {
    appearance = relativeLuminance(rawBg) > 0.35 ? "light" : "dark";
  } else {
    appearance = "dark";
  }

  const defaultBg = appearance === "dark" ? "#1e1e2e" : "#f8f9fb";
  const defaultAccent = appearance === "dark" ? "#60a5fa" : "#1d4ed8";

  const seedBg = rawBg ?? defaultBg;
  const seedAccent =
    firstColor(
      colorsMap,
      [
        "button.background",
        "focusBorder",
        "activityBarBadge.background",
        "textLink.foreground",
        "statusBar.background",
      ],
      seedBg,
    ) ?? defaultAccent;

  const base = deriveThemeColors(appearance, seedBg, seedAccent);
  const isDark = appearance === "dark";

  const background = seedBg;
  const card =
    firstColor(
      colorsMap,
      ["editorWidget.background", "editorGroupHeader.tabsBackground"],
      background,
    ) ?? base.card;
  const popover =
    firstColor(
      colorsMap,
      ["menu.background", "dropdown.background", "editorWidget.background"],
      background,
    ) ?? card;
  const sidebar =
    firstColor(
      colorsMap,
      ["sideBar.background", "activityBar.background"],
      background,
    ) ?? base.sidebar;
  const border =
    firstColor(
      colorsMap,
      ["panel.border", "editorGroup.border", "widget.border"],
      background,
    ) ?? base.border;
  const input =
    firstColor(
      colorsMap,
      ["input.border", "dropdown.border", "panel.border"],
      background,
    ) ?? base.input;
  const secondary =
    firstColor(
      colorsMap,
      [
        "button.secondaryBackground",
        "sideBarSectionHeader.background",
        "input.background",
      ],
      background,
    ) ?? base.secondary;
  const accent =
    firstColor(
      colorsMap,
      ["list.hoverBackground", "list.activeSelectionBackground"],
      background,
    ) ?? base.accent;
  const sidebarAccent =
    firstColor(
      colorsMap,
      ["list.activeSelectionBackground", "list.hoverBackground"],
      sidebar,
    ) ?? base.sidebarAccent;
  const sidebarBorder =
    firstColor(colorsMap, ["sideBar.border", "panel.border"], sidebar) ??
    base.sidebarBorder;

  const rawFg = firstColor(
    colorsMap,
    ["editor.foreground", "foreground"],
    background,
  );
  const foreground = rawFg
    ? ensureContrast(rawFg, background, 4.5, isDark)
    : base.foreground;
  const cardForeground = ensureContrast(foreground, card, 4.5, isDark);
  const popoverForeground = ensureContrast(foreground, popover, 4.5, isDark);
  const secondaryForeground = ensureContrast(
    foreground,
    secondary,
    4.5,
    isDark,
  );
  const accentForeground = ensureContrast(foreground, accent, 4.5, isDark);

  const rawSidebarFg = firstColor(
    colorsMap,
    ["sideBar.foreground", "editor.foreground"],
    sidebar,
  );
  const sidebarForeground = rawSidebarFg
    ? ensureContrast(rawSidebarFg, sidebar, 4.5, isDark)
    : ensureContrast(foreground, sidebar, 4.5, isDark);
  const sidebarAccentForeground = ensureContrast(
    sidebarForeground,
    sidebarAccent,
    4.5,
    isDark,
  );

  const rawMutedFg = firstColor(
    colorsMap,
    [
      "descriptionForeground",
      "editorLineNumber.foreground",
      "tab.inactiveForeground",
    ],
    background,
  );
  const mutedForeground = rawMutedFg
    ? ensureContrast(rawMutedFg, background, 3.5, isDark)
    : base.mutedForeground;

  const primary = seedAccent;
  const primaryForeground = pickReadableForeground(primary, 4.5);
  const ring = firstColor(colorsMap, ["focusBorder"], background) ?? primary;

  const rawError = firstColor(
    colorsMap,
    ["editorError.foreground", "errorForeground"],
    background,
  );
  const rawWarning = firstColor(
    colorsMap,
    ["editorWarning.foreground", "list.warningForeground"],
    background,
  );
  const rawSuccess = firstColor(
    colorsMap,
    ["gitDecoration.addedResourceForeground", "testing.iconPassed"],
    background,
  );

  const destructive = rawError
    ? ensureContrast(rawError, background, 4.5, isDark)
    : base.destructive;
  const warning = rawWarning
    ? ensureContrast(rawWarning, background, 4.5, isDark)
    : base.warning;
  const success = rawSuccess
    ? ensureContrast(rawSuccess, background, 4.5, isDark)
    : base.success;

  const colors: ThemeColors = {
    background,
    foreground,
    card,
    cardForeground,
    popover,
    popoverForeground,
    border,
    input,
    ring,
    primary,
    primaryForeground,
    secondary,
    secondaryForeground,
    muted: base.muted,
    mutedForeground,
    accent,
    accentForeground,
    destructive,
    success,
    warning,
    pin: warning,
    pinSurface: base.pinSurface,
    sidebar,
    sidebarForeground,
    sidebarPrimary: primary,
    sidebarPrimaryForeground: primaryForeground,
    sidebarAccent,
    sidebarAccentForeground,
    sidebarBorder,
    sidebarRing: ring,
  };

  const name = (
    typeof parsed.name === "string" && parsed.name.trim()
      ? parsed.name.trim()
      : fallbackName
  ).slice(0, MAX_THEME_NAME_LENGTH);
  const id = slugifyThemeId(name, existingIds);

  const validated = customThemeSchema.safeParse({
    id,
    name,
    appearance,
    colors,
  });
  if (!validated.success) {
    return {
      ok: false,
      error: `Imported theme failed validation: ${validated.error.issues[0]?.message ?? "invalid theme"}`,
    };
  }

  return { ok: true, theme: validated.data, source: "vscode" };
}

export function parseImportedTheme(
  rawText: string,
  existingIds: readonly string[],
  fallbackName = "Imported Theme",
): ImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste or upload a JSON theme file." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonc(trimmed));
  } catch {
    return {
      ok: false,
      error: "Could not parse JSON. Check for syntax errors in the theme file.",
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: "Theme file must be a JSON object." };
  }

  if (parsed.version === 1 && isPlainObject(parsed.colors)) {
    return parseConcordTheme(parsed, existingIds, fallbackName);
  }
  return parseVsCodeTheme(parsed, existingIds, fallbackName);
}
