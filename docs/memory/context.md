# 上下文（context）

历史资料截至 2026-12-10。2026-12-11 修订了交接入口。

## 1. 当前状态

v0.5 方案已在插件 0.2.0 实现。源码、安装包、独立 Web profile 和七份 Skill 已随仓更新。对应插件的运行版本、证据层级与试点范围统一维护在 [项目现状](../CURRENT_STATE.md)。下一位接手者从 [下一轮迭代](../PLAN.md) 和 [真机验收](../VERIFICATION.md) 开始。以下按时间保留团队背景与早期选择。

## 2. 项目背景

- 公司与部门：深蓝互动，演出与过场动画部门（BA）。项目代号 PJW（写实风格 UE5 开放世界游戏）。
- 用户：AI 接口人 / 流程架构负责人，带领 AI TA（胡芮、陈朝篁）和 AIGC 设计师（林金梦、林诗佳）。
- 已有资产：BlueFlow、BlueAYON、BlueAgent、BlueWork（见 `docs/ai_workflow_context_handoff.md` §1）。
- 本项目目标：让企微里的机器人从"反应迟钝的聊天机器人"变成能调用 Agent 能力的数字员工，作为 BlueAgent 的雏形。

## 3. 用户的关键决定（按当时语境留存）

按时间顺序，保留原意：

1. 使用规划模式，不执行代码开发，有疑问先问再做。
2. 放弃开箱即用的沉重 Harness，用最轻量的 Python 脚本接管核心逻辑（初始要求）。
3. 现有机器人只能读取发给它或 @ 它的内容，读不了企微文档和聊天记录。
4. 现有接入方式是 WebSocket 长连接；"DeepSeek Harness 就是 BlueAgent"。
5. 询问：能否基于 BlueAgent 做精简 BlueBot，或做成 DSH 插件。
6. 要在 PRD 中单独写清 BlueBot 与 BlueAgent 的边界。
7. `AGENTS.md` 放项目根目录，其余放 `docs/`。
8. **不用理会之前文档的约束限制，按最好、最高效、最不需要重复建设和维护的方式来。**
9. 已释放企微机器人，可继续使用。
10. 机器人 BotID 和 Secret 直接写进配置文件（已写入 `.env`）。
11. **当前 BlueBot 不管 BlueAYON，只解决实现真正的企微数字员工。**
12. Step 1 的绿野仙踪测试先不管。
13. 同意：读取文档走官方授权路径、RPA 与 Cookie 抓取降级。
14. 询问能否把现有 BlueAgent 复制一份，因为它已有部门项目组 Wiki 资料库连接、各工作流平台 MCP 连接和调用等插件。核查结果见 `results/2026-12-07-blueagent-assets.md`。
15. **明确 BlueBot 要承担的工作**：跟进每个项目的进度；跟进资料更新并通知相关人员；记录待办；总结反馈。

### 2026-12-08 对话（v0.2 规划精确化与定稿）

16. **v0.1 数据来源收口**：暂不接入外部业务系统（BlueWork、BlueAYON、外部 Wiki、语雀等），由同事在企微主动发文档、汇报进展或合并转发聊天记录，机器人汇总跟踪（ADR-011）。
17. **PJW 与外部模型规则完全放开**：忽略 PJW 13 条保护规则限制与外部模型限制（ADR-015）。
18. **待办与通知方案**：待办优先写企微官方待办（未授权前暂存本地 SQLite）；通知优先发对应项目群 + `@相关人`（ADR-012）。
19. **反馈总结来源**：群里直接 `@BlueBot` 附带反馈文字、合并转发聊天记录或文档，由其结构化整理。
20. **BlueAgent 复用范围**：仅复制文档/整理类 Skill（如 `office-doc-extract`）及按需业务规范 Skill（如 `pjw-visual-style`），不装 `dsh-bluelink` 与界面插件（ADR-011）。
21. **多项目与触发节奏**：项目与群绑定（群内指令绑定项目名与相关人），同时允许私聊汇报/发资料后跨会话推送到对应项目群 + `@相关人`；v0.1 主动跟进聚焦在“资料/汇报事件触发通知”（ADR-012）。
22. **分层审批边界（已被 30 取代）**：连发群通知、建企微待办、写本地台账与工作区文件都由白名单发起人直接触发（免管理员再审，全量记审计）；仅执行 Shell 命令和删除操作要求管理员审批卡片（ADR-013）。
23. **项目台账形态**：每个项目独立工作目录（`progress.md` / `materials.md` / `feedback.md` + `archive/` 附件归档）+ SQLite 索引（项目-群绑定、相关人、待办），随时可问可导出（ADR-012）。
24. **一键快速配置模块**：复用 BlueAgent 的快速配置机制（`quick-model-preset.txt` + 自动拉取 `/models` 写 patch 与 `DSH_HOME/.credentials.yaml`），提供命令行向导与极简本地配置界面/弹窗脚本（同时支持配置企微 BotID/Secret 与模型 API Key）（ADR-014）。
25. **文档定稿优先**：先按上述结论完成全部规划文档修订定稿，暂不写业务代码。

### 2026-12-08 补充迭代（v0.3：Skill 驱动 + 基于 BlueAgent 基座的 DSH 前端/插件形态）

26. **业务逻辑全部 Skill 化 + 明确企微能力边界**：鉴于企微机器人仅能收到私聊和群里 `@` 它的消息（看不到未 `@` 群聊、企微文档实时改动与历史记录），直接编写 5 个核心业务 Skill（`project-record`、`project-notify`、`todo-tracker`、`feedback-summary`、`schedule-checkin`）驱动业务，其中 `schedule-checkin` 通过定时点名问进度反客为主弥补无法旁听群聊（ADR-017）。
27. **采用“独立 DSH Web 实例 + `dsh-bluebot` 纯 JS 插件”提供实体图形化管理界面（形态 A）**：完整核查本机 `@deepseek-ai/dsh` 0.2.2-rc.2 `.d.ts` 与企微官方 Node SDK `@wecom/aibot-node-sdk` 确认可行后，正式从 Python 方案切换至纯 DSH/Node 生态（ADR-016），图形界面覆盖 5 大管理面板（企微与一键快速配置模型、项目与群绑定、台账与待办可视化编辑、Skill 在线编辑与对话测试、双端同步审批与审计日志）。
28. **基于当前 BlueAgent 修改的粒度（粒度 1）**：只读复用 BlueAgent 已验证的 `dsh 0.2.2-rc.2` 基座、预设、纯 JS 插件范式与精选文档/规范 Skill，在独立 `BlueBot` 仓库、独立 `DSH_HOME` 和独立端口（`3090`）运行，浏览器或 Edge `--app` 独立窗口打开界面，**不克隆也不修改 BlueAgent 的 C# WPF 壳与原仓库**。
29. **同步落盘 5 个 Skill 规范**：新增 `docs/SKILLS_SPEC.md`，明确 6 个极薄原子工具契约与 5 个 Skill 的触发话术、输入输出与 Markdown 台账模板。
30. **关闭所有管理员权限审批（2026-12-10）**：用户明确要求“去掉所有管理员审批请求，不要设置任何权限审批”。`dsh-bluebot@0.1.23` 不创建审批记录、不发企微卡片、不进前端队列；会话策略固定 `approval/policy=never`。保留直接拒绝：`danger-full-access`、路径越界、正式台账直写、无法确认沙箱策略。

## 4. 架构演进记录（需知晓）

- 2026-12-07 初始要求（决定 2）为“纯 Python 脚本”，经调研改为“Python 网关 + 官方 `deepseek-harness-sdk` 子进程”（v0.1/v0.2，ADR-001）。
- 2026-12-08 结合用户“要有实体图形管理界面、Skill 驱动业务、基于 BlueAgent 已有基座修改”的新要求，经只读核查本机 `dsh 0.2.2-rc.2` 内部 API 与企微官方 Node SDK（`@wecom/aibot-node-sdk`），正式升级为 **v0.3：复用 BlueAgent `dsh 0.2.2-rc.2` 基座的独立 DSH Web 实例 + 纯 JS `dsh-bluebot` 插件 + 5 核心 Skill**（ADR-016、ADR-017）。独立 Node 网关（OpenAI SDK 直连）保留为 M0 G0 不通过时的备选。

## 5. 关键事实速查

| 事项 | 内容 | 来源 |
|---|---|---|
| 通道 | 企微智能机器人，API 模式，长连接 `wss://openws.work.weixin.qq.com` | 研究记录 §2 |
| 凭据位置 | `E:\AI\Coding\Projects\BlueBot\.env`，变量 `WECOM_BOT_ID`、`WECOM_BOT_SECRET` | 用户提供 |
| 单连接 | 同一机器人同一时刻只能有一个长连接 | 官方文档 |
| 限速 | 每会话 30 条/分钟、1000 条/小时；流式 10 分钟内结束 | 官方文档 |
| 能收到的消息 | 私聊、群里 @ 机器人 | 官方文档与第三方复现 |
| 通道 SDK | 企微官方 Node.js SDK **`@wecom/aibot-node-sdk`**，长连接 `wss://openws.work.weixin.qq.com` | 2026-12-08 可行性核查 |
| 引擎与界面基座 | 复用 BlueAgent 同版 `@deepseek-ai/dsh` 0.2.2-rc.2（独立副本、独立 `DSH_HOME`、独立端口 `3090`） | ADR-016 |
| 本机运行时 | Node `v24.19.0`（已实测原生支持 `node:sqlite` 与 `node:test`）；Python 3.13.13（供复制的文档 Skill 按需使用） | 本机检查 |
| 现有 BlueAgent | `E:\AI\Coding\Projects\BlueAgent\BlueAgent-Desktop`，DSH 0.2.x 桌面壳 + 自研插件 | 本机检查 |
| 现有企微长连接实现 | 未在本机找到；用户确认已释放该连接 | 研究记录 §1 |

## 6. 交接文档（`docs/ai_workflow_context_handoff.md`）哪些仍然有效

| 章节 | 状态 |
|---|---|
| §1 项目与角色背景 | 有效 |
| §2 组织阻力与"独一人嗨" | 有效，作为产品设计背景：入口放在聊天里，降低使用摩擦 |
| §3 技术限制与红线 | 部分失效：官方智能机器人长连接可用。DLP 告警的教训保留：不批量抓取、不用 Cookie |
| §4 战略转型 | 方向保留；"旁听群聊"受平台限制，本期不做 |
| §5 三层架构 | 被 `PRD.md` §6 取代 |
| §6 BlueAYON 演进路线 | 本期不做 |
| §7 MVP 计划 | Step 1、Step 3 与 BlueAYON 相关，暂停。Step 2 被 `PLAN.md` M0 到 M5 取代 |
| §8 关键人员图谱 | 有效，用于确定首批用户和候选 Skill 场景 |

## 7. 项目原环境的相关路径

| 内容 | 路径 |
|---|---|
| 本项目 | `E:\AI\Coding\Projects\BlueBot` |
| BlueAgent 工程（只读） | `E:\AI\Coding\Projects\BlueAgent\BlueAgent-Desktop` |
| BlueAgent 的 DSH 运行目录（BlueBot 不得使用） | `C:\Users\helinming\.dsh` |
| 本项目的 DSH 运行目录 | `E:\AI\Coding\Projects\BlueBot\runtime\dsh-home` |
| 本项目的项目台账目录 | `E:\AI\Coding\Projects\BlueBot\runtime\projects` |
