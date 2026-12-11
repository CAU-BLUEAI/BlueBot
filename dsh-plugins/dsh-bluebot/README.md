# BlueBot 插件 0.2.0

BlueBot 将企业微信私聊或群 @ 消息提交给独立的 DSH Web 实例。在已授权和已绑定的项目中，成员可以直接粘贴聊天记录，也可以只问问题或要求只总结。控制台使用同一份 SQLite 数据库查看进展、来源和业务裁决。

## 从一次对话开始

- 在已绑定项目群发「甲：分镜 v2 已交付」。宿主确定范围、加载本轮 Skill，再由配置的模型理解原话并调用来源与业务工具。回执取自实际工具结果。影响负责人、截止日等承诺的变更按项目规则进入裁决。
- 发「只总结，不要归档」并附上记录，本轮以只读方式处理。另问「如何绘制分镜」会进入独立的通用会话。回到项目后，查询沿用相应项目的会话和权限。
- 发「上次整理进度」可以在原会话查看批次结果。处理过程中的相同入站消息共享批次；后台只续办有权限且可以重放的项目文本，无法确定是否已写入的片段保留待核对状态。
- 在控制台查看项目概览的六个栏目、两版差异和来源。在已启用的日巡或周复盘完成后，宿主从已确认的资料生成新一版概览。人工编辑与未裁决的承诺单独显示。

## 开发与运行

从仓库根执行下列命令。运行插件测试需要 Node.js 24。

```sh
npm run test:plugin
python docs/evaluation/check_skill_install.py --home runtime/dsh-home
```

安装包、同步七份 Skill 和重启独立 profile 的步骤见[运维手册](../../docs/RUNBOOK.md)。安装后在控制台状态页核对插件版本。插件从实例的 DSH_HOME/skills 读取 Skill 正文；审计记录可以关联正文指纹、工具执行和最终结果。

默认启用自动化路由。全局配置 `BLUEBOT_AUTOMATION_ENABLED=false` 可切回历史桥接入口并暂停新收件续办。交互轮的总时限与无进展时限可分别设置 `BLUEBOT_TURN_BUDGET_MS`、`BLUEBOT_TURN_IDLE_MS`。项目规则中的布尔值 `automation.auto_commit` 和 `automation.publish_overview` 分别控制自动写入和概览发布。日巡与周复盘沿用项目的巡查配置。

`lib/chat-routing.js` 负责范围与意图的初步判断，`lib/chat-intake.js` 保存批次与租约，`lib/chat-execution.js` 驱动 DSH。业务结果来自 `lib/tools.js` 与 `lib/facts.js`。宿主在 `lib/patrol.js` 接入定时任务，`lib/overview.js` 维护概览版本。上线前按[本轮验证记录](../../docs/memory/results/2026-12-11-automation-runtime.md)核对已经实测的环境。
