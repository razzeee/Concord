import type { ThemePreference } from "@concord/contracts";

type ThemeRoot = {
  classList: { toggle(name: string, force: boolean): unknown };
  dataset: Record<string, string | undefined>;
  style: { colorScheme: string };
};

type ColorSchemeQuery = {
  matches: boolean;
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
};

export function createThemeController(root: ThemeRoot, matchMedia: (query: string) => ColorSchemeQuery, themeColor?: { content: string }) {
  const darkScheme = matchMedia("(prefers-color-scheme: dark)");
  let preference: ThemePreference = "system";

  const render = () => {
    const dark = preference === "dark" || (preference === "system" && darkScheme.matches);
    root.classList.toggle("dark", dark);
    root.dataset.themePreference = preference;
    root.style.colorScheme = dark ? "dark" : "light";
    if (themeColor) themeColor.content = dark ? "#10181e" : "#edf0f2";
  };
  const handleSystemChange = () => { if (preference === "system") render(); };
  darkScheme.addEventListener("change", handleSystemChange);

  return {
    apply(next: ThemePreference) {
      preference = next;
      render();
    },
  };
}
