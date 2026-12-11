# S0-1 准备：独立基座与启停运维脚本（2026-12-08）

- 任务编号：S0-1（准备阶段，对应 PLAN §3 目录结构 / §5 S0-1 的前置脚手架）
- 执行范围：`package.json`、`scripts/start-bluebot.ps1`、`scripts/open-ui.ps1`、`scripts/sync-assets.ps1`、`profile/patches/bluebot.patch.yml`、`spikes/s0-1-verify-base.ps1`、本文件
- 执行环境：Windows `PJW-HELINMING`，Windows PowerShell `5.1.26100.7019`，Node `v24.19.0`
- 红线遵守：未读写 `C:\Users\helinming\.dsh`；未修改 `E:\AI\Coding\Projects\BlueAgent`；未读取、未打印 `.env` 任何键值。`%APPDATA%\npm\node_modules\@deepseek-ai\dsh` 只读访问（robocopy 源端只读）。

---

## 1. 结论

| 项 | 结果 |
|---|---|
| 独立程序体落地 `runtime\dsh-program` | 通过（94744 个文件 / 1168.6 MB，robocopy 退出码 1 = 有文件被复制） |
| 独立 `DSH_HOME` 落地 `runtime\dsh-home` | 通过（自动生成 `profiles\web` + `skills` + `storages`） |
| `profile\patches\bluebot.patch.yml` 生效 | 通过（`--dump-config` 显示 `enabled: false`，并标注 patched by 本文件） |
| `sync-assets.ps1` 目录与 Skill 同步 | 通过（6 个 Skill / 6 个文件，含 `office-doc-extract`） |
| `start-bluebot.ps1 -DryRun` | 通过（入口 `lib\bin.js`，`--host 127.0.0.1 --port 3090 --no-open` 实测存在于 help） |
| `open-ui.ps1 -DryRun` | 通过（识别 Edge，`--app=http://127.0.0.1:3090`） |
| PowerShell 5.1 AST 语法 + 编码检查 | 通过（4 个脚本全部 ParseFile 无错，均为 UTF-8 BOM） |
| **常驻服务真实监听 / 与 BlueAgent 并存** | **未验证（不在本任务范围，见 §7）** |

一句话：**基座脚手架与三个运维脚本已可独立运行并自证；S0-1 的真正验收（同机共存、真实绑定 3090）仍需按 §7 的命令补测。**

---

## 2. 交付物

| 文件 | 作用 |
|---|---|
| `package.json` | `type: module`、name `bluebot`；scripts：`start`、`start:dry-run`、`open-ui`、`sync-assets`、`verify:base`、`test:plugin` |
| `profile/patches/bluebot.patch.yml` | 用户层补丁：关闭 `session-log-deepseek`；注释说明与独立 `DSH_HOME` 的配合约定 |
| `scripts/sync-assets.ps1` | 建 `runtime\dsh-home\skills`、`runtime\{workspaces,projects,logs}`；`profile\skills\*` 合并覆盖到 home 的 `skills` |
| `scripts/start-bluebot.ps1` | 隔离校验 → 可选复制程序体 → 调 sync-assets → 解析真实入口 → `--help` 实测参数 → 启动 web profile（或 `-DryRun`） |
| `scripts/open-ui.ps1` | Edge / Chrome `--app` 独立窗口，回退默认浏览器；支持 `-DryRun` |
| `spikes/s0-1-verify-base.ps1` | 全仓 `.ps1` AST + 编码检查，实跑上述三个脚本，校验 Skill 落地与哈希一致 |
| `docs/memory/results/S0-1-prep.md` | 本文件 |

---

## 3. 入口路径核查结果（关键，避免臆造 CLI）

`@deepseek-ai/dsh` `version.txt` 声明 `desired-dsh: "0.2.2-rc.2"`、`dsh-fix-version: "v3"`。

**`package.json` 的 `bin` 字段是 `{"dsh": "lib/bin.js"}`，不存在 `bin/dsh.js`。** 脚本按 `bin` 字段解析入口，实测解析结果：

```
[start] entry       E:\AI\Coding\Projects\BlueBot\runtime\dsh-program\lib\bin.js
[start] version     desired-dsh: "0.2.2-rc.2"
```

参数分层（实测 `node lib\bin.js --help` + `node lib\bin.js --profile web --help`）：

- 启动器自有参数：`--profile <name>`、`--patch <path>`（可重复）、`--from-default-profile`、`--dump-config` / `--dump-config-schema` / `--dump-default-config`
- web 应用参数（在 `--profile web` 之后）：`--host <host>`、`--port <port>`、`--no-open`、`--public-url`、`--trusted-host`、`--tls-cert` / `--tls-key`
- 实际 help 片段：

```
Usage: dsh --profile web [options]
  --host <host>   bind address: one concrete IPv4 or IPv6 literal ...
                  wildcard addresses are rejected
  --no-open       do not open the Web UI in the default browser
  --port <port>   listen port; pass 0 to let the OS pick a free one
```

`start-bluebot.ps1` 每次启动前都会跑一次 `--profile web --help` 并用 `--host` / `--port` 存在性做门禁，参数名不匹配会直接失败而不是盲启。

最终命令行（`-DryRun` 打印、脱敏后）：

```
node E:\AI\Coding\Projects\BlueBot\runtime\dsh-program\lib\bin.js --profile web --patch E:\AI\Coding\Projects\BlueBot\profile\patches\bluebot.patch.yml --host 127.0.0.1 --port 3090 --no-open
```

---

## 4. 隔离证据

### 4.1 独立 home 是新生成的，不是个人 profile 的副本

```
runtime\dsh-home\
├─ profiles\web\{cordis.patch.yml(217B), cordis.yml(223B), package.json(207B), pnpm-workspace.yaml(61B)}
├─ skills\{feedback-summary, office-doc-extract, project-notify, project-record, schedule-checkin, todo-tracker}
├─ storages\
└─ .anonymous-user-id
```

`profiles\web\cordis.patch.yml` 内容为官方模板空层 `[]`，`package.json` 为 `bundles: ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app"]`，证明是首次 `prepareProfile` 生成的干净 profile。

### 4.2 路径隔离门禁（三个反例都按预期拒绝）

```
BLOCKED: DSH_HOME 不能指向个人 DSH 目录（C:\Users\helinming\.dsh）。BlueBot 必须使用独立 DSH_HOME。
BLOCKED: DSH_HOME 不能指向个人 DSH 目录（C:\Users\helinming\.dsh）。BlueBot 必须使用独立 DSH_HOME。
BLOCKED: ProgramBody 不能指向 BlueAgent 工程（E:\AI\Coding\Projects\BlueAgent）。该工程只读。
```

分别覆盖：`sync-assets -DshHome ~/.dsh`、`start-bluebot -DshHome ~/.dsh`、`start-bluebot -ProgramBody <BlueAgent>`。

### 4.3 程序体复制

- 源：`C:\Users\helinming\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`（只读）
- 目标：`E:\AI\Coding\Projects\BlueBot\runtime\dsh-program`
- 结果：`robocopy` 退出码 **1**（成功复制，非错误）；目标侧 94744 个文件 / 1168.6 MB，与源一致；`*.bak*` 目录 0 个（已按要求排除规则 `/XD *.bak*` 生效，本机源内暂无此类目录）
- 幂等：目标已存在时 `-InitProgramBody` 只提示跳过，不覆盖现场修改

---

## 5. 补丁生效证据

`--dump-config` 后的组合树片段（`cwd = runtime\dsh-home`）：

```
# == @deepseek-ai/dsh-base, patched by E:\AI\Coding\Projects\BlueBot\profile\patches\bluebot.patch.yml
- id: session-log-deepseek
  name: '@deepseek-ai/dsh-session-log-deepseek'
  config:
    enabled: false
```

YAML 解析校验（用程序体内自带的 `js-yaml`）：

```
rows=1 | id=session-log-deepseek | name=@deepseek-ai/dsh-session-log-deepseek | enabled=false
```

注意（写库时踩到的语义）：**patch 会整体替换目标行的 `config`**。本行只声明 `enabled`，未列的 `maxBytes` 回落到插件 schema 默认值 8 MiB（关闭上传后不再读该值，无行为影响）。后续若还需要保留其他键，必须在该行内一并列出。

---

## 6. 实测输出（`spikes\s0-1-verify-base.ps1` 节选）

```
BlueBot S0-1 base verification
repo      : E:\AI\Coding\Projects\BlueBot
powershell: 5.1.26100.7019
host      : PJW-HELINMING

1. PowerShell 5.1 AST syntax check (all *.ps1)
[PASS] ps1 files discovered :: 4 file(s)
[PASS] AST open-ui.ps1 :: tokens=724
[PASS] AST start-bluebot.ps1 :: tokens=1754
[PASS] AST sync-assets.ps1 :: tokens=693
[PASS] AST s0-1-verify-base.ps1 :: tokens=1606
[PASS] encoding open-ui.ps1 :: UTF-8 BOM
[PASS] encoding start-bluebot.ps1 :: UTF-8 BOM
[PASS] encoding sync-assets.ps1 :: UTF-8 BOM
[PASS] encoding s0-1-verify-base.ps1 :: UTF-8 BOM

2a. sync-assets.ps1  -> PASS  skills=feedback-summary,office-doc-extract,project-notify,project-record,schedule-checkin,todo-tracker files=6
2b. start-bluebot.ps1 -DryRun
    [start] help probe  exit=0 host=True port=True no-open=True
    [start] Entry      E:\AI\Coding\Projects\BlueBot\runtime\dsh-program\lib\bin.js
    [start] BindAddress 127.0.0.1:3090
    -> PASS entry=...\lib\bin.js bind=127.0.0.1:3090
2c. open-ui.ps1 -DryRun
    [open-ui] browser  Edge  C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe
    [open-ui] command  "C:\...\msedge.exe" --app=http://127.0.0.1:3090
    -> PASS mode=app-window:Edge

3. Skill sync result (office-doc-extract)
[PASS] skills\office-doc-extract\SKILL.md exists :: E:\AI\Coding\Projects\BlueBot\runtime\dsh-home\skills\office-doc-extract\SKILL.md
[PASS] SKILL.md content matches source :: sha256=9B620D1838B3C177...

RESULT: PASS (14 checks)
```

`npm run sync-assets` 亦验证通过（退出码 0，输出同上 `Status: OK`），确认 `package.json` 脚本接线可用。

---

## 7. 边界与未验证项（必须交接给 S0-1 正式验收）

1. **未做常驻服务真实监听**：本环境沙箱拒绝后台进程启动（`Start-Process node` 被审批策略拦截，多次尝试均 `Rejected`）。因此"真正 bind 127.0.0.1:3090 并返回 HTTP 200"尚未取证。
   - 补测命令（在交互终端执行，无需改动脚本）：
     ```powershell
     .\scripts\start-bluebot.ps1
     # 另开终端
     Get-NetTCPConnection -LocalPort 3090 -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess
     Invoke-WebRequest http://127.0.0.1:3090/ -UseBasicParsing | Select-Object StatusCode
     ```
   - 期望：`LocalAddress = 127.0.0.1`（不是 0.0.0.0），首页返回 200。
2. **未做与 BlueAgent 并存验证**（G0-1 的核心问题：`DshConflictGuard` 是否误报/误杀）：需要真实启停 BlueAgent 桌面端，属于 `results/S0-1-coexistence.md` 的验收内容。
3. **未验证模型凭据与快速配置**：`runtime\dsh-home` 下尚无 `.credentials.yaml`，本阶段只保证壳能起、不加模型 key（避免触碰密钥红线）。
4. **编码说明**：4 个 `.ps1` 均保存为 **UTF-8 with BOM**。原因：Windows PowerShell 5.1 对无 BOM 的 `.ps1` 按 ANSI 解码，脚本内含中文提示会乱码；带 BOM 是 5.1 与 7.x 双兼容做法（`spikes` 里已加"非 ASCII 必须带 BOM"的自动检查）。
5. **robocopy 退出码语义**：`< 8` 均为成功（0 无变化、1 有复制、2 有多余项、3 两者皆有）。脚本按此判定，不会把"成功复制"误报为失败。

---

## 8. 过程中发现的两个坑（后续脚本都要遵守）

1. **`.env` 加载位置随 cwd 走**：`dsh` 启动时从**当前工作目录**加载分层 `.env`，在仓库根启动会因仓库级 `.env` 中的受限键名被直接拒绝（报错不打印值）。因此 `start-bluebot.ps1` 在调用 node 前 `Push-Location $env:DSH_HOME`，让 BlueBot 只读自己 home 的凭据。
2. **`--help` 也会实例化 profile**：`--profile web --help` 会创建 `$DSH_HOME\profiles\web`（约 11 秒、首跑略慢）。这是隔离 home 内的正常副作用，但意味着**任何"只读探测"也必须先设好隔离 `DSH_HOME`**，否则会写进个人 profile。

---

## 9. 下一步

1. 交互终端跑 §7.1 的真实监听补测，把地址/状态码补进 `results/S0-1-coexistence.md`。
2. 与 BlueAgent 并存测试（启停桌面端），确认 `DshConflictGuard` 不误杀本实例。
3. 之后才进入 S0-3（`ctx.agents` 驱动与延迟验证），届时需要先放 `.credentials.yaml` 与模型预置。