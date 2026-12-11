# 2026-12-08 局域网访问与启动窗口显示优化

## 需求

1. 优化 `start-bluebot.bat` 显示，突出访问地址。
2. 启动后自动弹出浏览器窗口。
3. 开放局域网其他机器访问，取消子网验证。

## 实现

| 位置 | 改动 |
|---|---|
| `scripts/start-bluebot.ps1` | 默认绑定默认路由网卡 IPv4；新增 `-LanIp` / `-LoopbackOnly`；DryRun 输出 `LanAccess`；无防火墙规则时黄色提示 |
| `dsh-plugins/dsh-bluebot/lib/http.js` | 取消 remoteAddress 回环检查；Host/Origin 接受本机回环或本机网卡地址；拒绝其他 Host |
| `dsh-plugins/dsh-bluebot/lib/config.js` | host 校验放宽到本机回环或本机网卡地址 |
| `scripts/open-ui.ps1` | token 正则支持任意绑定 IP；新增 `-ConsoleBanner` 高亮输出完整 URL |
| `scripts/watch-ui.ps1` | 后台等待新 token，打印高亮地址并自动打开 Edge 独立窗口 |
| `scripts/ensure-lan-firewall.ps1` | 添加/删除 Domain/Private 的 TCP 3090 入站规则，自动 UAC |
| `start-bluebot.bat` | 改为纯 ASCII（cmd 按 OEM 代码页解析，UTF-8 中文 bat 会乱码并破坏括号/命令）；中文横幅移到 `scripts/show-banner.ps1`（UTF-8 BOM） |
| `scripts/show-banner.ps1` | 彩色中文启动横幅 |

## 验证

- `npm test`：**57/57 PASS**。
- `spikes/s0-1-verify-base.ps1`：**18/18 PASS**（6 个 ps1 AST/编码检查 + LAN DryRun）。
- `start-bluebot.ps1 -DryRun`：`bind=http://10.9.2.43:3090 (LAN)`，`LanAccess=True`。
- 真实启动：`Get-NetTCPConnection` 显示监听 `10.9.2.43:3090`。
- token URL：`http://10.9.2.43:3090/?token=...`（日志中实际 Host 为 `10.9.2.43`）。
- 通过 LAN IP 交换 token 后：`/dsh-bluebot/api/status` = connected；保存管理员 `save-ok=True`；3 秒后服务仍监听。
- `open-ui.ps1 -DryRun -ConsoleBanner`：输出高亮 URL、局域网说明与 Edge `--app` 命令。
- `ensure-lan-firewall.ps1 -NoElevate`：exit 2，提示需要管理员权限（未提权，未实际加规则）。
- 真实 `start-bluebot.bat` 运行（`BLUEBOT_NO_BROWSER=1`）：中文横幅正常、服务监听 `10.9.2.43:3090`、高亮 URL 只打印一次、无 "不是内部或外部命令" 乱码错误。

## 边界

- 本次未添加 Windows 防火墙规则（当前进程非管理员）；首次双击 `start-bluebot.bat` 会请求 UAC，允许后完成放行。
- 未从第二台物理机实测；已在同一台机器通过 LAN IP 完成 token 交换与 API 调用。
- DSH 仍拒绝 `0.0.0.0`，只绑定一个具体网卡 IP；禁止公网映射。
