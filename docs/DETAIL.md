# NexAudit-CatPawStudio（灵猫功能接入）

> 作者：Sun977

把 1024 平台（美团内部 Agent 平台）的 OpenAPI v3 **SSE 流式接口**接入 DeepSeek Harness：DSH 里的模型可以像调用普通工具一样调用远程 Agent，用户也可以在右侧栏「灵猫对话」里直接与云端灵猫多轮对话，NTR/ACP 模式同时保留，并提供独立的「灵猫本地助手」preset。用户 MIS 统一取自 `dsh-sso-mt`，不提供手填。

## 它做什么

- 注册工具 `ask_nexaudit_agent`，入参：`message`（必填）、`conversationId`、`newConversation`、`systemPrompt`、`model`、`includeReasoning`；另注册 `get_nexaudit_conversation`，用于查看当前 DSH 对话绑定的 1024 会话 ID 与 DSH 会话 ID（读取 `dsh-sso-mt` 身份，不调用 1024）。
- 提供原生右侧栏「灵猫对话」、NTR/ACP 入口和独立「灵猫本地助手」preset；三种入口共用同一份实时配置和同一个 `dsh-sso-mt` 登录态。
- 向 `POST <baseUrl>/openapi-v3/react/chat/stream` 发起请求，请求头带 `X-API-Key`、`Accept: text/event-stream`。
- 在插件内部把 SSE 流消费完，逐帧解析 `meta / thinking / reasoning / tool / delta / audit / done / error`，把增量 `delta` 拼成完整答案，最终一次性返回给模型。
- 返回结果里带 `conversationId`、`messageId`、`model`、`traceId`、token 统计、`toolCalls` 摘要与耗时，渲染文本末尾有一行 `[NexAudit] conversationId=... | model=... | tokens=...`，方便下一轮带上 `conversationId` 继续对话。

## 需要的配置

在 DSH 的【设置】→【灵猫设置】页面填写即可（插件行清单里的「配置」也打开同一页面）。页面头部第一行是 18px 灵猫图标、标题、版本徽章和「作者: Sun977」，第二行是说明文字；版本和作者由 Host 从 `package.json` 返回。地址字段标签为 **BaseUrl**，`apiKey` 输入框紧跟在 BaseUrl 下方；表单顺序为 SSO 说明、BaseUrl、API Key、只读 `channelKey`、`timeoutMs` 和三个布尔开关：

| 字段 | 说明 |
| --- | --- |
| `apiKey` | 1024 管理台 → 目标 Agent → 渠道接入 / OpenApi 生成，`rmk_` 开头。只写不回显：页面只知道「已配置 / 未配置」，留空保存不会清除已保存的密钥 |
| `baseUrl` | 1024 平台地址，默认 `https://1024.sankuai.com`；**实际用于全部 SSE、REST、图片上传请求，也作为 SSO 员工票据的受众地址**；离线环境用 `https://1024.inf.test.sankuai.com` |
| `channelKey` | 固定为 `openapi`（独立 OpenAPI 渠道）；设置页只读置灰，不允许修改；旧 profile 中的其他值会被忽略 |
| `timeoutMs` | 整次调用的超时时间，默认 `300000`（5 分钟）；每次调用按最新配置动态生效 |
| `includeReasoning` | 默认 `false`。是否向 1024 请求 reasoning 内容；工具/ACP 收进返回值 `thinking`，右侧栏对话展示还需开启 `includeThinking` |
| `includeThinking` | 默认 `false`。是否收集/展示 thinking 与 reasoning；右侧栏对话中控制思考块是否显示 |
| `useSsoAuthCredential` | 默认 `false`。开启后每轮由 Host 用 `dsh-sso-mt` 换取受众为 1024 的员工 AT 放进 `authCredential`，仅对 BootTicket / Token Exchange 沙箱模板生效、用于减少 CIBA；取票失败会省略票据、提示一次并退回 CIBA，不循环重试。工具/ACP/右侧栏共用 |

保存后**立即生效**（下一次工具调用就用新值），不需要重启 DSH；DSH 把改动写回 profile 的补丁层（即用户层），不会改动插件包目录。

`includeReasoning` / `includeThinking` / `useSsoAuthCredential` 在设置页以复选框呈现，保存后同样立即生效；也可以在 profile 的 `cordis.patch.yml` 的 `id: NexAudit-CatPawStudio` 条目里配置。设置页关于 SSO 的说明是静态文案，当前账号和未登录状态由 DSH 的「美团 SSO」设置页展示，本插件没有额外的实时 SSO 状态查询。

`apiKey` 为空时插件仍会加载（方便先装好再填凭证），但每次调用都会直接报错并提示去【设置】→【灵猫设置】填写；未安装/未登录 `dsh-sso-mt` 时调用会失败并提示去设置美团 SSO。旧 profile 中的 `mis` 会被忽略并告警，残留的默认 `conversationId` 会被静默忽略。`baseUrl` 非法、`timeoutMs <= 0` 等结构性错误会在加载时抛 `ConfigError`。默认会话 ID 配置项已删除，工具模式未显式传 `conversationId` 时使用记住的 ID，否则使用当前 DSH 会话 ID。

## 行为细节

- 工具与 ACP 请求使用 `outputType: 'INCREMENTAL'`（每个 `delta` 是增量片段，做拼接）；右侧栏对话页使用 `REALTIME`（每轮累积全文，按轮覆盖显示，新一轮重置）。所有入口都固定 `persistSessionPointer: false`，不共享 1024 活跃会话指针。
- 帧解析是跨网络分片的：缓冲文本、按空行切事件，`TextDecoder({ stream: true })` 保护被切开的 UTF-8 字节，支持 CRLF/LF、`data:` 有无空格、注释心跳行、多行 `data`。
- 未知帧类型、`audit` 帧、`[DONE]` 都会被忽略；流没有 `done` 或 `[DONE]` 直接结束也能正常返回已收到的内容。
- 非 2xx 响应会读取响应体，按 `{ code, message }` 信封提取原因（实测无效 Key：`HTTP 401：无效或已禁用的 API Key`）；非 JSON 响应退化为状态码 + 响应体片段。
- 流中出现 `error` 帧会抛错，不会把空答案静默交给模型。
- 会话 ID：默认把 DSH 会话 ID（`exec.agent.id`）作为 1024 `conversationId`；如果 1024 返回不同 ID（或显式传了 `conversationId`），按 `(baseUrl, channelKey, API Key 指纹, 当前 SSO MIS)` 的记忆沿用。切换 SSO 账号或 Key/Agent 后不会续接旧会话，并使用新的派生 ID。只有显式传 `newConversation: true` 才忘掉记忆并派生新 ID（`<dsh-session-id>-<8位随机hex>`）。记忆保存在插件进程内存里，DSH 重启后重新开始。
- 取消语义：外部 `exec.signal` 中止时原样抛出 `AbortError`（让 harness 记为中止而非失败）；自身超时抛出带毫秒数的超时错误。

## 右侧栏原生对话

- 右侧栏开始页提供「灵猫对话」入口，tab 内为原生 React 对话页（不使用官方 Web 组件 / iframe）。
- 支持多会话（打开不加载历史；点击「加载历史对话」按近 30 天、每批 20 条加载，不自动选中第一条；还有更多时列表顶部与底部提供「加载更多」，每次再取 20 条；本地内联重命名、内联确认的仅本地移除、不展示子 Agent 会话）、文本与多图、流式输出、思考块、工具卡片、停止（abort + 1024 terminate）、多会话并行与后台回合。
- 会话列表在对话区右侧，顶部 ☰ 可收起/展开；收起时仍保留「＋」新对话入口，状态保存在浏览器本地。
- 用户和灵猫有各自头像；助手 Markdown 用 DSH `MarkdownText` 渲染；助手等待正文时显示三点跳动动画；输入区是圆角卡片，左侧图片按钮、右侧圆形发送/停止按钮，Enter 发送、Shift+Enter 换行。顶部显示完整会话 ID 并支持内联重命名。
- 侧边栏新会话使用自定义 `conversationId`：`lc-dsh-<uuid>`；Host 在创建会话时生成并在首轮请求中传给 1024，顶部会话 ID、续接与历史加载都使用该 ID。旧会话保留原 ID。
- 历史来自 1024 `conversation/list` / `conversation/messages` / `conversation/tool-calls`；本地只保存选中会话、草稿、标题缓存与隐藏列表，不保存消息正文；思考历史不恢复。
- 历史用户消息里的 `[图像: URL]` / `[图片: URL]` / Markdown 图片标记由 Host 提取为 `images`，切回历史会话时重新显示原图；源 URL 失效时仍无法显示。
- Host 注册同源鉴权 actions 路由 `/api/nexaudit/chat`（`connection.fetch`，GET/POST：send/cancel/list/messages/upload）和长连接 SSE 路由 `/api/nexaudit/events`（exact `webServer` 资源路由，带鉴权）；API Key、员工 AT 不出 Host。Host 侧 `NexAuditChatService` 管理运行中回合与帧缓冲。
- `includeReasoning` 控制三个入口是否向 1024 请求 reasoning；侧边对话是否展示 thinking/reasoning 思考块由 `includeThinking` 控制（两者都开启才会显示 reasoning；thinking 帧也按 `includeThinking` 展示）。

## NTR 直连模式（ACP）

插件自带一个 ACP 桥接入口 `acp.js`，可以被 dsh-ntr 作为本地 ACP Agent 拉起：DSH 的 NTR 模式里直接和 1024 Agent 对话，流式回复、思考过程和工具卡直接显示在主聊天区，不再经过 DSH 自己的 agent 预设转发。

- 分工：dsh-ntr 负责 ACP 客户端与子进程生命周期（拉起、握手测试、空闲释放、取消）；插件 `acp.js` 只是 stdio ↔ Host 本地 socket 的薄代理；ACP 协议服务端（`createAcpServer`）在 Host 内，每连接一个实例。**不需要修改 dsh-ntr**。
- 配置复用：Host 每轮从实时配置与 `dsh-sso-mt` 解析身份，保存设置后下一句话立即生效；`acp.js` 不读取 profile/JSON/env 配置，也不接触 SSO。Host 通过 `NEXAUDIT_ACP_SOCKET` 告诉子进程本实例 socket 路径。
- 会话 ID：与工具模式不同，ACP 会话不使用 DSH 会话 ID；首轮用本地 `lc-acp-<uuid>` 作为 1024 `conversationId`，之后以 1024 返回的 ID 为准。
- 旧的 `A1024_*` / `NEXAUDIT_SETTINGS` / `NEXAUDIT_PROFILE_PATCH` / `~/.1024/settings.json` 读取已移除；`acp.js` 未设置 socket 或 Host 未启用时明确报错。

在 DSH 里的接入方式（一次性）：

1. **设置 → NTR → Agent 列表** 新建或编辑一个 Agent，显示名如 `灵猫`。
2. 启动命令填 `node <插件目录绝对路径>/acp.js`；环境变量、模型列表留空。
3. 高级 → 空闲释放覆盖（毫秒）填 `0`；权限档不要用 Auto。
4. 点「测试」应显示 `NexAudit (灵猫)` 与握手耗时；新建会话选 NTR 模式，在输入框行尾选择 `灵猫` 即可对话。

限制：不支持 `session/load`（`initialize` 返回 `loadSession: false`，`session/load` 返回 `-32601`），ACP 会话表在 Host 中与该 socket 连接同生命周期，`acp.js` 退出或被空闲释放后需要新建会话。dsh-ntr 会给出 `agent "..." does not advertise the loadSession capability; start a new session`；这是已知设计限制。请把 NTR Agent 的「空闲释放覆盖（毫秒）」设为 `0`。思考/推理过程默认不显示，可在【灵猫设置】页面打开 `includeThinking` / `includeReasoning`。已在真实 NTR 验证握手、真实会话、续接、取消和 `NEXAUDIT_ACP_SOCKET` 环境变量继承；强制空闲释放后的旧会话恢复不满足。

## 灵猫本地助手 preset

独立 bundle `@local/dsh-nexaudit-preset` 只声明 `preset-nexaudit-local`（id `nexaudit-local`、显示名「灵猫本地助手」）；工具集对齐 DSH 自带 standard preset，并增加本地/云端分工提示词：本地灵猫用本机工具操作本机，需要时调用 `ask_nexaudit_agent` 向云端灵猫单向请教。它不插入基础插件 row，可与内审套件 bundle 并存；同一 preset row 只能由一个 bundle 声明。

## 前提

- 1024 的 ACP 能力尚未开放，所以这里走的是 HTTP/SSE 的 OpenAPI 渠道。
- 1024 本机连接器方向相反（云端 Agent 调本机），与本插件无关。
- 调用方需要在能访问 `1024.sankuai.com` 的网络内。
