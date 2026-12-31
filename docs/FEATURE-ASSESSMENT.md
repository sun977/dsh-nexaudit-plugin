# 灵猫功能接入能力演进评估：SSO 身份、原生对话页与本地 preset

> 版本：v1.1 ｜ 更新日期：2026-12-31 ｜ 状态：主体已实施并通过多轮实机验收；剩余收尾项见 [IMPLEMENTATION-PLAN.md](./IMPLEMENTATION-PLAN.md)
> 范围：灵猫功能接入（NexAudit-CatPawStudio）插件的三个设想——MIS 统一走 dsh-sso-mt、不依赖 NTR 的原生对话页、灵猫本地助手 preset。
> 说明：文中 DSH / dsh-sso-mt / dsh-ntr 的行为基于当前安装环境（DSH 0.4.0-rc.2、dsh-sso-mt 0.1.3、dsh-ntr 0.8.9）的源码与文档核对；标注「待验证」的条目尚未在真实环境验证。
>
> **阅读提示**：本文是能力演进评估与设计决策记录，保留当时的讨论过程；**当前功能、配置和操作说明以 [README.md](../README.md)、[DETAIL.md](./DETAIL.md) 为准**。正文中“现有能力/改造前”等表述指 2026-12-31 初版评估时的基线，不代表当前状态；当前已实现的能力包括原生右侧栏对话、Host 内 ACP 服务、独立「灵猫本地助手」preset、`dsh-sso-mt` 单一身份和 `useSsoAuthCredential`。

---

## 0. 结论摘要

三个设想均已完成主体实现，并已通过多轮真实 DSH 验收；难度与依赖不同：

| 设想 | 可行性 | 改动量 | 当前状态 |
| --- | --- | --- | --- |
| 一、MIS 统一由 dsh-sso-mt 提供 | 高 | 中 | 已实现；工具/ACP/右侧栏/设置共用，无手填 MIS |
| 三、灵猫本地助手 preset | 高 | 小 | 已实现并实机验收；独立 bundle「灵猫本地助手」 |
| 二、不依赖 NTR 的原生对话页 | 高 | 大 | 已实现并持续验收；原生右侧栏、多会话、图片、历史、后台回合 |

三条边界（均已由用户确认，见 §6）：

1. **本地 preset 的「双重能力」明确是单向委派（已确认）**：本地灵猫用本机工具操作本机，需要时调用 `ask_nexaudit_agent` 向云端灵猫请教；云端灵猫看不到本机上下文，也**不能调用本机工具**。用户已明确：不期待云端灵猫反过来操作本机，本机操作全部由本地灵猫预设负责，此点不再作为待讨论项。
2. **原生对话页是独立于 DSH 会话日志的新模块**：用户通过前端 / 右侧栏对话**直接**和云端灵猫交流（1024 自身 HTTP 接口的 SSE），不经过 DSH 模型；它的会话状态由插件自己管理，不进入 DSH 上下文。它不是 `ask_nexaudit_agent` 那种“把远端灵猫包成一个 tool 给 DSH 模型调用”的方式；tool 保留给本地 preset 委派使用，两条入口面向不同使用者。
3. **全系统只有一个 SSO 登录（dsh-sso-mt）**：工具委派、右侧栏对话、NTR/ACP 桥接虽然入口不同，但都只从 `dsh-sso-mt` 的同一个登录态解析当前用户 MIS；设置页不提供手填 MIS，页面不自行登录、不接收或保存 MIS，也没有第二种 SSO 登录。ACP 桥接本身不涉及 SSO 登录（它只做 ACP ↔ 1024 SSE 转换），所需 MIS 由 Host 从 `dsh-sso-mt` 解析后传给 bridge（见 §2.4）。1024 的 API Key 是 Agent 的平台接入凭证，不是用户身份来源，不能替代 MIS。

---

## 1. 现有能力与事实依据

### 1.1 当前入口与形态（2026-12-31 起）

- **工具模式**：`ask_nexaudit_agent`、`get_nexaudit_conversation`，把 1024 SSE 帧累加成完整答案返回给 DSH 模型（见 [README.md](../README.md)「工具」章节）。
- **设置页**：**「灵猫设置」**；`BaseUrl`、API Key、只读 `channelKey`、`timeoutMs`、`includeReasoning`、`includeThinking`、`useSsoAuthCredential` 均为 volatile 配置，保存后即时生效；`apiKey` 只在 Host，旧 `mis` 与默认 `conversationId` 已移除。页面头部显示图标、标题、版本徽章和作者。
- **原生右侧栏「灵猫对话」**：`client/client.js` 注册 `sidebarRightTabs` 与 guide entry；Host 侧由 `NexAuditChatService` + `src/chat-routes.js` + `/api/nexaudit/events` 提供多会话、图片、`REALTIME` 流式、历史、停止和后台回合。
- **NTR/ACP 模式**：`acp.js` 是 stdio ↔ Host 本地 socket 的薄代理；ACP 协议服务端在 Host 内，每连接一个 `createAcpServer` 实例（见 [acp.js](../acp.js)、[src/acp-host.js](../src/acp-host.js)、[src/acp-server.js](../src/acp-server.js)）。**当前不支持 `session/load`，空闲释放后需新建会话。**
- **灵猫本地助手 preset**：独立 bundle `@local/dsh-nexaudit-preset`，只声明「灵猫本地助手」一条 preset row；本地工具 + 可用时调用远端 `ask_nexaudit_agent`。
- **统一的 1024 客户端**：`streamChat` + 帧累加器，工具、ACP 和 Host 对话服务共用（见 [src/client.js](../src/client.js)）；SSE 解析在 [src/sse.js](../src/sse.js)。

### 1.2 关键代码位置

| 关注点 | 位置 |
| --- | --- |
| 插件入口、注册工具与 Host 服务 | [index.js](../index.js) `apply()` |
| 配置 schema（无 `mis`、无默认 `conversationId`） | [src/schema.js](../src/schema.js)、[src/config.js](../src/config.js) `DEFAULTS` / `resolveConfig` |
| 身份解析与 MIS/员工 AT | [src/identity.js](../src/identity.js) |
| 请求体构造（MIS 由 Host 注入） | [src/client.js](../src/client.js) `buildPayload` |
| `assertReady` 校验 `apiKey` 与 SSO 登录 | [src/config.js](../src/config.js) `assertReady` |
| ACP socket 服务与协议 | [src/acp-host.js](../src/acp-host.js)、[src/acp-server.js](../src/acp-server.js)、[acp.js](../acp.js) |
| 右侧栏对话服务与路由 | [src/chat-service.js](../src/chat-service.js)、[src/chat-routes.js](../src/chat-routes.js) |
| 客户端设置页与右侧栏页面 | [client/client.js](../client/client.js) |
| 工具输出渲染 | [src/tools.js](../src/tools.js) |
| 本地 preset bundle | [packages/dsh-nexaudit-preset](../packages/dsh-nexaudit-preset) |

### 1.3 环境事实（当前 profile）

- 当前 DSH 版本 `0.4.0-rc.2`；dsh-sso-mt 0.1.3 的 `engines.dsh` 为 `^0.4.0-rc.1`，兼容。
- **实际加载来源已改为工作区（2026-12-31）**：已卸载 profile 内旧的 `packages/dsh-nexaudit-plugin` 注册，并通过 `plugin_manager` 重新安装工作区目录；现在 profile 的 `package.json` 依赖与 `node_modules/@local/NexAudit-CatPawStudio` 软链都指向 `/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-nexaudit`，当前版本 `1.3.2`。用户层 `cordis.patch.yml` 未改动（apiKey 等配置保留）。旧的 `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin` 是用户有意保留的正式版克隆，开发版完成后会先 `git pull` 再切回，**不要删除或改动**。
- **`dsh-1024-gateway` 当前不在 profile 加载中（2026-12-31 核对并清理残留）**：profile 的 `package.json` 依赖和 bundle 列表已无该包，`cordis.patch.yml` 无引用，实时配置里也查不到它的条目；profile 内未被引用的软链与目录已删除。**用户已说明：该插件预留给以后接入其他远端 1024 Agent 的 ACP/NTR 通道，必须配合 NTR 使用，与本方案（灵猫）无关，不在本次范围**；工作区仓库目录保留，也不作为后续清理项。
- `dsh-sso-mt` 已在 profile 中安装并启用，提供 `ctx.mtSso` Host 服务（见其 `index.d.ts`）：`snapshot()`、`onChange()`、`check()`、`login()`、`whoami()`、`getAccessToken(audience)` 等；登录态由 `ctx.credentials` 持久化，重启 DSH 后仍有效。

### 1.4 与 1024 接口文档的差异

依据 [1024 Gateway HTTP 接口使用指南](https://km.sankuai.com/collabpage/2756210080)：

- 评估时插件固定 `outputType: 'INCREMENTAL'`；后续实现已让**右侧栏对话页使用 `REALTIME`（真流式、按轮累积覆盖）**，工具与 ACP 继续使用 `INCREMENTAL`。文档同时把 `REALTIME` 标为推荐，`INCREMENTAL` / `FULL` 标为伪流式。
- 文档明确提示 SSE 流式接口是长连接、资源占用突出、不稳定；另有 HTTP Callback 推送模式。
- 文档提供会话列表、会话消息、工具调用查询、终止会话（`/openapi-v3/react/conversation/terminate`）等接口，以及回答 `ask_user_question` 时回传 `toolCallId` 的约定。

---

## 2. 设想一：MIS 统一走 dsh-sso-mt

### 2.1 结论

**可行。** 不再提供用户手填 MIS 的能力，统一由当前登录的 dsh-sso-mt 身份推导。**这是全系统唯一的身份来源**：工具模式、右侧栏对话、ACP 桥接共用，不存在其他 SSO 登录或第二个身份入口。主要工作在 Host 侧接入和 ACP 子进程的身份传递。

### 2.2 身份来源

`dsh-sso-mt` 已提供：

- `ctx.mtSso.snapshot()`：不含 token 的登录状态；`status === 'connected'` 时 `user` 含 `{ mis, name, empId? }`。
- `ctx.mtSso.whoami()`：读取当前登录用户（会发网络请求）。
- `ctx.mtSso.onChange(listener)`：登录态变化通知。
- `ctx.mtSso.check()`：校验已存登录并刷新快照，不打开浏览器。

### 2.3 Host 侧方案

- 插件增加**可选** `mtSso` 注入（不要写成硬依赖；未安装 dsh-sso-mt 时插件仍应加载，但调用时给出明确错误）。
- 每次调用前解析 MIS：优先使用 `snapshot()` 中已登录的 `user.mis`；状态不明时 `check()`，仍失败再 `whoami()`；可订阅 `onChange` 做缓存，避免每次网络请求。
- 未登录 / 环境不可用时**失败即止**，报「请先在 DSH 设置 → 美团 SSO 登录」，不回退到手动 MIS。
- 删除 `mis` 配置字段与设置页输入框；设置页提供 SSO 静态说明。评估中设想的“实时展示当前 SSO 账号 / 未登录状态”最终没有实现，用户验收时按当前静态说明通过（见实施清单 1.5b）。
- 工具参数中不增加 `mis`，避免模型代替用户填身份。`mis` 只能来自 Host 侧解析结果。

### 2.4 ACP 桥接：不涉及 SSO 登录，只涉及 MIS 传递

**评估时的代码基线（历史；后续已重构）**：当时 `acp.js` 与 `src/acp-server.js` 只做 ACP v1 与 1024 SSE 的协议转换，不 import `dsh-sso-mt`、不发起任何 SSO 登录、不读取 credentials 文件；dsh-ntr 只负责拉起/管理子进程，也不参与身份。当时 `loadBridgeConfig()` 从 `A1024_MIS` 环境变量、`NEXAUDIT_SETTINGS` 指向的 JSON、profile 补丁行、旧 `settings.json` 读取 `mis`，`assertReady()` 要求 `mis` 非空，`buildPayload()` 直接把它填入请求体。因此「统一走 dsh-sso-mt」对 ACP 的改动只在于 **MIS 的来源**，不需要让 bridge 去接 SSO 或登录。后来已采用 Host 内 ACP 服务方案，上述 `loadBridgeConfig()` 和手填来源均已移除。

难点在于：`acp.js` 是 dsh-ntr 拉起的独立子进程，**拿不到 Host 的 `ctx.mtSso`**，所以需要一个把 Host 已解析的 MIS 传给 bridge 的机制。

- **v1 方案：Host 写运行时身份文件，bridge 每轮读取（bridge 仍不做 SSO 登录）。**
  - Host 插件在 SSO 状态变化时，把 `{ version, mis, accessEnv, updatedAt }` 原子写入仅当前用户可读的文件（例如 DSH_HOME 下的 `nexaudit/session.json`，权限 0600），登出/不可用时删除。
  - `acp.js` 每轮通过现有的 `loadBridgeConfig()` 路径读取该文件并校验新鲜度；缺失或过期则报明确错误，不发请求。bridge 只消费一个字符串 `mis`，不感知 SSO 细节。
  - 不推荐让子进程直接读 `~/.dsh/.credentials.yaml` 或重造 OIDC 登录逻辑（耦合 dsh-sso-mt 内部实现，且证书刷新/环境切换难以处理）。
- **备选方案**：bridge 通过本地 IPC/HTTP 向 Host 查询当前 MIS；同样不发起 SSO 登录，只是换一种身份传递通道。
- **后续方案**：把 ACP 服务端逐步收进 Host 进程，`acp.js` 只做 stdio ↔ 本地 IPC 的薄代理，身份、会话取消、配置全部统一。改动更大，可留到需要时再做。

注意：评估时 bridge 的 `A1024_MIS`、profile 中的 `mis` 都是用户手填来源；后来按「只有 dsh-sso-mt 一个来源」的要求全部移除，当前 bridge 不再读取这些值。

#### 2.4.1 三种方案对比与推荐

| 维度 | 方案一：运行时身份文件 | 方案二：bridge 向 Host 查询（本地 IPC/HTTP） | 方案三：ACP 服务端进 Host，acp.js 薄代理 |
| --- | --- | --- | --- |
| 身份实时性 | 依赖 Host 写入；文件可能滞后或残留旧值 | 每轮查询，始终是 Host 当前登录态 | 每轮直接读 `ctx.mtSso`，无需传递身份 |
| 失效行为 | 崩溃/禁用/登出未清理时可能继续用旧 `mis`；需 TTL/心跳兜底 | Host 不可达则查询失败，明确报错（fail closed） | 同方案二；连接断开即结束 ACP 会话 |
| 身份一致性 | 多个 Host 实例可能互相覆盖；bridge 仍可能读到手填配置 | 每次查询都命中 Host；需用每 Host 的 socket 路径避免串 Host | 身份只存在于 Host，bridge 不接触 `mis` |
| 安全 | 0600 文件，同 OS 用户可读；`mis` 非密钥，风险低 | 推荐 Unix domain socket / Windows 命名管道（目录/管道权限隔离），比 localhost HTTP 少端口暴露与鉴权代码 | 同方案二，身份不出 Host 进程 |
| 实现成本 | **最低**：写/读文件 + 原子替换 | 中：Host socket 服务端 + bridge 客户端 + 超时/错误协议 | 中高：需要本地 socket 与 stdio 代理；但可复用现有 `createAcpServer` 的 `input`/`output` 流接口，`acp-server.js` 基本不改 |
| 配置读取 | bridge 继续自己读 profile 补丁（与 Host 可能不一致） | 同方案一，bridge 仍读 profile | 配置、身份、取消、会话状态统一由 Host 提供，bridge 变薄 |
| 对 NTR 的影响 | 无 | 无 | 无（NTR 仍启动 `node acp.js`）；但 `acp.js` 必须连上 Host，Host 不可用就报错 |
| 测试与长期维护 | 文件测试简单；多一份同步状态 | 需要 socket 测试桩；多一条 IPC 协议要维护 | 需要 socket 测试桩；但 Host 逻辑可直接单测，长期最干净 |

**排序与建议**

- 只看「身份正确性与一致性」：**方案三 > 方案二 > 方案一**。
- 只看「当前改动成本」：**方案一 < 方案二 ≈ 方案三**（方案三比方案二多一层 ACP 协议转发，但能省掉独立的身份查询协议和 bridge 侧配置解析）。
- **我的推荐：如果本轮接受对 `acp.js` 做一次改造，直接做方案三。** 它把身份、配置、取消、会话状态统一收进 Host，和设想二要建的 `NexAuditChatService`、现有工具模式共用同一个核心；`createAcpServer` 本来就接受任意 `input`/`output` 流，socket 可直接作为其输入输出，`acp.js` 只剩下把 stdin/stdout 与 socket 对拷的薄代理，迁移风险可控。
- 如果希望本轮尽量不动 ACP 桥接：用**方案二**作为过渡（优先 socket，不要用暴露在 localhost 的 HTTP）；**方案一只适合临时验证**，长期需要心跳/过期/按 Host 实例隔离等补丁，反而更复杂。

一个实现前提（已核对 dsh-ntr 源码）：NTR 启动 ACP 子进程时用 `childEnv(process.env, def.env)` 合并环境变量，Host 进程的 `process.env` 会被继承。因此 Host 可以把自己这一实例的 socket 路径通过环境变量传给 `acp.js`，让 bridge 明确连回拉起它的那个 Host，避免多个 DSH 实例之间串身份。

#### 2.4.2 已选方案：方案三，不改 dsh-ntr

**决定（2026-12-31）：采用方案三。** 用户明确不修改也不计划修改 dsh-ntr 源码，但 `acp.js` 属于本插件、可以改造，因此一步到位把 ACP 服务端收进本插件 Host。

实施范围与边界：

- **不改 dsh-ntr**：NTR 的 Agent 启动命令仍然是 `node <插件目录>/acp.js`，握手、空闲释放、进程回收由 NTR 照旧负责。
- **Host 侧（本插件）**：新增本地 socket 服务端 + 每个连接一个 `createAcpServer()` 实例；`loadConfig` 改为直接读插件实时配置并从 `ctx.mtSso` 解析 MIS；不再从 profile 补丁/env 读取 `mis`。
- **`acp.js`**：改为 stdio ↔ 本地 socket 的薄代理；不再导入 `loadBridgeConfig`、不读 profile 配置、不接触 SSO，也不把任何配置写入 stdout（stdout 只承载 ACP 协议帧）。
- **`src/acp-server.js`**：保持现有 ACP v1 协议实现与 `input`/`output` 流接口，仅按需调整日志/停止钩子，不重写协议。
- **socket 发现**：Host 启动本地 socket 后，把本实例的 socket 路径写入 `process.env.NEXAUDIT_ACP_SOCKET`；NTR 启动子进程时继承 `process.env`，`acp.js` 读取该变量连接。socket 放在仅当前用户可访问的目录（如 DSH_HOME/nexaudit，0700；socket 0600），Unix 用 domain socket、Windows 用命名管道；Host 卸载时关闭并清理。
- **生命周期**：NTR 回收 `acp.js` → socket 断开 → Host 调用对应的 ACP server `stop()` 并中止进行中的 1024 流；Host 插件被禁用/卸载或进程退出时 socket 关闭 → `acp.js` 退出 → NTR 显示连接/握手失败（不带静默降级）。
- **测试与验证**：现有直接 spawn `acp.js` 的测试需要改为先起一个测试用 Host socket 服务端（或保留仅测试用的 standalone 模式）；重点回归 NTR 握手、首轮 prompt、流式文本/工具卡、取消、空闲回收后重连、Host 与子进程生命周期。
- **已实测（2026-12-31）**：NTR 的“测试”握手与真实会话均能继承 Host `process.env`，`NEXAUDIT_ACP_SOCKET` 被子进程读取；无需退化为 Host 写 socket 路径文件。真实 NTR 的握手、首轮、续接、取消均通过；**强制空闲释放后旧会话恢复失败**，原因是当前实现明确不支持 `session/load`（`loadSession: false`、`session/load` 返回 `-32601`），属已知设计限制，NTR Agent 应把空闲释放覆盖保持为 `0`。

### 2.5 会话保持、历史查询与本地最小状态

**1024 本身负责会话保持与历史存储，插件不需要做消息级持久化。** 文档（[1024 Gateway HTTP 接口使用指南](https://km.sankuai.com/collabpage/2756210080)）提供：

| 能力 | 接口/字段 | 说明 |
| --- | --- | --- |
| 服务端多轮会话保持 | SSE 请求的 `conversationId` | 不传/传空由服务端生成新 ID；传入非空值时**复用历史会话**；最大 64 字符。历史、工作区与沙箱随 `conversationId` 保持 |
| 会话列表 | `POST /openapi-v2/ai-message/conversation/list` | 按 `mis`、`conversationId` 或 `startDate`/`endDate` 查询；分页，返回 `conversationId`、`status`、`roundCount`、`createTime`/`updateTime` 等 |
| 会话消息 | `POST /openapi-v2/ai-message/conversation/messages` | 按 `conversationId` 分页取 user/assistant 消息、内容、耗时、token；`sortOrder` 可选 asc/desc |
| 工具调用 | `POST /openapi-v2/ai-message/conversation/tool-calls` | 按 `conversationId` + 助手 `messageId` 取 `toolName`/`toolArguments`/`toolResult`/`toolSuccess` 等 |
| 当前活跃会话 | `GET /openapi-v3/session/current?channel=openapi&mis=...` | 返回该用户在该渠道的当前会话指针（单个 `conversationId`），可 `createIfAbsent=true` |
| 强制新会话 | `POST /openapi-v3/session/open` | 每次生成新 `conversationId` 并覆盖渠道的当前会话指针；旧会话不删除 |

**结论：本地只存少量"会话指针/映射"，不存消息正文、思考过程或工具卡片内容。**

- **右侧栏对话页**：本地（浏览器 localStorage 或 Host 小状态）只需保存当前选中的 `conversationId` 和 `mis`；会话列表用 1024 的 `conversation/list` 按当前 `mis` + 时间窗查询，打开某个会话时用 `messages` + `tool-calls` 还原历史。若想要会话标题，可从首条 user 消息推导并做可选缓存，不是必需。
- **工具模式（`ask_nexaudit_agent`）**：仍需要"DSH 会话 ID → 1024 `conversationId`"的小映射，因为 1024 不认识 DSH 的 session id；该映射在当前实现里只放内存，建议改为小型持久化（本地 JSON 或 DSH 存储），内容只有 `{ dshSessionId, conversationId, mis, apiKeyFingerprint, channelKey, baseUrl }`，不包含聊天内容。也可以坚持直接用 DSH session id 作为 `conversationId`，但若服务端返回了不同 ID，需要存下服务端 ID 才能续接。
- **NTR/ACP**：每个 ACP 会话的内存里保存自己的 `conversationId` 与 `mis` 即可；历史仍在 1024。注意 ACP 的 `session/load` 目前不支持，bridge 重启后 ACP 侧的会话关联仍会丢，这与 1024 是否保存历史是两件事；若将来做 `session/load`，再用 1024 的 `messages`/`tool-calls` 恢复上下文即可，也无需本地存消息。

**绑定范围要略大于 `mis`。** `conversationId` 除了与 `mis` 绑定，还受 1024 API Key 所绑定的 Agent（`paas`）和 `channelKey` 影响：换 API Key / 换 Agent 后，旧会话既不会出现在该 Key 的会话列表里，也未必能继续使用。因此本地映射的 scope 建议是：

```
(baseUrl, channelKey, apiKeyFingerprint, mis) → conversationId
```

不保存 API Key 明文，只保存指纹（如 hash）用于发现 Key 变化后作废旧映射。

**账号切换与失效处理**：每次使用前用当前 `dsh-sso-mt` 解析的 `mis` 与本地记录的 `mis` 比对；不一致就丢弃旧映射、新建会话，不能把旧 `conversationId` 配新 `mis` 发出去。配置里的默认 `conversationId` 后来已按用户要求彻底删除；旧 profile 中的残留值会被静默忽略。

**几个注意点**：

- `session/current` 只是"用户 + 渠道"的**单个活跃指针**，不是会话列表；多会话页面不要把它当作唯一状态。**已确认：各入口会话独享**——对话页不使用 `/session/open`、`/session/current` 或 `inheritFromChannel` 共享会话指针，请求固定传 `persistSessionPointer: false`；工具模式和 ACP 也建议一并传 `false`，因为它们各自用独立的 `conversationId` 续接，不依赖该指针。这样不会覆盖或读到 1024 网页/大象等其他通道的当前会话。
- 会话列表在不传 `conversationId` 时**必须带时间范围**，且分页；文档未说明历史保留时长，不能假设永久保存，应做可配置时间窗与分页。
- 历史接口返回的是最终消息与工具调用，不包含流式 `thinking`/`reasoning` 过程；实时思考仍需来自 SSE 帧。Host 若在流式中途崩溃，可通过会话状态/消息接口补取最终结果，但**不能重新接上原来的 SSE 流**。
- 历史数据范围受 API Key 绑定的 Agent 限制（防跨租户），所以"换 Key = 换历史"。

### 2.6 可选增强：用 SSO 票据减少 CIBA 授权

既然已接入 dsh-sso-mt，可以顺带用 `getAccessToken(<1024 SSO clientId>)` 获取受众为 1024 的 Access Token（文档给出的线上受众 clientId 为 `a3843acba7`，测试为 `12430a9efe`，以最新文档为准），按文档填到请求的 `authCredential: { accessToken }`。对使用 BootTicket / Token Exchange 沙箱模板的 Agent，这能减少 CIBA 人工授权。

**它解决什么问题、不传有什么影响**

- `authCredential` 是 1024 请求体里的一个可选字段，携带的是**员工个人 SSO Access Token**，且受众必须是 1024 平台（线上 `a3843acba7` / 测试 `12430a9efe`）；它由 `dsh-sso-mt` 的 `getAccessToken(audience)` 换取（内部做 Token Exchange），不是把业务方自己的 SSO token 直接裸传。
- 用途是：当**云端 Agent 的沙箱模板**是 MOA BootTicket（如 `moa_bootticket_efs_v1`）或 Token Exchange 模板，并且本轮要执行需要员工个人权限的工具/Skill 时，1024 可以用这张票代员工完成托管授权，**避免弹出 CIBA 人工授权**。
- **不传时**：请求照常发送，`authCredential` 省略；1024 走原有的沙箱票据解析/CIBA 授权链路。对普通问答、不需要员工权限的工具、或没有启用上述沙箱模板的 Agent，**基本没有影响**。对命中 BootTicket/Token Exchange 且需要员工权限的 Agent，用户可能遇到 CIBA 弹窗授权，或在不支持自动授权的场景下本轮执行失败/受限。
- **传入后**：可以减少 CIBA 授权，体验更顺滑；但只对上述沙箱模板生效，其他模板会忽略；`mis` 仍必须填写且与票据主体（`sub`）及沙箱生效身份一致，否则服务端会拒绝；不接受 `APPLICATION` 应用票。
- 它与 `mis` 是两回事：`mis` 是会话/沙箱身份，任何请求必填；`authCredential` 只是可选的“员工授权票”。

**代价与风险**

- token 只在 Host 内使用，不落日志、不进页面、不进返回值；发送目标仅 1024 平台。
- 首次换票有一次 Token Exchange 的网络开销；`dsh-sso-mt` 会缓存（上限 2 小时），后续通常命中缓存。
- 需要 `dsh-sso-mt` 已登录且有目标受众的换票权限；权限不足（`permission-denied`）应立即展示错误、不循环重试；token 过期/主体不一致等错误要清晰提示用户重新登录或重发。
- 需要处理“换票失败是否降级”：可以在开启该功能时把 `getAccessToken` 失败视为本轮不带 `authCredential` 继续（退回 CIBA 链路），并提示一次资源未托管；也可以直接报错让用户先修 SSO。前者更平滑，后者更可预期。

**已确认（2026-12-31）：做成 Host Config 布尔开关 `useSsoAuthCredential`，默认 `false`；工具模式、ACP、右侧栏对话共用同一个开关和 Host 解析层。** 设置页与 README 必须写清开/关区别：

- **关闭（默认）**：请求不携带 `authCredential`；1024 按自身流程走沙箱票据/CIBA 授权。普通对话、无需员工权限的工具、非 BootTicket/Token Exchange 沙箱模板不受影响；使用上述模板且需要员工权限时可能需要 CIBA 人工确认。
- **开启**：每轮由 Host 用 `dsh-sso-mt.getAccessToken(1024 受众)` 换取员工 AT，放进 `authCredential: { accessToken }`，用于减少 CIBA 授权；仅对 BootTicket / Token Exchange 模板生效；`mis` 仍必填且须与票据主体一致。
- **开启后的降级**：取票失败（如未登录、权限不足、临时错误）时省略 `authCredential` 并**提示一次**，退回 1024 的 CIBA 链路继续本轮；不循环重试，token 不进日志/页面/返回值。
- 配置变更下一次调用即时生效；不需要改动 `mis` 的来源，也不新增登录。

### 2.7 迁移与失败行为

- 旧 profile 中残留的 `mis` 字段直接忽略，并在加载时给出一次告警；**不保留静默回退**，否则「统一走 SSO」名存实亡。
- 需要更新 README、设置页文案、`assertReady` 提示、测试（用假的 `ctx.mtSso` 驱动）。
- 需要同步更新 `dsh-sso-mt` 作为可选 peer 依赖/前置条件的说明（用户未安装时如何提示）。

### 2.8 验收要点

- 未安装 / 未登录 dsh-sso-mt 时，工具调用给出明确提示，不发送带空 `mis` 的请求。
- 在设置页登录/切换 SSO 账号后，下一次调用立即使用新账号的 MIS，无需重启。
- profile 里删掉 `mis` 配置后工具模式与 ACP 模式都可用。
- 切换账号后不会续接旧账号的 `conversationId`。
- `npm test` 全绿，新增 `mtSso` 假实现相关用例。

### 2.9 风险与开放问题

- `whoami()` 是网络调用，需要缓存与失败降级；`snapshot()` 在 `checking` 状态下可能暂无 user。
- 运行时身份文件的权限、原子写入、清理时机（登出、插件卸载、DSH 退出）需要明确。
- ACP bridge 可能在 Host 插件未加载时被 NTR 拉起（例如用户临时禁用插件），此时应失败给出提示。

---

## 3. 设想二：不依赖 NTR 的原生灵猫对话页

### 3.1 结论

**可行，但属于新增模块。** 目标：用户即使没有安装 dsh-ntr，也能在 DSH 界面里**由人直接**与 1024 云端灵猫多轮对话，看到流式输出、思考过程与工具调用卡片。它和工具模式的分工如下：

| 入口 | 使用者 | 用途 |
| --- | --- | --- |
| `ask_nexaudit_agent`（tool） | DSH 模型（本地 preset / 普通会话） | 本地灵猫委派一个问题给远端灵猫，拿回完整答案 |
| 前端 / 右侧栏对话 | 人 | 直接和远端灵猫对话，类似聊天窗口；不占用、不写入 DSH 会话，不需要 NTR |

### 3.2 关键约束

- **API Key 只在 Host**：1024 OpenAPI 需要 `X-API-Key`，这个密钥现在只存在 Host secret 中，绝不能交给浏览器。浏览器页面只和 DSH Host 通信，由 Host 调 1024、再把帧转发给页面。
- **MIS 只来自 dsh-sso-mt，页面不持有身份**：对话页不自行登录、不提供 MIS 输入、不在浏览器保存 MIS；Host 在每次发起 1024 请求前从 `ctx.mtSso` 解析当前 MIS 并填入请求体。工具和 ACP 桥接同理，三者共用同一个 SSO 登录态。
- **本地桌面没有可被 1024 访问的 callbackUrl**：虽然文档推荐 HTTP Callback，但对本地 DSH 不现实（需要公网/内网可达的回调地址）。因此页面交互仍走 SSE 长连接，并用 Host 侧超时、心跳、取消、断线后拉历史来兜底。

### 3.3 架构建议

```
浏览器（DSH Client 插件）
  │  DSH 登录态 + 同源请求
  ▼
NexAudit Host 服务（身份解析 / 会话表 / 流管理中转 / 取消）
  │  POST /openapi-v3/react/chat/stream（X-API-Key，Host 侧）
  ▼
1024 云端灵猫
```

- Host 侧新增 `NexAuditChatService`，管理每个会话的 `conversationId`、消息记录、进行中的 `AbortController`、当前帧缓冲与订阅者。
- 工具模式、ACP、页面三个入口共用同一个 `streamChat` / 帧解析核心，避免出现第三份 1024 协议实现。
- 页面是独立的对话空间：不写入 DSH 会话日志，也不进入 DSH 模型上下文。

### 3.4 Host 服务职责（建议）

| 能力 | 说明 |
| --- | --- |
| `send(conversationId, contentList, options)` | 启动一轮；`contentList` 支持 `TEXT` 与 `{type:'IMAGE', content:<URL>}`；解析当前 SSO 身份；固定传 `persistSessionPointer: false`；Host 侧持有该轮流；返回 turnId |
| `uploadImage(file)` | 将浏览器选择的图片经 Host 代理到 1024 `POST /openapi-v3/assets/images`（multipart `file`），返回 `result.url` 供下一轮 `IMAGE` 内容使用；代理注入 Key，校验类型/大小 |
| `cancel(conversationId, turnId)` | abort 本地 1024 请求，并在已知 `conversationId` 时调用 `/openapi-v3/react/conversation/terminate`（仅 RUNNING 可终止） |
| `subscribe(conversationId)` | 向页面推送该会话的帧（用户消息、文本/思考/工具/错误/结束），支持后台会话继续接收；带游标便于刷新重连 |
| `listConversations(query)` / `getMessages(conversationId)` / `getToolCalls(conversationId, messageId)` | 走 1024 的会话列表/消息/工具调用接口，按当前 `mis` 过滤；会话列表需时间窗与分页；本地可缓存列表元数据 |
| `newConversation()` | 新建一个本地草稿会话（无 `conversationId`），首条消息发送后由 1024 `meta` 返回并记录 `conversationId`；不依赖 `session/open` 覆盖全局指针 |

### 3.5 Host → Client 的流通道

有两类已验证/可参考的方式：

1. **DSH Remote stream**：Host 服务用 `@Remote({ mode: 'stream' })` 暴露返回 `AsyncIterable` 的方法，Client 端以异步迭代消费。这是 DSH 自身的机制，风格最统一。
2. **带鉴权的 exact `webServer` SSE 路由**：参考 dsh-ntr 的做法，`ctx.webServer.register({ kind: 'exact', path: '/api/nexaudit/stream', auth: 'required', resource })`，客户端同源 `fetch` 读取 SSE。dsh-ntr 在源码注释中说明了为什么长连接不走 `/api` 前缀的 fetch waterfall（桌面更新排空请求时会互相等待），这条经验值得借鉴。

两条路都不把 API Key 下发浏览器。具体选哪条，取决于手写 Client 插件注册 Remote stream 的成本（待实施前做最小验证）。

### 3.6 页面入口

**首选：DSH 右侧栏的独立 tab（右侧侧边对话）。** DSH 的右侧栏提供公开的 tab 类型注册表（`ctx.sidebarRightTabs.register`）和导航控制器（`ctx.sidebarRight.openTab(kind, options)`）：

1. 用 `ctx.sidebarRightTabs.register({ id, kind, title, guide, ... })` 注册一个「灵猫对话」tab 类型；
2. 在 keyed 槽位 `sidebar.right.pane.tab` 中用同一个 `id` 注册正文组件（React），组件通过 `useTabInfo()` 读取 tab 信息，自己渲染消息列表和输入框；
3. 通过 `sidebar.right.tab.guide.entry` 注册右侧栏开始页入口卡片（`kind` 与上面一致），用户点击后在右侧栏打开；也可在会话 header 或侧边栏面板列表放一个打开按钮，调用 `ctx.sidebarRight.openTab(kind)`；
4. 右侧栏 tab 按 `sessionId` 组织并持久化布局，刷新后会恢复 tab；灵猫对话自身的消息状态需要插件自己保存（见 §3.9）。

内置 `@deepseek-ai/dsh-client-ui-sidechat` 就是通过 `sidebarRight` 打开右侧 tab 的现成范例，说明「右侧侧边对话」是 DSH 的一等扩展面，不需要 NTR，也不需要改 DSH。注意灵猫 tab 是插件自己的对话视图，**不是** sidechat 那种从当前会话 fork 出来的 DSH 子会话；两者不要混用。

备选：如果以后需要更大篇幅的独立页面，可以参考 dshmarket 在 `main` + `sidebar.panellist` 注册主面板的方式；但按当前需求，右侧栏 tab 更贴近“和远端灵猫聊天”的定位。

UI 遵循 DSH 插件实践：React 组件放在槽位里，使用宿主主题 token 与 locale，不做 iframe 独立页面。（如果采用 1024 官方 Web 组件，因官方没有内联挂载能力，只能用 iframe 承载，见 §3.12；这是该路线的例外与代价。）

最终页面包含（已实现并验收）：

- 消息列表：用户与灵猫头像、用户图片、助手 `MarkdownText` 流式输出（GFM/代码块/链接/表格）；
- 可折叠的思考/推理块（`thinking` / `reasoning`，通过设置开关控制是否展示）；
- 工具调用卡片：工具名、状态、参数与返回内容（`tool` 帧的 `extension` 与 `content`）；
- 错误卡片（`error` 帧、HTTP 非 2xx、超时）；
- 对话区顶部显示完整 `conversationId`，支持内联重命名和 ☰ 列表收起/展开按钮；收起时保留「＋」新对话；
- 会话列表位于对话区右侧；打开时不加载历史，点击后按近 30 天、每批 20 条加载，列表顶部/底部均有「加载更多」；支持内联重命名与内联移除确认；
- 圆角输入卡片：左侧图片图标按钮、右侧圆形发送/停止按钮；等待正文时三点跳动动画；不做模型选择、审批、上下文选择等未实现按钮；
- 历史消息中的图片标记恢复为图片；不展示子 Agent 会话，也不实现 1024 的结构化 `ask_user_question` 卡片。

### 3.7 1024 能力映射

| 页面需求 | 1024 接口/帧 |
| --- | --- |
| 逐字输出 | SSE `delta`（推荐 `REALTIME`，每帧为当前轮累积文本） |
| 思考过程 | `thinking` / `reasoning`（请求 `includeReasoning=true`） |
| 工具调用卡片 | `tool` 帧的 `extension.toolName/status/parameters` 与 `content` |
| 结束与用量 | `done` 帧的 `messageId` 与 token 统计 |
| 停止生成 | `POST /openapi-v3/react/conversation/terminate`（仅 `RUNNING` 会话可终止）；只 abort 本地 HTTP 连接不保证云端停止推理 |
| 历史会话/消息 | `POST /openapi-v2/ai-message/conversation/list`、`.../conversation/messages`、`.../conversation/tool-calls`（X-API-Key；会话列表可按 `mis` 过滤，需时间范围） |
| 图片上传 | `POST /openapi-v3/assets/images`（multipart `file`，X-API-Key，返回 `result.url`），随后在 chat 请求的 `contentList` 中放 `{ type: 'IMAGE', content: <url> }` |
| 交互方式 | 对话页只做普通文本/图片的多轮对话；不实现 `ask_user_question` 结构化问答卡片（该工具仅作为灵猫本地助手 preset 的本地工具使用） |

### 3.8 输出模式：REALTIME 与 INCREMENTAL

`outputType` 控制 SSE 中 `delta`（以及 `thinking` / `reasoning`）每帧 `content` 的语义，即客户端是“把片段拼起来”还是“用最新内容覆盖当前显示”：

| `outputType` | 每帧 `content` 的含义 | 客户端处理方式 | 状态 |
| --- | --- | --- | --- |
| `INCREMENTAL`（不传时默认） | 本次新增的片段 | 追加拼接 | 已划掉，文档称为伪流式；当前插件固定使用 |
| `FULL` | 整个请求跨轮累积的完整文本 | 整体覆盖 | 已划掉 |
| `REALTIME` | **当前 LLM 轮**截至当前的累积完整文本；进入下一轮 LLM 调用时从空重新累积，`index` 跨轮继续递增 | 当前轮内整体覆盖；新一轮开始重置当前轮内容 | 文档推荐的真正流式 |

以回答“你好，我是1024”为例：

- `INCREMENTAL` 帧依次为 `你`、`好，我是`、`1024` → 拼接后得到 `你好，我是1024`；
- `FULL` 帧依次为 `你`、`你好，我是`、`你好，我是1024` → 每次覆盖，最后一次就是完整结果；
- `REALTIME` 同样是累积文本，但服务端逐字生成时立即推送，首字延迟更低；若中间调用了工具，新一轮的 `delta` 从空重新累积，所以可能先看到“我来查一下……”等过程轮输出，再看到最终答案轮。展示端每帧覆盖当前轮即可；如果仍按增量拼接，会出现重复文本或把过程轮混进最终答案。

对当前实现的影响：

- `src/client.js` 的 `createAccumulator` 目前按 `INCREMENTAL` 拼接 `delta`、`thinking`、`reasoning`。改成 `REALTIME` 需要按轮次维护“当前累积文本”，用覆盖代替拼接，并识别新一轮开始（内容重置/工具轮之后）；最终答案取最后一轮的文本。
- 工具模式只关心最终答案，需要只取最后完成的回答轮，避免把过程轮输出拼进去；ACP 的 `agent_message_chunk` 是追加语义，必须把累积文本和上一帧做差，只转发新增部分，不能直接把累积文本当增量发。
- 官方 Web 组件内部聊天请求固定用 `REALTIME`（`channelKey: 'openapi'`, `outputType: 'REALTIME'`），说明这是 1024 当前的主推行为。
- **已确认（2026-12-31）：原生右侧栏对话页固定使用 `REALTIME`；工具模式和 ACP 暂时保持 `INCREMENTAL`。** 为累加器增加输出模式参数并补测试：页面走按轮累积/覆盖的 `REALTIME` reducer；工具与 ACP 的现有 `INCREMENTAL` 拼接逻辑不变。后续如需统一迁移，再单独评估。

### 3.9 MVP 范围与最终落地行为

**MVP（第一版）必须包含用户确认的原生能力（均已实现；以下按最终验收行为更新）**

- **原生右侧栏页面**：DSH 右侧栏 tab 内用 React 渲染完整聊天界面，不使用 iframe / 官方 SDK UI；主题、locale 与 DSH 一致。
- **多会话**：会话列表位于对话区右侧并可收起，支持新建、切换、按最近更新时间排序；打开时不加载历史，点击「加载历史对话」后按近 **30 天**、每批 **20 条**加载，不自动选中第一条，顶部和底部都可「加载更多」；标题由首条用户消息截取，允许**本地内联重命名**（1024 无重命名接口）；本地只缓存标题、更新时间、当前选中的 `conversationId`、草稿和 `mis` 绑定；列表从 1024 `conversation/list` 加载并与本地草稿会话合并。1024 文档未见“删除会话”接口，按钮叫“从列表移除”，使用内联确认，只影响本地，不声称删除服务端记录；运行中的会话先提示终止。**不展示子 Agent 会话**（主会话中的工具调用卡片正常展示）。
- **并行与后台回合**：每个会话同一时间只允许一轮；不同会话可并行。切到其他会话后原会话继续在后台运行，Host 保留各会话的帧缓冲，列表显示运行/完成/失败状态；用户可切回查看。
- **流式输出**：`delta` 使用 `REALTIME` 实时渲染 Markdown（按轮累积、当前轮覆盖，新一轮重置）；工具模式与 ACP 暂时保持 `INCREMENTAL`；显示模型/耗时/token 用量。
- **思考过程**：`thinking` / `reasoning` 按设置开关显示为可折叠块，仅当前运行期保留；1024 历史接口不返回思考文本。
- **工具调用卡片**：由 `tool` 帧渲染工具名、状态、参数、返回内容；历史回放时用 `conversation/tool-calls` 取 `toolName`/`toolArguments`/`toolResult`/`toolSuccess`。
- **图片上传**：输入框支持选择图片（多张），上传经 Host 代理到 1024 `assets/images` 得到 URL；发送时 `contentList` 同时带 `TEXT` 和 `IMAGE`；需要预览、移除、上传中禁用发送、失败重试；图片格式/大小限制以 1024 接口为准（widget 文档未给出数值，需实测/查接口文档）。
- **停止生成**：按钮调用 `cancel`，同时 abort Host 本地 SSE 并调用 `terminate`；需处理尚未收到 `conversationId` 的竞态（此时只能 abort 本地请求）；停止后会话可继续发送新消息。
- **历史与持久化**：消息正文、思考、工具卡片均由 1024 服务端保存（思考除外）或 Host 内存缓冲；本地只保存当前选中的 `conversationId`、草稿、必要的会话元数据（标题/更新时间缓存）和 `mis` 绑定，**不落本地消息库**；打开/切换会话时用 `conversation/messages` + `tool-calls` 按需加载历史。
- **错误处理**：SSE 错误帧、HTTP 非 2xx、超时、SSO 未登录、上传失败、会话不存在等都显示明确原因；不静默重试有副作用的发送。

**后续**

- 断线/刷新重连补偿（Host 保留帧缓冲，必要时拉消息补齐）；token 用量统计、会话搜索/分页时间窗优化；工具调用详情的历史回放优化。（不展示子 Agent 会话；不对接 `ask_user_question` 结构化问答，已确认。）
- **官方 Web 组件（路线 A）仅作为后续可选扩展保留接口，不在本期实现**：原有 Host BFF 代理（注入 Key/MIS/AT、SSE 透传）和身份解析层保持不变，以后若要加浮窗版本，直接在其上挂一个可选的浮动窗口入口即可，不需要改动原生 UI 的核心服务。
- 如需要，再提供「把页面结论插入当前 DSH 会话」等联动。

### 3.10 风险与待验证

- **SSE 稳定性**：文档自己标注长连接资源占用突出、不稳定；需要超时、心跳、错误展示与断线恢复策略。
- **停止语义**：abort 浏览器请求或 Host fetch 不一定停止云端推理，必须调用 terminate 接口；`conversationId` 可能首帧 `meta` 才返回，需处理取消发生在拿到 ID 之前的窗口。
- **图片上传约束**：1024 的 `assets/images` 接口在本次 widgets 文档中没有写明大小/格式/数量限制；实现前需查接口文档或实测，并在 Host 代理侧做边界校验。
- **多会话并发与后台回合**：需要明确每个会话的锁（一会话一轮）、后台帧缓冲上限、切换会话时的订阅/取消策略；关闭页面后 Host 可继续完成进行中的回合，但刷新后只能从 1024 历史接口恢复最终消息，不能恢复中途流式思考。
- **刷新/多标签**：需要明确同一会话是否允许并发回合；建议一个会话同时只允许一轮，多会话可并行。
- **页面不是 DSH 会话**：不参与 DSH 的模型上下文、标题生成、权限体系；这对定位为「直接和云端灵猫聊天」是合理的，但需在文档和 UI 中向用户说明。

### 3.11 验收要点

- 在**未安装/未启用 dsh-ntr** 的 profile 中，打开右侧栏的灵猫对话 tab 即可登录 SSO 后对话。
- 原生右侧栏内可见会话列表，可新建/切换多个会话；后台会话继续运行且列表显示状态。
- 页面可见流式文本、可折叠思考块、工具调用卡片；可上传单张/多张图片并随消息发送。
- 停止按钮能终止云端会话（并验证 `conversationId` 未返回时的竞态）；错误能显示原因。
- 浏览器端代码与网络请求中不出现 API Key。
- 刷新页面可恢复/重连当前回合（至少不丢已生成的文本，或有明确的重新开始提示）。
- `npm test` 覆盖 Host 服务、SSE 路由/流、取消与错误路径。

### 3.12 采用 1024 官方 Web 组件做右侧栏对话的评估

参考文档：[1024 Agent Web 对话组件使用指南](https://km.sankuai.com/collabpage/2764352414)。已核对当前 `dist-latest` SDK 源码（2026-12-31 下载）：

**SDK 现状（决定能不能“做成侧边对话”的关键）**

- 组件通过 `<script src="...agent1024.sdk.js">` + `Agent1024.init(config)` 使用，是一个自定义元素 `<agent-1024-widget>`，内部用 open Shadow DOM 隔离样式。
- `init()` 后组件会**自己 `document.createElement('agent-1024-widget')` 并 `document.body.appendChild()`**；面板 CSS 是 `position: fixed`，没有 `container` / `mount` 之类的内联容器参数。因此**官方 SDK 不支持直接嵌进某个高宽固定的右侧栏 DOM 节点**；直接注入只会在整个 DSH 页面上浮一个气泡/浮窗。
- 已提供的能力：`multiSession`（会话列表、新建/切换/删除）、流式对话、思考过程、工具调用卡片、停止、图片上传、`sendMessage` / `createNewConversation` / `isResponding` / `pushMessage` / `stopThinking` / `destroy`，以及 `onMessage`/`onError`/`onNewConversation` 等回调。
- `multiSession=true` 时，会话列表和每个会话的消息、`conversationId`、更新时间都保存在浏览器 LocalStorage，key 由 SDK 内部按 `apiKey + agent` 拼接；**它不是从 1024 服务端会话列表加载的**。SDK 文档没有提供“按已有 conversationId 恢复/挂载服务端历史”的 API。
- 聊天请求会固定带 `channelKey: 'openapi'`、`outputType: 'REALTIME'`；`session/open` 固定带 `channel: 'openapi'`。SDK 直连模式下 `apiKey`（`rmk_`）和 `mis` 都在浏览器配置中。

**嵌入方案（保留“右侧栏 tab”）**

1. 本插件 Host 提供同源的包装页（wrapper HTML），右侧栏 tab 的 React 正文只渲染一个占满宽高的 `<iframe>` 指向该包装页。
2. 包装页加载**锁定版本**的 1024 SDK（推荐 `dist-x.y.z` 而非 `dist-latest`，或评估内置到插件），初始化参数大致为：

```js
Agent1024.init({
  baseUrl: '/api/nexaudit/proxy',     // 指向本插件 Host 的同源 BFF 代理
  apiKey: 'proxy-managed-<userHash>', // 非真实 Key，仅满足 SDK 校验并用作 LocalStorage 命名空间
  mis: 'proxy-managed',               // 非真实 MIS；SDK 的新建会话要求非空，由代理覆盖
  agent: '<agent>',
  multiSession: true,
  hideFloatingButton: true,
  defaultOpen: true,
  panelDraggable: false,
  panelResizable: false,
  theme: 'auto',                      // 或由宿主传入当前主题
  showThinkingInfo: true,
  showToolCalls: true,
})
```

3. Host 侧做同源 BFF 代理（即组件文档里的“方案一：同域 BFF 代理注票”），这是与当前设计兼容的唯一鉴权路线：
   - 代理校验 DSH 访问身份后，为上游请求注入真实的 `X-API-Key`、当前 `ctx.mtSso` 解析出的 `mis`，并可按需从 `dsh-sso-mt` 换取 1024 受众的 AT 注入 `authCredential`；
   - 客户端永远拿不到真实 Key/MIS；
   - 需要透传/覆盖的接口至少包括：`/openapi-v3/react/chat/stream`（SSE 流式透传）、`/openapi-v3/session/open`、`/openapi-v3/session/message`、`/openapi-v3/react/conversation/terminate`、`/openapi-v3/assets/images`；
   - 代理应强制覆盖 `mis`（忽略客户端传来的占位值），固定 `channelKey: openapi` 与 `persistSessionPointer: false`；其他未列出的 1024 路径拒绝转发。
   - SSE 透传要关闭压缩/缓冲，客户端断开时同步 abort 上游请求。
4. 包装页通过 `postMessage` 与宿主 tab 通信：例如 SDK 的 `onClose` 触发时让宿主关闭右侧栏 tab（否则隐藏悬浮球后，面板关闭会让 iframe 变成空白）；主题切换时按需 reload/重新 init；tab 卸载时调用 `destroy()`。

**限制与风险（必须接受或解决）**

| 问题 | 说明 | 影响 |
| --- | --- | --- |
| 不是真正内联 | SDK 只能挂 `document.body` 的 fixed 面板，右侧栏里只能靠 iframe 承载；iframe 内仍有 SDK 自己的圆角/阴影/关闭按钮 | 与 DSH 原生 UI 不完全一致，嵌套窗口感 |
| 样式/主题 | iframe 不继承 DSH 主题 token；`theme: auto` 跟的是 OS 深浅色，不一定是 DSH 当前主题 | 主题可能不同步，需要宿主传入或重载 |
| 宽度 | 多会话面板宽度 `min(640px, 100vw - 24px)`，最小建议 480×360；右侧栏较窄时两栏布局会拥挤 | 可能需要默认加宽右侧栏或全屏打开 |
| 消息 LocalStorage | SDK 把每个会话的消息、工具/思考内容写入浏览器 LocalStorage；文档说按 apiKey+agent 隔离，但 apiKey 换成占位符后所有 SSO 用户会共用一个命名空间 | 需要把占位 apiKey 做成按用户 hash 的命名空间，并把账号切换当作重新初始化；与“本地只存 conversationId+mis、不存消息”的目标冲突 |
| 多实例冲突 | 每个 iframe/右侧栏 tab 会各自创建 SDK 实例，但共享同一个 LocalStorage key（apiKey+agent）；多个 DSH 会话同时打开可能互相覆盖会话列表 | 需限制一个窗口只开一个灵猫实例，或接受 last-write-wins |
| 历史恢复能力 | SDK 的多会话列表来自 LocalStorage，没有按已有 conversationId 拉取 1024 历史的 API；清 LocalStorage 后服务端历史还在，但组件里看不到了 | 不能做到跨设备/清缓存恢复，只能用原生 UI 调 1024 历史接口 |
| CDN 与安全 | 外部脚本依赖；若 iframe 与 DSH 同源，该第三方脚本理论上可访问父页面同源资源；加 sandbox 去掉同源又会失去 LocalStorage/同源鉴权 | 需要锁定版本/评估内置，以及做安全评审 |
| 关闭按钮/生命周期 | SDK 自带窗口 chrome 与关闭按钮，关闭后需宿主关闭 tab 或重新打开 | 需要 postMessage 协调 |

**两条路线与建议**

- **路线 A（MVP，复用官方组件）**：右侧栏 tab + iframe 包装页 + 官方 SDK（`multiSession: true`）+ Host BFF 代理。多会话列表、图片上传、思考/工具卡片、停止等细节直接复用；身份和 Key 始终在 Host。代价是上表的 iframe/主题/LocalStorage/多实例限制。
- **路线 B（原生 UI，长期最贴合 DSH）**：自建右侧栏 React 页面（消息列表、输入框、多会话列表）+ Host `NexAuditChatService`，历史通过 1024 的 `conversation/list`、`messages`、`tool-calls` 加载，本地只存会话指针与元数据。无需 iframe、无本地消息副本、主题与 DSH 一致、服务端历史可恢复；工作量更大。
- 两条路线**共用**：`dsh-sso-mt` 身份解析、Host 侧 1024 调用层（注入 Key/MIS/AT、消费 SSE 流、取消）和帧处理。路线 B 的原生 UI 直接调用这个 Host 调用层；将来若加入路线 A 的官方浮窗，只需要在 Host 调用层外面再暴露一个同源 BFF 代理路由给 SDK，不需要重做身份与协议层。

**用户决定（2026-12-31）：采用路线 B（原生右侧栏 UI）**，多会话、图片上传、思考/工具卡片、停止都要在原生界面里实现。路线 A（官方 Web 组件）仅保留为后续可选的浮窗扩展点：Host BFF 代理与身份解析层保持不变，以后再看是否加入官方浮窗入口；本期不实现 iframe / SDK UI，也避免 SDK 的 LocalStorage 会话列表与原生多会话状态混用。

---

## 4. 设想三：灵猫本地助手 preset

### 4.1 结论

**可行，成本最低。** DSH 的 agent preset 就是 bundle 补丁里的 `@deepseek-ai/dsh-agent-preset` 声明；dsh-ntr 的「NTR 模式」就是这样随插件发布的（其 `presets/acp/acp.patch.yml` 是现成范例）。**已确认：灵猫本地助手 preset 放在独立小 bundle `@local/dsh-nexaudit-preset` 的 `cordis.patch.yml` 里，不放进 NexAudit 插件包自己的 patch**——这样即使内审套件只 insert `NexAudit-CatPawStudio` row 并停用 NexAudit 独立 bundle，preset bundle 仍可单独安装/启用，不会被套件的加载方式影响。

### 4.2 preset 声明形态（独立 bundle 示意，未写入任何文件）

工具集按“尽可能全”处理：与 DSH 自带 `standard` preset 对齐，保留其全部本地工具；宿主上的全局工具（如灵猫的 `ask_nexaudit_agent`、数据库、知识库、技能管理器等）装了对应插件就自动可见，不需要写进 preset。下面是主要工具行，另需原样加入 `standard.patch.yml` 中的 `planning`（plan-mode）与 `compaction` 两组配置，以启用 plan mode 和上下文压缩：

```yaml
- insert:
    - id: preset-nexaudit-local
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: nexaudit-local
        name: 灵猫本地助手
        description: 本机执行型灵猫；需要云端能力时可委派给 1024 上的灵猫。
        order: 7
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              prefix: |
                你是灵猫（本地端）……（身份与本地/云端分工提示词，见 §4.3）
          - id: progress-updates
            name: '@deepseek-ai/dsh-progress-updates'
          - id: agent-instructions
            name: '@deepseek-ai/dsh-agent-instructions'
            config:
              maxBytes: 65536
          - id: time-context
            name: '@deepseek-ai/dsh-time-context'
          - id: tool-bash
            name: '@deepseek-ai/dsh-tool-bash'
            disabled: !!js process.platform === 'win32'
          - id: tool-pwsh
            name: '@deepseek-ai/dsh-tool-pwsh'
            disabled: !!js process.platform !== 'win32'
          - id: tool-fs
            name: '@deepseek-ai/dsh-tool-fs'
          - id: tool-fs-search
            name: '@deepseek-ai/dsh-tool-fs-search'
            config:
              sampleOverCapGlobResults: false
          - id: tool-jobs
            name: '@deepseek-ai/dsh-tool-jobs'
          - id: tool-schedule
            name: '@deepseek-ai/dsh-tool-schedule'
          - id: skill-filesystem
            name: '@deepseek-ai/dsh-skill-filesystem'
            config:
              customSkillDirs:
                - !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills')
          - id: tool-skill
            name: '@deepseek-ai/dsh-tool-skill'
          - id: command-goal
            name: '@deepseek-ai/dsh-command-goal'
          - id: tool-goal
            name: '@deepseek-ai/dsh-tool-goal'
          - id: tool-subagent-control
            name: '@deepseek-ai/dsh-tool-subagent-control'
            config:
              interrupt: false
          - id: tool-subagent
            name: '@deepseek-ai/dsh-tool-subagent'
            config:
              provider: spawn
              toolName: subagent
              modelSelection: true
              modelDiscovery: true
          - id: tool-subagent-fork
            name: '@deepseek-ai/dsh-tool-subagent'
            config:
              provider: fork
              toolName: subagent_fork
          - id: tool-ask-user
            name: '@deepseek-ai/dsh-tool-ask-user'
          - id: tool-todo
            name: '@deepseek-ai/dsh-tool-todo'
            config:
              allowParallelInProgress: true
          - id: tool-web
            name: '@deepseek-ai/dsh-tool-web'
            config:
              fetch: true
              searchTimeoutMs: 60000
          - id: tool-cordis
            name: '@deepseek-ai/dsh-tool-cordis'
          - id: present
            name: '@deepseek-ai/dsh-tool-present'
          - id: tool-document
            name: '@deepseek-ai/dsh-tool-document'
          - id: tool-plugin-manager
            name: '@deepseek-ai/dsh-plugin-manager/tools'
            disabled: !!js "!ctx.get('profileContext')"
          - id: tool-plugin-market
            name: '@deepseek-ai/dsh-plugin-market/tools'
            disabled: true
```

> `planning` 与 `compaction` 两组（plan-mode、compaction-basic、command-compact、tool-result-pruner）及 `plan-mode.section` 长文本直接复制 DSH 自带 `standard.patch.yml`，保证与 standard preset 的能力一致；DSH 升级后应同步核对新增的 standard 工具，避免 preset 快照落后。

### 4.3 要点

- **不要把 `NexAudit-CatPawStudio` 这个 Host 插件行放进 preset**。它的 `ask_nexaudit_agent` 是 Host 全局工具，装了插件就自动在 preset 里可见；preset 只负责 persona 与本地工具。
- 分工提示词建议写清：
  - 本机操作、文件阅读/修改、命令执行优先用本地工具；
  - 只有云端工具/知识/技能明显更合适时，才调用 `ask_nexaudit_agent`；
  - 发给云端的问题必须自包含（云端看不到本机上下文、会话历史）；
  - 不要把本机文件里的凭据/敏感信息随手发到云端；
  - 云端只能返回最终答案，不能操作本机；需要本机执行时由本地灵猫自己完成。
- 「本地」指**工具执行在本机**，模型仍由当前 profile 配置的 DSH 模型提供方提供；若目标是完全离线模型，那是另一项工作。
- preset 对新建会话生效；已存在的会话保持创建时的版本。

### 4.4 边界与注意事项

- **单向委派（已确认）**：本地灵猫 → 云端灵猫；本机操作由本地灵猫负责，云端不反向操作本机。`ask_nexaudit_agent` 是同步工具调用，云端结果以一次工具返回呈现，不是带流式卡片的原生子智能体。如需更完整的展示，后续可考虑把云端灵猫做成自定义 subagent provider，但这是额外工作。
- **命名区分**：建议本地叫「灵猫本地助手」，云端叫「云端灵猫」；dsh-ntr 里现有的代理条目可改名为「灵猫（NTR 云端）」，避免用户在新会话里选错。
- **安装方式**：独立的 `@local/dsh-nexaudit-preset` bundle 只声明 `preset-nexaudit-local` 这一条 row，不插入 NexAudit 或其他基础插件 row；安装/启用后出现在新会话的 preset 选择中。只装 NexAudit 插件不装 preset bundle 则没有「灵猫本地助手」preset；只装 preset bundle 时本地工具可用，但 `ask_nexaudit_agent` 需要 NexAudit 插件和 SSO 登录才可用。它与内审套件 bundle 不冲突：套件插入的是 `mt-sso`/`skill-runtime-mt`/`NexAudit-CatPawStudio` 等 row，row id 不重叠；但**同一 `preset-nexaudit-local` 只能由一个 bundle 声明**，套件若要包含它，应显式引用/启用这个 preset bundle，不要在套件 patch 里再复制一份声明。
- **未来纳入内审套件 bundle**：没有迁移障碍。该 bundle 是纯声明（无 Host/Client 服务、无 Config、无凭据、无本地数据），未来合并到套件时只需把同一条 `preset-nexaudit-local` 声明移入套件对应的 patch（保持 row id 与 preset id `nexaudit-local` 不变），并停用独立 preset bundle，避免同一 row 被两个 bundle 重复声明。用户在会话里选中的 preset id 不会变，已有会话继续保留创建时的 revision，新会话使用套件提供的同一 preset；无需数据或配置迁移。移动后需在套件加载场景回归一次 `skill-filesystem` 的 `!!js` 资源路径表达式（它依赖从 `baseUrl` 解析 `@deepseek-ai/dsh-agent-preset` 包）以及各 DSH 内置工具行的解析。

### 4.5 验收要点

- 新会话可选「灵猫本地助手」；在任意工作区可以读写本机文件、执行命令。
- 调用 `ask_nexaudit_agent` 可以拿到云端答案；未登录 SSO 时给出明确提示。
- 提示词在真实任务中能引导正确分工，不把云端当成能操本机的工具。

---

## 5. 统一架构与实施顺序

### 5.1 单一核心 + 三个适配器

```
                ┌─ 工具模式（ask_nexaudit_agent / get_nexaudit_conversation）
NexAuditCore ───┼─ ACP bridge（acp.js，NTR 拉起）
                └─ 右侧栏对话（Host ChatService + Client 右侧 tab，人类直接对话）
   │
   ├─ 身份解析：dsh-sso-mt 唯一身份源（Host）
   ├─ ACP：ACP 服务端在 Host 内，由本地 socket 接收 acp.js 薄代理转发的 stdio 帧
   ├─ 1024 客户端：SSE 流、帧累加、取消/终止、REALTIME/INCREMENTAL
   └─ 会话管理：conversationId 绑定 mis、记忆与历史
```

工具和 ACP 目前已经共用 `src/client.js`、`src/config.js`；页面应接入同一层，而不是复制协议代码。

### 5.2 推荐实施顺序

所有设计决策已确认（§6），下面是按依赖顺序的开发计划：

> 可逐项勾选的实施清单见 [IMPLEMENTATION-PLAN.md](./IMPLEMENTATION-PLAN.md)。

| 阶段 | 内容 | 改动量 | 验收要点 |
| --- | --- | --- | --- |
| 0. 基线 | 跑通现有 `npm test`；确认工作区 1.3.1 在 DSH 正常加载、设置页与工具可用；保留当前 profile 备份 | 小 | 现有工具/设置/ACP 基线通过，后续改动可回归 |
| 1. 身份与配置基础 | 移除手填 `mis`；Host 可选注入 `mtSso` 并统一解析 MIS（失败即停）；会话映射绑定 `mis`/Key 指纹/channel/baseUrl；工具/ACP/页面请求统一 `persistSessionPointer: false`；新增 `useSsoAuthCredential`（默认 false）及设置页/README 开/关说明与降级；同步 schema、client 设置页、测试 | 中 | profile 删掉 `mis` 仍可用；未登录/未安装 SSO 明确报错；切换账号不续接旧会话；开关关闭不带 `authCredential`，开启取票失败省略票据并提示一次后退回 CIBA |
| 2. ACP 迁入 Host（方案三） | Host 新增本地 socket + 每连接一个 `createAcpServer`；socket 路径通过 `NEXAUDIT_ACP_SOCKET` 传给子进程；`acp.js` 改为 stdio ↔ socket 薄代理，去掉配置/SSO 读取；保持 `dsh-ntr` 0 改动；更新/新增测试 | 中 | NTR 握手、首轮、流式、工具卡、取消、真实会话通过；Host 禁用时明确失败；`acp.js` 不读 profile/不接触 SSO；**空闲释放后旧会话恢复不支持 `session/load`，为已知限制（NTR 空闲释放覆盖填 0）** |
| 3. 灵猫本地助手 preset | 新建独立 bundle `@local/dsh-nexaudit-preset`，只声明 `preset-nexaudit-local`；显示名「灵猫本地助手」、id `nexaudit-local`；工具集对齐 DSH standard 全量；写 persona 分工提示词；安装验证 | 小 | 新会话可选「灵猫本地助手」；本地工具可用；`ask_nexaudit_agent` 存在时可用；无子 Agent 会话展示；套件与独立安装不重复声明 row |
| 4. 原生对话页 MVP（4a/4b/4c） | **4a Host**：输出模式参数化（页面 `REALTIME` 按轮覆盖；工具/ACP 保持 `INCREMENTAL`）；`NexAuditChatService`（会话表/绑定 `mis`/每会话一轮/并行后台回合/帧缓冲/取消+terminate）；1024 会话列表、消息、工具调用历史接口；图片上传代理；本地只存指针/元数据/草稿。<br>**4b 传输**：Host→Client 流通道（实际采用 exact `webServer` 鉴权 SSE `/api/nexaudit/events` + `connection.fetch` JSON actions `/api/nexaudit/chat`）；事件带序号/游标支持刷新重连。<br>**4c Client**：右侧栏 tab + guide entry + 入口按钮；多会话列表（打开不加载，点击后 30 天/每批 20 条/列表顶部与底部加载更多/新建/切换/内联重命名/内联移除确认；列表在右侧可收起）；普通文本+图片多轮；可折叠思考块、工具卡片、错误卡片、停止；主题与 locale 跟 DSH；不展示子 Agent 会话、不做 `ask_user_question` 卡片 | 大 | 无 NTR 可打开右侧栏对话；多会话与后台回合；多图上传发送；流式、思考、工具卡、停止均正常；刷新可重连（Host 未重启）或从 1024 历史恢复最终消息；浏览器无 API Key/员工 AT；本地不存消息正文 |
| 5. 收尾与发布验证 | 更新 README/DETAIL/本评估文档状态；补测试与回归；收紧 `engines.dsh` 与 client 注入；验证 `dsh-1024-gateway` 不受影响；确认与 audit-suite 的元 bundle 兼容点；切回正式版流程相关说明 | 小中 | `npm test` 全绿；真实 DSH 端到端（SSO 登录/切换、工具、NTR、右侧栏、图片、停止、历史、多会话）通过；中文/英文设置与提示文案完整 |

**实施前/实施中的实机验证清单（不是待用户决策的问题；V1/V2/V3 已核对，其余见实施清单）**

- exact `webServer` 路由对 POST/JSON 与长连接 SSE 的支持、`auth: 'required'` 在同源 fetch/EventSource 下的行为；若不适合则改用 Remote stream。
- NTR 设置页“测试握手”与真实会话是否都继承 Host `process.env`（`NEXAUDIT_ACP_SOCKET`）；若某版本不继承，退化用 Host 写 socket 路径文件（仍不改 `dsh-ntr`）。
- `ctx.sidebarRightTabs.register` / `sidebarRight.openTab` / `sidebar.right.pane.tab` / `sidebar.right.tab.guide.entry` 在当前 DSH 版本的实际 props，以及需要的 `dsh.client.inject`；同步收紧 `engines.dsh`。
- 1024 图片接口 `/openapi-v3/assets/images` 的大小、格式、数量限制与返回 URL 的可用范围。
- 1024 `conversation/list` 的时间窗/时区/分页性能，以及 `messages`、`tool-calls` 的分页与字段实际返回（尤其 tool 卡片的 `toolSuccess`/`toolArguments`）。
- `dsh-sso-mt.getAccessToken(1024 受众)` 在 prod/test 的 clientId 取值与失败码；以及目标 Agent 是否启用 BootTicket / Token Exchange 沙箱模板。
- 删除 `mis` 字段后旧 profile 用户层 patch 的兼容性（忽略并告警，不破坏其他配置），以及 `useSsoAuthCredential` 的设置页渲染/热更新。

### 5.3 前置清理（建议在阶段 1 前完成）

- ~~统一 profile 实际加载的插件目录与工作区目录~~：已完成，profile 依赖与软链均指向工作区版本。
- ~~决定旧 `dsh-1024-gateway` 是否移除~~：**已完成（2026-12-31）**；profile 内的软链与目录残留也已清理。
- 确认 `dsh-sso-mt` 在目标用户 profile 中的安装方式（作为可选前置依赖写进 README）。

---

## 6. 待讨论的决策点

已确认：

- **本地/云端分工是单向的**：本地灵猫负责操作本机；云端灵猫只做协助，不操作本机，也不需要反向调用本机工具的通道（2026-12-31 确认）。
- **远端灵猫的对话交互不依赖 `ask_nexaudit_agent` 这个 tool**：需要的是给人直接使用的对话界面（前端 / 右侧栏），由插件 Host 调用 1024 自身的 SSE HTTP 接口；入口优先做右侧栏 tab（2026-12-31 确认方向，具体形态可继续讨论）。
- **`ask_nexaudit_agent` 工具保留**，与右侧栏对话界面并存：tool 继续服务于本地 preset / DSH 模型的委派调用，对话界面服务于人直接和云端灵猫交流（2026-12-31 确认）。
- **全系统只有一个 SSO 登录**：MIS 只由 `dsh-sso-mt` 解析，工具模式、右侧栏对话、NTR/ACP 桥接都使用这同一个登录态；不提供手填 MIS，不新增其他 SSO 登录（2026-12-31 确认）。
- **ACP 桥接采用方案三**：ACP 服务端收进本插件 Host，`acp.js` 改为 stdio ↔ 本地 socket 薄代理；**不修改 dsh-ntr**，NTR 仍以 `node acp.js` 启动；`acp.js` 不再读取配置或接触 SSO（2026-12-31 确认）。
- **对话页采用路线 B（原生右侧栏 UI）**：不用官方 Web 组件的 iframe/UI；原生页面必须具备多会话、图片上传、思考/工具卡片、停止生成；本地不存消息正文。官方 Web 组件仅保留为后续可选的浮窗扩展接口，本期不实现（2026-12-31 确认）。
- **输出模式**：原生右侧栏对话页固定使用 `REALTIME`；工具模式和 ACP 暂时保持 `INCREMENTAL`，两者通过输出模式参数区分，后续再评估是否统一迁移（2026-12-31 确认）。
- **打包模式**：未来与 SSO、skill runtime 等插件一起通过“元 bundle + 独立包”分发，各功能独立维护，不物理合并成一个 npm 包（2026-12-31 确认）。
- **`dsh-1024-gateway` 范围**：保留给以后接入其他远端 1024 Agent 的 ACP/NTR 通道（必须配合 NTR），与本方案无关，不在本次讨论/实现范围内，也不是清理目标（2026-12-31 确认）。
- **本地 preset 形态**：做成独立小 bundle `@local/dsh-nexaudit-preset`（只声明 `preset-nexaudit-local` 一条 row，不插入基础插件 row）；显示名「灵猫本地助手」、preset id `nexaudit-local`、row id `preset-nexaudit-local`；工具集按“尽可能全”与 DSH 自带 standard preset 对齐（含 subagent、schedule、goal、plan/compaction、plugin manager 等），并可与套件 bundle 并存，同一 preset row 只由一个 bundle 声明（2026-12-31 确认）。
- **多会话列表细节（2026-12-31 最终实现）**：打开时不加载，点击「加载历史对话」后按近 30 天、每批 20 条加载，不自动选中第一条；列表顶部与底部均支持「加载更多」；列表位于对话区右侧并可收起；标题由首条用户消息截取并允许本地内联重命名；本地只缓存标题、更新时间、当前选中 ID、草稿和 mis 绑定；“删除”实际为“从列表移除”，内联确认，仅影响本地，运行中会话先提示终止；**不展示子 Agent 会话**。
- **会话独享（2026-12-31 确认）**：不希望其他通道共享对话。对话页固定 `persistSessionPointer: false`，不使用 `session/open`、`session/current`、`inheritFromChannel` 共享活跃会话指针；工具模式和 ACP 也建议一并设为 `false`，各入口只按自己的 `conversationId` 续接。
- **`ask_user_question` 的范围（2026-12-31 确认）**：只作为灵猫本地助手 preset 的本地工具（`tool-ask-user`）；右侧栏远端灵猫对话页不实现 1024 的结构化 `ask_user_question` 卡片，普通文本/图片多轮即可，无需验证/回传 `toolCallId`。
- **SSO 员工 AT（`authCredential`，2026-12-31 确认）**：Host Config 增加布尔开关 `useSsoAuthCredential`，默认 `false`；工具模式、ACP、右侧栏对话共用。设置页/README 要写清开与关的区别；开启后取票失败则省略 `authCredential`、提示一次并退回 1024 的 CIBA 链路，不循环重试。
- **profile 加载来源（2026-12-31 已完成）**：已卸载旧注册并改为工作区加载，profile 依赖/软链指向 `/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-nexaudit`，当前版本 `1.3.2`；用户配置保留。

待讨论：

暂无（此前列出的决策点均已确认或完成）。

---

## 7. 与内审套件 bundle 规划（audit-suite）的兼容性

依据 [OVERALL-DESIGN.md](/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-skill-runtime-mt/docs/audit-suite/OVERALL-DESIGN.md)（v0.1，2026-12-30）。**已确认采用套件文档的“元 bundle + 独立包”模式，各功能独立维护，不物理合并成一个 npm 包。** 结论：按该路线当前改动不冲突；剩余需要提前定的兼容点如下（物理合并相关风险不再适用）。

### 7.1 已经对齐的部分

- 套件设计明确“复用而不合并、不复制基础插件源码”，三个基础插件保留独立包，套件用 row 引用；其示例 row id `mt-sso`、`skill-runtime-mt`、`NexAudit-CatPawStudio` 与当前各包 patch 的 row id 一致。本方案必须继续保留 `NexAudit-CatPawStudio` row id 和 `@local/NexAudit-CatPawStudio` 包名，设置页绑定、用户层 `apiKey` 才不失效。
- NexAudit 只通过 Cordis 服务名 `mtSso` 依赖 SSO（可选注入），不 import `dsh-sso-mt` 内部实现；套件用 `mt-sso` row 提供同一服务，兼容。全系统仍只有一个 SSO 登录。
- 配置继续归 NexAudit 自己的 `Config`/设置页；套件 patch 中的基础插件配置只有 `baseUrl`/`channelKey`/`timeoutMs`，没有 `mis`，与“删除手填 MIS”一致。`apiKey` 继续留在用户层 secret。
- 工具名 `ask_nexaudit_agent` / `get_nexaudit_conversation` 与套件的 `audit_*` 工具无冲突；工具保留，ACP 和原生右侧栏对话并存。
- 原生右侧栏 UI 用 DSH slot/React/主题/locale，不用 iframe；与套件 §9.3“不使用 iframe 承载业务页面”一致。若走官方 Web 组件 iframe 路线反而会与套件原则冲突（现已不选）。
- 数据命名空间分开：灵猫对话历史在 1024，本地只存指针；ACP socket/运行时目录拟用 `$DSH_HOME/nexaudit/`，套件审计数据用 `auditRoot`（默认 `~/.dsh/audit-data` 或工作区 `.audit/`），两者不重叠。
- 套件规划的“灵猫作为远程领域专家”可通过 `ctx.tools` 调用现有工具；我们的原生对话服务不作为套件核心的依赖。

### 7.2 需要注意的冲突风险

| 风险 | 说明 | 建议 |
| --- | --- | --- |
| **本地 preset 的声明归属**（已确认方案） | 已决定做成独立小 bundle `@local/dsh-nexaudit-preset`，只声明 `preset-nexaudit-local` 一条 row，不放进 NexAudit 或套件 patch。套件与独立模式都可以引用/启用它；剩余注意点只是同一 preset row 只能由一个 bundle 声明，套件不要复制一份 | 套件文档/安装说明中显式引用或要求启用 preset bundle；不要两边都声明 |
| ~~物理合并 vs 元 bundle~~（已确认不适用） | 已确认采用“元 bundle + 独立包”，各功能独立维护，不物理合并为一个 npm 包；因此不必处理“单包单 `dsh.client` 入口 / row name 解析 subpath”的问题 | 按套件文档维持独立包与独立升级；若未来改变决定，再单独评估 client 入口、row id 与配置迁移 |
| **`acp.js` 路径与 NTR 配置** | NTR Agent 配置里写的是 `node /绝对路径/.../acp.js`。套件成为唯一顶层依赖后，`@local/NexAudit-CatPawStudio` 在 profile `node_modules` 顶层可能不再存在（pnpm 嵌套），原绝对路径会失效；且 Host 侧 socket 路径由 NexAudit Host 设置，Host 插件未启用时 `acp.js` 必然失败 | 保留稳定的 NTR 启动路径（顶层链接、套件级 `acp.js` launcher、或在升级文档中让用户改命令）；Host 继续通过 `NEXAUDIT_ACP_SOCKET` 传递本实例 socket，升级后回归 NTR 握手/会话 |
| **DSH 版本 / engines 对齐** | 原 `package.json` 的 `engines.dsh` 为 `>=0.2.0`；新增右侧栏 tab 依赖 `ctx.sidebarRightTabs` / `sidebarRight.openTab`（当前 0.4.0-rc.2 已核对可用），旧版本 DSH 没有这些 API；套件计划要求各包 engines 一致 | 实现原生 UI 时把 engines/peer 依赖收紧到支持该 API 的 DSH 版本，并与套件声明一致；必要时对旧 Host 做特性检测与明确报错，而不是整包崩溃 |
| **Client 注入/dispose** | 右侧栏 tab 需要 client 端注入右侧栏服务（`@deepseek-ai/dsh-client-ui-sidebar-right` 或对应 ctx 服务），并依赖 `dsh.client.inject` 排序；合并 client bundle 时容易丢失 | 在 `package.json` 的 `dsh.client` 中补充相应注入；所有侧栏入口/监听使用 `ctx.effect`/disposer；合并时逐项核对 |
| **ID/命名空间冲突** | 右侧栏 tab、guide entry、locale 命名空间、ACP socket 路径、环境变量、HTTP 路由如果使用通用名（`chat`、`audit`、`/api/stream`）会与套件工作台或其它插件碰撞 | 统一使用 `nexaudit`/包名命名空间，如 tab id `@local/NexAudit-CatPawStudio/chat`、locale NS `nexaudit.*`、路由 `/api/nexaudit/...`、env `NEXAUDIT_ACP_SOCKET`；preset row id `preset-nexaudit-local` |
| **套件 Remote Expert 如何调用灵猫** | 套件 §7.1 将“灵猫审计专家”列为 Remote Expert，模块可能想直接读 NexAudit 内部或另注册一份 1024 工具 | 实现 `NexAuditChatService` 时同时暴露稳定的 Cordis 服务（建议 `ctx.nexAudit`，不要用 `ctx.audit`），提供 chat/conversations/cancel 等契约，返回 `conversationId`/`messageId`/`traceId`；套件通过服务调用，不 import 内部文件、不复制 1024 客户端、不重复注册 `ask_nexaudit_agent`。这样也便于套件 ledger/证据关联对话记录 |
| **配置所有权与重复安装** | 套件 patch 与 NexAudit 独立 bundle 同时被加载会造成重复 row/工具/socket；把 apiKey/timeout 搬进 `audit-core` 会破坏套件“基础插件自己配置”的原则 | 保持 `NexAudit-CatPawStudio` row id、让 NexAudit 拥有自己的 Config；套件安装时停用原独立 bundle（套件文档已写），升级步骤需显式提醒；启动时如果检测到已有 `NEXAUDIT_ACP_SOCKET`/重复实例可告警 |
| **`dsh-1024-gateway` 的范围** | OVERALL-DESIGN §1.1/§15 仍把 `dsh-1024-gateway` 当作“当前同时安装/与灵猫重复”的待决策项；按用户说明，它是未来给其他远端 1024 Agent 走 ACP/NTR 的独立通道，必须配合 NTR，不在本次范围，也不是需要删除的重复项 | 在套件文档中把它标注为 out-of-scope/未来独立维护即可，不纳入本次灵猫与套件 P0；另 §5.1 的“停用原独立 bundle”仍需配合本条 preset 归属说明 |

### 7.3 推荐做法

1. **采用套件文档中的“元 bundle + 独立包”模式（已确认）**：套件只 insert rows（复用原 row id），NexAudit、SSO、skill runtime 仍为可独立升级的包；当前全部改动与该模式兼容。
2. 保留以下稳定接口/入口，作为后续与套件对接的基础：
   - 保持 `NexAudit-CatPawStudio` row id / 包名 / 设置页 entry id 稳定；
   - 保持 `acp.js` 入口路径稳定（或提供套件级 launcher）；
   - `ctx.nexAudit` 稳定服务契约（chat/list/messages/cancel 等）规划为套件 Remote Expert 的唯一调用入口，不重复注册工具；**当前按用户决定暂缓实现**（见实施清单 4.14），等 audit-suite 接入排期明确后再做，届时 `5.6` 才能完成。
3. **preset 归属（已确认方案）**：使用独立 `@local/dsh-nexaudit-preset` bundle，只声明 `preset-nexaudit-local`；套件与独立安装不要重复声明同一 row。
4. `engines.dsh` 与 peer 依赖已按使用右侧栏 API 的 DSH 版本收紧，并与套件其它包保持同一 DSH 版本区间。
5. 当前 profile 已改为指向工作区（2026-12-31）；`~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin` 是保留的正式版克隆，等开发版完成后 `git pull` 并切回，不要当作残留清理。

---

## 附录：依据来源

- [1024 Gateway HTTP 接口使用指南](https://km.sankuai.com/collabpage/2756210080)
- [1024 Agent Web 对话组件使用指南](https://km.sankuai.com/collabpage/2764352414)；本机下载核对的 `dist-latest` SDK（2026-12-31）确认：无 container/mount 参数，面板挂载到 `document.body`、`position: fixed`，多会话存 LocalStorage
- DSH 文档技能参考（本机安装版）：`compositions.md`（agent preset 声明与创建）、`plugin-development.md`、`ui-plugin.md`、`practices.md`
- 本机 `dsh-sso-mt` 0.1.3 的 `index.d.ts` 与 README（`ctx.mtSso` 接口、凭据存储、错误语义）
- 本机 `dsh-ntr` 0.8.9 的 `src/sse-stream.ts`（exact webServer SSE 路由与鉴权）、`presets/acp/acp.patch.yml`（bundle 内声明 preset 的范例）
- 本机 `dsh-client-ui-sidebar-right` 的 README（`sidebarRightTabs`、`sidebarRight.openTab`、`sidebar.right.pane.tab`、`sidebar.right.tab.guide.entry`）
- 本机 `@deepseek-ai/dsh-client-ui-sidechat` 的 README 与 `src/client/mount.ts`（右侧栏 tab 类型与 tab 正文注册范例）
- 本机 `dshmarket` 的 `client/client.js`（`main` + `sidebar.panellist` 注册主面板入口，备选方案）
- 本仓库 `README.md`、`index.js`、`acp.js`、`src/config.js`、`src/client.js`、`src/acp-server.js`、`client/client.js`
