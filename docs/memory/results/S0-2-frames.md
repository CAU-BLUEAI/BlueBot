# S0-2 实测结果：企微官方 Node SDK 长连接与真实帧抓取（2026-12-08）

- 任务编号：S0-2（对应 Q2、G0-3）
- 环境：`@wecom/aibot-node-sdk` `1.0.7`，Node `v24.19.0`，`wss://openws.work.weixin.qq.com`。
- **一句话结论**：长连接建连与认证成功（耗时 212ms），私聊文本、群 `@` 文本、私聊文件帧结构全部实测确认，`/whoami` 正常回复；**企微长连接不向机器人推送“合并转发聊天记录”帧**（已实测证实，后续改由文本粘贴、引用或文档/图片作为反馈输入）。

## 实测脱敏帧结构

1. **私聊文本（`message.text`）**：
   - `body.chattype`: `"single"`（无 `chatid` 字段）
   - `body.from.userid`: 管理员 userid（已脱敏确认）
   - `body.text.content`: `"/whoami"`
   - 机器人成功回复 `from.userid`、`chatid`、`chattype`。
2. **群 `@` 文本（`message.text`）**：
   - `body.chattype`: `"group"`
   - `body.chatid`: `"wr...hw"`（存在群 ID）
   - `body.text.content`: `"@BlueBot"`（含 `@` 前缀，网关路由需自动剥离 `@<机器人名>`）
3. **私聊文件（`message.file`）**：
   - `body.chattype`: `"single"`
   - `body.file`: `{ url: "[url-redacted]", aeskey: "[redacted]" }`（直接供 `WSClient.downloadFile` 解密）
4. **合并转发聊天记录**：
   - 用户在企微发送合并转发后，长连接未收到任何推送帧。结论：企微智能机器人长连接不支持合并转发，需在 `feedback-summary` Skill 与 `/help` 引导用户改用复制文本、单条引用或文档/截图。
