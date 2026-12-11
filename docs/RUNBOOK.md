# BlueBot 运维与使用手册

> 适用范围：`E:\AI\Coding\Projects\BlueBot`，独立 DSH_HOME `runtime\dsh-home`，默认端口 `3090`。  
> 安全边界：控制台只允许本机回环或本机网卡地址作为 Host/Origin；禁止把 `3090` 映射到公网。控制台 API 还需 DSH 浏览器会话认证。

**0.2.0 部署手册**　先按 §8.3 将随仓发布的插件安装到独立 Web profile 并同步 Skill。只合入 Git 提交不会更新已运行进程。重启后核对控制台显示的版本，并用原会话的「上次整理进度」核查业务结果。实测范围见[验证记录](memory/results/2026-12-11-automation-runtime.md)。下列 0.1.x 记录供升级时对照。

| 当前证据 | 如何用于运维 |
|---|---|
| 交付记录显示 `dsh-bluebot@0.1.23` 和 `dsh-quick-config@0.1.2` 已安装。前者单测 159/159，清理后待处理的工具审批数为 0。 | 安装副本与正在运行的进程分别核对。正式窗口重启后，通过控制台确认实际加载版本。 |
| 0.1.20 隔离实例验证过 API 与到点报告。企微探针验证过私聊文本、群 @、文件帧及 `/whoami`。 | 0.1.23 的自然语言真实答复、归档会话恢复、附件下载归档及连续灰度仍待实测。 |
| 管理员工具审批已关闭。项目事实的业务裁决继续有效。 | 工具执行看沙箱、身份、项目与路径限制。负责人或日期争议在项目详情的「待裁决」处理。 |

工程排期见[迭代计划](PLAN.md)，新功能验收见[自动化验收](ACCEPTANCE.md)。已有能力的验证证据见[项目现状](CURRENT_STATE.md)、[企微试点验收](VERIFICATION.md)和[关闭工具审批的实施记录](memory/results/2026-12-10-disable-all-approvals.md)。

## 0. 替换开发目录，从哪里开始

| 包内目录 | 完整工程中的目标 | 替换完成的判据 |
|---|---|---|
| `docs/` | 工程现有 `docs/` | `docs/PRD.md`、`docs/PLAN.md`、`docs/SKILLS_SPEC.md` 和本手册在原位置，`docs/design/`、`docs/evaluation/` 可读 |
| `skills/` | 工程实际使用的 Skill **源目录**。原 BlueBot 布局为 `profile/skills/`；若仓库自身以顶层 `skills/` 为源，则替换顶层同名目录 | 源目录下直接有 `project-record/SKILL.md` 等 7 份，避免产生 `skills/skills/` 或工程中两套互相竞争的源文件 |

在工程的工作分支或副本保存现有两目录，保留团队在上一版之后新增的自有文件，然后按表覆盖同名文件。开发阶段只替换源目录，运行实例的 `DSH_HOME`、项目数据和凭据保持原位置。用 §6 将 Skill 发布到指定测试实例；若还没有宿主改动，可以直接从[实施计划](PLAN.md)的 A 阶段开始开发。

在包根或完成上述替换的工程根运行以下检查。检查器可识别顶层 `skills/` 或原工程的 `profile/skills/`，若本地存在多个候选，可通过 `--skills-dir` 直接指定本轮要用的源目录。

```powershell
python .\docs\evaluation\check_trace.py --self-test
```

退出码 0 表示冻结的 Skill 指纹与本地源文件一致，且已识别验收样例中的已知故障。实际实例的加载、调用和归档另按 §6 验证。[检查器用法](evaluation/README.md)

## 1. 启停

### 1.1 手动启动（交互排障首选）

双击仓库根目录的 `start-bluebot.bat`。它会：

1. 首次检测并请求 Windows 防火墙放行（Domain/Private，TCP 3090）；
2. 启动 `scripts\start-bluebot.ps1`；
3. 启动后台 watcher，打开 Edge/Chrome `--app` 控制台，并在控制台窗口打印含 token 的 URL。

也可以直接在 PowerShell 中前台启动：

```powershell
cd E:\AI\Coding\Projects\BlueBot
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-bluebot.ps1
```

以下是两种独立的启动方式，选择其一。将局域网示例地址换成实际的本机网卡地址。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-bluebot.ps1 -LanIp 192.168.1.20
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-bluebot.ps1 -LoopbackOnly
```

### 1.2 停止

- 交互启动：在启动窗口按 `Ctrl+C`，或关闭该窗口；确认进程退出。
- 计划任务启动：先停任务，再结束进程：

```powershell
Stop-ScheduledTask -TaskName BlueBot -ErrorAction SilentlyContinue
Get-NetTCPConnection -LocalPort 3090 -State Listen -ErrorAction SilentlyContinue |
  Select-Object LocalAddress,LocalPort,OwningProcess
```

只有在确认 PID 属于 BlueBot 后才能结束进程：

```powershell
$bluebotProcessId = [int](Read-Host '输入上一步已核对为 BlueBot 的 PID')
Stop-Process -Id $bluebotProcessId -Confirm
```

### 1.3 计划任务

历史记录仅验证了注册脚本的 `-DryRun`。先在试点窗口手动启动服务。4 人灰度至少 7 天且常开机器已确定后，再在目标主机注册，随后实际重启系统验收。下列正式注册命令按所需触发方式选用其一。

```powershell
cd E:\AI\Coding\Projects\BlueBot
# 先预览，不产生副作用
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-task.ps1 -DryRun

# 以管理员身份运行；任务只启动 scripts\run-bluebot.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-task.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-task.ps1 -AtLogon
```

重启策略由 `scripts\run-bluebot.ps1` 负责，而不是任务计划程序：

- `exit 3`（企微被踢线）：不重试；
- 其他非 0：等待 30 秒重试，最多 5 次；
- `exit 0`：正常退出。

删除任务：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall-task.ps1
# 或
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-task.ps1 -Uninstall
```

任务不存在时卸载脚本返回成功并说明。注册/删除需要管理员权限；脚本会明确提示。

计划任务使用当前用户 S4U 身份启动（无需保存密码，最高权限）。如企业策略限制 S4U 或桌面交互能力，改用 -AtLogon 并在当前用户登录会话中验证；不要给任务保存明文密码。

## 2. 打开控制台

推荐：

```powershell
cd E:\AI\Coding\Projects\BlueBot
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\open-ui.ps1
```

`open-ui.ps1` 会从最新启动日志提取当前实例的 token URL，并用 Edge/Chrome `--app` 打开。只预览不发浏览器：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\open-ui.ps1 -DryRun
```

注意事项：

- 带 `?token=...` 的 URL 等同于短期访问凭据，勿发群、勿截图、勿写工单；看到 token 泄露时重启服务以轮换。
- 局域网访问需以 `-LanIp` 或默认网卡模式启动，并以管理员运行 `scripts\ensure-lan-firewall.ps1`。只放行 Domain/Private，禁止 Public 和公网映射。
- 控制台 API 需要 DSH 浏览器会话认证；只在浏览器里打开带 token 的 URL 后使用。`401` 表示会话未认证或 token 已过期，`503` 表示认证服务不可用。

状态接口位于 `http://<主机>:3090/dsh-bluebot/api/status`，但必须由已认证的控制台页面发起；不要在命令行拼接 token 或粘贴 Cookie，也不要把完整 URL/请求头写进文档或日志。

## 3. 企微凭据与模型 Key 的配置位置

只写位置，不在任何文档、命令历史、截图或对话里粘贴内容：

| 内容 | 位置 |
|---|---|
| 企微 `BotID` / `BotSecret` | 控制台「企微配置」保存；落盘到仓库根 `.env`（已 gitignore）或独立 DSH_HOME 的凭据文件 |
| 模型 Provider / Model / API Key | 控制台「快速模型配置」保存；Provider patch 在 `runtime\dsh-home\profiles\web\cordis.patch.yml`，Key 的 ref 在 `runtime\dsh-home\.credentials.yaml` |
| 无密钥模型预设 | `profile\quick-model-preset.txt` |
| 独立 DSH 运行目录 | `runtime\dsh-home` |

凭据纪律：

1. 不在聊天、日志、Issue、截图中出现 Secret/Key。
2. 不在命令行用 `Get-Content` 打印 `.env` 或 `.credentials.yaml`。
3. 更换企微 BotID/Secret 后，在控制台保存并观察在线状态；模型 Key 变更按快速配置流程保存并重启验证。
4. 备份脚本明确不复制 `.env`、`.credentials.yaml` 和 token/secret/credential 文件；恢复后必须人工补回凭据。

## 4. 项目、群、成员、用户目录维护

入口：控制台「项目与工作区」「群聊会话」「私聊对话」「用户管理」。

### 4.1 新建项目并绑定主通知群

1. 在「项目与工作区」创建项目，记录稳定的 `project_id`。
2. 在「群聊会话」找到目标群，设置备注名并绑定到项目，指定主通知群。
3. 在项目详情的「相关人」维护成员；
4. 在「用户管理」补齐 userid 对应的姓名/别名，供通知摘要和待办解析到人。同名时选择唯一 userid；正文中的 `@姓名` 并不能证明收件人收到原生提及提醒。

目录与台账位置：

```text
runtime\projects\<project_id>\
├─ progress.md
├─ materials.md
├─ feedback.md
├─ reports\
└─ archive\
```

查看目录（只列路径和大小，不打印文件内容）：

```powershell
Get-ChildItem .\runtime\projects -Directory | Select-Object Name,LastWriteTime
$bluebotProjectId = Read-Host '输入上一步列出的测试项目目录名'
Get-ChildItem -LiteralPath (Join-Path '.\runtime\projects' $bluebotProjectId) -Force |
  Select-Object Name,Length,LastWriteTime
```

### 4.2 处理姓名歧义

用户管理里同名/近似名必须补别名或 userid。`bluebot_user_resolve` 遇到歧义返回候选，不会自动猜测。派待办/通知前先确认唯一 person。

## 5. 项目规则与待裁决

规则入口：控制台项目详情「项目规则」（JSON 文本框 + 保存并启用）；待裁决入口：「待裁决」（批准/拒绝）。

操作顺序：

1. 先预览当前 active 规则和历史版本；
2. 修改 JSON 后保存并启用；
3. 检查新版本是否成为 active；
4. 对 `needs_adjudication` 的事实逐条裁决；批准后才进入正式台账/待办；
5. 裁决备注写依据，不写凭据和与项目无关的个人信息。

普通企微会话通过事实提交或有权角色的业务裁决更新三份正式台账。巡查会话只读已确认事实、生成报告，必要时建受限跟进项。历史实现保留可信控制台的管理员手工编辑入口；处理待裁决项请使用项目的「待裁决」，这样事实事件、更正条目和关联待办可以一起更新。裁决响应中断时先刷新该项与当前值，再决定是否重试。

## 6. Skill 调优

入口：控制台「Skill 管理」→ 选择 `SKILL.md` → 编辑 → 保存；DSH 文件监听起来后热刷新。

调优步骤：

1. 先备份（见第 9 节）；
2. 只修改目标 Skill，不顺手改其他 Skill；
3. 在 DSH 对话或企微测试群验证触发、工具选择、输出格式和拒绝边界；
4. 观察是否出现固定文案、重复回复、错误工具或越权；
5. 若在控制台修改了运行副本，先比对并回存至仓库 `profile\skills\`，再用仓库版本同步到 `runtime\dsh-home\skills\`。

同步 Skill：

```powershell
cd E:\AI\Coding\Projects\BlueBot
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\sync-assets.ps1
```

原工程的 `sync-assets.ps1` 从 `profile/skills/` 合并覆盖到对应运行目录，运行目录独有的 Skill 会保留。若团队已改用其他源目录，核对工程自己的同步配置，再检查该目标实例。

### 6.1 确认 Skill 已部署、已加载并真实执行

原 BlueBot 工程在无企微凭据的隔离副本中同步后，先从该副本根目录做只读比对。若使用自定义源位置，将下面的 `--skills-dir` 改成实际路径；`--home` 指实际要核对的独立 DSH_HOME。

```powershell
python .\docs\evaluation\check_skill_install.py --skills-dir .\profile\skills --home .\runtime\dsh-home
```

对照三个输入在同一模型、规则和 Skill 指纹下留证：“镜头 17 的 v2 已发布”“只总结这段，不归档”“24 帧一秒，72 帧多久”。在原输入上再换一份对照片段并重投同一消息，检查有无误归或重复提交。

| 观测层 | 核对物 | 断点处置 |
|---|---|---|
| 文件同步、进程发现 | 7 份哈希逐一匹配；宿主报告本轮所用 profile、发现清单与载入错误 | 源文件不符就校正同步来源；磁盘吻合仍需检查运行中实例及发现根目录 |
| 选择、加载 | 写入样例选中负责该片段的业务 Skill，并可证实正确版本正文已进入本轮；记录原生发现或宿主显式加载方式 | 无正文证据记“加载未证实”；检查是否复用旧上下文，避免将模型自己提到 Skill 名判为已加载 |
| 工具与业务结果 | 用同一轮号关联实际来源登记、候选提交、逐项结果、持久化记录和企微回执 | 权限拒绝保留拒绝结果；写入超时先查业务键。只总结时项目写入数为零，通用题时项目读写数均为零 |

验收至少包括一次定时专用会话，核对本地报告哈希、游标和成功窗口重投的结果。若只改 Skill 正文而运行版本缺乏观察点，在宿主补齐可观测性后再判是否修复。[Skill 调用诊断](design/SKILL_ACTIVATION.md)

## 7. 常见故障排查

先看检查清单：

```powershell
Get-NetTCPConnection -LocalPort 3090 -State Listen -ErrorAction SilentlyContinue |
  Select-Object LocalAddress,LocalPort,OwningProcess
Get-ChildItem .\runtime\logs\bluebot-start-*.log |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 3 Name,Length,LastWriteTime
if (Test-Path .\runtime\heartbeat.json) { Get-Content .\runtime\heartbeat.json -Raw }
```

日志按 20 MB × 10 轮转（活动文件加最多 9 个历史文件）；心跳默认每 30 秒写入 `runtime\heartbeat.json`。

### 7.1 企微无回复

1. 确认 3090 在监听；
2. 确认 `heartbeat.json.wecom_connected=true`；
3. 确认机器人未被另一进程踢线（日志 `wecom.disconnected_event` / `kicked`，进程应 `exit 3`）；
4. 确认发送者 userid 在白名单/管理员配置中；
5. 确认消息是私聊或群内明确 `@BlueBot`；
6. 检查限速，避免测试时超过每会话 10 条/分钟。

```powershell
Get-Content .\runtime\heartbeat.json -Raw
Select-String -Path .\runtime\logs\bluebot-start-*.log -Pattern 'wecom\.(connected|disconnected|disconnected_event)|rate' |
  Select-Object -Last 30
```

### 7.2 只回固定文案

通常不是通道掉线，而是 Agent/模型/桥接没有产出正文，或回退到了固定模板。检查：

- `heartbeat.json.model_ready`；
- 最新日志 `bridge.agent_failed`、`no_output`、`turn.outcome`；
- 控制台快速模型配置是否完成且 Key ref 有效；
- 同轮是否出现 `blocked`，会话是否仍被归档。已归档会话按 ADR-020 应在该轮开始前自动恢复。

### 7.3 `blocked` 或越权被拒

按会话与时间对照 `turn.outcome`、`bridge.session_resume_failed`、`bridge.agent_failed` 及审计记录。检查读回的沙箱是否为 `workspace-write` 或 `read-only`、审批策略是否为 `never`，再核对发起人、项目成员范围与文件实际路径。策略无法确认时本轮应直接结束；跨项目、越出物理授权根或文件工具直写正式台账，应直接拒绝。巡查会话另有只读和工具范围限制。归档会话无正文时，对照同一轮的恢复与模型输出记录。

### 7.4 看到旧审批卡片或旧操作入口

0.1.23 不生成管理员工具审批。控制台「审计记录」只读，历史记录可能仍可见。旧工具审批决定接口应返回 HTTP 410 `APPROVAL_DISABLED`。若一次新操作仍出现卡片，先按 §8.3 核对安装副本，再用 §1.2 停止旧实例并单实例重启，确认当前进程版本及事件时间。项目详情里的业务「待裁决」仍可用。

### 7.5 发送受限

- 每会话 30 条/分钟、1000 条/小时；测试保持低于 10 条/分钟；
- 流式中间帧可丢弃，最终帧优先；若出现限速提示，降低测试频率；
- 试点默认只在当前会话回复文字。需要向其他群通知或附带文件时，回复可复制的摘要；入站文件仍可在授权范围内下载和归档。巡查报告留在本地。
- 显式启用 `BLUEBOT_OUTBOUND_SEND` 后仍须校验角色、最新目标群及附件路径。试点的成功指标按默认配置测量。

### 7.6 控制台 401

表示 DSH 浏览器会话未认证或 token 过期。重新运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\open-ui.ps1
```

不要手工拼接旧 token；不要从聊天记录复制 URL。

### 7.7 控制台 503

表示控制台认证服务不可用或插件未完成装配。检查：

```powershell
Get-Content .\runtime\heartbeat.json -Raw -ErrorAction SilentlyContinue
Select-String -Path .\runtime\logs\bluebot-start-*.log -Pattern 'plugin/apply-failed|http/register-failed|CONSOLE_AUTH_UNAVAILABLE' |
  Select-Object -Last 30
```

若独立 DSH 实例异常，重启服务；若持续出现，按第 9 节备份，并按第 10 节回退到已验证版本。

### 7.8 自动归档、执行卡住或旧内容未更新

下表用于排查 0.2.0 宿主。现场若只有 0.1.23，先记录能力缺口；当前可使用 §7.1–7.7 及现有报告、台账和审计核对。

| 现象 | 查什么 | 如何恢复 |
|---|---|---|
| 聊天归到错误项目；群内普通问题读取项目资料 | 比较片段锚点、当前身份、群可见范围、路由结果与提交目标。读取与写入分别查 | 暂停对应项目的自动提交，继续处理普通查询；核对已写项后走有来源的更正。用“项目 → 通用 → 回到项目”及混合输入复测 |
| 模型一直输出“处理中”、同一个工具反复调用 | 对照入站起始时刻、独立宿主截止时间、真实新证据、相同调用签名及预算停止原因 | 先取消该用户获准控制的轮次，撤销其写入代次，保留已经提交的结果。若模型迟到仍返回，只记诊断，避免再次写入或再次发终帧 |
| 已收到长聊天，但部分未入账；重启后还有待核项 | 查批次、片段状态、原输入引用、现有来源/事实事件和回复确认状态 | 只续作有权限、可重放且尚未提交的片段；结果不明先对账。原文已到期时明确提示补发，当前会话按最新权限回查 |
| 日报成功但项目首页继续显示旧资料 | 对照巡查窗口、报告游标、生成页维护作业的独立断点、已确认事实版本及当前视图指针 | 从最近一致断点补派生视图，核对企微查询与控制台显示同一版。遇人工改动或基线不符先保留原稿和差异。无需重复登记来源或重新创建同一跟进项 |

试点预算建议为问答前台 15 秒、快速归档前台 45 秒、后台每片 120 秒；以实际启用的宿主设置为准。观察首个实质内容、终帧、队列占用、超时后迟到结果以及另一会话能否正常答复。每步的工作量与模型／工具次数见[执行预算和自动巡检](design/EXECUTION_AND_REVIEW.md)。

## 8. 插件打包与升级回归

### 8.1 版本号

只改 `dsh-plugins\dsh-bluebot\package.json` 的 `version`。一次升级一个明确版本，不在未验证时复用旧版本号。

### 8.2 单测与打包

```powershell
cd E:\AI\Coding\Projects\BlueBot\dsh-plugins\dsh-bluebot
npm test
if ($LASTEXITCODE -ne 0) { throw '插件测试未通过，停止打包' }
npm pack --pack-destination ..
```

产物示例：`dsh-plugins\dsh-bluebot-<version>.tgz`。

### 8.3 安装到独立 profile

计划升级时先完成 §8.4 的隔离验证，并按 §1.2 确认旧实例已停止。使用仓库内的 DSH 程序与独立 DSH_HOME 安装已核对的包。下列版本取自安装记录，升级时改为实际待装版本。

```powershell
# 在要升级的 BlueBot 工程根目录运行
$env:DSH_HOME = (Resolve-Path '.\runtime\dsh-home').Path
$bluebotVersion = '0.2.0'
$bluebotPackage = (Resolve-Path ".\dsh-plugins\dsh-bluebot-$bluebotVersion.tgz" -ErrorAction Stop).Path
node .\runtime\dsh-program\lib\bin.js plugin --profile web add $bluebotPackage
if ($LASTEXITCODE -ne 0) { throw '插件安装失败' }
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\sync-assets.ps1
```

安装后核对独立 profile：

```powershell
Get-Content .\runtime\dsh-home\profiles\web\node_modules\dsh-bluebot\package.json -Raw |
  ConvertFrom-Json | Select-Object name,version
```

### 8.4 临时实例验证

原记录曾因临时仓库根不存在而回退至真实目录并短暂连入企微。开临时实例前，在独立测试目录中准备已经存在的仓库根、专用 DSH_HOME、测试数据库、测试项目以及待测插件和 profile。确认这些路径与真实工程分离，检查其配置及环境中没有企微凭据。用模型测到点报告时，只给测试实例配置其自己的模型凭据。

在隔离目录内把 `BLUEBOT_REPO_ROOT` 指向已存在的测试根，把 `DSH_HOME` 指向测试 home，选择未占用的回环端口（原记录使用 3094）。从隔离工作目录启动测试实例，观察心跳 `wecom_connected=false`，再检查 API 和项目视图。若加载到真实目录或出现企微连接，立即停止实例并重新核对隔离目录。结束时释放测试端口。

### 8.5 回归与真实重启

| 场景 | 执行与判定 |
|---|---|
| 安装与加载 | 运行插件单测、JS 语法检查并核对安装副本版本。在正式验证窗口按 §1.2 停旧、确认监听进程退出，再按 §1.1 启动唯一实例。在已认证控制台核对 `/status` 的版本、网络和模型状态，记录启动时间和新心跳时间。 |
| 控制台和门禁 | 无有效会话访问 API 应被拒，已认证访问应成功；认证服务缺失应返回 503。越出授权根、跨项目访问或会话工具直写正式台账应直接拒绝。合法操作应在作用域内完成，当前轮无新工具审批记录。 |
| 企微回复与恢复 | 测试成员私聊及在绑定测试群 @ 机器人，各提交可核对的测试内容并收到对应正文。对测试会话执行归档，再发追问；验证恢复后有上下文、只有一次最终回复。记录重启至重连且可恢复原会话的耗时。 |
| 文件与业务 | 由测试成员发送一份已知小文件，核对会话收件箱、登记的来源 ID、归档内容的 SHA-256 及台账条目。重复提交应无重复条目。变更截止日期应进入业务待裁决，观测确认前后待办值，并确认无主动外发。 |
| 巡查与展示 | 激活测试项目规则，等待一次真实到点巡查，在报告中核对窗口、数据截至时间和待裁决项。相同窗口只计一次成功，企微外发为零。用控制台检查规则与待裁决区块的可读性及换行。 |

取证只记录版本、测试编号、耗时、结果、脱敏事件或摘要。把每项结果填入[验收记录](VERIFICATION.md)。

## 9. 备份与恢复

### 9.1 备份

先预览：

```powershell
cd E:\AI\Coding\Projects\BlueBot
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\backup.ps1 -DryRun
```

正式备份：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\backup.ps1
```

需要指定备份目录时，改用下例。

```powershell
$bluebotBackup = ".\runtime\backups\$(Get-Date -Format yyyyMMdd-HHmmss)"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\backup.ps1 -Destination $bluebotBackup
```

备份内容：

- `runtime\bluebot.db`：用 `node:sqlite` 的 `VACUUM INTO` 生成一致性副本；
- `runtime\projects`；
- `runtime\dsh-home\skills`；
- `runtime\dsh-home\profiles\web\cordis.patch.yml`；
- `runtime\heartbeat.json`（存在时）；
- `dsh-plugins\dsh-bluebot\lib`。

备份目录含 `manifest.json`，逐项记录相对路径、大小、SHA-256、备份时间和插件版本。备份前检查磁盘空间，失败返回非 0。

显式排除：`.env`、`.credentials.yaml`、token/secret/credential 文件。

### 9.2 恢复

用于验收时，在隔离的 BlueBot 工程副本中执行恢复脚本，先核对脚本所用目标根目录。使用 §9.1 本次备份的绝对路径，例如下方变量；将示例完整路径替换成实际备份目录。正式恢复前暂停该目标所有写入，并确认 BlueBot 已停止（3090 不监听）。

```powershell
$bluebotRestoreSource = (Resolve-Path 'E:\BlueBotBackups\本次备份目录' -ErrorAction Stop).Path
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore.ps1 -DryRun -Source $bluebotRestoreSource
```

仅在预览成功并核对源与目标后，从同一 PowerShell 会话执行正式恢复。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore.ps1 -Source $bluebotRestoreSource
```

若 3090 仍在监听，先停服务。恢复会逐项校验 SHA-256；任何不匹配都会中止且不写入。

**验证恢复可用性。** 2026-12-10 的实施记录留有一次 37 个文件的备份。恢复演练另行记录结果。

1. 隔离恢复前选一条测试项目的已确认事实、一条待裁决项及一份归档文件，记下来源 ID、原值、文件大小与哈希。
2. 在隔离副本按上文执行实际恢复，保留脚本退出码并核对 manifest。打开恢复后的测试项目，检查事实、待办、待裁决项、报告及附件是否能取回，核对来源、台账标记和抽样哈希。
3. 用匹配插件版本单实例启动，检查新心跳时间、已认证控制台及数据库可读性。隔离演练继续保持企微离线。只有正式恢复时，才在停旧后从受控凭据来源补回企微与模型凭据，验证实际会话和模型回复。
4. 记录备份耗时、恢复耗时、数据时点及异常。若校验不匹配，保留演练现场，重新核对备份来源和插件版本，暂停生产切换。

## 10. 灰度放量与回退

v0.5 宿主开发完成后，按“离线自检 → 隔离 DSH 的真实执行 → 单个企微测试群 → 四人七日试点”发布。每一步固定插件、Skill 指纹、规则和模型版本，分别记录候选归属、实际落账与需求回执。自动归档先试算不提交；旧内容校订先生成可审阅差异，再对试点项目启用派生视图发布。

0.2.0 读取项目活动规则中的 `automation.auto_commit`、`automation.publish_overview`，接受布尔值。全局 `BLUEBOT_AUTOMATION_ENABLED=false` 会关闭新的聊天路由和收件后台续办。周期任务由项目巡查配置单独控制。错项目、重复写入或越权时先停止该项目自动提交；旧稿被遮盖时暂停生成页发布并切回已校验版本。关闭相应后台作业只停止新的调度，核对在途任务的租约和实际结果后再恢复。事实更正走原来源与裁决路径，切换展示版本不会撤销真实事实。

### 10.1 灰度放量

1. 只给 AI 团队白名单 4 人开放；
2. 本轮固定 1 个试点项目群，七日复盘通过后再增加；
3. 连续观察至少 7 天：在线率、首反馈、总耗时、断流、重复回复、无权访问是否正确拒绝，以及巡查/试点主动外发次数；
4. 每日记录 `turn.outcome`、限速、wecom 重连次数和心跳中断；
5. 达到 PRD 指标后再扩大白名单和项目群。

### 10.2 回退

1. 按 §1.2 停计划任务或交互进程，确认 3090 无监听。按 §9.1 备份并核对当前状态，在隔离副本验证目标插件与现有数据库、项目台账的兼容性。
2. 选择已实测支持现行无审批策略、沙箱、控制台认证、项目隔离与试点外发限制的版本。包内记录未指定可直接回退的旧版本。没有已验证的候选时，维持停写并修复当前版本。
3. 按 §8.3 安装确切版本，核对对应 Skill 以及安装副本。需要恢复数据时使用 §9 的校验流程，核对备份之后新增的业务记录。
4. 按 §1.1 单实例重启，执行 §8.5 的版本、心跳、真实回复、授权范围与业务抽查。记录回退时间、版本、数据时点、验收人及结果，再恢复试点使用。
