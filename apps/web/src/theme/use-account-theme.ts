import * as concord from "@/api/generated/concord";
import { toast } from "@/components/ui/toast";
import { useQueryClient } from "@tanstack/react-query";
import {
  omitUndefined,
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
import { resolvePreferenceAppearance } from "@/theme";
import { slugifyThemeId } from "./import-export";

export function getResolvedAppearance(
  preference: ThemePreference,
): ThemeAppearance {
  const systemDark =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return resolvePreferenceAppearance(preference, systemDark);
}

function buildThemeApplyPayload(
  currentPreference: ThemePreference,
  nextConfig: ThemeConfig,
  themeId: string,
  supportsLight: boolean,
  supportsDark: boolean,
  half: "both" | "light" | "dark",
): UpdateThemePreference {
  const updatedConfig: ThemeConfig = { ...nextConfig };
  let nextPreference: ThemePreference | undefined;

  if (half === "light") {
    updatedConfig.lightThemeId = themeId;
  } else if (half === "dark") {
    updatedConfig.darkThemeId = themeId;
  } else {
    if (supportsLight) updatedConfig.lightThemeId = themeId;
    if (supportsDark) updatedConfig.darkThemeId = themeId;
    const resolved = getResolvedAppearance(currentPreference);
    if (supportsDark && !supportsLight && resolved === "light") {
      nextPreference = "dark";
    } else if (supportsLight && !supportsDark && resolved === "dark") {
      nextPreference = "light";
    }
  }

  return nextPreference
    ? { themePreference: nextPreference, themeConfig: updatedConfig }
    : { themeConfig: updatedConfig };
}

function themeRequest({ themePreference, themeConfig }: UpdateThemePreference) {
  return omitUndefined({
    themePreference,
    themeConfig: themeConfig && {
      ...themeConfig,
      customThemes: themeConfig.customThemes.map(({ variants, ...theme }) =>
        omitUndefined({
          ...theme,
          variants: variants && omitUndefined(variants),
        }),
      ),
    },
  });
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
                  ...session,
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
    if (
      (half === "light" && !supportsLight) ||
      (half === "dark" && !supportsDark)
    ) {
      return;
    }
    const data = buildThemeApplyPayload(
      currentPreference,
      currentConfig,
      themeId,
      supportsLight,
      supportsDark,
      half,
    );
    mutation.mutate({ data: themeRequest(data) });
  };

  const resetToDefault = () => {
    mutation.mutate({
      data: themeRequest({
        themeConfig: {
          ...currentConfig,
          lightThemeId: "default",
          darkThemeId: "default",
        },
      }),
    });
  };

  const saveCustomTheme = async (
    theme: CustomTheme,
    opts?: { apply?: boolean },
  ): Promise<boolean> => {
    const exists = currentConfig.customThemes.some((t) => t.id === theme.id);
    const customThemes = exists
      ? currentConfig.customThemes.map((t) => (t.id === theme.id ? theme : t))
      : [...currentConfig.customThemes, theme];

    const supportsLight =
      theme.appearance === "light" || Boolean(theme.variants?.light);
    const supportsDark =
      theme.appearance === "dark" || Boolean(theme.variants?.dark);

    const baseConfig: ThemeConfig = {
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

    const data: UpdateThemePreference = opts?.apply
      ? buildThemeApplyPayload(
          currentPreference,
          baseConfig,
          theme.id,
          supportsLight,
          supportsDark,
          "both",
        )
      : { themeConfig: baseConfig };

    try {
      await mutation.mutateAsync({ data: themeRequest(data) });
      return true;
    } catch {
      return false;
    }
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
    mutation.mutate({ data: themeRequest({ themeConfig: nextConfig }) });
  };

  const duplicateCustomTheme = (id: string) => {
    const source = currentConfig.customThemes.find((t) => t.id === id);
    if (!source || currentConfig.customThemes.length >= MAX_CUSTOM_THEMES)
      return;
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
    void saveCustomTheme(copy, { apply: false });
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
