# 过程步骤与结果（steps_and_results）

> 2026-12-11 阅读提示：以下“下一步”属于各版本发布当时。0.1.21 的卡片点击验证已随 0.1.23 关闭审批而退出当前计划。实际联调与灰度请使用 [本轮计划](../PLAN.md) 和 [验收表](../VERIFICATION.md)。

按时间倒序，最新在最上。每条以 `## YYYY-MM-DD 任务编号 标题` 开头。
文件名沿用 `docs/BlueAYON_Vibe_Coding_Docs.zip` 样板里的 `memory/steps_and_results.md`。

---

## 2026-12-11 dsh-bluebot 0.2.0 宿主集成

聊天收件、分段隔离、Skill 加载与业务核验、执行限时、日周复盘和版本化概览已接入运行入口。测试、部署与待验证项见[发布记录](results/2026-12-11-automation-runtime.md)。

## 2026-12-11 v0.5 开发交接

更新了原位 PRD、开发计划、Skill 契约与运维手册，提供七份同名 Skill。方案覆盖聊天自动归档、项目／通用切换、轮次限时、巡检校订与可验证调用。7 组模拟轨迹和 15 种故障注入用于验证检查器；实际运行时行为按 [v0.5 验收用例](../ACCEPTANCE.md) 逐项取证。

## 2026-12-10 `dsh-bluebot@0.1.23` 关闭所有管理员权限审批

**做了什么**

1. 生产装配不再创建 ApprovalCoordinator，不生成审批记录、不发送企微卡片、不进入前端队列。
2. 会话策略固定 `approval/policy=never`；`approval/request` 只做确定性拒绝。
3. Shell、删除、`run_code`、未知工具不再 `ask`；路径越界、正式台账直写仍直接 `deny`。
4. 控制台原审批面板改为只读审计；批准/拒绝接口返回 410。
5. 备份数据库后把已有 pending 审批标记为 `rejected/system/approval_disabled`。

**独立验收结果**

- 插件单测：**159/159 PASS**。
- 数据库 pending 审批：**0**。
- 行为探针：Shell/删除/`run_code` 均 `allow`；路径越界与正式台账直写仍 `deny`。
- 备份：`runtime/backups/20261210-151457`。

**证据**

- `docs/memory/results/2026-12-10-disable-all-approvals.md`

---

## 2026-12-10 `dsh-bluebot@0.1.21` 审批卡片点击修复与 run_code 外层免审

**做了什么**

1. 修复审批卡片 `task_id` 与 approvalId 映射丢失：button key 写入 task_id，回调可从 key 恢复 approvalId。
2. 修复单聊卡片回调缺 `from.userid`：优先使用卡片私聊发送目标；bridge 再做管理员校验；唯一管理员时仅非群聊兜底。
3. 增加审批结果回执：重复点击、电脑端先决断、卡片更新失败均发“已批准/已拒绝”文本，不再静默。
4. `run_code` 外层在 tool gate 放行；PTC 程序内每次嵌套工具调用仍按真实工具名审批，`bash`/删除继续 ask。

**独立验收结果**

- 插件单测：**159/159 PASS**。
- 分类探针：`run_code=allow`、`bash=ask`、`remove_file=ask`、未知工具=ask。
- `dsh-bluebot@0.1.21` 已打包并安装到独立 profile。

**证据**

- `docs/memory/results/2026-12-10-approval-card-run-code.md`

**下一步**

- 重启 BlueBot 后在企微私聊重新触发一次审批卡片，点击【批准】/【拒绝】确认文本回执。

---

## 2026-12-10 P2–P5 自主跟进、巡查复盘、打包安装与验证

**做了什么**

1. 按 ADR-023 实现规则（`lib/rules.js`）、存储扩展（`lib/store.js`：规则版本、来源、事实与事件、待裁决、巡查运行、AI 产物指纹）、事实提交与裁决（`lib/facts.js`）、12 个原子工具（`lib/tools.js`）、门禁收紧（`lib/tool-scope.js`：台账直写拒绝、无人值守拒绝）、原生定时巡查（`lib/patrol.js` + `lib/bridge.js`）、控制台接口与项目详情两块界面（`lib/http.js`、`lib/client.js`）、接线（`lib/index.js`）。
2. 运维：心跳（`lib/heartbeat.js`）、日志轮转（`lib/logger.js`）、`scripts/{run-bluebot,install-task,uninstall-task,backup,restore}.ps1`、`docs/RUNBOOK.md`。
3. Skill 与文档同步到新流程（`profile/skills/*`、`docs/PRD.md` v0.4、`docs/PLAN.md`、`docs/SKILLS_SPEC.md`、`AGENTS.md`）。
4. 打包安装 `dsh-bluebot@0.1.20` 到独立 `runtime/dsh-home/profiles/web`（19 个 lib 文件与源码一致），同步 7 个 Skill。
5. 用 6 个并行子智能体（Codex `deepseek-v4.1-flash`）按文件所有权分片实现，主控负责契约、接线、集成修复与验证。

**独立验收结果**

- 插件单测 **158/158 PASS**；评测集校验 EXIT 0；`dsh-quick-config` 19/19；`spikes/s0-1-verify-base.ps1` PASS（30 项）。
- 端到端试点用例 `tests/e2e-pilot.test.js` 通过。
- 真实 DSH 临时实例（3094，无企微凭据）：插件各服务挂载；控制台 API 无会话 401、有会话 200；规则/待裁决/复盘/报告接口正常；激活规则后创建 DSH 原生定时任务；**到点真实触发**：模型在巡查会话内调用 `bluebot_project_review` 与 `bluebot_report_save`，报告落盘、运行记 `succeeded`、企微发送 0 次。
- 证据与限制见 `docs/memory/results/2026-12-10-p2-p5-implementation.md`。

**下一步**

1. 真机窗口验证企微真实答复、归档恢复、双端审批、越权拒绝、附件下载。
2. 打开内置浏览器面板后做控制台像素级检查。
3. 灰度（测试群 → 4 人 ≥7 天）后再注册开机计划任务。

---

## 2026-12-10 P0 安全准入与 P1 计量基线（离线部分）

**做了什么**

1. 控制台 API 改为必须通过 DSH 会话认证（`ctx.get('connection').requestRejection`），审批决定不再信任请求体 actor。
2. 新增 `lib/session-policy.js`：每轮在新建、恢复、热复用会话上固定 sandbox/approval 并回读，无法确认即拒绝。
3. 新增 `lib/tool-scope.js` 并在 `agent.ctx` 接入 `tools/pre-execute` 与 `approval/request`：Shell/删除/未识别工具走双端审批，文件工具按会话授权根做物理路径校验，越界拒绝；企微卡片点击者必须是管理员。
4. `lib/tools.js`：无会话身份拒绝；项目与待办读取按调用者过滤；试点默认只允许回复当前会话且不发附件（`outboundSendEnabled` 可显式开启）。
5. 轮次计量：trace_id + 首反馈/首内容/总耗时/结果/重复入站；`/status` 增加 `latencyByMetric` 与 `outcomes`。
6. 删除未接入 DSH 的 `handlePreExecute` 与旧 `classifyToolCall`。

**独立验收结果**

- `node --test dsh-plugins/dsh-bluebot/tests/*.test.js`：**104/104 PASS**（独立复核后修复 10 项，见结果文件）。
- `spikes/s0-1-verify-base.ps1`：PASS（20 项），未启动常驻服务。
- `node tests/eval/run-eval.mjs --validate`：EXIT 0；`dsh-quick-config` 19/19 PASS。
- 证据与限制见 `docs/memory/results/2026-12-10-p0-security-gate.md`；决策见 ADR-022。

**下一步**

1. 真机窗口验证真实答复、归档恢复、ask 双端审批、拒绝/超时/无权点击与跨项目拒绝。
2. 评测集标注与真机结果导入（P1 第二项）。
3. 打包安装到独立 profile 后再验证控制台（当前运行副本仍是 0.1.16）。

## 2026-12-09 `dsh-bluebot@0.1.16` 用户管理、@姓名 真实提及、项目主通知群显示、台账并入项目、点击即详情与排版优化

**做了什么**

1. **用户管理（新子系统）**：`store.js` 新增 `users` 表与 `upsertUser/getUser/listUsers/deleteUser/resolveUser`（userid、姓名、别名、唯一模糊；歧义返回 `ambiguous + candidates`）；桥接 `_rememberActive` 与 `store.upsertMember` 自动把发言人/项目成员收进目录（名称留空）；`http.js` 新增 `GET/POST /users`、`PATCH/DELETE /users/:userid`；控制台新增「用户管理」tab（列表点击即详情，可编辑姓名/别名/角色/备注）。
2. **按名称找人 + 真实 @ 提及**：
   - 新增第 7 个原子工具 `bluebot_user_resolve`；`bluebot_wecom_send` 增 `mention_names` / `target_name`，`bluebot_todo_upsert`/`bluebot_todo_list` 增 `assignee_name`。
   - `wecom.js` 正文末尾由 `<@userid>` 改为 `@姓名`（官方 markdown 无 `mentioned_list` 字段）；解析不到名称时仍写 `@名称` 并返回 `mentions_unresolved`。
   - 桥接上下文注入「当前发起人：姓名（userid）」+ 已知用户名单（最多 40 人）+ @ 规范；名单变化触发重新注入（`promptVersion: 3`）。
   - 同步 `profile/skills/{project-notify,project-record,todo-tracker,schedule-checkin}/SKILL.md`、`docs/SKILLS_SPEC.md`、`docs/PRD.md`（6→7 工具）。
3. **修复项目已绑定主通知群却不显示**：`http.js` 的项目负载新增 `primaryChat{chatId,chatName}`（取 `chats` 里 `is_primary`，回退 `project.chat_id`）；控制台项目卡片新增「主通知群：群名 (chat_id)」行，未绑定显示「未绑定」。
4. **「台账与待办」并入「项目与工作区」**：去掉该 tab 与独立面板，新增 `ProjectLedgerBlock`（进度/资料/反馈三份台账切换编辑保存 + 归档附件）与 `ProjectTodosBlock`（筛选/新增/完成），在项目详情内按当前项目展示。
5. **点击即详情 + 排版优化**：项目/群聊/私聊/用户四类卡片整卡可点（`cursor: pointer` + 选中描边），移除卡片上的「编辑」按钮；统一 `splitCol`/`panelTitle`/`sectionTitle`/`divider`/`pillRow` 样式，左列宽度调整为 `minmax(230px, 0.32fr)`。

**独立验收结果**

- `node --test dsh-plugins\dsh-bluebot\tests\*.test.js`：**77/77 PASS**（新增用户目录解析、`@姓名` 渲染、上下文名单与 @ 规范、/users CRUD、项目 `primaryChat`、client.js 结构断言；工具数断言 6→7）。
- 打包并安装 `dsh-bluebot@0.1.16` 至 `runtime\dsh-home\profiles\web`（exit 0），安装副本与源码 6 个 lib 文件逐一一致；`scripts\sync-assets.ps1` 同步 7 个 Skill。
- 浏览器实测（临时独立实例 `127.0.0.1:3094`，无企微凭据、未建立第二条长连接）：tab 为「企微配置/项目与工作区/群聊会话/私聊对话/用户管理/Skill 管理/待审批」；项目卡片显示「主通知群: 大鱼囚笼项目群 (wr-room-1)」；卡片 `cursor: pointer` 且页面无「编辑」按钮；项目详情含「相关人 / 项目台账 / 待办」；用户卡片点击后详情可编辑并保存成功（备注写回 `/users` 已核对）。

**待用户动作**

- 双击 `start-bluebot.bat` 启动（当前 3090 无监听），在控制台「用户管理」给自动收集到的 userid 补姓名；随后在企微验证按姓名派待办与群聊 `@姓名` 的真实提及效果。

---

**做了什么**

1. **修复私聊永远只回“处理完成。”（`lib/bridge.js`、`lib/store.js`）**：
   - 根因（实测证据见 ADR-020）：私聊会话 ID `bb-u-wo-...-3` 位于 DSH `storages/workspace.json` 的 `archivedSessionIds`，`ArchivedSessionGate` 对归档会话的 `agent/pre-step` 返回 `reject`，整轮以 `turn/end reason.kind=blocked` 结束且不调用模型；会话日志中 2026-12-09 的第 5/6/7 轮只有 `turn/start → turn/end blocked`。
   - 新增 `_ensureSessionUnarchived`（每轮驱动前 `unarchiveSession`）、`_workspaceRegistry`、`_rotateSession` 与 `_acquireDshAgent`（有界重试：get → resume → create，cwd 不匹配或 `SessionAlreadyExistsError` 时换唯一 ID）；`resume` 失败改记 `bridge.session_resume_failed` 不再静默。
   - 监听 `session/event` 的 `turn/end blocked`，命中且无输出时抛明确错误；无输出兜底文案由“处理完成。”改为“本轮没有产生可发送的回复，请重试。”。
   - `store.nextUniqueSession`（序号 + 6 位随机后缀）用于桥接轮换、`/new` 指令与 HTTP `/new`（私聊 + 群聊）。
2. **修复控制台按钮白底白字与标题溢出（`lib/client.js`）**：
   - 根因：DSH 暗色主题 `--dsw-alias-brand-primary` = `rgb(249,250,251)`，原 primary 按钮用该变量做底色 + `#fff` 文字 → 白底白字。改为 DSH 官方按钮配对 `--dsw-alias-button-primary-fill` + `--dsw-alias-label-primary-foreground`。
   - 悬停样式按 kind 拆分（`bb-btn-default/primary/danger/ok`），不再用 `!important` 把实心按钮刷成透明底。
   - 卡片标题与详情标题加 `wordBreak: break-all` / `overflowWrap: anywhere`，`S.muted` 加 `overflowWrap: anywhere`，左右分栏加 `minWidth: 0`，长 userid 不再撑破卡片；标题不再重复拼接 `姓名 · userid`。
3. **修复“姓名修改无效”并新增自定义标题备注（`lib/store.js`、`lib/http.js`、`lib/client.js`）**：
   - 根因：`rowToSessionConfig` / `mapDmConfig` 只回 snake_case，`GET /dm-sessions` 永远不返回 `displayName`/`modelProvider`/`modelId`/`reasoningEffort`，前端读到空值后再把空值写回，把已保存的姓名和专属模型反复清空。
   - 修复：两处映射补齐 camelCase；`session_configs` 新增 `title` 列（自动迁移）并在 PATCH/GET 透传；PATCH 保存失败不再吞异常，改为 500 + 中文错误；`_rememberActive` 不再用空的企微昵称覆盖手动姓名。
   - 控制台「私聊对话」新增「自定义标题备注」字段，卡片与详情标题按 `标题备注 > 姓名 > userid` 显示。

**独立验收结果**

- `node --test dsh-plugins\dsh-bluebot\tests\*.test.js`：**72/72 PASS**（新增归档自动恢复、blocked 明确报错、`SessionAlreadyExistsError` 换号、姓名不被覆盖、DM 姓名/标题/模型回显、`/new` 唯一 ID、client.js 按钮 token 与标题换行断言）。
- 打包并安装 `dsh-bluebot@0.1.15` 至 `runtime\dsh-home\profiles\web`（`dsh plugin --profile web add`，exit 0），安装目录与源码 `bridge.js`/`client.js`/`store.js`/`http.js` 逐文件一致。
- 浏览器实测（临时独立实例 `127.0.0.1:3093`，`BLUEBOT_REPO_ROOT` 指向无企微凭据的临时目录，未建立第二条企微长连接）：primary 按钮计算样式 `bg rgb(249,250,251)` / `color rgb(15,17,21)`（文字可见），DM 卡片 `scrollWidth == clientWidth == 208` 无溢出，「自定义标题备注」与「姓名」正确回显。

**待用户动作**

- 当前 3090 端口无监听（服务未运行）。双击 `start-bluebot.bat` 启动后，在企微私聊发一条消息验证真实回复；首次会因工作区归属变化自动轮换到新的唯一会话 ID，并自动解除该会话的归档状态。

**证据**

- `runtime/logs/bluebot-start-20261209-095437.log`（`bridge.agent_failed / SessionAlreadyExistsError`）
- `runtime/dsh-home/storages/workspace.json`（`archivedSessionIds` 含 `bb-u-wo-...-3`）
- `runtime/dsh-home/sessions/--E-AI-Coding-Projects-BlueBot-runtime-workspaces-public--/bb-u-wo-ASgDwAAlp3K4ihwvlQyXMXGkfcHXQ-3/session.v4.jsonl.zstd`（第 5/6/7 轮 `turn/end blocked`）

---

**做了什么**

1. **修复修改项目主通知群后仍发往旧群（`lib/bridge.js`、`lib/tools.js`、Skills）**：
   - `bluebot_wecom_send` 新增可选参数 `project_id`、`project_name`、`target_userid`；传项目名/ID 时每次实时从 SQLite 读取最新主通知群 `chat_id`。
   - `bridge.js` 的上下文指纹新增绑定/管理项目主群签名 `primarySig`；当同一会话内检测到项目主通知群变更时，立即注入「【重要：项目主通知群已更新】」纠偏提示。
2. **支持删除私聊对话、群聊对话与私聊专属 `memory.md`（`lib/store.js`、`lib/http.js`、`lib/bridge.js`、`lib/client.js`）**：
   - `store.js` / `http.js` 新增 `DELETE /dsh-bluebot/api/dm-sessions/:sessionKey`、`DELETE /dsh-bluebot/api/group-sessions/:chatId`（清理映射与配置，并调用 `bridge.disposeSession` 释放内存句柄，保留后端记忆文件）与 `GET/PUT /dsh-bluebot/api/dm-sessions/:sessionKey/memory`。
   - `bridge.js` 在 DM 会话启动时自动创建并关联 `runtime/workspaces/memories/<userid>/memory.md`（不向用户暴露路径），支持跨 `/new` 与多项目切换长期记忆串联；控制台「私聊对话」支持直接查看与编辑保存。
3. **BlueBot 管理员 vs 项目管理员权限分级（`lib/store.js`、`lib/tools.js`、`lib/index.js`、`lib/bridge.js`、`lib/client.js`）**：
   - `project_members` 新增 `is_admin` 字段与迁移逻辑，提供 `isProjectAdmin` / `listAdminProjects` / `listSharedMemberProjects`。
   - `tools.js` 通过 `resolveCaller` 识别当前会话发起人（系统管理员 / 项目管理员 / 普通成员 / 群聊），在 `bluebot_wecom_send`、`bluebot_todo_upsert`、`bluebot_archive_material` 执行层硬校验作用域：非系统管理员在私聊仅可操作并通知自己作为项目管理员的项目及其成员，禁止越权修改全局参数或跨项目发送；群聊仅可操作当前群所属项目。
4. **群聊与非管理员私聊对外输出收敛（`lib/bridge.js`、`profile/skills/*/SKILL.md`）**：
   - 清理全部 6 个业务 Skill 对外模板与降级文案中的“DSH”“DSH 控制台”“Skill”“工作区路径”等内部字眼（`office-doc-extract` 保持不变），加入“群聊尽量简短、不重复前文内容、群聊与非管理员私聊绝不提及 DSH/BlueBot 控制台设置”约束，并在 `bridge.js` 按身份注入输出规范。
5. **BlueBot 控制台 DSH 原生风格重塑（`lib/client.js`）**：
   - 采用 `--dsw-alias-*` / `--dsw-radius-*` CSS 变量、注入一次性 `#dsh-bluebot-style`（滚动条/focus ring/悬停态）、去除标题全角空格、对齐 Header 与状态胶囊、补充删除私聊/群聊按钮、DM `memory.md` 编辑器与「项目管理员」徽章及切换操作（保持纯 ASCII 无 BOM，无禁用字样）。

**独立验收结果**

- `node --test dsh-plugins\dsh-bluebot\tests\*.test.js`：**66/66 PASS**（新增项目管理员角色/共享成员/删会话、系统/项目管理员权限硬校验、主群切换纠偏、`memory.md` 自动创建与读写、删除 DM/群聊 HTTP 测试）。
- `node --test dsh-plugins\dsh-quick-config\tests\*.test.js`：**19/19 PASS**。
- `scripts\sync-assets.ps1`：7 个 Skill 全部同步至 `runtime\dsh-home\skills`。
- 打包并安装 `dsh-bluebot@0.1.14` 至 `runtime\dsh-home\profiles\web`（`install_rc=0`）。
- 实起 `dsh web`（临时回环端口 `3092` 校验后已停止）：`ver=0.1.14, connected=True`，`DM_MEMORY ok=True`。
- `spikes/s0-1-verify-base.ps1`：**PASS (20/20)**。

**待用户动作**

- 双击 `start-bluebot.bat` 重启后，在「项目与工作区 -> 成员管理」指定项目管理员并检查新 DSH 风格控制台，在企微测试：修改主通知群后立刻通知、普通用户/项目管理员私聊边界、群聊简短回复与 DM `memory.md` 串联。

---

## 2026-12-08 `dsh-bluebot@0.1.13` 独立项目工作区、多群关联、定时任务主动回推与跨项目记忆对齐

**做了什么**

1. **项目独立工作区 + 公共工作区（`lib/index.js`、`lib/bridge.js`）**：
   - `index.js` 注入 `workspaceRegistry` 并启动时自动同步所有独立项目工作区（`runtime/projects/<project_id>/`，标题为项目名）与公共工作区（`runtime/workspaces/public/`，标题为 `BlueBot 公共区`）。
   - `bridge.js` 按规则路由会话工作区：已绑定项目的群聊及仅绑定 1 个项目的私聊进入对应项目独立工作区；未绑定群聊、未绑定私聊或绑定多个项目的私聊进入公共工作区。工作区归属变更时自动轮换并挂载到新工作区。
2. **修复定时任务到点未收到企微通知（`lib/wecom.js`、`lib/tools.js`、`lib/bridge.js`、`profile/skills/schedule-checkin/SKILL.md`）**：
   - `wecom.js` 的 `sendMessage` 新增对企微返回体 `errcode` 的校验，非 0 时返回 `ok: false` 与具体错误码/原因，不再静默假成功；`tools.js` 透传具体错误。
   - `bridge.js` 新增常驻 `session/event` 监听（`_wireSchedulePushback`）：当 `dsh-schedule` 以 `source.kind === 'schedule'` 异步唤醒企微会话时，若本轮已通过 `bluebot_wecom_send` 成功发送则不重复推送；若未显式调用发送工具，则在 `turn/end` 自动将最终回复主动推送回原群聊/原私聊。
   - 首轮会话元信息明确注入当前会话目标 ID（群 `chat_id` / 私聊 `userid`），供定时提醒与主动推送准确投递。
3. **单私聊复用会话 & 跨项目记忆对齐（`lib/bridge.js`、`lib/tools.js`、`profile/skills/project-context-align/SKILL.md`）**：
   - `bridge.js` 通过会话上下文指纹（`injectedContextFingerprints`）仅在首轮或绑定变更时注入轻量元信息，同会话后续多轮直接复用 live session 上下文，不再重复注入。
   - 新增 `project-context-align` Skill（已同步至 `runtime/dsh-home/skills/`），并扩展 `bluebot_project_resolve`（支持模糊名与多群 `chat_id`）及 `bluebot_project_list` 返回 `workspace_path`、`ledger_files`、`chats`，让公共区/多项目对话按需快速对齐独立项目台账与记忆。
4. **控制台项目 / 群聊 / 私聊双向关联升级（`lib/store.js`、`lib/http.js`、`lib/client.js`）**：
   - SQLite 新增 `project_chats`（1 项目关联 1 主通知群 + 多关联群）与 `group_sessions`（持久记录已发现群聊、备注名与群级模型覆写），启动时自动回填存量项目主群。
   - HTTP API 新增 `GET/PATCH /dsh-bluebot/api/group-sessions`、`POST /group-sessions/:chatId/new`，扩展 `/projects`（`chats`、`dmSessions`、`workspacePath`、`openTodoCount`）与 `/dm-sessions`（`workspaceScope`、`workspaceTitle`），创建/更新项目实时同步 DSH 工作区。
   - 控制台 `client.js`（纯 ASCII 无 BOM）新增「群聊会话」面板，升级「项目与工作区」与「私聊对话」面板，支持一键从已发现群聊加入项目关联群、切换主通知群、查看工作区归属与关联私聊。

**独立验收结果**

- `node --test dsh-plugins\dsh-bluebot\tests\*.test.js`：**63/63 PASS**（新增 `errcode` 拒收、项目/公共工作区路由、首轮单次注入、定时任务异步回推与去重、多群与群会话 HTTP 双向同步测试）。
- `node --test dsh-plugins\dsh-quick-config\tests\*.test.js`：**19/19 PASS**。
- `scripts\sync-assets.ps1`：7 个 Skill 全部同步至 `runtime\dsh-home\skills`。
- 打包并安装 `dsh-bluebot@0.1.13` 至 `runtime\dsh-home\profiles\web`（`install_rc=0`）。
- 实起 `dsh web`（临时回环端口 `3092`，校验后已清理进程）：`/status` 返回 `0.1.13, connected=True`；`/projects` 返回 `workspacePath` 与 `chats`；`/group-sessions` 自动发现全部 5 个群聊；`/dm-sessions` 返回 `workspaceTitle=BlueBot 公共区`；`runtime/dsh-home/storages/workspace.json` 已注册 `BlueBot 公共区` 与 `支线-巨石迷阵` 两个工作区。

**待用户动作**

- 双击 `start-bluebot.bat` 重启生效；在控制台「群聊会话」中给已发现的群聊起备注名并一键绑定到对应项目（纠正原项目填错的群 ID），然后测试企微定时提醒与公共区跨项目提问。

---

## 2026-12-08 `dsh-bluebot@0.1.12` & `dsh-quick-config@0.1.2` 控制台滚动、全局默认模型与企微真实回复/会话记忆修复

**做了什么**

1. **修复控制台页面无法上下滑动**：更新 `dsh-plugins/dsh-bluebot/lib/client.js` 中 `S.page` 与 `dsh-plugins/dsh-quick-config/lib/client.js` 中 `S.page` 样式，加入 `flex: "1 1 auto", minHeight: 0, height: "100%", overflowY: "auto", overflowX: "hidden"`，匹配 DSH `dsh-client-ui-layout` 的固定高度 flex 布局，避免内容溢出裁切。
2. **新增全局默认模型与推理档位设置**：
   - `dsh-plugins/dsh-bluebot/lib/config.js` 与 `lib/index.js`：新增 `defaultModelProvider`、`defaultModelId`、`defaultReasoningEffort` 配置项及 `.env` 环境变量映射（`BLUEBOT_DEFAULT_MODEL_PROVIDER`、`BLUEBOT_DEFAULT_MODEL_ID`、`BLUEBOT_DEFAULT_REASONING_EFFORT`），并把 Cordis `scope` 作为 `ctx` 传入 `agentHost`。
   - `dsh-plugins/dsh-bluebot/lib/http.js`：`GET/POST /dsh-bluebot/api/config` 支持读取与持久化全局默认模型与推理档位，且不触发企微长连接重连（同时清理重复的 `dm-sessions` 路由分支）。
   - `dsh-plugins/dsh-bluebot/lib/client.js`：在 `ConfigPanel` 下新增「全局默认模型与推理档位」配置卡片，读取 `/models` 展示可选模型（留空时显示并跟随 DSH 默认模型）及推理档位，纯 ASCII 无 BOM。
3. **修复企微私聊/群聊仅回复"处理完成。"且无会话记忆的根因**：
   - 根因定位（`runtime/dsh-home/sessions/.../bb-*.zstd` 与 `@deepseek-ai/dsh-agent-loop`、`@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-api-session-controller` 源码核查）：① `ReactLoopAgent` 不具备 `agent.on`/`agent.off`，流式与错误事件通过 Cordis `ctx`（`agent/assistant-stream`、`session/event`、`agent/error`）派发，`frame.chunk` 里的正文增量位于 `text-delta`；② `bridge.js` 调用 `host.create` 时未传 `agentOptions`（模型默认选择）及 `agentPresets` 挂载回调，导致未设私聊专属模型的会话在 `preStep` 抛错后被 `kick()` 静默吞掉并返回默认兜底文案 `"处理完成。"`；③ `_dshUserMessage` 缺少 `id`，且 `_invokeDshAgents` 未先通过 `host.get(sessionId)` 复用内存中的活跃 Agent。
   - `dsh-plugins/dsh-bluebot/lib/bridge.js` 修复：`_dshUserMessage` 生成 `crypto.randomUUID()` 作为 `id`；新增 `_resolveEffectiveModel`（按 私聊专属 > BlueBot 全局默认 > DSH `agentDefaultModel` > `config.model` 回退）与 `_resolvePresetSetup`（解析并挂载 `agentPresets`）；`_invokeDshAgents` 先调用 `host.get(sessionId)` 复用活跃 Agent，再回退 `resume`/`create`；通过 `ctx.on(..., { global: true })` 订阅 `agent/assistant-stream`（解析 `chunk.type === 'text-delta'` 并过滤 `reasoning-delta`）、`session/event`（`tool/call`、`tool/result`、`assistant/message` 兜底）及 `agent/error`（将错误显式透传给用户而非静默输出 `"处理完成。"`）；`/new` 与 `close()`/`stop()` 释放缓存句柄。
4. **重新打包并安装至独立 `DSH_HOME`**：打包 `dsh-bluebot@0.1.12` 与 `dsh-quick-config@0.1.2` 并安装到 `runtime/dsh-home/profiles/web`。

**独立验收结果**

- `node --test dsh-plugins\dsh-bluebot\tests\*.test.js`：**60/60 PASS**（新增全局默认模型 HTTP 持久化、Cordis `ctx` 流式分片/多轮复用、`agent/error` 显式透传、滚动 CSS 与 pure ASCII 测试）。
- `node --test dsh-plugins\dsh-quick-config\tests\*.test.js`：**19/19 PASS**。
- `node runtime\dsh-program\lib\bin.js web --dump-config`：exit `0`，包含 `dsh-bluebot`、`dsh-quick-config` 与 `deepseek-v4.1-flash`。
- 实起 `dsh web`（临时回环端口 `3092` 校验后已清理进程）：`/dsh-bluebot/api/status` 返回 `pluginVersion=0.1.12, connected=True`，`/config` 返回全局默认模型字段，`/models` 返回 `helinming/deepseek-v4.1-flash`，`/dm-sessions` 返回 `ok=True`。
- `spikes/s0-1-verify-base.ps1`：**PASS (20/20)**。

**待用户动作**

- 双击 `start-bluebot.bat` 启动服务后，在控制台测试上下滚动、调整「全局默认模型与推理档位」，并在企微私聊与群聊 `@BlueBot` 发送两轮以上消息实测多轮上下文记忆。

---

## 2026-12-08 `dsh-bluebot@0.1.11` 局域网访问 + 启动窗口高亮与自动打开浏览器

**做了什么**

1. `scripts/start-bluebot.ps1`：新增 `-LanIp` / `-LoopbackOnly`，默认自动探测默认路由网卡 IPv4 并以其作为 `--host`；启动横幅显示 `LAN/loopback`；检测不到防火墙规则时给出黄色提示。
2. `dsh-bluebot`：`http.js` 取消 remoteAddress 回环限制与客户端子网限制，Host/Origin 改为接受本机回环或任一网卡地址；`config.js` 的 host 校验同步放宽到本机地址。
3. `scripts/open-ui.ps1`：token 正则支持任意绑定 IP；新增 `-ConsoleBanner`，用黄色高亮输出完整访问 URL 与局域网提示，并设置窗口标题。
4. 新增 `scripts/watch-ui.ps1`：后台轮询 token，打印高亮地址并调用 open-ui 自动打开 Edge 独立窗口；快速配置重启后自动重新打开。
5. 新增 `scripts/ensure-lan-firewall.ps1`：一次性添加/删除 Domain/Private 的 TCP 3090 入站规则，自动请求 UAC；`start-bluebot.bat` 在首次运行时自动调用。
6. `start-bluebot.bat`：重写彩色横幅，说明自动弹窗与高亮地址，后台启动 watch-ui。
7. 修复 bat 中文乱码导致命令被拆断：`start-bluebot.bat` 改为纯 ASCII，中文横幅移至 `scripts/show-banner.ps1`（UTF-8 BOM）；watch-ui 改为每轮启动一个一次性实例，避免重复打印 banner。

**独立验收结果**

- `npm test`：**57/57 PASS**（新增本机网卡 IP 的 config/Host 校验测试）；`spikes/s0-1-verify-base.ps1`：**18/18 PASS**。
- `start-bluebot.ps1 -DryRun`：`BindAddress = 10.9.2.43:3090`、`LanAccess = True`。
- 真实启动：监听 `10.9.2.43:3090`；token URL Host 为 `10.9.2.43`；`/dsh-bluebot/api/status` 返回 connected；保存管理员 `save-ok=True`，3 秒后 `alive-after-save=True`。
- `open-ui.ps1 -DryRun -ConsoleBanner`：正确输出高亮 URL、局域网提示与 Edge `--app` 启动命令。
- `ensure-lan-firewall.ps1 -NoElevate`：快速返回 exit 2 并提示需要管理员权限。
- 真实 `start-bluebot.bat` 运行（`BLUEBOT_NO_BROWSER=1`）：中文横幅正常、监听 `10.9.2.43:3090`、高亮 URL 只打印一次。

**待用户动作**

- 双击 `start-bluebot.bat` 首次运行时，在 UAC 弹窗允许添加防火墙规则；或右键以管理员运行 `scripts/ensure-lan-firewall.ps1`。

**证据**

- `docs/memory/results/2026-12-08-lan-access.md`

---

## 2026-12-08 hotfix `dsh-bluebot@0.1.10` 控制台保存管理员导致服务退出修复

**做了什么**

1. 定位“保存管理员 userid 后服务退出”的根因链：前端保存总会带 `botId` → 后端误判为凭据变更而重连企微 → SDK 对旧连接 terminate 输出 stderr WARN（1006）→ `start-bluebot.ps1` 在 `ErrorActionPreference=Stop` 下把原生 stderr 当作终止错误 → node 服务退出（exit code 1）。
2. 修复 `lib/http.js`：只有 `botId`/`botSecret` 实际变化才重连；保存管理员、白名单、并发数不再触发重连。
3. 修复 `scripts/start-bluebot.ps1`：原生 node 管道期间降为 `Continue` 并把 `ErrorRecord` 转纯文本，单条 stderr 不再终止服务。
4. 修复 `lib/wecom.js`：给企微 SDK 注入 logger 适配器，`wecom.sdk` 结构化记录（debug 丢弃、detail 截断 200 字符），不再直接写 stderr。
5. 修复 `lib/index.js`：`saveConfig` 原地合并 `runtime.config` / `wecom.config` / `bridge.config`，管理员与白名单保存后立即生效。

**独立验收结果**

- `cd dsh-plugins/dsh-bluebot; npm test`：**55/55 PASS**（新增 2 个回归测试）。
- `spikes/s0-1-verify-base.ps1`：**14/14 PASS**。
- 真实 DSH 保存冒烟：`status=connected`、`save-ok=True`、3 秒后 `alive-after-save=True`。
- 真实企微通道重连探针：重连后 `connected=true`；1006 仅出现在结构化 warn，无 stderr。
- `dsh-bluebot@0.1.10` 已打包并安装到 `runtime/dsh-home/profiles/web`；`--dump-config` 双插件挂载正常。

**证据**

- `docs/memory/results/2026-12-08-admin-save-crash.md`
- `runtime/logs/bluebot-start-20261208-174139.log`

**下一步**

- 用户在控制台重新保存管理员 userid，确认页面不中断；随后继续企微端到端测试。

---

## 2026-12-08 Batch 3 独立 `dsh-quick-config` 插件 + 私聊独立 session 管理交付与双插件联调通过

**做了什么**

1. 按用户反馈复用 Batch 2 原有 3 个 Codex 子对话（`codex exec resume`，零重复上下文）并行完成两项结构性优化：
   - **Codex-C**：新建独立纯 JS DSH 插件 `dsh-plugins/dsh-quick-config/`（`quick-config@0.1.0`），读取根目录 `quick-model-preset.txt`，按 BlueAgent 规范写入 DSH 官方 `DSH_HOME/profiles/web/cordis.patch.yml`（`llm-pi-ai` + `agent-default-model`）与 `.credentials.yaml` `refs`；注册独立侧栏与设置页「快速配置」入口；同步升级 `start-bluebot.ps1` / `start-bluebot.bat` 支持退出码 `42` 自动原地重启并刷新 UI。
   - **Codex-A**：在 `dsh-bluebot/lib/store.js` 新增 `session_configs` 表并在 `bridge.js` 实现私聊 `u:<userid>` 自动登记、每轮按独立配置调用 `agent.model.select(...)` 切换模型与注入绑定项目/待办上下文、规范 `meta.cwd` 确保 DSH 左侧栏可见。
   - **Codex-B**：从 `dsh-bluebot` 控制台移出内置快速配置区块，在 `lib/http.js` 与 `lib/client.js` 新增 `GET /models`、`GET/PATCH /dm-sessions`、`POST /dm-sessions/:sessionKey/new` 及「私聊对话」管理页面（切换专属模型/推理档位、绑定项目、查看与操作个人待办、重置会话）。
2. 主控收尾：清理临时文件、升版打包 `dsh-bluebot@0.1.4` 与 `dsh-quick-config@0.1.0`，安装至独立 `runtime/dsh-home` 并做 `--dump-config` 与双插件 HTTP 冒烟验证。

**独立验收结果**

- `dsh-quick-config` 单测：**19/19 PASS**（264ms）；`spikes/s0-1-verify-base.ps1`：**14/14 PASS**。
- `dsh-bluebot` 全量单测：**53/53 PASS**（951ms）。
- `--dump-config` 确认 `dsh-bluebot` 与 `dsh-quick-config` 双插件均成功挂载。
- 实起 DSH Web 冒烟：`/dsh-quick-config/api/status`、`/dsh-bluebot/api/models`、`/dsh-bluebot/api/dm-sessions` 全部返回 `200 OK`。

**下一步**

- 用户双击 `start-bluebot.bat` → 先在独立「快速配置」面板填入 API Key 点击“保存并重启生效”（自动重启加载模型） → 再在「BlueBot 控制台 → 企微配置」配置企微凭据并体验「私聊对话」管理页面与企微端到端测试。

---

## 2026-12-08 Batch 2 完成完整 `dsh-bluebot@0.1.1` 插件交付、49/49 单测全绿与独立 `DSH_HOME` 安装核验

**做了什么**

1. 完成真机验证（S0-1 同机共存 PASS + S0-2 企微长连接抓真实帧，确认合并转发不推帧），实测证据落盘 `results/S0-1-coexistence.md`、`results/S0-2-frames.md`，关闭 Q17。
2. 派发第二批 3 路并行 Codex（`deepseek-v4.1-flash` + `high` + 3 分钟看门狗）：
   - **Codex-A**：交付 `lib/wecom.js`、`lib/tools.js`（6 个原子工具）、`lib/bridge.js` 与 `tests/wecom-bridge-tools.test.js`。
   - **Codex-B**：交付 `lib/http.js`（仅回环 + Host 校验 `/dsh-bluebot/api/*`）与 `lib/client.js`（48.8 KB 纯 ASCII 无 BOM，挂载 5 大管理面板）及 `tests/http-client.test.js`。
   - **Codex-C**：升级 `scripts/open-ui.ps1`（自动提取实时 `?token=...` URL、防过期 token）、更新 `profile/skills/feedback-summary/SKILL.md`（同步合并转发实测结论）、补全 `package.json`（`dsh.client.inject: ["@deepseek-ai/dsh-client-runtime"]`）与 `lib/index.js` 宿主装配。
3. 主控收尾：清理残留文件、修复 `http-client.test.js` 相对路径、按 `dsh-bluelink` 标准修复 `cordis.patch.yml` 的 `- insert:` 语法并升版 `0.1.1`，完成 `npm pack` 并安装至独立 `runtime/dsh-home`。

**独立验收结果**

- `spikes/s0-1-verify-base.ps1`：**14/14 PASS**。
- `cd dsh-plugins/dsh-bluebot; npm test`：**49/49 PASS**（756ms，0 失败；含 `client.js` 纯 ASCII 无 BOM、回环校验、零密钥回显、6 工具与审计、流式节流、9 分钟转主动推送、双端分层审批）。
- `node runtime/dsh-program/lib/bin.js plugin --profile web add dsh-plugins/dsh-bluebot-0.1.1.tgz`：**EXIT 0**。
- `--dump-config`：确认 `# == dsh-bluebot`（`- id: bluebot / name: dsh-bluebot`）与 `session-log-deepseek.enabled: false` 全部生效，零 `skipping` / `not found`。

**下一步**

1. 启动 `.\scripts\start-bluebot.ps1` 并执行 `.\scripts\open-ui.ps1` 打开实体图形界面，验收 5 大管理面板与一键快速配置模型。
2. 在图形界面配置企微 `BotID`/`Secret` 与管理员 `userid`、快速配置模型后，跑通端到端企微真机测试（S0-3 耗时评测、S0-4 跨群推送、S0-5 双端审批卡片）。

---

## 2026-12-08 M0-prep & M1-core 三路并行 Codex 离线交付与验收通过

**做了什么**

1. 确认 Q15，只读复制 `profile/quick-model-preset.txt`（自 BlueAgent）与 `profile/skills/office-doc-extract`（自 `.agents/skills`）。
2. 解决 Windows 非交互 `codex exec` 挂死根因：`~/.codex/config.toml` 默认 `windows.sandbox="elevated"` 在非交互子进程下阻塞于 `codex-windows-sandbox-service`，显式传 `-c 'windows.sandbox="unelevated"'`（仍保持 `--sandbox workspace-write`）后单命令 188ms 跑通。
3. 并行拉起 3 个零文件重叠的 Codex 任务（均指定 `deepseek-v4.1-flash` + `reasoning_effort=high`）并运行 3 分钟定时看门狗巡检（Codex-3 在 15 分钟硬上限时由主控及时终止并独立验收）：
   - **Codex-1（独立基座与启停脚本）**：交付根目录 `package.json`、`profile/patches/bluebot.patch.yml`、`scripts/{sync-assets,start-bluebot,open-ui}.ps1`、`spikes/s0-1-verify-base.ps1`、`docs/memory/results/S0-1-prep.md`，并完成 `runtime/dsh-program`（94,744 文件，0 个 `*.bak*`）只读实体化副本。
   - **Codex-2（5 核心 Skill + S0-2 探针 + S0-10 评测集）**：交付 5 个业务 `SKILL.md`（`project-record`、`project-notify`、`todo-tracker`、`feedback-summary`、`schedule-checkin`）；安装并核验企微官方 `@wecom/aibot-node-sdk` **1.0.7**；交付 `spikes/s0-2-wecom-probe.mjs`、`tests/eval/questions.yaml`（20 条）与 `run-eval.mjs`、`docs/memory/results/S0-10-prep.md`。
   - **Codex-3（`dsh-bluebot` 离线核心模块与单测）**：交付 `dsh-plugins/dsh-bluebot/` 骨架及 7 个纯 JS 模块（`config.js`、`logger.js`、`store.js`、`ratelimit.js`、`projects.js`、`quick-config.js`、`approvals.js`）与 7 个 `node:test` 测试文件。
4. 补齐 `.gitignore`（追加 `node_modules/`、`.npm-cache/`）并清理临时缓存。

**独立验收结果**

- `spikes/s0-1-verify-base.ps1`：**14/14 PASS**（退出码 0；6 个 Skill 均同步至 `runtime/dsh-home/skills/`；实测 `dsh` 入口为 `lib/bin.js`，`--dump-config` 确认 `session-log-deepseek.enabled: false`）。
- `node spikes/s0-2-wecom-probe.mjs --dry-run`：**EXIT 0**（`@wecom/aibot-node-sdk` 1.0.7，15 方法/15 事件全检通过，`.env` 凭据零明文泄露）。
- `node tests/eval/run-eval.mjs --validate`：**EXIT 0**（20 条评测集结构校验通过）。
- `cd dsh-plugins/dsh-bluebot; npm test`：**36/36 PASS**（608ms，0 失败）。

**重要发现**

- `dsh` 会从当前工作目录读取 `.env`，因此 `start-bluebot.ps1` 一律 `Push-Location $env:DSH_HOME` 后再启动。
- `@wecom/aibot-node-sdk` 1.0.7 枚举类型为 `text/image/mixed/voice/file/video`，无“合并转发”专属事件名，未知类型会进通用 `message` 事件（真机 S0-2 重点抓帧确认）。

**下一步**

1. 与用户集中执行一次约 5 分钟的真机验证：① 启动独立 `start-bluebot.ps1` 验证端口 `3090` 与同机 BlueAgent 共存（S0-1/Q17）；② 运行 `s0-2-wecom-probe.mjs` 在企微发私聊、群 `@`、合并转发与 `/whoami` 抓真实帧（S0-2/Q2）。
2. 真机抓帧后，立刻派下一批并行 Codex 完成 `lib/wecom.js`、`lib/bridge.js`、`lib/tools.js`、`lib/http.js` 与 `lib/client.js`（5 大前端管理面板）及 S0-3~S0-9 实测。

---

## 2026-12-08 规划 完成 v0.3 架构升级（独立 DSH Web + `dsh-bluebot` 插件 + 5 核心 Skill）

**做了什么**

1. 响应用户新意见（Skill 驱动业务、明确企微平台能力边界、基于 BlueAgent/DSH 前端与插件提供实体图形化管理界面），只读核查了本机 `%APPDATA%\npm\node_modules\@deepseek-ai\dsh` 0.2.2-rc.2 核心 `.d.ts`（`dsh-session`、`dsh-agent`、`dsh-tools`、`dsh-user-approval`、`dsh-api-session-controller`）、BlueAgent `AGENTS.md` §4C 及企微官方 Node SDK，并实测本机 Node `v24.19.0` 原生 `node:sqlite` 可用。核查结论落盘至 `docs/memory/results/2026-12-08-dsh-plugin-feasibility.md`。
2. 与用户对齐运行形态（形态 A：独立 DSH Web + `dsh-bluebot` 插件）、5 大图形管理面板、5 个核心业务 Skill，以及“基于 BlueAgent 修改”的落地粒度（粒度 1：复用 `dsh 0.2.2-rc.2` 基座、预设与纯 JS 插件范式，独立 `DSH_HOME` 与端口 `3090`，不克隆 C# 壳）。
3. 全量升级文档至 v0.3：
   - `docs/memory/decisions.md`：新增 ADR-016、ADR-017；将 ADR-001/002/003 标为“已取代”、ADR-010 标为“已废弃”、修订 ADR-014。
   - 新增 `docs/SKILLS_SPEC.md`：定义企微能力边界、6 个极薄原子工具契约与 5 个核心业务 Skill（`project-record`、`project-notify`、`todo-tracker`、`feedback-summary`、`schedule-checkin`）的触发话术与 Markdown 台账格式。
   - `docs/PRD.md`、`docs/PLAN.md`、`AGENTS.md`、`docs/memory/context.md`、`docs/memory/open-questions.md`、`.env.example` 全部同步至 v0.3。

**结果**

- 方案收口为纯 Node/JS DSH 原生生态，彻底取消 Python 跨进程桥接与独立 `tkinter` 弹窗；利用 `tools/pre-execute` 与 `approval/request` waterfall 原生闭环分层审批与手机/电脑双端同步审批（关闭 Q16 设计不确定性）。
- 识别出同机与 BlueAgent 桌面端 `DshConflictGuard` 冲突风险，新增 Q17 并纳入 M0 S0-1 优先实测。
- 仍未编写业务代码，未修改 `.env` 与 BlueAgent 仓库。

**下一步**

1. 用户确认 Q15（`dsh 0.2.2-rc.2` 基座与 `quick-model-preset.txt` 的只读复制方式）并同意启动 M0。
2. 启动 M0：从 S0-1（独立基座搭建 + 与 BlueAgent 同机共存测试）和 S0-2（`@wecom/aibot-node-sdk` 连通与合并转发/`@人` 抓帧）开始。

---

## 2026-12-08 规划 完成 v0.2 规划精确化与文档定稿

**做了什么**

1. 通读全套规划与记忆文档，识别出 v0.1 初稿与用户新诉求之间的 3 处核心断点（被动问答 vs 主动项目助理、BlueWork 账号/本机绑定耦合、PJW 保护规则冲突）。
2. 只读查阅 BlueAgent 快速配置设计文档 `E:\AI\Coding\Projects\BlueAgent\BlueAgent-Desktop\docs\BA-Desktop_一键快速配置工程实现_v1_20261114.md`，明确了可移植的配置链 ①/②、`quick-model-preset.txt` 与 `.credentials.yaml` `refs` 方案。
3. 与用户完成 3 轮结构化对齐（共 12 个核心决策问题），逐项收口并更新全部文档：
   - `docs/memory/decisions.md`：新增 ADR-011 至 ADR-015；将 ADR-004 标为“已取代，见 ADR-013”，修订 ADR-008/009。
   - `docs/memory/open-questions.md`：关闭 Q1、Q4、Q6、Q8–Q14，新增 M0 验证项 Q15、Q16。
   - `docs/PRD.md`：升级至 v0.2，重构产品定位、S1–S7 场景、F5 分层审批、新增 F13 项目工作台与台账及 F14 一键快速配置（CLI + `tkinter` 极简弹窗）。
   - `docs/PLAN.md`：升级至 v0.2，更新目录结构（新增 `setup/`、`workflow/`、`runtime/projects/`）、补充 M0 Spike 验证项（合并转发帧、群 `@人`、快速配置 patch 加载、跨群推送、分层审批），重排 M1–M5 里程碑。
   - 同步更新 `AGENTS.md`、`docs/memory/context.md`、`.env.example`。

**结果**

- v0.2 规划文档全部达成一致，无内部冲突；仍未编写任何业务代码。
- 通过 v0.1 暂不接外部业务系统（ADR-011）和分层审批降摩擦（ADR-013），大幅降低了首批交付复杂度并消除了 BlueWork 账号/部署机器耦合。

**下一步**

1. 用户确认 Q15（是否从 BlueAgent 只读拷贝 `quick-model-preset.txt` 脱敏模板）并授权启动 M0。
2. 启动 M0：从 S0-1（uv 环境与锁定）和 S0-2（企微连通 + 私聊/群 `@`/合并转发帧抓取）开始。

---

## 2026-12-07 规划 完成项目规划文档

**做了什么**

1. 读取交接文档，只读核查本机：BlueAgent 工程结构、`~\.dsh`、DSH 官方包依赖、Python 与 Node 版本。
2. 查官方资料：企微长连接文档、`wecom-aibot-sdk-python`、DeepSeek API、DeepSeek Harness 架构文档与 Python SDK 文档。结果见 `results/2026-12-07-research-findings.md`。
3. 写入：`AGENTS.md`、`docs/PRD.md`、`docs/PLAN.md`、`docs/memory/*`、`.env`、`.env.example`、`.gitignore`。

**结果**

- 方案定为"薄网关 + 官方 DSH Python SDK 引擎"（ADR-001，待 M0 验证）。这与用户初始要求"纯 Python 脚本"不同，原因见 `context.md` §4。
- 在本机没有找到现有企微长连接的实现代码，不能确定旧问题出在引擎还是接入层，M0 实测回答。
- 没有执行任何业务代码，没有连接企微，没有调用 DeepSeek API。

**偏差与注意**

- 用户给的 BotID 和 Secret 已写入 `.env`。该文件被 `.gitignore` 排除。仓库尚未 `git init`，初始化后提交前必须确认 `.env` 不在暂存区。
- 研究记录里企微官方文档（流式不支持与卡片组合）与 SDK 0.1.7（提供 `reply_stream_with_card`）不一致，已列入 S0-4。

**补充（同日，发现样板压缩包后）**

- `docs/BlueAYON_Vibe_Coding_Docs.zip` 是用户放入的 Vibe Coding 样板（5 个文件）。其中 `memory/steps_and_results.md` 记录了 3 次历史实验，已抄录到本文件末尾"历史实验"。
- 实验 1 给出了旧接入的基线：延迟 20 秒以上、上下文超限、幻觉、无法调用本地函数。已据此订正 PRD §1.2、§8.1 和 PLAN 的评测集。
- 该样板的 `AGENTS.md` 讲的是 BlueAYON 方案下的角色分工（BlueAgent、企微拦截器、DCC Copilot），与本项目范围不同，未采用。

**下一步**

1. 用户填写 `DEEPSEEK_API_KEY`（open-questions Q1）。
2. 用户确认开始 M0（需要创建 `pyproject.toml` 和 `spikes/` 脚本，属于代码编写，规划阶段不做）。
3. M0 从 S0-1 开始。

---

## 历史实验（2026-12-07 之前，摘自 `docs/BlueAYON_Vibe_Coding_Docs.zip` 的 `memory/steps_and_results.md`）

以下三条是用户早先的实验记录，原文为英文，这里转为中文，不是本次会话产生的数据。

### 实验 1：纯 LLM 企微机器人（Harness）

- 做法：通过一个开源的企微 Harness 接入 DeepSeek。
- 结果：失败。延迟 20 秒以上，上下文超限，出现幻觉，无法调用本地函数。
- 当时的纠正：放弃重型 Harness，改为轻量的自研 Python 脚本，用 OpenAI 兼容的流式输出加 Tool Calling。
- 注意：原文写的是"一个开源的企微 Harness"，没有写明是 DSH 还是其他项目。用户在本次对话中说"DeepSeek Harness 就是 BlueAgent"。两者是否同一个引擎不确定。

### 实验 2：Cookie 抓取企微文档做 RAG

- 做法：用会话 Cookie 写脚本批量下载企微文档。
- 结果：失败。高频的非人类访问模式触发公司 DLP 告警。
- 当时的纠正："单点触发"，只在聊天里出现文档链接时才抓取单个文档，加 5 到 12 秒随机延迟。
- 本项目的处理：不采用任何 Cookie 方案（AGENTS.md 红线 8）。

### 实验 3：自然语言更新任务状态（LUI）

- 做法：让用户告诉 AI 去改任务状态。
- 结果：好坏参半。创作者很难写出精确的指令，AI 偶尔幻觉出不存在的目标 ID。
- 当时的纠正：LUI + GUI 融合。AI 听自然语言抱怨，翻译成 JSON，发带【确认】【取消】按钮的卡片。
- 本项目的处理：保留"确认卡片"机制（PRD F5）。本期不接 BlueAYON。
