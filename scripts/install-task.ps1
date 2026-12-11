<#
.SYNOPSIS
    注册 BlueBot Windows 计划任务（开机启动，可选登录时启动）。

.DESCRIPTION
    任务只启动 scripts\run-bluebot.ps1。重启策略由包装脚本执行：
    退出码 3（企微被踢线）不重启；其他非 0 退出码延迟 30 秒重试，最多 5 次。
    任务计划程序本身不配置无限重启。

    需要管理员权限才能注册开机任务。使用 -DryRun 只打印将要注册的内容，
    不创建、不修改、不删除任何任务或文件。

.PARAMETER TaskName
    计划任务名称，默认 BlueBot。

.PARAMETER AtLogon
    除开机触发外，再增加当前用户登录触发。

.PARAMETER DryRun
    只打印注册内容，不实际注册。

.PARAMETER Uninstall
    调用 scripts\uninstall-task.ps1 删除同名任务。

.PARAMETER Port
    传给 start-bluebot.ps1 的端口，默认 3090。

.EXAMPLE
    .\scripts\install-task.ps1 -DryRun

.EXAMPLE
    (以管理员身份运行) .\scripts\install-task.ps1 -AtLogon
#>
[CmdletBinding()]
param(
    [string]$TaskName = 'BlueBot',
    [switch]$AtLogon,
    [switch]$DryRun,
    [switch]$Uninstall,
    [int]$Port = 3090
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$runScript = Join-Path $PSScriptRoot 'run-bluebot.ps1'
$uninstallScript = Join-Path $PSScriptRoot 'uninstall-task.ps1'
$description = 'BlueBot DSH Web service (startup; exit code 3 is not retried)'

function Test-Admin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if ([string]::IsNullOrWhiteSpace($TaskName)) {
    throw 'TaskName 不能为空。'
}
if ($Port -lt 1 -or $Port -gt 65535) {
    throw "端口非法：$Port（应在 1..65535）。"
}
if (-not (Test-Path -LiteralPath $runScript)) {
    throw "找不到包装脚本：$runScript"
}

if ($Uninstall) {
    if ($DryRun) {
        Write-Host ("[install-task] DryRun：将调用 {0} -TaskName {1}" -f $uninstallScript, $TaskName)
        [pscustomobject]@{
            Status   = 'DryRun'
            Action   = 'Uninstall'
            TaskName = $TaskName
            Script   = $uninstallScript
        }
        return
    }
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $uninstallScript -TaskName $TaskName
    exit $LASTEXITCODE
}

$arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Port {1}' -f $runScript, $Port
$userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name

Write-Host '==== BlueBot install-task ===='
Write-Host ("[install-task] task       {0}" -f $TaskName)
Write-Host ("[install-task] trigger    AtStartup{0}" -f $(if ($AtLogon) { ' + AtLogon(current user)' } else { '' }))
Write-Host ("[install-task] action     powershell.exe {0}" -f $arguments)
Write-Host ("[install-task] run-as     {0} (highest)" -f $userId)
Write-Host ('[install-task] restart    handled by run-bluebot.ps1: 30s, max 5, exit 3 never retry')

if ($DryRun) {
    Write-Host '[install-task] DryRun：未注册任务，未写入任何文件。'
    [pscustomobject]@{
        Status          = 'DryRun'
        TaskName        = $TaskName
        Trigger         = $(if ($AtLogon) { 'AtStartup,AtLogon' } else { 'AtStartup' })
        Execute         = 'powershell.exe'
        Arguments       = $arguments
        WorkingDirectory = $repoRoot
        RunAsUser       = $userId
        RunLevel        = 'Highest'
        LogonType       = 'S4U'
        RestartPolicy   = 'run-bluebot.ps1: delay 30s, max 5; exit 3 no retry'
    }
    return
}

if (-not (Test-Admin)) {
    Write-Host '需要管理员权限才能注册开机计划任务。请右键“以管理员身份运行”后重新执行。' -ForegroundColor Yellow
    exit 2
}

$triggers = New-Object System.Collections.Generic.List[object]
$triggers.Add((New-ScheduledTaskTrigger -AtStartup))
if ($AtLogon) {
    $triggers.Add((New-ScheduledTaskTrigger -AtLogon -User $userId))
}

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $repoRoot
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $triggers.ToArray() `
    -Principal $principal `
    -Settings $settings `
    -Description $description `
    -Force | Out-Null

Write-Host ("[install-task] 已注册：{0}" -f $TaskName) -ForegroundColor Green
Write-Host '提示：任务使用当前用户 S4U 身份（无需保存密码）；如浏览器/桌面交互受策略影响，请在该用户登录会话中验证。'