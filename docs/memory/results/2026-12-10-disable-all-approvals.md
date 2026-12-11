# 2026-12-10 关闭所有管理员权限审批

## 用户指令

去掉所有管理员审批请求，不设置任何权限审批。

## 实现

| 位置 | 改动 |
|---|---|
| `session-policy.js` | `workspace-write` / `read-only` 均固定 `approval/policy=never` |
| `bridge.js` | 不再创建 ApprovalCoordinator；`approval/request` 直接返回 `rejected`；不建队列、不发卡片 |
| `tool-scope.js` | Shell、删除、`run_code`、未知工具都不再 `ask`；路径越界、正式台账直写仍直接 `deny` |
| `index.js` | 生产装配不再创建审批协调器 |
| `http.js` | 审批列表只返回历史；批准/拒绝接口返回 410 `APPROVAL_DISABLED` |
| `client.js` | 原审批面板改为只读“审计记录”，移除批准/拒绝按钮 |
| 数据库 | 备份后把已有 pending 审批标记为 rejected/system/approval_disabled |

## 保留的直接拒绝边界

1. `danger-full-access` 启动/配置校验仍拒绝。
2. 会话文件工具不能越出该会话授权的物理根目录。
3. `progress.md` / `materials.md` / `feedback.md` 不能直写，只能走事实提交/裁决工具。
4. 无法读取或回读校验 sandbox/approval 策略时，整轮直接拒绝。

## 验证

- 插件单测：**159/159 PASS**。
- 数据库 pending 审批：**0**。
- 备份：`runtime/backups/20261210-151457`（37 个文件）。
- `dsh-bluebot@0.1.23` 已打包并安装到 `runtime/dsh-home/profiles/web`。
