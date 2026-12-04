import type { ThemeAppearance, ThemeColors } from "@concord/contracts";
import { CheckIcon, MoonIcon, SunIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function ThemeWireframe({
  colors,
  className,
}: {
  colors: ThemeColors;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={cn(
        "flex h-20 w-full overflow-hidden rounded-md border text-[0px]",
        className,
      )}
      style={{
        backgroundColor: colors.background,
        borderColor: colors.border,
      }}
    >
      {/* Mini sidebar */}
      <div
        className="flex w-1/4 flex-col gap-1.5 border-r p-1.5"
        style={{
          backgroundColor: colors.sidebar,
          borderColor: colors.sidebarBorder,
        }}
      >
        <div
          className="h-1.5 w-3/4 rounded-full"
          style={{ backgroundColor: colors.sidebarPrimary }}
        />
        <div
          className="h-1.5 w-full rounded-sm"
          style={{ backgroundColor: colors.sidebarAccent }}
        />
        <div
          className="h-1 w-2/3 rounded-full opacity-55"
          style={{ backgroundColor: colors.sidebarForeground }}
        />
        <div
          className="mt-auto h-1 w-1/2 rounded-full opacity-40"
          style={{ backgroundColor: colors.sidebarForeground }}
        />
      </div>

      {/* Main area */}
      <div className="flex flex-1 flex-col gap-1.5 p-1.5">
        {/* Mini header */}
        <div className="flex items-center justify-between gap-1">
          <div
            className="h-1.5 w-1/3 rounded-full opacity-80"
            style={{ backgroundColor: colors.foreground }}
          />
          <div className="flex items-center gap-1">
            <span
              className="size-1.5 rounded-full"
              style={{ backgroundColor: colors.success }}
            />
            <span
              className="size-1.5 rounded-full"
              style={{ backgroundColor: colors.warning }}
            />
            <span
              className="size-1.5 rounded-full"
              style={{ backgroundColor: colors.destructive }}
            />
          </div>
        </div>

        {/* Mini content card */}
        <div
          className="flex flex-1 flex-col justify-between rounded border p-1.5"
          style={{
            backgroundColor: colors.card,
            borderColor: colors.border,
          }}
        >
          <div className="flex flex-col gap-1">
            <div
              className="h-1.5 w-3/4 rounded-full opacity-85"
              style={{ backgroundColor: colors.cardForeground }}
            />
            <div
              className="h-1 w-1/2 rounded-full opacity-70"
              style={{ backgroundColor: colors.mutedForeground }}
            />
          </div>
          <div className="flex items-center justify-between gap-1">
            <div
              className="h-2.5 w-7 rounded-sm"
              style={{ backgroundColor: colors.primary }}
            />
            <div
              className="h-2 w-4 rounded-sm"
              style={{ backgroundColor: colors.secondary }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export function ThemePreviewCard({
  label,
  lightColors,
  darkColors,
  displayAppearance,
  isLightActive,
  isDarkActive,
  disabled,
  onSelectBoth,
  onSelectLight,
  onSelectDark,
}: {
  label: string;
  lightColors?: ThemeColors;
  darkColors?: ThemeColors;
  displayAppearance: ThemeAppearance;
  isLightActive: boolean;
  isDarkActive: boolean;
  disabled?: boolean;
  onSelectBoth: () => void;
  onSelectLight?: () => void;
  onSelectDark?: () => void;
}) {
  const previewColors =
    displayAppearance === "dark"
      ? (darkColors ?? lightColors)
      : (lightColors ?? darkColors);
  const isActive = isLightActive || isDarkActive;
  const supportsLight = Boolean(lightColors);
  const supportsDark = Boolean(darkColors);

  if (!previewColors) return null;

  return (
    <div
      className={cn(
        "group relative flex flex-col gap-2 rounded-lg border bg-card p-2 text-left transition-colors",
        isActive
          ? "border-primary ring-2 ring-primary/30"
          : "border-border hover:border-primary/50",
        disabled && "opacity-60",
      )}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={onSelectBoth}
        aria-pressed={isActive}
        aria-label={`Apply ${label} theme`}
        className="flex w-full flex-col gap-2 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <ThemeWireframe colors={previewColors} />
      </button>

      <div className="flex items-center justify-between gap-1.5 px-0.5">
        <div className="flex min-w-0 items-center gap-1">
          {isActive ? (
            <CheckIcon
              aria-hidden
              className="size-3.5 shrink-0 text-primary"
            />
          ) : null}
          <span className="truncate text-xs font-medium text-foreground">
            {label}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {supportsLight ? (
            <button
              type="button"
              disabled={disabled}
              onClick={onSelectLight ?? onSelectBoth}
              aria-pressed={isLightActive}
              aria-label={`Use ${label} for light mode`}
              title={`Use ${label} for light mode`}
              className={cn(
                "flex size-5 items-center justify-center rounded-full border transition-colors",
                isLightActive
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:border-primary/60 hover:text-foreground",
              )}
            >
              <SunIcon aria-hidden className="size-3" />
            </button>
          ) : null}
          {supportsDark ? (
            <button
              type="button"
              disabled={disabled}
              onClick={onSelectDark ?? onSelectBoth}
              aria-pressed={isDarkActive}
              aria-label={`Use ${label} for dark mode`}
              title={`Use ${label} for dark mode`}
              className={cn(
                "flex size-5 items-center justify-center rounded-full border transition-colors",
                isDarkActive
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:border-primary/60 hover:text-foreground",
              )}
            >
              <MoonIcon aria-hidden className="size-3" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
