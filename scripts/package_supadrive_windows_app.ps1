param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [string]$DistRoot = "",
  [string]$WinFspInstaller = $env:SUPADRIVE_WINFSP_INSTALLER,
  [string]$WinFspInstallArgs = $env:SUPADRIVE_WINFSP_INSTALL_ARGS,
  [string]$InnoSetupCompiler = $env:SUPADRIVE_INNO_SETUP_COMPILER
)

$ErrorActionPreference = "Stop"

if (-not $DistRoot) {
  $DistRoot = Join-Path $Root "dist\SupadriveWindows"
}
if (-not $WinFspInstaller) {
  throw "SUPADRIVE_WINFSP_INSTALLER must point to the WinFsp installer bundled into Supadrive.exe."
}
if (-not (Test-Path $WinFspInstaller)) {
  throw "WinFsp installer not found: $WinFspInstaller"
}

function Get-FileSha256Upper([string]$Path) {
  $hasher = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::OpenRead((Resolve-Path $Path))
    try {
      return [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace("-", "").ToUpperInvariant()
    } finally {
      $stream.Dispose()
    }
  } finally {
    $hasher.Dispose()
  }
}

$PinPath = Join-Path $PSScriptRoot "windows_winfsp_pin.json"
if (Test-Path $PinPath) {
  $Pin = Get-Content -Raw $PinPath | ConvertFrom-Json
  if ($Pin.sha256) {
    $ActualHash = Get-FileSha256Upper $WinFspInstaller
    $ExpectedHash = ([string]$Pin.sha256).ToUpperInvariant()
    if ($ActualHash -ne $ExpectedHash) {
      throw "WinFsp installer SHA256 mismatch. expected=$ExpectedHash actual=$ActualHash path=$WinFspInstaller"
    }
  }
}

$ExpectedApiBaseURL = $env:SUPADRIVE_PACKAGED_API_BASE_URL
if (-not $ExpectedApiBaseURL) {
  $ExpectedApiBaseURL = "https://api.supadrive.app"
}
$ExpectedApiBaseURL = $ExpectedApiBaseURL.TrimEnd("/")
if (-not $InnoSetupCompiler) {
  $InnoSetupCompiler = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
}
if (-not (Test-Path $InnoSetupCompiler)) {
  throw "Inno Setup compiler not found. Set SUPADRIVE_INNO_SETUP_COMPILER to ISCC.exe."
}

$RuntimeOut = Join-Path $Root ".build\supadrive-runtime"
$HelperPath = Join-Path $RuntimeOut "SupadriveWinFsp.exe"
$DesktopRoot = Join-Path $Root "apps\desktop"
$DesktopOut = Join-Path $DesktopRoot "out"
$ElectronDist = Join-Path $DesktopRoot "node_modules\electron\dist"
$StageRoot = Join-Path $DistRoot "stage"
$AppStage = Join-Path $StageRoot "Supadrive"
$ResourcesRoot = Join-Path $AppStage "resources"
$AppResources = Join-Path $ResourcesRoot "app"
$AppResourceAssets = Join-Path $AppResources "resources"
$HelpersRoot = Join-Path $ResourcesRoot "Helpers"
$InstallerAssets = Join-Path $DistRoot "installer-assets"
$InnoScript = Join-Path $DistRoot "SupadriveWindows.iss"
$WinFspExtension = [System.IO.Path]::GetExtension($WinFspInstaller)
if ($WinFspExtension -ieq ".msi") {
  $WinFspStageName = "WinFspInstaller.msi"
  $WinFspRunFilename = "msiexec.exe"
  $WinFspRunParameters = "/i ""{tmp}\$WinFspStageName"" /qn /norestart"
} else {
  if (-not $WinFspInstallArgs) {
    throw "SUPADRIVE_WINFSP_INSTALL_ARGS must be set for non-MSI WinFsp installers."
  }
  $WinFspStageName = "WinFspInstaller.exe"
  $WinFspRunFilename = "{tmp}\$WinFspStageName"
  $WinFspRunParameters = $WinFspInstallArgs
}

Write-Host "Building Supadrive Windows folder component"
$env:GOOS = "windows"
$env:CGO_ENABLED = "0"
if (-not $env:GOCACHE) {
  $env:GOCACHE = Join-Path $Root "runtime\.gocache"
}
New-Item -ItemType Directory -Force -Path $RuntimeOut | Out-Null
& go -C (Join-Path $Root "runtime") build -tags supadrive_cgofuse -o $HelperPath ./cmd/supadrive

Write-Host "Building Supadrive desktop app"
& pnpm --dir $DesktopRoot build

if (-not (Test-Path (Join-Path $ElectronDist "electron.exe"))) {
  throw "Missing Windows Electron runtime. Run this script on Windows after pnpm install."
}
if (-not (Test-Path (Join-Path $DesktopOut "main\index.js"))) {
  throw "Missing desktop main build output: $DesktopOut"
}
if (-not (Test-Path (Join-Path $DesktopOut "renderer\index.html"))) {
  throw "Missing desktop renderer build output: $DesktopOut"
}
if (-not (Test-Path $HelperPath)) {
  throw "Missing Supadrive Windows folder component: $HelperPath"
}

Remove-Item -Recurse -Force $DistRoot -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $AppStage, $AppResources, $HelpersRoot, $InstallerAssets | Out-Null

Copy-Item -Recurse -Force (Join-Path $ElectronDist "*") $AppStage
Rename-Item -Force (Join-Path $AppStage "electron.exe") "Supadrive.exe"
Remove-Item -Force (Join-Path $ResourcesRoot "default_app.asar") -ErrorAction SilentlyContinue

Copy-Item -Recurse -Force $DesktopOut $AppResources
New-Item -ItemType Directory -Force -Path $AppResourceAssets | Out-Null
Copy-Item -Force (Join-Path $DesktopRoot "resources\icon.png") (Join-Path $AppResourceAssets "icon.png")
Copy-Item -Force (Join-Path $DesktopRoot "resources\tray-template.png") (Join-Path $AppResourceAssets "tray-template.png")
Copy-Item -Force (Join-Path $DesktopRoot "resources\tray-template@2x.png") (Join-Path $AppResourceAssets "tray-template@2x.png")
Copy-Item -Force $HelperPath (Join-Path $HelpersRoot "SupadriveWinFsp.exe")
Copy-Item -Force $WinFspInstaller (Join-Path $InstallerAssets $WinFspStageName)

$MainJs = Join-Path $AppResources "out\main\index.js"
if (-not (Test-Path $MainJs)) {
  throw "Missing packaged desktop main bundle: $MainJs"
}
$MainJsText = Get-Content -Raw $MainJs
if ($MainJsText -notlike "*$ExpectedApiBaseURL*") {
  throw "Packaged desktop main bundle is missing API base URL $ExpectedApiBaseURL"
}

$Commit = (git -C $Root rev-parse HEAD).Trim()
if (-not $Commit) {
  throw "Unable to resolve git commit SHA for the Windows artifact."
}
@(
  "commit=$Commit"
  "apiBaseURL=$ExpectedApiBaseURL"
  "winfsp=$WinFspStageName"
) | Set-Content -Encoding ascii (Join-Path $DistRoot "commit.txt")

@'
{
  "name": "supadrive-desktop",
  "version": "0.1.0",
  "type": "module",
  "main": "out/main/index.js"
}
'@ | Set-Content -Encoding UTF8 (Join-Path $AppResources "package.json")

$EscapedWinFspRunFilename = $WinFspRunFilename.Replace('"', '""')
$EscapedWinFspArgs = $WinFspRunParameters.Replace('"', '""')
$EscapedSource = (Join-Path $AppStage "*").Replace('"', '""')
$EscapedAssets = (Join-Path $InstallerAssets $WinFspStageName).Replace('"', '""')
$OutputDir = $DistRoot.Replace('"', '""')

@"
[Setup]
AppId={{4B44C60B-EE3A-4A09-936E-2B3A7B7D0001}
AppName=Supadrive
AppVersion=0.1.0
AppPublisher=Supadrive
DefaultDirName={autopf}\Supadrive
DefaultGroupName=Supadrive
DisableProgramGroupPage=yes
OutputDir=$OutputDir
OutputBaseFilename=Supadrive
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=admin
WizardStyle=modern

[Files]
Source: "$EscapedSource"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "$EscapedAssets"; DestDir: "{tmp}"; DestName: "$WinFspStageName"; Flags: deleteafterinstall

[Run]
Filename: "$EscapedWinFspRunFilename"; Parameters: "$EscapedWinFspArgs"; StatusMsg: "Preparing Supadrive Folder support..."; Flags: waituntilterminated runhidden
Filename: "{app}\Supadrive.exe"; Description: "Open Supadrive"; Flags: nowait postinstall skipifsilent

[Icons]
Name: "{group}\Supadrive"; Filename: "{app}\Supadrive.exe"
Name: "{autodesktop}\Supadrive"; Filename: "{app}\Supadrive.exe"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Shortcuts:"; Flags: unchecked
"@ | Set-Content -Encoding UTF8 $InnoScript

Write-Host "Building Supadrive.exe"
& $InnoSetupCompiler $InnoScript

Write-Host "supadrivePath=$(Join-Path $DistRoot "Supadrive.exe")"
