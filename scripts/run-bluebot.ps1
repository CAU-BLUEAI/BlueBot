<#
.SYNOPSIS
    BlueBot 计划任务包装器：处理退出码 3 与有限次重启。

.DESCRIPTION
    启动 scripts\start-bluebot.ps1。退出码 3 表示企微被其他连接踢线，
    立即以 3 退出且不重试；其他非 0 退出码等待 30 秒后重试，最多 5 次。
    任务计划程序仅负责启动本脚本，不再配置自身重启策略。

.PARAMETER Port
    传给 start-bluebot.ps1 的端口，默认 3090。

.PARAMETER DryRun
    只打印将执行的命令与重启策略，不启动服务。

.EXAMPLE
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\run-bluebot.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [int]$Port = 3090,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$startScript = Join-Path $PSScriptRoot 'start-bluebot.ps1'
$maxRetries = 5
$retryDelaySeconds = 30
$kickedExitCode = 3

if (-not (Test-Path -LiteralPath $startScript)) {
    throw "找不到启动脚本：$startScript"
}

Write-Host ('[run] repo        {0}' -f $repoRoot)
Write-Host ('[run] command     powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" -Port {1}' -f $startScript, $Port)
Write-Host ('[run] retry       non-zero except {0}: {1}s, max {2}' -f $kickedExitCode, $retryDelaySeconds, $maxRetries)

if ($DryRun) {
    Write-Host '[run] DryRun：不启动服务。'
    [pscustomobject]@{
        Status              = 'DryRun'
        RepoRoot            = $repoRoot
        StartScript         = $startScript
        Port                = $Port
        KickedExitCode      = $kickedExitCode
        RetryDelaySeconds   = $retryDelaySeconds
        MaxRetries          = $maxRetries
    }
    return
}

$attempt = 0
while ($true) {
    if ($attempt -gt 0) {
        Write-Host ('[run] 第 {0}/{1} 次重试，等待 {2} 秒...' -f $attempt, $maxRetries, $retryDelaySeconds)
        Start-Sleep -Seconds $retryDelaySeconds
    }

    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $startScript -Port $Port
    $exitCode = $LASTEXITCODE
    if ($null -eq $exitCode) { $exitCode = 1 }
    Write-Host ('[run] start-bluebot.ps1 exit={0}' -f $exitCode)

    if ($exitCode -eq 0) { exit 0 }
    if ($exitCode -eq $kickedExitCode) {
        Write-Host '[run] 企微连接被踢线（exit 3），不自动重试。'
        exit $kickedExitCode
    }
    if ($attempt -ge $maxRetries) {
        Write-Host ('[run] 已重试 {0} 次仍失败，停止。' -f $maxRetries)
        exit $exitCode
    }
    $attempt += 1
}