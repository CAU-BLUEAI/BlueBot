# BlueBot v0.5 开发文档

本轮对应 `dsh-bluebot@0.2.0`。仓库包含宿主实现、插件安装包、七份 Skill 和独立 Web profile。开发入口是 `dsh-plugins/dsh-bluebot/`，Skill 源文件在 `profile/skills/`。部署及核对版本见 [RUNBOOK.md](RUNBOOK.md)，验证范围见[本轮发布记录](memory/results/2026-12-11-automation-runtime.md)。

## 开发入口

| 要解决的问题 | 主文件 |
|---|---|
| 新版要交付的行为、保留的产品约束 | [PRD.md](PRD.md) |
| 优先级、改动模块、阶段交付与放量条件 | [PLAN.md](PLAN.md) |
| 7 份 Skill 各负责什么、何时必须调工具、成功如何判断 | [SKILLS_SPEC.md](SKILLS_SPEC.md) · [逐份诊断与调用接线](design/SKILL_ACTIVATION.md) |
| 用户直接贴聊天，自动分来源和项目，通用问题即问即答 | [聊天归档与路由](design/CHAT_AND_ROUTING.md) |
| 防死循环、快速收尾、日巡与周复盘、自动修订旧内容 | [执行与校订](design/EXECUTION_AND_REVIEW.md) |
| 以同一段真实工作流验收本轮目标 | [新版验收用例](ACCEPTANCE.md) · [可运行的轨迹与部署检查](evaluation/README.md) |
| 操作独立实例、升级回退、复核原有流程 | [RUNBOOK.md](RUNBOOK.md) · [基础回归矩阵](VERIFICATION.md) |

**下一步验收**　用一个测试项目和一段真实的脱敏聊天核对逐条回执、资料版本及业务裁决。随后切换到通用问题，再回到同一项目。连续试用和真实企微到达率按[验收用例](ACCEPTANCE.md)记录。
