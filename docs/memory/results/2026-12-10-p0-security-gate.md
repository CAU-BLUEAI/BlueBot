# 2026-12-10 P0 安全准入与 P1 计量基线（离线部分）

范围：按 `plans/gleaming-gorge-puffin.md` 执行 P0 前四项与 P1 第一项的离线部分。未启动服务，未改 `runtime/dsh-home`，未做企微真机验证。

## 改动

1. **控制台 API 认证**（`dsh-plugins/dsh-bluebot/lib/http.js`）
   - `/dsh-bluebot/api/*` 原先只有 Host/Origin 校验，局域网内任意机器可直接调用（含改管理员、改企微 Secret、审批决定）。
   - 现改为必须通过 DSH 自带 `ctx.get('connection').requestRejection(req)`：401/403 直接拒绝；服务缺失返回 503 `CONSOLE_AUTH_UNAVAILABLE`。
   - 审批决定不再信任请求体 `actor`，审计固定记 `console`。
2. **会话权限固定**（新增 `lib/session-policy.js`，接入 `lib/bridge.js` `_acquireDshAgent`）
   - 每轮在新建、恢复、热复用三种会话上读取 `ctx.sandboxPolicy` 与 `ctx.approval` 的有效值，不符合 `workspace-write`/`read-only` 时追加 `sandbox/mode`、`approval/policy` 事件并回读校验。
   - 服务缺失、会话不能记录事件、回读不一致时整轮拒绝（`无法确认会话权限，已拒绝执行`）。
3. **工具门禁与双端审批接入**（新增 `lib/tool-scope.js`，`lib/bridge.js`）
   - 在 `agent.ctx` 注册 `tools/pre-execute` 与 `approval/request`（不带 `global`，只作用于 BlueBot 会话）。
   - 分类：`bluebot_*` 放行；Shell、删除、未识别工具返回 `ask`；DSH 文件工具（`read`/`read_image`/`write`/`edit`/`str_replace_editor`/`glob`/`grep`/`apply_patch`）按会话授权根做物理路径校验（含目录联接），越界返回 `deny`。
   - 会话授权根：会话工作目录、调用者可访问的项目目录、私聊本人记忆目录。轮次结束后清空作用域，之后任何工具调用均拒绝。
   - `ask` 走现有 `ApprovalCoordinator`：企微卡片发首位管理员、前端队列同步；批准映射 `allowed-once`，拒绝/超时映射 `rejected`，中止映射 `cancelled`。
   - 企微卡片点击校验 `from.userid` 必须在 `adminUsers`，否则不接受并记审计。
4. **原子工具收敛**（`lib/tools.js`）
   - 无映射会话身份时读写、发送、归档全部拒绝；项目查询与待办列表按调用者可访问项目过滤。
   - 试点默认关闭主动外发：`bluebot_wecom_send` 仅可回复当前会话且不带附件；`config.outboundSendEnabled`（`BLUEBOT_OUTBOUND_SEND`）显式开启后恢复原角色校验，并在发送正文前校验附件路径。
   - `bluebot_archive_material` 校验来源路径在会话授权范围内。
5. **轮次计量**（`lib/bridge.js`、`lib/store.js`、`lib/http.js`）
   - 每轮生成 `trace_id`，记录 `turn.first_feedback_ms`、`turn.first_content_ms`、`turn.total_ms`、`turn.outcome`、`turn.duplicate`；起点为入站时刻（单调时钟），终帧发送失败或限流记为失败。
   - `turn.outcome` 取值：`completed`、`no_output`、`final_not_sent`、`background`、`cancelled`、`blocked`、`failed`。
   - `/status` 新增 `latencyByMetric`（三段分别统计）与 `outcomes`（按结果计数），原 `p50`/`p95` 改为总耗时口径。
6. **清理**：删除未接入 DSH 的 `bridge.handlePreExecute` 与 `approvals.classifyToolCall`（旧分类器只看全局根目录、不做物理路径校验）。

## 独立验收

- `node --test dsh-plugins/dsh-bluebot/tests/*.test.js`：**104/104 PASS**（基线 77；新增会话策略 5、工具范围 6、HTTP 认证 1、状态分项 1、存储计量 1、桥接门禁/计量/复核修复 13，并更新既有 DSH 路径夹具）。
- `node tests/eval/run-eval.mjs --validate`：EXIT 0。
- `npm --prefix dsh-plugins/dsh-quick-config test`：19/19 PASS。

- `powershell -NoProfile -ExecutionPolicy Bypass -File ./spikes/s0-1-verify-base.ps1`：**PASS（20 项）**；7 个 Skill 同步、`start-bluebot.ps1 -DryRun` 绑定 `10.9.2.43:3090`、`open-ui.ps1 -DryRun` 通过，未启动常驻服务。

## 独立复核（2026-12-10）发现并已修复

1. `apply_patch` 的 `*** Delete File:` 行若带缩进，旧解析不识别为删除，会被直接放行；现按 DSH 解析器行为先 trim 再判断。
2. `approval/request` 监听器原先排在 DSH 内置应答者之后，BlueBot 会话在控制台打开时可能被内置界面应答者抢先批准；现两个门禁监听器都以 `prepend: true` 注册。
3. 原子工具的身份改为只从映射会话推导，调用上下文里的 `userid`/`actor` 不再参与管理员判定。
4. 会话范围（群/私聊）统一以会话键前缀判定，避免无 `chattype` 但带 `chatid` 的帧被当成私聊而获得本人记忆目录。
5. 被门禁拦截或中途报错但已有部分输出的轮次不再记为成功（结果记 `blocked`/`failed`）。
6. `close()` 现在关闭审批协调器（待审立即按拒绝结算），关闭后不再接受新的入站消息。
7. 终帧发送期间不再触发转后台，避免发两个终帧并把结果记成后台成功。
8. 企微审批卡片发送失败写入审计 `approval.wecom_card_failed`。
9. 工具参数只为本轮需要审批的调用缓存。
10. `bluebot_user_resolve` 需要会话身份；非管理员只能查到与自己共享项目的成员，且不返回备注。

复核确认无问题的部分：会话策略与 DSH 的 `overrideOf`/`append` 契约一致；`agent.ctx` 作用域不会影响其他 DSH 会话；`tools/pre-execute` 决策形状与流水线一致；控制台认证的 `requestRejection` 与 503 失败关闭正确；审批不会被重复执行；路径校验与 DSH 的 realpath 规则一致；计量不会把结果行混进时延统计。

## 未完成 / 下一步

1. 真机窗口（单 BotID 单连接）：企微真实答复、归档会话恢复、`ask` 实际触发双端审批、拒绝/超时/断网、无权点击、跨项目读取拒绝。
2. P1 第二项：评测集按通路、角色、副作用标注并导入真机结果。
3. P2 起：规则、自动落账、巡查与复盘；Skill 中默认通知步骤需同步调整（当前会被试点外发限制拦下）。
4. 未打包安装：`runtime/dsh-home` 仍是 `0.1.16`，本次源码改动尚未生效。

## 已知限制

- 控制台审批人只能确认“持有 DSH 会话”，没有逐人身份；企微卡片是唯一逐人核验渠道（见 open-questions Q20）。
- `approval/request` 只带 `callId`，卡片上的参数取自门禁缓存的同一次调用；缓存缺失时卡片不显示参数。

## 基线（2026-12-10，SHA-256 前 16 位）

- 运行环境：Node `v24.19.0`；DSH 程序体 `runtime/dsh-program` `0.2.2-rc.2`（`dsh-tools`/`dsh-user-approval`/`dsh-sandbox-policy` 同版本）；企微 SDK（安装副本）`1.0.7`。
- 插件版本：源码 `0.1.16`，安装副本 `runtime/dsh-home/profiles/web/node_modules/dsh-bluebot` `0.1.16`（**源码已改、安装副本未更新**）。
- 源码与安装副本一致的 lib 文件：`client.js`、`logger.js`、`projects.js`、`quick-config.js`、`ratelimit.js`、`wecom.js`。
- 源码已改、安装副本仍是旧版：`approvals.js`、`bridge.js`、`config.js`、`http.js`、`index.js`、`store.js`、`tools.js`。
- 安装副本中不存在：`session-policy.js`、`tool-scope.js`。
- 打包注意：版本号未升，下次 `npm pack` 会覆盖 `dsh-plugins/dsh-bluebot-0.1.16.tgz`，打包前应先升版本。
