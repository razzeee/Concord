import { useEffect, useState } from "react";
import {
  MAX_THEME_NAME_LENGTH,
  type CustomTheme,
  type ThemeAppearance,
  type ThemeColorKey,
  type ThemeColors,
} from "@concord/contracts";
import {
  ChevronDownIcon,
  MoonIcon,
  PlusIcon,
  RotateCcwIcon,
  SunIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { deriveThemeColors, parseColorToHex } from "@/theme/color";
import { slugifyThemeId } from "@/theme/import-export";
import { THEME_TOKEN_GROUPS } from "@/theme/palettes";
import type { ThemePreviewOverride } from "@/theme";

const QUICK_BG_SWATCHES: Record<ThemeAppearance, readonly { label: string; hex: string }[]> = {
  dark: [
    { label: "Slate", hex: "#0e1116" },
    { label: "Mocha", hex: "#1e1e2e" },
    { label: "Tokyo", hex: "#1a1b26" },
    { label: "Gruvbox", hex: "#282828" },
    { label: "Nord", hex: "#2e3440" },
    { label: "Solarized", hex: "#002b36" },
    { label: "Pine", hex: "#191724" },
  ],
  light: [
    { label: "Paper", hex: "#f8f9fb" },
    { label: "Latte", hex: "#eff1f5" },
    { label: "Parchment", hex: "#fbf1c7" },
    { label: "Solarized", hex: "#fdf6e3" },
    { label: "Dawn", hex: "#faf4ed" },
    { label: "Snow", hex: "#eceff4" },
  ],
};

const QUICK_ACCENT_SWATCHES: readonly { label: string; hex: string }[] = [
  { label: "Blue", hex: "#3b82f6" },
  { label: "Mauve", hex: "#cba6f7" },
  { label: "Violet", hex: "#8839ef" },
  { label: "Teal", hex: "#2aa198" },
  { label: "Amber", hex: "#fabd2f" },
  { label: "Rose", hex: "#eb6f92" },
  { label: "Emerald", hex: "#10b981" },
  { label: "Rust", hex: "#af3a03" },
];

function ColorTokenInput({
  id,
  label,
  value,
  defaultValue,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  defaultValue?: string;
  onChange: (nextHex: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const displayed = draft ?? value;

  const commitText = (raw: string) => {
    const parsed = parseColorToHex(raw);
    if (parsed) {
      setDraft(null);
      onChange(parsed);
    } else {
      setDraft(raw);
    }
  };

  return (
    <div className="flex items-center justify-between gap-2">
      <Label htmlFor={id} className="truncate text-xs font-normal text-foreground">
        {label}
      </Label>
      <div className="flex shrink-0 items-center gap-1.5">
        <input
          type="color"
          aria-label={`${label} color picker`}
          value={value}
          onChange={(e) => {
            setDraft(null);
            onChange(e.target.value.toLowerCase());
          }}
          className="h-7 w-7 cursor-pointer rounded border border-border bg-transparent p-0.5"
        />
        <Input
          id={id}
          value={displayed}
          onChange={(e) => commitText(e.target.value)}
          onBlur={() => setDraft(null)}
          spellCheck={false}
          className="h-7 w-22 font-mono text-xs"
        />
        {defaultValue && defaultValue !== value ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            aria-label={`Reset ${label}`}
            title={`Reset ${label}`}
            onClick={() => onChange(defaultValue)}
          >
            <RotateCcwIcon className="size-3" />
          </Button>
        ) : (
          <span className="w-6 shrink-0" />
        )}
      </div>
    </div>
  );
}

export function ThemeEditorPanel({
  initialTheme,
  defaultAppearance,
  existingIds,
  isSaving,
  onPreviewChange,
  onSave,
  onCancel,
}: {
  initialTheme: CustomTheme | null;
  defaultAppearance: ThemeAppearance;
  existingIds: readonly string[];
  isSaving: boolean;
  onPreviewChange: (preview: ThemePreviewOverride | null) => void;
  onSave: (theme: CustomTheme) => void;
  onCancel: () => void;
}) {
  const isEditing = Boolean(initialTheme);
  const [name, setName] = useState(initialTheme?.name ?? "My Theme");
  const [baseAppearance, setBaseAppearance] = useState<ThemeAppearance>(
    initialTheme?.appearance ?? defaultAppearance,
  );
  const [activePolarity, setActivePolarity] = useState<ThemeAppearance>(
    initialTheme?.appearance ?? defaultAppearance,
  );
  const [managed, setManaged] = useState<boolean>(
    initialTheme ? Boolean(initialTheme.managed) : true,
  );
  const [tab, setTab] = useState<"simple" | "advanced">(
    initialTheme && !initialTheme.managed ? "advanced" : "simple",
  );

  const initialDark =
    initialTheme?.appearance === "dark"
      ? initialTheme.colors
      : initialTheme?.variants?.dark ?? null;
  const initialLight =
    initialTheme?.appearance === "light"
      ? initialTheme.colors
      : initialTheme?.variants?.light ?? null;

  const [palettes, setPalettes] = useState<{
    light: ThemeColors | null;
    dark: ThemeColors | null;
  }>(() => ({
    light:
      initialLight ??
      (defaultAppearance === "light" && !initialTheme
        ? deriveThemeColors("light", "#f8f9fb", "#1d4ed8")
        : null),
    dark:
      initialDark ??
      (defaultAppearance === "dark" && !initialTheme
        ? deriveThemeColors("dark", "#1e1e2e", "#cba6f7")
        : null),
  }));

  const [baselinePalettes] = useState(() => palettes);

  const activeColors =
    palettes[activePolarity] ??
    deriveThemeColors(
      activePolarity,
      activePolarity === "dark" ? "#1e1e2e" : "#f8f9fb",
      activePolarity === "dark" ? "#cba6f7" : "#1d4ed8",
    );

  // Sync live preview to the external themeController while editor is mounted.
  useEffect(() => {
    onPreviewChange({
      id: initialTheme?.id ?? "custom-preview",
      appearance: activePolarity,
      colors: activeColors,
    });
  }, [activePolarity, activeColors, initialTheme?.id, onPreviewChange]);

  useEffect(() => {
    return () => {
      onPreviewChange(null);
    };
  }, [onPreviewChange]);

  const oppositePolarity: ThemeAppearance =
    baseAppearance === "dark" ? "light" : "dark";
  const hasOppositeVariant = Boolean(palettes[oppositePolarity]);

  const updateActiveColors = (next: ThemeColors, nextManaged: boolean) => {
    setManaged(nextManaged);
    setPalettes((prev) => ({
      ...prev,
      [activePolarity]: next,
    }));
  };

  const handleSimpleSeedChange = (
    field: "background" | "accent",
    hex: string,
  ) => {
    const nextBg = field === "background" ? hex : activeColors.background;
    const nextAccent = field === "accent" ? hex : activeColors.primary;
    updateActiveColors(
      deriveThemeColors(activePolarity, nextBg, nextAccent),
      true,
    );
  };

  const handleTokenChange = (key: ThemeColorKey, hex: string) => {
    updateActiveColors({ ...activeColors, [key]: hex }, false);
  };

  const handleSwitchPolarity = (next: ThemeAppearance) => {
    if (!palettes[next]) {
      const seedBg = next === "dark" ? "#1e1e2e" : "#f8f9fb";
      const seedAccent = activeColors.primary;
      const derived = deriveThemeColors(next, seedBg, seedAccent);
      if (!isEditing && !hasOppositeVariant) {
        // Switching polarity on a brand-new single-polarity theme replaces the base polarity.
        setBaseAppearance(next);
        setPalettes({
          light: next === "light" ? derived : null,
          dark: next === "dark" ? derived : null,
        });
      } else {
        setPalettes((prev) => ({ ...prev, [next]: derived }));
      }
    }
    setActivePolarity(next);
  };

  const handleAddOppositeVariant = () => {
    const seedBg = oppositePolarity === "dark" ? "#1e1e2e" : "#f8f9fb";
    const derived = deriveThemeColors(
      oppositePolarity,
      seedBg,
      activeColors.primary,
    );
    setPalettes((prev) => ({ ...prev, [oppositePolarity]: derived }));
    setActivePolarity(oppositePolarity);
  };

  const handleRemoveOppositeVariant = () => {
    setPalettes((prev) => ({ ...prev, [oppositePolarity]: null }));
    setActivePolarity(baseAppearance);
  };

  const handleSave = () => {
    const trimmedName = name.trim() || "Custom Theme";
    const baseColors = palettes[baseAppearance];
    if (!baseColors) return;
    const otherColors = palettes[oppositePolarity];
    const id =
      initialTheme?.id ?? slugifyThemeId(trimmedName, existingIds);

    const nextTheme: CustomTheme = {
      id,
      name: trimmedName.slice(0, MAX_THEME_NAME_LENGTH),
      appearance: baseAppearance,
      colors: baseColors,
      ...(otherColors ? { variants: { [oppositePolarity]: otherColors } } : {}),
      managed,
    };
    onSave(nextTheme);
  };

  const baselineForActive =
    baselinePalettes[activePolarity] ??
    deriveThemeColors(
      activePolarity,
      activeColors.background,
      activeColors.primary,
    );

  return (
    <aside
      role="dialog"
      aria-label="Theme editor"
      className="fixed inset-x-0 bottom-0 z-50 flex max-h-[82dvh] flex-col border-t border-border bg-card text-card-foreground shadow-2xl sm:inset-x-auto sm:right-4 sm:bottom-4 sm:max-h-[calc(100dvh-5rem)] sm:w-[24rem] sm:rounded-xl sm:border"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">
            {isEditing ? "Edit theme" : "New custom theme"}
          </h2>
          <p className="text-xs text-muted-foreground">
            Changes preview live behind this panel.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close theme editor"
          onClick={onCancel}
        >
          <XIcon className="size-4" />
        </Button>
      </div>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="theme-editor-name" className="text-xs">
            Theme name
          </Label>
          <Input
            id="theme-editor-name"
            value={name}
            maxLength={MAX_THEME_NAME_LENGTH}
            onChange={(e) => setName(e.target.value)}
            placeholder="My custom theme"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">Polarity</span>
            {hasOppositeVariant ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-destructive"
                onClick={handleRemoveOppositeVariant}
              >
                <Trash2Icon data-icon="inline-start" className="size-3" />
                Remove {oppositePolarity} variant
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={handleAddOppositeVariant}
              >
                <PlusIcon data-icon="inline-start" className="size-3" />
                Add {oppositePolarity} variant
              </Button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {(["light", "dark"] as const).map((polarity) => {
              const Icon = polarity === "light" ? SunIcon : MoonIcon;
              const isSelected = activePolarity === polarity;
              const isConfigured = Boolean(palettes[polarity]);
              return (
                <Button
                  key={polarity}
                  type="button"
                  size="sm"
                  variant={isSelected ? "default" : "outline"}
                  onClick={() => handleSwitchPolarity(polarity)}
                  className="justify-center gap-1.5 capitalize"
                >
                  <Icon className="size-3.5" />
                  <span>{polarity}</span>
                  {hasOppositeVariant && isConfigured ? (
                    <span className="text-[10px] opacity-75">•</span>
                  ) : null}
                </Button>
              );
            })}
          </div>
        </div>

        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next as "simple" | "advanced")}
        >
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="simple">Simple</TabsTrigger>
            <TabsTrigger value="advanced">Advanced</TabsTrigger>
          </TabsList>

          <TabsContent value="simple" className="mt-3 flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <ColorTokenInput
                id="theme-simple-bg"
                label="Background"
                value={activeColors.background}
                onChange={(hex) => handleSimpleSeedChange("background", hex)}
              />
              <div className="flex flex-wrap gap-1.5">
                {QUICK_BG_SWATCHES[activePolarity].map((swatch) => (
                  <button
                    key={swatch.hex}
                    type="button"
                    aria-label={`Background swatch ${swatch.label}`}
                    title={swatch.label}
                    onClick={() =>
                      handleSimpleSeedChange("background", swatch.hex)
                    }
                    className="size-6 rounded-md border border-border transition-transform hover:scale-105"
                    style={{ backgroundColor: swatch.hex }}
                  />
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <ColorTokenInput
                id="theme-simple-accent"
                label="Accent"
                value={activeColors.primary}
                onChange={(hex) => handleSimpleSeedChange("accent", hex)}
              />
              <div className="flex flex-wrap gap-1.5">
                {QUICK_ACCENT_SWATCHES.map((swatch) => (
                  <button
                    key={swatch.hex}
                    type="button"
                    aria-label={`Accent swatch ${swatch.label}`}
                    title={swatch.label}
                    onClick={() => handleSimpleSeedChange("accent", swatch.hex)}
                    className="size-6 rounded-md border border-border transition-transform hover:scale-105"
                    style={{ backgroundColor: swatch.hex }}
                  />
                ))}
              </div>
            </div>

            <p className="text-xs text-muted-foreground">
              Automatically derives all 30 surface, text, border, and sidebar
              tokens with WCAG AA contrast.
            </p>
          </TabsContent>

          <TabsContent value="advanced" className="mt-3 flex flex-col gap-2">
            {THEME_TOKEN_GROUPS.map((group, idx) => (
              <Collapsible
                key={group.id}
                defaultOpen={idx === 0}
                className="rounded-lg border border-border"
              >
                <CollapsibleTrigger className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium hover:bg-muted/50">
                  <span>{group.label}</span>
                  <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-2 border-t border-border px-3 py-2.5">
                  {group.tokens.map((token) => (
                    <ColorTokenInput
                      key={token.key}
                      id={`theme-token-${token.key}`}
                      label={token.label}
                      value={activeColors[token.key]}
                      defaultValue={baselineForActive[token.key]}
                      onChange={(hex) => handleTokenChange(token.key, hex)}
                    />
                  ))}
                </CollapsibleContent>
              </Collapsible>
            ))}
          </TabsContent>
        </Tabs>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isSaving}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={isSaving || !name.trim()}
          onClick={handleSave}
        >
          {isSaving ? "Saving…" : "Save theme"}
        </Button>
      </div>
    </aside>
  );
}
