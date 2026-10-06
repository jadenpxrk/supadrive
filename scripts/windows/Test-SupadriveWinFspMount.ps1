Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'SupadriveCiCommon.ps1')

$RepoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$WorkDir = Join-Path $env:RUNNER_TEMP 'supadrive-winfsp'
$BuildDir = Join-Path $WorkDir 'build'
$FixtureRoot = Join-Path $WorkDir 'fixtures'
$SpaceDir = Join-Path $FixtureRoot 'supadrive-ci\space'
$MountLog = Join-Path $WorkDir 'mount.stderr.log'
$MountOutput = Join-Path $WorkDir 'mount.stdout.log'
$RcloneLog = Join-Path $WorkDir 'rclone.stderr.log'
$RcloneOutput = Join-Path $WorkDir 'rclone.stdout.log'
$MountProcess = $null
$RcloneProcess = $null
$Checks = [System.Collections.Generic.List[string]]::new()

New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null
if ([Environment]::GetLogicalDrives() -contains 'S:\') {
  throw 'Drive S: is already in use.'
}

try {
  Install-CiWinFsp $RepoRoot $WorkDir
  $Checks.Add('WinFsp checksum and installation')

  $RcloneExe = Install-CiRclone $WorkDir
  $Checks.Add('rclone checksum')

  $Fixtures = New-CiFixtures $SpaceDir

  $RcloneProcess = Start-CiS3 $RcloneExe $FixtureRoot $RcloneLog $RcloneOutput
  Wait-CiS3 $RcloneProcess
  $Checks.Add('Local S3 server readiness')

  $RuntimeExe = Build-CiRuntime $RepoRoot $BuildDir
  $Checks.Add('Windows runtime build')

  $MountProcess = Start-Process -FilePath $RuntimeExe -ArgumentList @(
    'mount', '--bucket', 'supadrive-ci', '--region', 'us-east-1',
    '--endpoint-url', 'http://127.0.0.1:9000', '--prefix', 'space/', '--mount', 'S:'
  ) -RedirectStandardError $MountLog -RedirectStandardOutput $MountOutput -PassThru
  Wait-CiMount $MountProcess
  $Checks.Add('Drive S: mount readiness')

  Assert-CiMount $Fixtures $Checks
} catch {
  foreach ($Log in @($MountLog, $MountOutput, $RcloneLog, $RcloneOutput)) {
    if (Test-Path -LiteralPath $Log) {
      Write-Host "Log: $Log"
      Get-Content -LiteralPath $Log -ErrorAction Continue | Write-Host
    }
  }
  throw
} finally {
  try {
    Stop-CiMount $MountProcess
  } finally {
    Stop-CiProcess $RcloneProcess
  }
}

# Process exit flushes redirected output before range accounting.
Assert-CiRangeFetch $MountLog 'supadrive-ci' 'space/media/large.bin' $Checks
$Checks.Add('Mount and rclone process cleanup')
foreach ($Check in $Checks) {
  Write-Host "PASS: $Check"
}
