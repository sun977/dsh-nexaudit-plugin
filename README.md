# NexAudit-CatPawStudio（灵猫功能接入）

> 作者：Sun977

DeepSeek Harness 插件「灵猫功能接入」（英文名 NexAudit Integration）：把 1024 平台上的远程 Agent 接入 DSH，支持工具委派、原生右侧栏对话和 NTR/ACP 三种入口，并附带「灵猫本地助手」preset。

- Host 侧零运行时依赖（只用 Node 内置 `fetch` / `TextDecoder` / `AbortSignal`），兼容 Cordis 插件约定（`name`、`inject`、`apply`、`Config`）。
- **统一配置**在 **DSH【设置】→【灵猫设置】**：保存后下一次调用立即生效，无需重启；**用户 MIS 统一取自 DSH 设置 → 美团 SSO**（依赖 `dsh-sso-mt`），没有手填入口。
- **工具模式**：`ask_nexaudit_agent` 让 DSH 当前模型把 1024 远程 Agent 当作工具调用；`get_nexaudit_conversation` 查询当前会话 ID。
- **原生右侧栏「灵猫对话」**：多会话、图片、流式 Markdown、思考块、工具卡片、停止、历史按需加载；不经过 NTR，也支持会话并行和后台回合。
- **NTR / ACP 模式**：`acp.js` 作为薄代理接入 Host 内的 ACP 服务，直接在 NTR 会话里与 1024 Agent 对话。
- **灵猫本地助手 preset**：独立 bundle「灵猫本地助手」用本机工具操作本机，需要时单向调用 `ask_nexaudit_agent` 向云端灵猫请教。
- **当前边界**：ACP 不支持 `session/load`，空闲释放后旧 NTR 会话不能恢复；NTR Agent 的「空闲释放覆盖」应设为 `0`。`ctx.nexAudit` 稳定服务暂缓实现，待 audit-suite 接入排期明确后再做（见实施计划 `4.14`）。详见下文。

## 目录结构

```
NexAudit-CatPawStudio/
├── index.js              插件入口：导出 Config schema，注册工具，按需读取最新配置
├── acp.js                ACP 桥接薄代理：dsh-ntr 拉起后把 stdio 转发到 Host 本地 socket
├── client/client.js      浏览器半侧（手写 bundle）：注册「灵猫设置」页面和右侧栏「灵猫对话」
├── package.json          dsh.bundle.patch / dsh.client / exports["./client"] / peerDependencies
├── cordis.patch.yml      bundle 补丁：只带非敏感默认值（不含 apiKey）
├── locale/{zh,en}.json   插件市场/管理器展示用的标题、描述、详情
├── docs/DETAIL.md        插件市场详情页正文与实现说明
├── docs/UPGRADING.md     升级注意事项与旧配置迁移
├── docs/IMPLEMENTATION-PLAN.md  实施检查清单与验收进度
├── docs/FEATURE-ASSESSMENT.md   设计评估与决策记录
├── docs/ACP-BRIDGE-INTEGRATION.md  ACP 集成历史设计记录（当前实现看 README/DETAIL）
├── docs/ACP-SESSION-RESUME.md     未实施的 ACP 会话恢复方案
├── icon.svg
├── icon.png
├── src/
│   ├── schema.js         Config schema：所有字段 .extra('volatile', true)，apiKey .role('secret')，带取值约束
│   ├── config.js         配置默认值、resolveConfig、unwrapConfig、ConfigError、assertReady
│   ├── identity.js       dsh-sso-mt 身份解析（唯一 MIS 来源）、可选 1024 员工 AT 换票、会话 scope
│   ├── sse.js            SSE 解析器（跨 chunk 缓冲、CRLF/LF、多行 data、注释行）
│   ├── client.js         fetch + 帧累加器 + 错误/超时/取消处理；streamChat 支持逐帧回调
│   ├── acp-server.js     ACP v1 服务端协议：会话表、请求分发、SSE 帧 → session/update 映射
│   ├── acp-host.js       Host 侧 ACP socket 服务端（dsh-ntr 拉起的 acp.js 只做代理）
│   ├── chat-service.js   Host 对话服务：多会话、历史、图片、停止、后台回合
│   ├── chat-routes.js    Host 同源 JSON actions：/api/nexaudit/chat（SSE 事件由 /api/nexaudit/events 提供）
│   └── tools.js          ask_nexaudit_agent 工具定义（参数 JSON Schema、输出 schema、render）
├── packages/dsh-nexaudit-preset/   独立 preset bundle：灵猫本地助手
└── test/                 node:test 测试（本地 mock SSE 服务 + 假 primitives 驱动客户端 bundle）
```

## 配置怎么填

使用前请确认已安装 **dsh-sso-mt**，并在 **DSH 设置 → 美团 SSO** 登录当前员工账号。然后在 **【设置】→【灵猫设置】**（插件行清单里的「配置」按钮也打开同一页面）填写并保存。

设置页头部与美团 SSO 设置页风格一致：第一行是 18px 灵猫图标、标题「灵猫设置」、版本徽章和「作者: Sun977」，第二行是说明文字。版本和作者由 Host 从 `package.json` 返回，不在浏览器硬编码。

表单从上到下为：SSO 说明、**BaseUrl**、**API Key**、只读的 `channelKey`、`timeoutMs`，以及 `includeReasoning` / `includeThinking` / `useSsoAuthCredential` 三个开关。API Key 紧跟在 BaseUrl 下方；地址字段只显示 `BaseUrl`，具体用途写在小字提示里。SSO 当前账号由 DSH 的美团 SSO 设置页展示，灵猫设置页只提供静态说明，不额外查询登录态。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `baseUrl` | `https://1024.sankuai.com` | 1024 平台地址，**实际用于全部 SSE、REST、图片上传请求，也作为 SSO 员工票据的受众地址**；离线环境 `https://1024.inf.test.sankuai.com` |
| `apiKey` | —（无默认） | `rmk_` 开头的 OpenApi Key，调用时必填。**只写不回显**：页面只显示「已配置 / 未配置」，留空保存保持原密钥不变 |
| `channelKey` | `openapi` | **固定为 `openapi`（独立 OpenAPI 渠道）**，设置页只读置灰，不允许用户修改；旧 profile 中的其他值会被忽略 |
| `timeoutMs` | `300000` | 整次 SSE 调用超时；每次调用按最新配置动态生效（不写进工具定义） |
| `includeReasoning` | `false` | 设置页开关（也可 patch）：是否请求 1024 返回 reasoning 内容；工具/ACP 收进返回值 `thinking`，侧边对话中还需开启 `includeThinking` 才显示思考块 |
| `includeThinking` | `false` | 设置页开关（也可 patch）：是否收集 thinking/reasoning；工具/ACP 收进返回值 `thinking`，侧边对话中控制是否展示思考块 |
| `useSsoAuthCredential` | `false` | 是否由 Host 用 `dsh-sso-mt` 换取受众为 1024 的员工 AT 并放进 `authCredential` 以减少 CIBA 授权。关闭：不携带该字段，1024 走自身沙箱票据/CIBA；开启：仅对 BootTicket / Token Exchange 沙箱模板生效，取票失败会省略票据、提示一次并退回 CIBA，不循环重试。工具、ACP、右侧栏共用 |

默认会话 ID 配置项已删除；工具模式未显式传入 `conversationId` 时使用该 DSH 会话记住的 ID，否则使用当前 DSH 会话 ID。右侧栏新会话使用自己的 `lc-dsh-<uuid>`，ACP 会话使用自己的 `lc-acp-<uuid>`，三者互不复用。旧 profile 中残留的 `mis` 会被忽略并告警一次，残留的默认 `conversationId` 会被静默忽略；请把它们从用户层补丁中删除。MIS 只来自 `dsh-sso-mt`，不存在第二种登录或手填入口。

保存后 DSH 把这些值写进 profile 的**用户层**补丁（`~/.dsh/profiles/desktop/cordis.patch.yml` 的 `id: NexAudit-CatPawStudio` 条目），不会改动插件包目录。密钥值只在 Host 进程里，浏览器拿到的只有 `secrets: [{ path: ['apiKey'], set }]`。

## 接入到 DSH

环境要求：Node.js `>=20.11`、DSH `^0.4.0-rc.1`，并安装 `dsh-sso-mt`。以下以本机 `desktop` profile 为例。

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

   要点：**删掉 `apiKey: ''` 和旧的 `mis: ''`**（旧占位空串会被当成「已配置」显示），**删掉 `disabled: true`**（插件需要启用）。如果整条都不存在，把本仓库 `cordis.patch.yml` 的 `- insert:` 段合并进去即可。从旧版本升级时，把旧条目里的 `id` / `name` 改成上面的值即可保留已有配置。

3. 重启 DSH（Host 代码与 schema 变更需要一次重启；之后在【设置】里保存的值即时生效，不用再重启）。打开 **设置 → 灵猫设置**，填好 `apiKey` 保存后，登录美团 SSO，即可在对话里让模型调用 `ask_nexaudit_agent`。

### 排查

- **设置 → 灵猫设置** 没有出现：确认第 2 步条目没有 `disabled: true`、已重启；客户端页面只在 Host 服务该命名空间时注册。
- 页面显示「灵猫功能接入尚未就绪」：插件 Host 侧未加载成功，看 DSH 日志里的 `NexAudit-CatPawStudio` 报错（例如 `ConfigError` 字段非法）。
- 调用报「未登录美团 SSO」：到 DSH 设置 → 美团 SSO 登录；调用报「配置未完成」：填写 `apiKey`。
- 设置页已经修改但界面仍是旧内容：客户端改动刷新页面；Host 侧代码或 schema 改动需完整重启 DSH。`plugin_manager` 热重载返回 `restart-required` 时也以完整重启为准。
- NTR 空闲释放后发消息报 `agent "..." does not advertise the loadSession capability; start a new session`：这是当前不支持 `session/load` 的已知限制，不是本次配置错误；把 Agent 的空闲释放覆盖设为 `0`，已释放的旧会话需新建。

## NTR 直连模式（ACP）

除了让 DSH 模型调用工具，本插件还可以作为 **ACP Agent** 被 dsh-ntr 拉起：在 DSH 的 NTR 模式里直接和 1024 上的 Agent 对话，流式回复、思考过程、工具卡都显示在主聊天区。

分工：

- **dsh-ntr**：ACP 客户端 + 进程管理（拉起/握手/空闲释放/取消）。
- **插件 `acp.js`**：只是一个 stdio ↔ Host 本地 socket 的薄代理；不再读取 profile/JSON/env 配置，也不接触 SSO。
- **Host 侧 ACP 服务**：ACP 协议、实时配置读取和 MIS 解析都在 NexAudit Host 中；每个 socket 连接一个 `createAcpServer` 实例。NexAudit 插件启动时在 `$DSH_HOME/nexaudit/` 下创建本实例的 socket，并通过 `NEXAUDIT_ACP_SOCKET` 告诉 `acp.js` 连接（dsh-ntr 会继承 Host 的 `process.env`）。
- **配置**：仍然只在【设置】→【灵猫设置】填写；每轮从实时配置和 `dsh-sso-mt` 身份解析，保存设置后下一句话立即生效，不用重启 DSH、bridge 或 NTR。

### 配置 dsh-ntr

1. 确认 profile 已安装并启用 `dsh-ntr`。
2. DSH → **设置 → NTR → Agent 列表**，新建或编辑一个 Agent：

   | 字段 | 值 |
   | --- | --- |
   | 显示名 | `灵猫` |
   | 启动命令 | `node /绝对路径/dsh-nexaudit/acp.js`（Windows 写成 `node C:\...\dsh-nexaudit\acp.js`） |
   | 工作目录 | 任选一个已存在的目录 |
   | 环境变量 | 留空（`NEXAUDIT_ACP_SOCKET` 由 NexAudit Host 自动注入并被 NTR 子进程继承，不要手填） |
   | 高级 → 空闲释放覆盖（毫秒） | `0`（上下文保存在 bridge 进程内存里，进程被回收会失忆） |

   通过 profile 软链接入时，启动命令也可以写
   `node ~/.dsh/profiles/desktop/node_modules/@local/NexAudit-CatPawStudio/acp.js`。

3. 点「测试」应显示 `NexAudit (灵猫)` 与握手耗时（需要 DSH 中 NexAudit Host 插件已启用；握手不校验凭证）。
4. 新建会话 → 选 **NTR 模式** → 输入框行尾选择 `灵猫` → 直接发消息。
5. 权限档**不要用 Auto**：dsh-ntr 的 Auto 档会对每张 ACP 工具卡自动审查并报红（工具实际已在 1024 侧执行）。

### 行为与配置说明

- 思考/推理过程默认不显示；在【设置】→【灵猫设置】打开 `includeThinking` 或 `includeReasoning` 后会以思考块展示。
- 每个 ACP 会话独立维护自己的 1024 `conversationId`（首轮先用本地 `lc-acp-<uuid>` 会话 ID，1024 在 `meta`/`done` 里返回的 ID 优先覆盖），与工具模式的会话记忆互不影响；插件配置不再提供默认会话 ID。
- 旧的 `A1024_*` / `NEXAUDIT_SETTINGS` / `NEXAUDIT_PROFILE_PATCH` / `~/.1024/settings.json` 配置读取已全部移除；`acp.js` 未设置 `NEXAUDIT_ACP_SOCKET` 或 Host 未启用时会明确报错退出。
- 错误（缺配置、HTTP 非 2xx、`error` 帧、超时）会以 `⚠️` 文本出现在对话里，bridge 进程不会退出；`session/cancel` 会中止 HTTP 流并以 `cancelled` 结束本轮。
- **不支持 `session/load`（已知限制）**：`initialize` 明确返回 `loadSession: false`，`session/load` 返回 `-32601`；ACP 会话表保存在 Host 的该 socket 连接实例中，`acp.js` 退出/被回收或 Host 卸载后会丢失协商标识。强制空闲释放后，dsh-ntr 会报 `agent "..." does not advertise the loadSession capability; start a new session`，此时新建 NTR 会话即可，旧会话无法恢复。因此 NTR Agent 的「空闲释放覆盖（毫秒）」应填 `0`，对话中也不要重启 DSH。要支持恢复需另行实现 `session/load` 与会话持久化，详见 [ACP-SESSION-RESUME.md](./docs/ACP-SESSION-RESUME.md)（未实施）。
- 已在真实 DSH/NTR 中验证：NTR 设置页的测试握手、真实会话首轮/续接/取消均可用，`NEXAUDIT_ACP_SOCKET` 通过 Host `process.env` 被 NTR 子进程继承；唯一不满足的是上述空闲释放后恢复旧会话。

## 右侧栏「灵猫对话」

不需要 NTR，直接在 DSH 右侧栏打开与云端灵猫的原生对话页：

- 右侧栏开始页会出现「灵猫对话」入口；点击后在右侧栏打开灵猫 tab。
- 多会话列表：打开时不加载历史列表；点击「加载历史对话」按近 30 天、每批 20 条加载，加载后不自动选中第一条；还有更多时列表顶部和底部都会出现「加载更多」，每次再取 20 条；支持新建、切换、本地重命名、「从列表移除」（仅本地列表，不删除 1024 服务端记录；运行中会先提示停止）。不展示子 Agent 会话。
- 会话列表位于灵猫对话区右侧；顶部 ☰ 可收起/展开列表，收起时顶部仍保留「＋」新对话入口，收起状态保存在浏览器本地。历史加载按钮位于列表顶部（收起时展开列表后可见）。
- 侧边栏新会话的 `conversationId` 由本插件统一生成：`lc-dsh-<uuid>`（如 `lc-dsh-09f3ac47-d8b7-4daa-9a66-8c6ff6fafa5a`），首次发送就随请求传给 1024，顶部显示完整会话 ID，列表续接和历史加载都使用这个 ID。此前已创建的旧会话保留 1024 原 ID。顶部标题支持内联重命名，列表中的重命名和移除确认也都是内联操作，不使用浏览器 `prompt` / `confirm`。
- 消息：用户和灵猫分别显示头像（灵猫使用插件 `icon.png`）；助手正文用 DSH `MarkdownText` 渲染 GFM、代码块、链接和表格；流式输出、可折叠思考块、工具调用卡片、错误提示；支持文字和多张图片（经 Host 代理上传到 1024 `assets/images`，带缩略图预览和移除）。助手开始本轮但尚无正文时显示三点跳动的等待动画，开始输出后自动消失。
- 输入区：圆角输入卡片、无边框多行输入框；左下角图片按钮，右下角圆形发送/停止按钮；Enter 发送、Shift+Enter 换行。没有模型选择、审批、上下文选择等未实现按钮。
- 历史图片恢复：切换或刷新历史会话时，Host 会从用户消息的 `[图像: URL]`、`[图片: URL]` 或 Markdown 图片标记中提取 URL，交给前端重新显示原图；原图地址本身过期时仍无法显示。
- 停止：abort Host 侧请求，并在已知 `conversationId` 时调用 1024 terminate。
- 每个会话同一时间只跑一轮，不同会话可以并行；切换会话后原会话在 Host 后台继续，完成状态会更新到列表。
- 对话页请求固定 `channelKey: openapi`、`persistSessionPointer: false`，会话与 1024 网页/大象等其他通道互相独立；`/session/open`、`/session/current`、`inheritFromChannel` 不使用。
- 历史来自 1024 的 `conversation/list`、`conversation/messages`、`conversation/tool-calls`；本地只在浏览器按 SSO 用户/Key scope 保存选中会话、草稿、标题/重命名缓存和隐藏列表，不保存消息正文。思考文本不在 1024 历史接口中，刷新后不恢复。
- 页面 actions 走同源 `/api/nexaudit/chat`（DSH 登录鉴权，`connection.fetch` 的 GET/POST），长连接 SSE 事件走带鉴权的 exact `webServer` 路由 `/api/nexaudit/events`；API Key 与员工 AT 只在 Host 使用，不出现在浏览器；对话页使用 `REALTIME` 输出，工具/ACP 保持 `INCREMENTAL`。
- 不实现 1024 的结构化 `ask_user_question` 卡片；`ask_user_question` 只属于灵猫本地助手 preset 的本地工具。

## 灵猫本地助手 preset（`@local/dsh-nexaudit-preset`）

独立 bundle 包：`@local/dsh-nexaudit-preset`（版本 `0.1.0`，作者 Sun977），代码位于本仓库 `packages/dsh-nexaudit-preset`，只声明一条 preset row `preset-nexaudit-local`（preset id `nexaudit-local`，显示名「灵猫本地助手」）。它有自己的 `package.json`、`cordis.patch.yml`、`locale` 标题/描述、`icon.png` 和 [README.md](./packages/dsh-nexaudit-preset/README.md)，**不在主插件包内**，需要与主插件分别安装。工具集对齐 DSH 自带 standard preset（含 subagent、schedule、goal、plan/compaction、plugin manager 等）；本机操作由本地灵猫完成，需要时调用全局工具 `ask_nexaudit_agent` 向云端灵猫单向委派。安装：

```bash
# 通过 Plugins 页面添加，或：
dsh plugin --profile desktop add <插件仓库目录>/packages/dsh-nexaudit-preset
```

该 bundle 不插入 `NexAudit-CatPawStudio` 或其他基础插件 row；远端工具是否可用取决于 NexAudit 插件与美团 SSO 登录。未来被内审套件引用时，同一 preset row 只能由一个 bundle 声明。当前已在真实 DSH 中验收新会话选择「灵猫本地助手」、本地工具和远端工具可用。

## 工具 `ask_nexaudit_agent`

入参：

- `message`（必填）：发给 1024 Agent 的完整问题，需自包含（对方看不到 DSH 侧上下文）。
- `conversationId`：可选，指定要续接的 1024 会话 ID；不传则使用当前 DSH 会话记住的 ID，否则默认直接使用当前 DSH 会话 ID（`exec.agent.id`）作为 1024 会话 ID，同一 DSH 对话天然复用。
- `newConversation`：可选，仅当用户明确要求重新开启一个对话时传 `true`，插件会忘掉记住的会话 ID，并基于 DSH 会话 ID 派生一个新 ID（`<dsh-session-id>-<8位随机hex>`）重新开始。
- `systemPrompt`：本次覆盖系统提示词。
- `model`：本次覆盖模型。
- `includeReasoning`：本次是否要求 1024 返回推理内容。

默认情况下，DSH 会话 ID 与 1024 `conversationId` 是同一个 ID：插件把 `exec.agent.id` 直接作为 `conversationId` 发给 1024，所以用户只需要认一个 ID，模型也无需每次回传；如果 1024 返回了不同的会话 ID（或显式传了 `conversationId`），插件会记住该 ID 并在本 DSH 对话后续调用中沿用。会话记忆按 `(baseUrl, channelKey, apiKey 指纹, 当前 SSO MIS)` 隔离；切换美团 SSO 账号或 1024 Key/Agent 后不会续接旧会话，并会使用新的派生会话 ID。不同 DSH 对话互不影响。该记忆保存在插件进程内存里，DSH 重启后会重新开始。所有入口请求固定 `persistSessionPointer: false`。

可选参数传 `null`、空字符串或空白都会被当成「未传」，回退到已记住的会话 / DSH 会话 ID（`includeReasoning` 也接受 `'true'` / `'false'` 字符串）；只有非空且类型错误的值（如 `conversationId: 42`、`includeReasoning: 'maybe'`）才报错。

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

用户可以在对话里直接问“当前 1024 会话 ID 是多少？”，模型会调用 `get_nexaudit_conversation` 返回：当前 DSH 对话使用的 1024 `conversationId` 和 DSH session id；默认两者相同，返回文案会注明“与 1024 会话 ID 相同”；没有 DSH 会话标识时为空并说明下一次调用会由 1024 分配。它读取当前 `dsh-sso-mt` 身份（通常只读本地快照，快照未就绪时会尝试校验），不调用 1024。`ask_nexaudit_agent` 的结果末尾也始终显示 `conversationId=…`。

## SSE 协议要点（`POST /openapi-v3/react/chat/stream`）

- 请求头：`Content-Type: application/json`、`Accept: text/event-stream`、`X-API-Key: rmk_...`
- 请求体：`contentList`（`TEXT`/`IMAGE`）、`mis`（Host 从 `dsh-sso-mt` 解析）、`persistSessionPointer: false`、`outputType`（工具/ACP 为 `INCREMENTAL`，右侧栏对话页为 `REALTIME`），可选 `conversationId` / `channelKey` / `systemPrompt` / `model` / `includeReasoning` / `authCredential`
- 帧：`meta`（conversationId/traceId/model/qid）、`thinking`、`reasoning`、`tool`（`extension.toolName/status/parameters`）、`delta`（增量文本）、`audit`（忽略）、`done`（messageId + token 统计）、`error`（抛错），末尾 `data: [DONE]`
- 未知帧类型必须忽略（协议可扩展）

## 设置页实现要点（给后续维护者）

- Host 侧：`src/schema.js` 的每个字段都 `.extra('volatile', true)`，`apiKey` 加 `.role('secret')`。DSH 的 `dsh-settings` 从插件导出的 `Config` 生成表单；只有 volatile 字段能被设置页编辑。
- 当前 schema 不再声明默认 `conversationId`；`channelKey` 仅保留兼容字段，运行时固定为 `openapi`，设置页用只读置灰的 `SettingsValueField` 展示。`src/config.js` 的 `resolveConfig` 忽略旧 profile 里的 `conversationId`、其他 `channelKey` 值和 `mis`。
- 活更新：Cordis 把 volatile 字段以 `{ get() }` 引用传给 `apply()`，设置页保存时**原地更新**这些引用。`index.js` 因此传一个 `readConfig` 读取器给 `createTools()`，每次 `execute` 重新读（`unwrapConfig` 负责解引用），所以不需要重启，也不需要重新注册工具。
- 浏览器侧：Schema 只会生成「数据」，不会自动生成界面，所以 `client/client.js` 手写注册了 `settings.section`（id = entry id = `NexAudit-CatPawStudio`），用 `@deepseek-ai/dsh-client-ui-primitives` 的 `SettingsFormModel` / `SettingsForm` / `SettingsValueField` / `SettingsSecretField` 渲染；同时注册 `settings.section.icon` 作为设置侧栏图标。
- 设置页头部：第一行是 18px `icon.png`、标题、版本徽章和作者，第二行是说明。`/api/nexaudit/chat?action=version` 由 Host 返回 `{ version, author }`（来自 `package.json`）；客户端不硬编码版本号。表单顺序为 SSO 说明、BaseUrl、API Key、只读 `channelKey`、`timeoutMs`、三个布尔开关。
- 密钥写入：secret 字段的草稿只有非空才提交，提交走 `scope.mutate([{ op: 'set', path: ['apiKey'], value }])`（路径 op 专为 redacted secret 设计）。

## 开发

```bash
npm test
# 等价于：node --import ./test/schemastery-hook.mjs --test test/*.test.mjs
```

- `@deepseek-ai/schemastery` 是 DSH 运行时共享包，插件只声明 peer 依赖、不放进自己的 `node_modules`。本地跑测试时 `test/schemastery-hook.mjs` 会把该说明符回退解析到 `$DSH_1024_SCHEMASTERY` 或同级开发目录 `dsh-plugin-work/testdeps` 里的副本。
- 全部测试都在本地 mock 上跑：SSE 分片解析、UTF-8 跨 chunk 切分、增量拼接、帧过滤、非 2xx 错误信封、error 帧、超时、调用方取消、配置校验与工具输出 schema；`dsh-sso-mt` 身份解析与账号切换会话隔离、`useSsoAuthCredential` 开关与降级；schema/volatile 解引用与「保存凭证后无需重新注册即可生效」；客户端 bundle 的加载、设置页表单、密钥路径 op、configured 徽标、侧栏 tab 注册；ACP Host socket + `acp.js` 薄代理的握手、流式文本/思考/工具卡、多轮会话续接、`session/cancel`、错误提示与每轮实时配置；对话服务的 REALTIME 发送、取消/terminate、历史/工具调用、图片上传。
  - ACP 测试在内存中启动 `createAcpHost` + 本地 mock SSE，再 spawn `acp.js` 连接 socket，不依赖 `@agentclientprotocol/sdk`，也不修改 `dsh-ntr`。
- 已用无效 Key 对真实接口做过冒烟：返回 `HTTP 401：无效或已禁用的 API Key`，被正确包装成 `GatewayError(status=401, code="401")`。
- 客户端设置页使用假 `react` / 假 `ui-primitives` / 假 `configForms` 做模块级验证；右侧栏和设置页也已在真实 DSH/Desktop 中做过手动验收（多会话、图片、历史、重命名、移除确认、Markdown、设置保存与版本信息）。本轮实机验收结果与剩余项以 [IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) 为准。
