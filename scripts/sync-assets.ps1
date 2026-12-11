<#
.SYNOPSIS
    将仓库 profile\skills 同步到 BlueBot 隔离的 DSH_HOME，并准备运行目录。

.DESCRIPTION
    只写入 BlueBot 仓库内的 runtime 目录，绝不读写 C:\Users\<user>\.dsh，
    也绝不写入 E:\AI\Coding\Projects\BlueAgent。

    同步语义是"合并覆盖"，不是镜像：
      - profile\skills 下的每个 Skill 目录被复制（覆盖同名文件）到
        <DSH_HOME>\skills\；
      - 目标目录里来自其他来源的 Skill 目录（例如后续从 BlueAgent 只读复制的
        office-doc-extract、或运行期新增的 Skill）保持原样，不删除、不改写。

.PARAMETER DshHome
    BlueBot 的隔离 DSH_HOME。默认当前工程的 runtime\dsh-home。
    允许覆盖，但会被校验：不得指向 $env:USERPROFILE\.dsh 或其子目录。

.PARAMETER RuntimeRoot
    BlueBot 的 runtime 根目录（放 workspaces\projects\logs）。默认取 DshHome 的父目录。

.PARAMETER RepoRoot
    仓库根目录。默认取本脚本所在目录的父目录。

.EXAMPLE
    .\scripts\sync-assets.ps1
#>
[CmdletBinding()]
param(
    [string]$DshHome = '',
    [string]$RuntimeRoot = '',
    [string]$RepoRoot = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# ── 路径工具 ─────────────────────────────────────────────────────────────────
function Get-NormalizedPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    return [System.IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
}

function Test-PathSameOrChild {
    param(
        [Parameter(Mandatory = $true)][string]$Child,
        [Parameter(Mandatory = $true)][string]$Parent
    )
    $c = Get-NormalizedPath $Child
    $p = Get-NormalizedPath $Parent
    $comparison = [System.StringComparison]::OrdinalIgnoreCase
    if ($c.Equals($p, $comparison)) { return $true }
    return $c.StartsWith($p + [System.IO.Path]::DirectorySeparatorChar, $comparison) -or
           $c.StartsWith($p + [System.IO.Path]::AltDirectorySeparatorChar, $comparison)
}

function Assert-IsolatedTarget {
    param(
        [Parameter(Mandatory = $true)][string]$Target,
        [Parameter(Mandatory = $true)][string]$Label
    )
    $personalHome = [System.IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.dsh'))
    if (Test-PathSameOrChild -Child $Target -Parent $personalHome) {
        throw "$Label 不能指向个人 DSH 目录（$personalHome）。BlueBot 必须使用独立 DSH_HOME。"
    }
    $blueAgent = 'E:\AI\Coding\Projects\BlueAgent'
    if ((Test-Path -LiteralPath $blueAgent) -and (Test-PathSameOrChild -Child $Target -Parent $blueAgent)) {
        throw "$Label 不能指向 BlueAgent 工程（$blueAgent）。该工程只读。"
    }
}

# ── 解析参数 ─────────────────────────────────────────────────────────────────
if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = Split-Path -Parent $PSScriptRoot
}
$RepoRoot = Get-NormalizedPath $RepoRoot

if ([string]::IsNullOrWhiteSpace($DshHome)) {
    $DshHome = Join-Path $RepoRoot 'runtime\dsh-home'
}
$DshHome = Get-NormalizedPath $DshHome
if ([string]::IsNullOrWhiteSpace($RuntimeRoot)) {
    $RuntimeRoot = Split-Path -Parent $DshHome
}
$RuntimeRoot = Get-NormalizedPath $RuntimeRoot

Assert-IsolatedTarget -Target $DshHome -Label 'DSH_HOME'
Assert-IsolatedTarget -Target $RuntimeRoot -Label 'RuntimeRoot'

$sourceSkills = Join-Path $RepoRoot 'profile\skills'
if (-not (Test-Path -LiteralPath $sourceSkills)) {
    throw "找不到 Skill 源目录：$sourceSkills"
}

# ── 创建目录 ─────────────────────────────────────────────────────────────────
$skillsTarget = Join-Path $DshHome 'skills'
$directories = @(
    $DshHome,
    $skillsTarget,
    (Join-Path $RuntimeRoot 'workspaces'),
    (Join-Path $RuntimeRoot 'projects'),
    (Join-Path $RuntimeRoot 'logs')
)

$created = New-Object System.Collections.Generic.List[string]
foreach ($dir in $directories) {
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        $created.Add($dir)
        Write-Host "[sync-assets] created  $dir"
    }
}

# ── 同步 Skill（合并覆盖）────────────────────────────────────────────────────
$skillNames = New-Object System.Collections.Generic.List[string]
$filesCopied = 0
$entries = @(Get-ChildItem -LiteralPath $sourceSkills -Force)

foreach ($entry in $entries) {
    $destination = Join-Path $skillsTarget $entry.Name
    if ($entry.PSIsContainer) {
        $sourceFiles = @(Get-ChildItem -LiteralPath $entry.FullName -Recurse -File -Force)
        $null = New-Item -ItemType Directory -Path $destination -Force
        Copy-Item -Path (Join-Path $entry.FullName '*') -Destination $destination -Recurse -Force
        $filesCopied += $sourceFiles.Count
    }
    else {
        Copy-Item -LiteralPath $entry.FullName -Destination $destination -Force
        $filesCopied += 1
    }
    $skillNames.Add($entry.Name)
}

Write-Host ("[sync-assets] skills   {0} 项同步到 {1}（{2} 个文件）" -f $skillNames.Count, $skillsTarget, $filesCopied)

# 已存在但不在仓库 profile\skills 里的 Skill：保持原样，仅提示。
$foreign = @(Get-ChildItem -LiteralPath $skillsTarget -Force |
    Where-Object { $skillNames -notcontains $_.Name })
foreach ($item in $foreign) {
    Write-Host "[sync-assets] keep     $($item.Name)（目标独有，未改动）"
}

# ── 返回结果（唯一的管道输出）────────────────────────────────────────────────
[pscustomobject]@{
    Status       = 'OK'
    RepoRoot     = $RepoRoot
    DshHome      = $DshHome
    RuntimeRoot  = $RuntimeRoot
    SkillsTarget = $skillsTarget
    Skills       = ($skillNames -join ',')
    FilesCopied  = $filesCopied
    CreatedDirs  = ($created -join ';')
}
