import {
  Button,
  Card,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Stack,
  sx,
  Text,
} from "@supadrive/ui";
import { useEffect, useState } from "react";

import {
  clampBandwidthLimitMbps,
  clampCacheSizeGiB,
  defaultDesktopPreferences,
  type DesktopPreferences,
} from "../../../shared/preferences";
import {
  themePreferenceLabels,
  themePreferences,
  type ThemePreference,
} from "../../../shared/theme";
import { app } from "../styles/app.stylex";

const cacheSizeChoicesGiB = [5, 10, 25, 50, 100, 250, 500, 1024];

function cacheSizeItems(currentGiB: number): Record<string, string> {
  const items: Record<string, string> = {};
  for (const size of cacheSizeChoicesGiB) {
    items[String(size)] = `${size} GiB`;
  }
  items[String(currentGiB)] = `${currentGiB} GiB`;
  return items;
}

const bandwidthLimitChoicesMbps = [0, 1, 5, 10, 25, 50, 100];

function bandwidthLimitItems(currentMbps: number): Record<string, string> {
  const items: Record<string, string> = {};
  for (const limit of bandwidthLimitChoicesMbps) {
    items[String(limit)] = limit === 0 ? "Unlimited" : `${limit} Mbps`;
  }
  items[String(currentMbps)] = currentMbps === 0 ? "Unlimited" : `${currentMbps} Mbps`;
  return items;
}

export function PreferencesSettings({
  email,
  displayName,
}: {
  email: string;
  displayName: string;
}) {
  const [preferences, setPreferences] = useState<DesktopPreferences>(defaultDesktopPreferences);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cacheLocationDraft, setCacheLocationDraft] = useState("");
  const [pinnedPaths, setPinnedPaths] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    void window.supadrive.getPreferences().then((next) => {
      if (!cancelled) {
        setPreferences(next);
        setCacheLocationDraft(next.cacheLocation);
        setLoading(false);
      }
    });
    void window.supadrive.getPinnedSpacePaths().then((pinned) => {
      if (!cancelled) {
        setPinnedPaths(pinned.paths);
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  async function unpinAll() {
    if (saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const pinned = await window.supadrive.unpinAllSpacePaths();
      setPinnedPaths(pinned.paths);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not unpin items.");
    } finally {
      setSaving(false);
    }
  }

  async function dropCache() {
    if (saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await window.supadrive.dropSpaceCache();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not drop the cache.");
    } finally {
      setSaving(false);
    }
  }

  async function selectCacheSize(value: number) {
    if (value === preferences.cacheSizeGiB || saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await window.supadrive.setCacheSizeGiB(value);
      setPreferences(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update preferences.");
    } finally {
      setSaving(false);
    }
  }

  async function commitCacheLocation(path: string) {
    if (path.trim() === preferences.cacheLocation || saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await window.supadrive.setCacheLocation(path);
      setPreferences(next);
      setCacheLocationDraft(next.cacheLocation);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update preferences.");
      setCacheLocationDraft(preferences.cacheLocation);
    } finally {
      setSaving(false);
    }
  }

  async function chooseCacheLocation() {
    if (saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await window.supadrive.chooseCacheLocation();
      if (next) {
        setPreferences(next);
        setCacheLocationDraft(next.cacheLocation);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update preferences.");
    } finally {
      setSaving(false);
    }
  }

  async function selectBandwidthLimit(direction: "download" | "upload", value: number) {
    const current = direction === "download" ? preferences.downloadLimitMbps : preferences.uploadLimitMbps;
    if (value === current || saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await window.supadrive.setBandwidthLimitMbps(direction, value);
      setPreferences(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update preferences.");
    } finally {
      setSaving(false);
    }
  }

  async function selectTheme(theme: ThemePreference) {
    if (theme === preferences.theme || saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await window.supadrive.setTheme(theme);
      setPreferences(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update preferences.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div {...sx(app.settingsPage)}>
      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Preferences</Text>
          <Text size="sm" tone="muted">
            Manage your personal preferences
          </Text>
        </div>
      </section>

      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Profile</Text>
        </div>
        <Card size="flush">
          <article {...sx(app.settingsRow)}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Name</Text>
              <Text size="sm" tone="muted">
                Set your display name
              </Text>
            </div>
            <Text sx={app.textShrink} size="sm" tone="muted">
              {displayName}
            </Text>
          </article>
          <article {...sx([app.settingsRow, app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Email</Text>
              <Text size="sm" tone="muted">
                Your account email
              </Text>
            </div>
            <Text sx={[app.textShrink, app.textTruncate]} size="sm" tone="muted">
              {email || "Not signed in"}
            </Text>
          </article>
        </Card>
      </section>

      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Display</Text>
        </div>
        <Card size="flush">
          <article {...sx(app.settingsRow)}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Theme</Text>
              <Text size="sm" tone="muted">
                Select your preferred color theme
              </Text>
            </div>
            <Select
              disabled={loading || saving}
              items={themePreferenceLabels}
              onValueChange={(value) => {
                if (typeof value === "string" && (value === "system" || value === "light" || value === "dark")) {
                  void selectTheme(value);
                }
              }}
              value={preferences.theme}
            >
              <SelectTrigger sx={app.selectWidth} size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {themePreferences.map((theme) => (
                  <SelectItem key={theme} value={theme}>
                    {themePreferenceLabels[theme]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </article>
        </Card>
        {error ? (
          <Text size="sm" tone="danger">
            {error}
          </Text>
        ) : null}
      </section>

      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Storage</Text>
        </div>
        <Card size="flush">
          <article {...sx(app.settingsRow)}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Cache size</Text>
              <Text size="sm" tone="muted">
                Local space for streamed and pinned files. Applies on the next connect.
              </Text>
            </div>
            <Select
              disabled={loading || saving}
              items={cacheSizeItems(preferences.cacheSizeGiB)}
              onValueChange={(value) => {
                if (typeof value === "string") {
                  void selectCacheSize(clampCacheSizeGiB(Number(value)));
                }
              }}
              value={String(preferences.cacheSizeGiB)}
            >
              <SelectTrigger sx={app.selectWidth} size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(cacheSizeItems(preferences.cacheSizeGiB)).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </article>
          <article {...sx([app.settingsRow, app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Cache location</Text>
              <Text size="sm" tone="muted">
                Where Supadrive stores streamed and pinned files on this Mac. Applies on the next connect.
              </Text>
            </div>
            <Stack alignItems="center" direction="inline" gap="small-200">
              <Input
                size="sm"
                disabled={loading || saving}
                placeholder="Default"
                value={cacheLocationDraft}
                onChange={(event) => setCacheLocationDraft(event.target.value)}
                onBlur={() => void commitCacheLocation(cacheLocationDraft)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    void commitCacheLocation(cacheLocationDraft);
                  }
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={loading || saving}
                onClick={() => void chooseCacheLocation()}
              >
                Choose…
              </Button>
            </Stack>
          </article>
          <article {...sx([app.settingsRow, app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Bandwidth limits</Text>
              <Text size="sm" tone="muted">
                Limits how fast this Mac uploads and downloads Space data. Applies on the next connect.
              </Text>
            </div>
            <Stack alignItems="center" direction="inline" gap="small-200">
              {(["download", "upload"] as const).map((direction) => {
                const current = direction === "download" ? preferences.downloadLimitMbps : preferences.uploadLimitMbps;
                return (
                  <Select
                    key={direction}
                    disabled={loading || saving}
                    items={bandwidthLimitItems(current)}
                    onValueChange={(value) => {
                      if (typeof value === "string") {
                        void selectBandwidthLimit(direction, clampBandwidthLimitMbps(Number(value)));
                      }
                    }}
                    value={String(current)}
                  >
                    <SelectTrigger
                      aria-label={direction === "download" ? "Download limit" : "Upload limit"}
                      sx={app.selectWidth}
                      size="sm"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(bandwidthLimitItems(current)).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                );
              })}
            </Stack>
          </article>
          <article {...sx([app.settingsRow, app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Pinned items</Text>
              <Text size="sm" tone="muted">
                {pinnedPaths.length === 0
                  ? "Nothing is pinned on this Mac."
                  : pinnedPaths.join(" · ")}
              </Text>
            </div>
            <Stack alignItems="center" direction="inline" gap="small-200">
              <Button
                variant="outline"
                size="sm"
                disabled={loading || saving || pinnedPaths.length === 0}
                onClick={() => void unpinAll()}
              >
                Unpin All
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={loading || saving}
                onClick={() => void dropCache()}
              >
                Drop Cache
              </Button>
            </Stack>
          </article>
        </Card>
      </section>
    </div>
  );
}
