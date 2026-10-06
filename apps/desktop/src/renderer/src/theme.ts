import { applyDocumentTheme, type ThemeMode } from "../../shared/theme";

export function installThemeListeners(): () => void {
  void window.supadrive.getTheme().then((mode) => {
    applyDocumentTheme(mode);
  });
  return window.supadrive.onThemeChange((mode) => {
    applyDocumentTheme(mode);
  });
}
