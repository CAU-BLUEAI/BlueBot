# 2026-12-10 审批卡片点击无响应与 run_code 审批规则（已被 ADR-025 关闭审批取代）

## 用户现象

- 企微私聊出现「BlueBot 操作审批」卡片，工具为 `run_code`。
- 点击【批准】或【拒绝】没有可见响应。
- 数据库中审批在约 2 分钟后被记录为 `rejected / cancelled`。

## 根因

1. **approvalId 丢失**：企微模板卡片 `task_id` 只允许数字、字母和 `_-@`，最长 128 字节。旧实现把 UUID 中的非法字符全部替换为 `_`，但回调时直接把该 task_id 当 approvalId 查，无法命中原 UUID。
2. **点击者 userid 缺失**：单聊 `template_card_event` 可能不带 `from.userid`；旧实现直接判定“仅 BlueBot 管理员可审批”，点击被拒绝。
3. **没有回执**：前端先决断、重复点击、卡片更新失败等路径不会给企微发任何文本，用户看到的就是按钮无响应。
4. **run_code 被过度审批**：`run_code` 是 DSH PTC 的程序化工具调用传输层，旧门禁对未知工具返回 `ask`，导致每个程序调用先弹一次管理员审批。

## 修复

| 文件 | 修改 |
|---|---|
| `lib/wecom.js` | 卡片的 button key 改为 `approval:<task_id>:approve/reject`；记录 `taskId -> approvalId`；缺 task_id 时从 key 恢复；单聊卡片回调缺 userid 时回退到发送目标 |
| `lib/bridge.js` | 点击结果发文本回执；重复点击/前端先决断给最终状态回执；卡片更新失败也回执；单管理员且无 userid 的非群聊回调兜底 |
| `lib/tool-scope.js` | 外层 `run_code` 返回 `allow`；程序内嵌套真实工具仍逐个过门禁，Shell/删除继续 `ask` |
| tests | 新增卡片 key/缺 userid 回退、重复点击回执、run_code 放行与 Shell/删除继续 ask 的回归测试 |

## 验证

- `npm test`：**159/159 PASS**。
- 分类探针：`run_code -> allow`，`bash -> ask`，`remove_file -> ask`，未知工具 `ask`。
- `dsh-bluebot@0.1.21` 曾打包安装；随后用户明确要求关闭所有管理员审批，现行版本为 `0.1.22`（见 `2026-12-10-disable-all-approvals.md`）。

## 边界

- 未在真实企微客户端做按钮点击复测；本次验证为离线 SDK 事件帧 + 插件单测。
- 需重启 BlueBot 让 0.1.21 生效，再在企微点一次审批卡片确认回执。
