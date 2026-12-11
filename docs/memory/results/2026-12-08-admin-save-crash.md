# 2026-12-08 控制台保存管理员 userid 导致 BlueBot 服务退出

## 现象

- 在 BlueBot 控制台「企微配置」中填写管理员 userid 并保存后，页面请求失败，随后整个 DSH Web 无法打开。
- 服务窗口输出：

```
[AiBotSDK] [WARN] WebSocket connection closed: code: 1006
...
[BlueBot] Service stopped (exit code: 1).
```

## 根因链

1. 前端保存表单时总会提交 `botId`（即使未修改），见 `lib/client.js` 的 `ConfigPanel.save()`。
2. `POST /dsh-bluebot/api/config` 原逻辑只要看到 `botId` 或 `botSecret` 字段就触发企微重连，因此“只改管理员”也会重连。
3. 重连先 `terminate()` 旧 WebSocket；SDK 对旧连接的 close 事件以 stderr 输出 `WebSocket connection closed: code: 1006`（正常的手动关闭表现）。
4. `scripts/start-bluebot.ps1` 顶部为 `$ErrorActionPreference = 'Stop'`，且启动命令为 `& node @dshArgs 2>&1 | Tee-Object ...`。PowerShell 5.1 会把原生命令的 stderr 包装成 `NativeCommandError`；在 Stop 下该记录成为终止错误，脚本立即退出，node 子进程随之结束，退出码为 1。
5. DSH Web 与企微长连接一起消失，所以控制台页面无法再打开。

## 修复

1. `dsh-plugins/dsh-bluebot/lib/http.js`
   - `botId` 仅在值实际变化时写入 patch。
   - 新增 `botChanged` 判定：只有 `botId` 或 `botSecret` 实际变化才调用 `reconnect`。
   - 管理员、白名单、并发数等普通配置保存不再扰动长连接。
2. `scripts/start-bluebot.ps1`
   - 原生 node 管道期间临时使用 `$ErrorActionPreference = 'Continue'`，结束后恢复。
   - 将 `ErrorRecord` 还原为纯文本写入日志，避免单条 SDK WARN 终止服务。
3. `dsh-plugins/dsh-bluebot/lib/wecom.js`
   - 为 `@wecom/aibot-node-sdk` 注入 logger 适配器：debug 丢弃；info/warn/error 写入结构化日志 `wecom.sdk`，`detail` 截断 200 字符；不再直接写 stderr，也不落消息正文。
4. `dsh-plugins/dsh-bluebot/lib/index.js`
   - `saveConfig` 改为 `Object.assign` 原地合并 `runtime.config`、`state.wecom.config` 与 `state.bridge.config`，避免保存后 bridge 仍持有旧配置、管理员/白名单要重启才生效。

## 验证

| 检查 | 结果 |
|---|---|
| `cd dsh-plugins/dsh-bluebot; npm test` | **55/55 PASS**（含新增“保存管理员不重连 / 改 botId 才重连”和“SDK 日志走结构化 logger”回归测试） |
| `spikes/s0-1-verify-base.ps1` | **14/14 PASS** |
| PowerShell 原生命令 stderr 探针（Stop 环境） | 新写法下 stderr 仅作为文本入日志，`LASTEXIT=0`，进程存活 |
| 真实 DSH 保存冒烟 | `status=connected`，`save-ok=True`，3 秒后 `alive-after-save=True` |
| 真实企微通道重连探针 | `after-reconnect connected true`；1006 仅出现在 `wecom.sdk` 结构化 warn，无 stderr 输出 |

## 版本与落盘

- `dsh-bluebot` 由 `0.1.8` 升至 `0.1.10`，已 `npm pack` 并安装到 `runtime/dsh-home/profiles/web`。
- `--dump-config` 确认 `dsh-bluebot` 与 `dsh-quick-config` 均正常挂载。
- 证据日志：`runtime/logs/bluebot-start-20261208-174139.log`（0.1.10 真实保存冒烟）。
