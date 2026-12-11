<#
.SYNOPSIS
    删除 BlueBot Windows 计划任务。

.DESCRIPTION
    任务不存在时返回成功并说明。需要管理员权限。

.PARAMETER TaskName
    计划任务名称，默认 BlueBot。

.EXAMPLE
    .\scripts\uninstall-task.ps1
#>
[CmdletBinding()]
param(
    [string]$TaskName = 'BlueBot'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Test-Admin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if ([string]::IsNullOrWhiteSpace($TaskName)) {
    throw 'TaskName 不能为空。'
}

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($null -eq $existing) {
    Write-Host ("计划任务不存在：{0}（无需删除）" -f $TaskName) -ForegroundColor Green
    exit 0
}

if (-not (Test-Admin)) {
    Write-Host '需要管理员权限才能删除计划任务。请右键“以管理员身份运行”后重新执行。' -ForegroundColor Yellow
    exit 2
}

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Host ("已删除计划任务：{0}" -f $TaskName) -ForegroundColor Green