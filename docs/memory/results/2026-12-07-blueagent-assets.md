# BlueAgent 能力资产核查：2026-12-07

对应问题：用户问能否"复制一份现有 BlueAgent"复用其插件、Wiki 连接和工作流平台 MCP。
方法：只读。没有读取任何凭据、令牌、MCP 地址的值；没有读取 `~\.dsh\.credentials.yaml` 和 `~\.codex\config.toml` 的取值，只列了段名。
结论一句话：BlueAgent 里能复用的是"文件形态的资产"（Skill、插件 tgz、规则）；MCP 连接没有现成的静态清单可复制，且 BlueWork 的授权是个人账号级、本机绑定的。

## 1. DSH web profile 挂载的 13 个 bundle

来源：`C:\Users\helinming\.dsh\profiles\web\package.json` 的 `dsh.profile.bundles`。

| bundle | 性质（推断，依据包名） | 无界面服务是否需要 |
|---|---|---|
| `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` | 官方基础层与 Web 应用 | base 已包含在 `sdk` profile，web-app 不需要 |
| `dsh-better-sidebar` | 界面 | 否 |
| `@changfenhuang/dsh-genui` | 界面 | 否 |
| `dsh-univer-office` | Office 编辑界面 | 否（文档处理另有官方 Office 运行时） |
| `dsh-builtin-browser` | 内置浏览器 | 否 |
| `dsh-skill-mcp-panel` | 技能与 MCP 管理界面 | 否 |
| `@liustack/modsearch` | 第三方，用途未核实 | 待查 |
| `@michengai/dsh-agency-agents`、`@michengai/dsh-archive-manager`、`@michengai/dsh-automation` | 第三方，用途未核实 | 待查 |
| `dsh-chat-import` | 对话导入 | 否 |
| `dsh-bluelink` | 自研：连接、技能同步、PJW 守卫、`bluelink_local_*` 工具 | **候选** |
| `dsh-blueaigc` | 自研：AI-ART 图片、视频、语音、音乐 | 当前场景不需要 |

另有自研但不在 web profile 的：`dsh-model-adjust`、`dsh-anyfile`；`dsh-pjw-repository`、`dsh-quick-skill` 已标记 legacy。源码和 tgz 在 `E:\AI\Coding\Projects\BlueAgent\BlueAgent-Desktop\dsh-plugins\`。

## 2. `~\.dsh\skills`（10 个 Skill 目录）

`wiki-library`、`pjw-shot-storytelling`、`pjw-visual-style`、`office-doc-extract`、`memory-consolidate`、`adu-motion-video`、`codex-cli-calling`、`grok-cli-calling`、`hermes-cli-calling`、`kimi-cli-calling`。

- Skill 是 `SKILL.md` 加支持文件的目录，可复制。
- `wiki-library` 的 `SKILL.md` 约 25KB，含项目规格、生成规则和 Wiki MCP 的使用流程，与"跟进项目进度"相关的是其读取和搜索部分。
- 四个 `*-cli-calling` 是调用别的 Agent CLI 的技能，与 BlueBot 无关。

## 3. MCP 连接在哪里

| 位置 | 发现 |
|---|---|
| `~\.dsh\bluelink-config.json` | `connections` 为空数组。有 2 个 `links`（PJW 资料库、1999 资料库），是侧栏网页入口，不是 MCP |
| `~\.dsh\profiles\web\cordis.patch.yml` | 没有 `dsh-mcp-client` 行，没有受管 MCP 块 |
| `~\.codex\config.toml` | 有 6 个 MCP 服务段：语雀、node_repl、一个 PJW Wiki 的 MCP、`bluework`、`ai_art_video`、`ai_art_tts`。这是 Codex 的配置，不是 DSH 的 |
| `dsh-bluelink` 1.2.0 运行时 | BlueWork、BlueBoard、BlueAYON 的本机 MCP 由插件在运行时自动发现并注册，不落静态配置（该插件 README"Windows 本机应用 MCP"一节） |

结论：DSH 侧没有一份"MCP 连接清单"可以复制。BlueBot 需要重新声明每个要用的 MCP。

## 4. BlueWork MCP 的授权边界

来源：`BlueAgent-Desktop\docs\04-bluework-external-agent-mcp-integration.md`。

- 地址只允许桌面 Hub 生成的 `http://127.0.0.1:<端口>/mcp`，默认 4730，被占用时顺延到 4749。
- 授权令牌是**账户级** Bearer，由管理员在 BlueWork 里为该账户开通 MCP，用户在 BlueWork 设置里复制配置导入。令牌用当前 Windows 用户的 DPAPI 保存。
- 文档明确：不得从 BlueWork 安装数据、浏览器存储、记住的登录、其他 Agent 配置里提取密钥。
- 含义：直接复制 BlueAgent 的配置，会让所有通过企微使用 BlueBot 的人以你本人的 BlueWork 账号身份操作；BlueWork 的 Hub 绑定回环地址，BlueBot 必须与 BlueWork 桌面端在同一台机器上，或另有服务端地址。

## 5. `dsh-bluelink` 宿主端对无界面场景的适配性

来源：`dsh-plugins\dsh-bluelink\lib\index.js`、`package.json`。

- `inject = ["tools", "systemPrompt", "loader"]`：工具注册、系统提示词、MCP 加载这三项在 `sdk` profile 里应该可用（推断）。
- HTTP 路由部分放在 `ctx.inject(["webServer"], ...)` 里（`index.js:253`）。`sdk` profile 没有 `webServer`，这一段不会执行，行为未验证。
- 它注册了 5 个 `bluelink_local_*` 只读工具、PJW 保护规则（`systemPrompt.context`）和 `ctx.tools.guard` 硬拦截。
- 能否在 `sdk` profile 里装载和运行，**未验证**，列入 M0 S0-6。

## 6. PJW 数据保护规则（BlueAgent AGENTS.md §10，13 条）

适用范围：PJW 资料库和 Wiki 数据（`pjw_repository_*`、`mcp__wiki-*` 工具和 PJW 文档内容）。与"跟进项目进度并通知"直接相关的条款：

| 条款 | 内容摘要 | 对 BlueBot 的影响 |
|---|---|---|
| 1 | 只检索与当前明确问题直接相关的最小范围 | 定时全量扫描不符合 |
| 4 | 禁止二次分发，引用不超过 200 字且附来源 id | 通知里不能贴正文 |
| 5 | 禁止用 outline/changes 分页拼接全量清单 | 用 `changes` 轮询资料更新有冲突风险 |
| 7 | 不得把 PJW 内容发送到外部模型或服务 | DeepSeek 是外部 API，需要用户界定 |
| 9 | 首次访问时告知用户"资料库访问受审计" | 机器人首次回答要带提示 |
| 10 | 持有数据管理员书面授权（工单号）时可例外 | 跟进场景可能需要申请 |
| 13 | 不展示 PJW 相关 MCP 的连接信息 | 机器人回答里不得出现地址、服务名 |

规则原文由 `dsh-pjw-repository`（legacy）和 `dsh-bluelink` 的 `PJW_SECURITY_RULES` 无条件注入并配合硬拦截。完整方案文档 `docs/PJW数据安全防护方案-v1-20261022.md` 我没有找到（BlueAgent `docs/` 下没有该文件名），**未读**。
