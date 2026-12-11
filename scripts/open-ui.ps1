<#
.SYNOPSIS
    用 Edge / Chrome 的 --app 模式打开 BlueBot 独立图形管理窗口。

.DESCRIPTION
    S0-1 实测：DSH Web 要求 URL 里带本次启动生成的 token，直接打开裸地址会提示
    "dsh web authentication required; reopen the URL printed by dsh web."。

    因此本脚本会先到 runtime\logs\ 下按最后写入时间倒序查找
    bluebot-start-*.log 与 s0-1-web.log，取出指定端口最后一条
        dsh web: http://127.0.0.1:<port>/?token=...
    并用该实时地址启动 Edge / Chrome --app 窗口；找不到可用 token 时回退裸地址，
    同时给出中文提示。控制台回显一律把 token 打码。

    浏览器查找顺序：Edge -> Chrome -> 默认浏览器（Start-Process 回退）。
    访问地址以 dsh 日志中的实际绑定地址为准（回环或本机网卡 IP），不传外网地址。

.PARAMETER Port
    BlueBot 的 DSH Web 端口，默认 3090。

.PARAMETER LogFile
    指定日志文件；默认自动扫描 runtime\logs\。

.PARAMETER TokenMode
    Auto（默认）：仅当端口在监听、且日志不比监听进程更旧时使用日志 token。
    Log          ：总是使用日志里最新的 token（排障用）。
    Off          ：只用裸地址。

.PARAMETER DryRun
    只打印将执行的目标 URL 与浏览器路径，不实际启动。

.EXAMPLE
    .\scripts\open-ui.ps1

.EXAMPLE
    .\scripts\open-ui.ps1 -Port 3090 -DryRun

.EXAMPLE
    .\scripts\open-ui.ps1 -LogFile .\runtime\logs\bluebot-start-20261208-155958.log
#>
[CmdletBinding()]
param(
    [int]$Port = 3090,
    [string]$LogFile = '',
    [string]$Address = '',
    [ValidateSet('Auto', 'Log', 'Off')]
    [string]$TokenMode = 'Auto',
    [switch]$ConsoleBanner,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($Port -lt 1 -or $Port -gt 65535) {
    throw "端口非法：$Port（应在 1..65535）。"
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$displayAddress = if ([string]::IsNullOrWhiteSpace($Address)) { '127.0.0.1' } else { $Address.Trim() }
$url = 'http://{0}:{1}' -f $displayAddress, $Port

# 只匹配 dsh 打印的实时登录地址；主机可以是回环或本机网卡 IP。
$tokenPattern = 'dsh web:\s*(?<url>https?://(?<host>\[[^\]]+\]|[^\s/:]+):(?<port>\d+)/\?token=[^\s]+)'

function Format-MaskedUrl {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return '' }
    return ($Value -replace '([?&]token=)[^&]*', '$1<redacted>')
}

# start-bluebot.ps1 用 [System.IO.File]::AppendAllText 写 UTF-8 无 BOM 抬头，
# 再用 Tee-Object 追加 UTF-16LE 正文，同一个文件是混合编码。
# 统一用 UTF-8 解码后去掉 NUL，再补一份 UTF-16LE 解码，两条都能被正则命中。
function Get-DecodedLogTexts {
    param([Parameter(Mandatory = $true)][string]$Path)
    $texts = New-Object System.Collections.Generic.List[string]
    $bytes = $null
    try {
        $fs = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        try {
            $ms = New-Object System.IO.MemoryStream
            $fs.CopyTo($ms)
            $bytes = $ms.ToArray()
        }
        finally {
            $fs.Dispose()
        }
    }
    catch {
        return $texts.ToArray()
    }
    if ($null -eq $bytes -or $bytes.Length -eq 0) { return $texts.ToArray() }

    $utf8 = [System.Text.Encoding]::UTF8.GetString($bytes).Replace([string][char]0, '')
    $texts.Add($utf8)
    $utf16 = [System.Text.Encoding]::Unicode.GetString($bytes)
    if ($utf16 -ne $utf8) { $texts.Add($utf16) }
    return $texts.ToArray()
}

function Get-TokenCandidates {
    param([Parameter(Mandatory = $true)][AllowEmptyCollection()][System.IO.FileInfo[]]$Files)

    $seen = New-Object 'System.Collections.Generic.HashSet[string]'
    $candidates = New-Object System.Collections.Generic.List[object]

    foreach ($file in $Files) {
        foreach ($text in (Get-DecodedLogTexts -Path $file.FullName)) {
            foreach ($match in [regex]::Matches($text, $tokenPattern)) {
                $candidateUrl = $match.Groups['url'].Value.Trim()
                $key = $file.FullName + '|' + $candidateUrl
                if (-not $seen.Add($key)) { continue }
                $candidates.Add([pscustomobject]@{
                    Url      = $candidateUrl
                    Port     = [int]$match.Groups['port'].Value
                    LogPath  = $file.FullName
                    LogName  = $file.Name
                    LogTime  = $file.LastWriteTime
                    Position = $match.Index
                })
            }
        }
    }

    return $candidates
}

# 监听状态：Get-NetTCPConnection 拿 PID/启动时间（可能被策略禁用），
# 再用一次 127.0.0.1 TCP 连接做兜底判定，两者取"或"。
function Get-PrimaryLanIPv4 {
    try {
        $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
            Sort-Object -Property RouteMetric, InterfaceMetric | Select-Object -First 1
        if ($null -ne $route) {
            $ip = Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -ne '127.0.0.1' } |
                Select-Object -First 1 -ExpandProperty IPAddress
            if (-not [string]::IsNullOrWhiteSpace($ip)) { return $ip }
        }
    }
    catch { }
    return $null
}

function Get-ListenerState {
    param([Parameter(Mandatory = $true)][int]$PortNumber)
    $state = [pscustomobject]@{
        Listening = $false
        OwnerPid  = 0
        StartTime = $null
    }

    try {
        $conns = @(Get-NetTCPConnection -LocalPort $PortNumber -State Listen -ErrorAction SilentlyContinue)
    }
    catch {
        $conns = @()
    }
    foreach ($conn in $conns) {
        $candidatePid = [int]$conn.OwningProcess
        if ($candidatePid -gt 0) { $state.OwnerPid = $candidatePid; break }
    }
    if ($conns.Count -gt 0) { $state.Listening = $true }

    if (-not $state.Listening) {
        $probeAddresses = New-Object System.Collections.Generic.List[string]
        $probeAddresses.Add('127.0.0.1')
        if (-not [string]::IsNullOrWhiteSpace($Address)) { $probeAddresses.Add($Address.Trim()) }
        $autoIp = Get-PrimaryLanIPv4
        if (-not [string]::IsNullOrWhiteSpace($autoIp) -and -not $probeAddresses.Contains($autoIp)) { $probeAddresses.Add($autoIp) }
        foreach ($probeHost in $probeAddresses) {
            $client = $null
            try {
                $client = New-Object System.Net.Sockets.TcpClient
                $task = $client.ConnectAsync($probeHost, $PortNumber)
                if ($task.Wait(400) -and $client.Connected) { $state.Listening = $true; break }
            }
            catch {
                $state.Listening = $false
            }
            finally {
                if ($null -ne $client) { $client.Close() }
            }
        }
    }

    # Get-NetTCPConnection 不可用时用 netstat 补 PID，才能判断日志是否比进程更旧。
    if ($state.Listening -and $state.OwnerPid -eq 0) {
        try {
            $pattern = '\s127\.0\.0\.1:{0}\s+\S+\s+LISTENING\s+(\d+)' -f $PortNumber
            $row = netstat -ano -p TCP 2>$null | Select-String -Pattern $pattern | Select-Object -First 1
            if ($null -ne $row) {
                $match = [regex]::Match($row.Line, $pattern)
                if ($match.Success) { $state.OwnerPid = [int]$match.Groups[1].Value }
            }
        }
        catch {
            $state.OwnerPid = 0
        }
    }

    if ($state.Listening -and $state.OwnerPid -gt 0) {
        try {
            $state.StartTime = (Get-Process -Id $state.OwnerPid -ErrorAction Stop).StartTime
        }
        catch {
            $state.StartTime = $null
        }
    }
    return $state
}

# ── 1. 收集日志 ──────────────────────────────────────────────────────────────
$logFiles = @()
if (-not [string]::IsNullOrWhiteSpace($LogFile)) {
    if (-not (Test-Path -LiteralPath $LogFile)) {
        throw "指定的日志文件不存在：$LogFile"
    }
    $logFiles = @(Get-Item -LiteralPath $LogFile)
}
else {
    $logDir = Join-Path $repoRoot 'runtime\logs'
    if (Test-Path -LiteralPath $logDir) {
        $logFiles = @(Get-ChildItem -LiteralPath $logDir -File -Force |
            Where-Object { $_.Name -like 'bluebot-start-*.log' -or $_.Name -eq 's0-1-web.log' } |
            Sort-Object -Property LastWriteTime -Descending)
    }
}

$candidates = Get-TokenCandidates -Files $logFiles
$portCandidates = @($candidates | Where-Object { $_.Port -eq $Port })
$best = $null
if ($portCandidates.Count -gt 0) {
    $best = $portCandidates |
        Sort-Object -Property @{ Expression = { $_.LogTime }; Descending = $true },
                              @{ Expression = { $_.Position }; Descending = $true } |
        Select-Object -First 1
}

# ── 2. 决定是否使用 token ────────────────────────────────────────────────────
$listener = Get-ListenerState -PortNumber $Port
$useToken = $false
$tokenNote = ''

if ($null -eq $best) {
    $tokenNote = 'log-token-missing'
}
elseif ($TokenMode -eq 'Off') {
    $tokenNote = 'token-mode-off'
}
elseif ($TokenMode -eq 'Log') {
    $useToken = $true
    $tokenNote = 'token-mode-log'
}
elseif (-not $listener.Listening) {
    $tokenNote = 'port-not-listening'
}
elseif ($null -ne $listener.StartTime -and $best.LogTime.AddSeconds(120) -lt $listener.StartTime) {
    $tokenNote = 'stale-token'
}
elseif ($null -eq $listener.StartTime -and ((Get-Date) - $best.LogTime).TotalHours -gt 24) {
    $tokenNote = 'stale-token'
}
else {
    $useToken = $true
    $tokenNote = 'live-token'
}

$launchUrl = $url
$tokenAge = $null
if ($useToken) {
    $launchUrl = $best.Url
    $tokenAge = [int][Math]::Max(0, ((Get-Date) - $best.LogTime).TotalSeconds)
}

# ── 3. 选择浏览器 ────────────────────────────────────────────────────────────
function Find-BrowserExecutable {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string[]]$Candidates
    )
    foreach ($candidate in $Candidates) {
        if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate)) {
            return $candidate
        }
    }
    # 注册表 App Paths 兜底（常见安装位置都找不到时）。
    $appPathKeys = @(
        ('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{0}' -f $Name),
        ('HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{0}' -f $Name)
    )
    foreach ($key in $appPathKeys) {
        try {
            $value = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).'(default)'
            if (-not [string]::IsNullOrWhiteSpace($value) -and (Test-Path -LiteralPath $value)) {
                return $value
            }
        }
        catch {
            # 未注册即跳过。
        }
    }
    return $null
}

function Join-IfBase {
    param(
        [string]$Base,
        [Parameter(Mandatory = $true)][string]$Relative
    )
    if ([string]::IsNullOrWhiteSpace($Base)) { return $null }
    return (Join-Path $Base $Relative)
}

$programFilesX86 = ${env:ProgramFiles(x86)}
$edgeCandidates = @(
    (Join-IfBase -Base $env:ProgramFiles       -Relative 'Microsoft\Edge\Application\msedge.exe'),
    (Join-IfBase -Base $programFilesX86        -Relative 'Microsoft\Edge\Application\msedge.exe'),
    (Join-IfBase -Base $env:LOCALAPPDATA       -Relative 'Microsoft\Edge\Application\msedge.exe')
)
$chromeCandidates = @(
    (Join-IfBase -Base $env:ProgramFiles       -Relative 'Google\Chrome\Application\chrome.exe'),
    (Join-IfBase -Base $programFilesX86        -Relative 'Google\Chrome\Application\chrome.exe'),
    (Join-IfBase -Base $env:LOCALAPPDATA       -Relative 'Google\Chrome\Application\chrome.exe')
)

$browser = $null
$browserKind = $null

$edge = Find-BrowserExecutable -Name 'msedge.exe' -Candidates $edgeCandidates
if ($null -ne $edge) {
    $browser = $edge
    $browserKind = 'Edge'
}
else {
    $chrome = Find-BrowserExecutable -Name 'chrome.exe' -Candidates $chromeCandidates
    if ($null -ne $chrome) {
        $browser = $chrome
        $browserKind = 'Chrome'
    }
}

# ── 4. 中文提示 ──────────────────────────────────────────────────────────────
$advice = switch ($tokenNote) {
    'live-token'        { '已从日志读取本次启动的实时登录链接。' }
    'token-mode-log'    { '按 -TokenMode Log 直接使用日志中的登录链接（未校验端口监听）。' }
    'port-not-listening' { ('端口 {0} 当前没有监听：请先运行 .\scripts\start-bluebot.ps1，再重开本脚本。' -f $Port) }
    'stale-token'       { '日志中的登录链接来自更早的实例，已忽略：请重启 .\scripts\start-bluebot.ps1 生成新链接。' }
    'log-token-missing' { ('未在 runtime\logs\ 找到端口 {0} 的登录链接：dsh 可能仍在启动中，稍后重试；或用 -LogFile 指定日志。' -f $Port) }
    'token-mode-off'    { '已按 -TokenMode Off 使用裸地址，若页面提示 authentication required，请去掉该参数重试。' }
    default             { '' }
}

$maskedUrl = Format-MaskedUrl $launchUrl

if ($ConsoleBanner) {
    $rawHost = $displayAddress
    try { $rawHost = ([uri]$launchUrl).Host } catch { }
    $isLocalOnly = @('127.0.0.1', 'localhost', '::1') -contains $rawHost
    try { $Host.UI.RawUI.WindowTitle = ('BlueBot - http://{0}:{1}' -f $rawHost, $Port) } catch { }
    Write-Host ''
    Write-Host '  ================================================================' -ForegroundColor DarkCyan
    Write-Host '    BlueBot 控制台已就绪' -ForegroundColor Cyan
    Write-Host '  ================================================================' -ForegroundColor DarkCyan
    if ($useToken) {
        Write-Host '  访问地址（含本次登录 token，请勿外传）：' -ForegroundColor Gray
        Write-Host ('  {0}' -f $launchUrl) -ForegroundColor Yellow
        if ($isLocalOnly) {
            Write-Host '  当前为仅本机模式；局域网访问请用 -LanIp 启动。' -ForegroundColor DarkGray
        }
        else {
            Write-Host ('  局域网其他机器：使用同一地址（http://{0}:{1}/?token=...）' -f $rawHost, $Port) -ForegroundColor Gray
            Write-Host '  其他机器打不开时，请以管理员运行 scripts\ensure-lan-firewall.ps1 放行 TCP 端口。' -ForegroundColor DarkYellow
        }
    }
    else {
        Write-Host ('  访问地址：{0}' -f $launchUrl) -ForegroundColor Yellow
        Write-Host '  未取到 token：页面可能提示 authentication required，请稍后重试。' -ForegroundColor DarkYellow
    }
    Write-Host ''
}

Write-Host ('[open-ui] url      {0}' -f $maskedUrl)
if ($useToken) {
    Write-Host ("[open-ui] token    from {0} ({1}s ago)" -f $best.LogName, $tokenAge)
}
if ($advice) {
    Write-Host ('[open-ui] 提示：{0}' -f $advice)
}

if ($null -ne $browser) {
    $appArgument = '--app={0}' -f $launchUrl
    $commandLine = '"{0}" {1}' -f $browser, ('--app={0}' -f $maskedUrl)
    Write-Host ("[open-ui] browser  {0}  {1}" -f $browserKind, $browser)
    Write-Host ("[open-ui] command  {0}" -f $commandLine)

    if ($DryRun) {
        [pscustomobject]@{
            Status        = 'DryRun'
            Mode          = ('app-window:' + $browserKind)
            Browser       = $browser
            Url           = $url
            LaunchUrl     = $maskedUrl
            CommandLine   = $commandLine
            PortListening = $listener.Listening
            ListenerPid   = $listener.OwnerPid
            TokenFound    = ($null -ne $best)
            TokenUsed     = $useToken
            TokenLog      = $(if ($null -ne $best) { $best.LogPath } else { '' })
            TokenLogAge   = $tokenAge
            TokenNote     = $tokenNote
            Advice        = $advice
        }
        return
    }

    Start-Process -FilePath $browser -ArgumentList @($appArgument) | Out-Null
    [pscustomobject]@{
        Status        = 'Launched'
        Mode          = ('app-window:' + $browserKind)
        Browser       = $browser
        Url           = $url
        LaunchUrl     = $maskedUrl
        CommandLine   = $commandLine
        PortListening = $listener.Listening
        ListenerPid   = $listener.OwnerPid
        TokenFound    = ($null -ne $best)
        TokenUsed     = $useToken
        TokenLog      = $(if ($null -ne $best) { $best.LogPath } else { '' })
        TokenLogAge   = $tokenAge
        TokenNote     = $tokenNote
        Advice        = $advice
    }
    return
}

# ── 5. 回退：默认浏览器 ──────────────────────────────────────────────────────
Write-Host '[open-ui] 未找到 Edge / Chrome，回退默认浏览器。'
if ($DryRun) {
    [pscustomobject]@{
        Status        = 'DryRun'
        Mode          = 'default-browser'
        Browser       = ''
        Url           = $url
        LaunchUrl     = $maskedUrl
        CommandLine   = ('Start-Process "{0}"' -f $maskedUrl)
        PortListening = $listener.Listening
        ListenerPid   = $listener.OwnerPid
        TokenFound    = ($null -ne $best)
        TokenUsed     = $useToken
        TokenLog      = $(if ($null -ne $best) { $best.LogPath } else { '' })
        TokenLogAge   = $tokenAge
        TokenNote     = $tokenNote
        Advice        = $advice
    }
    return
}

Start-Process -FilePath $launchUrl | Out-Null
[pscustomobject]@{
    Status        = 'Launched'
    Mode          = 'default-browser'
    Browser       = ''
    Url           = $url
    LaunchUrl     = $maskedUrl
    CommandLine   = ('Start-Process "{0}"' -f $maskedUrl)
    PortListening = $listener.Listening
    ListenerPid   = $listener.OwnerPid
    TokenFound    = ($null -ne $best)
    TokenUsed     = $useToken
    TokenLog      = $(if ($null -ne $best) { $best.LogPath } else { '' })
    TokenLogAge   = $tokenAge
    TokenNote     = $tokenNote
    Advice        = $advice
}