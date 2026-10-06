Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RcloneTag = 'v1.75.1'
$RcloneUrl = "https://github.com/rclone/rclone/releases/download/$RcloneTag/rclone-$RcloneTag-windows-amd64.zip"
# Source: https://github.com/rclone/rclone/releases/download/v1.75.1/SHA256SUMS
$RcloneSha256 = '200EB602C126D82AA38B51E0F6B9AE837473FF99B51278D3F6F837574C494D6E'

function Get-FileSha256Upper([string]$Path) {
  $hasher = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
      return [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '').ToUpperInvariant()
    } finally {
      $stream.Dispose()
    }
  } finally {
    $hasher.Dispose()
  }
}

function Read-CiSharedText([string]$Path) {
  # Services keep their logs open for writing; File.ReadAllText refuses to share with a writer.
  $Stream = [System.IO.FileStream]::new($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
  try {
    return [System.IO.StreamReader]::new($Stream).ReadToEnd()
  } finally {
    $Stream.Dispose()
  }
}

function Install-CiWinFsp([string]$RepoRoot, [string]$WorkDir) {
  $Pin = Get-Content -Raw (Join-Path $RepoRoot 'scripts/windows_winfsp_pin.json') | ConvertFrom-Json
  $Installer = Join-Path $WorkDir $Pin.filename
  Invoke-WebRequest -Uri $Pin.url -OutFile $Installer
  if ((Get-FileSha256Upper $Installer) -ne $Pin.sha256.ToUpperInvariant()) {
    throw 'WinFsp installer SHA256 mismatch.'
  }
  $InstallProcess = Start-Process msiexec.exe -ArgumentList "/i `"$Installer`" /qn /norestart" -PassThru -Wait
  if ($InstallProcess.ExitCode -notin @(0, 3010)) {
    throw "WinFsp installation failed with exit code $($InstallProcess.ExitCode)."
  }
  $WinFspBin = Join-Path ${env:ProgramFiles(x86)} 'WinFsp\bin'
  if (-not (Test-Path -LiteralPath $WinFspBin -PathType Container)) {
    throw "WinFsp DLL directory is missing: $WinFspBin"
  }
  if (-not (Test-Path -LiteralPath (Join-Path $WinFspBin 'winfsp-x64.dll') -PathType Leaf)) {
    throw "WinFsp DLL is missing: $WinFspBin\winfsp-x64.dll"
  }
}

function Install-CiRclone([string]$WorkDir) {
  $RcloneZip = Join-Path $WorkDir "rclone-$RcloneTag-windows-amd64.zip"
  Invoke-WebRequest -Uri $RcloneUrl -OutFile $RcloneZip
  if ((Get-FileSha256Upper $RcloneZip) -ne $RcloneSha256) {
    throw 'rclone archive SHA256 mismatch.'
  }
  Expand-Archive -LiteralPath $RcloneZip -DestinationPath $WorkDir -Force
  $RcloneExe = Join-Path $WorkDir "rclone-$RcloneTag-windows-amd64\rclone.exe"
  return $RcloneExe
}

function New-CiFixtures([string]$SpaceDir) {
  New-Item -ItemType Directory -Force -Path (Join-Path $SpaceDir 'docs\nested'), (Join-Path $SpaceDir 'media') | Out-Null
  $Hello = 'hello from supadrive'
  $Notes = [System.Text.Encoding]::UTF8.GetBytes("# Notes`nSupadrive CI`n")
  [System.IO.File]::WriteAllBytes((Join-Path $SpaceDir 'docs\hello.txt'), [System.Text.Encoding]::UTF8.GetBytes($Hello))
  [System.IO.File]::WriteAllBytes((Join-Path $SpaceDir 'docs\nested\notes.md'), $Notes)
  $LargeBytes = [byte[]]::new(33554432)
  # The byte pattern repeats every 251 bytes. Double the initialized prefix to fill the array.
  for ($i = 0; $i -lt 251; $i++) {
    $LargeBytes[$i] = ($i * 31 + 7) % 251
  }
  for ($Filled = 251; $Filled -lt $LargeBytes.Length; $Filled *= 2) {
    [Array]::Copy($LargeBytes, 0, $LargeBytes, $Filled, [Math]::Min($Filled, $LargeBytes.Length - $Filled))
  }
  [System.IO.File]::WriteAllBytes((Join-Path $SpaceDir 'media\large.bin'), $LargeBytes)

  return @{ Hello = $Hello; NotesLength = $Notes.Length }
}

function Start-CiS3([string]$RcloneExe, [string]$FixtureRoot, [string]$RcloneLog, [string]$RcloneOutput, [switch]$Anonymous) {
  $env:AWS_ACCESS_KEY_ID = 'supadrive-ci'
  $env:AWS_SECRET_ACCESS_KEY = 'supadrive-ci-throwaway-secret'
  $env:AWS_SESSION_TOKEN = $null
  $env:AWS_EC2_METADATA_DISABLED = 'true'
  $Arguments = @(
    'serve', 's3', "`"$FixtureRoot`"", '--addr', '127.0.0.1:9000',
    '--force-path-style=true'
  )
  if (-not $Anonymous) {
    $Arguments += @('--auth-key', "$($env:AWS_ACCESS_KEY_ID),$($env:AWS_SECRET_ACCESS_KEY)")
  }
  return Start-Process -FilePath $RcloneExe -ArgumentList $Arguments -RedirectStandardError $RcloneLog -RedirectStandardOutput $RcloneOutput -PassThru
}

function Wait-CiS3([System.Diagnostics.Process]$RcloneProcess) {
  $Deadline = [DateTime]::UtcNow.AddSeconds(60)
  $Ready = $false
  while ([DateTime]::UtcNow -lt $Deadline) {
    if ($RcloneProcess.HasExited) {
      throw "rclone exited before it was ready, with exit code $($RcloneProcess.ExitCode)."
    }
    try {
      $null = Invoke-WebRequest -Uri 'http://127.0.0.1:9000/' -SkipHttpErrorCheck -TimeoutSec 2
      $Ready = $true
      break
    } catch {
      Start-Sleep -Milliseconds 250
    }
  }
  if (-not $Ready) {
    throw 'rclone did not answer within 60 seconds.'
  }
}

function Build-CiRuntime([string]$RepoRoot, [string]$BuildDir) {
  $RuntimeExe = Join-Path $BuildDir 'SupadriveWinFsp.exe'
  $env:CGO_ENABLED = '0'
  & go -C (Join-Path $RepoRoot 'runtime') build -tags supadrive_cgofuse -o $RuntimeExe ./cmd/supadrive
  if ($LASTEXITCODE -ne 0) {
    throw "Windows runtime build failed with exit code $LASTEXITCODE."
  }
  return $RuntimeExe
}

function Wait-CiMount([System.Diagnostics.Process]$MountProcess) {
  $Deadline = [DateTime]::UtcNow.AddSeconds(60)
  $Ready = $false
  while ([DateTime]::UtcNow -lt $Deadline) {
    if ($MountProcess.HasExited) {
      throw "Mount process exited before it was ready, with exit code $($MountProcess.ExitCode)."
    }
    if (Test-Path -LiteralPath 'S:\docs\hello.txt' -PathType Leaf) {
      $Ready = $true
      break
    }
    Start-Sleep -Milliseconds 250
  }
  if (-not $Ready) {
    throw 'Drive S: did not mount within 60 seconds.'
  }
}

function Assert-CiMount($Fixtures, [System.Collections.Generic.List[string]]$Checks, [string]$MountRoot = 'S:\') {
  $MountRoot = $MountRoot.TrimEnd('\') + '\'
  $ExpectedFiles = @('docs\hello.txt', 'docs\nested\notes.md', 'media\large.bin')
  $Files = @(Get-ChildItem -LiteralPath $MountRoot -File -Recurse -Force)
  $ActualFiles = @($Files | ForEach-Object { $_.FullName.Substring($MountRoot.Length) } | Sort-Object)
  if (($ActualFiles -join "`n") -cne ($ExpectedFiles -join "`n")) {
    throw "File listing mismatch. Expected: $($ExpectedFiles -join ', '). Actual: $($ActualFiles -join ', ')."
  }
  $Checks.Add('Exact recursive file listing')

  $ExpectedSizes = @{ 'docs\hello.txt' = 20; 'docs\nested\notes.md' = $Fixtures.NotesLength; 'media\large.bin' = 33554432 }
  foreach ($File in $Files) {
    $RelativePath = $File.FullName.Substring($MountRoot.Length)
    if ($File.Length -ne $ExpectedSizes[$RelativePath]) {
      throw "Size mismatch for ${RelativePath}: expected $($ExpectedSizes[$RelativePath]), received $($File.Length)."
    }
    $Checks.Add("File size: $RelativePath ($($File.Length) bytes)")
  }
  if ([System.IO.File]::ReadAllText((Join-Path $MountRoot 'docs\hello.txt')) -cne $Fixtures.Hello) {
    throw 'Content mismatch for docs\hello.txt.'
  }
  $Checks.Add('Exact hello.txt content')

  $Offset = 20971520 + 123
  $Buffer = [byte[]]::new(4096)
  $Stream = [System.IO.FileStream]::new((Join-Path $MountRoot 'media\large.bin'), [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read)
  try {
    $null = $Stream.Seek($Offset, [System.IO.SeekOrigin]::Begin)
    $Read = 0
    while ($Read -lt $Buffer.Length) {
      $Count = $Stream.Read($Buffer, $Read, $Buffer.Length - $Read)
      if ($Count -eq 0) {
        throw "Range read ended after $Read bytes; expected 4096 bytes."
      }
      $Read += $Count
    }
  } finally {
    $Stream.Dispose()
  }
  for ($i = 0; $i -lt $Buffer.Length; $i++) {
    if ($Buffer[$i] -ne ((($Offset + $i) * 31 + 7) % 251)) {
      throw "Range content mismatch at byte $($Offset + $i)."
    }
  }
  $Checks.Add('4096-byte read at offset 20971643')
}

function Stop-CiProcess([System.Diagnostics.Process]$Process) {
  if ($null -ne $Process) {
    if (-not $Process.HasExited) {
      Stop-Process -InputObject $Process -Force
    }
    $Process.WaitForExit()
  }
}

function Stop-CiMount([System.Diagnostics.Process]$MountProcess) {
  if ($null -ne $MountProcess) {
    Stop-CiProcess $MountProcess
    if ([Environment]::GetLogicalDrives() -contains 'S:\') {
      & mountvol.exe S:\ /D
      if ($LASTEXITCODE -ne 0) {
        throw "Drive S: cleanup failed with exit code $LASTEXITCODE."
      }
    }
  }
}

function Assert-CiRangeFetch([string]$MountLog, [string]$Bucket, [string]$ObjectKey, [System.Collections.Generic.List[string]]$Checks) {
  $Requests = [regex]::Matches(
    (Read-CiSharedText $MountLog),
    ('s3 range request bucket="' + [regex]::Escape($Bucket) + '" key="' + [regex]::Escape($ObjectKey) + '" offset=\d+ length=(\d+) range=')
  )
  if ($Requests.Count -eq 0) {
    throw "The mount log has no range request for $ObjectKey."
  }
  [long]$FetchedBytes = 0
  foreach ($Request in $Requests) {
    $FetchedBytes += [long]$Request.Groups[1].Value
  }
  if ($FetchedBytes -le 0 -or $FetchedBytes -ge 8388608) {
    throw "Range fetch total is $FetchedBytes bytes; expected more than 0 and less than 8388608."
  }
  $Checks.Add("Range fetch total: $FetchedBytes bytes (less than 8388608)")
}

function Invoke-CiApi([string]$Path, [hashtable]$Body, [string]$Token) {
  $Request = @{ Uri = "$ApiBaseURL$Path"; TimeoutSec = 60 }
  if ($Token) { $Request.Headers = @{ Authorization = "Bearer $Token" } }
  if ($null -ne $Body) {
    $Request.Method = 'Post'
    $Request.ContentType = 'application/json'
    $Request.Body = ConvertTo-Json -InputObject $Body -Depth 10 -Compress
  }
  return Invoke-RestMethod @Request
}

function Export-CiLogs {
  foreach ($RawLog in Get-ChildItem -LiteralPath $WorkDir -Filter '*.raw') {
    $Text = [System.IO.File]::ReadAllText($RawLog.FullName)
    foreach ($Token in $SessionTokens) {
      $Text = $Text.Replace($Token, '[redacted]')
    }
    $Text = $Text -replace 'code=\d{6}', 'code=[redacted]'
    $Text = $Text -replace '(https?://[^\s"<>?]+)\?[^\s"<>]+', '$1?[redacted]'
    [System.IO.File]::WriteAllText([System.IO.Path]::ChangeExtension($RawLog.FullName, '.log'), $Text)
    Remove-Item -LiteralPath $RawLog.FullName
  }
}

function Start-CiPostgres([string]$WorkDir) {
  if (-not $env:PGBIN -or -not $env:PGDATA) {
    throw 'The runner must provide PGBIN and PGDATA.'
  }
  $Services = @(Get-Service -Name 'postgresql*')
  if ($Services.Count -ne 1 -or $Services[0].Status -ne 'Stopped') {
    throw 'Expected one stopped PostgreSQL service on the CI runner.'
  }
  $PostgresService = $Services[0]
  Set-Service -Name $PostgresService.Name -StartupType Manual
  try {
    Start-Service -Name $PostgresService.Name
    $env:PGPASSWORD = 'root'
    $Deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
      & (Join-Path $env:PGBIN 'pg_isready.exe') -h 127.0.0.1 -p 5432 -U postgres *> (Join-Path $WorkDir 'postgres.raw')
      if ($LASTEXITCODE -eq 0) { break }
      if ([DateTime]::UtcNow -ge $Deadline) { throw 'PostgreSQL did not become ready within 60 seconds.' }
      Start-Sleep -Milliseconds 250
    } while ($true)
    & (Join-Path $env:PGBIN 'createdb.exe') -h 127.0.0.1 -p 5432 -U postgres supadrive_ci *>> (Join-Path $WorkDir 'postgres.raw')
    if ($LASTEXITCODE -ne 0) { throw "Database creation failed with exit code $LASTEXITCODE." }
    return $PostgresService
  } catch {
    Stop-Service -Name $PostgresService.Name -Force
    throw
  }
}

function Start-CiApi([string]$RepoRoot, [string]$WorkDir, [System.Collections.Generic.List[string]]$Checks, [bool]$ReturnLoginCodes = $true) {
  $env:NODE_ENV = 'development'
  $env:HOST = '127.0.0.1'
  $env:PORT = '8080'
  $env:DATABASE_URL = 'postgresql://postgres:root@127.0.0.1:5432/supadrive_ci'
  $env:SESSION_SECRET = 'supadrive-ci-throwaway-session-secret'
  $env:SUPADRIVE_API_RETURN_LOGIN_CODES = $(if ($ReturnLoginCodes) { '1' } else { $null })
  $env:SUPADRIVE_EMAIL_PROVIDER = 'console'
  $env:SUPADRIVE_ALLOW_LEGACY_STORAGE_UPLOADS = 'false'
  $env:SUPADRIVE_STORAGE_BUCKET = 'supadrive-ci'
  $env:SUPADRIVE_STORAGE_REGION = 'us-east-1'
  $env:SUPADRIVE_STORAGE_PREFIX = 'tenants'
  $env:SUPADRIVE_STORAGE_ENDPOINT_URL = 'http://127.0.0.1:9000'
  $env:SUPADRIVE_STORAGE_ACCESS_KEY_ID = $env:AWS_ACCESS_KEY_ID
  $env:SUPADRIVE_STORAGE_SECRET_ACCESS_KEY = $env:AWS_SECRET_ACCESS_KEY
  # db:migrate builds the API before it runs the migrations.
  & pnpm --dir $RepoRoot --filter @supadrive/api db:migrate *> (Join-Path $WorkDir 'api-build-migrate.raw')
  if ($LASTEXITCODE -ne 0) { throw "API build or migration failed with exit code $LASTEXITCODE." }
  $Checks.Add('API build and migration')
  $ApiProcess = Start-Process -FilePath 'node' -ArgumentList 'dist/index.js' -WorkingDirectory (Join-Path $RepoRoot 'apps/api') -RedirectStandardError (Join-Path $WorkDir 'api.stderr.raw') -RedirectStandardOutput (Join-Path $WorkDir 'api.stdout.raw') -PassThru
  try {
    $Deadline = [DateTime]::UtcNow.AddSeconds(60)
    $Ready = $false
    while ([DateTime]::UtcNow -lt $Deadline) {
      if ($ApiProcess.HasExited) { throw "API exited with code $($ApiProcess.ExitCode)." }
      try {
        $Health = Invoke-RestMethod -Uri "$ApiBaseURL/readyz" -TimeoutSec 2
        if ($Health.ok -and $Health.dependencies.database -eq 'ok') {
          $Ready = $true
          break
        }
      } catch { }
      Start-Sleep -Milliseconds 250
    }
    if (-not $Ready) { throw 'API did not become ready within 60 seconds.' }
    $Checks.Add('API readiness with PostgreSQL')

    return $ApiProcess
  } catch {
    Stop-CiProcess $ApiProcess
    throw
  }
}

function Send-CiFixtures($Config, [string]$Token, [string]$UploadRoot, [System.Collections.Generic.List[string]]$Checks) {
  $BasePath = "/v1/teams/$($Config.tenantID)/workspaces/$($Config.workspaceID)/file-spaces/$($Config.fileSpaceID)"
  $Snapshot = Invoke-CiApi "$BasePath/items" $null $Token
  $Revision = $Snapshot.revision
  $Parents = @{}
  $LargeObjectKey = $null
  foreach ($Path in @('docs', 'docs\nested', 'media', 'docs\hello.txt', 'docs\nested\notes.md', 'media\large.bin')) {
    $LocalPath = Join-Path $UploadRoot $Path
    $IsFile = Test-Path -LiteralPath $LocalPath -PathType Leaf
    $ParentPath = Split-Path $Path -Parent
    $Body = @{
      deviceID = $Config.deviceID
      idempotencyKey = [guid]::NewGuid().ToString()
      baseRevision = $Revision
      kind = $(if ($IsFile) { 'file' } else { 'folder' })
      name = Split-Path $Path -Leaf
      parentItemID = $(if ($ParentPath) { $Parents[$ParentPath] } else { $null })
    }
    if ($IsFile) {
      $Body.sizeBytes = (Get-Item -LiteralPath $LocalPath).Length
      $Body.contentType = 'application/octet-stream'
    }
    $Created = Invoke-CiApi "$BasePath/items" $Body $Token
    if (-not $IsFile) {
      if ($Created.status -ne 'committed') { throw "Folder creation did not commit: $Path" }
      $Parents[$Path] = $Created.item.id
      $Revision = $Created.revision
      $Checks.Add("API folder creation: $Path")
      continue
    }
    if ($Created.status -ne 'uploading' -or $Created.upload.method -ne 'PUT') { throw "Expected a whole-file upload grant: $Path" }
    $UploadHeaders = @{}
    foreach ($Header in $Created.upload.headers.PSObject.Properties) {
      $UploadHeaders[$Header.Name] = [string]$Header.Value
    }
    $null = Invoke-RestMethod -Uri $Created.upload.url -Method $Created.upload.method -Headers $UploadHeaders -InFile $LocalPath -TimeoutSec 120
    $Finalized = Invoke-CiApi "$BasePath/uploads/$($Created.upload.id)/finalize" @{
      deviceID = $Config.deviceID; idempotencyKey = [guid]::NewGuid().ToString(); baseRevision = $Created.revision
    } $Token
    if ($Finalized.status -ne 'committed' -or $Finalized.item.sizeBytes -ne $Body.sizeBytes -or $Finalized.item.objectKey -cne $Created.upload.objectKey) {
      throw "Upload finalization mismatch: $Path"
    }
    $Revision = $Finalized.revision
    if ($Path -eq 'media\large.bin') { $LargeObjectKey = $Finalized.item.objectKey }
    $Checks.Add("API create, signed PUT, and finalize: $Path")
  }

  return $LargeObjectKey
}

function Install-CiDesktop([string]$InstallerPath, [string]$InstallLog) {
  $InstallProcess = Start-Process -FilePath $InstallerPath -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$InstallLog`"" -PassThru -Wait
  if ($InstallProcess.ExitCode -ne 0) {
    throw "Supadrive installation failed with exit code $($InstallProcess.ExitCode)."
  }
}

function Uninstall-CiDesktop([string]$Uninstaller, [string]$UninstallLog) {
  $UninstallProcess = Start-Process -FilePath $Uninstaller -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$UninstallLog`"" -PassThru -Wait
  if ($UninstallProcess.ExitCode -ne 0) {
    throw "Supadrive removal failed with exit code $($UninstallProcess.ExitCode)."
  }
}
