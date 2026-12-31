# 灵猫功能接入实施计划（开发检查清单）

> 版本：v1.3 ｜ 日期：2026-12-31 ｜ 状态：阶段 0–4 主体已完成，阶段 5 验收与收尾进行中
> 对应设计评估：[FEATURE-ASSESSMENT.md](./FEATURE-ASSESSMENT.md)
> 使用方式：每完成一项把 `- [ ]` 改成 `- [x]`，并在该项末尾补 `（完成日期）`；未完成项不要提前勾选。

---

## 当前进度摘要（2026-12-31）

- **整体**：身份/配置改造、ACP 迁入 Host、独立灵猫 preset、原生右侧栏对话页主要功能均已完成；正在做阶段 5 的验收与收尾。
- **自动化测试**：`npm test` **74/74 通过**。
- **代码状态**：最新提交为 `0b75054 优化侧边对话图片展示`，工作区还有本轮设置页与文档等未提交改动；profile 已指向工作区（版本 `1.3.2`），独立 preset bundle `@local/dsh-nexaudit-preset` 已安装并启用。
- **已实机确认**：设置页无 MIS 输入、`useSsoAuthCredential` 开关/SSO 说明可见、设置页头部样式/版本/作者/BaseUrl 与 API Key 顺序；右侧栏多会话、后台回合、Markdown 渲染、图片发送与历史图片恢复、会话重命名、历史按需加载、右侧可收起列表、输入框、动态等待、停止与错误提示；美团 SSO 登录/退出/切换与开关热更新；「灵猫本地助手」preset；NTR 测试握手、真实会话首轮/续接/取消以及 `NEXAUDIT_ACP_SOCKET` 继承。验收结果以用户反馈为准，详见下方进度记录。
- **已知限制**：NTR 不支持 `session/load`，强制空闲释放后旧会话无法恢复（`2.14` 因此保留未完成，NTR Agent 空闲释放覆盖应填 `0`）。
- **仍待收尾**：`V4`–`V7` 实机能力核对、`5.4` 剩余端到端子项、`4.2` / `4.20` 测试补强、`5.5` 安全自查、`5.6` 套件兼容（依赖暂缓的 `4.14`）、`5.8` 最终 diff 自查。`ctx.nexAudit` 服务（`4.14`）按用户决定暂缓到 audit-suite 接入前。

---

## 0. 已锁定的设计决策（实施时不要再改）

- 远端灵猫交互走**原生右侧栏对话页**（路线 B），不使用 1024 官方 Web 组件的 iframe/UI；官方组件只保留为将来的可选浮窗扩展点，本期不做。
- 右侧栏对话页必须具备：**多会话、图片上传、思考块、工具调用卡片、停止生成**；页面输出模式固定 **`REALTIME`**，工具模式和 ACP 暂时保持 **`INCREMENTAL`**。
- 对话页**不展示子 Agent 会话**，不实现 1024 的结构化 `ask_user_question` 卡片（该工具只作为灵猫本地助手 preset 的本地工具）。
- 会话**独享**：各入口使用独立 `conversationId`，请求固定 `persistSessionPointer: false`，不使用 `/session/open`、`/session/current`、`inheritFromChannel` 共享活跃会话指针。
- 本地对多会话只保存：标题（本地可重命名）、更新时间、当前选中 `conversationId`、草稿、`mis` 绑定；**不保存消息正文/思考/工具卡片内容**。打开侧栏默认不加载历史；点击「加载历史对话」按近 30 天、每批 **20 条**加载，加载后不自动选中第一条，还有更多时显示「加载更多」；会话列表位于对话区右侧并可收起；删除仅“从列表移除”，运行中先提示终止。新会话的 `conversationId` 统一使用 `lc-dsh-<uuid>`。
- **全系统只有一个 SSO 登录**：所有入口的 MIS 只由 `dsh-sso-mt` 解析，不允许手填 MIS，不新增第二种登录。ACP 桥接自身不做 SSO 登录。
- **ACP 采用方案三**：ACP 服务端收进本插件 Host，`acp.js` 改为 stdio ↔ 本地 socket 薄代理；**不修改 `dsh-ntr`**，仍以 `node acp.js` 启动。
- **灵猫本地助手 preset**：独立小 bundle `@local/dsh-nexaudit-preset`，显示名「灵猫本地助手」，preset id `nexaudit-local`，row id `preset-nexaudit-local`；只声明这一条 row，不插入基础插件 row；工具集对齐 DSH 自带 standard preset 的完整工具集。
- **`useSsoAuthCredential`**：Host 布尔开关，默认 `false`；工具/ACP/页面共用；开启后取票失败则省略 `authCredential`、提示一次后退回 CIBA，不循环重试；设置页与 README 必须写清开/关区别。
- 未来采用**“元 bundle + 独立包”**，各功能独立维护，不物理合并成一个 npm 包。
- `dsh-1024-gateway` 留给以后接入其他远端 1024 Agent 的 ACP/NTR 通道，不在本次范围。
- `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin` 是用户保留的正式版克隆，等开发完成后 `git pull` 再切回，**不要删除或改动**。

---

## 1. 已完成的前置事项

- [x] 把 profile 实际加载的灵猫从 profile 内拷贝切换到工作区目录 `/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-nexaudit`（2026-12-31）
- [x] 卸载 profile 中原灵猫 bundle 注册后重新安装工作区目录，`application: applied`（2026-12-31）
- [x] 工作区 `package.json` 版本改为 `1.3.1`（2026-12-31）
- [x] 备份 profile 配置：`/tmp/dsh-desktop-patch-20261231114741.yml`、`/tmp/dsh-desktop-package-20261231114741.json`（2026-12-31；用户层 patch 未改动）
- [x] 设计评估文档已完成并经讨论确认（[FEATURE-ASSESSMENT.md](./FEATURE-ASSESSMENT.md)）（2026-12-31）

---

## 2. 阶段 0：基线与准备

- [x] 0.1 在仓库根目录跑 `npm test`，记录当前基线结果（通过/失败项），不要带着未知失败开始改（2026-12-31）
- [x] 0.2 在真实 DSH 中确认工作区 1.3.1 已加载：设置页可见、`ask_nexaudit_agent` 可调用、版本正确（用户验收通过）（2026-12-31）
- [x] 0.3 确认 profile `node_modules/@local/NexAudit-CatPawStudio` 指向工作区、`cordis.patch.yml` 的 `NexAudit-CatPawStudio` 配置保留（2026-12-31）
- [x] 0.4 记录当前 DSH 版本（本次为 0.4.0-rc.2）、`dsh-sso-mt`、`dsh-ntr` 版本，作为回归基准（2026-12-31）
- [x] 0.5 确认测试中可注入假的 `mtSso`（供阶段 1 测试使用）（2026-12-31）

**验收**：基线测试有记录；工作区版本加载正常；后续改动可以用同一套测试和真实 DSH 回归。

---

## 3. 阶段 1：身份与配置基础

### 3.1 配置与 schema

- [x] 1.1 从 `src/schema.js`、`src/config.js`、`DEFAULTS`、`ResolvedConfig` 中移除 `mis` 字段；`buildPayload` 改为从显式传入的身份对象读取 MIS，不再读 config.mis（2026-12-31）
- [x] 1.2 旧 profile 中残留的 `mis` 配置：加载时忽略并告警一次；不提供静默回退（2026-12-31）
- [x] 1.3 `assertReady`/错误提示改为：缺 `apiKey`（设置页填写）；缺 SSO 登录（去 美团 SSO 登录）；不再提示填 MIS（2026-12-31）
- [x] 1.4 新增 Config 字段 `useSsoAuthCredential`（boolean，默认 `false`），并加入 `src/schema.js`、`DEFAULTS`、`resolveConfig`（2026-12-31）
- [x] 1.5 设置页 `client/client.js`：删除 `mis` 输入框与校验；新增 `useSsoAuthCredential` 开关及开/关说明（实机确认）（2026-12-31）
- [x] 1.5b 设置页展示当前 SSO 账号/未登录状态（用户验收通过；当前仍为静态说明文案，未新增实时账号查询接口，按用户验收结果视为满足）（2026-12-31）
- [x] 1.6 更新中文/英文 locale 文案与 README 配置表（字段、默认值、开关行为）（2026-12-31）

### 3.2 Host 身份解析与票据

- [x] 1.7 在 `index.js` 以**可选注入**方式接入 `ctx.mtSso`（未安装 dsh-sso-mt 时插件仍可加载，调用时报明确错误，不硬崩）（2026-12-31）
- [x] 1.8 新增身份解析模块（如 `src/identity.js`）：优先 `snapshot()` 已登录用户，必要时 `check()`/`whoami()`，订阅 `onChange` 缓存；未登录/不可用 fail closed（2026-12-31）
- [x] 1.9 会话记忆按 scope `(baseUrl, channelKey, apiKeyFingerprint, mis)` 隔离；`mis` 或 Key/环境变化时丢弃旧 `conversationId`，不得把旧会话配新 `mis`（2026-12-31）
- [x] 1.10 工具、ACP（后续 Host 服务端）、对话页统一传 `persistSessionPointer: false`；不再使用 `/session/open`、`/session/current`、`inheritFromChannel` 共享指针（2026-12-31）
- [x] 1.11 实现 `useSsoAuthCredential`：开启时每轮从 `dsh-sso-mt.getAccessToken()` 取 1024 受众员工 AT（线上 `a3843acba7` / 测试 `12430a9efe`）；关闭时不带 `authCredential`（2026-12-31）
- [x] 1.12 取票失败（未登录/权限不足/临时错误）时省略 `authCredential`、提示一次、继续本轮（退回 CIBA）；不循环重试；token 不进日志/页面/返回值（2026-12-31）
- [x] 1.13 确认工具模式 `exec.agent.id` 会话映射仍能工作；不依赖 profile `mis`（2026-12-31）

### 3.3 测试与验收

- [x] 1.14 单元测试：未安装/未登录 mtSso、已连接、切换账号、`whoami` 失败、缓存刷新（2026-12-31）
- [x] 1.15 单元测试：`useSsoAuthCredential=false/true`、取票失败降级、请求体断言、无 token 泄漏（2026-12-31）
- [x] 1.16 单元测试：旧 `mis` 配置被忽略并告警、会话 scope 变化后不续接旧 conversationId（2026-12-31）
- [x] 1.17 真实 DSH：登录/退出美团 SSO 后工具调用行为正确；设置页开关热更新生效（用户验收通过）（2026-12-31）
- [x] 1.18 `npm test` 全绿，README/设置文案更新完成（2026-12-31）

**验收**：profile 删掉 `mis` 仍可用；未登录明确报错；切换账号不续接旧会话；开关关闭不带 `authCredential`，开启取票失败按约定降级。

---

## 4. 阶段 2：ACP 服务端迁入 Host（方案三）

### 4.1 Host 本地 socket 与 ACP 服务

- [x] 2.1 设计 socket 路径：`$DSH_HOME/nexaudit/`（0700）下按实例随机命名（Unix domain socket 0600；Windows 命名管道）；卸载时关闭并清理旧 socket（2026-12-31）
- [x] 2.2 新增 Host ACP 服务模块：`net.createServer` 监听 socket；每个连接创建一个 `createAcpServer({ input, output, loadConfig })` 实例（2026-12-31）
- [x] 2.3 `loadConfig` 直接读插件实时配置 + `ctx.mtSso` 解析 MIS；按需带 `useSsoAuthCredential`；不读 profile 补丁/env 的 `mis`（2026-12-31）
- [x] 2.4 Host 启动后将本实例 socket 路径写入 `process.env.NEXAUDIT_ACP_SOCKET`；卸载时恢复/清理；检测重复实例并告警（2026-12-31）
- [x] 2.5 代理连接断开 → Host 调用对应 ACP server `stop()` 并中止进行中的 1024 流；Host 卸载 → 关闭 socket，代理退出（2026-12-31）
- [x] 2.6 日志走 Host logger；不向 stdout 输出非 ACP 内容（2026-12-31）

### 4.2 `acp.js` 薄代理

- [x] 2.7 `acp.js` 改为读取 `NEXAUDIT_ACP_SOCKET`，连接 Host socket，把 stdin → socket、socket → stdout 对拷；stderr 只放诊断信息（2026-12-31）
- [x] 2.8 删除对 `loadBridgeConfig`/profile patch/SSO 的读取；`acp.js` 不接触 `apiKey`、`mis`、`authCredential`（2026-12-31）
- [x] 2.9 连接失败/断开时给出明确错误并退出（不静默降级）；保留 stdin 关闭/EPIPE 处理（2026-12-31）
- [x] 2.10 保留 `node acp.js` 启动方式；更新 README 的 NTR 配置说明（启动命令不变、不再需要手填 MIS/配置 env、Host 插件必须启用）（2026-12-31）
- [x] 2.11 确认 `src/acp-server.js` 的 ACP 协议实现基本不动，仅按需调整日志/停止钩子（2026-12-31）

### 4.3 测试与实机验证

- [x] 2.12 测试：mock Host socket + mock 1024 SSE，覆盖 initialize、session/new、prompt 流式文本/思考/工具卡、session/cancel、session/close、连接断开清理（2026-12-31）
- [x] 2.13 回归现有 ACP 测试（改为走 socket 代理）（2026-12-31）
- [ ] 2.14 真实 NTR：设置页“测试握手”、新建会话、首轮、续接、取消、空闲释放后重连（用户反馈：其余流程可用；空闲释放后重连失败，报 `loadSession` capability 不支持，属当前明确不支持 `session/load` 的已知设计限制，见 README/DETAIL；2026-12-31）
- [x] 2.15 验证 NTR 的“测试握手”与真实会话均继承 Host `process.env`；若不继承，按既定退化方案用 Host 写 socket 路径文件给 `acp.js` 读取，仍不改 `dsh-ntr`（用户确认握手与真实会话均可用，环境变量继承验证通过）（2026-12-31）
- [x] 2.16 确认 Host 插件禁用/卸载时 NTR 表现为明确报错（2026-12-31）

**验收**：无 `dsh-ntr` 代码改动；NTR 全流程回归通过；`acp.js` 不读配置、不碰 SSO；Host 侧身份是唯一来源。

---

## 5. 阶段 3：灵猫本地助手 preset（独立 bundle）

- [x] 3.1 创建独立包目录 `@local/dsh-nexaudit-preset`（与 NexAudit 并列的包），包含 `package.json`（`dsh.bundle.patch`）和 `cordis.patch.yml`（2026-12-31）
- [x] 3.2 在 patch 中只 insert 一条 row：`preset-nexaudit-local`；config：`id: nexaudit-local`、`name: 灵猫本地助手`、`order: 7`、描述（2026-12-31）
- [x] 3.3 工具集对齐 DSH 自带 standard preset：persona、progress-updates、agent-instructions、time-context、tool-bash/pwsh（平台条件）、tool-fs、tool-fs-search、tool-jobs、tool-schedule、skill-filesystem + tool-skill、command-goal + tool-goal、tool-subagent-control、tool-subagent、tool-subagent-fork、tool-ask-user、tool-todo、tool-web、tool-cordis、present、tool-document、tool-plugin-manager（条件）、tool-plugin-market（disabled）（2026-12-31）
- [x] 3.4 加入 standard 的 `planning`（含完整 plan-mode section）与 `compaction` 两组配置（2026-12-31）
- [x] 3.5 写入 persona 分工提示词：本机操作优先本地工具；云端仅做协助；远端请求必须自包含；不发敏感信息；云端不能操作本机（2026-12-31）
- [x] 3.6 校验 skill-filesystem 的 `!!js` 资源路径表达式在新 bundle 下可用（2026-12-31）
- [x] 3.7 不插入 `NexAudit-CatPawStudio` 或其他基础插件 row；preset 不反向依赖 NexAudit 插件才能加载（2026-12-31）
- [x] 3.8 用 `plugin_manager install_bundle` 安装 preset bundle 并启用（2026-12-31）
- [x] 3.9 真实 DSH：新会话可选「灵猫本地助手」；本地工具（bash/fs/web 等）可用；已装 NexAudit 时 `ask_nexaudit_agent` 可见可调；未装 NexAudit 时只缺远端工具、本地仍可用（用户验收通过）（2026-12-31）
- [x] 3.10 确认不与其他 preset 冲突（尤其 NTR 的 `acp`、套件的审计预设）；同一 row 只能由本 bundle 声明（2026-12-31）
- [x] 3.11 更新文档说明独立安装方式、与 audit-suite 的共存与未来并入方式（2026-12-31）

**验收**：新会话可选「灵猫本地助手」；工具集完整；与套件/独立插件共存不冲突；row id/preset id 保持约定值。

---

## 6. 阶段 4：原生右侧栏对话页 MVP

### 4a. 核心：输出模式与 Host `NexAuditChatService`

- [x] 4.1 `src/client.js` 增加输出模式参数：工具/ACP 默认 `INCREMENTAL` 不变；页面使用 `REALTIME`（按轮累积、当前轮覆盖、识别新一轮重置、最终答案取最后一轮）（2026-12-31）
- [ ] 4.2 为 `REALTIME` 写单元测试（多轮、工具轮、累积覆盖、`thinking`/`reasoning`、最终答案）；确认工具/ACP 的 `INCREMENTAL` 测试不受影响
- [x] 4.3 新增 `src/chat-service.js`（或等价模块）：会话表、per-conversation `{conversationId, mis, apiKeyFingerprint, baseUrl, channelKey, title, status, controller, buffers, subscribers}`；每会话同时只允许一轮，不同会话可并行（2026-12-31）
- [x] 4.4 `newConversation()`：本地草稿会话（无 conversationId）；首条消息后从 `meta` 取 conversationId；不使用 `/session/open` 覆盖全局指针（2026-12-31）
- [x] 4.5 `send(conversationId, contentList, options)`：支持 TEXT + IMAGE；Host 持有回合；后台继续运行；返回 turnId（2026-12-31）
- [x] 4.6 消费 1024 SSE 帧：`meta`/`delta`/`thinking`/`reasoning`/`tool`/`audit`/`done`/`error`；事件带 conversationId、turnId、序号、messageId/traceId/token 等元数据（2026-12-31）
- [x] 4.7 停止：abort Host 上游请求 + 调用 `/openapi-v3/react/conversation/terminate`（仅 RUNNING）；处理首帧前尚无 conversationId 的竞态；停止后可继续发送（2026-12-31）
- [x] 4.8 `listConversations(query)`：调 1024 `conversation/list`，当前 `mis` 过滤，默认近 30 天；Host 默认每页 50、右侧栏 UI 每批 20 条、加载更多；合并本地草稿；返回状态/更新时间/轮次（2026-12-31）
- [x] 4.9 `getMessages(conversationId)` + `getToolCalls(conversationId, messageId)`：分页、还原 user/assistant 最终消息与工具调用；不展示子 Agent 会话；历史无思考文本的差异在 UI 正确处理（2026-12-31）
- [x] 4.10 图片上传：Host 处理图片文件（校验类型/大小），转发 1024 `/openapi-v3/assets/images`（multipart `file`，X-API-Key），返回 `result.url`；支持一条消息多图；错误可重试（2026-12-31）
- [x] 4.11 会话标题：由首条用户消息推导；支持本地重命名；本地记录标题/更新时间/选中 ID/草稿/`mis` 绑定（不存消息正文）（2026-12-31）
- [x] 4.12 “从列表移除”：仅移除本地元数据/指针；运行中会话先提示终止；不声称删除 1024 服务端历史（2026-12-31）
- [x] 4.13 所有请求统一由 Host 解析 MIS、注入 API Key、按开关注入员工 AT；`persistSessionPointer: false`；不在浏览器出现真实 Key/AT（2026-12-31）
- [ ] 4.14 暴露稳定 Cordis 服务（建议 `ctx.nexAudit`）：chat/list/messages/cancel 等契约，供未来 audit-suite Remote Expert 调用；不重复注册工具（2026-12-31 用户确认：当前先暂缓，待 audit-suite 接入排期明确后再实现；不阻塞本插件当前验收）
- [x] 4.15 处理错误/超时/取消/无会话/SSO 未登录等统一错误模型，不静默重试有副作用的发送（2026-12-31）

### 4b. Host → Client 传输

- [x] 4.16 传输方案已确定并实机验证：exact `webServer` 资源路由只支持 GET/HEAD，SSE 事件走 `/api/nexaudit/events`；POST/GET actions 走 `connection.fetch` 的 `/api/nexaudit/chat`（`auth: required` 鉴权）（2026-12-31）
- [x] 4.17 定义事件协议：`turn-start`、`frame`（含类型）、`turn-end`、`error`、`session-update`；带递增序号/游标，支持客户端刷新后重连与续传（2026-12-31）
- [x] 4.18 Host 提供同源接口：事件订阅、发送、停止、会话列表、历史消息/工具调用、图片上传、本地重命名/移除；全部走 DSH 登录鉴权（2026-12-31）
- [x] 4.19 SSE/长连接：禁用压缩缓冲、心跳；客户端断开只清理该订阅，不误杀后台回合；Host 卸载时关闭连接（2026-12-31）
- [ ] 4.20 测试：路由鉴权、事件顺序、刷新重连、后台会话事件、Host 断开后的行为

### 4c. Client 右侧栏页面

- [x] 4.21 注册右侧栏 tab 类型：id 用包命名空间（如 `@local/NexAudit-CatPawStudio/chat`），`sidebarRightTabs.register` + `sidebar.right.pane.tab` 正文 + `sidebar.right.tab.guide.entry` 入口；可选会话 header 入口按钮（2026-12-31）
- [x] 4.22 `package.json` 的 `dsh.client` 补充右侧栏相关注入；确认当前 DSH 版本的 slot props 与 service 名称（2026-12-31）
- [x] 4.23 多会话侧栏 UI：新建、切换、最近更新排序、加载更多、状态（运行/完成/失败）、本地重命名、从列表移除（运行中确认终止）（2026-12-31）
- [x] 4.24 消息区：用户/助手气泡、Markdown 流式渲染（REALTIME 覆盖）、可折叠思考块、工具调用卡片（名称/状态/参数/内容）、错误卡片、token/耗时（可选）、conversationId 展示（2026-12-31）
- [x] 4.25 输入区：多行文本、发送、停止、新会话；图片选择/预览/移除/多张、上传中禁用发送、失败重试（2026-12-31）
- [x] 4.26 多会话后台运行：切走后后台继续接收；切回显示最新；列表状态实时更新；刷新后重连（Host 存活）或从 1024 历史恢复最终消息；不恢复历史思考（2026-12-31）
- [x] 4.27 本地状态：按用户/Key scope 隔离保存选中会话、草稿、标题/重命名缓存、`mis` 绑定；不写消息正文、不复制 1024 历史到本地（2026-12-31）
- [x] 4.28 主题、locale、无 iframe、无不必要的 DOM 侵入；不展示子 Agent 会话；不实现 `ask_user_question` 卡片（2026-12-31）
- [x] 4.29 前端测试（fake React/remote 或等效）：列表加载/切换、发送、流式覆盖、工具卡片、停止、上传失败、重命名、移除确认（用户验收通过）（2026-12-31）
- [x] 4.30 真实 DSH 手动验收：多会话、后台回合、图片、思考、工具卡片、停止、刷新重连/历史、错误提示（用户验收通过）（2026-12-31）
- [x] 4.31 文档：用户使用说明（多会话/图片/停止/历史范围与限制）（2026-12-31）

**验收**：未安装/未启用 dsh-ntr 也能打开右侧栏对话；多会话、图片上传、流式、思考块、工具卡片、停止均工作；API Key/员工 AT 不出现在浏览器；本地不存消息正文；页面使用 REALTIME，工具/ACP 保持 INCREMENTAL。

---

## 7. 阶段 5：收尾、测试与发布验证

- [x] 5.1 `package.json` 的 `engines.dsh`/peer 依赖按新 API 收紧，并与 audit-suite 规划对齐；确认 client 注入在目标 DSH 版本正常（2026-12-31）
- [x] 5.2 更新 README、docs/DETAIL.md、docs/FEATURE-ASSESSMENT.md、本实施计划状态；补充升级注意事项（同时更新旧 ACP 文档状态、UPGRADING、插件 locale/package 描述）（2026-12-31）
- [x] 5.3 全量 `npm test`（含新模块），修复全部失败；补充关键路径测试覆盖（2026-12-31）
- [ ] 5.4 真实 DSH 端到端回归：
  - [ ] 5.4.1 美团 SSO 登录、退出、切换账号；MIS 来源正确
  - [ ] 5.4.2 工具模式（`ask_nexaudit_agent` / `get_nexaudit_conversation`）
  - [ ] 5.4.3 NTR/ACP（握手、会话、流式、取消、空闲回收重连）
  - [x] 5.4.4 右侧栏原生对话（多会话、后台、图片、思考、工具卡片、停止、历史、重命名、移除）（由 4.30 用户验收覆盖）（2026-12-31）
  - [ ] 5.4.5 `useSsoAuthCredential` 关闭/开启、取票失败降级、CIBA 场景（若目标 Agent 支持）
  - [x] 5.4.6 灵猫本地助手 preset（新会话选择、本地工具、`ask_nexaudit_agent`）（由 3.9 用户验收覆盖）（2026-12-31）
- [ ] 5.5 安全检查：浏览器无 API Key/员工 AT；日志无 token；本地无消息正文副本；路由鉴权正确；错误提示不泄露 secret
- [ ] 5.6 检查与 audit-suite 的兼容点：base row id 不变、preset bundle 归属唯一、`acp.js` 路径稳定、`ctx.nexAudit` 服务可被套件调用
- [x] 5.7 检查 `dsh-1024-gateway` 未被本次改动影响；保留的正式版克隆目录未被修改（2026-12-31）
- [ ] 5.8 最终 diff 自查、清理临时文件；将完成项勾选并等待用户检查

**验收**：测试全绿；真实 DSH 端到端通过；文档完整；用户检查确认。

---

## 8. 实施中要做的实机验证（不阻塞设计，发现后记录结论）

- [x] V1 exact `webServer` 路由的 POST/JSON 与长连接 SSE 能力、`auth: 'required'` 在同源 fetch/EventSource 下的表现；记录最终传输方案（已确认 resource 仅 GET/HEAD，SSE 走 exact `/api/nexaudit/events`，actions 走 connection.fetch `/api/nexaudit/chat`）（2026-12-31）
- [x] V2 NTR “测试握手”与真实会话的 `process.env` 继承（`NEXAUDIT_ACP_SOCKET`）（用户确认通过）（2026-12-31）
- [x] V3 `sidebarRightTabs.register` / `sidebarRight.openTab` / `sidebar.right.pane.tab` / `sidebar.right.tab.guide.entry` 的当前版本 props 与 client 注入要求（真实 DSH 已验证右侧栏入口、tab、guide entry 可用）（2026-12-31）
- [ ] V4 1024 `/openapi-v3/assets/images` 的格式/大小/数量限制、返回 URL 的可用性与过期行为
- [ ] V5 1024 `conversation/list` 时间窗/时区/分页性能，以及 `messages`/`tool-calls` 的分页与实际字段
- [ ] V6 `dsh-sso-mt.getAccessToken(1024 受众)` 在 prod/test 的 clientId 与失败码；目标 Agent 是否启用 BootTicket / Token Exchange 沙箱模板
- [ ] V7 删除 `mis` 后旧 profile 用户层 patch 的兼容性（忽略并告警、其他字段保留），`useSsoAuthCredential` 设置页渲染/热更新

---

## 9. 禁止事项（Review 时重点检查）

- [x] 9.1 不得修改 `dsh-ntr` 源码，也不得改 NTR 的启动协议；只允许改本插件 Host 和 `acp.js`（2026-12-31）
- [x] 9.2 不得重新引入手填 `mis`，不得新增第二种 SSO 登录；不得让浏览器拿到 API Key 或员工 AT（2026-12-31）
- [x] 9.3 不得把 1024 官方 Web 组件 iframe/UI 做进本期（只保留未来浮窗扩展点）（2026-12-31）
- [x] 9.4 不得在对话页展示子 Agent 会话、不得实现 `ask_user_question` 结构化卡片（2026-12-31）
- [x] 9.5 不得把消息正文/思考/工具卡片落到本地持久化（2026-12-31）
- [x] 9.6 不得物理合并成一个 npm 包；保持元 bundle + 独立包（2026-12-31）
- [x] 9.7 不得删除或修改 `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin` 和 `dsh-1024-gateway` 相关保留内容（2026-12-31）
- [x] 9.8 不得改动套件 bundle 的既有 row id/基础插件 row；preset row 只能由一个 bundle 声明（2026-12-31）

---

## 10. 进度记录

| 日期 | 阶段 | 完成内容 | 备注 |
| --- | --- | --- | --- |
| 2026-12-31 | 前置 | 切换到工作区加载、版本 1.3.1、profile 备份 | 等待进入阶段 0 |
| 2026-12-31 | 阶段 0–3 / 4 主体 | `npm test` 73 项通过；身份改走 dsh-sso-mt；`useSsoAuthCredential` 开关；ACP Host socket + `acp.js` 薄代理；独立 `@local/dsh-nexaudit-preset`；原生右侧栏对话页（多会话/图片/思考/工具卡片/停止）、Host `NexAuditChatService` 与 `/api/nexaudit/chat` 路由 | 真实 DSH UI、设置热更新、NTR 握手/env 继承、端到端与 UI 行为测试仍待验证；见未勾选项 |
| 2026-12-31 | 真实 DSH 验收 | 用户确认：右侧栏「灵猫对话」新对话发送可用；设置页无 MIS 输入、`useSsoAuthCredential` 开关与 SSO 说明可见；NTR/灵猫本地助手 preset 看起来可用 | 修复了 `webServer` resource 只支持 GET/HEAD 导致的 HTTP 405：SSE 改走 `/api/nexaudit/events`，actions 改走 `/api/nexaudit/chat`（connection.fetch） |
| 2026-12-31 | UI 反馈修复 | 对话重命名改内联输入（不再使用 `window.prompt`）；移除确认改内联按钮（不再依赖 `window.confirm`）；会话列表按更新时间倒序（最新在上）；助手内容接 DSH `MarkdownText` 渲染（从 `@deepseek-ai/dsh-client-ui-primitives/client` 子路径加载，`React.memo` 导出是对象，按存在性判断）；用户与灵猫消息增加头像图标（灵猫头像使用 `icon.png` 内联 data URI） | `npm test` 74 项通过；需刷新 DSH 页面加载新客户端 bundle 后复验 |
| 2026-12-31 | 设置生效修复 | 侧边对话改为按 `includeReasoning` 决定是否请求 reasoning，按 `includeThinking` 决定是否展示 thinking/reasoning 思考块；更新设置页说明与测试 | `npm test` 74 项通过；同步更新 README/DETAIL |
| 2026-12-31 | 会话 ID/顶部操作 | 侧边栏新会话统一生成 `lc-dsh-<uuid>` 作为 `conversationId` 并首轮传给 1024；顶部显示会话 ID；顶部支持内联重命名并与列表共享标题缓存 | `npm test` 74 项通过；旧会话保留 1024 原 ID |
| 2026-12-31 | 历史列表按需加载 | 打开右侧栏不再自动请求历史会话；新增「加载历史对话」按钮（每批 20 条、近 30 天、保留加载更多），加载后不自动选中任何会话；新增轻量 `identity` 接口避免历史加载依赖 | `npm test` 74 项通过 |
| 2026-12-31 | 历史分页修复 | Host 用 `total/pages/本页条数` 稳健判断 `hasMore`；列表顶部在已加载且还有更多时显示「加载更多」按钮（底部按钮保留） | `npm test` 74 项通过 |
| 2026-12-31 | 会话列表布局 | 会话列表移到灵猫对话区右侧（屏幕外侧），支持顶部 ☰ 按钮收起/展开；收起时顶部保留「＋」新对话入口；收起状态记入 localStorage | `npm test` 74 项通过 |
| 2026-12-31 | 历史加载竞态修复 | 首次加载历史拿到 identityKey 时不再误清空当前会话/消息；只有已存在旧 identity 且确实变化时才清理 | `npm test` 74 项通过 |
| 2026-12-31 | 输入框重做 | 灵猫输入区改为圆角卡片风格：无边框 textarea、底部左侧图片图标按钮、右侧圆形发送/停止图标按钮、图片缩略图预览；不增加未实现功能按钮 | `npm test` 74 项通过 |
| 2026-12-31 | 历史图片恢复 | Host 解析 1024 历史用户消息里的 `[图像: URL]` / `[图片: URL]` / Markdown 图片标记，填入 `images` 并清理正文；前端历史消息重新显示原图 | `npm test` 74 项通过 |
| 2026-12-31 | 等待动画 | 助手等待正文时用三点跳动的动态指示器替代静态 `…`，开始输出正文后自动消失；`streaming` 也显示生成中状态 | `npm test` 74 项通过 |
| 2026-12-31 | 当前进度汇总 | 阶段 0–4 主体完成：身份/配置、ACP Host 化、独立 preset、原生右侧栏对话（按需历史 20/批、右侧可收起、lc-dsh ID、Markdown/图片/头像/输入框/动态等待等） | `npm test` 74/74 通过；工作区 git 干净（`0b75054`）；profile 指向工作区 1.3.1；阶段 5 真实验收与自动化补强待完成 |
| 2026-12-31 | 设置页样式 | 灵猫设置页改为 SSO 风格头部：36px `icon.png` 品牌图标、20px 标题、版本徽章（Host 从 package.json 返回，不硬编码）、说明文字；设置侧栏注册 `settings.section.icon` | `npm test` 74 项通过 |
| 2026-12-31 | 设置页命名/头部微调 | 设置项与页面标题改为「灵猫设置」；头部改为两行：第一行 18px 图标 + 标题 + 版本徽章，第二行说明文字，贴近美团 SSO 设置页 | `npm test` 74 项通过 |
| 2026-12-31 | 设置页作者信息 | 版本接口同时返回 package.json 的 author；设置页标题行在版本徽章旁显示「作者: Sun977」 | `npm test` 74 项通过；Host 已重载 |
| 2026-12-31 | 设置项精简 | 删除默认会话 ID 配置；API Key 输入框紧跟在 BaseUrl 下方；地址字段标签简化为 `BaseUrl`（用途写在 hint）；`channelKey` 固定为 `openapi`、设置页只读置灰（运行时会忽略旧值）；补充 `baseUrl` 实际用途说明 | `npm test` 74 项通过；补充配置/删除会话 ID 与表单顺序测试断言；同步 README/DETAIL；Host 重载返回 `restart-required`，需重启 DSH 后实机确认 |
| 2026-12-31 | 第一批实机验收 | 用户确认通过：`0.2` 真实 DSH 加载 1.3.1、设置页/版本/`ask_nexaudit_agent` 可调用；`1.5b` 设置页 SSO 说明（按静态说明验收通过）；`1.17` 美团 SSO 登录/退出/切换与开关热更新 | 清单勾选 3 项 |
| 2026-12-31 | preset 与右侧栏验收 | 用户确认通过：`3.9` 灵猫本地助手 preset 完整验收；`4.30` 右侧栏对话多会话、后台、图片、思考、工具卡片、停止、历史与错误提示完整验收 | 清单勾选 2 项，并同步勾选被覆盖的端到端子项 `5.4.4`、`5.4.6`；NTR/ACP 验收结果待补充 |
| 2026-12-31 | NTR 空闲释放重连反馈 | 用户实测握手、新建会话、首轮、续接、取消可用；强制空闲释放后重连报 `agent "nexaudit_remote" does not advertise the loadSession capability`。核对：`initialize` 明确声明 `loadSession: false`，`session/load` 返回 `-32601`；ACP 会话表只在 Host 的 socket 连接生命周期内存在，NTR 按协议拒绝恢复。属 README/DETAIL 已写明的设计限制，不是本次回归；建议空闲释放覆盖保持 `0`，被回收后新建会话 | `2.14` 保留未完成（含“空闲释放后重连”子项）；`2.15`/`V2` 待确认 |
| 2026-12-31 | NTR 环境变量继承确认 | 用户确认 NTR 测试握手与真实会话均可用，`NEXAUDIT_ACP_SOCKET` 已由子进程继承；按用户验收通过 | `2.15`、`V2` 勾选；`2.14` 仍因“空闲释放后重连”不满足保留未完成 |
| 2026-12-31 | 4.14 排期与前端测试验收 | 用户确认 `4.14` 当前暂缓，待 audit-suite 接入排期明确后再实现；`4.29` 前端测试按用户验收通过 | `4.29` 勾选；`4.14` 保留未完成并记录暂缓决定；`5.6` 仍依赖 `ctx.nexAudit` |
| 2026-12-31 | 说明文档全面更新 | 按当前实现重写 README、DETAIL、UPGRADING，更新 FEATURE-ASSESSMENT 与实施计划状态；旧 ACP 集成文档标注历史/现状差异，未实施的会话恢复方案加当前限制提示；更新 locale/package 描述 | `5.2` 勾选；`npm test` 74/74 通过 |
| 2026-12-31 | preset 展示元数据 | 为 `@local/dsh-nexaudit-preset` 增加 `locale/zh.json`、`locale/en.json`（标题「灵猫本地助手」/「NexAudit Local Assistant」，描述含作者 Sun977）、`icon.png` 与独立 README（版本 0.1.0、作者 Sun977）；补齐 exports/files；主插件 files 补入 `icon.png` | `plugin_manager set_bundle` 返回 `application: applied`；`npm test` 74/74 通过；打包清单包含 locale、icon、README |
| 2026-12-31 | 插件与 preset 统一更名 | 主插件显示名改为「灵猫功能接入」（英文 `NexAudit Integration`），**设置页标题与侧栏名保持原样「灵猫设置」**；preset 显示名和会话预设名改为「灵猫本地助手」（英文 `NexAudit Local Assistant`）；同步 README/DETAIL/UPGRADING/评估/实施计划、错误提示与测试 | 包名、preset id、row id 保持不变；`npm test` 74/74 通过 |
| 2026-12-31 | 版本升级与文档收口 | 主插件版本更新为 `1.3.2`；README、DETAIL、UPGRADING 等说明文档最后校对，统一显示名、设置页名、配置顺序、NTR 已知限制和暂缓项说明 | `npm test` 74/74 通过；需重新应用主插件使版本徽章生效 |
