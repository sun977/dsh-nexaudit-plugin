# dsh-1024-acp-bridge

零依赖的本地 stdio ACP agent：把 [dsh-ntr](https://github.com/GDWhisper/dsh-ntr) 的 ACP 会话转发到 1024 OpenAPI v3 的 SSE 接口（`POST /openapi-v3/react/chat/stream`），让 DSH 的 NTR 模式直接和 1024 上的 Agent 对话，不再经过 DSH 自己的 agent 预设。

完整可行性分析、部署步骤、排障见 [../dsh-ntr直连1024-可行性与部署文档.md](../dsh-ntr直连1024-可行性与部署文档.md)。

## 一分钟接入

1. 写凭证（`chmod 600`）：

   ```bash
   mkdir -p ~/.1024 && cat > ~/.1024/settings.json <<'EOF'
   {
     "apiKey": "rmk_你的Key",
     "endpoint": "https://1024.sankuai.com/openapi-v3/react/chat/stream",
     "mis": "你的mis"
   }
   EOF
   chmod 600 ~/.1024/settings.json
   ```

2. DSH → 设置 → NTR → 从零新建自定义 Agent：
   - 显示名：`1024 Agent`
   - 启动命令：`/Users/sun/.catdesk/runtimes/node/versions/24.18.0/bin/node /Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/bridge.mjs`
   - 高级 → 空闲释放覆盖（毫秒）：`0`
   - 环境变量、npm 包名、模型列表留空

3. 新建会话 → 选 NTR 模式 → 输入框行尾选 `1024 Agent` → 直接发消息。

## 配置（`~/.1024/settings.json`）

| 字段 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `apiKey` | 是 | — | `rmk_` 开头的 1024 OpenApi Key |
| `endpoint` | 是 | — | 完整 SSE 地址；填裸域名会自动补 `/openapi-v3/react/chat/stream` |
| `mis` | 是 | — | 员工 MIS |
| `systemPrompt` | 否 | — | 覆盖 1024 Agent 默认系统提示词 |
| `channelKey` | 否 | — | `openapi` / `dx` / 不填 |
| `timeoutMs` | 否 | `600000` | 单轮 HTTP 超时（毫秒） |
| `forwardThinking` | 否 | `true` | 是否把 `thinking`/`reasoning` 帧作为思考过程显示 |

可用环境变量 `A1024_SETTINGS` 指向其他配置文件（默认 `~/.1024/settings.json`），每次对话轮次开始时都会重新读取。

## 测试

```bash
node --test test/*.test.mjs
```

测试用 DSH profile 里 dsh-ntr 自带的 `@agentclientprotocol/sdk`（1.9.0）作为 ACP 客户端，起本地 mock SSE 服务，覆盖：握手、流式文本/思考/工具卡映射、多轮 `conversationId` 续接、`session/cancel` 中止、HTTP 错误与 `error` 帧、配置缺失提示。SDK 不在默认路径时可用 `ACP_SDK_PATH` 指定。
