import {
  Card,
  InputGroup,
  InputGroupButton,
  InputGroupInput,
  Switch,
  sx,
  Text,
} from "@supadrive/ui";
import { useEffect, useState } from "react";

import {
  acceleratorFromKeyboardEvent,
  defaultDesktopPreferences,
  formatAcceleratorForDisplay,
  formatAcceleratorParts,
  shortcutActionIds,
  shortcutActionLabels,
  type DesktopPreferences,
  type ShortcutActionId,
} from "../../../shared/preferences";
import { IconTooltip } from "./icon-tooltip";
import { app } from "../styles/app.stylex";

function shortcutFieldValue(accelerator: string): string {
  return formatAcceleratorParts(accelerator).join(" ");
}

export function KeyboardShortcutsSettings() {
  const [preferences, setPreferences] = useState<DesktopPreferences>(defaultDesktopPreferences);
  const [recordingAction, setRecordingAction] = useState<ShortcutActionId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void window.supadrive.getPreferences().then((next) => {
      if (!cancelled) {
        setPreferences(next);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!recordingAction) {
      return;
    }

    void window.supadrive.beginShortcutCapture();

    function onKeyDown(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecordingAction(null);
        return;
      }
      const accelerator = acceleratorFromKeyboardEvent(event);
      if (!accelerator || !recordingAction) {
        return;
      }
      const action = recordingAction;
      void (async () => {
        try {
          const result = await window.supadrive.setShortcut(action, accelerator);
          setPreferences(result.preferences);
          if (!result.registration.ok) {
            const failed = result.registration.failures.find((item) => item.action === action);
            setError(
              failed
                ? `${formatAcceleratorForDisplay(failed.accelerator)} could not be registered globally. Another app may own it.`
                : "Shortcut saved, but global registration failed.",
            );
          } else {
            setError(null);
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not update shortcut.");
        } finally {
          setRecordingAction(null);
        }
      })();
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      void window.supadrive.endShortcutCapture();
    };
  }, [recordingAction]);

  function toggleRecording(action: ShortcutActionId) {
    if (recordingAction === action) {
      setRecordingAction(null);
      return;
    }
    setError(null);
    setRecordingAction(action);
  }

  async function setEnabled(action: ShortcutActionId, enabled: boolean) {
    if (recordingAction === action) {
      setRecordingAction(null);
    }
    try {
      const result = await window.supadrive.setShortcutEnabled(action, enabled);
      setPreferences(result.preferences);
      setError(result.registration.ok ? null : "Shortcut could not be registered globally.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update shortcut.");
    }
  }

  return (
    <div {...sx(app.settingsPage)}>
      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Keyboard shortcuts</Text>
          <Text size="sm" tone="muted">
            These shortcuts work system-wide while Supadrive is running.
          </Text>
        </div>
        <Card size="flush">
          {shortcutActionIds.map((action, index) => {
            const accelerator = preferences.shortcuts[action];
            const enabled = preferences.shortcutEnabled[action] !== false;
            const isRecording = recordingAction === action;
            const label = shortcutActionLabels[action];
            return (
              <article
                key={action}
                {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}
              >
                <div {...sx(app.rowBody)}>
                  <Text weight="medium">{label}</Text>
                </div>
                <div {...sx(app.rowActions)}>
                  <InputGroup
                    sx={[app.shortcutInput, isRecording && app.shortcutInputRecording]}
                  >
                    <InputGroupInput
                      aria-label={`${label} shortcut`}
                      disabled={loading || !enabled}
                      onMouseDown={(event) => event.preventDefault()}
                      placeholder={isRecording ? "Press keys…" : "Shortcut"}
                      readOnly
                      tabIndex={-1}
                      value={loading || isRecording ? "" : shortcutFieldValue(accelerator)}
                    />
                    <InputGroupButton
                      disabled={loading || !enabled}
                      onClick={() => toggleRecording(action)}
                      variant={isRecording ? "destructive" : "ghost"}
                    >
                      {isRecording ? "Stop recording" : "Edit Keybind"}
                    </InputGroupButton>
                  </InputGroup>
                  <IconTooltip label={enabled ? `Disable ${label}` : `Enable ${label}`}>
                    <Switch
                      aria-label={enabled ? `Disable ${label}` : `Enable ${label}`}
                      checked={enabled}
                      disabled={loading}
                      onCheckedChange={(checked) => {
                        void setEnabled(action, checked);
                      }}
                    />
                  </IconTooltip>
                </div>
              </article>
            );
          })}
        </Card>
        {error ? (
          <Text size="sm" tone="danger">
            {error}
          </Text>
        ) : (
          <Text size="sm" tone="muted">
            Click Edit Keybind, then press the new keys. Stop recording cancels.
          </Text>
        )}
      </section>
    </div>
  );
}
