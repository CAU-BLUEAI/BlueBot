<#
.SYNOPSIS
    BlueBot 一致性备份（不含任何凭据）。

.DESCRIPTION
    备份 runtime\bluebot.db（node:sqlite VACUUM INTO）、runtime\projects、
    runtime\dsh-home\skills、runtime\dsh-home\profiles\web\cordis.patch.yml、
    runtime\heartbeat.json（存在时）及 dsh-plugins\dsh-bluebot\lib。

    明确排除 .env、.credentials.yaml 及任何 token/密钥文件。manifest.json
    记录每个文件的相对路径、大小、SHA-256、备份时间与插件版本。

.PARAMETER Destination
    备份目录，默认 runtime\backups\<yyyyMMdd-HHmmss>。

.PARAMETER DryRun
    只打印计划，不创建目录、不运行 VACUUM、不写 manifest。

.EXAMPLE
    .\scripts\backup.ps1 -DryRun

.EXAMPLE
    .\scripts\backup.ps1
#>
[CmdletBinding()]
param(
    [string]$Destination = '',
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\', '/')
$backupRoot = [IO.Path]::GetFullPath((Join-Path $repoRoot 'runtime\backups')).TrimEnd('\', '/')

if ([string]::IsNullOrWhiteSpace($Destination)) {
    $Destination = Join-Path $backupRoot (Get-Date -Format 'yyyyMMdd-HHmmss')
}
$Destination = [IO.Path]::GetFullPath($Destination).TrimEnd('\', '/')

function Test-PathSameOrChild {
    param([string]$Child, [string]$Parent)
    $comparison = [StringComparison]::OrdinalIgnoreCase
    $c = [IO.Path]::GetFullPath($Child).TrimEnd('\', '/')
    $p = [IO.Path]::GetFullPath($Parent).TrimEnd('\', '/')
    if ($c.Equals($p, $comparison)) { return $true }
    return $c.StartsWith($p + [IO.Path]::DirectorySeparatorChar, $comparison)
}

$forbiddenRoots = @(
    [IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.dsh')),
    'E:\AI\Coding\Projects\BlueAgent'
)
foreach ($forbidden in $forbiddenRoots) {
    if (Test-PathSameOrChild -Child $Destination -Parent $forbidden) {
        throw "备份目录不能位于受保护目录：$forbidden"
    }
}
if (Test-PathSameOrChild -Child $repoRoot -Parent $Destination) {
    throw '备份目录不能是仓库根或其父目录。'
}

function Test-ForbiddenCredentialPath {
    param([string]$Path)
    $name = [IO.Path]::GetFileName($Path)
    return $name.Equals('.env', [StringComparison]::OrdinalIgnoreCase) -or
        $name.Equals('.credentials.yaml', [StringComparison]::OrdinalIgnoreCase) -or
        $name.Equals('.credentials.yml', [StringComparison]::OrdinalIgnoreCase) -or
        $name -match '(?i)(token|secret|credential).*\.(json|ya?ml|txt)$'
}

$sources = @(
    @{ Path = 'runtime\bluebot.db'; Kind = 'database'; Required = $true },
    @{ Path = 'runtime\projects'; Kind = 'directory'; Required = $true },
    @{ Path = 'runtime\dsh-home\skills'; Kind = 'directory'; Required = $true },
    @{ Path = 'runtime\dsh-home\profiles\web\cordis.patch.yml'; Kind = 'file'; Required = $true },
    @{ Path = 'runtime\heartbeat.json'; Kind = 'file'; Required = $false },
    @{ Path = 'dsh-plugins\dsh-bluebot\lib'; Kind = 'directory'; Required = $true }
)

$pluginVersion = ''
$pluginManifest = Join-Path $repoRoot 'dsh-plugins\dsh-bluebot\package.json'
if (Test-Path -LiteralPath $pluginManifest) {
    try { $pluginVersion = [string](Get-Content -LiteralPath $pluginManifest -Raw -Encoding UTF8 | ConvertFrom-Json).version }
    catch { throw "插件 package.json 无法解析：$pluginManifest" }
}

$plannedFiles = New-Object System.Collections.Generic.List[object]
$missingRequired = New-Object System.Collections.Generic.List[string]

foreach ($source in $sources) {
    $full = Join-Path $repoRoot $source.Path
    if (-not (Test-Path -LiteralPath $full)) {
        if ($source.Required) { $missingRequired.Add($source.Path); continue }
        Write-Host ("[backup] skip      {0}（不存在）" -f $source.Path)
        continue
    }
    if ($source.Kind -eq 'directory') {
        foreach ($file in @(Get-ChildItem -LiteralPath $full -Recurse -File -Force)) {
            if (Test-ForbiddenCredentialPath $file.FullName) { continue }
            $plannedFiles.Add([pscustomobject]@{ Source = $file.FullName; Kind = 'file' })
        }
    }
    else {
        if (Test-ForbiddenCredentialPath $full) { throw "禁止备份凭据文件：$($source.Path)" }
        $plannedFiles.Add([pscustomobject]@{ Source = $full; Kind = $source.Kind })
    }
}

if ($missingRequired.Count -gt 0) {
    throw ('缺少必需备份项：' + ($missingRequired -join ', '))
}
if ($plannedFiles.Count -eq 0) { throw '没有可备份文件。' }

$sourceBytes = 0L
foreach ($item in $plannedFiles) {
    if (Test-Path -LiteralPath $item.Source) {
        $sourceBytes += (Get-Item -LiteralPath $item.Source).Length
    }
}
$minimumFree = ($sourceBytes * 1.2) + (20MB)
$root = [IO.Path]::GetPathRoot($Destination)
if ([string]::IsNullOrWhiteSpace($root)) { throw '无法判断备份目标磁盘。' }
$available = (New-Object IO.DriveInfo($root)).AvailableFreeSpace

Write-Host '==== BlueBot backup ===='
Write-Host ("[backup] repo       {0}" -f $repoRoot)
Write-Host ("[backup] destination{0}" -f (' ' + $Destination))
Write-Host ("[backup] plugin     {0}" -f $(if ($pluginVersion) { $pluginVersion } else { 'unknown' }))
Write-Host ("[backup] files      {0}，source bytes={1}，free={2}" -f $plannedFiles.Count, $sourceBytes, $available)

if ($available -lt $minimumFree) {
    throw ('磁盘可用空间不足：需要至少 {0:N0} 字节，当前 {1:N0} 字节。' -f $minimumFree, $available)
}
if ($DryRun) {
    Write-Host '[backup] DryRun：未创建目录、未执行 VACUUM、未写 manifest。'
    [pscustomobject]@{
        Status        = 'DryRun'
        Destination   = $Destination
        FileCount     = $plannedFiles.Count
        SourceBytes   = $sourceBytes
        MinimumFree   = [int64]$minimumFree
        AvailableFree = $available
        PluginVersion = $pluginVersion
    }
    return
}

if (Test-Path -LiteralPath $Destination) { throw "备份目录已存在：$Destination" }
$filesRoot = Join-Path $Destination 'files'
$null = New-Item -ItemType Directory -Path $filesRoot -Force

function Copy-TreeToBackup {
    param([string]$SourceRoot, [string]$TargetRoot)
    $sourceFull = [IO.Path]::GetFullPath($SourceRoot)
    foreach ($file in @(Get-ChildItem -LiteralPath $sourceFull -Recurse -File -Force)) {
        if (Test-ForbiddenCredentialPath $file.FullName) { continue }
        $relative = $file.FullName.Substring($sourceFull.Length).TrimStart('\', '/')
        $target = Join-Path $TargetRoot $relative
        $dir = Split-Path -Parent $target
        $null = New-Item -ItemType Directory -Path $dir -Force
        Copy-Item -LiteralPath $file.FullName -Destination $target -Force
    }
}

$dbSource = Join-Path $repoRoot 'runtime\bluebot.db'
$dbTarget = Join-Path $filesRoot 'runtime\bluebot.db'
$dbDir = Split-Path -Parent $dbTarget
$null = New-Item -ItemType Directory -Path $dbDir -Force
$vacuumScript = @(
    "import { DatabaseSync } from 'node:sqlite';",
    "const source = process.argv[1];",
    "const target = process.argv[2];",
    "const db = new DatabaseSync(source);",
    "try { db.prepare('VACUUM INTO ?').run(target); } finally { db.close(); }"
) -join "`n"
& node --input-type=module -e $vacuumScript $dbSource $dbTarget
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $dbTarget)) {
    throw "SQLite VACUUM INTO 失败（exit=$LASTEXITCODE）。"
}

Copy-TreeToBackup -SourceRoot (Join-Path $repoRoot 'runtime\projects') -TargetRoot (Join-Path $filesRoot 'runtime\projects')
Copy-TreeToBackup -SourceRoot (Join-Path $repoRoot 'runtime\dsh-home\skills') -TargetRoot (Join-Path $filesRoot 'runtime\dsh-home\skills')
Copy-TreeToBackup -SourceRoot (Join-Path $repoRoot 'dsh-plugins\dsh-bluebot\lib') -TargetRoot (Join-Path $filesRoot 'dsh-plugins\dsh-bluebot\lib')

$singleFiles = @(
    'runtime\dsh-home\profiles\web\cordis.patch.yml',
    'runtime\heartbeat.json'
)
foreach ($relativeSource in $singleFiles) {
    $source = Join-Path $repoRoot $relativeSource
    if (-not (Test-Path -LiteralPath $source)) { continue }
    $target = Join-Path $filesRoot $relativeSource
    $dir = Split-Path -Parent $target
    $null = New-Item -ItemType Directory -Path $dir -Force
    Copy-Item -LiteralPath $source -Destination $target -Force
}

$backedUpAt = (Get-Date).ToUniversalTime().ToString('o')
$entries = New-Object System.Collections.Generic.List[object]
foreach ($file in @(Get-ChildItem -LiteralPath $filesRoot -Recurse -File -Force)) {
    $relativeBackup = $file.FullName.Substring($Destination.Length).TrimStart('\', '/').Replace('\', '/')
    $relativeSource = $file.FullName.Substring($filesRoot.Length).TrimStart('\', '/') -replace '\\', '/'
    if ([string]::IsNullOrWhiteSpace($relativeSource) -or ([IO.Path]::IsPathRooted($relativeSource)) -or (($relativeSource -split '[\\/]') -contains '..')) {
        throw "备份相对路径非法：$relativeSource"
    }
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $entries.Add([ordered]@{
        path = $relativeSource
        backupPath = $relativeBackup
        size = [int64]$file.Length
        sha256 = $hash
        backedUpAt = $backedUpAt
        pluginVersion = $pluginVersion
    })
}

$manifest = [ordered]@{
    schemaVersion = 1
    kind = 'bluebot-backup'
    createdAt = $backedUpAt
    sourceRoot = $repoRoot
    pluginVersion = $pluginVersion
    excludes = @('.env', '.credentials.yaml', 'token/secret/credential files')
    items = $entries.ToArray()
}
$manifestPath = Join-Path $Destination 'manifest.json'
$manifestJson = $manifest | ConvertTo-Json -Depth 8
[IO.File]::WriteAllText($manifestPath, $manifestJson + "`r`n", (New-Object Text.UTF8Encoding($false)))

Write-Host ("[backup] 完成：{0} 个文件，manifest={1}" -f $entries.Count, $manifestPath) -ForegroundColor Green
[pscustomobject]@{
    Status        = 'OK'
    Destination   = $Destination
    Manifest      = $manifestPath
    FileCount     = $entries.Count
    SourceBytes   = $sourceBytes
    PluginVersion = $pluginVersion
}