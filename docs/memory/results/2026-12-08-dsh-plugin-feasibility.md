# 技术可行性核查：DSH 前端 + `dsh-bluebot` 插件架构（2026-12-08）

- 对应讨论：用户提出改由 **独立 DSH Web 实例 + 自研 `dsh-bluebot` 插件（含图形界面）+ 5 个业务 Skill** 实现 BlueBot。
- 核查方法：只读查阅本机 `%APPDATA%\npm\node_modules\@deepseek-ai\dsh` 0.2.2-rc.2 内部 `.d.ts` 接口定义、BlueAgent `AGENTS.md` §4C/§6，以及网络核实企微官方 Node SDK。未修改任何代码，未读取 `~/.dsh` 与 `.env`。
- **一句话结论**：**高度可行，且综合复杂度与体验明显优于“Python 网关 + 独立 DSH SDK 子进程”方案**；仅需在 M0 重点验证“与同机 BlueAgent 进程共存不触发冲突门”及“`dsh-bluebot` 创建的会话在 Web 侧栏的展示与流式事件订阅”。

---

## 1. 企微官方通道 SDK（Node.js）

- 企业微信官方提供的智能机器人长连接 SDK 为 **`@wecom/aibot-node-sdk`**（npm 官方包），并非 Python。
- 能力核实：
  - 内置 `wss://openws.work.weixin.qq.com` 长连接、`botId + secret` 认证、自动心跳与指数退避重连；
  - 支持 `replyStream` 流式回复、`replyWelcome` 欢迎语、模板卡片与 `template_card_event` 回调、AES-256-CBC 文件下载解密与分片上传、主动消息发送。
- 意义：插件宿主侧本身是 Node.js，直接集成官方 `@wecom/aibot-node-sdk`，彻底消除 Python `asyncio` ↔ 同步 SDK 线程池 ↔ Node `dsh` 子进程的跨语言/跨进程桥接开销。

## 2. 本机 `@deepseek-ai/dsh` 0.2.2-rc.2 宿主侧核心 API 核查

以下接口均从本机官方包 `.d.ts` 实证存在：

| 能力 | 官方包与接口 | 对 `dsh-bluebot` 的意义 |
|---|---|---|
| 会话与 Agent 生命周期 | `dsh-agent`：`ctx.agents.create({ sessionId, meta: { cwd }, setup })`、`ctx.agents.resume({ resumeSessionId })`、`agent.inbox.append('next-turn', msg)`、`agent.cancel()` | 直接在进程内为每个企微群/私聊驱动一等 DSH 会话，支持恢复与 `/stop` 取消，且**可在 DSH Web 前端直接查看企微会话全过程** |
| 流式输出与事件 | `dsh-session`（`session/event`）、`dsh-agent`（`AssistantStreamFrame`: `start` / `chunk` / `end`） | 进程内零 IPC 延迟拿到流式增量与工具调用状态，直接节流刷给企微 `replyStream` |
| 分层审批精确拦截（解决 Q16） | `dsh-tools`：`tools/pre-execute` waterfall 事件，返回 `allow \| deny \| cancel \| ask` | **精确落位 ADR-013**：Shell 执行（`bash`/`pwsh`/`terminal`）与删除操作返回 `ask`，项目台账读写/发群通知/记待办直接记审计并返回 `allow` |
| 双端同步审批（企微卡片 + DSH 面板） | `dsh-user-approval`：`approval/request` waterfall 事件，返回 `'allowed-once' \| 'rejected' \| 'cancelled' \| 'unavailable'` | 同一笔审批可同时发企微管理员卡片并呈现在 DSH 前端审批队列，**手机或电脑哪端先点，另一端立刻同步更新**；5 分钟超时自动返回 `'rejected'` |
| 业务 Skill 薄工具注册 | `dsh-tools`：`ctx.tools.register(definition)` | 插件只需注册极薄的企微发消息、项目/成员查询、待办读写等工具，全部业务逻辑下沉到 5 个 `SKILL.md` |
| 定时点名与主动推送 | `dsh-schedule` + `dsh-client-ui-schedule` | 原生复用定时引擎与图形化定时任务面板，支撑 `schedule-checkin` 定时点名收进度 |
| 实体图形化管理界面 | Cordis 前端槽位（`sidebar.panellist`、`main`、`settings.section`）+ `ctx.inject(['webServer'])` 回环 `/dsh-bluebot/api/*` | 100% 沿用 BlueAgent `dsh-bluelink` 已验证的纯 JS（零构建）插件开发范式，原生集成企微配置、模型快速配置、项目/群绑定、台账/待办可视化、Skill 编辑与调试、审批与审计日志 |

## 3. 发现的 2 项关键风险与规避方案

1. **与同机 BlueAgent 桌面端的进程冲突风险（重要发现）**：
   - 据 `BlueAgent-Desktop/AGENTS.md` 第 19、21 条，BlueAgent 启动时内置 `DshConflictGuard`，会检测本机运行中的外部 `dsh` 进程（尤其是指向 `%APPDATA%\npm\node_modules\@deepseek-ai\dsh` 的进程），且安装器 `preflight` 可能按命令行清理 `dsh` node 进程。
   - **规避方案**：BlueBot 使用独立的 `DSH_HOME`（`E:\AI\Coding\Projects\BlueBot\runtime\dsh-home`）、独立端口（默认 `3090`，避开 BlueAgent 的 `3080`），并优先在 `BlueBot` 项目目录内通过独立 `node_modules` 局部安装锁版本的 `@deepseek-ai/dsh`（避免共用 `%APPDATA%\npm` 全局程序体）。M0 S0-1 必须实测：同时运行 BlueBot 与启停 BlueAgent，确认互不误杀、互不冲突。
2. **宿主侧流式事件订阅与 Web 侧栏可见性细节**：
   - 具体事件监听名（如 `agent/stream` 或 `dsh-api-session-controller` 的会话归属/workspace 注册机制）需在 M0 S0-2/S0-3 用最小插件实测确认，并同步跑 20 条评测集验证延迟（P95 ≤ 8s），确保不出现历史实验 1 的 20s+ 延迟与断流问题。

## 4. 架构对比结论

| 维度 | 旧方案 v0.2（Python 网关 + SDK 子进程 + tkinter） | 新方案 v0.3（独立 DSH Web + `dsh-bluebot` 插件 + 5 Skills） |
|---|---|---|
| 企微 SDK | 第三方 Python 移植包 | **企微官方 `@wecom/aibot-node-sdk`** |
| 运行进程与并发模型 | Python asyncio + 线程池 + JSON-RPC stdio 子进程 | **单 Node 进程内 Cordis 事件驱动，零 IPC 桥接** |
| 图形化管理界面 | 仅极简 `tkinter` 凭据弹窗，其余全靠企微斜杠指令 | **完整 DSH Web 前端 + 5 大管理面板（配置/项目群/台账待办/Skill 调试/双端审批与审计）** |
| 业务逻辑维护 | Python 硬编码 `workflow/` | **5 个可读可改的 `SKILL.md` + 极薄工具** |
| 分层审批（Shell/删除） | 需依赖 SDK 预设粒度（未知） | **原生 `tools/pre-execute` waterfall 精准控制** |
| 团队技术栈复用 | 新起 Python 技术栈 | **100% 复用 BlueAgent 成熟的纯 JS DSH 插件范式** |
| 备选回退方案 | 纯 Python 直连 API | 若 M0 G0 不通过，可退回独立 Node 进程（`@wecom/aibot-node-sdk` + OpenAI SDK 直连网关） |
