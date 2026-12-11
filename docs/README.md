# BlueBot v0.5 开发文档

**版本范围**　v0.5 是这次文档与 Skill 的迭代号。已有实施证据的最新插件版本为 `dsh-bluebot@0.1.23`。开发按 [PLAN.md](PLAN.md) 开始，现场版本与已验证边界见 [CURRENT_STATE.md](CURRENT_STATE.md)。

## 目录替换

| 包内目录 | 在工程中的位置 |
|---|---|
| `docs/` | 替换原 `docs/`。根部的 PRD、计划、运维手册、Skill 契约均为现行稿；历史 ADR 与实测结果在 `memory/` |
| `skills/` | 替换原先存放七份 `<名称>/SKILL.md` 的**源目录**。原 BlueBot 工程使用 `profile/skills/`，则将包内 `skills/` 放在 `profile/` 下覆盖同名目录；工程已有根级 `skills/` 时放回根级即可。部署时再按手册同步至独立实例 |

两处目录各替换一次。解压后即可在包根运行 `python docs/evaluation/check_trace.py --self-test`；部署到原工程后，也可以在工程根运行同一命令。替换 Skill 源文件后，已运行的实例加载了哪个版本需通过部署比对与实际轮次确认。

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

**第一个开发任务**　把一条企微业务消息从入站追踪到实际结果。在同一轮关联项目范围、加载的 Skill 指纹、工具返回、台账或待裁决项，以及用户收到的回执。然后在同一群问一个通用问题，确认没有读取项目或写账。两条都能取证后，再启用自动分段与批量提交。
