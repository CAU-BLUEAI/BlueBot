<#
.SYNOPSIS
    为 BlueBot 的局域网访问添加或删除 Windows 防火墙入站规则。

.DESCRIPTION
    只放行 TCP 端口，作用域限制在 Domain / Private 网络；不开放 Public 网络。
    首次使用需要管理员权限，脚本会自动请求 UAC 提权。
#>
[CmdletBinding()]
param(
    [int]$Port = 3090,
    [switch]$Remove,
    [switch]$NoElevate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ruleName = "BlueBot DSH Web (TCP $Port)"
$repoRoot = Split-Path -Parent $PSScriptRoot
$marker = Join-Path $repoRoot 'runtime\lan-firewall.ok'

function Test-Admin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Write-FirewallMarker {
    $markerText = @(
        "port=$Port"
        "rule=$ruleName"
        "time=$((Get-Date).ToString('o'))"
        ''
    ) -join [Environment]::NewLine
    Set-Content -LiteralPath $marker -Value $markerText -Encoding UTF8
}

$existingRule = $false
$previousEap = $ErrorActionPreference
try {
    $ErrorActionPreference = 'Continue'
    $null = & netsh advfirewall firewall show rule name="$ruleName" 2>$null
    if ($LASTEXITCODE -eq 0) { $existingRule = $true }
}
catch { }
finally {
    $ErrorActionPreference = $previousEap
}

if (-not (Test-Admin)) {
    if (-not $Remove -and $existingRule) {
        Write-FirewallMarker
        Write-Host ("防火墙规则已存在：{0}" -f $ruleName) -ForegroundColor Green
        exit 0
    }
    if ($NoElevate) {
        Write-Host '需要管理员权限才能修改 Windows 防火墙。请右键“以管理员身份运行”本脚本。' -ForegroundColor Yellow
        exit 2
    }
    $argLine = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Port {1}' -f $PSCommandPath, $Port
    if ($Remove) { $argLine += ' -Remove' }
    try {
        $process = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine -Wait -PassThru
        exit $process.ExitCode
    }
    catch {
        Write-Host '已跳过防火墙放行（未获得管理员权限）。局域网其他机器可能无法访问。' -ForegroundColor Yellow
        exit 2
    }
}

if ($Remove) {
    Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
    Write-Host ("已删除防火墙规则：{0}" -f $ruleName) -ForegroundColor Green
    exit 0
}

if (-not $existingRule) {
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Domain,Private -Description 'BlueBot DSH Web LAN access' | Out-Null
    Write-Host ("已添加防火墙规则：{0}（Domain/Private，TCP {1}）" -f $ruleName, $Port) -ForegroundColor Green
}
else {
    Set-NetFirewallRule -DisplayName $ruleName -Enabled True -Direction Inbound -Action Allow -Profile Domain,Private | Out-Null
    Write-Host ("防火墙规则已存在并启用：{0}" -f $ruleName) -ForegroundColor Green
}

Write-FirewallMarker
Write-Host '局域网入站放行完成。其他机器使用启动窗口里高亮的 http://<本机IP>:3090/?token=... 访问。' -ForegroundColor Cyan
