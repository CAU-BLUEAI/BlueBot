<#
.SYNOPSIS
    后台等待 BlueBot 的实时 token，打印高亮访问地址并自动打开浏览器窗口。

.DESCRIPTION
    由 start-bluebot.bat 以 start /b 启动，与主控制台共享输出。
    每次检测到新的启动日志 token（含快速配置重启后的新 token）时：
      1. 调用 open-ui.ps1 -ConsoleBanner 打印高亮访问地址；
      2. 由 open-ui.ps1 打开 Edge / Chrome 的 --app 独立窗口。
    服务停止约 30 个轮询周期后自动退出。
#>
[CmdletBinding()]
param(
    [int]$Port = 3090,
    [int]$StartupTimeoutSeconds = 120,
    [int]$DownExitTicks = 30
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'SilentlyContinue'

$openUi = Join-Path $PSScriptRoot 'open-ui.ps1'
$lastTokenLog = ''
$sawUp = $false
$down = 0
$deadline = (Get-Date).AddSeconds($StartupTimeoutSeconds)

while ($true) {
    $info = $null
    try { $info = & $openUi -Port $Port -DryRun 6>$null | Select-Object -Last 1 } catch { $info = $null }

    if ($null -ne $info) {
        if ($info.PortListening) {
            $sawUp = $true
            $down = 0
        }
        elseif ($sawUp) {
            $down++
        }

        $tokenLog = [string]$info.TokenLog
        if ($info.PortListening -and $info.TokenUsed -and $tokenLog -and $tokenLog -ne $lastTokenLog) {
            $lastTokenLog = $tokenLog
            $deadline = (Get-Date).AddSeconds($StartupTimeoutSeconds)
            Start-Sleep -Milliseconds 250
            try {
                if ($env:BLUEBOT_NO_BROWSER -eq '1') {
                    & $openUi -Port $Port -ConsoleBanner -DryRun | Out-Null
                }
                else {
                    & $openUi -Port $Port -ConsoleBanner | Out-Null
                }
            }
            catch { }
            break
        }
    }

    if ($down -ge $DownExitTicks) { break }
    if (-not $sawUp -and (Get-Date) -gt $deadline) { break }
    Start-Sleep -Milliseconds 700
}
