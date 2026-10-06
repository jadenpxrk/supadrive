param(
  [string]$InstallerPath,
  [ValidateSet('Run', 'UploadFixtures', 'AssertMount')]
  [string]$Phase = 'Run'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'SupadriveCiCommon.ps1')

$RepoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$WorkDir = Join-Path $env:RUNNER_TEMP 'supadrive-desktop-ui'
$ApiBaseURL = 'http://127.0.0.1:8080'
$ApiLog = Join-Path $WorkDir 'api.stdout.raw'
$UploadRoot = Join-Path $WorkDir 'uploads'
$MetadataPath = Join-Path $WorkDir 'fixtures.json'
$Email = 'windows-ui@example.test'
$SpaceName = 'CI Space'
$InstallDir = Join-Path ${env:ProgramFiles(x86)} 'Supadrive'
$AppDataRoot = Join-Path $env:APPDATA 'supadrive-desktop'
$MountRoot = Join-Path $env:USERPROFILE "Supadrive\$SpaceName"
$Checks = [System.Collections.Generic.List[string]]::new()
$SessionTokens = [System.Collections.Generic.List[string]]::new()

# Playwright calls these phases after Space creation and connection, respectively.
if ($Phase -eq 'UploadFixtures') {
  try {
    $LogOffset = (Read-CiSharedText $ApiLog).Length
    $null = Invoke-CiApi '/v1/login/code' @{ email = $Email }
    $Deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
      $Log = (Read-CiSharedText $ApiLog).Substring($LogOffset)
      $Code = [regex]::Match($Log, ('supadrive login code email=' + [regex]::Escape($Email) + ' code=(\d{6})'))
      if ($Code.Success) { break }
      if ([DateTime]::UtcNow -ge $Deadline) { throw 'The console login code did not arrive.' }
      Start-Sleep -Milliseconds 100
    } while ($true)
    $DeviceID = [guid]::NewGuid().ToString()
    $Session = Invoke-CiApi '/v1/login/verify' @{ email = $Email; code = $Code.Groups[1].Value; deviceID = $DeviceID }
    $SessionTokens.Add($Session.sessionToken)
    if ($Session.teams.Count -ne 1) { throw 'Expected one team created in the app.' }
    $Team = Invoke-CiApi "/v1/teams/$($Session.teams[0].team.id)" $null $Session.sessionToken
    $Spaces = @($Team.fileSpaces | Where-Object { $_.name -ceq $SpaceName })
    if ($Spaces.Count -ne 1) { throw 'Expected one Space created in the app.' }
    $Config = $Spaces[0].appConfig
    $Config | Add-Member -NotePropertyName deviceID -NotePropertyValue $DeviceID -Force
    $Fixtures = New-CiFixtures $UploadRoot
    $LargeObjectKey = Send-CiFixtures $Config $Session.sessionToken $UploadRoot $Checks
    $Hasher = [System.Security.Cryptography.SHA256]::Create()
    try {
      $Key = [BitConverter]::ToString($Hasher.ComputeHash([System.Text.Encoding]::UTF8.GetBytes("$($Session.user.id):$($Config.fileSpaceID)"))).Replace('-', '').ToLowerInvariant()
    } finally { $Hasher.Dispose() }
    @{
      Hello = $Fixtures.Hello
      NotesLength = $Fixtures.NotesLength
      Bucket = $Config.bucket
      LargeObjectKey = $LargeObjectKey
      HelperLog = Join-Path $AppDataRoot "SupadriveFolder\Spaces\$Key\Logs\SupadriveWinFsp.log"
    } | ConvertTo-Json | Set-Content -LiteralPath $MetadataPath
  } catch {
    $Failure = $_ | Out-String
    foreach ($Token in $SessionTokens) { $Failure = $Failure.Replace($Token, '[redacted]') }
    $Failure | Set-Content -LiteralPath (Join-Path $WorkDir 'upload.failure.raw')
    throw 'Fixture upload failed. See the sanitized CI logs.'
  }
  foreach ($Check in $Checks) { Write-Host "PASS: $Check" }
  exit 0
}

if ($Phase -eq 'AssertMount') {
  $Metadata = Get-Content -Raw -LiteralPath $MetadataPath | ConvertFrom-Json
  $Deadline = [DateTime]::UtcNow.AddSeconds(60)
  while (-not (Test-Path -LiteralPath (Join-Path $MountRoot 'docs\hello.txt') -PathType Leaf)) {
    if ([DateTime]::UtcNow -ge $Deadline) { throw 'The mounted fixtures did not appear within 60 seconds.' }
    Start-Sleep -Milliseconds 250
  }
  Assert-CiMount $Metadata $Checks $MountRoot
  Assert-CiRangeFetch $Metadata.HelperLog $Metadata.Bucket $Metadata.LargeObjectKey $Checks
  foreach ($Check in $Checks) { Write-Host "PASS: $Check" }
  exit 0
}

$ApiProcess = $null
$RcloneProcess = $null
$PostgresService = $null
$InstallationStarted = $false
$Stage = 'fresh runner checks'
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
foreach ($Path in @($InstallDir, $AppDataRoot, $MountRoot)) {
  if (Test-Path -LiteralPath $Path) { throw "Use a fresh runner. A test path exists: $Path" }
}

try {
  $Stage = 'local services'
  $FixtureRoot = Join-Path $WorkDir 's3'
  New-Item -ItemType Directory -Force -Path (Join-Path $FixtureRoot 'supadrive-ci') | Out-Null
  $RcloneExe = Install-CiRclone $WorkDir
  $RcloneProcess = Start-CiS3 $RcloneExe $FixtureRoot (Join-Path $WorkDir 'rclone.stderr.raw') (Join-Path $WorkDir 'rclone.stdout.raw') -Anonymous
  Wait-CiS3 $RcloneProcess
  $PostgresService = Start-CiPostgres $WorkDir
  $ApiProcess = Start-CiApi $RepoRoot $WorkDir $Checks -ReturnLoginCodes $false
  $Checks.Add('Local S3, PostgreSQL, and console email API readiness')

  $Stage = 'silent installation'
  $InstallerPath = (Resolve-Path -LiteralPath $InstallerPath).Path
  $CommitLines = @(Get-Content -LiteralPath (Join-Path (Split-Path $InstallerPath -Parent) 'commit.txt'))
  if ($CommitLines -cnotcontains "commit=$env:GITHUB_SHA" -or $CommitLines -cnotcontains "apiBaseURL=$ApiBaseURL") {
    throw 'The installer metadata must match GITHUB_SHA and the local API URL.'
  }
  $InstallationStarted = $true
  Install-CiDesktop $InstallerPath (Join-Path $WorkDir 'install.log')
  $Checks.Add('Silent installation of the local API build')

  $Stage = 'installed desktop UI'
  $env:SUPADRIVE_E2E_EXE = Join-Path $InstallDir 'Supadrive.exe'
  $env:SUPADRIVE_E2E_EMAIL = $Email
  $env:SUPADRIVE_E2E_API_LOG = $ApiLog
  $env:SUPADRIVE_E2E_OUTPUT = Join-Path $WorkDir 'playwright'
  & pnpm --dir $RepoRoot --filter supadrive-desktop test:e2e:windows *> (Join-Path $WorkDir 'playwright.raw')
  if ($LASTEXITCODE -ne 0) { throw "Playwright failed with exit code $LASTEXITCODE." }
  $Checks.Add('UI sign-in, Space creation, connection, file list, disk reads, and disconnection')
} catch {
  $_ | Out-String | Set-Content -LiteralPath (Join-Path $WorkDir 'failure.raw')
  throw "Desktop UI check failed during $Stage. See the sanitized CI logs."
} finally {
  try {
    try {
      # Also stop installed processes when Playwright cannot finish its teardown.
      foreach ($Process in @(Get-Process -Name 'Supadrive*' -ErrorAction SilentlyContinue)) {
        if ($Process.Path -and $Process.Path.StartsWith("$InstallDir\", [StringComparison]::OrdinalIgnoreCase)) {
          Stop-CiProcess $Process
        }
      }
      if (Test-Path -LiteralPath $MetadataPath) {
        $Metadata = Get-Content -Raw -LiteralPath $MetadataPath | ConvertFrom-Json
        if (Test-Path -LiteralPath $Metadata.HelperLog) {
          Copy-Item -LiteralPath $Metadata.HelperLog -Destination (Join-Path $WorkDir 'helper.raw')
        }
      }
      if (Test-Path -LiteralPath (Join-Path $MountRoot 'docs\hello.txt')) {
        throw 'The Space remains mounted after app cleanup.'
      }
    } finally {
      if ($InstallationStarted) {
        $Uninstaller = Join-Path $InstallDir 'unins000.exe'
        if (Test-Path -LiteralPath $Uninstaller) {
          Uninstall-CiDesktop $Uninstaller (Join-Path $WorkDir 'uninstall.log')
          if (Test-Path -LiteralPath $InstallDir) { throw 'The app directory remains after removal.' }
        }
      }
    }
  } finally {
    try { Stop-CiProcess $ApiProcess } finally {
      try { Stop-CiProcess $RcloneProcess } finally {
        try {
          if ($null -ne $PostgresService) { Stop-Service -Name $PostgresService.Name -Force }
        } finally {
          $env:PGPASSWORD = $null
          Export-CiLogs
        }
      }
    }
  }
}
$Checks.Add('App, mount, installer, API, rclone, and PostgreSQL cleanup')
Get-Content -LiteralPath (Join-Path $WorkDir 'playwright.log') | Write-Host
foreach ($Check in $Checks) { Write-Host "PASS: $Check" }
