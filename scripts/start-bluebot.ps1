<#
.SYNOPSIS
    以独立 DSH_HOME 和独立端口启动 BlueBot 的 DSH Web 实例。

.DESCRIPTION
    红线：
      - 只使用 BlueBot 仓库内的独立程序体与独立 DSH_HOME，绝不读写
        C:\Users\<user>\.dsh，绝不写入 E:\AI\Coding\Projects\BlueAgent。
      - 默认绑定本机主网卡 IPv4（供局域网访问）；可用 -LoopbackOnly 回到 127.0.0.1。
        dsh 自身拒绝 0.0.0.0 等通配地址，因此这里只绑定一个具体网卡 IP。
      - 进程工作目录切到 $DSH_HOME：dsh 从当前工作目录加载分层 .env，
        从仓库根启动会被仓库级 .env 拒绝，这也保证 BlueBot 只读自己的凭据。

    启动顺序：
      1. 校验路径隔离；
      2. 必要时用 -InitProgramBody 从 %APPDATA%\npm 只读复制程序体（跳过 *.bak* 目录）；
      3. 调用 scripts\sync-assets.ps1；
      4. 从程序体 package.json 的 bin 字段解析真实入口（不臆造 bin/dsh.js）；
      5. 用 `<node> <entry> --profile web --help` 实测主机/端口参数名；
      6. 组装并执行 node <entry> --profile web --patch <patch> --host <bind-ip> --port <port>。

.PARAMETER Port
    监听端口，默认 3090。

.PARAMETER LanIp
    指定绑定的本机网卡 IPv4（局域网访问）。留空自动选择默认路由所在网卡。

.PARAMETER LoopbackOnly
    仅绑定 127.0.0.1，不开放局域网访问。

.PARAMETER DshHome
    隔离 DSH_HOME，默认当前工程的 runtime\dsh-home。

.PARAMETER ProgramBody
    独立程序体目录，默认当前工程的 runtime\dsh-program。

.PARAMETER PatchFile
    叠加的用户层补丁，默认 <repo>\profile\patches\bluebot.patch.yml。

.PARAMETER InitProgramBody
    目标程序体不存在时，从 %APPDATA%\npm\node_modules\@deepseek-ai\dsh 只读复制。

.PARAMETER OpenBrowser
    由 dsh 自己打开默认浏览器（默认不加，改用 scripts\open-ui.ps1 开独立窗口）。

.PARAMETER DryRun
    只校验环境、路径隔离、入口与命令行，打印脱敏命令行后退出。

.EXAMPLE
    .\scripts\start-bluebot.ps1 -InitProgramBody -DryRun

.EXAMPLE
    .\scripts\start-bluebot.ps1 -Port 3090
#>
[CmdletBinding()]
param(
    [int]$Port = 3090,
    [string]$LanIp = '',
    [switch]$LoopbackOnly,
    [string]$DshHome = '',
    [string]$ProgramBody = '',
    [string]$PatchFile = '',
    [switch]$InitProgramBody,
    [switch]$OpenBrowser,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$syncScript = Join-Path $PSScriptRoot 'sync-assets.ps1'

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

function Format-MaskedCommand {
    param(
        [Parameter(Mandatory = $true)][string]$FileName,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )
    $masked = foreach ($arg in $Arguments) {
        if ($arg -match '(?i)(secret|token|key|password)') { '<redacted>' } else { $arg }
    }
    $quoted = foreach ($item in $masked) {
        if ($item -match '\s') { '"' + $item + '"' } else { $item }
    }
    return ('{0} {1}' -f $FileName, ($quoted -join ' '))
}

Write-Host '==== BlueBot start ===='
Write-Host ("[start] repo        {0}" -f $repoRoot)

# ── 1. 路径隔离 ──────────────────────────────────────────────────────────────
if ([string]::IsNullOrWhiteSpace($DshHome)) {
    $DshHome = Join-Path $RepoRoot 'runtime\dsh-home'
}
if ([string]::IsNullOrWhiteSpace($ProgramBody)) {
    $ProgramBody = Join-Path $RepoRoot 'runtime\dsh-program'
}
$DshHome = Get-NormalizedPath $DshHome
$ProgramBody = Get-NormalizedPath $ProgramBody
if ([string]::IsNullOrWhiteSpace($PatchFile)) {
    $PatchFile = Join-Path $repoRoot 'profile\patches\bluebot.patch.yml'
}
$PatchFile = Get-NormalizedPath $PatchFile

Assert-IsolatedTarget -Target $DshHome -Label 'DSH_HOME'
Assert-IsolatedTarget -Target $ProgramBody -Label 'ProgramBody'
Assert-IsolatedTarget -Target $PatchFile -Label 'PatchFile'

if ($Port -lt 1 -or $Port -gt 65535) {
    throw "端口非法：$Port（应在 1..65535）。"
}

# ── 绑定地址：默认主网卡 IPv4，可用 -LoopbackOnly / -LanIp 覆盖 ──────────────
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
    try {
        $configs = Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object { $_.IPv4Address -and $_.IPv4DefaultGateway }
        foreach ($cfg in $configs) {
            $candidate = @($cfg.IPv4Address | Select-Object -First 1 -ExpandProperty IPAddress)
            if ($candidate.Count -gt 0 -and -not [string]::IsNullOrWhiteSpace($candidate[0])) { return $candidate[0] }
        }
    }
    catch { }
    try {
        $addresses = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
            Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork }
        foreach ($address in $addresses) {
            $text = $address.IPAddressToString
            if ($text -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)') { return $text }
        }
    }
    catch { }
    return $null
}

function Test-LocalBindAddress {
    param([Parameter(Mandatory = $true)][string]$Address)
    if (@('127.0.0.1', 'localhost', '::1') -contains $Address) { return $true }
    try {
        return [bool](Get-NetIPAddress -IPAddress $Address -ErrorAction SilentlyContinue)
    }
    catch {
        return $false
    }
}

function Test-BlueBotFirewallRule {
    param([Parameter(Mandatory = $true)][int]$PortNumber)
    $previous = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $null = & netsh advfirewall firewall show rule name="BlueBot DSH Web (TCP $PortNumber)" 2>$null
        return ($LASTEXITCODE -eq 0)
    }
    catch {
        return $false
    }
    finally {
        $ErrorActionPreference = $previous
    }
}

if ($LoopbackOnly -and -not [string]::IsNullOrWhiteSpace($LanIp)) {
    throw '不能同时指定 -LoopbackOnly 与 -LanIp。'
}
if ($LoopbackOnly) {
    $bindHost = '127.0.0.1'
}
elseif (-not [string]::IsNullOrWhiteSpace($LanIp)) {
    $bindHost = $LanIp.Trim()
}
else {
    $bindHost = Get-PrimaryLanIPv4
    if ([string]::IsNullOrWhiteSpace($bindHost)) {
        $bindHost = '127.0.0.1'
        Write-Host '[start] 警告：未找到可用网卡 IPv4，回退到 127.0.0.1（仅本机）。' -ForegroundColor Yellow
    }
}
if (-not (Test-LocalBindAddress $bindHost)) {
    throw "绑定地址 $bindHost 不是本机回环或本机网卡地址。"
}
$lanAccess = $bindHost -ne '127.0.0.1'

$runtimeRoot = Split-Path -Parent $DshHome
$logDir = Join-Path $runtimeRoot 'logs'
$null = New-Item -ItemType Directory -Path $DshHome, $logDir -Force

Write-Host ("[start] DSH_HOME    {0}" -f $DshHome)
Write-Host ("[start] program     {0}" -f $ProgramBody)
Write-Host ("[start] patch       {0}" -f $PatchFile)
Write-Host ("[start] bind        http://{0}:{1}  ({2})" -f $bindHost, $Port, $(if ($lanAccess) { 'LAN' } else { 'loopback' }))
if ($lanAccess) {
    if (-not (Test-BlueBotFirewallRule -PortNumber $Port)) {
        Write-Host '[start] 局域网提示：未检测到防火墙入站规则，其他机器可能无法访问。' -ForegroundColor Yellow
        Write-Host '[start]            请右键“以管理员身份运行”： .\scripts\ensure-lan-firewall.ps1' -ForegroundColor Yellow
    }
}

if (-not (Test-Path -LiteralPath $PatchFile)) {
    throw "找不到补丁文件：$PatchFile"
}

# ── 2. 独立程序体 ────────────────────────────────────────────────────────────
$sourceBody = Join-Path $env:APPDATA 'npm\node_modules\@deepseek-ai\dsh'

if ($InitProgramBody) {
    if (Test-Path -LiteralPath $ProgramBody) {
        Write-Host '[start] InitProgramBody: 目标已存在，跳过复制（不覆盖现场修改）。'
    }
    else {
        if (-not (Test-Path -LiteralPath $sourceBody)) {
            throw "找不到 dsh 安装源：$sourceBody。请先 npm i -g @deepseek-ai/dsh@0.2.2-rc.2。"
        }
        Write-Host ("[start] 复制程序体 {0} -> {1}（跳过 *.bak* 目录）" -f $sourceBody, $ProgramBody)
        # robocopy /E 递归空目录, /XD "*.bak*" 跳过任意层级的 *.bak* 目录,
        # /NFL /NDL /NJH /NJS /NP 静默清单。退出码 < 8 均属成功。
        $roboArgs = @(
            ('"{0}"' -f $sourceBody),
            ('"{0}"' -f $ProgramBody),
            '/E', '/XD', '*.bak*', '/R:1', '/W:1',
            '/NFL', '/NDL', '/NJH', '/NJS', '/NP'
        )
        $proc = Start-Process -FilePath 'robocopy.exe' -ArgumentList $roboArgs -NoNewWindow -Wait -PassThru
        if ($proc.ExitCode -ge 8) {
            throw "复制程序体失败（robocopy 退出码 $($proc.ExitCode)）。"
        }
        Write-Host ("[start] 程序体复制完成（robocopy 退出码 {0}）" -f $proc.ExitCode)
    }
}

# ── 3. 入口解析（读 bin 字段，不臆造路径）────────────────────────────────────
$packageJsonPath = Join-Path $ProgramBody 'package.json'
if (-not (Test-Path -LiteralPath $packageJsonPath)) {
    throw "程序体缺少 package.json：$packageJsonPath。首次使用请加 -InitProgramBody。"
}

$package = Get-Content -LiteralPath $packageJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
$binField = $package.PSObject.Properties['bin']
$entryCandidate = $null

if ($null -ne $binField) {
    if ($binField.Value -is [string]) {
        $entryCandidate = $binField.Value
    }
    else {
        $binProps = $binField.Value.PSObject.Properties
        $dshProp = $binProps['dsh']
        if ($null -ne $dshProp) {
            $entryCandidate = $dshProp.Value
        }
        elseif ($binProps.Count -gt 0) {
            $entryCandidate = $binProps[0].Value
        }
    }
}

$entryPath = $null
if (-not [string]::IsNullOrWhiteSpace($entryCandidate)) {
    $resolved = Join-Path $ProgramBody ($entryCandidate -replace '/', '\')
    if (Test-Path -LiteralPath $resolved) { $entryPath = $resolved }
}

if ($null -eq $entryPath) {
    # 回落探测：仍然逐一确认存在，不盲目使用。
    foreach ($candidate in @('lib\bin.js', 'bin\dsh.js', 'dist\bin.js', 'bin\cli.js')) {
        $resolved = Join-Path $ProgramBody $candidate
        if (Test-Path -LiteralPath $resolved) { $entryPath = $resolved; break }
    }
}

if ($null -eq $entryPath) {
    throw "无法从 package.json 的 bin 字段定位 dsh 入口（bin=$entryCandidate）。"
}

$dshVersion = 'unknown'
$versionFile = Join-Path $ProgramBody 'version.txt'
if (Test-Path -LiteralPath $versionFile) {
    $dshVersion = ((Get-Content -LiteralPath $versionFile -Raw -Encoding UTF8) -split "`n" | Where-Object { $_ -match 'desired-dsh' } | Select-Object -First 1)
    if ([string]::IsNullOrWhiteSpace($dshVersion)) { $dshVersion = 'unknown' }
    else { $dshVersion = $dshVersion.Trim() }
}
else {
    $dshVersion = ('package.version=' + $package.version)
}

Write-Host ("[start] entry       {0}" -f $entryPath)
Write-Host ("[start] version     {0}" -f $dshVersion)

# ── 4. sync-assets ──────────────────────────────────────────────────────────
Write-Host '[start] 同步 Skill 与运行目录 ...'
$syncResult = & $syncScript -DshHome $DshHome -RuntimeRoot $runtimeRoot
if ($null -eq $syncResult -or $syncResult.Status -ne 'OK') {
    throw 'sync-assets 未返回成功状态。'
}
Write-Host ("[start] sync ok     skills={0} files={1}" -f $syncResult.Skills, $syncResult.FilesCopied)

# ── 5. 用 --help 实测端口/主机参数名 ─────────────────────────────────────────
# dsh 从当前工作目录加载 .env；仓库根有 .env，必须切到隔离 home 再跑。
$hadDshHome = Test-Path -LiteralPath 'Env:\DSH_HOME'
$previousDshHome = if ($hadDshHome) { $env:DSH_HOME } else { '' }
$env:DSH_HOME = $DshHome

$helpArgs = @($entryPath, '--profile', 'web', '--help')
$helpText = ''
$helpExit = -1
$previousEap = $ErrorActionPreference
Push-Location -LiteralPath $DshHome
try {
    $ErrorActionPreference = 'Continue'
    $helpText = (& node @helpArgs 2>&1 | Out-String)
    $helpExit = $LASTEXITCODE
}
finally {
    $ErrorActionPreference = $previousEap
    Pop-Location
}

$supportsHost = $helpText -match '--host'
$supportsPort = $helpText -match '--port'
$supportsNoOpen = $helpText -match '--no-open'

Write-Host ("[start] help probe  exit={0} host={1} port={2} no-open={3}" -f $helpExit, $supportsHost, $supportsPort, $supportsNoOpen)

if ($helpExit -ne 0) {
    Write-Host '[start] ---- help 输出（尾部）----'
    Write-Host (($helpText -split "`n" | Select-Object -Last 15) -join "`n")
    throw "dsh --profile web --help 退出码 $helpExit，基座不可用。"
}
if (-not ($supportsHost -and $supportsPort)) {
    throw 'help 输出未同时包含 --host 与 --port，CLI 参数可能与脚本不匹配。'
}

# ── 6. 组装命令行 ────────────────────────────────────────────────────────────
$dshArgs = New-Object System.Collections.Generic.List[string]
$dshArgs.Add($entryPath)
$dshArgs.Add('--profile'); $dshArgs.Add('web')
$dshArgs.Add('--patch'); $dshArgs.Add($PatchFile)
$dshArgs.Add('--host'); $dshArgs.Add($bindHost)
$dshArgs.Add('--port'); $dshArgs.Add([string]$Port)
if (-not $OpenBrowser -and $supportsNoOpen) { $dshArgs.Add('--no-open') }

$commandLine = Format-MaskedCommand -FileName 'node' -Arguments $dshArgs

Write-Host '[start] 将执行（cwd = DSH_HOME）：'
Write-Host ("    {0}" -f $commandLine)

# 端口占用预检（只提示，不阻塞：dsh 自己会报 EADDRINUSE）。
try {
    $inUse = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($inUse.Count -gt 0) {
        Write-Host ("[start] 警告：端口 {0} 已有监听进程（PID {1}）。" -f $Port, (($inUse | ForEach-Object { $_.OwningProcess }) -join ','))
    }
}
catch {
    Write-Host '[start] 提示：无法查询端口占用（Get-NetTCPConnection 不可用），跳过预检。'
}

if ($DryRun) {
    Write-Host '[start] DryRun：仅校验，不启动服务。'
    if ($hadDshHome) { $env:DSH_HOME = $previousDshHome } else { Remove-Item -LiteralPath 'Env:\DSH_HOME' -ErrorAction SilentlyContinue }
    [pscustomobject]@{
        Status        = 'DryRun'
        DshHome       = $DshHome
        ProgramBody   = $ProgramBody
        Entry         = $entryPath
        Version       = $dshVersion
        PatchFile     = $PatchFile
        BindAddress   = ($bindHost + ':' + $Port)
        LanAccess     = $lanAccess
        CommandLine   = $commandLine
        SupportsHost  = $supportsHost
        SupportsPort  = $supportsPort
        SupportsNoOpen = $supportsNoOpen
        Skills        = $syncResult.Skills
        FilesCopied   = $syncResult.FilesCopied
    }
    return
}

# ── 7. 前台启动（含快速配置重启循环）────────────────────────────────────────
# 快速配置插件保存后以退出码 42 请求重启：这里原地重跑 dsh，
# 每轮都生成新的 bluebot-start-*.log，open-ui.ps1 会自动取最新一份的实时 token。
$restartExitCode = 42
$restartCount = 0
$exitCode = 0

try {
    while ($true) {
        $suffix = if ($restartCount -gt 0) { '-r' + $restartCount } else { '' }
        $bannerFile = Join-Path $logDir ('bluebot-start-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + $suffix + '.log')
        $banner = @(
            ('ts={0}' -f (Get-Date).ToString('o')),
            ('event=start'),
            ('dsh_home={0}' -f $DshHome),
            ('port={0}' -f $Port),
            ('entry={0}' -f $entryPath),
            ('patch={0}' -f $PatchFile),
            ('attempt={0}' -f ($restartCount + 1))
        ) -join "`n"
        [System.IO.File]::AppendAllText($bannerFile, $banner + "`n", (New-Object System.Text.UTF8Encoding($false)))

        if ($restartCount -eq 0) {
            Write-Host ("[start] 启动中；控制台输出同时记录到 {0}" -f $bannerFile)
            Write-Host '[start] 按 Ctrl+C 停止。图形界面请另开：.\scripts\open-ui.ps1'
        }
        else {
            Write-Host ("[start] 第 {0} 次重启；本轮日志 {1}" -f $restartCount, $bannerFile)
        }

        Push-Location -LiteralPath $DshHome
        $previousNativeEap = $ErrorActionPreference
        try {
            # PowerShell 5.1 会把原生程序的 stderr 包装成 ErrorRecord 进入管道。
            # 若保持 Stop，SDK 任何一条 WARN（例如旧连接 terminate() 产生的
            # 1006）都会终止整个启动脚本并连带杀掉 node 服务。这里降级为
            # Continue，并把 ErrorRecord 还原成纯文本写日志。
            $ErrorActionPreference = 'Continue'
            & node @dshArgs 2>&1 | ForEach-Object {
                if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ }
            } | Tee-Object -FilePath $bannerFile -Append
            $exitCode = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $previousNativeEap
            Pop-Location
        }

        if ($exitCode -ne $restartExitCode) { break }

        $restartCount++
        Write-Host '[start] 收到快速配置重启请求（退出码 42），正在重启...'
        Start-Sleep -Seconds 1
    }
}
finally {
    if ($hadDshHome) { $env:DSH_HOME = $previousDshHome } else { Remove-Item -LiteralPath 'Env:\DSH_HOME' -ErrorAction SilentlyContinue }
}

Write-Host ("[start] dsh 退出码 {0}" -f $exitCode)
exit $exitCode