<#
.SYNOPSIS
    打印 BlueBot 启动横幅（中文由 PowerShell 输出，避免 cmd 的编码问题）。
#>
[CmdletBinding()]
param(
    [int]$Port = 3090
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Write-Host ''
Write-Host '  ============================================================' -ForegroundColor DarkCyan
Write-Host ("    BlueBot  (DSH Web | 端口 {0})" -f $Port) -ForegroundColor Cyan
Write-Host '  ============================================================' -ForegroundColor DarkCyan
Write-Host '    启动后会自动弹出浏览器窗口；' -ForegroundColor Gray
Write-Host '    访问地址（含登录 token）将以黄色高亮显示在本窗口。' -ForegroundColor Gray
Write-Host '    关闭本窗口或按 Ctrl+C 停止 BlueBot。' -ForegroundColor Gray
Write-Host '  ============================================================' -ForegroundColor DarkCyan
Write-Host ''
