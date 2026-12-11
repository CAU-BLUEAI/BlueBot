# S0-1 实测结果：独立基座与同机 BlueAgent 共存（2026-12-08）

- 任务编号：S0-1（对应 G0-1、Q17）
- 环境：Windows x64，Node `v24.19.0`，独立程序体 `runtime/dsh-program`（`@deepseek-ai/dsh` `0.2.2-rc.2`），独立 `DSH_HOME=E:\AI\Coding\Projects\BlueBot\runtime\dsh-home`，端口 `3090`。
- **一句话结论**：**G0-1 通过**——BlueBot 独立 DSH Web 实例监听 `127.0.0.1:3090` 期间，打开并关闭本机 BlueAgent 桌面端零冲突提示、零误杀，PID `43916` 全程存活。

## 实测数据

1. 启动命令：`scripts/start-bluebot.ps1 -Port 3090`
2. 监听验证：`127.0.0.1:3090`（`OwningProcess = 43916`），启动输出 `dsh web: http://127.0.0.1:3090/?token=...`。
3. 同机共存验证：在 `43916` 运行期间，用户打开并关闭本机 BlueAgent 桌面端；BlueAgent 无冲突告警，关闭后复查 `Get-NetTCPConnection -LocalPort 3090` 显示 PID `43916` 仍在 `Listen` 状态。
4. 前端认证细节发现：用户打开 `http://127.0.0.1:3090/?token=...` 时提示 `dsh web authentication required; reopen the URL printed by dsh web.`，说明 `open-ui.ps1` 需自动从当前运行实例的最新日志读取实时 token URL（避免打开无 token 或过期 URL）。
