# S0-10 prep：Codex-2 交付记录（5 大 Skill + S0-2 探针 + 评测集）

- 日期：2026-12-08
- 角色：Codex-2（5 大核心业务 Skill + M0 企微探针与评测集）
- 范围：仅限专属文件；未改 `dsh-plugins/`、`scripts/`、`profile/skills/office-doc-extract/`、`.gitignore`
- **一句话结论**：5 个 Skill 结构自检全过；官方 SDK v1.0.7 实际导入与 15 个方法核查全过；探针 `--dry-run` 退出 0；评测集 20 条校验通过、负向用例能报错。
- **未做**：未连真实企微（红线要求）；P50/P95 时延、合并转发/群 @ 人物真实字段、`enter_chat` 欢迎语实发均待主控统一真机安排。本文件所有结论均为**离线/契约级**，不是真机验收。

---

## 1. SDK 安装与版本（实测）

| 项 | 结果 |
|---|---|
| 安装命令 | `npm install @wecom/aibot-node-sdk`（`spikes/`；`package.json` `type: module`） |
| SDK 版本 | **1.0.7** |
| 传递依赖 | `ws` 8.23.1、`axios` 1.22.0、`eventemitter3` 5.0.4 |
| 顶层安装包数 | 29（`node_modules` 合计 3,809,451 字节） |
| lock 文件 | `spikes/package-lock.json`，lockfileVersion 3，声明 `"@wecom/aibot-node-sdk": "^1.0.7"` |

npm 环境注意（复现用）：本机设置了 `NPM_CONFIG_OFFLINE=true`，且默认缓存目录 `C:\Users\helinming\AppData\Local\npm-cache` 在工作区沙箱外写入报 `EPERM`。安装时用了：

```powershell
$env:NPM_CONFIG_OFFLINE='false'
$env:NPM_CONFIG_CACHE='E:\AI\Coding\Projects\BlueBot\spikes\.npm-cache'
npm install @wecom/aibot-node-sdk --no-audit --no-fund
```

## 2. SDK 导出与实际 API（从 1.0.7 `dist` 与运行期导入双重核实）

运行期导入由 `spikes/s0-2-wecom-probe.mjs --dry-run` 完成（`sdk_loaded` / `sdk_exports` / `sdk_enums` / `dry_run_ok` 三行日志）。

### 2.1 导出

- 默认导出 `AiBot`（含 `.WSClient`）。
- 命名导出：`WSClient`、`WeComApiClient`、`WsConnectionManager`、`MessageHandler`、`DefaultLogger`、`WSAuthFailureError`、`WSReconnectExhaustedError`、`generateReqId`、`generateRandomString`、`decryptFile`、`WecomCrypto`、`decodeEncodingAESKey`、`pkcs7Pad`、`pkcs7Unpad`。
- 枚举：`MessageType`（text/image/mixed/voice/file/video）、`EventType`（enter_chat/template_card_event/feedback_event/disconnected_event）、`TemplateCardType`、`WsCmd`。
- 构造参数 `WSClientOptions`：`botId`、`secret`、`scene?`、`plug_version?`、`reconnectInterval?`、`maxReconnectAttempts?`、`maxAuthFailureAttempts?`、`heartbeatInterval?`、`requestTimeout?`、`wsUrl?`、`wsOptions?`、`maxReplyQueueSize?`、`logger?`。

### 2.2 `WSClient` 方法核查（15/15 存在）

| 方法 | 签名要点 |
|---|---|
| `connect()` | 返回 `this`，支持链式调用 |
| `disconnect()` | 主动断开，置 `isManualClose` 阻止重连 |
| `reply(frame, body, cmd?)` | 透传 `headers.req_id` |
| `replyStream(frame, streamId, content, finish?, msgItem?, feedback?)` | 流式回复，Markdown，末帧 `finish=true` |
| `replyStreamNonBlocking(...)` | 上一条同 `req_id` 未 ack 时返回 `'skipped'`；`finish=true` 不跳过 |
| `replyWelcome(frame, body)` | 仅 `enter_chat` 帧，**须 5 秒内**；body 为 text 或 template_card |
| `replyTemplateCard(frame, card, feedback?)` | 回复模板卡片 |
| `replyStreamWithCard(frame, streamId, content, finish?, options?)` | 流式 + 卡片组合 |
| `updateTemplateCard(frame, card, userids?)` | 仅 `template_card_event` 帧，5 秒内，`task_id` 须一致 |
| `sendMessage(chatid, body)` | 主动推送 Markdown / 模板卡片 / 媒体，不需回调帧 |
| `uploadMedia(fileBuffer, options)` | 三步分片上传（单分片 ≤512KB、≤100 片） |
| `replyMedia(frame, mediaType, mediaId, videoOptions?)` | 被动回复媒体 |
| `sendMediaMessage(chatid, mediaType, mediaId, videoOptions?)` | 主动发送媒体 |
| `downloadFile(url, aesKey?)` | AES-256-CBC 下载解密，返回 `{ buffer, filename }` |
| `hasPendingReplyAck(frame)` | 流式场景判断是否积压 |

另：getter `isConnected`、`api`。

### 2.3 事件映射（`WSClientEventMap`）

- 连接类：`connected`、`authenticated`、`disconnected(reason)`、`reconnecting(attempt)`、`error(err)`。
- 消息类：`message`（**所有类型**）、`message.text`、`message.image`、`message.mixed`、`message.voice`、`message.file`、`message.video`。
- 事件类：`event`（所有事件）、`event.enter_chat`、`event.template_card_event`、`event.feedback_event`、`event.disconnected_event`。

关键实现事实（读 `dist/index.cjs.js` 源码确认）：

1. **合并没有专属 msgtype**：SDK 对未知 `body.msgtype` 只发通用 `message` 事件、并打 `debug` 日志，不触发 `message.*`。探针因此对通用 `message` 只处理“已知类型之外”的帧，避免每条消息重复记录；合并转发会以 `message.unknown.<msgtype>` 落盘，**真实 msgtype 待 S0-2 真机确认**。
2. **`disconnected_event` 不重连**：SDK 内部把 `isManualClose` 置 true、清心跳、`terminate()`，明确注释“重连也会被再次断开”。探针再叠加 `maxReconnectAttempts: 0`、`maxAuthFailureAttempts: 0`，在 `event.disconnected_event` 或 `error(WS_AUTH_FAILURE_EXHAUSTED)` 时直接 `finish(3)`；普通 `disconnected` 仅记录日志，不退出。
3. **`wsUrl` 生效**：`WSClient` 把 `options.wsUrl || undefined` 传给 `WsConnectionManager`，后者回退默认 `wss://openws.work.weixin.qq.com`；项目 `.env` 的 `WECOM_WS_URL` 传入构造参数。
4. **认证帧**：`{ cmd: "aibot_subscribe", headers: { req_id }, body: { secret, bot_id } }`；入站消息帧 `aibot_msg_callback`、事件帧 `aibot_event_callback`；`body` 含 `msgid/aibotid/chatid?/chattype/from.userid/msgtype/...`。
5. **文件与 URL 是凭证**：图片/文件/视频的 `url` 5 分钟有效且加密，解密用各自 `aeskey`；探针落盘时把 `url/aeskey/secret/token/response_url` 全部替换为 `[redacted]`，`userid/chatid/msgid/aibotid/corpid/req_id/task_id` 打码，文本字段截断到 160 字符并标注原长。

## 3. S0-2 探针（`spikes/s0-2-wecom-probe.mjs`）

### 3.1 用法与退出码

```powershell
node spikes/s0-2-wecom-probe.mjs --dry-run            # 离线校验，退出 0
node spikes/s0-2-wecom-probe.mjs                      # 连真实企微，Ctrl+C 结束
node spikes/s0-2-wecom-probe.mjs --duration 30000      # 30 秒后自动结束
```

| 退出码 | 含义 |
|---|---|
| 0 | dry-run 成功 / 主动停止 / `--duration` 到期 |
| 2 | 配置缺失、SDK 契约不符或运行时异常 |
| 3 | `disconnected_event`（被新连接踢下线）或 `WS_AUTH_FAILURE_EXHAUSTED` 认证失败 |
| 4 | 未使用（预留） |

### 3.2 行为清单

| 要求 | 实现 |
|---|---|
| 零 dotenv 依赖 | 自写 `parseDotEnv`，只接受 `WECOM_BOT_ID` / `WECOM_BOT_SECRET` / `WECOM_WS_URL`，先环境变量后 `.env` |
| `--dry-run` 校验导入/构造/方法/事件 | 导入命名与默认导出、构造 `WSClient`（占位凭据 + 静默 logger）、逐个检查 15 方法、枚举值，失败退出 2 |
| `authenticated` | 记录 `authenticated` 帧标记 + 控制台日志 |
| `disconnected_event` 不自动重连、退出 3 | 监听 `event.disconnected_event`；`maxReconnectAttempts:0`；`finish(3)` |
| `event.enter_chat` 5 秒内欢迎语 | 监听 `event.enter_chat`，立即 `replyWelcome(frame, { msgtype:'text', ... })` |
| `message.*` 覆盖 text/mixed/image/file/voice | 全部 6 个已知类型都挂监听；未知类型走通用 `message` |
| `/whoami` 回复 | 文本等于 `/whoami` 时 `replyStream(..., true)` 回 `from.userid`、`chatid`、`chattype` |
| 入站帧脱敏落盘 | 全部追加到 `runtime/logs/s0-2-frames.jsonl`（`runtime/` 已在 `.gitignore`） |

### 3.3 已知限制（待真机确认）

- **合并转发真实 msgtype**：SDK 1.0.7 无 `merged/merge_forward` 类型；若企微下发的是 `mixed`，会走 `message.mixed`；若是其他字符串，会走 `message.unknown.<原值>`。需要真机发一条合并转发看 `runtime/logs/s0-2-frames.jsonl`。
- **群 @ 人**：主动推送 `sendMessage(chatid, { msgtype:'markdown', markdown:{...} })` 类型中**没有 @ 字段**；@ 通过 `reply(...)` 的模板卡片/媒体参数或服务端 Markdown 语法实现，**须 S0-2 真机抓帧确认**。本探针只回复文本，不实现 @。
- **文件/图片二进制**：探针只记录元数据（url/aeskey 脱敏），不下载、不解密；文件收发全链路属 S0-8。

## 4. 5 个核心业务 Skill

### 4.1 结构自检结果

| Skill | `name` | `title` | 触发示例 | 边界提醒 | Markdown 模板 | 6 工具 | 错误/降级 | 24h 文案 | 行数 |
|---|---|---|---|---|---|---|---|---|---|
| project-record | project-record | 项目进度记录与资料归档 | 是 | 是 | 是 | 6/6 | 是 | 是 | 106 |
| project-notify | project-notify | 变更主动通知与跨群提醒 | 是 | 是 | 是 | 6/6 | 是 | 是 | 77 |
| todo-tracker | todo-tracker | 待办记录、查询与销项 | 是 | 是 | 是 | 6/6 | 是 | 是 | 96 |
| feedback-summary | feedback-summary | 反馈结构化总结与修改清单 | 是 | 是 | 是 | 6/6 | 是 | 是 | 85 |
| schedule-checkin | schedule-checkin | 定时点名收进度与周期汇总 | 是 | 是 | 是 | 6/6 | 是 | 是 | 99 |

- 所有 frontmatter 均为 `name` / `title` / `description`，其中 `description` 含具体触发示例；UTF-8 无 BOM。
- 边界统一为“企微智能机器人**只能收到私聊消息和群里明确 @BlueBot 的消息**……”。
- 6 个原子工具：`bluebot_project_resolve`、`bluebot_project_list`、`bluebot_archive_material`、`bluebot_wecom_send`、`bluebot_todo_upsert`、`bluebot_todo_list`。每个 Skill 的工具表均列出全部 6 个，并在正文说明各自调用时机。
- 每个 Skill 均含至少一个 markdown 台账/输出模板代码块（todo-tracker 为 SQLite 待办字段镜像模板）。
- 降级覆盖：企微待办未授权→本地 SQLite；24h 推送受限→可复制文案；台账写入失败→对话内返回可补录内容；项目多候选→列候选不猜。

### 4.2 自检方法（可复现）

用 Node 读取每个 `SKILL.md`：

1. 正则抽取 frontmatter，校验 `name` 非空且与目录名一致、`title` 非空、`description` 存在且含“触发示例”。
2. 校验正文含统一边界句、代码块模板、“错误与降级”小节。
3. 逐个检查 6 个工具名是否以反引号形式出现（上表 6/6）。
4. 读首 3 字节确认无 UTF-8 BOM。

## 5. 评测集（`tests/eval/questions.yaml` + `run-eval.mjs`）

### 5.1 结构统计（`node tests/eval/run-eval.mjs --validate`）

```json
{
  "ok": true,
  "mode": "validate",
  "file": "tests/eval/questions.yaml",
  "total": 20,
  "by_category": { "simple-qa": 10, "project-ledger": 5, "file-feedback": 5 },
  "actual_by_category": { "simple-qa": 10, "project-ledger": 5, "file-feedback": 5 },
  "with_tools": 10,
  "without_tools": 10,
  "unique_ids": 20,
  "max_seconds_total": 685,
  "warnings": [],
  "errors": []
}
```

### 5.2 题目分配与用例要点

| 分类 | 数量 | ID | 覆盖点 |
|---|---|---|---|
| 简单问答 | 10 | QA-01 ~ QA-10 | 定位、能力边界、默认归档流程、P0/P1/P2、改写、台账目录、本地 SQLite 降级、xlsx 先归档再提取、推送失败处理、为何需主动投喂 |
| 项目台账/工具任务 | 5 | LEDGER-01 ~ LEDGER-05 | 进度记录、资料归档、跨群通知 @ 两人、双待办拆解、查询 + 销项 |
| 文件/反馈整理任务 | 5 | FILE-01 ~ FILE-05 | 合并转发改清单、口语转 P0/P1/P2、反馈表排序、周报、无文本层 PDF 扫描件 |

- 每条含 `id / category / prompt / expect / tools / max_seconds` 六个字段；`tools` 为数组（空数组表示纯问答，非空表示应触发的原子工具）。
- 单条超时上限合计 685 秒，其中文件/反馈类 45–90 秒，问答类 15–20 秒。

### 5.3 校验器

`run-eval.mjs` 零第三方依赖，自带受限 YAML 子集解析（仅支持本文件用到的 `key: value` / `- id` / 块标量 `|` / 行内数组 `[] [a, b]` / 注释）。

校验项：`version=1`、分类声明与 `expected_count`、题目总数 20、每条必填字段、ID 唯一、分类存在且数量匹配、`tools` 为数组、`max_seconds` 正整数、prompt/expect 非空。

**负向验证**：临时删掉 FILE-05 后运行，退出码 1，报 “题目总数应为 20，实际: 19” 与 “分类 file-feedback 实际题目数应为 5，实际: 4”，确认不是“永远通过”。

### 5.4 评测运行边界

- `--validate` 只校验**结构完整性**，不代表模型效果；真实 P50/P95 需按 PLAN §11 连真实会话跑，属后续真机阶段。
- 本任务按红线未连真实企微，因此没有产生任何时延或真机质量数据。

## 6. 实际执行的验证命令与结果

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `node --check spikes/s0-2-wecom-probe.mjs` | 0 | 语法通过 |
| `node spikes/s0-2-wecom-probe.mjs --dry-run` | **0** | SDK 1.0.7；15 方法全在；6 消息类型 + 4 事件类型；`env_loaded` has_bot_id/has_secret=true（只回布尔，不回明文）；`dry_run_ok` |
| `node tests/eval/run-eval.mjs --validate` | **0** | `ok:true`，总数 20，10/5/5，唯一 ID 20 |
| 负向用例（临时 19 条文件） | 1 | 正确报数量不符 |

- dry-run 输出中的 `ws_url` 为 `wss://openws.work.weixin.qq.com`（非密钥，可记录）。
- `.env` 只解析 3 个键，且从不在日志/结果文档打印值；`has_bot_id/has_secret` 仅为布尔。

## 7. 未完成项与风险（交主控）

1. **真机连通与抓帧**：需主控统一安排企微侧配合；重点确认合并转发 `msgtype`、群 @ 人 Markdown 语法、`enter_chat` 5 秒欢迎语实发。
2. **`.gitignore` 未覆盖 `spikes/node_modules`**：当前 `.gitignore` 仅忽略 `runtime/` 等，`spikes/node_modules`（29 包，约 3.8 MB）和安装期 `spikes/.npm-cache`（约 4.1 MB）不在忽略范围。二者超出本任务文件范围，**未修改**，建议主控补 `spikes/node_modules/`、`spikes/.npm-cache/`。
3. **SDK 版本锁**：`spikes/package-lock.json` 固定 1.0.7；后续插件升级 SDK 前须按 AGENTS.md 先跑评测集并保存对比。
4. **`ws` 底层默认 User-Agent**：`ws@8.23.1` 和 SDK 均未设置自定义 UA，实际请求会带 `Node.js` UA；若企微网关按 UA 拦截，将表现为握手/认证失败，属真机阶段观察点。

## 8. 参考

- `docs/SKILLS_SPEC.md` §2–§4
- `docs/PLAN.md` §5 S0-2、S0-10；§11 测试策略
- `spikes/node_modules/@wecom/aibot-node-sdk/dist/{index.d.ts,client.d.ts,ws.d.ts,types/*.d.ts}`
- `spikes/node_modules/@wecom/aibot-node-sdk/README.md`
- `docs/memory/results/2026-12-07-research-findings.md` §2（旧版 Python 包行为，仅作对照，Node 以本次实测为准）
