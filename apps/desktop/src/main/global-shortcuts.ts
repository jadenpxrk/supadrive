import { globalShortcut } from "electron";

import type { DesktopPreferences, ShortcutActionId } from "../shared/preferences";
import { shortcutActionIds } from "../shared/preferences";

export type GlobalShortcutHandlers = Record<ShortcutActionId, () => void>;

export class GlobalShortcutService {
  private capturing = false;
  private registered: Partial<Record<ShortcutActionId, string>> = {};

  constructor(private readonly handlers: GlobalShortcutHandlers) {}

  apply(preferences: DesktopPreferences): { ok: boolean; failures: Array<{ action: ShortcutActionId; accelerator: string }> } {
    this.unregisterAll();
    if (this.capturing) {
      return { ok: true, failures: [] };
    }

    const failures: Array<{ action: ShortcutActionId; accelerator: string }> = [];
    for (const action of shortcutActionIds) {
      if (preferences.shortcutEnabled?.[action] === false) {
        continue;
      }
      const accelerator = preferences.shortcuts[action];
      const handler = this.handlers[action];
      try {
        const registered = globalShortcut.register(accelerator, handler);
        if (!registered) {
          failures.push({ action, accelerator });
          continue;
        }
        this.registered[action] = accelerator;
      } catch {
        failures.push({ action, accelerator });
      }
    }
    return { ok: failures.length === 0, failures };
  }

  beginCapture(): void {
    this.capturing = true;
    this.unregisterAll();
  }

  endCapture(preferences: DesktopPreferences): ReturnType<GlobalShortcutService["apply"]> {
    this.capturing = false;
    return this.apply(preferences);
  }

  unregisterAll(): void {
    globalShortcut.unregisterAll();
    this.registered = {};
  }
}
