#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/lib/supadrive_app_store_connect_env.sh"
supadrive_load_local_app_store_connect_env
cd "$ROOT"

APP_ZIP_SCRIPT="${SUPADRIVE_APP_ZIP_SCRIPT:-"$ROOT/scripts/package_supadrive_developer_id_app.sh"}"
PKG_DIST="${SUPADRIVE_PKG_DIST_DIR:-"$ROOT/dist/SupadriveDeveloperIDInstaller"}"
DIST_APP="${SUPADRIVE_DEVELOPER_ID_APP:-"$ROOT/dist/SupadriveDeveloperIDApp/Supadrive.app"}"
PKG_ROOT="${SUPADRIVE_PKG_ROOT:-"$PKG_DIST/root"}"
PKG_SCRIPTS="${SUPADRIVE_PKG_SCRIPTS:-"$PKG_DIST/scripts"}"
PKG_RESOURCES="${SUPADRIVE_PKG_RESOURCES:-"$PKG_DIST/resources"}"
COMPONENT_PLIST="${SUPADRIVE_COMPONENT_PLIST:-"$PKG_DIST/component.plist"}"
DISTRIBUTION_XML="${SUPADRIVE_DISTRIBUTION_XML:-"$PKG_DIST/Distribution.xml"}"
COMPONENT_PKG_PATH="${SUPADRIVE_COMPONENT_PKG_PATH:-"$PKG_DIST/Supadrive-component.pkg"}"
PKG_PATH="${SUPADRIVE_PKG_PATH:-"$PKG_DIST/Supadrive.pkg"}"
NOTARIZED_PKG_PATH="${SUPADRIVE_NOTARIZED_PKG_PATH:-"$PKG_DIST/Supadrive-notarized.pkg"}"
INSTALLER_LOGO_SOURCE="${SUPADRIVE_INSTALLER_LOGO_SOURCE:-"$ROOT/apps/desktop/resources/icon.png"}"
INSTALLER_ICON_SOURCE="${SUPADRIVE_INSTALLER_ICON_SOURCE:-"$ROOT/apps/desktop/resources/icon.icns"}"
INSTALLER_LOGO_FILE="SupadriveInstallerLogo.png"
INSTALLER_WELCOME_FILE="SupadriveWelcome.html"
INSTALLER_CONCLUSION_FILE="SupadriveConclusion.html"
PKG_ID="${SUPADRIVE_PKG_ID:-com.jaehyeongpark.supadrive.installer}"
PKG_VERSION="${SUPADRIVE_PKG_VERSION:-0.1.0}"
INSTALLER_IDENTITY="${SUPADRIVE_DEVELOPER_ID_INSTALLER_IDENTITY:-}"
NOTARY_PROFILE="${SUPADRIVE_NOTARY_PROFILE:-supadrive-notary}"
NOTARY_KEY_PATH="$(supadrive_notary_key_path || true)"
NOTARY_KEY_ID="$(supadrive_notary_key_id || true)"
NOTARY_ISSUER="$(supadrive_notary_issuer_id || true)"
SKIP_APP_BUILD="${SUPADRIVE_SKIP_APP_BUILD:-0}"
SKIP_NOTARY="${SUPADRIVE_SKIP_PKG_NOTARY:-0}"

preflight_notary_credentials() {
  if [[ "$SKIP_NOTARY" == "1" ]]; then
    printf 'warning: pkg notarization is disabled by SUPADRIVE_SKIP_PKG_NOTARY; installer is for internal validation only\n' >&2
    return 0
  fi

  if [[ -n "$NOTARY_KEY_PATH" ]]; then
    if [[ -z "$NOTARY_KEY_ID" || -z "$NOTARY_ISSUER" ]]; then
      printf 'error: SUPADRIVE_NOTARY_KEY_PATH requires SUPADRIVE_NOTARY_KEY_ID and SUPADRIVE_NOTARY_ISSUER\n' >&2
      exit 1
    fi
    if [[ ! -f "$NOTARY_KEY_PATH" ]] || ! /usr/bin/head -c 1 "$NOTARY_KEY_PATH" >/dev/null 2>&1; then
      printf 'error: notary key is not readable: %s\n' "$NOTARY_KEY_PATH" >&2
      printf 'hint: fix the file permission in Finder, move the key to a readable local path, or use xcrun notarytool store-credentials and SUPADRIVE_NOTARY_PROFILE\n' >&2
      printf 'hint: if the key is in iCloud Drive, copy it to a normal local folder first; notarytool may not be able to read cloud-protected files\n' >&2
      printf 'hint: for a local-only package, set SUPADRIVE_SKIP_PKG_NOTARY=1\n' >&2
      exit 1
    fi
    return 0
  fi

  local log_path="${TMPDIR:-/tmp}/supadrive-pkg-notary-preflight.$$.log"
  if ! xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" --output-format json --no-progress >"$log_path" 2>&1; then
    printf 'error: notary keychain profile is unavailable or invalid: %s\n' "$NOTARY_PROFILE" >&2
    sed -n '1,80p' "$log_path" >&2
    printf 'hint: recreate it with xcrun notarytool store-credentials %s ...\n' "$NOTARY_PROFILE" >&2
    printf 'hint: or set SUPADRIVE_NOTARY_KEY_PATH/SUPADRIVE_NOTARY_KEY_ID/SUPADRIVE_NOTARY_ISSUER\n' >&2
    printf 'hint: for a local-only package, set SUPADRIVE_SKIP_PKG_NOTARY=1\n' >&2
    exit 1
  fi
  rm -f "$log_path"
}

bundle_identifier() {
  local bundle="$1"
  /usr/libexec/PlistBuddy -c 'Print:CFBundleIdentifier' "$bundle/Contents/Info.plist" 2>/dev/null || true
}

preflight_product_bundle_ids() {
  local appex="$DIST_APP/Contents/Extensions/SupadriveFilesystem.appex"
  local helper="$DIST_APP/Contents/Helpers/SupadriveFilesystemHelper.app"
  local app_id appex_id helper_id combined
  app_id="$(bundle_identifier "$DIST_APP")"
  appex_id="$(bundle_identifier "$appex")"
  helper_id="$(bundle_identifier "$helper")"
  combined="$app_id
$appex_id
$helper_id"

  if printf '%s\n' "$combined" | grep -Eqi 'runtime-probe|runtimeprobe'; then
    if [[ "$SKIP_NOTARY" == "1" ]]; then
      printf 'warning: prototype bundle IDs remain; internal validation package only\n' >&2
      printf 'warning: appID=%s appexID=%s helperID=%s\n' "$app_id" "$appex_id" "$helper_id" >&2
      return 0
    fi
    printf 'error: prototype bundle IDs remain in release package\n' >&2
    printf 'appID=%s\nappexID=%s\nhelperID=%s\n' "$app_id" "$appex_id" "$helper_id" >&2
    printf 'hint: rename host/FSKit extension bundle IDs and provisioning profiles before release, or build internal-only with --local-dev\n' >&2
    exit 1
  fi
}

set_component_plist_bool_false() {
  local key_path="$1"
  if /usr/libexec/PlistBuddy -c "Set $key_path false" "$COMPONENT_PLIST" 2>/dev/null; then
    return 0
  fi
  /usr/libexec/PlistBuddy -c "Add $key_path bool false" "$COMPONENT_PLIST"
}

prepare_component_plist() {
  pkgbuild --analyze --root "$PKG_ROOT" "$COMPONENT_PLIST"

  local component_index=0
  local child_index
  while /usr/libexec/PlistBuddy -c "Print :$component_index:RootRelativeBundlePath" "$COMPONENT_PLIST" >/dev/null 2>&1; do
    set_component_plist_bool_false ":$component_index:BundleIsRelocatable"

    child_index=0
    while /usr/libexec/PlistBuddy -c "Print :$component_index:ChildBundles:$child_index:RootRelativeBundlePath" "$COMPONENT_PLIST" >/dev/null 2>&1; do
      set_component_plist_bool_false ":$component_index:ChildBundles:$child_index:BundleIsRelocatable"
      child_index=$((child_index + 1))
    done

    component_index=$((component_index + 1))
  done

  if [[ "$component_index" -eq 0 ]]; then
    printf 'error: pkgbuild did not find Supadrive.app in staged installer root\n' >&2
    exit 1
  fi
}

prepare_distribution_xml() {
  productbuild --synthesize --package "$COMPONENT_PKG_PATH" "$DISTRIBUTION_XML"

  local temp_distribution="$DISTRIBUTION_XML.tmp"
  if ! /usr/bin/awk '
    /<installer-gui-script minSpecVersion="1">/ && !inserted {
      print
      print "    <title>Supadrive</title>"
      print "    <welcome file=\"SupadriveWelcome.html\" mime-type=\"text/html\"/>"
      print "    <conclusion file=\"SupadriveConclusion.html\" mime-type=\"text/html\"/>"
      print "    <background file=\"SupadriveInstallerLogo.png\" mime-type=\"image/png\" alignment=\"bottomleft\" scaling=\"none\"/>"
      inserted = 1
      next
    }
    { print }
    END { if (!inserted) exit 1 }
  ' "$DISTRIBUTION_XML" > "$temp_distribution"; then
    rm -f "$temp_distribution"
    printf 'error: product distribution did not contain installer-gui-script root\n' >&2
    exit 1
  fi
  mv "$temp_distribution" "$DISTRIBUTION_XML"
}

prepare_distribution_resources() {
  [[ -f "$INSTALLER_LOGO_SOURCE" ]] || {
    printf 'error: missing installer logo source: %s\n' "$INSTALLER_LOGO_SOURCE" >&2
    exit 1
  }

  mkdir -p "$PKG_RESOURCES"
  local logo="$PKG_RESOURCES/$INSTALLER_LOGO_FILE"
  local iconset_dir="$PKG_RESOURCES/SupadriveInstaller.iconset"
  # Installer draws the background in points. A 128px 1x slice looks blocky on
  # retina; 256px at 144dpi is a 128pt @2x mark.
  if [[ -f "$INSTALLER_ICON_SOURCE" ]] && /usr/bin/iconutil -c iconset "$INSTALLER_ICON_SOURCE" -o "$iconset_dir" >/dev/null 2>&1 && [[ -f "$iconset_dir/icon_128x128@2x.png" ]]; then
    cp "$iconset_dir/icon_128x128@2x.png" "$logo"
    rm -rf "$iconset_dir"
  elif /usr/bin/sips -z 256 256 "$INSTALLER_LOGO_SOURCE" --out "$logo" >/dev/null 2>&1; then
    :
  else
    cp "$INSTALLER_LOGO_SOURCE" "$logo"
  fi
  /usr/bin/sips --setProperty dpiWidth 144 --setProperty dpiHeight 144 "$logo" >/dev/null 2>&1 || true

  local app_version
  app_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$DIST_APP/Contents/Info.plist" 2>/dev/null || true)"
  if [[ -z "$app_version" ]]; then
    app_version="$PKG_VERSION"
  fi

  cat > "$PKG_RESOURCES/$INSTALLER_WELCOME_FILE" <<'HTML'
<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <style>
      body {
        margin: 0;
        padding: 10px 2px 0;
        color: #111827;
        font: -apple-system-body;
      }

      h1 {
        margin: 0 0 8px;
        font: -apple-system-headline;
      }

      p {
        margin: 0;
        max-width: 430px;
        color: #4b5563;
        font: -apple-system-body;
      }
    </style>
  </head>
  <body>
    <h1>Install Supadrive</h1>
    <p>Supadrive installs into Applications, opens Supadrive Home, and connects the selected Space in Finder.</p>
  </body>
</html>
HTML

  cat > "$PKG_RESOURCES/$INSTALLER_CONCLUSION_FILE" <<HTML
<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <style>
      body {
        margin: 0;
        padding: 10px 2px 0;
        color: #111827;
        font: -apple-system-body;
      }

      h1 {
        margin: 0 0 10px;
        font: -apple-system-headline;
      }

      p {
        margin: 0 0 10px;
        max-width: 430px;
        color: #4b5563;
        font: -apple-system-body;
      }

      p:last-child {
        margin-bottom: 0;
      }
    </style>
  </head>
  <body>
    <h1>Congratulations!</h1>
    <p>Supadrive ${app_version} has been installed successfully. You can now find Supadrive in the Applications folder.</p>
    <p>If you already had Supadrive on this Mac, quit the old copy first. Two copies can conflict until you do.</p>
    <p>If macOS asks, enable Supadrive under File System Extensions, then connect a Space in Supadrive.</p>
  </body>
</html>
HTML
}

if [[ -z "$INSTALLER_IDENTITY" ]]; then
  INSTALLER_IDENTITY="$(security find-identity -v -p basic 2>/dev/null | awk '/Developer ID Installer:/ { print $2; exit }')"
fi
if [[ -z "$INSTALLER_IDENTITY" && "$SKIP_NOTARY" != "1" ]]; then
  printf 'error: no Developer ID Installer identity found; release pkg builds must be signed and notarized\n' >&2
  printf 'hint: create/import a Developer ID Installer certificate for this team, or set SUPADRIVE_DEVELOPER_ID_INSTALLER_IDENTITY explicitly\n' >&2
  printf 'hint: for a local-only package, run scripts/package_supadrive_macos_release.sh --local-dev or set SUPADRIVE_SKIP_PKG_NOTARY=1\n' >&2
  exit 1
fi
preflight_notary_credentials

if [[ "$SKIP_APP_BUILD" != "1" ]]; then
  "$APP_ZIP_SCRIPT"
fi

if [[ ! -d "$DIST_APP" ]]; then
  printf 'error: missing app bundle: %s\n' "$DIST_APP" >&2
  exit 1
fi
preflight_product_bundle_ids

rm -rf "$PKG_ROOT" "$PKG_SCRIPTS" "$PKG_RESOURCES" "$COMPONENT_PLIST" "$DISTRIBUTION_XML" "$COMPONENT_PKG_PATH" "$PKG_PATH" "$NOTARIZED_PKG_PATH"
mkdir -p \
  "$PKG_ROOT/Applications" \
  "$PKG_ROOT/Library/LaunchDaemons" \
  "$PKG_ROOT/Library/PrivilegedHelperTools" \
  "$PKG_SCRIPTS" \
  "$(dirname "$COMPONENT_PLIST")" \
  "$(dirname "$DISTRIBUTION_XML")" \
  "$(dirname "$COMPONENT_PKG_PATH")" \
  "$(dirname "$PKG_PATH")" \
  "$(dirname "$NOTARIZED_PKG_PATH")"
ditto "$DIST_APP" "$PKG_ROOT/Applications/Supadrive.app"
cp "$ROOT/scripts/supadrive_mountpoint_keeper.sh" "$PKG_ROOT/Library/PrivilegedHelperTools/SupadriveMountpointKeeper"
cp "$ROOT/scripts/com.jaehyeongpark.supadrive.mountpoint.plist" "$PKG_ROOT/Library/LaunchDaemons/com.jaehyeongpark.supadrive.mountpoint.plist"
chmod 0755 "$PKG_ROOT/Library/PrivilegedHelperTools/SupadriveMountpointKeeper"
chmod 0644 "$PKG_ROOT/Library/LaunchDaemons/com.jaehyeongpark.supadrive.mountpoint.plist"

cp "$ROOT/scripts/preinstall_supadrive_quit.sh" "$PKG_SCRIPTS/preinstall"
cp "$ROOT/scripts/install_supadrive_mountpoint.sh" "$PKG_SCRIPTS/postinstall"
cp "$ROOT/scripts/offer_supadrive_installer_trash.sh" "$PKG_SCRIPTS/offer-trash"
chmod 0755 "$PKG_SCRIPTS/preinstall" "$PKG_SCRIPTS/postinstall" "$PKG_SCRIPTS/offer-trash"

prepare_component_plist
prepare_distribution_resources

pkgbuild_args=(
  --root "$PKG_ROOT"
  --scripts "$PKG_SCRIPTS"
  --component-plist "$COMPONENT_PLIST"
  --identifier "$PKG_ID"
  --version "$PKG_VERSION"
  --install-location /
)

if [[ -n "$INSTALLER_IDENTITY" && "$SKIP_NOTARY" != "1" ]]; then
  pkgbuild "${pkgbuild_args[@]}" "$COMPONENT_PKG_PATH"
  prepare_distribution_xml
  productbuild \
    --distribution "$DISTRIBUTION_XML" \
    --resources "$PKG_RESOURCES" \
    --package-path "$(dirname "$COMPONENT_PKG_PATH")" \
    --sign "$INSTALLER_IDENTITY" \
    "$PKG_PATH"
else
  printf 'warning: building unsigned dev pkg\n' >&2
  pkgbuild "${pkgbuild_args[@]}" "$COMPONENT_PKG_PATH"
  prepare_distribution_xml
  productbuild \
    --distribution "$DISTRIBUTION_XML" \
    --resources "$PKG_RESOURCES" \
    --package-path "$(dirname "$COMPONENT_PKG_PATH")" \
    "$PKG_PATH"
fi

if [[ "$SKIP_NOTARY" == "1" ]]; then
  printf 'warning: pkg is not notarized; use only for internal validation\n' >&2
else
  if [[ -n "$NOTARY_KEY_PATH" ]]; then
    xcrun notarytool submit "$PKG_PATH" --key "$NOTARY_KEY_PATH" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" --wait
  else
    xcrun notarytool submit "$PKG_PATH" --keychain-profile "$NOTARY_PROFILE" --wait
  fi
  xcrun stapler staple "$PKG_PATH"
  cp "$PKG_PATH" "$NOTARIZED_PKG_PATH"
  spctl -a -vv -t install "$PKG_PATH"
fi

mkdir -p "$PKG_DIST"
SUPADRIVE_PKG_PATH="$(dirname "$PKG_PATH")/Supadrive.pkg"
if [[ "$SUPADRIVE_PKG_PATH" != "$PKG_PATH" ]]; then
  cp "$PKG_PATH" "$SUPADRIVE_PKG_PATH"
fi
cp "$ROOT/scripts/collect_supadrive_product_validation.sh" "$PKG_DIST/collect_supadrive_product_validation.sh"
chmod 0755 "$PKG_DIST/collect_supadrive_product_validation.sh"
cp "$ROOT/scripts/inspect_supadrive_setup_artifact.sh" "$PKG_DIST/inspect_supadrive_setup_artifact.sh"
chmod 0755 "$PKG_DIST/inspect_supadrive_setup_artifact.sh"
cat > "$PKG_DIST/README_INSTALLER_RELEASE.md" <<'MARKDOWN'
# Supadrive Installer Release

This package installs `Supadrive.app` into `/Applications`, points the app at the hosted
Supadrive API, and prepares a user-owned `/Volumes/Supadrive` mount root for
the currently logged-in user. Each connected Space mounts independently beneath that root, and Finder shows each volume using its Space name. Supadrive can stop and restart without asking for administrator rights. The installer opens Supadrive after installation so the user lands in Supadrive Home instead of hunting for a menu bar item or running commands.

If `Supadrive.pkg` was built without a Developer ID Installer certificate or
notarization, use it only for internal validation. A normal Supadrive installer must
be signed, notarized, and stapled.

Install flow:

1. Open `Supadrive.pkg`.
2. Approve the standard macOS installer prompt.
3. Supadrive opens to Supadrive Home.
4. Create an account or sign in.
5. Create or choose a workspace.
6. Create a filespace.
7. Supadrive checks the connection without downloading file contents.
8. Supadrive connects the selected Space in Finder automatically when setup is ready.
9. If macOS asks for approval or Supadrive Folder access is rejected, enable Supadrive under
   System Settings -> General -> Login Items & Extensions -> File System Extensions,
   then return to Supadrive.
10. Open the Space under Finder Locations and drag in a file. Supadrive uploads it from hidden local cache.
11. Use Help & Support -> Save Support Report to save a secret-free support report
   from inside the app.
12. Use Help & Support -> Save Playback Report only when you intentionally want Supadrive
    to read small beginning/middle/end ranges through the mounted filesystem.
    Supadrive picks the largest media-like file when possible and records allocation
    afterward.

If you are unsure whether a setup file includes credentials, delete it after
import and create a fresh setup from Supadrive when needed. Support can inspect setup
contents without printing secrets when troubleshooting.

Expected result:

- Supadrive mounts each connected Space independently beneath `/Volumes/Supadrive`; Finder displays each Space name.
- No terminal commands are required for the mount directory.
- Normal setup uses Supadrive Home: account, workspace, filespace, Supadrive Folder.
  Storage-provider details stay hidden unless Custom Storage is enabled in Settings.
- Another Mac can join the same workspace/filespace by installing the same package
  and signing in with the same email. Each Mac keeps its own device identity and
  hidden cache.

Two-Mac check:

1. Install the same `Supadrive.pkg` on the second Mac.
2. Open Supadrive and sign in with the same email.
3. Choose the same workspace and filespace.
4. Confirm the file added on the first Mac appears in the connected Space under Finder Locations.
5. Add a new file from the second Mac.
6. Return to the first Mac and confirm that file appears there too.

External tester requirement:

The second-Mac sign-in path requires real login-code email delivery. Before sending
this package to testers, configure the hosted API with Resend or Postmark so login
codes arrive in the user's inbox. Production API startup rejects console-only email.

This package does not remove Apple's File System Extensions approval step. The
app guides users through enabling Supadrive in System Settings only when macOS needs it.
MARKDOWN

printf 'pkgPath=%s\n' "$PKG_PATH"
printf 'supadrivePkgPath=%s\n' "$SUPADRIVE_PKG_PATH"
if [[ -e "$NOTARIZED_PKG_PATH" ]]; then
  printf 'notarizedPkgPath=%s\n' "$NOTARIZED_PKG_PATH"
fi
printf 'distApp=%s\n' "$DIST_APP"
printf 'mountPath=/Volumes/Supadrive\n'
