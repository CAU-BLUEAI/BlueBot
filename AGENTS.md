# AGENTS.md：BlueBot 开发代理指南

本文件写给在本仓库里写代码的 AI 开发代理（和人）。需求以 `docs/PRD.md`（v0.5）为准，Skill 规范以 `docs/SKILLS_SPEC.md` 为准，任务以 `docs/PLAN.md`（v0.5）为准。本文件只放"怎么做"和"不许做"。

## 1. 项目一句话

BlueBot 是常驻企业微信的 AI 项目助理数字员工，同时提供基于 DSH 前端的本地实体图形化管理控制台。架构是**"独立 DSH Web 实例（复用 BlueAgent `dsh 0.2.2-rc.2` 基座）+ 自研纯 JS `dsh-bluebot` 插件 + 5 个核心业务 Skill"**：插件只写企微通道（官方 `@wecom/aibot-node-sdk`）、进程内桥接、12 个极薄原子工具与 5 大前端管理面板，全部项目跟进/通知/待办/反馈/定时巡查逻辑写在 `SKILL.md` 中。

当前插件为 **0.2.0**。开发、隔离实测与现场试点的边界见 [本轮记录](docs/memory/results/2026-12-11-automation-runtime.md)。

## 2. 开工先读什么

按顺序读，读完再动手：

1. `docs/memory/context.md`：背景和当前状态。
2. `docs/memory/steps_and_results.md` 最上面 3 条（最新在最上）：上次做到哪。
3. `docs/PLAN.md` 中当前里程碑的任务表。
4. `docs/PRD.md` 中对应任务的 F 编号，以及 `docs/SKILLS_SPEC.md`。
5. `docs/memory/decisions.md`：不要推翻已有决策。要改先写新 ADR，再改代码。
6. `docs/memory/open-questions.md`：确认要做的事没有被未决问题阻塞。

## 3. 技术栈

| 项 | 选择 |
|---|---|
| 运行时 | Node.js v24（本机 `v24.19.0`），Windows x64，PowerShell 5.1 |
| 引擎与前端基座 | 复用 BlueAgent 同版 `@deepseek-ai/dsh` 0.2.2-rc.2（项目内独立副本 + 独立 `DSH_HOME` + 独立端口 `3090`，不克隆 C# WPF 壳） |
| 企微通道 | 企业微信官方 Node.js SDK `@wecom/aibot-node-sdk` |
| 插件形态 | 纯 JS 零构建 DSH 插件（`dsh-plugins/dsh-bluebot/`：`lib/index.js` 宿主 + `lib/client.js` 浏览器纯 ASCII，沿用 BlueAgent `dsh-bluelink` 范式） |
| 业务逻辑 | 5 个核心 `SKILL.md`（`profile/skills/`，热刷新）+ 6 个极薄原子工具 |
| 存储 | Node v24 原生内置 `node:sqlite`（索引/去重/项目/待办/审批/审计/指标）+ `runtime/projects/`（Markdown 台账与附件归档） |
| 配置与图形界面 | DSH 前端 5 大管理面板（含企微凭据与移植自 BlueAgent 的 `quick-model-preset.txt` 一键配置模型）；浏览器或 Edge `--app` 独立窗口访问 |
| 测试 | Node 原生 `node:test`（零额外测试框架依赖） |

## 4. 目录与常用命令

目录结构见 `docs/PLAN.md` §3。命令在 M0 创建工程骨架后生效：

```powershell
# 启动 BlueBot 独立 DSH Web 实例（独立 DSH_HOME、端口 3090）
.\scripts\start-bluebot.ps1

# 以独立桌面窗口（Edge --app）打开 BlueBot 图形管理界面
.\scripts\open-ui.ps1

# 运行插件单元测试
cd dsh-plugins\dsh-bluebot; npm test

# 打包并安装插件到独立 DSH_HOME（不碰 ~/.dsh）
cd dsh-plugins\dsh-bluebot; npm pack --pack-destination ..
```

PowerShell 5.1 不支持 `&&`，用 `;` 分隔命令。

## 5. 硬性红线

违反任何一条都要回滚。

1. **不自研引擎能力。** 不写 Agent 循环、工具协议、MCP 客户端、会话存储、上下文压缩、定时器。这些全部复用 DSH 原生能力；业务逻辑优先写进 `SKILL.md`，不硬编码大段业务流程。
2. **不读写 `~/.dsh`，不修改 BlueAgent 工程。** BlueBot 严格使用独立 `DSH_HOME`（`E:\AI\Coding\Projects\BlueBot\runtime\dsh-home`）、独立端口（默认 `3090`）和独立程序体副本，绝不修改 `E:\AI\Coding\Projects\BlueAgent` 下任何文件，也不克隆 C# WPF 壳。
3. **禁止 `danger-full-access`。** 配置校验与前端设置页均强制拒绝。
4. **不设置任何管理员权限审批（ADR-025）。** 不创建审批记录、不发送审批卡片、不进入前端审批队列，DSH 会话审批策略固定 `approval/policy=never`。Shell、删除、PTC `run_code` 与 `bluebot_*` 工具均不请求审批；`danger-full-access` 仍禁止。会话工作区路径越界、正式台账直写和无法确认会话沙箱策略时直接拒绝（不弹审批）。
5. **密钥只在 `.gitignore` 排除的凭据文件中。** 企微凭据在 `.env`（或 `runtime/dsh-home` 隔离凭据文件），模型 API Key 在 `runtime/dsh-home/.credentials.yaml` 的 `refs`；绝不写进代码、预设文件、patch、前端回显接口、测试、文档、日志、提交信息、截图。不要把 `.env` 或 `.credentials.yaml` 的内容贴进对话。
6. **一个 BotID 只能有一个长连接。** 开发和测试时先确认没有别的进程在连。收到 `disconnected_event` 时不自动重连，记 ERROR 并在前端告警。
7. **遵守企微限速。** 每会话 30 条/分钟、1000 条/小时。所有发送都经过 `ratelimit.js`。测试时每会话保持在 10 条/分钟以下。
8. **不抓取企微文档，不读取 Cookie，不用 RPA。** 企微待办/文档等办公能力只走官方授权的 MCP/`wecom-cli`（PRD F8）。
9. **【已按 ADR-015 取消】** 原 PJW 资料目录与外部模型限制已由用户 2026-12-08 明确决定完全放开（仍必须严格遵守其余全部红线）。
10. **局域网访问显式开启 & 不记录消息正文全文。** 默认绑定默认路由所在网卡 IPv4 供局域网访问（`-LoopbackOnly` 可回到 `127.0.0.1`，`-LanIp` 可指定网卡）；DSH 仍拒绝 `0.0.0.0` 通配绑定。DSH Web 与 `/dsh-bluebot/api/*` 接受本机回环或本机网卡地址作为 Host/Origin，不限制客户端子网，但拒绝其他 Host；禁止把 3090 映射到公网。日志默认只记消息长度和前 20 个字符。

## 6. 编码约定（沿用 BlueAgent 纯 JS 插件规范）

- 纯 JS（ESM `type: module`，零构建步骤）：源码即产物。浏览器半区 `lib/client.js` 必须**纯 ASCII、无 BOM**，通过 `window.__ModuleLoader__.load({ id, factory })` 自注册；所有用到的 Cordis 服务必须显式写进 `inject`。
- 不引入第三方 Web 框架、React 构建链或 C++ 原生编译包（SQLite 用 `node:sqlite`，测试用 `node:test`，HTTP 请求用内置 `fetch`）。
- 企微通道（`lib/wecom.js`）和 DSH 会话桥接（`lib/bridge.js`）保持清晰边界，单元测试用 `FakeWeComChannel` 和 `FakeAgentHost` 离线跑通。
- 日志用 JSON 行，字段名固定：`ts`、`level`、`trace_id`、`event`、`session_key`、`dur_ms`。
- 错误消息给用户看的用中文，简短，不暴露本机路径和堆栈。

## 7. 变更纪律

- 只做当前任务。想到别的功能，写进 `open-questions.md`，不要顺手实现。
- 每个任务一次提交，提交信息以任务编号开头，如 `T1.2 SQLite存储`。
- 改了行为就同步改 PRD、SKILLS_SPEC 或 PLAN 里对应的编号，不要让文档和代码分叉。
- 升级 `@wecom/aibot-node-sdk` 或 `@deepseek-ai/dsh` 前，先跑评测集并保存对比结果。

## 8. memory 协议

`docs/memory/` 是项目的外部记忆，新会话靠它接续。每完成一个任务，按下表更新：

| 发生了什么 | 写到哪里 |
|---|---|
| 完成或中断一个任务 | `steps_and_results.md`，追加一条：日期、任务编号、做了什么、结果、下一步 |
| 做出或改变一个技术决策 | `decisions.md`，新增 ADR；被取代的 ADR 标记"已取代"，不删除 |
| 出现需要用户回答的问题，或发现未验证的假设 | `open-questions.md` |
| 得到实测数据、抓包、对比结果 | `results/<日期或任务编号>-<主题>.md` |
| 项目状态发生阶段性变化 | 更新 `context.md` 的"当前状态" |

写作规则：只写事实、数字和路径；不确定的标"（推断）"；不写密钥；不写形容词式评价。

## 9. 外部与只读参考资料

- 企微长连接官方文档：https://developer.work.weixin.qq.com/document/path/101463
- 企微官方 Node.js SDK：`@wecom/aibot-node-sdk`（npm）
- DeepSeek Harness 仓库：https://github.com/deepseek-ai/deepseek-harness
- BlueAgent 工程（只读参考，严禁修改）：
  - `E:\AI\Coding\Projects\BlueAgent\BlueAgent-Desktop\AGENTS.md`（§4C 自研纯 JS 插件规范、§6 技术坑清单）
  - `E:\AI\Coding\Projects\BlueAgent\BlueAgent-Desktop\docs\BA-Desktop_一键快速配置工程实现_v1_20261114.md`（快速配置移植规范）
  - `E:\AI\Coding\Projects\BlueAgent\BlueAgent-Desktop\dsh-plugins\dsh-bluelink\`（纯 JS 插件与前端槽位参考）
- 本项目核查记录：`docs/memory/results/2026-12-08-dsh-plugin-feasibility.md`、`docs/memory/results/2026-12-07-research-findings.md`
