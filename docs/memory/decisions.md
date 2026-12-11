# 决策记录（ADR）

> 2026-12-11 阅读提示：本文件保留各决策作出时的状态与实现草案。ADR-025 取代 ADR-013/016/022/024 中的人工工具审批路径；ADR-022 的身份、沙箱、认证和外发约束仍适用。ADR-023 的实际落地与定时事件更正见 [实施报告](results/2026-12-10-p2-p5-implementation.md)。

状态取值：提议、已采纳、待验证、已验证、已取代、已废弃。
被取代的决策不删除，状态改为"已取代，见 ADR-xxx"。

---

## ADR-001 引擎：官方 DSH Python SDK，不自研 Agent 循环

- 日期：2026-12-07
- 状态：**已取代，见 ADR-016**（仍坚持“不自研 Agent 循环、复用 DSH 引擎”，但由 Python SDK 子进程切换为独立 DSH Web 实例 + `dsh-bluebot` 原生插件）
- 背景：用户要求"最好最高效、最不需要重复建设和维护"。初始要求是用纯 Python 脚本接管核心逻辑。调研发现官方提供 `deepseek-harness-sdk`，通过 JSON-RPC stdio 驱动内置 `dsh --profile sdk` 子进程，支持多会话、流式事件、审批回调、会话恢复、MCP、Skills、定时，不需要系统 Node。
- 决定：BlueBot 只写企微网关和桥接，引擎用官方 SDK。
- 备选方案：

| 方案 | 否决理由 |
|---|---|
| A. 纯 Python 直连 API，自写 Function Calling 循环 | 要自己写和维护工具协议、MCP 客户端、会话存储、压缩、定时、审批。违背"不重复建设"。**保留为 G0 不通过时的备选** |
| B. 做成 BlueAgent 的 DSH 插件（Node/Cordis） | 仍运行在同一个预览版引擎里，延迟和断流的根因无法单独排除；要写 Node/TS；企微长连接与桌面会话耦合 |
| C. 混合：纯 Python 快通道 + DSH 重通道 | 两套引擎要同时维护，路由逻辑复杂，直接违背"不重复建设" |

- 后果：
  - 依赖预览版 SDK，版本必须钉死（风险 R1）。
  - 引擎是单个子进程，需要看门狗（PRD F3）。
  - 引擎对外接口收敛到 `engine/harness.py` 的 5 个方法，备选方案可替换这一个模块。
- 验证方式：PLAN §2 的 G0-1 到 G0-6。

## ADR-002 通道：`wecom-aibot-sdk-python`，不自写协议，不用 RPA

- 日期：2026-12-07
- 状态：**已取代，见 ADR-016**（企微官方原生 SDK 为 Node.js `@wecom/aibot-node-sdk`，直接由 `dsh-bluebot` 插件宿主侧集成；仍坚持不自写协议、不用 RPA）
- 背景：企微智能机器人长连接是官方通道。SDK 0.1.7（MIT）封装了认证、心跳、重连、流式、卡片、文件加解密、上传。
- 决定：用该 SDK，只在 `channel/wecom.py` 里 import。
- 备选：自己实现 `aibot_subscribe` 等协议帧（重复建设）；RPA 监听（交接文档旧方案，只能读到界面可见内容，与官方通道相比无增益且有风控风险）。
- 后果：SDK 是第三方包，与官方文档有不一致处（流式+卡片组合），按 S0-4 验证；版本钉死。

## ADR-003 独立进程与独立 `DSH_HOME`，不做 DSH 插件

- 日期：2026-12-07
- 状态：**已取代，见 ADR-016**（保留“独立进程、独立 `DSH_HOME`、不读写 `~/.dsh`、不修改 BlueAgent 原仓库”的核心隔离原则；取消“不做 DSH 插件”的限制，改为在独立 DSH Web 实例中运行自研 `dsh-bluebot` 插件）
- 决定：BlueBot 是独立 Python 服务，`DSH_HOME=BlueBot\runtime\dsh-home`。不读写 `C:\Users\helinming\.dsh`，不修改 BlueAgent 工程。
- 理由：
  1. 官方 SDK 强制显式指定 `DSH_HOME`，设计上就是要求隔离。
  2. 企微长连接只能有一个持有者，放进桌面端 DSH 会让桌面端的启停影响机器人。
  3. 多用户常驻服务和单用户桌面工具的权限模型不同。
- 后果：Skill 需要在两边各放一份（只复制 `SKILL.md` 文件，不做自动同步）。

## ADR-004 默认只读，写入和执行经审批卡片，禁止 `danger-full-access`

- 日期：2026-12-07
- 状态：**已取代，见 ADR-013**（保留“禁止 `danger-full-access`”与“失败即关闭”原则；放宽日常台账/待办/通知的审批摩擦）
- 决定：见 PRD F5、F8。审批失败、超时、网络异常按拒绝处理。
- 理由：机器人面向多人，消息内容来自聊天，不是受信任输入。`sdk-minimal` profile 固定 `danger-full-access`，所以不使用。

## ADR-005 一个 BotID 由 BlueBot 独占，被踢出后退出

- 日期：2026-12-07
- 状态：已采纳
- 决定：收到 `disconnected_event` 不重连，退出码 3，任务计划程序不对该退出码重启。
- 理由：自动重连会和另一个持有者互相踢线，造成消息时有时无，比停止服务更难排查。

## ADR-006 本期不接 BlueAYON，不读历史聊天，不抓取文档

- 日期：2026-12-07
- 状态：已采纳
- 依据：用户决定 11；平台限制（机器人只收到发给它的消息；历史接口在样本企业返回 853006）；DLP 告警教训（交接文档 §3）。
- 读取文档的替代路径：官方 `wecom-cli` + Skills，按类别由管理员授权（PRD F9）。

## ADR-007 会话键与群聊共享上下文

- 日期：2026-12-07
- 状态：已采纳
- 决定：私聊 `u:<userid>`，群聊 `g:<chatid>`。群内所有人共享同一会话上下文；每条消息前加 `[<userid>]`。
- 理由：这是平台能表达的最小单位。代价是群会话里的内容对群内所有人可见，所以群会话不挂载个人私有目录，提示词禁止转述其他会话内容。

## ADR-008 凭据存放在 `.env`

- 日期：2026-12-07
- 状态：**已修订，见 ADR-014**（企微凭据仍存 `.env`；模型 API Key 优先由快速配置模块写入 `DSH_HOME/.credentials.yaml` 的 `refs`，`.env` 保留直连兼容）
- 决定：用户明确要求把 BotID 和 Secret 写进配置文件。写入 `.env`，`.gitignore` 排除。文档里只出现变量名，`.env.example` 只放占位。
- 后果：Secret 曾出现在对话记录里，M5 的 T5.3 重置。仓库目前没有 `git init`。以后初始化 git 或推送到任何远端之前，必须先确认 `.env` 被 `.gitignore` 排除、不在暂存区。

## ADR-009 存储：只用标准库 SQLite 存网关元数据，不复制对话

- 日期：2026-12-07
- 状态：**已修订，见 ADR-012**（扩展了项目索引与本地待办表，并增加项目 Markdown 台账目录；仍不复制 DSH 对话原文）
- 决定：SQLite 只存去重、会话映射、待审批、审计、指标。对话内容的权威存储是 DSH 会话日志。
- 理由：避免两处存对话造成不一致，符合"不重复建设"。
- 后果：要查看某次对话原文时，需要读 `DSH_HOME/sessions`，BlueBot 本身没有对话检索功能。

## ADR-010 Python 版本：uv 管理的 3.12

- 日期：2026-12-07
- 状态：**已废弃，见 ADR-016**（v0.3 主技术栈切换为 Node.js v24 + 纯 JS DSH 插件；Python 仅在复制的文档 Skill 如 `office-doc-extract` 需要时由系统 Python 执行）
- 理由：两个 SDK 都声明 3.10+；系统是 3.13.13，uv 另带 3.12.13。3.13 的兼容性未验证，先选 3.12 降低风险。若 S0-1 证明 3.13 可用，可改用系统版本。

## ADR-011 v0.1 定位为企微原生项目助理闭环，暂不接外部业务系统

- 日期：2026-12-08
- 状态：已采纳
- 背景：用户明确 BlueBot 承担 4 项核心工作（跟进项目进度、跟进资料更新并通知相关人员、记录待办、总结反馈），并希望保持架构轻量、低维护。核查表明 BlueWork MCP 绑定本机回环和个人账户，外部 Wiki 需重配且依赖多。
- 决定：
  1. v0.1 暂不接入 BlueWork、BlueAYON、BlueBoard、外部 Wiki、语雀等外部业务系统。进度、资料更新与反馈的数据来源由同事在企微主动发文档、汇报文字或合并转发聊天记录提供，BlueBot 在企微内形成汇总、落账、待办与通知闭环。
  2. 从 BlueAgent 仅按文件形态复用文档/整理类 Skill（如 `office-doc-extract`）及按需的业务规范 Skill（如 `pjw-visual-style`）；不引入 `dsh-bluelink` 与任何界面插件。
- 后果：剥离了 BlueWork 账号身份和同机部署耦合（open-questions Q10 在 v0.1 不再阻塞）；后续如需要接入外部系统，在 v0.2+ 以新增 MCP 方式演进。

## ADR-012 多项目台账存储（Markdown 目录 + SQLite 索引）与事件驱动跨群通知

- 日期：2026-12-08
- 状态：已采纳
- 背景：需要对多个项目分别沉淀进度、资料变更与反馈，并支持随时查问、导出和跨会话通知。
- 决定：
  1. **项目台账目录**：每个项目在 `runtime/projects/<project_id>/` 下维护独立目录，含 `progress.md`（项目进度）、`materials.md`（资料更新日志）、`feedback.md`（反馈汇总）和 `archive/`（附件归档）。
  2. **SQLite 索引**：在 `runtime/bluebot.db` 中扩展 `projects`（项目元信息与企微群 `chatid` 绑定）、`project_members`（相关人 `userid` 与角色）、`todos`（本地待办台账）。对话正文仍只存 DSH 会话日志，不重复存库。
  3. **待办双层落点**：优先写入企微官方待办（通过 `wecom-cli` 授权后启用）；未授权前暂存本地 SQLite `todos` 表，支持企微查询与状态更新。
  4. **多项目组织与通知**：项目与企微群通过群内指令绑定，并维护相关人名单；允许同事在私聊向指定项目发汇报或新资料，由 BlueBot 生成变更摘要并推送到对应项目群 + `@相关人`。v0.1 主动跟进聚焦“资料/汇报触发通知”，不强制做自动定时催办（通用定时提醒由 `dsh-schedule` 提供）。
- 后果：需要 M0 的 S0-2/S0-4 验证合并转发消息帧格式、群内 `@人` 协议字段，以及跨会话主动推送的 24 小时窗口边界。

## ADR-013 分层权限与审批边界（取代 ADR-004）

- 日期：2026-12-08
- 状态：待验证（具体拦截机制由 M0 S0-5 验证）
- 背景：BlueBot 升级为日常高频记录待办、更新项目台账、发送群通知的项目助理，若所有写入动作都卡管理员审批卡片，日常摩擦过高。
- 决定：
  1. 仍严格禁止 `danger-full-access`（启动校验与 `/perm` 均拒绝）。
  2. **免审批（白名单发起人直接触发，全量记审计日志）**：本地项目台账（`runtime/projects/`）、会话工作区文件读写、本地待办读写、发送项目群通知、创建企微官方待办。
  3. **强制管理员审批卡片（批准 / 拒绝 / 5 分钟超时按拒绝处理）**：执行 Shell 命令、删除操作（文件/目录/记录删除）。
- 后果：S0-5 需验证在 `sdk` profile 的 `workspace-write` 预设下，如何精确做到“工作区读写放行、Shell 与删除触发 `approval/request`”，若内置预设粒度不足，需在配置或网关侧补守卫。

## ADR-014 复用 BlueAgent 快速配置机制（CLI + 极简本地配置界面）

- 日期：2026-12-08
- 状态：**已修订，见 ADR-016**（保留 `quick-model-preset.txt` 预设 + 自动拉取 `/models` 写 patch 与 `DSH_HOME/.credentials.yaml` 的逻辑；配置入口由独立 `tkinter` 弹窗升级为内置在 DSH 前端 `设置 → BlueBot` 与控制台面板中，零额外 GUI 窗口）
- 背景：用户希望快速完成企微 BotID/Secret 与模型 API Key 配置，复用 BlueAgent 成熟的「一键快速配置」方案（参考 `BlueAgent-Desktop/docs/BA-Desktop_一键快速配置工程实现_v1_20261114.md`）。
- 决定：
  1. 移植 BlueAgent 的配置链 ①（OpenAI 兼容网关，如公司 AI-ART 网关）与可选配置链 ②（Anthropic/Claude），不移植依赖 WebUI 的 AIGC 与 BlueLink 链。
  2. 维护不含密钥的 `profile/quick-model-preset.txt` 作为唯一预设源；配置工具拉取 `{api-base}/models`，按预设规则生成 `llm-pi-ai.providers` 写入 `BlueBot` 独立的 `DSH_HOME` profile patch，明文 API Key 仅写入 `DSH_HOME/.credentials.yaml` 的 `refs`（`DSH_QUICK_API_KEY` / `DSH_CLAUDE_API_KEY`），绝不落盘到预设、patch 或日志。同时兼容 `.env` 直配 `DEEPSEEK_API_KEY`。
  3. 提供两种本地配置入口：① 命令行向导 `uv run bluebot config`；② 极简本地配置弹窗 `uv run bluebot config --gui`（使用 Python 标准库 `tkinter`，不引入 Web 框架或重型 GUI 依赖），一站式配置企微 `BotID/Secret`（写 `.env`）与模型 `API Key`（写 `DSH_HOME/.credentials.yaml` 与 patch）。
- 后果：S0-3 需实测 `sdk` profile 是否正确读取 `llm-pi-ai.providers` patch 与 `DSH_HOME/.credentials.yaml` 的 `refs`。写配置前需先停引擎子进程，写完再启，防止回写覆盖。

## ADR-015 放开 PJW 数据保护规则与外部模型限制

- 日期：2026-12-08
- 状态：已采纳
- 背景：原 PRD §8.2 与 `AGENTS.md` 红线 9 基于保守假设禁止挂载 PJW 资料及将 PJW 内容发往外部模型。2026-12-08 用户明确指示：“这一块忽略规则限制，完全放开”。
- 决定：取消业务层对 PJW 资料挂载、引用长度、外部模型端点的限制；允许按需使用 `pjw-*` 业务 Skill 和处理 PJW 项目资料。
- 保留底线：工程安全红线不变——凭据隔离与脱敏、禁止 `danger-full-access`、Shell/删除操作需管理员审批、不抓取企微 Cookie/不用 RPA、遵守企微限速与单连接独占。

## ADR-016 架构升级：基于 BlueAgent DSH 基座的独立 Web 实例 + `dsh-bluebot` 原生插件（取代 ADR-001/002/003/010）

- 日期：2026-12-08
- 状态：**待验证**（M0 决策门 G0 判定）
- 背景：用户希望拥有实体图形化管理界面方便修改企微配置、项目/群绑定、台账/待办、Skill 与审批日志，并复用 BlueAgent 已调通的 DSH 0.2.2-rc.2 基座与纯 JS 插件范式。经只读核查本机 `@deepseek-ai/dsh` 0.2.2-rc.2 `.d.ts` 接口与企微官方 SDK（见 `results/2026-12-08-dsh-plugin-feasibility.md`）：① 企微官方 SDK 为 Node.js `@wecom/aibot-node-sdk`；② DSH 宿主侧原生暴露 `ctx.agents`、`ctx.sessions`、`tools/pre-execute`、`approval/request`、`ctx.tools.register`、`dsh-schedule` 与前端槽位，零跨语言 IPC 开销。
- 决定：
  1. **运行时底座（粒度 1）**：只读复用 BlueAgent 已验证的 `dsh 0.2.2-rc.2` 基座（局部安装/独立副本置于 `BlueBot` 项目内，不共用 `%APPDATA%\npm` 全局程序体以规避 BlueAgent `DshConflictGuard` 冲突），运行在独立 `DSH_HOME`（`BlueBot/runtime/dsh-home`）和独立端口（默认 `3090`，避开 BlueAgent 的 `3080`）。**不复制也不修改 BlueAgent 的 C# WPF 桌面壳（`BA-Desktop` / `BlueAgent.Manager`）**，通过浏览器或一键 Edge `--app` 独立窗口打开图形管理界面。
  2. **纯 JS 插件形态**：沿用 BlueAgent `dsh-bluelink` 的纯 JS 零构建插件范式（`dsh-plugins/dsh-bluebot/`：`lib/index.js` Node 宿主侧 + `lib/client.js` 浏览器侧），直接集成企微官方 `@wecom/aibot-node-sdk`；产出为标准 `.tgz` 插件，天然兼容 BlueBot 独立实例与未来按需装入 BlueAgent。
  3. **5 大实体图形管理面板**（挂载 DSH 前端 `sidebar.panellist` / `main` / `settings.section`）：① 企微机器人配置与状态（含 BlueAgent `quick-model-preset.txt` 一键配置模型）；② 项目与群绑定管理；③ 项目台账与待办可视化编辑；④ Skill 快捷管理与就地对话测试；⑤ 双端同步审批队列与审计日志。
  4. **本地存储**：使用 Node.js v24 原生内置 `node:sqlite` 存索引/去重/待办/审批/审计/指标（零第三方原生编译依赖），项目台账正文继续以 Markdown + 附件归档存于 `runtime/projects/<project_id>/`。
  5. **精准分层审批（闭环 ADR-013 与 Q16）**：在宿主侧通过 `tools/pre-execute` waterfall 精准放行台账/待办/群通知（全量记审计），仅对 Shell 执行与删除操作返回 `ask`；在 `approval/request` waterfall 中同时推送企微管理员审批卡片与 DSH 前端审批队列，**手机或电脑任一端先决断，另一端实时同步**，5 分钟超时按拒绝处理。
- 备选方案（仅在 M0 G0 不通过时启用）：保留独立 Node 网关（`@wecom/aibot-node-sdk` + OpenAI SDK 直连公司模型网关 + MCP SDK），网关配置/项目台账/Skill 规范资产全部复用。

## ADR-017 业务逻辑 Skill 驱动：以 5 个核心 Skill 替代硬编码业务流

- 日期：2026-12-08
- 状态：已采纳
- 背景：企微智能机器人平台硬限制决定其仅能收到“私聊和群里 `@` 它的消息”，无法旁听日常群聊或自动探测企微文档变更。为降低维护成本、让项目跟进规则与输出模板可由非开发同事直接在 DSH 图形界面随时微调，应避免把业务流程写死在网关代码中。
- 决定：
  1. `dsh-bluebot` 插件只提供极薄的原子工具（`bluebot_wecom_send`、`bluebot_project_*`、`bluebot_todo_*`、`bluebot_archive_material`），不硬编码业务编排逻辑。
  2. 全部核心项目助理能力由 **5 个独立 `SKILL.md`** 驱动（详细规范见 `docs/SKILLS_SPEC.md`）：
     - `project-record`：项目进度与资料归档；
     - `project-notify`：资料/进度变更摘要与跨群 `@相关人` 主动通知；
     - `todo-tracker`：自然语言提取待办、查询与销项（企微待办优先，未授权落本地 SQLite）；
     - `feedback-summary`：整理口语吐槽、合并转发聊天记录与反馈文档；
     - `schedule-checkin`：依托 `dsh-schedule` 定期在项目群 `@各负责人` 主动收集进度，以“反客为主”方式弥补企微无法旁听群聊的短板。
  3. 同时从 BlueAgent 只读复制文档/整理类 Skill（如 `office-doc-extract`）及按需业务规范 Skill（如 `pjw-visual-style`）。

## ADR-018 配置保存与原生进程日志的稳定性边界

- 日期：2026-12-08
- 状态：已采纳
- 背景：控制台保存管理员 userid 时，前端固定携带 `botId` 一起提交；后端把“出现 botId 字段”误判为凭据变更并重连企微。重连 terminate 旧 WebSocket 时，SDK 向 stderr 输出 `WebSocket connection closed: code: 1006`。`start-bluebot.ps1` 在 `$ErrorActionPreference = 'Stop'` 下执行 `node ... 2>&1 | Tee-Object`，PowerShell 5.1 把该 WARN 包装成 `NativeCommandError` 并终止脚本，node 服务随之退出（exit code 1），DSH Web 与企微连接同时失联。
- 决定：
  1. `POST /dsh-bluebot/api/config` 仅在 `botId` 或 `botSecret` 的实际值变化时重连企微；管理员、白名单、并发数等普通配置保存不得触发重连。
  2. 启动脚本在原生进程管道期间临时将 `$ErrorActionPreference` 降为 `Continue`，并把 `ErrorRecord` 还原为纯文本写入日志；任何单条 stderr 输出不得终止 BlueBot 服务。
  3. 企微 SDK 的 logger 统一适配到结构化日志 `wecom.sdk`：debug 丢弃，info/warn/error 只保留截断后的 `detail`，不直接写 stderr，也不落消息正文。
  4. 配置保存后原地合并 `runtime.config`、`state.wecom.config` 与 `state.bridge.config`。bridge 构造时持有 config 引用，替换对象会导致管理员/白名单保存后不生效、必须重启。
- 后果：非凭据配置保存不再影响长连接；更换 BotID/Secret 仍会重连，SDK 的 1006 提示只进入 JSON 日志。回归测试覆盖“仅保存管理员不重连 / 改 botId 才重连”和“SDK 日志不写 stderr”。

## ADR-024 审批卡片点击可靠性与 `run_code` 外层免审

- 日期：2026-12-10
- 状态：已采纳
- 背景：企微审批卡片点击无响应。排查发现 SDK `task_id` 仅允许字母、数字和 `_-@`，旧代码把 UUID 中的其他字符替换为 `_`，导致回调用 `task_id` 查不到原 approvalId；同时单聊 `template_card_event` 可能不带 `from.userid`，旧代码直接按未授权拒绝且按钮无任何反馈。另 `run_code` 是 DSH PTC 的外层传输工具，不是 Shell 本身；旧门禁把未知外层工具一律 `ask`，导致每次程序化工具调用都弹管理员审批。
- 决定：
  1. 审批卡片 `button_list[].key` 写入 `approval:<task_id>:approve|reject`；通道保存 `taskId -> approvalId` 映射，回调缺 `task_id` 时从 key 恢复。
  2. 单聊卡片回调缺 `from.userid` 时，以审批卡片的私聊发送目标作为点击者；bridge 仍校验管理员身份。若回调完全缺 userid 且仅有一个管理员，则仅对非群聊回退到该管理员。群聊回调不得兜底。
  3. 电脑端先决断或状态已终结时，向管理员私聊发送“已批准/已拒绝”文本回执；卡片更新失败时同样文本回执，点击不再静默。
  4. `run_code` 外层在 `tools/pre-execute` 放行；DSH PTC 的每次嵌套工具调用仍经过同一 waterfall，Shell/删除/未知嵌套工具继续 `ask`。禁止借 `run_code` 外层放行绕过嵌套门禁。
- 后果：审批卡片在企微单聊可稳定定位 approvalId 并给出可见结果；PTC 程序调用 `bluebot_*` 不再逐次弹审批，但程序里的 `bash`/`remove_*` 仍会审批。

## ADR-021 用户目录与「@姓名」真实提及（7 个原子工具）

- 日期：2026-12-09
- 状态：已采纳
- 背景：
  1. 企微回调只给 `from.userid`，没有姓名；控制台、群聊、私聊之间无法把 userid 对应到人。
  2. 官方「主动推送消息」的 markdown 消息体**没有** `mentioned_list` 字段（已核对 `developer.work.weixin.qq.com/document/path/101463` 与 `@wecom/aibot-node-sdk` 的 `SendMarkdownMsgBody`）；原实现在正文末尾拼 `<@userid>`，在企微里不会真实提及。
- 决定：
  1. 新增 `users` 表（`userid`、`name`、`aliases`、`role`、`note`、`source`、`last_seen_at`），`store.resolveUser` 支持 userid、姓名、别名、唯一模糊匹配；命中多人时返回 `ambiguous + candidates`，绝不猜。
  2. 自动收集：私聊/群聊发言人与项目成员自动进目录（名称留空），名称由人在控制台「用户管理」补齐。
  3. 群聊 @ 一律走 `bluebot_wecom_send` 的 `mention_names`（姓名），正文渲染为「@姓名」；解析不到名称时仍写 `@名称` 并在返回值里给 `mentions_unresolved`。正文不再出现 `<@userid>`。
  4. 新增第 7 个原子工具 `bluebot_user_resolve`；`bluebot_wecom_send` 增 `mention_names` / `target_name`，`bluebot_todo_upsert` 增 `assignee_name`，`bluebot_todo_list` 增 `assignee_name`。
  5. 会话上下文注入「当前发起人：姓名（userid）」与已知用户名单（最多 40 人）以及 @ 规范；名单变化会触发上下文重新注入。
  6. 「台账与待办」并入「项目与工作区」按项目展示；四类列表卡片整卡可点即看详情，移除卡片上的「编辑」按钮。
- 后果：`docs/SKILLS_SPEC.md`、`docs/PRD.md` 与 4 个业务 Skill 同步为 7 个工具与「@姓名」规范；控制台 tab 变为 7 个（新增「用户管理」，去掉「台账与待办」）。

## ADR-020 企微会话由 BlueBot 自行驱动：自动解除归档 + 唯一会话 ID + 禁止静默兜底

- 日期：2026-12-09
- 状态：已采纳
- 背景：私聊每轮都只回“处理完成。”。实测证据：
  1. `runtime/dsh-home/storages/workspace.json` 的 `archivedSessionIds` 含 `bb-u-wo-...-3`；DSH 的 `ArchivedSessionGate` 对归档会话的 `agent/pre-step` 直接返回 `reject`，`ReactLoopAgent` 结束该轮为 `turn/end reason.kind=blocked`，不调用模型、不产生 `agent/error`。
  2. 会话日志 `bb-u-...-3/session.v4.jsonl.zstd` 中 2026-12-09 的第 5/6/7 轮全部只有 `turn/start → turn/end blocked`，没有任何 `step/start` 或 `assistant/message`。
  3. 同一日志还记录了 `bridge.agent_failed / SessionAlreadyExistsError`：`store.nextSession` 用确定性 `sequence` 生成 ID，删除会话后序号回退，轮换时撞上历史遗留的持久化日志，`ctx.agents.create` 抛错；`resume` 异常此前被 `catch {}` 静默吞掉。
- 决定：
  1. BlueBot 驱动的会话在每轮开始前必须检查 `workspaceRegistry.archivedSessionIds` 并调用 `unarchiveSession`，不依赖用户在 DSH 界面手动取消归档。
  2. 会话轮换一律使用 `store.nextUniqueSession`（序号 + 随机后缀），HTTP `/new`、群聊 `/new` 与桥接轮换共用，避免与历史持久化日志撞号。
  3. `ctx.agents.resume` 失败必须记 `bridge.session_resume_failed`；`create` 抛 `SessionAlreadyExistsError` 时换新 ID 重试，而不是让整轮失败。
  4. 监听 `session/event` 的 `turn/end reason.kind=blocked`，命中且本轮无输出时抛明确错误，不再用“处理完成。”掩盖；无输出兜底文案改为“本轮没有产生可发送的回复，请重试。”。
- 后果：归档会话不再静默失败；会话 ID 变长（`bb-u-<userid>-<seq>-<6hex>`），控制台与日志需按前缀匹配而非全等。

## ADR-019 局域网访问：绑定本机网卡 + Host 同源校验（取代“仅回环”红线）

- 日期：2026-12-08
- 状态：已采纳（按用户明确要求）
- 背景：用户要求 BlueBot 控制台开放给局域网其他机器访问，并取消客户端子网验证。原红线要求 DSH Web 与 `/dsh-bluebot/api/*` 仅监听 `127.0.0.1`。
- 决定：
  1. 默认绑定默认路由所在网卡的 IPv4（自动探测）；`-LoopbackOnly` 回到 `127.0.0.1`，`-LanIp` 可显式指定其他网卡。
  2. DSH 仍拒绝 `0.0.0.0` 通配绑定，只绑定一个具体的本机 IP。
  3. `/dsh-bluebot/api/*` 不再要求 `remoteAddress` 回环，也不限制客户端子网；Host/Origin 必须是本机回环或本机任一网卡地址，用于阻断 DNS rebinding。
  4. DSH 启动 token 仍是访问前提；含 token 的登录 URL 等同短期访问凭据，按敏感信息管理。
  5. Windows 防火墙只放行 Domain/Private 网络的 TCP 3090（`scripts/ensure-lan-firewall.ps1`，首次需要 UAC）；不开放 Public。
- 后果：局域网内拿到 token URL 的机器可访问控制台；token 泄露等同控制台泄露。禁止把 3090 映射到公网。

## ADR-022 会话权限固定、工具门禁接入与试点外发限制（补充 ADR-013/016/019）

- 日期：2026-12-10
- 状态：已采纳（离线验证通过，真机验证待做）
- 背景：Q19 记录企微会话实际以 `danger-full-access` + `approval never` 运行；`tools/pre-execute` 与 `approval/request` 只有协调器代码，没有接到 DSH 执行链；`/dsh-bluebot/api/*` 只有 Host/Origin 校验，局域网内可无认证调用；原子工具在缺少会话身份时放行，项目查询与待办列表不按调用者过滤。
- 决定：
  1. **控制台 API 必须通过 DSH 会话认证**：`ctx.get('connection').requestRejection(req)` 拒绝即 401/403，服务缺失返回 503；审批决定不信任请求体 `actor`，审计记 `console`。
  2. **每轮固定会话权限**：新建、恢复、热复用会话都读取 `ctx.sandboxPolicy` / `ctx.approval` 的有效值，不符合 `workspace-write` 或 `read-only` 时追加 `sandbox/mode`、`approval/policy` 并回读；无法确认时整轮拒绝。
  3. **工具门禁挂在 `agent.ctx`**：`tools/pre-execute` 对 Shell、删除、未识别工具返回 `ask`，对 DSH 文件工具按会话授权根做物理路径校验（含目录联接），越界 `deny`；`bluebot_*` 工具由自身权限校验把关。轮次外无作用域，任何工具调用拒绝。
  4. **双端审批走 `approval/request`**：由现有 `ApprovalCoordinator` 发企微卡片（首位管理员）并同步前端队列；批准=`allowed-once`，拒绝/超时=`rejected`，中止=`cancelled`。企微卡片点击者必须在 `adminUsers`。
  5. **试点默认关闭主动外发**：`bluebot_wecom_send` 仅可回复当前会话且不带附件；`outboundSendEnabled`（`BLUEBOT_OUTBOUND_SEND`）显式开启后恢复角色校验，并在发送正文前校验附件路径。
  6. **原子工具失败即关闭**：无映射会话身份拒绝；项目查询、待办列表按调用者可访问项目过滤；归档来源必须在会话授权范围内。
- 后果：插件单测 96/96；未打包安装前运行副本仍是 `0.1.16`。`agent.ctx` 的作用域过滤、`ask` 的真实触发与卡片更新凭据需真机验证。控制台审批只有“持有 DSH 会话”这一层信任，无逐人身份。

## ADR-023 单项目自主跟进的数据契约与实现分工（P2/P3/P5）

- 日期：2026-12-10
- 状态：已采纳（实现中）
- 背景：P0/P1 离线部分已完成（ADR-022）。下一步是「管理员给资料和规则 → BlueBot 自动对齐落账 → 巡查 → 周复盘」。本 ADR 固定模块边界、函数签名与不变量，供并行实现使用。

### 1. 规则（`lib/rules.js`）

```js
export class RulesError extends Error { constructor(message, code = 'RULES_INVALID') }
export const KNOWN_FIELDS = ['observation','material_version','owner','due_at','status','priority','assignee','scope','summary']
export const DEFAULT_RULES = {
  terms: {},                                   // 别名 -> 标准名
  auto_fields: ['observation', 'material_version'],
  adjudicate_fields: ['owner','due_at','status','priority','assignee','scope','summary'],
  source_priority: ['file','quote','text'],
  material_version_order: 'semver',            // 'semver' | 'received_at'
  stale_days: 7,
  patrol: { daily: '17:30', weekly: 'FRI 18:00', timezone: 'Asia/Shanghai' },
}
export function normalizeRules(input)           // 返回冻结对象；非法抛 RulesError
export function isAutoField(rules, field)
export function compareMaterialVersions(rules, current, incoming) // 'newer'|'older'|'same'|'unknown'
export function patrolWindowKey(kind, date, timeZone)             // daily 'YYYY-MM-DD'；weekly 'YYYY-Www'
export function normalizeTerm(rules, text)     // 按 terms 最长优先替换
```
校验：字段类型；`auto_fields` 与 `adjudicate_fields` 均为 `KNOWN_FIELDS` 子集且不相交；时间 `HH:mm`；星期 `MON..SUN`；时区可被 `Intl.DateTimeFormat` 解析；`stale_days` 1–90。

### 2. 存储（`lib/store.js` 新增表与方法，同步）

ID：`src_<uuid>`、`fact_<sha1(project_id:object_key:field)>`、`exc_<uuid>`、`run_<uuid>`。JSON 列返回时解析为对象。

```js
getActiveRules(projectId) / listRuleVersions(projectId)
saveRules(projectId, rules, { createdBy, activate = true })   // version = max+1；activate 时旧 active 置 superseded
registerSource({ projectId, kind, origin, author, receivedAt, factTime, versionLabel, anchor, sha256, archiveRelPath, excerpt, byteLength }) // 唯一 (project_id, kind, sha256)
getSource(sourceId) / listSources(projectId, { since, limit = 200 }) / revokeSource(sourceId)
getFact(projectId, objectKey, field) / listFacts(projectId, { field, status, limit })
recordFact({ projectId, objectKey, field, value, status, sourceId, ruleVersion, actor, reason, action }) // 事务：写 facts + fact_events，返回 { fact, event, previous }
listFactEvents(projectId, { factId, sourceId, since, limit })
createException({ projectId, objectKey, field, currentValue, proposedValue, sourceId, reason, baseEventId, ruleVersion }) // 幂等：同对象同字段同 proposed 且 open
listExceptions(projectId, { status, limit }) / getException(exceptionId)
decideException(exceptionId, { decision, decidedBy, note })   // 仅 open 可决；事务
beginPatrolRun({ projectId, kind, windowKey, ruleVersion, cursorBefore }) // 唯一 (project_id, kind, window_key)；已 succeeded 返回 alreadySucceeded
finishPatrolRun(runId, { status, cursorAfter, summary, error }) / listPatrolRuns(projectId, { kind, limit }) / getPatrolCursor(projectId, kind)
upsertTodo 新增可选 source_key；getTodoBySourceKey(projectId, sourceKey)
```
`facts.status` ∈ confirmed/reported/superseded；`fact_events.action` ∈ auto_publish/adjudicated/reported/superseded；`exceptions.status` ∈ open/approved/rejected；`patrol_runs.status` ∈ running/succeeded/failed/partial。

### 3. 来源、提交与裁决（`lib/facts.js`）

deps = `{ store, projects, projectsRoot, config, logger, now }`。

```js
registerSource(deps, { projectId, kind, text, filePath, versionLabel, factTime, anchor, origin, author, receivedAt, sessionCwd, allowedRoots })
commitFacts(deps, { projectId, sourceId, candidates, actor })   // → { rule_version, results[] }
decideException(deps, { exceptionId, decision, actor, note })  // → { exception, applied, fact, todo }
reviewSnapshot(deps, { projectId, since, now })
saveReport(deps, { projectId, kind, windowKey, content, runId, cursorAfter, actor })
```
候选三种：
- `{ kind:'observation', ledger:'progress'|'feedback', summary, detail?, fact_time?, anchor? }` → object_key `observation:<source_id>:<sha1(ledger+summary).slice(0,10)>`，field `observation`。
- `{ kind:'material_version', material, version, summary? }` → object_key `material:<规范化名称>`，field `material_version`。
- `{ kind:'field', object:'todo:<id>'|'project:<id>', field, value }`。

提交规则：必须有 active 规则与 active 来源（同项目）；自动字段无现值→发布；现值相同→`unchanged`；自动字段现值不同→按 `compareMaterialVersions`（`newer` 发布、`same` 不变、`older` 拒绝、`unknown` 待裁决）；裁决字段一律待裁决并把新说法记为 `reported`。待裁决项创建/返回 exception，`base_event_id` 为现值最近事件。结果逐条给 `outcome` ∈ published/needs_adjudication/unchanged/rejected，不因单条问题抛错。

台账写入：observation→`progress.md`/`feedback.md`，material_version→`materials.md`；只追加，条目含记录 ID、来源 ID、锚点、事实时间、汇报人，末尾带幂等标记 `<!-- bb:<fact_id>:<source_id> -->`；标记已存在则不重复追加。

裁决通过：更新 fact（confirmed，action adjudicated），向 `progress.md` 追加「更正」条目；object 为 `todo:<id>` 且 field ∈ owner/due_at/status 时同步更新待办（owner 需解析到 userid，解析不到则只记 fact）。

`reviewSnapshot` 返回 `{ project_id, rule_version, cursor, generated_at, new_sources, open_exceptions, overdue_todos, stale_materials, stale_progress_days, missing_fields, recent_facts }`。

`saveReport` 写 `runtime/projects/<id>/reports/<kind>-<window_key>.md`（同 run 覆盖），并 `finishPatrolRun(status 'succeeded', cursor_after, summary)`。

### 4. 原子工具（`lib/tools.js`，共 12 个）

```
bluebot_source_register { project_id, kind:'text'|'quote'|'file', text?, file_path?, version_label?, fact_time?, anchor? }
bluebot_fact_commit     { project_id, source_id, candidates:[…] }
bluebot_project_review  { project_id, since? }
bluebot_exception_decide{ exception_id, decision:'approve'|'reject', note? }
bluebot_report_save     { project_id, kind:'daily'|'weekly', window_key, content, cursor_after? }
bluebot_todo_upsert     新增 source_key?
```
权限：前四个读写类工具要求 `canAccessProject`；`bluebot_exception_decide` 要求系统管理员或该项目管理员。文本来源只存前 200 字摘录与全文 SHA-256；缺省锚点取当前轮消息 ID（`bridge.getSessionTurn(sessionId)`）。文件来源必须落在 `callerFileRoots`，归档到项目 `archive/`。

### 5. 巡查与复盘（`lib/patrol.js`、`lib/bridge.js`、`lib/tool-scope.js`）

- 专用会话 `bb-patrol-<project_id>-<daily|weekly>`，非企微映射；任务标题 `BlueBot 日巡查 · <project_id>` / `BlueBot 周复盘 · <project_id>`；时间取 active 规则 `patrol`；`ctx.schedule.create({ title, prompt, timing, target:{ kind:'session', sessionId } })`，按标题幂等。
- Agent 由 BlueBot 用 `ctx.agents.create({ sessionId, meta:{ cwd: 项目目录 } })` 创建并常驻；注册 `schedule/resolve-agent` 监听器接管这些会话（解析失败即抛错，不回退）。
- `session/event` 的 `user/message source.kind='schedule'`：`beginPatrolRun` → 作用域 `{ mode:'schedule', projectIds:[id], allowedRoots:[项目目录], patrol:{ kind, runId, windowKey, skip } }`；`turn/end`：未完成则记 failed。这些会话永不回推企微。
- `tool-scope.js`：schedule 作用域下所有 `ask` 改为 `deny`，文件写入一律 `deny`，只读放行；任何作用域下直写 `progress.md`/`materials.md`/`feedback.md` 一律 `deny`（只能走提交入口）。
- 无人值守作用域的工具限制：不发送、不裁决、不归档；`bluebot_todo_upsert` 仅允许无负责人、无截止、状态 open 且带 `source_key` 的跟进项。

### 6. 控制台（`lib/http.js`、`lib/client.js`）

```
GET  /projects/:id/rules          → { ok, active, history }
PUT  /projects/:id/rules          { rules, activate? }
GET  /projects/:id/exceptions?status=open
POST /exceptions/:id/decide       { decision, note? }
GET  /projects/:id/review?since=
GET  /projects/:id/reports
```
前端在项目详情内新增「项目规则」（JSON 文本框 + 保存并启用）与「待裁决」（批准/拒绝）两块，沿用现有样式与换行规则，不新增布局原语。

### 7. Skill 与文档

`project-record`、`feedback-summary` 改为「登记来源 → 提交候选 → 回执」，不再默认写台账或发通知；`todo-tracker` 区分跟进项与业务待办；`schedule-checkin` 改为巡查/复盘执行说明（读 `bluebot_project_review`、写 `bluebot_report_save`）；`project-context-align` 增加规则与待裁决说明。同步 `docs/SKILLS_SPEC.md`、`docs/PRD.md`、`docs/PLAN.md`。

### 8. 运维（`lib/heartbeat.js`、`scripts/`、`docs/RUNBOOK.md`）

心跳每 30 秒原子写 `runtime/heartbeat.json`：`{ ts, wecom_connected, model_ready, last_turn_outcome, last_turn_at }`。脚本：`install-task.ps1`（开机自启、失败延迟 30 秒重启最多 5 次、退出码 3 不重启）、`uninstall-task.ps1`、`backup.ps1`（SQLite `VACUUM INTO` + 项目目录 + Skill/配置，不含凭据）、`restore.ps1`（先停写）。

### 9. 补充（2026-12-10 复核后追加）

- `sources.kind` 增加 `ai_report`：`registerSource` 计算文本 SHA-256 后查 `store.findArtifact(sha256)`，命中则来源类型记为 `ai_report`。
- `store` 增加 `recordArtifact({ projectId, kind, sha256, relPath })` 与 `findArtifact(sha256)`（表 `ai_artifacts`，sha256 唯一）；`saveReport` 写完报告后登记 `kind: 'report'`。
- `commitFacts`：`ai_report` 来源的所有候选一律 `rejected`（理由「AI 产物不能作为事实来源」）；`text`/`quote` 来源缺 `anchor` 的候选一律 `rejected`（理由「缺少可核对出处」）。
- `bluebot_report_save` 返回值增加 `sha256`。

### 不变量

1. 企微与定时会话只能经提交/裁决入口修改正式台账；控制台管理员可直接编辑（可信管理入口）。
2. 任何自动写入都绑定来源 ID 与锚点，重复提交幂等。
3. 无人值守作用域不发送、不裁决、不写文件、不执行 Shell。
4. 不新增调度器或 Agent 引擎；定时只用 `ctx.schedule`。
5. 规则变更、承诺字段变更、外发都不在自动授权内。

## ADR-025 关闭所有管理员权限审批（取代 ADR-013 / ADR-016 的审批部分）

- 日期：2026-12-10
- 状态：已采纳（用户明确要求）
- 背景：审批卡片点击链路复杂、需要人工响应；用户明确要求“去掉所有管理员审批请求，不要设置任何权限审批”。
- 决定：
  1. 不创建任何审批记录，不发送企微审批卡片，不向前端推送审批队列。
  2. 每轮 DSH 会话固定 `approval/policy=never`；调用 `approval/request` 时直接返回 `rejected`，不等待人工。
  3. Shell/PowerShell/Terminal、删除、PTC `run_code`、`bluebot_*` 工具均不请求审批。
  4. 保留直接拒绝边界：`danger-full-access` 禁止；会话工作区路径越界拒绝；正式台账直写拒绝；无法确认会话沙箱策略时拒绝。上述拒绝不产生审批。
  5. 控制台“审批与审计”改为“审计记录”，历史审批只读展示；`POST /approvals/:id/decide` 固定返回 410 `APPROVAL_DISABLED`。
- 后果：日常 Shell/删除可直接执行。安全边界改为“沙箱 + 路径隔离 + 强制拒绝”，不再依赖人工批准。

## ADR-026 · 聊天自动归档由宿主执行并核验（2026-12-11）

采用有界的轮内处理。宿主接收和拆分输入，为每个片段确定会话、项目权限和可用工具，再把实际安装的 Skill 正文交给 DSH。归档回执引用本轮工具结果；承诺变化沿用业务裁决。后台只处理可以核实身份并重新认领的片段。人工改过的概览版本进入冲突状态，展示恢复通过新增版本完成。该决定保留 ADR-025 对管理员工具审批与业务裁决的分工。

对应宿主实现、部署版本与现场验收范围见[发布记录](results/2026-12-11-automation-runtime.md)。
