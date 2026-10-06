Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'SupadriveCiCommon.ps1')

$RepoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$WorkDir = Join-Path $env:RUNNER_TEMP 'supadrive-api-mount'
$BuildDir = Join-Path $WorkDir 'build'
$FixtureRoot = Join-Path $WorkDir 's3'
$UploadRoot = Join-Path $WorkDir 'uploads'
$MountLog = Join-Path $WorkDir 'mount.stderr.raw'
$MountOutput = Join-Path $WorkDir 'mount.stdout.raw'
$ApiBaseURL = 'http://127.0.0.1:8080'
$MountProcess = $null
$ApiProcess = $null
$RcloneProcess = $null
$PostgresService = $null
$Checks = [System.Collections.Generic.List[string]]::new()
$SessionTokens = [System.Collections.Generic.List[string]]::new()
$Stage = 'local service setup'

New-Item -ItemType Directory -Force -Path $BuildDir, (Join-Path $FixtureRoot 'supadrive-ci') | Out-Null
if ([Environment]::GetLogicalDrives() -contains 'S:\') {
  throw 'Drive S: is already in use.'
}

try {
  Install-CiWinFsp $RepoRoot $WorkDir
  $Checks.Add('WinFsp checksum and installation')
  $RcloneExe = Install-CiRclone $WorkDir
  $Checks.Add('rclone checksum')
  $Fixtures = New-CiFixtures $UploadRoot

  # Anonymous loopback S3 avoids query-string SigV4 incompatibilities. The API still signs each grant.
  $RcloneProcess = Start-CiS3 $RcloneExe $FixtureRoot (Join-Path $WorkDir 'rclone.stderr.raw') (Join-Path $WorkDir 'rclone.stdout.raw') -Anonymous
  Wait-CiS3 $RcloneProcess
  $Checks.Add('Local S3 server readiness')

  $Stage = 'PostgreSQL startup'
  $PostgresService = Start-CiPostgres $WorkDir
  $Checks.Add('PostgreSQL readiness and API database creation')

  $Stage = 'API build, migration, and readiness'
  $ApiProcess = Start-CiApi $RepoRoot $WorkDir $Checks

  $Stage = 'API login and Space creation'
  $Email = 'windows-ci@example.test'
  $DeviceID = [guid]::NewGuid().ToString()
  $LoginCode = Invoke-CiApi '/v1/login/code' @{ email = $Email }
  $Session = Invoke-CiApi '/v1/login/verify' @{ email = $Email; code = $LoginCode.devCode; deviceID = $DeviceID }
  $SessionTokens.Add($Session.sessionToken)
  $Checks.Add('API login code and session verification')
  $Team = Invoke-CiApi '/v1/teams' @{ name = 'Windows CI'; workspace = 'CI Workspace'; deviceID = $DeviceID } $Session.sessionToken
  $SessionTokens.Add($Team.sessionToken)
  $Space = Invoke-CiApi "/v1/teams/$($Team.team.id)/workspaces/$($Team.workspace.id)/file-spaces" @{ name = 'CI Space'; deviceID = $DeviceID } $Team.sessionToken
  $Config = $Space.appConfig
  foreach ($Field in @('bucket', 'region', 'endpointURL', 'controlKey', 'priorityKey', 'objectPrefix', 'deviceID', 'tenantID', 'workspaceID', 'fileSpaceID')) {
    if ([string]::IsNullOrWhiteSpace($Config.$Field)) { throw "The API mount configuration is missing $Field." }
  }
  $Checks.Add('API team, workspace, and Space creation')

  $Stage = 'API fixture uploads'
  $LargeObjectKey = Send-CiFixtures $Config $Team.sessionToken $UploadRoot $Checks

  $Stage = 'API-backed Windows mount'
  $RuntimeExe = Build-CiRuntime $RepoRoot $BuildDir
  $Checks.Add('Windows runtime build')
  $env:SUPADRIVE_SYNC_SESSION_TOKEN = $Team.sessionToken
  $MountProcess = Start-Process -FilePath $RuntimeExe -ArgumentList @(
    'mount', '--bucket', $Config.bucket, '--region', $Config.region,
    '--endpoint-url', $Config.endpointURL, '--control-key', $Config.controlKey,
    '--priority-key', $Config.priorityKey, '--object-prefix', $Config.objectPrefix,
    '--device-id', $Config.deviceID, '--mount', 'S:', '--poll-interval', '2s',
    '--api-base-url', $ApiBaseURL, '--team-id', $Config.tenantID,
    '--workspace-id', $Config.workspaceID, '--file-space-id', $Config.fileSpaceID
  ) -RedirectStandardError $MountLog -RedirectStandardOutput $MountOutput -PassThru
  Wait-CiMount $MountProcess
  $Checks.Add('API-backed drive S: mount readiness')
  Assert-CiMount $Fixtures $Checks
} catch {
  $_ | Out-String | Set-Content -LiteralPath (Join-Path $WorkDir 'failure.raw')
  throw "API mount check failed during $Stage. See the sanitized CI logs."
} finally {
  try {
    try { Stop-CiMount $MountProcess } finally {
      try { Stop-CiProcess $ApiProcess } finally {
        try { Stop-CiProcess $RcloneProcess } finally {
          if ($null -ne $PostgresService) { Stop-Service -Name $PostgresService.Name -Force }
        }
      }
    }
  } finally {
    $env:SUPADRIVE_SYNC_SESSION_TOKEN = $null
    $env:PGPASSWORD = $null
    Export-CiLogs
  }
}

# Process exit flushes redirected output before range accounting.
Assert-CiRangeFetch (Join-Path $WorkDir 'mount.stderr.log') $Config.bucket $LargeObjectKey $Checks
$Checks.Add('Mount, API, rclone, and PostgreSQL cleanup')
foreach ($Check in $Checks) {
  Write-Host "PASS: $Check"
}
