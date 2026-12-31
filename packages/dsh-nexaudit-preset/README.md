# 灵猫本地助手 — `@local/dsh-nexaudit-preset`

> 版本：0.1.0 ｜ 作者：Sun977

灵猫本地助手是独立的本地 Agent 预设，供 DeepSeek Harness（DSH）使用。

- 包名：`@local/dsh-nexaudit-preset`
- preset row：`preset-nexaudit-local`
- preset id：`nexaudit-local`
- 显示名：灵猫本地助手

## 做什么

本预设让灵猫在本机执行任务：使用本机 bash/PowerShell、文件读写、文件搜索、调度、goal、plan/compaction、subagent、plugin manager 等本地工具。

需要云端知识或工具协助时，本地灵猫可调用全局工具 `ask_nexaudit_agent`，把自包含的问题单向委派给 1024 上的云端灵猫，再把答案带回本机验证和执行。云端灵猫看不到本机上下文，也不能调用本机工具；提示词会明确要求不要向云端发送密钥、令牌、口令等敏感信息。

## 依赖

- DSH `>=0.4.0-rc.1`。
- 远端功能依赖 `@local/NexAudit-CatPawStudio` 主插件和已登录的 `dsh-sso-mt`。没有安装或未启用主插件时，本地工具仍可用，只是缺少 `ask_nexaudit_agent`。

## 安装与使用

在 DSH 的 Plugins 页面添加本目录，或执行（以下为 `desktop` profile 示例）：

```bash
dsh plugin --profile desktop add <插件仓库目录>/packages/dsh-nexaudit-preset
```

安装后新建会话，在预设选择器中选择「灵猫本地助手」。主插件与 preset 是两个独立 bundle，需要分别安装。

## 边界

- 本 bundle 只声明 `preset-nexaudit-local` 一条 preset row，不插入 `NexAudit-CatPawStudio` 或其他基础插件 row。
- 同一 preset row 只能由一个启用的 bundle 声明；如果未来由内审套件等 bundle 提供该 preset，应停用本独立 bundle，避免重复声明。
- 预设只负责工具组合和分工提示词；远端 `ask_nexaudit_agent` 工具由 `@local/NexAudit-CatPawStudio` 提供。
