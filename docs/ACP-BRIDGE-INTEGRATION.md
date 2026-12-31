# NexAudit-CatPawStudio 集成 ACP Bridge 实施方案（历史设计记录）

> 版本：v1.1 ｜ 更新日期：2026-12-31
> 状态：原方案已实施，但架构随后已重构；**当前实现以 [README.md](../README.md)「NTR 直连模式」和 [DETAIL.md](./DETAIL.md)「NTR 直连模式（ACP）」为准**。
>
> **重要：本文 §2–§8 记录的是 2026-12-22 的初版设计（ACP 服务端在 `acp.js` 子进程里、子进程自己读 profile/env、配置里还有 `mis` 和默认 `conversationId`）。2026-12-31 已改为 ACP 服务端在 Host 内运行：**
>
> - `acp.js` 只做 stdio ↔ Host 本地 socket 的薄代理，不读 profile/JSON/env 配置，不接触 SSO；
> - 配置与身份统一由 Host 读取实时配置和 `dsh-sso-mt`，socket 路径由 Host 通过 `NEXAUDIT_ACP_SOCKET` 传给子进程（dsh-ntr 会继承 Host `process.env`，已实机验证）；
> - `mis` 手填、默认 `conversationId`、`A1024_*` / `NEXAUDIT_SETTINGS` / `NEXAUDIT_PROFILE_PATCH` / `~/.1024/settings.json` 读取均已移除；
> - 当前 ACP 仍明确不支持 `session/load`，空闲释放后无法恢复旧会话，NTR Agent 的「空闲释放覆盖」应设为 `0`。
>
> 下文保留历史设计过程，其中的旧架构图、配置优先级、`loadBridgeConfig`、旧入口示例与旧测试计划**不再代表当前实现**；不要按 §5–§8 的旧步骤部署。

---

## 1. 结论

**可行，且不需要改动 DSH 或 dsh-ntr。**

但 `docs/参考/dsh-1024-acp-bridge/NexAudit 集成 bridge 方案.md`（下称"旧方案"）中的路线不可行，核心误区是**进程归属**：

- dsh-ntr 是从自己的 agent 注册表（`~/.dsh/dsh-ntr/agents.json` 的 `command` / `args` / `env` / `cwd`）自己 `spawn` ACP 子进程的，并且自己管理握手测试、空闲释放和进程回收。
- 插件 Host 进程里 `apply()` 再 `spawn` 一个 bridge，那个子进程的 stdin/stdout 没有任何 ACP 客户端连接，dsh-ntr 也看不见它，只会多一个孤儿进程；dsh-ntr 实际拉起的是另一个没有注入插件配置的 bridge。
- 所以旧方案的 `mode` 开关、`bridge-manager.js`、`index.js` 条件启动 bridge 全部删掉。真正要做的是：**把 bridge 作为插件的一个 ACP 启动入口，复用插件现有协议实现和配置源。**

一句话：**该集成的是代码和配置，不是进程。**

---

## 2. 现状与事实依据

### 2.1 当前插件（本仓库）

```
DSH Agent → ask_nexaudit_agent 工具 → src/tools.js → src/client.js → 1024 SSE
                                         ↘ get_nexaudit_conversation 工具
```

- `index.js`：`apply(ctx, rawConfig)` 注册工具，读取 volatile 配置。
- `src/config.js`：`DEFAULTS`、`resolveConfig`、`unwrapConfig`、`assertReady`。
- `src/client.js`：`buildPayload`、`createAccumulator`、`chatStream`（fetch + SSE 消费）。
- `src/sse.js`：`createSseParser`（跨 chunk 缓冲、CRLF/LF、多行 data）。
- `src/schema.js`：设置页表单字段，全部 `.extra('volatile', true)`，`apiKey` 为 secret。
- 配置保存后写入 profile 用户层补丁：`~/.dsh/profiles/desktop/cordis.patch.yml` 的 `id: NexAudit-CatPawStudio` 条目。

### 2.2 独立 bridge（参考实现）

- 单文件 `bridge.mjs`，零依赖，stdio 上跑 ACP v1（JSON-RPC 2.0 / NDJSON）。
- 自己实现了一遍 SSE 解析、payload 构造、错误提取、配置加载——与插件 `src/` 大量重复。
- 配置优先级：`A1024_*` 环境变量 > `~/.1024/settings.json`（可用 `A1024_SETTINGS` 指定）。
- 每轮 `session/prompt` 开始前重新读取配置。

### 2.3 dsh-ntr 0.8.5 实际行为（已核对源码）

| 检查项 | 实际行为 | 对我们的要求 |
| --- | --- | --- |
| 子进程启动 | `spawn(launch.command, launch.args, { shell: false, env: childEnv(process.env, def.env) })` | agent 定义里写 `node <绝对路径>/acp.js` 即可 |
| 握手测试 | 只拉起进程发 `initialize`，不建会话、不校验凭证 | 缺配置也必须握手成功 |
| `session/new` | 发 `{ cwd, mcpServers }`，只读 `sessionId` | 忽略 `mcpServers`，分配会话 ID |
| `session/prompt` | 等 `{ stopReason, usage? }` 响应，流中帧用 `session/update` 通知 | 流消费完再回包 |
| `session/cancel` | 通知（无 id） | abort HTTP 请求，`stopReason: 'cancelled'` |
| `session/load` | 仅当 `agentCapabilities.loadSession === true` 才调用 | 声明 `loadSession: false` |
| 空闲释放 | 每 agent 的 `idleTimeoutMs` 覆盖插件级设置，`0` = 永不释放 | NTR agent 高级配置填 `0` |
| 当前注册表 | `agents.json` 已有 `lingcat_agent_acp_bridge`，指向旧 `bridge.mjs` | 实施完成后把启动命令改指新入口 |

---

## 3. 总体架构

```
工具模式（不变）：
DSH Agent → ask_nexaudit_agent → src/tools.js ─┐
                                                ├→ src/client.js (streamChat) → 1024 SSE
Agent 对话模式（新增）：                        │
DSH → dsh-ntr → node <plugin>/acp.js            │
                  └→ src/acp-server.js ─────────┘
                     （ACP 帧 ⇄ SSE 帧映射）

配置源（一份）：
【设置】→【灵猫】 → profile cordis.patch.yml ─┬→ 插件 Host: resolveConfig（工具模式）
                                              └→ acp.js: 每轮读取（Agent 对话模式）
```

关键点：

1. **协议实现只有一份**：`src/sse.js` + `src/client.js` 负责 1024 SSE；`src/acp-server.js` 只做 ACP 协议翻译。
2. **进程只有 dsh-ntr 管**：插件 `apply()` 不启动、不守护任何子进程。
3. **配置只有一份**：都在【设置】→【灵猫】。bridge 每轮对话开始时重新读取 profile 补丁，用户保存后下一句话生效，不需要重启 bridge。
4. **两种模式互不影响**：工具永远注册；是否作为 NTR agent 被拉起与插件运行时无关，不需要模式开关。

---

## 4. 设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 是否新增 `mode` 配置 | ❌ 不加 | NTR 会话里根本没有 DSH 工具，工具和 ACP 入口天然独立；加开关只会多出状态和重启问题 |
| 是否新增进程管理器 | ❌ 不加 | dsh-ntr 是父进程，它负责 spawn/回收/空闲释放；插件再造一个只会产生孤儿进程 |
| bridge 代码位置 | 插件内 `src/acp-server.js` + 根目录可执行入口 `acp.js` | 随插件包分发，`package.json` 的 `files` 包含即可 |
| 是否引入 ACP SDK | ❌ 不引入 | 现有 bridge 已证明仅用 `node:readline` 即可；保持零依赖 |
| 是否改 `tools.js` / `schema.js` | ❌ 不改 | 现有 44 项测试与用户行为零破坏 |
| 是否自动写 `agents.json` | ❌ 不做 | 绕过 dsh-ntr 写它的状态文件会和其内存注册表/写入竞争，风险大于收益；由用户一次性配置启动命令 |
| 凭证共享方式 | bridge 每轮读 profile patch（合并 `DEFAULTS`） | 设置页保存即写 patch，无需同步副本，也没有"volatile 更新无回调"的时序问题 |

---

## 5. 文件改动清单

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `src/client.js` | 修改 | 抽出可逐帧回调的 `streamChat()`，`chatStream()` 基于它实现，行为不变 |
| `src/config.js` | 修改 | 新增 `parseProfilePatchRow()` / `loadFileConfig()` 等供 bridge 使用的配置读取函数；现有 `resolveConfig` / `assertReady` 不变 |
| `src/acp-server.js` | 新增 | ACP v1 服务端核心：会话表、请求分发、帧 → `session/update` 映射 |
| `acp.js` | 新增 | CLI 入口：把 `process.stdin/stdout/stderr` 接入 `acp-server.js`，监听关闭退出 |
| `package.json` | 修改 | `files` 增加 `"acp.js"`；可加 `"bin": { "nexaudit-acp": "./acp.js" }`（可选）；版本号递增 |
| `test/acp-server.test.mjs` | 新增 | ACP 协议集成测试（本地 mock SSE + ACP 客户端） |
| `test/config.test.mjs` 或并入现有 `settings.test.mjs` | 修改/新增 | profile patch 读取与配置优先级测试 |
| `README.md` / `docs/DETAIL.md` | 修改 | 补充 NTR 接入方式与配置说明 |
| `src/schema.js` / `src/tools.js` / `src/sse.js` | 不变 | — |
| `cordis.patch.yml` / `client/client.js` / `locale/*.json` | 不变 | — |
| `docs/参考/**` | 不变 | 参考材料保留 |

---

## 6. 实施步骤

### Step 1：在 `src/client.js` 抽出流式核心

新增底层函数，供工具模式和 ACP 模式共用：

```js
/**
 * 发起一次 SSE 请求并逐帧回调，流结束后返回与 chatStream 相同的 canonical value。
 * @param {ResolvedConfig} config
 * @param {{ message: string, conversationId?: string, systemPrompt?: string, model?: string, includeReasoning?: boolean }} input
 * @param {{ onFrame?: (frame: Record<string, unknown>) => void, signal?: AbortSignal }} [options]
 */
export async function streamChat(config, input, options = {}) { ... }
```

要点：

- 现有 `createAccumulator({ collectThinking })` 内部 `accept(raw)` 在 `JSON.parse` 成功后，先 `onFrame?.(frame)` 再走原有 switch；注意 `error` 帧仍然由累加器抛 `GatewayError`，即 `onFrame` 先被调用、随后抛错，bridge 统一在 catch 中把错误渲染为 `⚠️` 文本。
- 现有 `chatStream(config, input, callerSignal)` 变为 `streamChat(config, input, { signal: callerSignal })` 的薄包装，错误类型、超时/取消语义、返回 canonical value 保持完全一致，现有测试应原样通过。
- `toolCalls` 仍受 `TOOL_CALL_LIMIT` 限制，`onFrame` 回调不受此限制（ACP 工具卡由 ACP 服务端自己归并）。
- `text/event-stream` 请求头、`outputType: 'INCREMENTAL'`、错误封装逻辑全部留在 `client.js`，`buildPayload` 不改。

### Step 2：实现 `src/acp-server.js`

从 `docs/参考/dsh-1024-acp-bridge/bridge.mjs` 迁入 ACP 层，**删掉所有复制自 `client.js` / `sse.js` 的代码**，只保留：

1. **JSON-RPC 收发**：`send/respond/respondError/notify`，stdout 只写协议帧，诊断信息写 stderr（前缀 `[NexAudit][acp]`）。
2. **会话管理**：`Map<sessionId, { id, conversationId, abort, busy, toolSeq, tools }>`。
3. **请求分发**：
   - `initialize`：返回 `protocolVersion: 1`、`agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false } }`、`authMethods: []`、`agentInfo: { name: 'NexAudit (灵猫)', version: <pkg.version> }`。
     - 注意：`agentInfo.name` 会和现有 `agents.json` 中旧 bridge 显示名不同，属于预期变化；如需保持 "1024 Managed Agent" 也可沿用，实施时二选一并在文档写明。
   - `authenticate`、`session/set_mode`、`session/set_config_option`、`session/set_model`：回 `{}`。
   - `session/new`：分配 `lc-acp-${randomUUID()}`，**不校验凭证**；该 ID 同时作为首轮 1024 `conversationId`，之后由 1024 在 `meta`/`done` 返回的 ID 覆盖。
   - `session/prompt`：拼出文本块后调用 `runTurn()`。
   - `session/load`：`-32601` 不支持。
   - 未知方法：`-32601`。
4. **通知处理**：`session/cancel` → `session.abort.abort()`；`session/close` / `session/delete` → abort + 从会话表删除；未知通知忽略。
5. **`runTurn(session, text)`**：
   - 调用共享的配置加载器（见 Step 3）得到 `ResolvedConfig`；失败时不抛到进程外，直接 `agent_message_chunk` 输出 `⚠️ <原因>`，返回 `{ stopReason: 'end_turn' }`。
   - 创建 `AbortController`，与 `streamChat` 的 `timeoutMs` 超时组合。
   - 调用：

     ```js
     const result = await streamChat(
       { ...config, conversationId: '' }, // 不让工具的默认会话 ID 污染 ACP 会话
       { message: text, conversationId: session.conversationId },
       { signal: session.abort.signal, onFrame: (frame) => handleFrame(session, config, frame) },
     )
     ```

   - `handleFrame` 映射：
     - `meta` / `done`：记录 `meta.conversationId` 到 `session.conversationId`（下一轮带上）。
     - `delta`：`session/update` → `agent_message_chunk`，原样转发文本增量。
     - `thinking` / `reasoning`：仅当 `config.includeThinking || config.includeReasoning` 时转发为 `agent_thought_chunk`（与工具模式的开关语义一致）；否则丢弃。
     - `tool`：沿用旧 bridge 的归并算法（`extension.toolCallId` / `extension.id` / `toolName` 作为 key；首帧 `tool_call`，后续 `tool_call_update`；`done/completed/success/succeeded → completed`，`failed/error → failed`，`pending → pending`，其余 `in_progress`；`content` 转为 `[{ type: 'content', content: { type: 'text', text } }]`）。
     - `error` / `audit` / 未知帧：忽略（`error` 由 `streamChat` 抛 `GatewayError`）。
   - `catch`：
     - `session.abort.signal.aborted` → `{ stopReason: 'cancelled' }`（不再写错误文本）。
     - 其他错误（`GatewayError`：HTTP 非 2xx、error 帧、超时、网络失败）→ `agent_message_chunk` 输出 `⚠️ ${error.message}`，stderr 记录，返回 `{ stopReason: 'end_turn' }`。
   - 成功时把 `result.tokens` 映射为 ACP `usage`：`promptTokens → inputTokens`、`completionTokens → outputTokens`、`cachedTokens → cachedReadTokens`、`totalTokens → totalTokens`（仅当存在 token 统计时附带）。
   - `finally` 清理 `session.busy` / `session.abort`。
6. **配置错误/运行错误文案**：统一用中文提示，缺凭证时提示「请在 DSH 的【设置】→【灵猫】填写 apiKey、mis 并保存」，不要打印密钥。

`acp-server.js` 导出工厂以便测试：

```js
export function createAcpServer({ input, output, error, loadConfig, version })
// 返回 { start(), stop() }，start() 挂 readline 监听
```

### Step 3：配置共享（`src/config.js` 扩展）

#### 3.1 优先级

从高到低：

1. 环境变量 `A1024_*`（兼容旧 bridge / NTR agent 里手填 env 的用法）：
   `A1024_API_KEY`、`A1024_MIS`、`A1024_ENDPOINT`（完整地址）、`A1024_CHANNEL`、`A1024_TIMEOUT`、`A1024_THINKING`、`A1024_SYS_PROMPT`、`A1024_SETTINGS`。
2. `NEXAUDIT_SETTINGS` 环境变量指向的 JSON 文件（可选逃生口，结构与旧 `~/.1024/settings.json` 兼容，也接受插件字段名 `baseUrl`）。
3. DSH profile 补丁中 `id: NexAudit-CatPawStudio` 行的 `config`（经 `unwrapConfig` / `resolveConfig` 校验，缺省字段用 `DEFAULTS` 补齐）。
   - 默认路径：`~/.dsh/profiles/desktop/cordis.patch.yml`
   - 可用 `NEXAUDIT_PROFILE_PATCH` 覆盖（多 profile / 非 desktop 场景）
4. 旧版 `~/.1024/settings.json`（或 `A1024_SETTINGS`）：仅作为兼容兜底。

合并不是整块替换而是逐字段覆盖：高优先级里非空/已定义的字段覆盖低优先级，未定义字段沿用下一层，最终由 `resolveConfig` 统一校验。`endpoint` 与 `baseUrl` 换算规则：若来源给的是 `endpoint`（完整 SSE 地址）直接使用；若是 `baseUrl`，按 `new URL('/openapi-v3/react/chat/stream', baseUrl)` 拼接，和 `src/client.js` 的 `STREAM_PATH` 保持一致（可把 `STREAM_PATH` 导出复用）。

#### 3.2 读取 `cordis.patch.yml` 的定向解析

不引入 YAML 依赖，实现一个只识别目标条目的最小解析器 `parseProfilePatchRow(text, id = 'NexAudit-CatPawStudio')`：

- 按行扫描，定位顶层 `- id: NexAudit-CatPawStudio`（允许单/双引号包裹）。
- 找到同级缩进下的 `config:` 块，读取其下一层缩进的 `key: value`。
- 标量解析规则：去注释、去首尾空白、去成对单/双引号；`true` / `false` / `null` / 整数字面量按 YAML 基础类型转；`!!js` 开头或不认识的复杂值忽略该字段（不让整份配置失败）。
- 找不到条目或文件不存在返回 `undefined`，由调用方回退。
- 该解析器只针对本插件配置行，不承担通用 YAML 职责；在注释里明确写清楚。

伪代码：

```js
export function parseProfilePatchRow(text, id = 'NexAudit-CatPawStudio') {
  // 返回 Record<string, unknown> | undefined
}
```

#### 3.3 bridge 专用配置加载器

```js
/**
 * 供 ACP bridge 每轮调用；不抛给协议层，由调用方渲染为对话内提示。
 * @returns {Promise<{ config: ResolvedConfig, endpoint: string, systemPrompt: string }>}
 */
export async function loadBridgeConfig(env = process.env, options = {}) { ... }
```

- 组合上述四层来源，调用 `resolveConfig`，再检查 `apiKey` / `mis` 非空；缺失时抛带明确中文说明的错误。
- 与工具的 `assertReady` 共享缺失字段提示逻辑（可抽出 `missingCredentials(config)`）。
- 不读取/不使用插件配置里的 `conversationId`（工具模式的会话绑定不适用于 ACP 会话）。

#### 3.4 配置语义映射

| 插件配置字段 | ACP bridge 行为 |
| --- | --- |
| `baseUrl` | 拼接 `/openapi-v3/react/chat/stream` 作为请求地址 |
| `apiKey` | 请求头 `X-API-Key` |
| `mis` | 请求体 `mis` |
| `channelKey` | 非空时放入请求体 `channelKey` |
| `timeoutMs` | 单轮 `session/prompt` 的超时（沿用插件默认 300000） |
| `includeReasoning` | 请求体带 `includeReasoning: true`，且转发 `reasoning` 帧为思考 |
| `includeThinking` | 转发 `thinking` / `reasoning` 帧为 `agent_thought_chunk` |
| `conversationId` | 工具模式专用，bridge 忽略；每个 ACP 会话独立维护 1024 `conversationId` |
| （可选）`A1024_SYS_PROMPT` | 仅环境变量提供，作为请求体 `systemPrompt` 覆盖 |

### Step 4：新增 `acp.js` 入口

```js
#!/usr/bin/env node
import { createRequire } from 'node:module'
import { createAcpServer } from './src/acp-server.js'
import { loadBridgeConfig } from './src/config.js'

const pkg = createRequire(import.meta.url)('./package.json')
const server = createAcpServer({
  input: process.stdin,
  output: process.stdout,
  error: process.stderr,
  loadConfig: loadBridgeConfig,
  version: pkg.version,
})
server.start()
process.stdin.on('close', () => { server.stop(); process.exit(0) })
```

要求：

- 只写 `node:readline`、`node:crypto` 等内置模块。
- stdout 只输出协议帧（`JSON.stringify({ jsonrpc: '2.0', ... }) + '\n'`），任何日志只能走 stderr。
- 未捕获异常兜底写 stderr 并以非 0 退出，不要往 stdout 打日志。
- `package.json`：

  ```json
  {
    "files": ["index.js", "acp.js", "src", "client", "cordis.patch.yml", "locale/*.json", "docs", "icon.svg"]
  }
  ```

  可选加 `"bin": { "nexaudit-acp": "./acp.js" }`，并在文件头保留 shebang。

### Step 5：DSH NTR 配置与文档

NTR 设置里把现有「灵猫」agent（`lingcat_agent_acp_bridge`）的启动命令改为：

```text
node /Users/sun/mytools/code/nodejs/dsh-plugins/dsh-nexaudit/acp.js
```

若通过 profile 软链接入，也可以写：

```text
node ~/.dsh/profiles/desktop/node_modules/@local/NexAudit-CatPawStudio/acp.js
```

（Windows 下写 `C:\Users\<用户>\.dsh\profiles\desktop\node_modules\@local\NexAudit-CatPawStudio\acp.js` 的完整路径；路径带空格时按 dsh-ntr 的引号规则加引号。）

| 字段 | 值 |
| --- | --- |
| 显示名 | `灵猫`（沿用现有配置） |
| 启动命令 | 同上 |
| 工作目录 | 任选已存在目录（不生效于 1024 远端沙箱，但 dsh-ntr 要求存在） |
| 环境变量 | 留空（凭证走【灵猫】配置页；需要覆盖时才填 `A1024_*`） |
| 高级 → 空闲释放覆盖（毫秒） | `0`（上下文在 bridge 进程内存里，进程被回收会失忆） |
| 权限档 | 不要用 Auto（dsh-ntr 已知限制：Auto 档会对 ACP 工具卡自动审查并报红） |

接入后在【设置】→【灵猫】保存一次 `apiKey` / `mis`，NTR 新建会话选「灵猫」，发消息验证。

文档更新：`README.md` 增加「NTR 直连模式」一节，写清启动命令、`idleTimeoutMs: 0`、非 Auto 权限、思考开关由 `includeThinking` / `includeReasoning` 控制、上下文不持久化。`docs/参考/` 下的旧文档不修改。

---

## 7. ACP 协议映射表（迁移后保持一致）

| 1024 帧 | ACP 行为 |
| --- | --- |
| `meta` / `done` 的 `conversationId` | 不外发，存入会话内存，下一轮写入请求体 |
| `delta.content` | `agent_message_chunk`（text） |
| `thinking.content` / `reasoning.content` | `agent_thought_chunk`，受 `includeThinking` / `includeReasoning` 控制 |
| `tool` | 首帧 `tool_call`，后续 `tool_call_update`；`title = extension.toolName`；`status` 映射见 Step 2；`rawInput = extension.parameters`；`content` 转 content block |
| `done` 的 token 字段 | `session/prompt` 响应的 `usage` |
| `error` 帧 / 非 2xx / 网络错误 / 超时 | 对话内 `⚠️` 文本 + `stopReason: 'end_turn'`，同时写 stderr |
| `audit` / `[DONE]` / 未知帧 | 忽略（`[DONE]` 结束读取） |
| `session/cancel` | abort fetch → `stopReason: 'cancelled'` |
| 配置缺失 | 握手不受影响；`session/prompt` 输出 `⚠️` 配置提示并 `end_turn` |

---

## 8. 测试计划

沿用现有命令：`npm test`（`node --import ./test/schemastery-hook.mjs --test test/*.test.mjs`）。

### 8.1 单元 / 集成测试

| 测试 | 文件 | 验证 |
| --- | --- | --- |
| `streamChat` 逐帧回调 | `test/client.test.mjs` 增补 | 回调顺序与帧内容正确；`chatStream` 原有行为与错误语义完全不变 |
| profile patch 解析 | `test/config.test.mjs` 新增 | 正常条目、带引号/布尔/数字、其他条目不被误读、缺条目返回 `undefined`、`!!js` 字段被忽略 |
| 配置优先级 | `test/config.test.mjs` | env > NEXAUDIT_SETTINGS > patch > `~/.1024/settings.json`；逐字段覆盖；缺 apiKey/mis 报错文案正确 |
| ACP 握手无配置 | `test/acp-server.test.mjs` | `initialize` 成功，`protocolVersion: 1`，无配置也能 `session/new` |
| 流式文本 / 思考 / 工具卡 | 同上 | spawn `acp.js` + 本地 mock SSE，断言 `session/update` 序列与 `tool_call` 归并 |
| 多轮会话续接 | 同上 | 第二轮请求体携带第一轮 `done/meta` 返回的 `conversationId` |
| `session/cancel` | 同上 | 中止 HTTP 流，prompt 回 `cancelled` |
| HTTP 401 与 `error` 帧 | 同上 | 对话中出现 `⚠️` 文本，prompt 回 `end_turn`，进程不退出 |
| 配置缺失提示 | 同上 | 对话中出现设置页指引，进程不退出 |

测试驱动方式沿用旧 bridge 测试的 `loadSdk()` 查找逻辑（优先 `ACP_SDK_PATH`，其次 DSH profile 中的 `@agentclientprotocol/sdk`），找不到时 `t.skip`，不给插件引入依赖；也可以额外用纯 NDJSON 管道断言握手，保证无 SDK 环境下也能跑。

### 8.2 端到端手工验收

1. 重启 DSH → 【设置】→【灵猫】填写 apiKey / mis 保存。
2. NTR 设置里把「灵猫」启动命令改为 `node <repo>/acp.js`，点「测试」应显示 agent 名称与握手耗时。
3. 新建会话 → NTR 模式 → 选「灵猫」→ 发消息：流式文本、思考（如开启）、工具卡依次出现。
4. 工具调用回归：普通会话里让模型调用 `ask_nexaudit_agent`，行为与之前一致。
5. 改设置页的 `apiKey` / `includeThinking` 保存 → 同一 NTR 会话下一句话立即使用新值，不重启 DSH/bridge。
6. 点停止按钮 → 本轮以 `cancelled` 结束。
7. 用无效 Key → 对话内出现 `⚠️` 错误、进程不崩；设置页改回正确 Key 后下一轮恢复。
8. Windows 环境按同样步骤验证路径与引号。

---

## 9. 风险与限制

| # | 事项 | 影响 | 应对 |
| --- | --- | --- | --- |
| 1 | profile 路径因安装形态不同 | 读不到 patch 会走环境变量/旧 settings 兜底，可能拿不到设置页配置 | 默认 `~/.dsh/profiles/desktop/cordis.patch.yml`，提供 `NEXAUDIT_PROFILE_PATCH` 覆盖；实施时先在本机确认 DSH 是否有 profile 环境变量可用 |
| 2 | patch 含 `!!js` 表达式 | 定向解析器可能拿不到该字段 | 仅忽略复杂字段，其余字段照常生效；必要时用 env 覆盖 |
| 3 | 无 `session/load`，上下文在 bridge 进程内存 | 进程被回收/崩溃/DSH 重启后 1024 侧上下文丢失 | NTR agent 空闲释放填 `0`；文档提示新建会话重开 |
| 4 | ACP 思考显示默认关闭 | 用户体感与旧 bridge（默认转发 thinking）不同 | 在 `README.md` 和设置页描述里写明打开 `includeThinking` / `includeReasoning` 即可显示 |
| 5 | 工具卡归并仍是启发式 | 同名工具完成后再次出现会开新卡 | 沿用旧 bridge 行为，只影响观感 |
| 6 | Auto 权限档工具卡报红 | dsh-ntr 已知限制 | 文档要求使用非 Auto 权限档 |
| 7 | 轮次中修改设置不生效 | 本轮仍用旧值 | 与旧 bridge 一致：每轮开始读取，下一轮生效 |
| 8 | 旧 NTR agent 仍指向旧 `bridge.mjs` | 两处配置并存，用户困惑 | 文档给出迁移步骤；验证通过后再决定是否删除旧桥目录，本方案不自动改 `agents.json` |

---

## 10. 非目标

- 不修改 DSH、dsh-ntr、`@agentclientprotocol/sdk`。
- 不做运行模式开关、进程守护、自动重启或自动注册 NTR agent。
- 不新增 schema 字段，不改设置页 UI，不改工具参数/返回值。
- 不做多 1024 Agent 实例管理、不迁移到 credentials 加密存储。
- 不把 `docs/参考/` 打包内容纳入运行时。

---

## 11. 工作量与实施顺序

| 顺序 | 任务 | 预计 |
| --- | --- | --- |
| 1 | `src/client.js` 抽出 `streamChat`，跑通现有测试 | 0.5 小时 |
| 2 | `src/acp-server.js` + `acp.js` 迁移 | 2～3 小时 |
| 3 | `src/config.js` patch 解析与配置优先级 | 1～2 小时 |
| 4 | 测试（迁移旧 bridge 用例 + 配置测试） | 2 小时 |
| 5 | `package.json`、README / DETAIL 更新 | 0.5 小时 |
| 6 | 真实 DSH 端到端验收（含 Windows 复核） | 0.5～1 小时 |

合计约 **0.5～1 人日**。

---

## 12. 变更后目录结构

```
dsh-nexaudit/
├── index.js                    插件入口（不变）
├── acp.js                      [新增] ACP 可执行入口，dsh-ntr 的启动命令指向这里
├── package.json                [修改] files 增加 acp.js / 版本号
├── cordis.patch.yml            不变
├── README.md                   [修改] 增加 NTR 接入说明
├── client/client.js            不变
├── locale/{zh,en}.json         不变
├── docs/
│   ├── DETAIL.md               [修改] 补充 NTR 模式
│   ├── ACP-BRIDGE-INTEGRATION.md  本文档
│   └── 参考/                   不变
└── src/
    ├── acp-server.js           [新增] ACP 服务端
    ├── client.js               [修改] 抽出 streamChat
    ├── config.js               [修改] patch 解析与 bridge 配置加载
    ├── schema.js               不变
    ├── sse.js                  不变
    └── tools.js                不变
```
