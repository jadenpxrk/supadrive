param(
  [ValidateSet("Prepare", "Collect", "Reset", "Full")]
  [string]$Phase = "Full",
  [string]$InstallerPath = $env:SUPADRIVE_WINDOWS_INSTALLER,
  [string]$InstallerS3Uri = $env:SUPADRIVE_WINDOWS_INSTALLER_S3_URI,
  [string]$ReportS3Uri = $env:SUPADRIVE_WINDOWS_REPORT_S3_URI,
  [string]$WorkRoot = $(if (Test-Path "D:\SupadriveBench") { "D:\SupadriveBench" } else { Join-Path $env:TEMP "SupadriveBench" }),
  [string]$ReportDir = "",
  [string]$ExpectedFileName = $env:SUPADRIVE_WINDOWS_EXPECTED_FILE,
  [string]$ExpectedContent = $env:SUPADRIVE_WINDOWS_EXPECTED_CONTENT,
  [string]$StartedMs = $env:SUPADRIVE_MAC_TO_WINDOWS_STARTED_MS,
  [string]$MountPath = $(if ($env:SUPADRIVE_WINDOWS_MOUNT_PATH) { $env:SUPADRIVE_WINDOWS_MOUNT_PATH } else { Join-Path $env:USERPROFILE "Supadrive" }),
  [string]$InstallDir = $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles "Supadrive" } else { "C:\Program Files\Supadrive" }),
  [int]$WaitSeconds = 180,
  [switch]$SkipReset,
  [switch]$SkipInstall,
  [switch]$SkipNativeOpen
)

$ErrorActionPreference = "Stop"
$ScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$Collector = Join-Path $ScriptRoot "Collect-SupadriveWindowsProductValidation.ps1"
$AwsCli = "C:\Program Files\Amazon\AWSCLIV2\aws.exe"

function Invoke-Aws {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$AwsArgs)
  $command = $AwsCli
  if (-not (Test-Path $command)) {
    $command = "aws"
  }
  & $command @AwsArgs
}

function Get-CurrentIdentityName {
  [Security.Principal.WindowsIdentity]::GetCurrent().Name
}

function Test-RunningAsSystem {
  (Get-CurrentIdentityName) -match '\\SYSTEM$'
}

function Get-ConsoleUser {
  $user = (Get-CimInstance Win32_ComputerSystem).UserName
  if (-not $user) {
    throw "No interactive Windows user is logged on. Configure auto-logon for the staging bench account first."
  }
  return $user
}

function Invoke-InConsoleSession {
  if (-not (Test-RunningAsSystem)) {
    return
  }
  $consoleUser = Get-ConsoleUser
  New-Item -ItemType Directory -Force -Path $WorkRoot | Out-Null
  if ($InstallerS3Uri) {
    if (-not $InstallerPath) {
      $InstallerPath = Join-Path $WorkRoot "Supadrive.exe"
    }
    Invoke-Aws s3 cp $InstallerS3Uri $InstallerPath | Out-Null
    $commitS3 = ($InstallerS3Uri -replace 'Supadrive\.exe$', 'commit.txt')
    $commitLocal = Join-Path (Split-Path $InstallerPath -Parent) "commit.txt"
    Invoke-Aws s3 cp $commitS3 $commitLocal 2>$null | Out-Null
    $PSBoundParameters["InstallerPath"] = $InstallerPath
    $PSBoundParameters.Remove("InstallerS3Uri") | Out-Null
    $InstallerS3Uri = $null
  }
  if (-not $ReportDir) {
    $ReportDir = Join-Path $WorkRoot "report"
    $PSBoundParameters["ReportDir"] = $ReportDir
  }
  New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
  $taskName = "SupadriveStagingBench"
  $doneFile = Join-Path $WorkRoot "task-done.txt"
  $taskLog = Join-Path $WorkRoot "task-output.log"
  $argsFile = Join-Path $WorkRoot "task-args.json"
  $wrapper = Join-Path $WorkRoot "run-task.ps1"
  Remove-Item -Force $doneFile, $taskLog -ErrorAction SilentlyContinue
  $argMap = @{}
  foreach ($key in $PSBoundParameters.Keys) {
    $value = $PSBoundParameters[$key]
    if ($value -is [switch]) {
      $argMap[$key] = [bool]$value
    } else {
      $argMap[$key] = $value
    }
  }
  $argMap | ConvertTo-Json | Set-Content -Encoding utf8 $argsFile
  @"
`$ErrorActionPreference = 'Stop'
`$params = Get-Content -Raw '$argsFile' | ConvertFrom-Json
`$splat = @{}
`$params.PSObject.Properties | ForEach-Object { `$splat[`$_.Name] = `$_.Value }
& '$PSCommandPath' @splat *>&1 | Tee-Object -FilePath '$taskLog'
Set-Content -Encoding utf8 '$doneFile' -Value `$LASTEXITCODE
"@ | Set-Content -Encoding utf8 $wrapper
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$wrapper`""
  $principal = New-ScheduledTaskPrincipal -UserId $consoleUser -LogonType Interactive -RunLevel Highest
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName
  $deadline = (Get-Date).AddSeconds(1800)
  while ((Get-Date) -lt $deadline -and -not (Test-Path $doneFile)) {
    Start-Sleep -Seconds 2
  }
  if (-not (Test-Path $doneFile)) {
    throw "Timed out waiting for the interactive Supadrive bench task."
  }
  if (Test-Path $taskLog) {
    Get-Content -LiteralPath $taskLog | Write-Output
  }
  $reportUri = $PSBoundParameters["ReportS3Uri"]
  if ($reportUri -and (Test-Path $ReportDir)) {
    Invoke-Aws s3 cp $ReportDir $reportUri --recursive | Out-Null
  }
  $exitCode = [int]((Get-Content -LiteralPath $doneFile | Select-Object -First 1).Trim())
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  if ($exitCode -ne 0) {
    throw "Interactive Supadrive bench task failed with exit code $exitCode."
  }
  exit 0
}

Invoke-InConsoleSession

if (-not $ReportDir) {
  $stamp = Get-Date -Format "yyyyMMddTHHmmssZ"
  $ReportDir = Join-Path $WorkRoot "report-$stamp"
}
New-Item -ItemType Directory -Force -Path $WorkRoot, $ReportDir | Out-Null

function Write-PhaseLog([string]$Name, [string]$Text) {
  Set-Content -Encoding utf8 (Join-Path $ReportDir $Name) -Value $Text
}

function Stop-SupadriveProcesses {
  Get-Process -Name "Supadrive", "SupadriveWinFsp", "electron" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -like "*Supadrive*" -or $_.Name -eq "SupadriveWinFsp" } |
    Stop-Process -Force -ErrorAction SilentlyContinue
}

function Uninstall-Supadrive {
  $unins = Join-Path $InstallDir "unins000.exe"
  if (Test-Path $unins) {
    Start-Process -FilePath $unins -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait
  }
}

function Install-Supadrive {
  if ($InstallerS3Uri -and -not $InstallerPath) {
    $InstallerPath = Join-Path $WorkRoot "Supadrive.exe"
    Invoke-Aws s3 cp $InstallerS3Uri $InstallerPath | Out-Null
  }
  if (-not $InstallerPath -or -not (Test-Path $InstallerPath)) {
    throw "Supadrive Windows installer is missing. Set -InstallerPath or -InstallerS3Uri."
  }
  $commitTxt = Join-Path (Split-Path $InstallerPath -Parent) "commit.txt"
  if (Test-Path $commitTxt) {
    Copy-Item $commitTxt (Join-Path $ReportDir "commit.txt")
    $commitContents = Get-Content -Raw $commitTxt
    if ($commitContents -notmatch "apiBaseURL=https://api.staging.supadrive.app") {
      throw "Windows artifact commit.txt is not labeled for https://api.staging.supadrive.app"
    }
  }
  Stop-SupadriveProcesses
  Uninstall-Supadrive
  Start-Process -FilePath $InstallerPath -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait
  $appExe = Join-Path $InstallDir "Supadrive.exe"
  if (-not (Test-Path $appExe)) {
    throw "Installer did not create $appExe"
  }
  $mainJs = Join-Path $InstallDir "resources\app\out\main\index.js"
  if (-not (Test-Path $mainJs) -or ((Get-Content -Raw $mainJs) -notlike "*https://api.staging.supadrive.app*")) {
    throw "Installed Supadrive.exe is not packaged for https://api.staging.supadrive.app"
  }
  $winfsp = @(
    "${env:ProgramFiles(x86)}\WinFsp",
    "$env:ProgramFiles\WinFsp"
  ) | Where-Object { Test-Path $_ }
  if ($winfsp.Count -eq 0) {
    throw "WinFsp was not installed by Supadrive.exe"
  }
  Write-PhaseLog "installer.log" "installed=$appExe`nwinfsp=$($winfsp -join ',')"
}

function Start-SupadriveApp {
  $appExe = Join-Path $InstallDir "Supadrive.exe"
  Start-Process -FilePath $appExe | Out-Null
  $sessionPath = Join-Path $env:APPDATA "supadrive-desktop\DesktopSession.json"
  $deadline = (Get-Date).AddSeconds($WaitSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Path $sessionPath) {
      $session = Get-Content -Raw $sessionPath | ConvertFrom-Json
      if ($session.filespaceID -and $session.accountEmail) {
        Write-PhaseLog "session-restore.log" "accountEmailSet=true`nfilespaceID=$($session.filespaceID)`nautoConnect=$($session.autoConnectFilespaceIDs -join ',')"
        return
      }
    }
    Start-Sleep -Seconds 2
  }
  throw "Supadrive did not restore a staging session. Sign in once on this Windows user profile first."
}

function Wait-SupadriveMount {
  $deadline = (Get-Date).AddSeconds($WaitSeconds)
  $pidFiles = @()
  while ((Get-Date) -lt $deadline) {
    $pidFiles = @(Get-ChildItem -Path (Join-Path $env:APPDATA "supadrive-desktop\SupadriveFolder") -Recurse -Filter "SupadriveWinFsp.pid" -ErrorAction SilentlyContinue)
    $helper = Get-Process -Name "SupadriveWinFsp" -ErrorAction SilentlyContinue
    $entries = @()
    if (Test-Path $MountPath) {
      $entries = @(Get-ChildItem -LiteralPath $MountPath -Force -ErrorAction SilentlyContinue)
    }
    if ($helper -and $entries.Count -gt 0) {
      Write-PhaseLog "mount.log" "mountPath=$MountPath`nentryCount=$($entries.Count)`nhelperPid=$($helper.Id)`npidFiles=$($pidFiles.FullName -join ',')"
      return
    }
    Start-Sleep -Seconds 2
  }
  throw "Supadrive Folder did not become a live WinFsp mount at $MountPath"
}

function Signal-Watching {
  $readyMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  Write-PhaseLog "watching.log" "watching=true`nreadyMs=$readyMs"
  if (-not $StartedMs) {
    $script:StartedMs = [string]$readyMs
  }
  if ($ReportS3Uri) {
    Invoke-Aws s3 cp (Join-Path $ReportDir "watching.log") "$ReportS3Uri/watching.log" | Out-Null
  }
}

function Invoke-Prepare {
  if (-not $SkipInstall) {
    Install-Supadrive
  }
  Start-SupadriveApp
  Wait-SupadriveMount
}

function Invoke-Collector {
  if (-not (Test-Path $Collector)) {
    throw "Missing Windows collector: $Collector"
  }
  $collectorArgs = @{
    MountPath = $MountPath
    ReportDir = $ReportDir
    WaitSeconds = $WaitSeconds
  }
  if ($ExpectedFileName) { $collectorArgs.ExpectedFileName = $ExpectedFileName }
  if ($ExpectedContent) { $collectorArgs.ExpectedContent = $ExpectedContent }
  if ($StartedMs) { $collectorArgs.StartedMs = $StartedMs }
  if ($SkipNativeOpen) { $collectorArgs.SkipNativeOpen = $true }
  & $Collector @collectorArgs
}

function Reset-Supadrive {
  Stop-SupadriveProcesses
  Uninstall-Supadrive
  if (Test-Path $MountPath) {
    Remove-Item -LiteralPath $MountPath -Recurse -Force -ErrorAction SilentlyContinue
  }
  Write-PhaseLog "reset.log" "appStopped=true`nmountCleared=true`nsessionPreserved=true"
}

function Publish-Report {
  if ($ReportS3Uri) {
    Invoke-Aws s3 cp $ReportDir $ReportS3Uri --recursive | Out-Null
  }
}

try {
  switch ($Phase) {
    "Prepare" {
      Invoke-Prepare
    }
    "Collect" {
      Signal-Watching
      Invoke-Collector
    }
    "Reset" {
      Reset-Supadrive
    }
    "Full" {
      Invoke-Prepare
      Signal-Watching
      Invoke-Collector
      if (-not $SkipReset) {
        Reset-Supadrive
      }
    }
    default {
      throw "Unknown phase: $Phase"
    }
  }
  Write-PhaseLog "bench-verdict.log" "phase=$Phase`nverdict=pass"
  Publish-Report
} catch {
  Write-PhaseLog "bench-verdict.log" "phase=$Phase`nverdict=fail`nerror=$($_.Exception.Message)"
  Publish-Report
  throw
}

Write-Output "supadriveWindowsStagingBench=$Phase"
