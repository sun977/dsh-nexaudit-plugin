# NexAudit-CatPawStudio（灵猫）

> 作者：Sun977

DeepSeek Harness 插件（英文名 NexAudit，中文名灵猫）：让 DSH 里的 Agent 通过 **SSE 流式接口**调用 1024 平台上的远程 Agent。

- Host 侧零运行时依赖（只用 Node 内置 `fetch` / `TextDecoder` / `AbortSignal`），兼容 Cordis 插件约定（`name`、`inject`、`apply`、`Config`）。
- 配置在 **DSH【设置】→【灵猫】** 页面填写（`apiKey` / `mis` 不再手写进 `cordis.patch.yml`），保存后下一次工具调用立即生效，无需重启。

## 目录结构

```
NexAudit-CatPawStudio/
├── index.js              插件入口：导出 Config schema，注册工具，按需读取最新配置
├── client/client.js      浏览器半侧（手写 bundle）：注册【设置】里的「灵猫」页面
├── package.json          dsh.bundle.patch / dsh.client / exports["./client"] / peerDependencies
├── cordis.patch.yml      组合包补丁：只带非敏感默认值（不含 apiKey / mis）
├── locale/{zh,en}.json   插件市场/管理器展示用的标题、描述、详情
├── docs/DETAIL.md        详情页正文
├── icon.svg
├── src/
│   ├── schema.js         Config schema：所有字段 .extra('volatile', true)，apiKey .role('secret')，带取值约束
│   ├── config.js         配置默认值、resolveConfig、unwrapConfig、ConfigError、assertReady
│   ├── sse.js            SSE 解析器（跨 chunk 缓冲、CRLF/LF、多行 data、注释行）
│   ├── client.js         fetch + 帧累加器 + 错误/超时/取消处理
│   └── tools.js          ask_nexaudit_agent 工具定义（参数 JSON Schema、输出 schema、render）
└── test/                 node:test 测试（本地 mock SSE 服务 + 假 primitives 驱动客户端 bundle）
```

## 配置怎么填

**在 DSH 里打开【设置】→【灵猫】**（插件行清单里的「配置」按钮也打开同一页面），填好 `apiKey`、`mis` 等字段后点「保存」：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `apiKey` | —（无默认） | `rmk_` 开头的 OpenApi Key，调用时必填。**只写不回显**：页面只显示「已配置 / 未配置」，留空保存保持原密钥不变 |
| `mis` | `''` | 你的员工 MIS，调用时必填 |
| `baseUrl` | `https://1024.sankuai.com` | 1024 地址，离线环境 `https://1024.inf.test.sankuai.com` |
| `channelKey` | `openapi` | `openapi` / `dx` / 留空（不传，服务端默认渠道） |
| `timeoutMs` | `300000` | 整次 SSE 调用超时；每次调用按最新配置动态生效（不写进工具定义） |
| `conversationId` | `''` | 可选的默认会话 ID；留空时直接使用当前 DSH 会话 ID 作为 1024 会话 ID（两边同一个 ID），填了则优先使用这里的值 |
| `includeReasoning` | `false` | 设置页开关（也可 patch）：是否请求 1024 返回推理内容 |
| `includeThinking` | `false` | 设置页开关（也可 patch）：是否把 thinking/reasoning 收进返回值 `thinking` |

保存后 DSH 把这些值写进 profile 的**用户层**补丁（`~/.dsh/profiles/desktop/cordis.patch.yml` 的 `id: NexAudit-CatPawStudio` 条目），不会改动插件包目录。密钥值只在 Host 进程里，浏览器拿到的只有 `secrets: [{ path: ['apiKey'], set }]`。

## 接入到 DSH

> 插件目录位于工作区，DSH profile 通过软链加载它，所以接入是「软链 + profile 补丁」两步。以下命令在终端里执行（本机 `~/.dsh` 不在沙箱可写范围）。

1. 在本仓库根目录执行，让 profile 指向当前目录（`ln -sfn` 会覆盖旧指向）：

   ```bash
   mkdir -p ~/.dsh/profiles/desktop/node_modules/@local
   ln -sfn "$(pwd)" ~/.dsh/profiles/desktop/node_modules/@local/NexAudit-CatPawStudio
   ```

2. 清理 `~/.dsh/profiles/desktop/cordis.patch.yml` 里 `id: NexAudit-CatPawStudio` 那条：

   ```yaml
   - id: NexAudit-CatPawStudio
     name: '@local/NexAudit-CatPawStudio'
     config:
       baseUrl: https://1024.sankuai.com
       channelKey: openapi
       timeoutMs: 300000
   ```

   要点：**删掉 `apiKey: ''` 和 `mis: ''`**（旧占位空串会被当成「已配置」显示），**删掉 `disabled: true`**（插件需要启用）。如果整条都不存在，把本仓库 `cordis.patch.yml` 的 `- insert:` 段合并进去即可。从旧版本升级时，把旧条目里的 `id` / `name` 改成上面的值即可保留已有配置。

3. 重启 DSH（插件代码与 schema 变更需要一次重启；之后在【设置】里保存的值即时生效，不用再重启）。打开【设置】应能看到「灵猫」，填好 `apiKey` / `mis` 保存后，在对话里让模型调用 `ask_nexaudit_agent`。

### 排查

- 【设置】里没有「灵猫」：确认第 2 步条目没有 `disabled: true`、已重启；客户端页面只在 Host 服务该命名空间时注册。
- 页面显示「灵猫插件尚未就绪」：插件 Host 侧未加载成功，看 DSH 日志里的 `NexAudit-CatPawStudio` 报错（例如 `ConfigError` 字段非法）。
- 保存后调用仍报「配置未完成」：检查是否只保存了 `apiKey` 而 `mis` 仍为空（两者都必填）。

## 工具 `ask_nexaudit_agent`

入参：

- `message`（必填）：发给 1024 Agent 的完整问题，需自包含（对方看不到 DSH 侧上下文）。
- `conversationId`：可选，指定要续接的 1024 会话 ID；不传则默认直接使用当前 DSH 会话 ID（`exec.agent.id`）作为 1024 会话 ID，同一 DSH 对话天然复用；配置了默认值或上一轮记住了其他 ID 时优先用它们。
- `newConversation`：可选，仅当用户明确要求重新开启一个对话时传 `true`，插件会忘掉记住的会话 ID，并基于 DSH 会话 ID 派生一个新 ID（`<dsh-session-id>-<8位随机hex>`）重新开始。
- `systemPrompt`：本次覆盖系统提示词。
- `model`：本次覆盖模型。
- `includeReasoning`：本次是否要求 1024 返回推理内容。

默认情况下，DSH 会话 ID 与 1024 `conversationId` 是同一个 ID：插件把 `exec.agent.id` 直接作为 `conversationId` 发给 1024，所以用户只需要认一个 ID，模型也无需每次回传；如果 1024 返回了不同的会话 ID（或显式传了 `conversationId` / 配置了默认值），插件会记住该 ID 并在本 DSH 对话后续调用中沿用。不同 DSH 对话互不影响。该记忆保存在插件进程内存里，DSH 重启后会重新开始。

可选参数传 `null`、空字符串或空白都会被当成「未传」，回退到已记住的会话 / 配置默认值（`includeReasoning` 也接受 `'true'` / `'false'` 字符串）；只有非空且类型错误的值（如 `conversationId: 42`、`includeReasoning: 'maybe'`）才报错。

返回值（canonical value，JSON Schema 严格约束）：

```json
{
  "content": "拼接后的完整答案",
  "conversationId": "会话 ID",
  "messageId": "消息 ID",
  "model": "模型名",
  "traceId": "链路 ID",
  "thinking": "（可选）思考/推理内容",
  "elapsedMs": 1234,
  "tokens": { "promptTokens": 0, "completionTokens": 0, "totalTokens": 0, "cachedTokens": 0, "cacheWriteTokens": 0 },
  "toolCalls": [{ "toolName": "order_query", "status": "done", "content": "…" }]
}
```

`output.render` 把 `content` 交给模型，末尾追加一行 `[NexAudit] conversationId=… | model=… | tokens=p+c=t | traceId=… | tools=… | elapsed=…ms`。

### 查询当前会话：`get_nexaudit_conversation`

用户可以在对话里直接问“当前 1024 会话 ID 是多少？”，模型会调用 `get_nexaudit_conversation`（无网络请求）返回：当前 DSH 对话使用的 1024 `conversationId` 和 DSH session id；默认两者相同，返回文案会注明“与 1024 会话 ID 相同”；没有 DSH 会话标识且未配置默认 ID 时为空并说明下一次调用会由 1024 分配。`ask_nexaudit_agent` 的结果末尾也始终显示 `conversationId=…`。

## SSE 协议要点（`POST /openapi-v3/react/chat/stream`）

- 请求头：`Content-Type: application/json`、`Accept: text/event-stream`、`X-API-Key: rmk_...`
- 请求体：`contentList: [{ type: 'TEXT', content }]`、`mis`、`outputType: 'INCREMENTAL'`，可选 `conversationId` / `channelKey` / `systemPrompt` / `model` / `includeReasoning`
- 帧：`meta`（conversationId/traceId/model/qid）、`thinking`、`reasoning`、`tool`（`extension.toolName/status/parameters`）、`delta`（增量文本）、`audit`（忽略）、`done`（messageId + token 统计）、`error`（抛错），末尾 `data: [DONE]`
- 未知帧类型必须忽略（协议可扩展）

## 设置页实现要点（给后续维护者）

- Host 侧：`src/schema.js` 的每个字段都 `.extra('volatile', true)`，`apiKey` 加 `.role('secret')`。DSH 的 `dsh-settings` 从插件导出的 `Config` 生成表单；只有 volatile 字段能被设置页编辑。
- 活更新：Cordis 把 volatile 字段以 `{ get() }` 引用传给 `apply()`，设置页保存时**原地更新**这些引用。`index.js` 因此传一个 `readConfig` 读取器给 `createTools()`，每次 `execute` 重新读（`unwrapConfig` 负责解引用），所以不需要重启，也不需要重新注册工具。
- 浏览器侧：Schema 只会生成「数据」，不会自动生成界面，所以 `client/client.js` 手写注册了 `settings.section`（id = entry id = `NexAudit-CatPawStudio`），用 `@deepseek-ai/dsh-client-ui-primitives` 的 `SettingsFormModel` / `SettingsForm` / `SettingsValueField` / `SettingsSecretField` 渲染。
- 密钥写入：secret 字段的草稿只有非空才提交，提交走 `scope.mutate([{ op: 'set', path: ['apiKey'], value }])`（路径 op 专为 redacted secret 设计）。

## 开发

```bash
npm test
# 等价于：node --import ./test/schemastery-hook.mjs --test test/*.test.mjs
```

- `@deepseek-ai/schemastery` 是 DSH 运行时共享包，插件只声明 peer 依赖、不放进自己的 `node_modules`。本地跑测试时 `test/schemastery-hook.mjs` 会把该说明符回退解析到 `$DSH_1024_SCHEMASTERY` 或同级开发目录 `dsh-plugin-work/testdeps` 里的副本。
- 44 项测试全在本地 mock 上跑：SSE 分片解析、UTF-8 跨 chunk 切分、增量拼接、帧过滤、非 2xx 错误信封、error 帧、超时、调用方取消、配置校验与工具输出 schema；schema/volatile 解引用与「保存凭证后无需重新注册即可生效」；客户端 bundle 的加载、section 注册、表单暂存与保存、密钥路径 op、留空不清密钥、configured 徽标、primitive 缺失时的降级。
- 已用无效 Key 对真实接口做过冒烟：返回 `HTTP 401：无效或已禁用的 API Key`，被正确包装成 `GatewayError(status=401, code="401")`。
- **未在真实 DSH 桌面端里跑过设置页**：客户端 bundle 的运行时行为只用测试里的假 `react` / 假 `ui-primitives` / 假 `configForms` 验证过，真实环境需要你重启 DSH 后在【设置】里确认一次。
