# dsh-bluebot

BlueBot 的纯 JS DSH 插件骨架。本目录当前交付不依赖企微联网、模型网关或 DSH 运行态的离线核心模块：

- `config.js`：配置规范化、路径隔离、白名单/管理员解析与安全回显。
- `logger.js`：固定字段 JSON 行日志、自动脱敏与消息摘要。
- `store.js`：Node v24 原生 `node:sqlite` 元数据存储。
- `ratelimit.js`：每会话双令牌桶与流式低优帧丢弃策略。
- `projects.js`：项目 Markdown 台账初始化、倒序追加与附件归档。
- `quick-config.js`：快速模型预设解析、Provider YAML 生成与凭据 refs 纯函数更新。
- `approvals.js`：ADR-013 分层判定与双端竞争审批状态机。

## 测试

```powershell
npm test
```

单元测试只使用 `node:test`、`node:assert/strict`、`os.tmpdir()` 假数据，不读取项目根 `.env`，不连接企微、不调用模型接口。

## 边界

- 本骨架的 `lib/index.js` 暂不接入 DSH 服务；宿主装配、企微通道、HTTP 回环 API 与浏览器面板在后续集成任务实现。
- Provider patch 只写 `apiKeyEnv` 引用，不写模型 Key 明文。
- `danger-full-access` 在配置校验阶段强制拒绝。