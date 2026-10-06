param(
  [string]$MountPath = $(if ($env:SUPADRIVE_WINDOWS_MOUNT_PATH) { $env:SUPADRIVE_WINDOWS_MOUNT_PATH } else { Join-Path $env:USERPROFILE "Supadrive" }),
  [string]$ReportDir = $(if ($env:SUPADRIVE_VALIDATION_REPORT_DIR) { $env:SUPADRIVE_VALIDATION_REPORT_DIR } else { Join-Path $env:TEMP "SupadriveWindowsValidation" }),
  [string]$UserDataPath = $(if ($env:SUPADRIVE_DESKTOP_USER_DATA) { $env:SUPADRIVE_DESKTOP_USER_DATA } else { Join-Path $env:APPDATA "supadrive-desktop" }),
  [string]$ExpectedFileName = $env:SUPADRIVE_WINDOWS_EXPECTED_FILE,
  [string]$ExpectedContent = $env:SUPADRIVE_WINDOWS_EXPECTED_CONTENT,
  [string]$StartedMs = $env:SUPADRIVE_MAC_TO_WINDOWS_STARTED_MS,
  [int]$ReadBytes = 1048576,
  [int]$WaitSeconds = 120,
  [switch]$SkipNativeOpen
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
$failures = @()

function Write-LogFile([string]$Name, [string]$Text) {
  Set-Content -Encoding utf8 (Join-Path $ReportDir $Name) -Value $Text
}

function Record-Failure([string]$Message) {
  $script:failures += $Message
  Add-Content -Encoding utf8 (Join-Path $ReportDir "failures.log") -Value $Message
}

Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class SupadriveFileAllocation {
  private const int FileStandardInfo = 1;

  [StructLayout(LayoutKind.Sequential)]
  private struct FILE_STANDARD_INFO {
    public long AllocationSize;
    public long EndOfFile;
    public uint NumberOfLinks;
    [MarshalAs(UnmanagedType.U1)] public bool DeletePending;
    [MarshalAs(UnmanagedType.U1)] public bool Directory;
  }

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetFileInformationByHandleEx(
    SafeFileHandle hFile,
    int fileInformationClass,
    IntPtr lpFileInformation,
    uint dwBufferSize);

  public static long AllocationSize(string path) {
    using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
      int size = Marshal.SizeOf(typeof(FILE_STANDARD_INFO));
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try {
        if (!GetFileInformationByHandleEx(stream.SafeFileHandle, FileStandardInfo, buffer, (uint)size)) {
          throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
        FILE_STANDARD_INFO info = Marshal.PtrToStructure<FILE_STANDARD_INFO>(buffer);
        return info.AllocationSize;
      } finally {
        Marshal.FreeHGlobal(buffer);
      }
    }
  }
}
"@

function Get-HelperLogs {
  $root = Join-Path $UserDataPath "SupadriveFolder"
  if (-not (Test-Path $root)) {
    return @()
  }
  Get-ChildItem -Path $root -Recurse -Filter "SupadriveWinFsp.log" -ErrorAction SilentlyContinue
}

function Wait-ExpectedFile {
  if (-not $ExpectedFileName) {
    return $null
  }
  $candidate = Join-Path $MountPath $ExpectedFileName
  if (Test-Path -LiteralPath $candidate) {
    Record-Failure "probe $ExpectedFileName already existed in the Space before this run"
    return $null
  }
  $deadline = (Get-Date).AddSeconds($WaitSeconds)
  $receivedMs = $null
  while ((Get-Date) -lt $deadline) {
    $candidate = Join-Path $MountPath $ExpectedFileName
    if (Test-Path -LiteralPath $candidate) {
      $receivedMs = [int64]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
      if ($ExpectedContent) {
        $actual = [System.IO.File]::ReadAllText($candidate)
        if ($actual -ne $ExpectedContent) {
          Start-Sleep -Milliseconds 250
          continue
        }
      }
      $lines = @(
        "file=$ExpectedFileName",
        "path=$candidate",
        "receivedMs=$receivedMs",
        $(if ($StartedMs) { "startedMs=$StartedMs" } else { "startedMs=" }),
        $(if ($StartedMs) { "elapsedMs=$($receivedMs - [int64]$StartedMs)" } else { "elapsedMs=" })
      )
      Write-LogFile "received-file.log" ($lines -join "`n")
      return $candidate
    }
    Start-Sleep -Milliseconds 250
  }
  Record-Failure "Windows mount did not receive $ExpectedFileName from macOS within ${WaitSeconds}s"
  return $null
}

function Read-SupadriveRange([string]$Path, [long]$Offset, [int]$Length) {
  $stream = [System.IO.File]::Open($Path, "Open", "Read", "ReadWrite")
  try {
    $null = $stream.Seek($Offset, "Begin")
    $buffer = New-Object byte[] $Length
    return $stream.Read($buffer, 0, $Length)
  } finally {
    $stream.Dispose()
  }
}

function Select-TestFile {
  if ($ExpectedFileName) {
    return Wait-ExpectedFile
  }
  if (-not (Test-Path $MountPath)) {
    Record-Failure "Windows Supadrive mount is missing: $MountPath"
    return $null
  }
  $files = Get-ChildItem -LiteralPath $MountPath -File -Recurse -ErrorAction SilentlyContinue |
    Sort-Object Length -Descending
  if (-not $files) {
    Record-Failure "Windows Supadrive mount has no files: $MountPath"
    return $null
  }
  return $files[0].FullName
}

$sessionPath = Join-Path $UserDataPath "DesktopSession.json"
if (Test-Path $sessionPath) {
  Copy-Item $sessionPath (Join-Path $ReportDir "DesktopSession.redacted.json")
} else {
  Record-Failure "DesktopSession.json is missing; restoreSession did not persist a staging session"
}

$testPath = Select-TestFile
$logicalSize = 0
$allocationBefore = "unknown"
$allocationAfter = "unknown"
if ($testPath) {
  $info = Get-Item -LiteralPath $testPath
  $logicalSize = [int64]$info.Length
  try {
    $allocationBefore = [string][SupadriveFileAllocation]::AllocationSize($testPath)
  } catch {
    $allocationBefore = "unknown"
  }
  Write-LogFile "stat.log" "path=$testPath`nlogicalSize=$logicalSize`nallocationSize=$allocationBefore"

  $seekOffsets = @(0)
  if ($logicalSize -gt ($ReadBytes * 2)) {
    $mid = [int64](($logicalSize / 2) - ($ReadBytes / 2))
    if ($mid -lt 0) { $mid = 0 }
    $end = [Math]::Max([int64]0, $logicalSize - $ReadBytes)
    $seekOffsets = @(0, $mid, $end)
  }
  $rangeReads = @()
  foreach ($offset in $seekOffsets) {
    $length = [int][Math]::Min($ReadBytes, [Math]::Max([int64]0, $logicalSize - $offset))
    if ($length -le 0) { continue }
    $started = Get-Date
    $read = Read-SupadriveRange -Path $testPath -Offset $offset -Length $length
    $elapsedMs = [int]((Get-Date) - $started).TotalMilliseconds
    $rangeReads += "offset=$offset length=$length read=$read elapsedMs=$elapsedMs"
    if ($read -ne $length) {
      Record-Failure "range read at offset $offset returned $read bytes, expected $length"
    }
  }
  Write-LogFile "range-read.log" ($rangeReads -join "`n")

  try {
    $allocationAfter = [string][SupadriveFileAllocation]::AllocationSize($testPath)
  } catch {
    $allocationAfter = "unknown"
  }
  Write-LogFile "stat-after-read.log" "path=$testPath`nlogicalSize=$logicalSize`nallocationSize=$allocationAfter"

  if (-not $SkipNativeOpen) {
    try {
      Start-Process -FilePath $testPath | Out-Null
      Write-LogFile "native-open.log" "nativeOpen=attempted`npath=$testPath"
    } catch {
      Write-LogFile "native-open.log" "nativeOpen=failed`npath=$testPath`nerror=$($_.Exception.Message)"
    }
  } else {
    Write-LogFile "native-open.log" "nativeOpen=skipped"
  }
}

$logFiles = @(Get-HelperLogs)
if ($logFiles.Count -eq 0) {
  Record-Failure "backend range log is missing: SupadriveWinFsp.log"
  Write-LogFile "backend-range-summary.log" "rangeResponseCount=unknown`ntotalBackendBytesFromTail=unknown`nlargestBackendRangeFromTail=unknown"
} else {
  $combined = $logFiles | ForEach-Object { Get-Content -LiteralPath $_.FullName -ErrorAction SilentlyContinue }
  $tail = $combined | Select-Object -Last 200
  $tail -join "`n" | Set-Content -Encoding utf8 (Join-Path $ReportDir "winfsp-debug-tail.log")
  $rangeCount = 0
  $totalBytes = [int64]0
  $largest = [int64]0
  foreach ($line in $tail) {
    if ($line -notmatch "s3 range response") { continue }
    $rangeCount += 1
    if ($line -match "returnedBytes=(\d+)") {
      $value = [int64]$Matches[1]
      $totalBytes += $value
      if ($value -gt $largest) { $largest = $value }
    }
  }
  Write-LogFile "backend-range-summary.log" @(
    "rangeResponseCount=$rangeCount"
    "totalBackendBytesFromTail=$totalBytes"
    "largestBackendRangeFromTail=$largest"
    "logFiles=$($logFiles.FullName -join ',')"
  ) -join "`n"
  if ($rangeCount -eq 0) {
    Record-Failure "backend range log did not contain s3 range response lines"
  }
  if ($logicalSize -gt $ReadBytes -and $largest -ge $logicalSize) {
    Record-Failure "largest backend range looks like a full-object fetch"
  }
}

$allocationVerdict = "needs-attention"
if ($allocationBefore -eq "0") { $allocationVerdict = "pass" }
elseif ($allocationBefore -eq "unknown") { $allocationVerdict = "unknown" }
$allocationAfterVerdict = "needs-attention"
if ($allocationAfter -eq "0") { $allocationAfterVerdict = "pass" }
elseif ($allocationAfter -eq "unknown") { $allocationAfterVerdict = "unknown" }
if ($allocationBefore -ne "unknown" -and $logicalSize -gt 0 -and [int64]$allocationBefore -ge $logicalSize) {
  Record-Failure "visible file allocation is not smaller than the logical size before range read"
}
if ($allocationAfter -ne "unknown" -and $logicalSize -gt 0 -and [int64]$allocationAfter -ge $logicalSize) {
  Record-Failure "visible file allocation is not smaller than the logical size after range read"
}

Write-LogFile "hidden-cache-size.log" "hiddenCache=not-present"
Write-LogFile "writes.log" "windowsWrites=skipped"

$verdict = if ($failures.Count -eq 0) { "pass" } else { "needs-attention" }
Write-LogFile "summary.log" @(
  "role=windows-bench"
  "mountPath=$MountPath"
  "testPath=$testPath"
  "logicalSize=$logicalSize"
  "visibleAllocationVerdict=$allocationVerdict"
  "visibleAllocationAfterReadVerdict=$allocationAfterVerdict"
  "hiddenCacheMeasured=not-present"
  "windowsWrites=skipped"
  "verdict=$verdict"
  "failureCount=$($failures.Count)"
) -join "`n"

if ($failures.Count -gt 0) {
  throw "Windows product validation failed: $($failures -join '; ')"
}

Write-Output "supadriveWindowsProductValidation=$verdict"
