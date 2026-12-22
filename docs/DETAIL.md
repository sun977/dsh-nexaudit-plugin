# NexAudit-CatPawStudio（灵猫）

> 作者：Sun977

把 1024 平台（美团内部 Agent 平台）的 OpenAPI v3 **SSE 流式接口**接入 DeepSeek Harness：DSH 里的模型可以像调用普通工具一样，调用一个已经发布在 1024 上的远程 Agent。

## 它做什么

- 注册工具 `ask_nexaudit_agent`，入参：`message`（必填）、`conversationId`、`newConversation`、`systemPrompt`、`model`、`includeReasoning`；另注册 `get_nexaudit_conversation`，用于查看当前 DSH 对话绑定的 1024 会话 ID 与 DSH 会话 ID（不发起网络请求）。
- 向 `POST <baseUrl>/openapi-v3/react/chat/stream` 发起请求，请求头带 `X-API-Key`、`Accept: text/event-stream`。
- 在插件内部把 SSE 流消费完，逐帧解析 `meta / thinking / reasoning / tool / delta / audit / done / error`，把增量 `delta` 拼成完整答案，最终一次性返回给模型。
- 返回结果里带 `conversationId`、`messageId`、`model`、`traceId`、token 统计、`toolCalls` 摘要与耗时，渲染文本末尾有一行 `[NexAudit] conversationId=... | model=... | tokens=...`，方便下一轮带上 `conversationId` 继续对话。

## 需要的配置

在 DSH 的【设置】→【灵猫】页面填写即可（插件行清单里的「配置」也打开同一页面）：

| 字段 | 说明 |
| --- | --- |
| `apiKey` | 1024 管理台 → 目标 Agent → 渠道接入 / OpenApi 生成，`rmk_` 开头。只写不回显：页面只知道「已配置 / 未配置」，留空保存不会清除已保存的密钥 |
| `mis` | 你的员工 MIS（用于沙箱隔离），必填 |
| `baseUrl` | 1024 地址，默认 `https://1024.sankuai.com`；离线环境用 `https://1024.inf.test.sankuai.com` |
| `channelKey` | `openapi`（默认，独立渠道）/ `dx` / 留空（不传，用服务端默认） |
| `timeoutMs` | 整次调用的超时时间，默认 `300000`（5 分钟）；每次调用按最新配置动态生效 |
| `conversationId` | 可选的默认会话 ID；留空时直接使用当前 DSH 会话 ID（`exec.agent.id`）作为 1024 会话 ID，填了则优先于 DSH 会话 ID；传 `newConversation: true` 则基于 DSH 会话 ID 派生新 ID 重新开启 |

保存后**立即生效**（下一次工具调用就用新值），不需要重启 DSH；DSH 把改动写回 profile 的补丁层（即用户层），不会改动插件包目录。

`includeReasoning` / `includeThinking` 两个开关在设置页以复选框呈现，保存后同样立即生效；也可以在 profile 的 `cordis.patch.yml` 的 `id: NexAudit-CatPawStudio` 条目里配置。

`apiKey` / `mis` 为空时插件仍会加载（方便先装好再填凭证），但每次调用都会直接报错并提示去【设置】→【灵猫】填写；`baseUrl` 非法、`channelKey` 取值非法、`timeoutMs <= 0` 等结构性错误会在加载时抛 `ConfigError`。

## 行为细节

- 请求固定 `outputType: 'INCREMENTAL'`：该模式下每个 `delta` 帧是增量片段，插件做字符串拼接；`REALTIME` 每帧是累积全文，不能拼接，所以不使用。
- 帧解析是跨网络分片的：缓冲文本、按空行切事件，`TextDecoder({ stream: true })` 保护被切开的 UTF-8 字节，支持 CRLF/LF、`data:` 有无空格、注释心跳行、多行 `data`。
- 未知帧类型、`audit` 帧、`[DONE]` 都会被忽略；流没有 `done` 或 `[DONE]` 直接结束也能正常返回已收到的内容。
- 非 2xx 响应会读取响应体，按 `{ code, message }` 信封提取原因（实测无效 Key：`HTTP 401：无效或已禁用的 API Key`）；非 JSON 响应退化为状态码 + 响应体片段。
- 流中出现 `error` 帧会抛错，不会把空答案静默交给模型。
- 会话 ID 合一：默认把 DSH 会话 ID（`exec.agent.id`）直接当作 1024 `conversationId` 发给 1024，两边共用一个 ID，减少用户认知成本；如果 1024 返回了不同的 ID（或显式传了 `conversationId` / 配置了默认值），插件按 `exec.agent.id` 记住该 ID 并在后续调用中沿用。只有显式传 `newConversation: true` 才忘掉记忆，并基于 DSH 会话 ID 派生新 ID（`<dsh-session-id>-<8位随机hex>`）重新开启新会话。不同 DSH 对话互不影响；记忆保存在插件进程内存里，DSH 重启后重新开始。用户随时可以问“当前 1024 会话 ID 是多少”，模型调用 `get_nexaudit_conversation` 即可在对话里展示当前会话 ID。
- 取消语义：外部 `exec.signal` 中止时原样抛出 `AbortError`（让 harness 记为中止而非失败）；自身超时抛出带毫秒数的超时错误。

## NTR 直连模式（ACP）

插件自带一个 ACP 桥接入口 `acp.js`，可以被 dsh-ntr 作为本地 ACP Agent 拉起：DSH 的 NTR 模式里直接和 1024 Agent 对话，流式回复、思考过程和工具卡直接显示在主聊天区，不再经过 DSH 自己的 agent 预设转发。

- 分工：dsh-ntr 负责 ACP 客户端与子进程生命周期（拉起、握手测试、空闲释放、取消）；插件 `acp.js` 负责 ACP 协议翻译，并复用工具模式的同一份 SSE 客户端与配置。
- 配置复用：无需额外填写凭证。桥接进程每轮对话开始前重新读取 profile 补丁里【设置】→【灵猫】的配置，保存后下一句话立即生效。
- 会话 ID：与工具模式不同，ACP 会话不使用 DSH 会话 ID；首轮用本地 `lc-acp-<uuid>` 作为 1024 `conversationId`，之后以 1024 返回的 ID 为准。
- 配置优先级（高 → 低）：`A1024_*` 环境变量 > `NEXAUDIT_SETTINGS` 指定的 JSON 文件 > profile 补丁的 `id: NexAudit-CatPawStudio` 行 > 旧版 `~/.1024/settings.json`。

在 DSH 里的接入方式（一次性）：

1. **设置 → NTR → Agent 列表** 新建或编辑一个 Agent，显示名如 `灵猫`。
2. 启动命令填 `node <插件目录绝对路径>/acp.js`；环境变量、模型列表留空。
3. 高级 → 空闲释放覆盖（毫秒）填 `0`；权限档不要用 Auto。
4. 点「测试」应显示 `NexAudit (灵猫)` 与握手耗时；新建会话选 NTR 模式，在输入框行尾选择 `灵猫` 即可对话。

限制：不支持 `session/load`，上下文保存在 bridge 进程内存里，进程退出后需要新建会话；思考/推理过程默认不显示，可在【灵猫】设置页打开 `includeThinking` / `includeReasoning`。

## 前提

- 1024 的 ACP 能力尚未开放，所以这里走的是 HTTP/SSE 的 OpenAPI 渠道。
- 1024 本机连接器方向相反（云端 Agent 调本机），与本插件无关。
- 调用方需要在能访问 `1024.sankuai.com` 的网络内。
