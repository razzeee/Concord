import * as concord from "@/api/generated/concord";
import { toast } from "@/components/ui/toast";
import { useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_THEME_CONFIG,
  MAX_CUSTOM_THEMES,
  MAX_THEME_NAME_LENGTH,
  normalizeThemeConfig,
  themeSupportsAppearance,
  type CustomTheme,
  type Session,
  type ThemeAppearance,
  type ThemeConfig,
  type ThemePreference,
  type UpdateThemePreference,
} from "@concord/contracts";
import { slugifyThemeId } from "./import-export";

export function getResolvedAppearance(
  preference: ThemePreference,
): ThemeAppearance {
  if (preference === "dark") return "dark";
  if (preference === "light") return "light";
  if (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

function resolveSinglePolarityPreference(
  currentPreference: ThemePreference,
  supportsLight: boolean,
  supportsDark: boolean,
): ThemePreference | undefined {
  const resolved = getResolvedAppearance(currentPreference);
  if (supportsDark && !supportsLight && resolved === "light") return "dark";
  if (supportsLight && !supportsDark && resolved === "dark") return "light";
  return undefined;
}

export function useAccountTheme(
  user: Session["user"] | undefined,
  options?: {
    onOptimisticApply?: (next: UpdateThemePreference | null) => void;
    onError?: (message: string) => void;
  },
) {
  const client = useQueryClient();
  const currentPreference: ThemePreference = user?.themePreference ?? "system";
  const currentConfig: ThemeConfig = normalizeThemeConfig(
    user?.themeConfig ?? DEFAULT_THEME_CONFIG,
  );

  const mutation = concord.usePatchApiAccountTheme({
    mutation: {
      onMutate: ({ data }) => {
        options?.onOptimisticApply?.({
          themePreference: data.themePreference,
          themeConfig: data.themeConfig
            ? normalizeThemeConfig(data.themeConfig)
            : undefined,
        });
      },
      onSettled: () => {
        options?.onOptimisticApply?.(null);
      },
      onSuccess: async ({ themePreference, themeConfig }) => {
        toast.add({ title: "Appearance updated" });
        await client.cancelQueries({
          queryKey: concord.getGetApiSessionQueryKey(),
        });
        client.setQueryData<Session>(
          concord.getGetApiSessionQueryKey(),
          (session) =>
            session
              ? {
                  user: {
                    ...session.user,
                    themePreference,
                    themeConfig,
                  },
                }
              : session,
        );
      },
      onError: (err) => {
        options?.onError?.(err.message);
      },
    },
  });

  const setPreference = (themePreference: ThemePreference) => {
    mutation.mutate({ data: { themePreference } });
  };

  const selectTheme = (
    themeId: string,
    half: "both" | "light" | "dark" = "both",
  ) => {
    const supportsLight =
      themeSupportsAppearance(themeId, "light", currentConfig.customThemes) ===
      "ok";
    const supportsDark =
      themeSupportsAppearance(themeId, "dark", currentConfig.customThemes) ===
      "ok";

    const nextConfig: ThemeConfig = {
      ...currentConfig,
      lightThemeId: currentConfig.lightThemeId,
      darkThemeId: currentConfig.darkThemeId,
    };
    let nextPreference: ThemePreference | undefined;

    if (half === "light") {
      if (!supportsLight) return;
      nextConfig.lightThemeId = themeId;
    } else if (half === "dark") {
      if (!supportsDark) return;
      nextConfig.darkThemeId = themeId;
    } else {
      if (supportsLight) nextConfig.lightThemeId = themeId;
      if (supportsDark) nextConfig.darkThemeId = themeId;

      // Single-polarity theme: switch polarity if currently viewing the opposite half
      // so clicking a card always produces immediate visible feedback.
      nextPreference = resolveSinglePolarityPreference(
        currentPreference,
        supportsLight,
        supportsDark,
      );
    }

    mutation.mutate({
      data: nextPreference
        ? { themePreference: nextPreference, themeConfig: nextConfig }
        : { themeConfig: nextConfig },
    });
  };

  const resetToDefault = () => {
    mutation.mutate({
      data: {
        themeConfig: {
          ...currentConfig,
          lightThemeId: "default",
          darkThemeId: "default",
        },
      },
    });
  };

  const saveCustomTheme = (
    theme: CustomTheme,
    opts?: { apply?: boolean },
  ) => {
    const exists = currentConfig.customThemes.some((t) => t.id === theme.id);
    const customThemes = exists
      ? currentConfig.customThemes.map((t) => (t.id === theme.id ? theme : t))
      : [...currentConfig.customThemes, theme];

    const supportsLight =
      theme.appearance === "light" || Boolean(theme.variants?.light);
    const supportsDark =
      theme.appearance === "dark" || Boolean(theme.variants?.dark);

    const nextConfig: ThemeConfig = {
      lightThemeId:
        !supportsLight && currentConfig.lightThemeId === theme.id
          ? "default"
          : currentConfig.lightThemeId,
      darkThemeId:
        !supportsDark && currentConfig.darkThemeId === theme.id
          ? "default"
          : currentConfig.darkThemeId,
      customThemes,
    };
    let nextPreference: ThemePreference | undefined;

    if (opts?.apply) {
      if (supportsLight) nextConfig.lightThemeId = theme.id;
      if (supportsDark) nextConfig.darkThemeId = theme.id;
      nextPreference = resolveSinglePolarityPreference(
        currentPreference,
        supportsLight,
        supportsDark,
      );
    }

    mutation.mutate({
      data: nextPreference
        ? { themePreference: nextPreference, themeConfig: nextConfig }
        : { themeConfig: nextConfig },
    });
  };

  const deleteCustomTheme = (id: string) => {
    const customThemes = currentConfig.customThemes.filter((t) => t.id !== id);
    const nextConfig: ThemeConfig = {
      lightThemeId:
        currentConfig.lightThemeId === id
          ? "default"
          : currentConfig.lightThemeId,
      darkThemeId:
        currentConfig.darkThemeId === id
          ? "default"
          : currentConfig.darkThemeId,
      customThemes,
    };
    mutation.mutate({ data: { themeConfig: nextConfig } });
  };

  const duplicateCustomTheme = (id: string) => {
    const source = currentConfig.customThemes.find((t) => t.id === id);
    if (!source || currentConfig.customThemes.length >= MAX_CUSTOM_THEMES) return;
    const copySuffix = " (Copy)";
    const copyName = `${source.name.slice(0, MAX_THEME_NAME_LENGTH - copySuffix.length)}${copySuffix}`;
    const copyId = slugifyThemeId(
      copyName,
      currentConfig.customThemes.map((t) => t.id),
    );
    const copy: CustomTheme = {
      ...source,
      id: copyId,
      name: copyName,
    };
    saveCustomTheme(copy, { apply: false });
  };

  return {
    themePreference: currentPreference,
    themeConfig: currentConfig,
    isPending: mutation.isPending,
    pendingThemePreference: mutation.variables?.data.themePreference,
    pendingThemeConfig: mutation.variables?.data.themeConfig
      ? normalizeThemeConfig(mutation.variables.data.themeConfig)
      : undefined,
    setPreference,
    selectTheme,
    resetToDefault,
    saveCustomTheme,
    deleteCustomTheme,
    duplicateCustomTheme,
  };
}
