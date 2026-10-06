#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
FSKIT_INFO="$ROOT/apps/macos/App/Info.plist"
DESKTOP_APP="$ROOT/apps/desktop/src/renderer/src/app.tsx"
DESKTOP_LOGIN="$ROOT/apps/desktop/src/renderer/src/components/login-view.tsx"
DESKTOP_DASHBOARD="$ROOT/apps/desktop/src/renderer/src/components/filespace-dashboard.tsx"
DESKTOP_QUERIES="$ROOT/apps/desktop/src/renderer/src/queries.ts"
DESKTOP_PRELOAD="$ROOT/apps/desktop/src/preload/index.ts"
DESKTOP_MAIN="$ROOT/apps/desktop/src/main/index.ts"
DESKTOP_IPC="$ROOT/apps/desktop/src/main/register-ipc.ts"

require_literal() {
  local literal="$1"
  local file="$2"
  if [ -d "$file" ]; then
    if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'missing product-facing language marker: %s in %s\n' "$literal" "$file" >&2
      return 1
    fi
    return 0
  fi
  if ! /usr/bin/grep -Fq -- "$literal" "$file"; then
    printf 'missing product-facing language marker: %s in %s\n' "$literal" "$file" >&2
    return 1
  fi
}

forbid_literal() {
  local literal="$1"
  local file="$2"
  if [ -d "$file" ]; then
    if /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'prototype wording leaked into product-facing text: %s in %s\n' "$literal" "$file" >&2
      return 1
    fi
    return 0
  fi
  if /usr/bin/grep -Fq -- "$literal" "$file"; then
    printf 'prototype wording leaked into product-facing text: %s in %s\n' "$literal" "$file" >&2
    return 1
  fi
}

require_literal 'Text("Workspace dashboard")' "$HOST_SWIFT"
require_literal 'title: "Get started"' "$HOST_SWIFT"
require_literal 'Text("Get started")' "$HOST_SWIFT"
require_literal '@State var accountLoginCode = ""' "$HOST_SWIFT"
require_literal 'var accountSetupForm: some View' "$HOST_SWIFT"
require_literal 'title: "Create workspace"' "$HOST_SWIFT"
require_literal 'title: "Sign in"' "$HOST_SWIFT"
require_literal 'firstRunSecondaryButtonLabel("Send code", icon: "paperplane")' "$HOST_SWIFT"
require_literal 'firstRunPrimaryButtonLabel("Sign in", icon: "arrow.right")' "$HOST_SWIFT"
require_literal 'dashboardField(title: "Code", placeholder: "Sign-in code", text: $accountLoginCode)' "$HOST_SWIFT"
require_literal 'func sendSignInCodeFromFirstRun()' "$HOST_SWIFT"
require_literal 'func verifySignInCodeFromFirstRun()' "$HOST_SWIFT"
require_literal 'controller.requestSendSignInCode(email: trimmedAccountEmail)' "$HOST_SWIFT"
require_literal 'controller.requestVerifySignInCode(email: trimmedAccountEmail, code: trimmedAccountLoginCode)' "$HOST_SWIFT"
require_literal 'Use one email for Supadrive. Create a new workspace, or sign in if you already have one.' "$HOST_SWIFT"
require_literal '.font(.system(size: 34, weight: .medium))' "$HOST_SWIFT"
require_literal '.font(.system(size: 18, weight: .regular))' "$HOST_SWIFT"
require_literal 'Next, create a filespace. Supadrive connects /Volumes/<filespace> after a filespace is ready.' "$HOST_SWIFT"
require_literal 'lastMessage = "Created \(response.team.name). Create your first filespace."' "$HOST_SWIFT"
require_literal 'Text("Create your first filespace")' "$HOST_SWIFT"
require_literal 'Text("Set up a shared space for your teammates to access, edit, and collaborate on files from anywhere in the world.")' "$HOST_SWIFT"
require_literal 'Text(primaryAccountActionTitle)' "$HOST_SWIFT"
require_literal 'return "Create workspace"' "$HOST_SWIFT"
require_literal 'return "Create filespace"' "$HOST_SWIFT"
require_literal 'Drag files into Supadrive Folder from Finder or any Mac app.' "$HOST_SWIFT"
require_literal 'Supadrive is uploading files you added in Finder.' "$HOST_SWIFT"
require_literal 'filespaceBadge("Streams on demand")' "$HOST_SWIFT"
require_literal 'Text(firstFileUploadTitle)' "$HOST_SWIFT"
require_literal 'Text(firstFileUploadDetail)' "$HOST_SWIFT"
require_literal 'ProgressView(value: firstFileUploadProgress)' "$HOST_SWIFT"
require_literal 'func requestAddFilesToSupadriveFolder()' "$HOST_SWIFT"
require_literal 'func requestAddDroppedFilesToSupadriveFolder(_ urls: [URL])' "$HOST_SWIFT"
require_literal '.dropDestination(for: URL.self)' "$HOST_SWIFT"
require_literal 'panel.title = "Add Files to Supadrive"' "$HOST_SWIFT"
require_literal 'try FileManager.default.copyItem(at: sourceURL, to: destinationURL)' "$HOST_SWIFT"
require_literal 'Preparing Supadrive Folder' "$HOST_SWIFT"
require_literal 'Connect Supadrive Folder' "$HOST_SWIFT"
require_literal 'title: "Connect this filespace"' "$HOST_SWIFT"
require_literal 'actionTitle: "Connect Supadrive Folder"' "$HOST_SWIFT"
require_literal 'action: .validateAndStart' "$HOST_SWIFT"
require_literal 'case .validateAndStart:' "$HOST_SWIFT"
require_literal 'Uploading files' "$HOST_SWIFT"
require_literal 'Files are ready in Supadrive' "$HOST_SWIFT"
require_literal 'Add your first file' "$HOST_SWIFT"
require_literal 'if supadriveFolderNeedsApproval {' "$HOST_SWIFT"
require_literal 'return "Enable Supadrive Folder"' "$HOST_SWIFT"
require_literal 'return "Needs approval"' "$HOST_SWIFT"
require_literal 'Supadrive is installed, but macOS has not approved Supadrive Folder access yet.' "$HOST_SWIFT"
require_literal 'Image(systemName: status.supadriveVolumeMounted ? "folder.fill" : supadriveFolderStatusIcon)' "$HOST_SWIFT"
require_literal 'Text("Open Supadrive Folder")' "$HOST_SWIFT"
require_literal 'Drop a file here, choose Add Files, or drag an image, video, or project file into Supadrive Folder.' "$HOST_SWIFT"
require_literal 'Supadrive uploads it from this Mac and makes it available to your workspace.' "$HOST_SWIFT"
require_literal 'title: "Supadrive Folder"' "$HOST_SWIFT"
require_literal 'Text(supadriveFolderPrimaryActionTitle)' "$HOST_SWIFT"
require_literal 'Supadrive Folder is not connected yet. Open Supadrive Home to finish onboarding.' "$HOST_SWIFT"
require_literal 'Supadrive Folder is still preparing. Open Supadrive Home and try again when the Supadrive Folder is ready.' "$HOST_SWIFT"
require_literal 'Refresh File List' "$HOST_SWIFT"
require_literal 'Workspace Details' "$HOST_SWIFT"
require_literal 'statusRow("Workspace", workspaceIdentitySummary)' "$HOST_SWIFT"
require_literal 'value: status.displayPendingUploads' "$HOST_SWIFT"
require_literal 'menu.addItem(menuItem("Supadrive Home", #selector(showAccount)))' "$HOST_SWIFT"
require_literal 'let openFolderItem = menuItem("Open Supadrive Folder", #selector(openSupadriveFolder))' "$HOST_SWIFT"
require_literal 'let spotlight = menuItem("Supadrive Spotlight", #selector(openSpotlight))' "$HOST_SWIFT"
require_literal 'menu.addItem(menuItem("Settings", #selector(showPreferences)))' "$HOST_SWIFT"
require_literal 'menu.addItem(menuItem("Help & Support", #selector(showStatus)))' "$HOST_SWIFT"
require_literal 'menu.addItem(menuItem("Quit Supadrive", #selector(quit)))' "$HOST_SWIFT"
require_literal 'Button("Save Support Report")' "$HOST_SWIFT"
require_literal 'Button("Save Playback Report")' "$HOST_SWIFT"
require_literal '<string>Supadrive Folder</string>' "$FSKIT_INFO"
require_literal 'getFeatureFlags: () => Promise<ProductFeatureFlags>' "$DESKTOP_PRELOAD"
require_literal 'registerHandle("supadrive:getFeatureFlags"' "$DESKTOP_IPC"
require_literal 'SUPADRIVE_SHOW_ADVANCED_SETTINGS === "1"' "$DESKTOP_IPC"
require_literal 'useFeatureFlagsQuery()' "$DESKTOP_QUERIES"
require_literal '<LoginView flags={featureFlags.data ?? { canSignInWithGoogle: false, showAdvancedSettings: false }} />' "$DESKTOP_APP"
require_literal 'flags.showAdvancedSettings &&' "$DESKTOP_LOGIN"
require_literal 'if (flags.showAdvancedSettings && visibleMode === "s3") {' "$DESKTOP_LOGIN"
require_literal '<SupadriveLogin flags={flags} />' "$DESKTOP_LOGIN"
require_literal 'Use Storage Details' "$DESKTOP_LOGIN"
require_literal 'Drop files here to add them to this Space.' "$DESKTOP_DASHBOARD"
require_literal 'Drop files to add them' "$DESKTOP_DASHBOARD"

forbid_literal 'menu.addItem(menuItem("Get Started...", #selector(showSetup)))' "$HOST_SWIFT"
forbid_literal 'Button("Set Up Another Mac")' "$HOST_SWIFT"
forbid_literal 'Button("Copy Team Invite")' "$HOST_SWIFT"
forbid_literal 'Picker("Account action", selection: $isCreatingTeam)' "$HOST_SWIFT"
forbid_literal 'Browser registration will be added later.' "$HOST_SWIFT"
forbid_literal 'Most people open a Supadrive setup link, file, or code.' "$HOST_SWIFT"
forbid_literal 'Normal setup should come from a Supadrive setup link, setup code, or setup file.' "$HOST_SWIFT"
forbid_literal 'Text("Paste invite code")' "$HOST_SWIFT"
forbid_literal 'Text("Team invite")' "$HOST_SWIFT"
forbid_literal 'Text("Paste team invite, or leave empty to sign in")' "$HOST_SWIFT"
forbid_literal 'Button("Advanced: Import Team Invite")' "$HOST_SWIFT"
forbid_literal 'Text("Private beta")' "$HOST_SWIFT"
forbid_literal 'Create your private beta team.' "$HOST_SWIFT"
forbid_literal 'private beta build' "$HOST_SWIFT"
forbid_literal 'private build' "$HOST_SWIFT"
forbid_literal 'This private build creates a local Supadrive account record.' "$HOST_SWIFT"
forbid_literal 'Create your Supadrive account on this Mac.' "$HOST_SWIFT"
forbid_literal 'Button("Paste Invite")' "$HOST_SWIFT"
forbid_literal 'Button("Import Team Invite")' "$HOST_SWIFT"
forbid_literal 'Button("Paste Setup Code")' "$HOST_SWIFT"
forbid_literal 'Button("Use Setup File")' "$HOST_SWIFT"
forbid_literal 'Import Supadrive Setup' "$HOST_SWIFT"
forbid_literal 'Export Supadrive Setup' "$HOST_SWIFT"
forbid_literal 'Copy Trusted-Mac Code' "$HOST_SWIFT"
forbid_literal 'Setup options' "$HOST_SWIFT"
forbid_literal 'Custom Storage Setup' "$HOST_SWIFT"
forbid_literal 'menu.addItem(menuItem("Supadrive Account...", #selector(showAccount)))' "$HOST_SWIFT"
forbid_literal 'menu.addItem(menuItem("Preferences...", #selector(showPreferences)))' "$HOST_SWIFT"
forbid_literal 'Button("Save Support Bundle")' "$HOST_SWIFT"
forbid_literal 'Start Supadrive' "$HOST_SWIFT"
forbid_literal 'Check & Start' "$HOST_SWIFT"
forbid_literal 'Check & Connect' "$HOST_SWIFT"
forbid_literal 'Check Supadrive Folder' "$HOST_SWIFT"
forbid_literal 'Check Folder' "$HOST_SWIFT"
forbid_literal 'Check Connection' "$HOST_SWIFT"
forbid_literal 'Connection check' "$HOST_SWIFT"
forbid_literal 'connection check' "$HOST_SWIFT"
forbid_literal 'Finish Supadrive Setup' "$HOST_SWIFT"
forbid_literal 'Finish Setup' "$HOST_SWIFT"
forbid_literal 'Finish Supadrive setup' "$HOST_SWIFT"
forbid_literal 'Finish Supadrive Folder setup' "$HOST_SWIFT"
forbid_literal 'Set Up Supadrive Folder' "$HOST_SWIFT"
forbid_literal 'Set Up Folder' "$HOST_SWIFT"
forbid_literal 'Finishing Supadrive Folder' "$HOST_SWIFT"
forbid_literal 'Finishing setup' "$HOST_SWIFT"
forbid_literal 'Supadrive Space' "$HOST_SWIFT"
forbid_literal 'Get Started' "$HOST_SWIFT"
forbid_literal 'Getting started' "$HOST_SWIFT"
forbid_literal 'Image(systemName: "power")' "$HOST_SWIFT"
forbid_literal 'Text("Progress")' "$HOST_SWIFT"
forbid_literal 'Text("\(onboardingCompletedCount)/3")' "$HOST_SWIFT"
forbid_literal 'Test Upload' "$DESKTOP_APP"
forbid_literal 'Test Upload' "$DESKTOP_LOGIN"
forbid_literal 'CustomS3Login' "$DESKTOP_APP"
forbid_literal 'CustomS3Login' "$DESKTOP_LOGIN"
forbid_literal 'Custom S3' "$DESKTOP_APP"
forbid_literal 'Custom S3' "$DESKTOP_LOGIN"
forbid_literal 'Connect a custom S3 bucket' "$DESKTOP_APP"
forbid_literal 'Connect a custom S3 bucket' "$DESKTOP_LOGIN"
forbid_literal 'Use a custom S3 bucket instead' "$DESKTOP_APP"
forbid_literal 'Use a custom S3 bucket instead' "$DESKTOP_LOGIN"

electron_login_text="$(/usr/bin/awk '/function LoginView/{inside=1} /function SupadriveLogin/{inside=0} inside{print}' "$DESKTOP_LOGIN")"
for leaked in \
  'custom S3' \
  'access key' \
  'secret key' \
  'test upload'
do
  if printf '%s\n' "$electron_login_text" | /usr/bin/grep -Fiq -- "$leaked"; then
    printf 'advanced storage wording leaked into normal Electron login: %s\n' "$leaked" >&2
    exit 1
  fi
done

forbid_literal '@AppStorage("SupadriveDashboardGuidedTourDismissed") private var guidedTourDismissed = false' "$HOST_SWIFT"
forbid_literal 'private var guidedTourCard: some View' "$HOST_SWIFT"
forbid_literal 'Text("Skip tour")' "$HOST_SWIFT"
forbid_literal 'private var firstRunHeader: some View' "$HOST_SWIFT"
forbid_literal 'private var firstRunStepper: some View' "$HOST_SWIFT"
forbid_literal 'eyebrow: "Step' "$HOST_SWIFT"
forbid_literal 'headerAction(icon: "message", title: "Support")' "$HOST_SWIFT"
forbid_literal 'accountModeButton("Create account", selected: isCreatingTeam)' "$HOST_SWIFT"
forbid_literal 'accountModeButton("Sign in", selected: !isCreatingTeam)' "$HOST_SWIFT"
forbid_literal 'private func accountModeButton' "$HOST_SWIFT"
forbid_literal 'private var accountModeSwitchButton: some View' "$HOST_SWIFT"
forbid_literal 'private var accountModeSwitchTitle: String' "$HOST_SWIFT"
forbid_literal '@State private var signInCode' "$HOST_SWIFT"
forbid_literal '@State private var isCreatingTeam' "$HOST_SWIFT"
forbid_literal 'dashboardField(title: "Sign-in code"' "$HOST_SWIFT"
forbid_literal 'Text("Start with your account")' "$HOST_SWIFT"
forbid_literal 'private var onboardingMiniChecklist: some View' "$HOST_SWIFT"
forbid_literal 'private func productStep' "$HOST_SWIFT"
forbid_literal 'Text("\(onboardingCompletedCount)/4")' "$HOST_SWIFT"
forbid_literal 'private var onboardingCompletedCount: Int' "$HOST_SWIFT"
require_literal 'Could not send a sign-in code. Create a workspace on this Mac, or try signing in again later.' "$HOST_SWIFT"
require_literal 'Could not create this Supadrive workspace. Check your account and try again.' "$HOST_SWIFT"
require_literal 'return "Create a filespace before connecting the Supadrive folder."' "$HOST_SWIFT"

account_view_text="$(cat "$HOST_SWIFT"/SupadriveAccountView.swift "$HOST_SWIFT"/SupadriveAccountView+*.swift)"
for leaked in \
  'hidden local cache' \
  'hidden cache' \
  'local cache' \
  'visible allocation' \
  'uploaded from hidden cache' \
  'storage details out of onboarding' \
  'proof' \
  'probe' \
  'AWS' \
  'S3' \
  'bucket' \
  'region' \
  'profile' \
  'credentials' \
  'control key' \
  'priority key' \
  'manifest'
do
  leaked_found=0
  if [[ "$leaked" == "AWS" || "$leaked" == "S3" ]]; then
    if printf '%s\n' "$account_view_text" | /usr/bin/grep -Eiq "\\b${leaked}\\b"; then
      leaked_found=1
    fi
  elif printf '%s\n' "$account_view_text" | /usr/bin/grep -Fiq -- "$leaked"; then
    leaked_found=1
  fi
  if [[ "$leaked_found" == "1" ]]; then
    printf 'developer-facing wording leaked into Supadrive Home: %s\n' "$leaked" >&2
    exit 1
  fi
done
if printf '%s\n' "$account_view_text" | /usr/bin/grep -Ei '(Text|Button|Label|LabeledContent|Section|DisclosureGroup)\(".*(runtime|helper|manifest|control key|priority key|AWS|S3|bucket|region|profile|credentials)' >/dev/null; then
  printf 'developer-facing Text() leaked into Supadrive Home\n' >&2
  exit 1
fi

printf 'supadriveProductLanguage=dashboard-account-filespaces\n'
