# 2026-12-10 P2–P5 实现、安装与验证记录

范围：按 `plans/gleaming-gorge-puffin.md` 完成 P2（规则/来源/事实/裁决）、P3（原生定时巡查与复盘）、P4（离线回归）、P5（打包安装、运维脚本与手册）。真机企微验证与 7 天灰度未做。

## 1. 交付内容

| 模块 | 文件 | 要点 |
|---|---|---|
| 规则 | `lib/rules.js` | 默认规则、校验、版本比较、巡查窗口键、术语规范化 |
| 存储 | `lib/store.js` | 新表 `project_rules`/`sources`/`facts`/`fact_events`/`exceptions`/`patrol_runs`/`ai_artifacts`；`todos.source_key`；规则版本、来源去重、事实与事件、例外幂等、巡查运行与游标、AI 产物指纹 |
| 事实 | `lib/facts.js` | 来源登记（文本摘录 + SHA-256；文件归档）、三类候选提交、四种结果、台账只追加 + 幂等标记、裁决、复盘快照、报告保存 |
| 工具 | `lib/tools.js` | 12 个原子工具（新增 `source_register`/`fact_commit`/`project_review`/`exception_decide`/`report_save`，`todo_upsert` 增 `source_key`）；无人值守作用域限制 |
| 门禁 | `lib/tool-scope.js` | 正式台账直写 `deny`；无人值守作用域 `ask`→`deny`、写操作 `deny` |
| 巡查 | `lib/patrol.js`、`lib/bridge.js` | 专用会话 `bb-patrol-<项目>-<daily|weekly>`、`ctx.schedule` 任务（按标题幂等）、`schedule/resolve-agent` 接管、轮次作用域、运行记录 |
| 接线 | `lib/index.js` | 事实 API、巡查控制器、心跳、工具 `getSessionTurn`、关闭顺序 |
| 运维 | `lib/heartbeat.js`、`lib/logger.js`、`scripts/{run-bluebot,install-task,uninstall-task,backup,restore}.ps1`、`docs/RUNBOOK.md` | 心跳区分企微在线/模型可用/最近一轮结果；日志 20MB×10；计划任务包装（退出码 3 不重试）；一致性备份与恢复 |
| 界面 | `lib/client.js`、`lib/http.js` | 规则、待裁决、复盘、报告接口；项目详情新增「项目规则」「待裁决」两块 |
| Skill/文档 | `profile/skills/*`、`docs/{PRD,PLAN,SKILLS_SPEC}.md`、`AGENTS.md` | 改为「登记来源 → 提交候选 → 按结果回执」；12 工具；v0.4 |

契约见 ADR-023（含第 9 节补充：AI 产物来源一律拒绝、缺锚点拒绝）。

## 2. 独立验收

- 插件单测：**158/158 PASS**（`node --test dsh-plugins/dsh-bluebot/tests/*.test.js`）。
- `node tests/eval/run-eval.mjs --validate`：EXIT 0；`dsh-quick-config`：19/19 PASS。
- `spikes/s0-1-verify-base.ps1`：**PASS（30 项）**。
- 端到端试点用例 `tests/e2e-pilot.test.js`：投喂→自动落账→跨入口查询→旧版本拒绝→承诺变更待裁决→非管理员拒绝→管理员裁决生效→报告回灌被拒→试点零外发→规则换版→巡查只建跟进待办。

### 真实 DSH 实例验证（临时端口 3094，无企微凭据）

- 插件事件：`plugin/ready`、`bridge/attached`、`tools/registered`、`approval/available`、`http/registered`、`patrol/attached`、`workspaces/attached`；心跳文件正常写入。
- 控制台 API：无 DSH 会话 cookie → 401；token 交换后 → 200；`/status` 含 `latencyByMetric` 与 `outcomes`；规则、待裁决、复盘、报告接口返回正确；非法规则 → 400 `RULES_INVALID`；不存在的例外 → 404。
- 巡查任务：激活规则后 `patrol.task_created`（daily/weekly），任务写入 DSH `storages/schedule.json`。
- **真实到点触发**（13:23 Asia/Shanghai，临时项目 p4）：调度投递 → 巡查会话 `turn/start` → 模型调用 `bluebot_project_resolve`、`bluebot_project_review`、`bluebot_report_save`（门禁均为 allow）→ 报告 `reports/daily-2026-12-10.md`（含「数据截至」）→ `patrol_runs.status = succeeded`；企微发送 0 次。
- 安装：`dsh-bluebot@0.1.20` 已装入 `runtime/dsh-home/profiles/web`，19 个 lib 文件与源码 SHA-256 一致；7 个 Skill 已同步。

## 3. 集成中发现并修复的问题

1. `ctx.get('schedule')` 在未注入的作用域抛错，导致桥接挂载失败；改为分别从桥接作用域取 `agents`、从 schedule 作用域取 `schedule`。
2. `ctx.schedule.create` 的 timing 必须嵌套（`{kind:'daily', daily:{time,time_zone}}`），扁平结构被 `invalid_rule` 拒绝。
3. 重启后巡查会话已持久化，`agents.create` 抛 `SessionAlreadyExistsError`；改为 `get → resume → create`，并在恢复前解除归档。
4. 巡查 Agent 未选模型，到点轮次以 `no provider/model` 结束；创建/恢复时传入 `agentOptions` 并应用模型。
5. DSH 的定时投递在会话日志里是 `agent/inbox/spliced` + `turn/start`，不是 `user/message`；巡查轮次识别改为该序列，控制台手动轮次不开巡查运行。
6. 归档根目录：来源文件在项目目录内时旧算法把项目目录当根导致归档失败；改用物理 projectsRoot，公共工作区来源先暂存到项目 `inbox/`。
7. 待裁决项的「现值」原先为空；`todo:<id>` 字段无事实时回落到待办当前值。
8. 入站附件原先不落盘；现在保存到会话工作区 `inbox/` 并在提示中给出路径（企微真实下载未验证）。

## 4. 偏差与已知限制

- 控制台仍允许管理员直接编辑台账（可信管理入口）；AI 与定时会话只能经提交/裁决入口。ADR-023 不变量 1 已按此表述。
- 巡查轮次 `skip`（同窗口已成功）时门禁拒绝所有工具。
- 文本来源摘录 200 字 + 全文哈希；不存全文。
- 规则版本行同时暴露 `rules`（对象）与 `rules_json`（原始字符串）。
- 临时实例验证期间，第一次启动因 `BLUEBOT_REPO_ROOT` 路径不存在回退到真实仓库，**短暂建立了企微长连接**（约 20 秒，无入站消息）；发现后立即停止并改用隔离路径。期间无其他实例在运行。
- 真实企微路径（私聊/群聊答复、审批卡片、附件下载）与 7 天灰度未验证。
- 计划任务仅做 `-DryRun` 校验，未注册开机任务。
- 界面新增两块仅做了结构与接口验证；浏览器像素级检查需要打开内置浏览器面板。

## 5. 下一步

1. 真机窗口：企微真实答复、归档恢复、双端审批、越权拒绝、附件下载、巡查报告落盘。
2. 打开内置浏览器面板后做控制台像素级检查（规则/待裁决两块、换行与溢出）。
3. 灰度：测试群 → 4 人白名单 ≥7 天；确认后再注册开机计划任务。
