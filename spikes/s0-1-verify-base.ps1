<#
.SYNOPSIS
    S0-1 独立基座自查：语法检查 + 三个脚本实跑 + Skill 同步落地校验。

.DESCRIPTION
    1. 对仓库内所有 *.ps1 做 Windows PowerShell 5.1 AST 语法检查；
    2. 实跑 scripts\sync-assets.ps1、scripts\start-bluebot.ps1 -DryRun、
       scripts\open-ui.ps1 -DryRun（均不长期阻塞）；
    3. 校验 runtime\dsh-home\skills\office-doc-extract\SKILL.md 已同步且与源文件一致。

    不启动常驻服务，不读写 C:\Users\<user>\.dsh，不访问 BlueAgent 工程。
    任一检查失败则退出码 1。
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = Split-Path -Parent $PSScriptRoot
}
$RepoRoot = [System.IO.Path]::GetFullPath($RepoRoot).TrimEnd('\')

$failures = New-Object System.Collections.Generic.List[string]
$checks = New-Object System.Collections.Generic.List[object]

function Write-Section {
    param([Parameter(Mandatory = $true)][string]$Title)
    Write-Host ''
    Write-Host ('=' * 72)
    Write-Host $Title
    Write-Host ('=' * 72)
}

function Add-Check {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][bool]$Passed,
        [string]$Detail = ''
    )
    $status = if ($Passed) { 'PASS' } else { 'FAIL' }
    Write-Host ("[{0}] {1}{2}" -f $status, $Name, $(if ($Detail) { ' :: ' + $Detail } else { '' }))
    $checks.Add([pscustomobject]@{ Check = $Name; Status = $status; Detail = $Detail })
    if (-not $Passed) { $failures.Add($Name) }
}

Write-Host 'BlueBot S0-1 base verification'
Write-Host ("repo      : {0}" -f $RepoRoot)
Write-Host ("powershell: {0}" -f $PSVersionTable.PSVersion.ToString())
Write-Host ("host      : {0}" -f $env:COMPUTERNAME)

# ── 1. AST 语法检查 ──────────────────────────────────────────────────────────
Write-Section '1. PowerShell 5.1 AST syntax check (all *.ps1)'

$psFiles = @(Get-ChildItem -LiteralPath $RepoRoot -Recurse -Filter '*.ps1' -File -Force |
    Where-Object {
        $_.FullName -notmatch '\\node_modules\\' -and
        $_.FullName -notmatch '\\runtime\\' -and
        $_.FullName -notmatch '\\\.git\\'
    } | Sort-Object FullName)

if ($psFiles.Count -eq 0) {
    Add-Check -Name 'ps1 files discovered' -Passed $false -Detail 'no *.ps1 found'
}
else {
    Add-Check -Name 'ps1 files discovered' -Passed $true -Detail ("{0} file(s)" -f $psFiles.Count)
}

foreach ($file in $psFiles) {
    $tokens = $null
    $parseErrors = $null
    try {
        $null = [System.Management.Automation.Language.Parser]::ParseFile(
            $file.FullName,
            [ref]$tokens,
            [ref]$parseErrors)
    }
    catch {
        Add-Check -Name ('AST ' + $file.Name) -Passed $false -Detail $_.Exception.Message
        continue
    }

    if ($null -eq $parseErrors -or $parseErrors.Count -eq 0) {
        Add-Check -Name ('AST ' + $file.Name) -Passed $true -Detail ("tokens={0}" -f $tokens.Count)
    }
    else {
        $messages = ($parseErrors | ForEach-Object {
            ('line {0}: {1}' -f $_.Extent.StartLineNumber, $_.Message)
        }) -join ' | '
        Add-Check -Name ('AST ' + $file.Name) -Passed $false -Detail $messages
    }
}

# BOM 检查：PS 5.1 按 ANSI 读取无 BOM 脚本，非 ASCII 内容必须带 UTF-8 BOM。
foreach ($file in $psFiles) {
    $bytes = [System.IO.File]::ReadAllBytes($file.FullName)
    $hasBom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $hasNonAscii = $false
    foreach ($b in $bytes) {
        if ($b -gt 0x7F) { $hasNonAscii = $true; break }
    }
    if ($hasNonAscii -and -not $hasBom) {
        Add-Check -Name ('encoding ' + $file.Name) -Passed $false -Detail 'non-ASCII content without UTF-8 BOM (PS 5.1 would misread)'
    }
    else {
        Add-Check -Name ('encoding ' + $file.Name) -Passed $true -Detail $(if ($hasBom) { 'UTF-8 BOM' } else { 'ASCII' })
    }
}

# ── 2. 实跑三个脚本 ──────────────────────────────────────────────────────────
function Invoke-ScriptCheck {
    param(
        [Parameter(Mandatory = $true)][string]$Title,
        [Parameter(Mandatory = $true)][string]$ScriptPath,
        [hashtable]$Parameters = @{},
        [scriptblock]$Validator = $null
    )
    Write-Section $Title
    Write-Host ("script: {0}" -f $ScriptPath)

    if (-not (Test-Path -LiteralPath $ScriptPath)) {
        Add-Check -Name $Title -Passed $false -Detail 'script missing'
        return
    }

    $captured = $null
    try {
        # 6>&1 把子脚本的 Write-Host（信息流）并入管道，便于同时展示与断言。
        $captured = & $ScriptPath @Parameters 6>&1
    }
    catch {
        Write-Host ('ERROR: ' + $_.Exception.Message)
        Add-Check -Name $Title -Passed $false -Detail $_.Exception.Message
        return
    }

    $infoRecords = @($captured | Where-Object { $_ -is [System.Management.Automation.InformationRecord] })
    $resultObjects = @($captured | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] })

    foreach ($record in $infoRecords) {
        Write-Host ('    ' + $record.MessageData.ToString())
    }
    foreach ($obj in $resultObjects) {
        $obj | Format-List | Out-String | Write-Host
    }

    if ($null -ne $Validator) {
        $verdict = & $Validator $resultObjects
        Add-Check -Name $Title -Passed ([bool]$verdict.Passed) -Detail $verdict.Detail
    }
    else {
        Add-Check -Name $Title -Passed $true -Detail 'ran without exception'
    }
}

Invoke-ScriptCheck -Title '2a. sync-assets.ps1' `
    -ScriptPath (Join-Path $RepoRoot 'scripts\sync-assets.ps1') `
    -Validator {
        param($objects)
        $result = $objects | Where-Object { $_.PSObject.Properties['Status'] -and $_.Status -eq 'OK' } | Select-Object -First 1
        if ($null -eq $result) { return @{ Passed = $false; Detail = 'no OK result object' } }
        return @{ Passed = $true; Detail = ('skills={0} files={1}' -f $result.Skills, $result.FilesCopied) }
    }

Invoke-ScriptCheck -Title '2b. start-bluebot.ps1 -DryRun' `
    -ScriptPath (Join-Path $RepoRoot 'scripts\start-bluebot.ps1') `
    -Parameters @{ DryRun = $true } `
    -Validator {
        param($objects)
        $result = $objects | Where-Object { $_.PSObject.Properties['Status'] -and $_.Status -eq 'DryRun' } | Select-Object -First 1
        if ($null -eq $result) { return @{ Passed = $false; Detail = 'no DryRun result object' } }
        $problems = New-Object System.Collections.Generic.List[string]
        if (-not $result.SupportsHost) { $problems.Add('help lacks --host') }
        if (-not $result.SupportsPort) { $problems.Add('help lacks --port') }
        if ($result.BindAddress -notmatch '^[0-9.]+:[0-9]+$') { $problems.Add('bind=' + $result.BindAddress) }
        $bindHost = ($result.BindAddress -split ':')[0]
        if (-not $result.CommandLine.Contains('--host ' + $bindHost)) { $problems.Add('command lacks --host ' + $bindHost) }
        if (-not ($result.PSObject.Properties.Name -contains 'LanAccess')) { $problems.Add('missing LanAccess') }
        if ($problems.Count -gt 0) { return @{ Passed = $false; Detail = ($problems -join '; ') } }
        return @{ Passed = $true; Detail = ('entry={0} bind={1} lan={2}' -f $result.Entry, $result.BindAddress, $result.LanAccess) }
    }

Invoke-ScriptCheck -Title '2c. open-ui.ps1 -DryRun' `
    -ScriptPath (Join-Path $RepoRoot 'scripts\open-ui.ps1') `
    -Parameters @{ DryRun = $true } `
    -Validator {
        param($objects)
        $result = $objects | Where-Object { $_.PSObject.Properties['Status'] -and $_.Status -eq 'DryRun' } | Select-Object -First 1
        if ($null -eq $result) { return @{ Passed = $false; Detail = 'no DryRun result object' } }
        if ($result.Url -ne 'http://127.0.0.1:3090') { return @{ Passed = $false; Detail = ('url=' + $result.Url) } }
        if ($result.Mode -like 'app-window:*' -and $result.CommandLine -notmatch '--app=http://127\.0\.0\.1:3090') {
            return @{ Passed = $false; Detail = 'app command lacks --app=url' }
        }
        return @{ Passed = $true; Detail = ('mode={0}' -f $result.Mode) }
    }

# ── 3. Skill 同步落地校验 ────────────────────────────────────────────────────
Write-Section '3. Skill sync result (office-doc-extract)'

$sourceSkill = Join-Path $RepoRoot 'profile\skills\office-doc-extract\SKILL.md'
$targetSkill = Join-Path $RepoRoot 'runtime\dsh-home\skills\office-doc-extract\SKILL.md'

if (-not (Test-Path -LiteralPath $targetSkill)) {
    Add-Check -Name 'skills\office-doc-extract\SKILL.md exists' -Passed $false -Detail $targetSkill
}
else {
    Add-Check -Name 'skills\office-doc-extract\SKILL.md exists' -Passed $true -Detail $targetSkill
    $sourceHash = (Get-FileHash -LiteralPath $sourceSkill -Algorithm SHA256).Hash
    $targetHash = (Get-FileHash -LiteralPath $targetSkill -Algorithm SHA256).Hash
    Add-Check -Name 'SKILL.md content matches source' -Passed ($sourceHash -eq $targetHash) -Detail ('sha256=' + $targetHash.Substring(0, 16) + '...')
}

# Skill 根目录清单（供结果文档留证）。
$skillsDir = Join-Path $RepoRoot 'runtime\dsh-home\skills'
if (Test-Path -LiteralPath $skillsDir) {
    $items = @(Get-ChildItem -LiteralPath $skillsDir -Force)
    Write-Host ("skills dir : {0} ({1} entries)" -f $skillsDir, $items.Count)
    foreach ($item in $items) { Write-Host ('    - ' + $item.Name) }
}
else {
    Add-Check -Name 'runtime\dsh-home\skills exists' -Passed $false -Detail $skillsDir
}

# ── 汇总 ─────────────────────────────────────────────────────────────────────
Write-Section 'Summary'
$checks | Format-Table -AutoSize | Out-String -Width 200 | Write-Host

$failedCount = $failures.Count
if ($failedCount -eq 0) {
    Write-Host ''
    Write-Host ("RESULT: PASS ({0} checks)" -f $checks.Count)
    exit 0
}

Write-Host ''
Write-Host ("RESULT: FAIL ({0} of {1} checks failed)" -f $failedCount, $checks.Count)
foreach ($name in $failures) { Write-Host ('  - ' + $name) }
exit 1

Invoke-ScriptCheck -Title '2c. open-ui.ps1 -DryRun' `
    -ScriptPath (Join-Path $RepoRoot 'scripts\open-ui.ps1') `
    -Parameters @{ DryRun = $true } `
    -Validator {
        param($objects)
        $result = $objects | Where-Object { $_.PSObject.Properties['Status'] -and $_.Status -eq 'DryRun' } | Select-Object -First 1
        if ($null -eq $result) { return @{ Passed = $false; Detail = 'no DryRun result object' } }
        if ($result.Url -ne 'http://127.0.0.1:3090') { return @{ Passed = $false; Detail = ('url=' + $result.Url) } }
        if ($result.Mode -like 'app-window:*' -and $result.CommandLine -notmatch '--app=http://127\.0\.0\.1:3090') {
            return @{ Passed = $false; Detail = 'app command lacks --app=url' }
        }
        return @{ Passed = $true; Detail = ('mode={0}' -f $result.Mode) }
    }

# ── 3. Skill 同步落地校验 ────────────────────────────────────────────────────
Write-Section '3. Skill sync result (office-doc-extract)'

$sourceSkill = Join-Path $RepoRoot 'profile\skills\office-doc-extract\SKILL.md'
$targetSkill = Join-Path $RepoRoot 'runtime\dsh-home\skills\office-doc-extract\SKILL.md'

if (-not (Test-Path -LiteralPath $targetSkill)) {
    Add-Check -Name 'skills\office-doc-extract\SKILL.md exists' -Passed $false -Detail $targetSkill
}
else {
    Add-Check -Name 'skills\office-doc-extract\SKILL.md exists' -Passed $true -Detail $targetSkill
    $sourceHash = (Get-FileHash -LiteralPath $sourceSkill -Algorithm SHA256).Hash
    $targetHash = (Get-FileHash -LiteralPath $targetSkill -Algorithm SHA256).Hash
    Add-Check -Name 'SKILL.md content matches source' -Passed ($sourceHash -eq $targetHash) -Detail ('sha256=' + $targetHash.Substring(0, 16) + '...')
}

# Skill 根目录清单（供结果文档留证）。
$skillsDir = Join-Path $RepoRoot 'runtime\dsh-home\skills'
if (Test-Path -LiteralPath $skillsDir) {
    $items = @(Get-ChildItem -LiteralPath $skillsDir -Force)
    Write-Host ("skills dir : {0} ({1} entries)" -f $skillsDir, $items.Count)
    foreach ($item in $items) { Write-Host ('    - ' + $item.Name) }
}
else {
    Add-Check -Name 'runtime\dsh-home\skills exists' -Passed $false -Detail $skillsDir
}

# ── 汇总 ─────────────────────────────────────────────────────────────────────
Write-Section 'Summary'
$checks | Format-Table -AutoSize | Out-String -Width 200 | Write-Host

$failedCount = $failures.Count
if ($failedCount -eq 0) {
    Write-Host ''
    Write-Host ("RESULT: PASS ({0} checks)" -f $checks.Count)
    exit 0
}

Write-Host ''
Write-Host ("RESULT: FAIL ({0} of {1} checks failed)" -f $failedCount, $checks.Count)
foreach ($name in $failures) { Write-Host ('  - ' + $name) }
exit 1
