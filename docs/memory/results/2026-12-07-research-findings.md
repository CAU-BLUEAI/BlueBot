# 调研结论：2026-12-07

本文件记录规划阶段的实际核查结果。每条事实标注来源。"未找到"表示在所列范围内搜索无命中，不等于不存在。

## 1. 本机现状（只读核查）

| 项 | 结果 | 路径或依据 |
|---|---|---|
| BlueBot 工作区 | 仅有 `docs/ai_workflow_context_handoff.md`，无代码 | `E:\AI\Coding\Projects\BlueBot` |
| BlueAgent 工程 | 存在，含 `AGENTS.md`、`PRD.md`、`PLAN.md`、`dsh-plugins/`、`src/`（.NET 壳与 Manager） | `E:\AI\Coding\Projects\BlueAgent\BlueAgent-Desktop` |
| BlueAgent 本质 | DSH 官方引擎 + WPF 壳 + 自研 DSH 插件（`dsh-bluelink`、`dsh-blueaigc` 等） | 该工程 `AGENTS.md` §4C |
| BlueAgent 红线 1 | "只做三件事：WebView 内嵌、服务生命周期、同步；不做 agent 层"，针对 BA-Desktop 壳，不约束 BlueBot | 同上 §5 |
| DSH 运行目录 | `C:\Users\helinming\.dsh`，web profile 挂载 13 个 bundle，含 `dsh-bluelink` 1.2.0 | `~\.dsh\profiles\web\package.json` |
| DSH 版本 | 0.2.x 预发布，实测 0.2.2-rc.1（web profile） | `dsh-bluelink` README §8、BlueAgent `AGENTS.md` §8 |
| `dsh-bluelink` 能力 | 连接 MCP、同步技能、自动发现本机 BlueWork/BlueBoard/BlueAYON 的 MCP | `dsh-plugins\dsh-bluelink\README.md` |
| 现有企微长连接实现 | 未找到。已搜 `~\.dsh\profiles\web` 全部 node_modules、vendor 和官方 `@deepseek-ai/dsh` 包，特征串 `openws.work.weixin`、`aibot_subscribe`、`aibot_respond` 均无命中 | 不能确定旧连接由谁持有；用户已确认释放该连接 |
| Python | 系统 3.13.13；uv 0.11.32，自带 CPython 3.12.13 | `python --version`、`py -0p` |
| Node | v24.19.0（SDK 运行不需要 Node） | `node --version` |

## 2. 企微智能机器人（长连接）

来源 A：企微官方文档《长连接》 https://developer.work.weixin.qq.com/document/path/101463
来源 B：`wecom-aibot-sdk-python` 0.1.7（MIT，2026-04-29 发布）https://pypi.org/project/wecom-aibot-sdk-python/
来源 C：第三方复现记录（非官方承诺，2026-09-20）https://gist.github.com/acmerfight/7b3c0d6dd58b62cd296b2756144983df

| 事实 | 来源 |
|---|---|
| 连接地址 `wss://openws.work.weixin.qq.com`，用 BotID + Secret 订阅认证 | A、B |
| 同一机器人同一时刻只有一个有效长连接，新连接踢掉旧连接；被踢时收到 `disconnected_event`，SDK 不自动重连 | A、B、C |
| 收到消息回调后，24 小时内可向该会话回复 | A |
| 每个会话的发送上限：30 条/分钟、1000 条/小时，回复与主动推送合计 | A |
| 流式消息：同一 `stream.id` 刷新同一条消息；首次发送起 10 分钟内必须 `finish=true`，否则自动结束 | A |
| 长连接下，同一次回调的全部流式回复必须使用回调里的同一个 `req_id` | A |
| 欢迎语：收到 `enter_chat` 后 5 秒内用 `aibot_respond_welcome_msg` 回复 | A |
| 文档写明流式消息与模板卡片不支持组合发送；SDK 0.1.7 却提供 `reply_stream_with_card`，两者不一致 | A、B，需 Spike 验证 |
| 支持模板卡片，卡片按钮点击回调为 `template_card_event`，可用 `aibot_respond_update_msg` 更新卡片 | A、B |
| 机器人只接收私聊消息和群里 @机器人 的消息，不接收群内未 @ 的发言 | C（官方接收消息文档另有触发范围说明） |
| 无法读取历史聊天：`chat messages list` 在该复现企业返回 853006 | C（单一企业样本，不能推广） |
| 机器人官方 MCP 只有 `message_aibot_send`、`message_aibot_sessions_list` 两个消息工具 | C |
| 官方 `wecom-cli` 与 Skills（通讯录、邮件、日程、会议、待办、微盘、文档、表格）按类别授权，授权后才可用 | C |
| SDK 文件下载自带 AES-256-CBC 解密；上传单文件上限 200MB，分片 512KB | B |

## 3. DeepSeek API

来源：https://api-docs.deepseek.com/

| 事实 |
|---|
| 兼容 OpenAI 与 Anthropic 格式，`base_url` 为 `https://api.deepseek.com` |
| 当前模型名 `deepseek-flash`（由 V4.1 Flash 提供）和 `deepseek-v4-pro`；旧名 `deepseek-v4-flash` 仍被接受 |
| 支持 `stream`、`thinking`、`reasoning_effort` 参数 |

## 4. DeepSeek Harness 官方 Python SDK

来源：
- https://github.com/deepseek-ai/deepseek-harness/blob/master/python/sdk/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/python-sdk.md
- https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md

| 事实 |
|---|
| 包名 `deepseek-harness-sdk`（检索时可见 0.1.0rc6，预览版）。它通过 JSON-RPC stdio 驱动内置的 `dsh --profile sdk` 子进程，运行不需要系统 Node |
| 支持 Python 3.10+、Windows x64 |
| 必须显式传 `dsh_home` 或 `DSH_HOME`，SDK 永不读取 `~/.dsh` |
| 子进程懒启动并常驻；`session_id` 区分会话；`resume_session` 恢复已持久化的会话；多个 `run()` 可重叠 |
| `on_notification` 按顺序给出会话树内的全部事件，可用于流式进度 |
| `approval_requests=True` 后，需要审批的操作通过 `next_request()` 送达，客户端回复 approved 或 rejected。回复必须在独立线程处理，不能与 `run()` 同线程 |
| `on_user_question` 回调接管内置 `ask_user_question` 工具 |
| `sdk` profile 提供权限预设 `read-only`、`workspace-write`、`danger-full-access`；`/permission <预设>` 可改单个会话 |
| `sdk-minimal` profile 固定 `danger-full-access`，不含 MCP、Skills、子 agent、设置与凭据管理。BlueBot 不能用它 |
| 支持 `patches` 叠加配置文件和 `dsh plugin add` 安装外部插件包 |
| 有 `Session.set_working_directory(path)`，可给每个会话独立工作目录 |
| 引擎包含的包（来自 `@deepseek-ai/dsh` 依赖清单）：`dsh-mcp-client`、`dsh-skill`、`dsh-schedule`、`dsh-tool-schedule`、`dsh-plan-mode`、`dsh-goal`、`dsh-pwsh-local`、`dsh-compaction-basic` 等 |

## 5. 未核实、需 Spike 验证

1. `sdk` profile 是否默认挂载 MCP 客户端和 Skills，还是要用 patch 加载。
2. `sdk` profile 的默认权限预设是什么，新会话如何一次性设为 `read-only`。
3. 流式刷新是否计入每会话 30 条/分钟。
4. 主动推送（`send_message`）是否同样受 24 小时窗口限制。
5. `template_card_event` 回调里是否带点击者 userid。
6. Python 3.12/3.13 与两个 SDK 的兼容性。
7. 引擎首次 `run()` 的冷启动耗时和常驻后的单轮耗时。
