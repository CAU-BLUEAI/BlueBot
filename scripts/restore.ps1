<#
.SYNOPSIS
    从 BlueBot manifest 备份恢复数据。

.DESCRIPTION
    先检查 3090 是否监听；正在监听且未指定 -Force 时拒绝恢复。
    随后逐项校验 manifest.json 中的 SHA-256，再恢复到仓库相对路径。
    凭据从不包含在备份中；企微 Secret 与模型 API Key 必须另行恢复。

.PARAMETER Source
    备份目录（含 manifest.json）。

.PARAMETER DryRun
    只校验来源、监听状态和 SHA-256，不写任何目标文件。

.PARAMETER Force
    允许在 3090 正在监听时恢复。恢复期间仍可能发生写入冲突，应先停写/停服务。

.EXAMPLE
    .\scripts\restore.ps1 -Source .\runtime\backups\20261210-120000 -DryRun

.EXAMPLE
    .\scripts\restore.ps1 -Source .\runtime\backups\20261210-120000 -Force
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Source,
    [switch]$DryRun,
    [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\', '/')
$Source = [IO.Path]::GetFullPath($Source).TrimEnd('\', '/')
$manifestPath = Join-Path $Source 'manifest.json'

if (-not (Test-Path -LiteralPath $manifestPath)) {
    throw "找不到备份清单：$manifestPath"
}

function Test-PathSameOrChild {
    param([string]$Child, [string]$Parent)
    $comparison = [StringComparison]::OrdinalIgnoreCase
    $c = [IO.Path]::GetFullPath($Child).TrimEnd('\', '/')
    $p = [IO.Path]::GetFullPath($Parent).TrimEnd('\', '/')
    if ($c.Equals($p, $comparison)) { return $true }
    return $c.StartsWith($p + [IO.Path]::DirectorySeparatorChar, $comparison)
}

$portListening = $false
try {
    $portListening = @(Get-NetTCPConnection -LocalPort 3090 -State Listen -ErrorAction SilentlyContinue).Count -gt 0
}
catch {
    $portListening = $false
}
if ($portListening -and -not $Force) {
    throw '3090 正在监听。请先停止 BlueBot/写入，或明确使用 -Force。'
}

$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($null -eq $manifest.items) { throw 'manifest.json 缺少 items。' }

$items = @($manifest.items)
$validated = New-Object System.Collections.Generic.List[object]
$errors = New-Object System.Collections.Generic.List[string]

foreach ($item in $items) {
    $relative = [string]$item.path
    if ([string]::IsNullOrWhiteSpace($relative) -or [IO.Path]::IsPathRooted($relative) -or (($relative -split '[\\/]') -contains '..')) {
        $errors.Add("非法 path：$relative")
        continue
    }
    if ($relative -eq '.env' -or $relative -like '*/.env' -or $relative -like '*/.credentials.yaml') {
        $errors.Add("manifest 包含凭据路径：$relative")
        continue
    }
    $backupRelative = if ($item.backupPath) { [string]$item.backupPath } else { $relative }
    $sourceFile = Join-Path $Source ($backupRelative.Replace('/', '\'))
    if (-not (Test-Path -LiteralPath $sourceFile)) {
        $errors.Add("缺少备份文件：$relative")
        continue
    }
    $sourceFile = [IO.Path]::GetFullPath($sourceFile)
    if (-not (Test-PathSameOrChild -Child $sourceFile -Parent $Source)) {
        $errors.Add("备份路径越界：$relative")
        continue
    }
    $hash = (Get-FileHash -LiteralPath $sourceFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne ([string]$item.sha256).ToLowerInvariant()) {
        $errors.Add("SHA-256 不匹配：$relative")
        continue
    }
    $target = Join-Path $repoRoot ($relative.Replace('/', '\'))
    $target = [IO.Path]::GetFullPath($target)
    if (-not (Test-PathSameOrChild -Child $target -Parent $repoRoot)) {
        $errors.Add("目标路径越界：$relative")
        continue
    }
    $validated.Add([pscustomobject]@{ Relative = $relative; Source = $sourceFile; Target = $target })
}

if ($errors.Count -gt 0) {
    throw ("备份校验失败：" + [Environment]::NewLine + ($errors -join [Environment]::NewLine))
}

Write-Host '==== BlueBot restore ===='
Write-Host ("[restore] source    {0}" -f $Source)
Write-Host ("[restore] files     {0}" -f $validated.Count)
Write-Host ("[restore] port 3090 {0}" -f $(if ($portListening) { 'listening (Force)' } else { 'not listening' }))
if ($DryRun) {
    Write-Host '[restore] DryRun：校验通过，未写入任何目标文件。'
    [pscustomobject]@{
        Status       = 'DryRun'
        Source       = $Source
        FileCount    = $validated.Count
        PortListening = $portListening
    }
    return
}

foreach ($item in $validated) {
    $dir = Split-Path -Parent $item.Target
    $null = New-Item -ItemType Directory -Path $dir -Force
    Copy-Item -LiteralPath $item.Source -Destination $item.Target -Force
}

Write-Host ("[restore] 已恢复 {0} 个文件。" -f $validated.Count) -ForegroundColor Green
Write-Host ''
Write-Host '需要人工核对：' -ForegroundColor Yellow
Write-Host '  1. 企微 BotID/BotSecret 是否已在 .env 或独立凭据文件中恢复并可用（备份不含凭据）。'
Write-Host '  2. 模型 API Key 是否已在 runtime\dsh-home\.credentials.yaml 中恢复为正确 ref。'
Write-Host '  3. 启动服务后检查 /dsh-bluebot/api/status、企微在线状态和心跳文件。'
Write-Host '  4. 若数据库由不同插件版本产生，先只读打开验证，再确认兼容性。'

[pscustomobject]@{
    Status      = 'OK'
    Source      = $Source
    FileCount   = $validated.Count
    PortListening = $portListening
}