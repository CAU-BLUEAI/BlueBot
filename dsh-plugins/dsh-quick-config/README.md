# dsh-quick-config

BlueBot 的独立快速模型配置插件：读 `quick-model-preset.txt`，拉取网关模型列表，
把结果写进 DSH 官方配置（`DSH_HOME/profiles/web/cordis.patch.yml` 与
`DSH_HOME/.credentials.yaml`），再通过退出码 `42` 让 `start-bluebot.ps1` 原地重启。

## 组成

- `lib/quick-config.js`：纯函数——预设解析、模型规范化、patch/凭据无损合并、模型列表拉取。
- `lib/index.js`：宿主半区，注册仅回环 + Host 校验的 `/dsh-quick-config/api/*`。
- `lib/client.js`：浏览器半区（纯 ASCII），注册 `sidebar.panellist` / `main` / `settings.section`。

## API

| 路由 | 说明 |
|---|---|
| `GET /dsh-quick-config/api/status` | 当前 provider、默认模型、`presetExists`、密钥是否已配置（布尔，不回显 Key） |
| `POST /dsh-quick-config/api/apply` | `{ apiKey, claudeApiKey?, dryRun?, restart? }`：拉模型并写入两份官方配置 |
| `POST /dsh-quick-config/api/restart` | 200 后 300ms `process.exit(42)`，由启动脚本原体重启 |

## 写入目标

- `llm-pi-ai` 条目：`config.providers.<providerId>`（`api: openai-completions` / `anthropic-messages`）。
- `agent-default-model` 条目：只改 `config.provider` / `config.model`，保留同级 `reasoningEffort` 等字段。
- `llm-pi-ai` 里其它 provider、`ui-settings-general` 等其它条目逐字保留。
- `.credentials.yaml` 只更新 `refs.DSH_QUICK_API_KEY` / `refs.DSH_CLAUDE_API_KEY`，`records` 与其它 refs 原样保留。

## 安全

- 路由只接受回环地址与回环 `Host`，并校验 `Origin` / `Sec-Fetch-Site`。
- Key 只作为请求头参数使用，不写入 patch、不回显、不进日志；错误文本里的 Key 会被替换为 `[REDACTED]`。
- `.credentials.yaml` 写入后收紧为当前用户可读写（Windows 上尽力而为）。