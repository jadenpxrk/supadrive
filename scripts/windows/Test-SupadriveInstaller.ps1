param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'SupadriveCiCommon.ps1')

$WorkDir = Join-Path $env:RUNNER_TEMP 'supadrive-installer'
$InstallLog = Join-Path $WorkDir 'install.log'
$UninstallLog = Join-Path $WorkDir 'uninstall.log'
$HelperOutput = Join-Path $WorkDir 'helper.stdout.log'
$HelperLog = Join-Path $WorkDir 'helper.stderr.log'
$HelperProcess = $null

# The packaging script uses admin privileges and the default 32-bit Inno Setup install mode.
$InstallDir = Join-Path ${env:ProgramFiles(x86)} 'Supadrive'
$UninstallKey = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\{4B44C60B-EE3A-4A09-936E-2B3A7B7D0001}_is1'
$Shortcut = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'Supadrive\Supadrive.lnk'
$WinFspDir = Join-Path ${env:ProgramFiles(x86)} 'WinFsp'
$WinFspDll = Join-Path $WinFspDir 'bin\winfsp-x64.dll'

New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

try {
  $InstallerPath = (Resolve-Path -LiteralPath $InstallerPath).Path
  $CommitPath = Join-Path (Split-Path $InstallerPath -Parent) 'commit.txt'
  $CommitLines = @(Get-Content -LiteralPath $CommitPath | Where-Object { $_ -like 'commit=*' })
  if (-not $env:GITHUB_SHA -or $CommitLines.Count -ne 1 -or $CommitLines[0] -cne "commit=$env:GITHUB_SHA") {
    throw 'The artifact commit.txt does not match GITHUB_SHA.'
  }
  Write-Host 'PASS: Artifact commit matches GITHUB_SHA'

  foreach ($Marker in @(
    $WinFspDir,
    (Join-Path $env:ProgramFiles 'WinFsp'),
    'HKLM:\SOFTWARE\WinFsp',
    'HKLM:\SOFTWARE\WOW6432Node\WinFsp',
    'HKLM:\SYSTEM\CurrentControlSet\Services\WinFsp*'
  )) {
    if (Test-Path -Path $Marker) {
      throw "WinFsp is already installed. Use a fresh runner. Found: $Marker"
    }
  }
  Write-Host 'PASS: WinFsp is absent before installation'

  # The app entry in [Run] has skipifsilent, so silent installation must leave the app stopped.
  Install-CiDesktop $InstallerPath $InstallLog
  Write-Host 'PASS: Silent installation returned exit code 0'

  $Processes = @(Get-Process -Name 'Supadrive*' -ErrorAction SilentlyContinue)
  if ($Processes.Count -ne 0) {
    throw "Supadrive processes remain after installation: $($Processes.ProcessName -join ', ')."
  }
  Write-Host 'PASS: No Supadrive process remains after installation'

  if (-not (Test-Path -LiteralPath $InstallDir -PathType Container)) {
    throw "The install directory is missing: $InstallDir"
  }
  Write-Host 'PASS: Default install directory exists'

  foreach ($RelativePath in @(
    'Supadrive.exe',
    'resources\app\package.json',
    'resources\app\out\main\index.js',
    'resources\app\out\renderer\index.html',
    'resources\Helpers\SupadriveWinFsp.exe'
  )) {
    if (-not (Test-Path -LiteralPath (Join-Path $InstallDir $RelativePath) -PathType Leaf)) {
      throw "An installed file is missing: $RelativePath"
    }
    Write-Host "PASS: Installed file exists: $RelativePath"
  }

  if (-not (Test-Path -LiteralPath $Shortcut -PathType Leaf)) {
    throw "The Start Menu shortcut is missing: $Shortcut"
  }
  Write-Host 'PASS: Start Menu shortcut exists'

  if (-not (Test-Path -LiteralPath $UninstallKey)) {
    throw "The uninstall registry entry is missing: $UninstallKey"
  }
  $Entry = Get-ItemProperty -LiteralPath $UninstallKey
  if ($Entry.DisplayName -notmatch '^Supadrive\b' -or [string]::IsNullOrWhiteSpace($Entry.UninstallString)) {
    throw 'The uninstall registry entry has an invalid DisplayName or UninstallString.'
  }
  Write-Host 'PASS: Uninstall registry entry has DisplayName and UninstallString'

  if (-not (Test-Path -LiteralPath $WinFspDll -PathType Leaf)) {
    throw "The WinFsp DLL is missing: $WinFspDll"
  }
  Write-Host 'PASS: WinFsp x64 DLL exists'
  $null = Get-Service -Name 'WinFsp.Launcher'
  Write-Host 'PASS: WinFsp launcher service is registered'

  $HelperProcess = Start-Process -FilePath (Join-Path $InstallDir 'resources\Helpers\SupadriveWinFsp.exe') -RedirectStandardOutput $HelperOutput -RedirectStandardError $HelperLog -PassThru
  if (-not $HelperProcess.WaitForExit(10000)) {
    throw 'The folder component did not exit within 10 seconds.'
  }
  $HelperProcess.WaitForExit()
  $Usage = (Get-Content -Raw -LiteralPath $HelperOutput), (Get-Content -Raw -LiteralPath $HelperLog) -join "`n"
  # The runtime returns exit code 1 with usage when it receives no arguments.
  if ($HelperProcess.ExitCode -ne 1 -or $Usage -notmatch 'usage:.*\bmount\b') {
    throw "The folder component did not print mount usage. Exit code: $($HelperProcess.ExitCode)."
  }
  Write-Host 'PASS: Folder component prints mount usage and exits within 10 seconds'

  # Inno Setup stores the quoted executable path in UninstallString.
  if ($Entry.UninstallString -notmatch '^"([^"\r\n]+)"$') {
    throw 'The registry UninstallString is not a quoted executable path.'
  }
  $Uninstaller = $Matches[1]
  Uninstall-CiDesktop $Uninstaller $UninstallLog
  Write-Host 'PASS: Silent removal returned exit code 0'

  foreach ($RemovedPath in @($InstallDir, $UninstallKey, $Shortcut)) {
    if (Test-Path -LiteralPath $RemovedPath) {
      throw "A path remains after removal: $RemovedPath"
    }
    Write-Host "PASS: Removed: $RemovedPath"
  }

  $WinFspRemains = Test-Path -LiteralPath $WinFspDll -PathType Leaf
  $LauncherRemains = $null -ne (Get-Service -Name 'WinFsp.Launcher' -ErrorAction SilentlyContinue)
  Write-Host "INFO: WinFsp after Supadrive removal: DLL=$WinFspRemains; launcher=$LauncherRemains"
} catch {
  foreach ($Log in @($InstallLog, $UninstallLog, $HelperOutput, $HelperLog)) {
    if (Test-Path -LiteralPath $Log) {
      Write-Host "Log: $Log"
      Get-Content -LiteralPath $Log -ErrorAction Continue | Write-Host
    }
  }
  throw
} finally {
  Stop-CiProcess $HelperProcess
}
