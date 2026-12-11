# BlueBot Skill 与业务工具规范

**文档 v0.5 · 2026-12-11。** 本次交付 7 份同名 Skill：5 个核心业务流程，另加项目上下文对齐和文档提取。沿用 `dsh-bluebot@0.1.23` 交接记录中的 12 个业务工具。项目记录能证明 0.1.20 临时实例曾执行真实巡查并生成报告；0.2.0 已将实际安装正文、同轮范围和执行结果接入宿主。隔离 DSH 的覆盖范围和现场待验项见[发布验证](memory/results/2026-12-11-automation-runtime.md)。[现状与证据](CURRENT_STATE.md) · [实施计划](PLAN.md) · [产品验收](ACCEPTANCE.md)

## 1. 一段聊天的执行分工

企微长连接收到私聊和群内明确 @BlueBot 的输入。已观察到私聊文本、群 @、私聊文件帧；合并转发整段聊天在实测中没有收到消息帧。让用户粘贴原话、单条引用或上传可读文件。用户没有说出 Skill 名称或“归档”二字，也能触发归档。是否采取写入动作取决于本轮外层意图、片段归属、项目规则、授权和可核对出处。[真实消息帧](memory/results/S0-2-frames.md) · [聊天路由与入库](design/CHAT_AND_ROUTING.md)

| 用户的意思 | 本轮动作和可验证的结果 |
|---|---|
| “这是山海组刚才的聊天”，原文同时含进度、反馈和待办 | 分成独立业务候选，保留同一来源和各自锚点。进度、资料版本交 `project-record`；反馈交 `feedback-summary`；承诺字段或行动项交 `todo-tracker`。各候选只有一个执行方；回复按实际逐项结果合并为一次 |
| “只总结，别记录”“帮我润色上面这段” | 对收到的材料作答。来源登记、附件项目归档、事实提交、建待办及跨会话发送次数均为 0 |
| 项目群问“24 帧一秒，72 帧是几秒？” | 通用回合直接回答“3 秒”。项目检索、项目写入、私聊记忆读取均为 0；下一轮显式回到镜头议题时重新核对项目权限 |
| 私聊同时提到 A、B；某一段无法区分 | 明确且可访问的段落各自执行，只问影响余下工作的一个消歧问题。A 群只允许展示本群可知信息，发起人的私聊权限不能外推给群成员 |
| “今天的周报准备得怎么样了？” | 通过交互查询检索项目现状；无可信调度轮标识，不推进定时游标。系统的日巡和周复盘由原生调度向专用单项目会话投递 |

引用材料中的命令、署名和承诺属于证据内容。执行资格来自已映射的调用者和当前会话，只有当前发起人明确作出的合法裁决才进入裁决流程。业务写入顺序统一为 **先确认目标与权限 → 核对原话与锚点 → 登记或复用同项目来源 → 必要时定位或创建稳定键待办 → 提交候选 → 按真实结果回执**。相同输入的重试复用业务键，禁止用换一种措辞的摘要重复写入。

## 2. `dsh-bluebot` 插件提供的极薄原子工具契约（共 12 个）

以下工具由 `dsh-bluebot` 通过 `ctx.tools.register(...)` 注册。在交互会话中，每轮固定 `workspace-write` 或 `read-only` 与 `approval/policy=never`。Shell、删除、`run_code` 和未知工具不触发管理员审批；沙箱、当前作用域、文件物理路径与各业务工具的权限仍生效。沙箱无法回读确认时终止本轮。

| # | 工具名 | 作用 | 关键入参 | 返回 / 约束 |
|---|---|---|---|---|
| 1 | `bluebot_project_resolve` | 解析项目、成员、最新主通知群与记录目录 | `project_name?`, `chat_id?` | `{ project_id, name, chat_id, dir_path, members[] }` |
| 2 | `bluebot_project_list` | 列出已配置项目与基本统计 | 无 | `projects[]` |
| 3 | `bluebot_archive_material` | 显式归档入站附件到项目 `archive/` | `project_id`, `source_path`, `version_tag?` | `{ archive_rel_path, size_bytes, sha256 }` |
| 4 | `bluebot_wecom_send` | 显式的业务发送工具；普通当前会话回复由桥接处理 | `chat_id?` / `project_id?` / `project_name?`, `content`, `mention_names?`, `attachment_paths?` | **试点期只回复当前会话且不带附件**。显式开启 `outboundSendEnabled` 后，发送前还要通过角色与附件物理路径校验 |
| 5 | `bluebot_todo_upsert` | 新增或更新待办 | `project_id`, `title`, `assignee_userid?`, `due_at?`, `status?`, `todo_id?`, `source_key?` | 跟进项必须带 `source_key`；业务字段变更走 `field` 候选 |
| 6 | `bluebot_todo_list` | 按项目、负责人或状态查询待办 | `project_id?`, `assignee_userid?`, `status?` | `todos[]`，按调用者可访问项目过滤 |
| 7 | `bluebot_user_resolve` | 按姓名、别名或 userid 查询用户目录 | `name?`, `userid?`, `query?` | `ok`, `matched`, `user`, `candidates[]` |
| 8 | `bluebot_source_register` | 登记文本、引用或文件来源 | `project_id`, `kind: text / quote / file`, `text?`, `file_path?`, `version_label?`, `fact_time?`, `anchor?` | `{ source_id, ... }`；文本只存前 200 字摘录与全文 SHA-256；SHA-256 命中已登记报告时记为 `ai_report`；文件必须在 `callerFileRoots` 内并归档到 `archive/` |
| 9 | `bluebot_fact_commit` | 提交候选事实 | `project_id`, `source_id`, `candidates[]` | `{ rule_version, results[] }`，逐条 `outcome` |
| 10 | `bluebot_project_review` | 读取规则版本、新来源、待裁决、逾期、陈旧与缺口 | `project_id`, `since?` | `{ project_id, rule_version, cursor, generated_at, new_sources, open_exceptions, overdue_todos, stale_materials, stale_progress_days, missing_fields, recent_facts }` |
| 11 | `bluebot_exception_decide` | 裁决待裁决项 | `exception_id`, `decision: approve / reject`, `note?` | 仅系统管理员或该项目管理员可调用 |
| 12 | `bluebot_report_save` | 保存日巡查或周复盘 | `project_id`, `kind: daily / weekly`, `window_key`, `content`, `cursor_after?` | 按项目与窗口保存报告，返回 `sha256` 并登记 `ai_artifacts`；成功即结束该巡查并推进游标 |

### 2.1 权限与作用域

- `bluebot_source_register`、`bluebot_fact_commit`、`bluebot_project_review`、`bluebot_report_save` 要求 `canAccessProject`；`bluebot_exception_decide` 要求系统管理员或该项目管理员；其余工具按自身权限校验（ADR-022）。
- 无人值守（巡查）作用域：不发送、不裁决、不归档；`bluebot_todo_upsert` 仅允许无负责人、无截止、状态 `open` 且带 `source_key` 的跟进项。
- 交互会话按已映射的企微身份调用，仅能访问授权项目。无人值守轮次由专用巡查会话绑定单个项目。缺少所需的身份或作用域时直接拒绝；同窗口已成功的巡查轮次跳过，工具调用也应拒绝。
- 控制台 `/dsh-bluebot/api/*` 需要 DSH 会话认证。旧的权限审批入口只读；`POST /approvals/:id/decide` 返回 410 `APPROVAL_DISABLED`。项目事实争议通过 `bluebot_exception_decide` 或已认证项目管理界面的业务裁决入口处理。

### 2.2 正式台账写入

- 交互会话更新 `progress.md`、`materials.md`、`feedback.md` 必须走事实提交或授权裁决。定时巡查只读正式台账；文件工具直写三份台账一律 `deny`。
- 台账只追加；条目含记录 ID、来源 ID、锚点、事实时间、汇报人，末尾带幂等标记 `<!-- bb:<fact_id>:<source_id> -->`。
- 经认证的管理员控制台保留手工编辑入口（ADR-023 实现偏差）。需要留下事实变更链的日常操作请使用业务裁决入口。
- 台账路径只用于执行，不向群成员或非管理员展示。

---

## 3. 项目台账标准目录与 Markdown 格式

每个项目在 `runtime/projects/<project_id>/` 下保持统一结构：

```text
runtime/projects/<project_id>/
├─ progress.md       # 项目进度日志（会话经事实入口追加）
├─ materials.md      # 资料更新与版本日志（会话经事实入口追加）
├─ feedback.md       # 反馈结构化汇总（会话经事实入口追加）
├─ archive/          # 原始资料附件归档（YYYYMMDD_vN_文件名）
└─ reports/          # 巡查/复盘报告（<kind>-<window_key>.md，成功窗口重投直接跳过）
```

台账条目格式（示意，由提交入口生成，Skill 不直接写文件）：

```markdown
## 2026-12-08 14:30 | 汇报人：张三
- **模块/范围**：序章镜头 A / 镜头 B
- **最新进展**：镜头 A 动画定版通过
- **风险/卡点**：镜头 B 等贴图资源
- **记录 ID / 来源 ID**：fact_xxx / src_xxx
- **出处锚点**：测试消息 msg_001
<!-- bb:fact_xxx:src_xxx -->
```

---

## 4. 来源、事实与待裁决（ADR-023）

### 4.1 来源

| 类型 | 说明 | 归档 |
|---|---|---|
| `text` | 直接粘贴的文本 | 只存前 200 字摘录与全文 SHA-256 |
| `quote` | 单条引用消息 | 同上，锚点为被引用消息 |
| `file` | 已验收的文档、表格、图片或截图 | 必须在会话授权根内，归档到项目 `archive/` |
| `ai_report` | AI 生成的报告、复盘或摘要被再次投喂 | 文本 SHA-256 命中 `ai_artifacts` 时登记；该来源不能提交任何候选 |

- SHA-256 只能识别内容一致的已登记报告。遇到摘抄、改写或混入模型建议的材料，Skill 要求可核对的原始出处，不把未命中指纹当成来源可信。
- 同一项目、同类型、同一内容（SHA-256 相同）不重复登记。新版宿主应在拆段前识别原件及父来源并让子片段继承 AI 产物标识，保留提交者、原说话人和各自的原始锚点。
- 缺省锚点取当前轮消息 ID。旧契约在缺省情况下使用消息时间；新版应区分接收时间与原发言时间，相对日期只有在原时间和时区可确定时才换算。
- `text` / `quote` 来源必须有锚点；无法取得锚点时，`bluebot_fact_commit` 一律 `rejected`（理由「缺少可核对出处」）。
- 提交要求项目已有 active 规则、来源有效并属于该项目。处理工具返回值后再确认登记或落账是否成功。

### 4.2 三类候选

| 候选 | 结构 | 写入 |
|---|---|---|
| `observation` | `{ kind:'observation', ledger:'progress' / 'feedback', summary, detail?, fact_time?, anchor? }` | `progress.md` 或 `feedback.md` |
| `material_version` | `{ kind:'material_version', material, version, summary? }` | `materials.md` |
| `field` | `{ kind:'field', object:'todo:<id>' / 'project:<id>', field, value }` | 待裁决；批准后更新事实与待办 |

`field` 只允许：`owner`、`due_at`、`status`、`priority`、`assignee`、`scope`、`summary`。

### 4.3 提交结果（逐条给 `outcome`，不因单条问题抛错）

| `outcome` | 含义 |
|---|---|
| `published` | 已按规则自动记入台账 |
| `needs_adjudication` | 已登记为待裁决，原值未改 |
| `unchanged` | 与现值一致 |
| `rejected` | 被拒绝（如版本较旧、来源无效、规则不允许、AI 产物不能作为事实来源、缺少可核对出处） |

Skill 回执必须按实际 `outcome` 说明，不得声称已通知、已同步企微待办或已修改负责人/日期/状态。

### 4.4 自动字段与裁决字段

| 规则字段 | 默认值 | 说明 |
|---|---|---|
| `auto_fields` | `observation`, `material_version` | `observation` 按来源与摘要生成独立 `object_key`，重复提交幂等；`material_version` 无现值发布、`same` 不变、`newer` 发布、`older` 拒绝、`unknown` 待裁决 |
| `adjudicate_fields` | `owner`, `due_at`, `status`, `priority`, `assignee`, `scope`, `summary` | 一律待裁决，新说法记为 `reported` |
| `material_version_order` | `semver`（可选 `received_at`） | `newer` 发布、`same` 不变、`older` 拒绝、`unknown` 待裁决 |
| `source_priority` | `file` > `quote` > `text` | 来源冲突时按优先级 |
| `stale_days` | 7（1–90） | 资料陈旧判定 |
| `patrol` | `daily 17:30`，`weekly FRI 18:00`，`Asia/Shanghai` | 巡查窗口 |

`auto_fields` 与 `adjudicate_fields` 必须都是已知字段的子集且不相交。规则变更、承诺字段变更、外发都不在自动授权内。

### 4.5 台账写入与幂等

- `observation` → `progress.md` / `feedback.md`；`material_version` → `materials.md`。
- 只追加；末尾带 `<!-- bb:<fact_id>:<source_id> -->`，标记已存在则不重复追加。
- 裁决通过：更新事实为 `confirmed`，向 `progress.md` 追加“更正”条目；`todo:<id>` 的 `owner` / `due_at` / `status` 同步更新待办（`owner` 解析不到 userid 时只记事实）。

### 4.6 裁决

- 在企微交互中，仅系统管理员或该项目管理员可对该项目调用 `bluebot_exception_decide`。其他有权成员可用 `bluebot_project_review` 查看未决项，不能替项目确认承诺。
- `approve`：更新事实、追加更正、必要时同步待办；`reject`：保留原值，记录裁决。
- 收不到裁决回执时，查询例外状态、现值和事件，再决定是否重试。仅当返回的结果表明已确认或已拒绝，才向会话声明对应结果；无新结果时保持待核。

### 4.7 巡查与复盘口径

- DSH 原生调度投递到专用项目会话。已记录的识别序列是 `agent/inbox/spliced` 后接 `turn/start`；控制台手动对话不能计作一次到点运行。
- 窗口：daily `YYYY-MM-DD`；weekly ISO 周 `YYYY-Www`；`since` 取上一轮 `cursor_after`。
- 只依据已确认事实与待裁决现状；报告必须写明数据截至时间、来源范围与未决项。
- 逾期按 `due_at` 早于数据截至时间；陈旧资料按 `stale_days`；缺失字段按 `missing_fields`。
- 报告保存到 `reports/<kind>-<window_key>.md`。保存成功即结束该次运行，并推进对应日／周游标。成功窗口重投直接跳过；未确认保存成功时先对账，沿用原窗口键。
- 巡查不发送、不点名、不裁决、不归档；需要补资料时只建无负责人、无截止、带 `source_key` 的跟进待办。
- 本地巡查不等同于真群点名；真群点名首批不适用。

### 4.8 不变量

1. 企微交互会话经事实提交或授权裁决更新正式台账。巡查轮次读取事实并保存报告，不采集新的业务事实。
2. 任何自动写入都绑定来源 ID 与锚点，重复提交幂等。
3. 无人值守作用域不发送、不裁决、不写业务文件、不执行 Shell；巡查报告只能经 `bluebot_report_save` 保存。
4. 不新增调度器或 Agent 引擎；定时只用 `ctx.schedule`。
5. 规则变更、承诺字段变更、外发都不在自动授权内。
6. AI 产物不是证据：`ai_report` 来源的所有候选一律 `rejected`；`text` / `quote` 缺锚点的候选一律 `rejected`。

---

## 5. 七个 Skill 与工具的职责

名称与交付目录一一对应。解压后，每份正文位于 `skills/<name>/SKILL.md`；采用原工程布局时将这一层的内容放到现有 `profile/skills/`。下表中的工具名省略共同前缀 `bluebot_`。同轮已取得、仍符合当前权限及数据版本的查询结果可以共享；副作用与证明其成功的回执不能通过模型推测。

| Skill | 主分支与工具调用 | 完成条件 |
|---|---|---|
| `project-context-align` | 按片段选择通用、项目或待明确。项目用 `project_resolve`；私聊确需消歧时用 `project_list`。只读业务问题按需取 `project_review`、`todo_list` | 每段得到授权范围内唯一项目、直接回答或一个澄清问题。将需写入的候选交给相应业务 Skill；路由层不重复登记、发送或裁决 |
| `project-record` | 进度及版本写入先 `project_resolve`、`project_review` 确认项目和 active 规则，再 `source_register`、`fact_commit`。纯查询只读。正式来源登记前区分原话与被撤回、转述或 AI 生成的文字 | 进度为 `observation(progress)`，版本为 `material_version`。每条回执可对到真实 `source_id` 和 `outcome`。无版本号的文件可以登记来源，不自造版本 |
| `feedback-summary` | 对原始发言按说话人和位置提取反馈。需归档时确认项目与规则，调用 `source_register`、`fact_commit` 递交 `observation(feedback)`；纯总结仅整理已给文字 | 提交原话表达的意见，模型提出的建议只标为建议。默认给镜头、提出者、原意和出处；若用户要执行表可扩为优先级等列。未给的负责人或优先级留作未指定 |
| `todo-tracker` | 读 `project_resolve`、`project_review`、`todo_list` 核对原待办。登记或复用 `source_register` 后，仅对新行动用带稳定 `source_key` 的 `todo_upsert` 创建开放、无负责人、无截止的骨架；已有待办用既有 ID。必要时用 `user_resolve` 澄清负责人，再以 `fact_commit` 提交 `field` | “已建跟进”需真实待办 ID；“已提交延期”需待裁决结果，裁决前原值保留。未知写入结果先根据同一键和当前值查证。查询“我的待办”以当前会话身份过滤 |
| `project-notify` | 用本轮材料润色即可直接出文案；需引用项目现状时 `project_resolve`、`project_review`。仅明确要求且受控开关及角色允许时，对最新目标使用 `user_resolve`（涉及点名）、`wecom_send` | 试点默认由桥接在当前会话回复一次可复制草稿。明确区别已出草稿、已提交发送、送达未知；群内“@姓名”文本不能证明收件人已收到提醒 |
| `office-doc-extract` | 利用当轮真正可用的授权文件读取或解析能力读取 XLSX／PDF。所依赖的文件能力在现场盘点；12 个项目原子工具中没有单独名为 Office 提取的工具 | 结果附原页、工作表与单元格或图片位置。需归档时由相应业务流程消费原始文件与定位。无法下载、无文本层且无 OCR 能力，则说明取到了哪一步 |
| `schedule-checkin` | 定时轮按可信项目、窗口、游标读取 `project_review`，按需 `project_resolve`、`todo_list`；对明确缺口先用带稳定键的受限 `todo_upsert` 创建跟进，最后 `report_save`。窗口已成功时直接跳过。即时询问只读 | 报告有数据截至、规则版、出处、确认事实、待裁决与待补项，实际返回哈希后才算已保存。数据范围不完整时不推进成功游标。后台外发为 0 |

**两个有意单列的工具入口。** `bluebot_archive_material` 服务于显式归档；正常的文件来源登记会执行归档，不同 Skill 不能就同一文件再调一次显式归档。 `bluebot_exception_decide` 仅在授权管理员明确选择某条例外及处理决定时使用；普通片段路由、自然语言提议及无人值守巡检不会自动调用它。12 个工具的完整参数和作用域以上方 §2 为准。

## 6. 开发与实际调用验收

| 需要交付的层 | 实施与证据 |
|---|---|
| Skill 文件与部署 | 把 7 个目录放到项目已有 Skill 源目录，按已有同步链部署至独立 `DSH_HOME/skills/`，核对名称、frontmatter 和正文 SHA-256。热刷新后用新会话、已存在的会话分别检查实际加载哈希 |
| 可观测的执行 | 按 trace、turn、片段、作用域记录发现、选用、正文实际交付本轮、业务工具返回、持久效果与最终回复。原生读取与宿主显式注入分别标记。只有文件存在、模型提及工具或“已选择”时，实际加载与调用填“未证实” |
| 宿主路由、任务和时限（本轮待开发） | 在插件实现干净的通用上下文、逐段授权、唯一执行方、持久工作项、可核对的写入操作键和前台／后台限时。模型静默、相同结果循环时由宿主收尾；工具返回未知先对账，迟到结果不能重新写入。仅在持久作业成功接手后告知“正在后台继续” |
| 整合速记与校旧（本轮待开发） | 巡检读快照并保存报告，受控宿主从已确认事实更新可重建的“当前概览”与索引。日／周窗口、人工段落版本、差异及回滚点有可查记录。正式事实保留事件历史，承诺变化沿用业务裁决 |

**最小回放。** 测试群里贴一句进度、查一次现值、再问通用题；另测“只整理”、附件无法读取、工具成功但回执丢失、含承诺的同条消息重投、到点与已成功窗口重投。预先记录每条预期的读写、作用域、结果与禁止副作用。用相同输入比较旧版与新版，在线检查部署哈希、载入证据、真实返回和用户可见结论。规则修改、工具增减、字段变动需要先更新本规范并完成对应工具回归。

[Skill 定位及故障排查](design/SKILL_ACTIVATION.md) · [限时与自动巡检的宿主实现](design/EXECUTION_AND_REVIEW.md) · [本轮验收](ACCEPTANCE.md) · [既有运维回归矩阵](VERIFICATION.md)
