export type ThemeMode = "light" | "dark";

export type ThemePreference = "system" | ThemeMode;

export const themePreferences = ["system", "light", "dark"] as const;

export const themePreferenceLabels: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

export const themePreferenceDescriptions: Record<ThemePreference, string> = {
  system: "Match your Mac appearance setting.",
  light: "Always use a light interface.",
  dark: "Always use a dark interface.",
};

export const windowTheme: Record<ThemeMode, { backgroundColor: string }> = {
  light: { backgroundColor: "#fcfcfc" },
  dark: { backgroundColor: "#141414" },
};

export const defaultThemePreference: ThemePreference = "system";

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

export function resolveThemeMode(preference: ThemePreference, systemIsDark: boolean): ThemeMode {
  switch (preference) {
    case "light":
      return "light";
    case "dark":
      return "dark";
    case "system":
      return systemIsDark ? "dark" : "light";
    default: {
      const _exhaustive: never = preference;
      return _exhaustive;
    }
  }
}

export function applyDocumentTheme(mode: ThemeMode): void {
  document.documentElement.classList.toggle("dark", mode === "dark");
  document.documentElement.style.colorScheme = mode;
}
