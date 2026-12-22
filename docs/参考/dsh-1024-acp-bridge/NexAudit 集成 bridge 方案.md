# NexAudit 集成 bridge.mjs 方案

> 版本：v1.0 ｜ 日期：2026-12-22 ｜ 作者：Sun977

## 目标

让同一个 NexAudit 插件同时支持**两种交互模式**，用户按需切换：

| 模式 | 交互方式 | 使用场景 |
|------|---------|---------|
| **工具调用** | DSH Agent 调用 `ask_nexaudit_agent` 工具 | 传统用法，模型作为中间人 |
| **Agent 对话** | dsh-ntr + bridge → 1024 SSE | 完整对话体验，流式回复、思考过程、工具卡 |

---

## 一、现状分析

### 1.1 当前 NexAudit 插件架构

```
DSH Agent → ask_nexaudit_agent 工具 → NexAudit → 1024 SSE
                                         ↘ get_nexaudit_conversation 工具
```

- **插件入口**：`index.js` — 导出 `apply(ctx, rawConfig)`，注册工具
- **工具**：`src/tools.js` — 两个工具定义
  - `ask_nexaudit_agent`：发送消息到 1024 Agent，返回完整回答
  - `get_nexaudit_conversation`：查询当前会话 ID
- **配置**：`src/schema.js` + `src/config.js` — DSH 设置页 "灵猫"
- **客户端**：`src/client.js` — fetch + SSE 解析
- **配置字段**：`apiKey`、`mis`、`baseUrl`、`channelKey`、`timeoutMs`、`includeReasoning`、`includeThinking`、`conversationId`

### 1.2 当前 bridge.mjs 架构

```
DSH → dsh-ntr (ACP 客户端) → bridge.mjs (ACP 服务端) → 1024 SSE
```

- **协议**：ACP v1 over stdio（JSON-RPC 2.0 / NDJSON）
- **功能**：将 ACP 协议帧翻译为 1024 SSE 请求，将 1024 SSE 响应翻译为 ACP 更新帧
- **配置**：环境变量 `A1024_API_KEY`、`A1024_MIS`、`A1024_ENDPOINT` 等
- **文件路径**：`/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/bridge.mjs`

### 1.3 问题

| 问题 | 现状 | 需求 |
|------|------|------|
| 工具调用 | ✅ NexAudit 已实现 | 保留，不改动 |
| Agent 对话 | ❌ 需要独立的 bridge.mjs 子进程 | bridge 子进程由 NexAudit 管理 |
| 配置复用 | ❌ 两个插件各自管理配置 | 共用 NexAudit 的配置页 |
| 用户体验 | ❌ 两种模式需要两个独立插件 | 一个开关切换两种模式 |

---

## 二、整体架构设计

### 2.1 融合后架构

```
模式 1（工具调用）：
DSH Agent → ask_nexaudit_agent 工具 → NexAudit.chatStream() → 1024 SSE
                                  ↘ get_nexaudit_conversation 工具

模式 2（Agent 对话）：
DSH → dsh-ntr (ACP 客户端) → bridge.mjs (NexAudit 管理的子进程) → 1024 SSE

NexAudit 插件做的事：
├─ 注册工具（始终）
├─ 管理 bridge 子进程的生命周期（agent/auto 模式）
├─ 在 DSH 设置页新增 "运行模式" 配置
└─ 处理环境变量注入，用户无感知
```

### 2.2 两种模式互不冲突

两种模式各自维护独立的 1024 会话：

| 路径 | 会话 ID 来源 | 示例 |
|------|-------------|------|
| 工具调用 | DSH Session ID | `ask_nexaudit_agent` 默认用 `exec.agent.id` 作为 `conversationId` |
| Agent 对话 | bridge 子进程内存 | `session/new` → `s_` 前缀 UUID |

两个模式可以**同时存在**，各自聊各自的，互不干扰。

---

## 三、实施步骤

### Step 1：NexAudit Schema 新增 `mode` 配置

**文件**：`src/schema.js`

在 `Config` schema 末尾新增：

```js
mode: live(z.union(['tools', 'agent', 'auto'])
  .description('运行模式：tools=仅工具调用；agent=仅 Agent 对话（bridge 子进程）；auto=两种都启用（默认）')
  .default('auto'))
```

三种模式含义：

| 值 | 工具可用 | bridge 子进程 | 说明 |
|----|---------|--------------|------|
| `tools` | ✅ | ❌ 不启动 | 保持当前行为不变 |
| `agent` | ❌ | ✅ 启动 | 仅 Agent 对话，不注册工具 |
| `auto` | ✅ | ✅ 启动 | 默认，两种都有 |

### Step 2：NexAudit Config 更新

**文件**：`src/config.js`

在 `DEFAULTS` 对象新增：

```js
export const DEFAULTS = Object.freeze({
  // ... 现有字段
  mode: 'auto',
})
```

在 `resolveConfig()` 的布尔字段解析之后，新增 mode 解析：

```js
const mode = (() => {
  const value = obj.mode
  if (value === undefined || value === null) return DEFAULTS.mode
  if (typeof value !== 'string') {
    violations.push(`mode must be "tools" | "agent" | "auto", received ${JSON.stringify(value)}`)
    return DEFAULTS.mode
  }
  const normalized = value.trim().toLowerCase()
  if (normalized === 'tools' || normalized === 'agent' || normalized === 'auto') return normalized
  violations.push(`mode must be "tools" | "agent" | "auto", received ${JSON.stringify(value)}`)
  return DEFAULTS.mode
})()
```

在返回值中添加 `mode`：

```js
return { ..., mode }
```

### Step 3：新增 BridgeManager 模块

**新增文件**：`src/bridge-manager.js`

负责启动、停止、监控 bridge.mjs 子进程。

#### 核心职责

1. **启动子进程**：`spawn(bridge.mjs, { env: { ... } })`
2. **注入环境变量**：从 NexAudit 配置读 apiKey/mis/endpoint，注入 bridge 子进程
3. **返回 streams**：给 dsh-ntr 连接的 `stdin` / `stdout`（可选，见 Step 5）
4. **监听退出**：`child.on('exit', ...)` 处理崩溃重启
5. **优雅关闭**：`child.kill('SIGTERM')` 等待窗口期后 `kill('SIGKILL')`
6. **健康检查**：可选，定期 ping bridge 的 stdio

#### 接口设计

```js
// 创建管理器
const bridgeManager = createBridgeManager({
  bridgePath: '/path/to/bridge.mjs',
  config: { apiKey, mis, endpoint, timeoutMs, ... },
  logger: ctx.logger,
})

// 启动
await bridgeManager.start()

// 停止
await bridgeManager.stop()

// 更新配置（用户改了设置页）
await bridgeManager.updateConfig({ apiKey: 'rmk_new', ... })

// 获取状态
bridgeManager.getStatus() // { running: boolean, pid: number | null, error: string | null }

// 获取子进程 streams（给外部连接用）
bridgeManager.getStreams() // { stdin: Writable, stdout: Readable }
```

#### 实现要点

```js
import { spawn } from 'node:child_process'
import path from 'path'

let childProcess = null

export function createBridgeManager(options) {
  const { bridgePath, config, logger } = options
  
  async function start() {
    if (childProcess) return // 已启动，幂等
    
    const env = {
      ...process.env,
      A1024_API_KEY: config.apiKey,
      A1024_MIS: config.mis,
      A1024_ENDPOINT: config.endpoint,
    }
    
    childProcess = spawn(process.execPath, [bridgePath], {
      stdio: ['pipe', 'pipe', 'pipe'], // stdin/stdout/stderr
      env,
      shell: false,
    })
    
    // 日志
    childProcess.stderr.on('data', (chunk) => {
      logger?.info(`[bridge] ${chunk.toString().trim()}`)
    })
    
    // 崩溃处理
    childProcess.on('exit', (code, signal) => {
      logger?.warn(`[bridge] exited code=${code} signal=${signal}`)
      childProcess = null
      // 可选：5 秒后自动重启
      setTimeout(() => {
        if (!childProcess) start()
      }, 5000)
    })
  }
  
  async function stop() {
    if (!childProcess) return
    childProcess.kill('SIGTERM')
    // 等待 3 秒，不够则 SIGKILL
    setTimeout(() => {
      if (childProcess) childProcess.kill('SIGKILL')
    }, 3000).unref()
    childProcess = null
  }
  
  return { start, stop, getStatus: () => ({ running: !!childProcess, pid: childProcess?.pid }) }
}
```

### Step 4：修改 `index.js` 的 `apply()`

**文件**：`index.js`

```js
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const readConfig = () => resolveConfig(rawConfig)
  
  // ---- 工具注册（tools 和 auto 模式） ----
  if (config.mode === 'tools' || config.mode === 'auto') {
    const definitions = createTools(readConfig)
    for (const definition of definitions) {
      ctx.tools.register(definition)
    }
    const names = definitions.map(d => d.name).join(', ')
    if (config.apiKey === '' || config.mis === '') {
      ctx.logger?.warn(`[NexAudit] 已注册 ${names}，但 apiKey/mis 为空。请在【设置】→【灵猫】填写。`)
    }
  }
  
  // ---- Bridge 子进程管理（agent 和 auto 模式） ----
  let bridgeManager = null
  
  if (config.mode === 'agent' || config.mode === 'auto') {
    // bridge.mjs 路径：优先用绝对路径，其次从插件目录相对路径找
    const bridgePath = options?.bridgePath || path.join(__dirname, '..', 'bridge.mjs')
    
    bridgeManager = createBridgeManager({
      bridgePath,
      config,
      logger: ctx.logger,
    })
    
    bridgeManager.start().catch(err => {
      ctx.logger?.error(`[NexAudit] 启动 bridge 失败: ${err.message}`)
    })
    
    // 暴露给外部（可选）
    ctx.onCleanup?.(() => bridgeManager?.stop())
  }
}
```

### Step 5：和 dsh-ntr 配合方式

#### 方案 A：桥接路径用户在 DSH 设置（推荐，改动最小）

NexAudit 只管"自动启动 + 注入配置"，dsh-ntr 在 DSH 设置页手动填 bridge 路径。

```
DSH 设置 → NTR → Agent 列表 → 新建
├─ 显示名: "1024 Agent"
├─ 启动命令: node /path/to/bridge.mjs
├─ 环境变量: 留空（NexAudit 已经注入了）
└─ 高级 → 空闲释放覆盖: 0
```

NexAudit 的附加价值：
- ✅ 自动启动 bridge 子进程（用户不需要手动启动）
- ✅ 自动注入 apiKey/mis（用户不需要设环境变量）
- ✅ 日志统一管理（bridge 的 stderr 显示在 DSH 日志中）
- ✅ 进程崩溃自动重启
- ✅ 配置变更后自动重启 bridge（带新配置）

#### 方案 B：通过 Cordis API 共享 streams（深度集成，改动大）

NexAudit 导出 bridge 的 stdio streams，dsh-ntr 通过 Cordis 获取后直接连接。

需要：
1. NexAudit 在 `apply()` 中注册一个 Cordis API row：
   ```js
   ctx.cordis?.register('getBridgeStreams', () => bridgeManager.getStreams())
   ```
2. dsh-ntr 通过 `inspect` 调用这个 API
3. dsh-ntr 拿到 streams 后直接当 stdio 用

这个方案用户体验最好（NexAudit 启动后 dsh-ntr 自动连上，用户不需要填路径），但需要 dsh-ntr 改造，短期内不推荐。

---

## 四、配置文件结构

### 4.1 最终 schema 字段

| 字段 | 类型 | 默认 | 必填 | 说明 |
|------|------|------|------|------|
| `baseUrl` | string | `https://1024.sankuai.com` | 否 | 1024 地址 |
| `apiKey` | string (secret) | — | 是 | `rmk_` 开头的 Key |
| `mis` | string | `''` | 是 | 员工 MIS |
| `channelKey` | `''` \| `openapi` \| `dx` | `openapi` | 否 | 渠道标识 |
| `timeoutMs` | number | `300000` | 否 | 单次 SSE 超时 |
| `includeReasoning` | boolean | `false` | 否 | 是否返回 reasoning |
| `includeThinking` | boolean | `false` | 否 | 是否返回 thinking |
| `conversationId` | string | `''` | 否 | 默认会话 ID |
| **`mode`** | `'tools'` \| `'agent'` \| `'auto'` | `'auto'` | 否 | 运行模式 |

### 4.2 bridge.mjs 环境变量（由 NexAudit 注入）

| 变量 | 来源 | 说明 |
|------|------|------|
| `A1024_API_KEY` | `config.apiKey` | 1024 API Key |
| `A1024_MIS` | `config.mis` | 员工 MIS |
| `A1024_ENDPOINT` | `config.baseUrl` | 1024 端点 |
| `A1024_CHANNEL` | `config.channelKey` | 渠道 |
| `A1024_TIMEOUT` | `config.timeoutMs` | 超时 |
| `A1024_THINKING` | — | 不注入，保持 bridge 默认 |
| `A1024_SYS_PROMPT` | — | 可选注入 `config.systemPrompt` |

---

## 五、两种模式的实际使用对比

### 5.1 工具调用模式（保持不变）

```
用户 → DSH 对话
       ↓
DSH Agent 决定调用 ask_nexaudit_agent({ message: "帮我查个订单" })
       ↓
NexAudit → 发 POST 到 1024 SSE → 收完整回答 → 返回给 DSH Agent
       ↓
DSH Agent 把 1024 的回答展示给用户
```

特点：
- 1024 是"后端"，DSH Agent 是"中间人"
- DSH 的工具/系统提示对 1024 不可见
- 1024 的工具/沙箱对 DSH 不可见
- 适合让 DSH 的模型"调用"1024 的能力

### 5.2 Agent 对话模式（新增）

```
用户 → DSH 新建会话 → NTR 模式 → 选 "1024 Agent"
       ↓
DSH → dsh-ntr → bridge.mjs → 1024 SSE
       ↓
回复、思考过程、工具卡直接出现在 DSH 主聊天区
```

特点：
- 1024 是"主对话方"，DSH 是"显示层"
- 1024 的工具/沙箱/技能直接可用
- 1024 的回复是原始的，不经 DSH 模型加工
- 适合让 1024 的能力直接呈现给用户

### 5.3 对比表

| 维度 | 工具调用 | Agent 对话 |
|------|---------|-----------|
| 对话主体 | DSH Agent | 1024 Agent |
| 回复形式 | DSH Agent 转述 | 1024 原始回复 |
| 思考过程 | ❌ | ✅ |
| 工具卡 | ❌ | ✅ |
| 流式输出 | ❌（一次性返回） | ✅（SSE 流） |
| 会话管理 | DSH 的 conversationId | bridge 内存中 |
| 本地文件 | ❌（远端沙箱） | ❌（远端沙箱）|
| 适用场景 | DSH 模型作为中间人 | 1024 能力直接呈现 |

---

## 六、新增文件清单

| 文件 | 作用 |
|------|------|
| `src/bridge-manager.js` | Bridge 子进程管理器 |
| `bridge.mjs`（可选） | 桥接脚本，已存在，放在插件目录内或用户指定路径 |

## 七、修改文件清单

| 文件 | 改动 |
|------|------|
| `src/schema.js` | 新增 `mode` 字段 |
| `src/config.js` | `DEFAULTS` 加 `mode`，`resolveConfig()` 解析 mode |
| `index.js` | `apply()` 中根据 mode 条件注册工具/启动 bridge |
| `README.md` | 更新文档，说明两种模式 |

## 八、不变的部分

| 部分 | 说明 |
|------|------|
| `src/tools.js` | 两个工具定义完全不变 |
| `src/client.js` | `chatStream()` 不变 |
| `src/sse.js` | SSE 解析器不变 |
| `cordis.patch.yml` | 补丁不变（mode 默认值在 schema 中） |
| `client/client.js` | 客户端页面不变 |
| `locale/*.json` | 多语言不变 |
| `test/` | 现有测试不变 |

## 九、注意事项

### 9.1 bridge.mjs 路径策略

| 策略 | 优点 | 缺点 |
|------|------|------|
| 从 `__dirname` 相对路径找 | 一键安装即用 | 需要把 bridge.mjs 放进插件目录 |
| 用户通过 DSH 设置页填路径 | 灵活，bridge 独立管理 | 用户需要知道路径 |
| 环境变量 `NEXAUDIT_BRIDGE_PATH` 指定 | 适合 CI/容器 | 需要额外配置 |

**推荐**：默认从 `__dirname` 相对路径找（`../bridge.mjs`），允许用户通过 `NEXAUDIT_BRIDGE_PATH` 环境变量覆盖。

### 9.2 子进程路径中的 node

bridge.mjs 需要 Node 执行。在 DSH 的 Electron 环境里，`process.execPath` 指向的是 Electron（不是 node），所以必须显式指定 `node` 的路径。

```js
// 正确做法
const nodePath = process.env.CATDESK_NODE_BIN || process.execPath
// 或者
const nodePath = require('path').join(__dirname, 'node_modules', '.bin', 'node')

childProcess = spawn(nodePath, [bridgePath], { stdio: ['pipe', 'pipe', 'pipe'] })
```

### 9.3 崩溃重启策略

| 策略 | 说明 | 推荐 |
|------|------|------|
| 不重启 | 崩溃后 bridge 挂掉，用户需要手动重启 | ❌ 体验差 |
| 立即重启 | 崩溃后立刻重启，可能陷入重启循环 | ❌ 可能 OOM |
| 指数退避重启 | 5s → 10s → 20s → 最大 60s | ✅ 推荐 |
| 限制最大重启次数 | 连续崩溃超过 3 次停止，需要用户干预 | ✅ 配合指数退避 |

### 9.4 配置变更后的处理

用户在 DSH 设置页修改了 apiKey/mis 等配置：

| 配置项 | bridge 是否需要重启 | 处理方式 |
|--------|-------------------|----------|
| `apiKey` / `mis` | ✅ 需要 | NexAudit 先 stop 再 start，注入新配置 |
| `baseUrl` | ✅ 需要 | 同上 |
| `timeoutMs` | ❌ 不需要 | bridge 每轮对话都读环境变量 |
| `mode` | ✅ 需要 | 切换模式时 stop 旧 + start 新 |
| `channelKey` | ✅ 需要 | 同上 |

### 9.5 多用户场景

DSH 的 Cordis 插件是 per-profile 的，所以每个 profile 的 NexAudit 实例独立。不存在多用户共享一个 bridge 的问题。

---

## 十、开发优先级

| 优先级 | 任务 | 预计工作量 |
|--------|------|-----------|
| P0 | `src/bridge-manager.js` 基础实现（启动/停止/崩溃处理） | 1 天 |
| P0 | `src/schema.js` + `src/config.js` 新增 `mode` 字段 | 0.5 天 |
| P0 | `index.js` 中条件注册工具/启动 bridge | 0.5 天 |
| P1 | 配置变更自动重启 bridge | 0.5 天 |
| P1 | 日志集成（bridge stderr → DSH 日志） | 0.5 天 |
| P1 | `README.md` 更新 | 0.5 天 |
| P2 | bridge.mjs 放进插件目录（或路径管理） | 0.5 天 |
| P2 | 测试用例 | 1 天 |

---

## 十一、测试计划

### 11.1 单元测试

| 测试 | 方式 | 验证 |
|------|------|------|
| `mode=tools` 时不注册 bridge | 集成测试 | 工具注册成功，无 bridge 子进程 |
| `mode=agent` 时不注册工具 | 集成测试 | 工具列表无 `ask_nexaudit_agent`，bridge 已启动 |
| `mode=auto` 时两种都有 | 集成测试 | 工具注册成功 + bridge 子进程运行中 |
| bridge 子进程启动失败 | 模拟 bridge.mjs 不存在 | 错误日志记录，插件不崩 |
| bridge 子进程崩溃后重启 | 杀死子进程 | 5 秒后自动重启 |
| 配置变更自动重启 | 修改 apiKey 后 save | 旧进程停止，新进程启动 |

### 11.2 端到端测试

| 测试 | 步骤 | 预期 |
|------|------|------|
| 工具调用（mode=auto） | DSH Agent 调用 `ask_nexaudit_agent` | 正常返回 1024 回答 |
| Agent 对话（mode=auto） | NTR 模式选 "1024 Agent"，发消息 | 流式回复出现在主聊天区 |
| 模式切换 | mode 从 `tools` 改为 `agent` | 工具不再可用，bridge 启动 |
| bridge 崩溃恢复 | 手动 kill bridge 子进程 | 自动重启，对话不中断 |

---

## 十二、未来扩展

| 方向 | 说明 |
|------|------|
| **多 Agent 注册** | 一个 NexAudit 实例管理多个 bridge 子进程（对应多个 1024 Agent） |
| **工具本地化** | bridge 拦截工具调用，在本地执行（`fs.readFileSync` 等） |
| **凭证加密** | apiKey 使用 DSH 的 credentials 机制加密存储 |
| **协议升级** | bridge 支持其他 1024 协议版本 |
| **发布到 dsh-market** | 做成正式插件，社区分发 |

---

## 附录 A：关键文件路径

| 文件 | 路径 |
|------|------|
| NexAudit 插件根目录 | `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin/` |
| NexAudit index.js | `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin/index.js` |
| NexAudit schema | `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin/src/schema.js` |
| NexAudit config | `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin/src/config.js` |
| NexAudit tools | `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin/src/tools.js` |
| NexAudit client | `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin/src/client.js` |
| bridge.mjs | `/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/bridge.mjs` |
| dsh-ntr | `~/.dsh/profiles/desktop/node_modules/dsh-ntr/` |

## 附录 B：现有 NexAudit 插件目录结构

```
dsh-nexaudit-plugin/
├── index.js              插件入口
├── package.json
├── cordis.patch.yml      Cordis 补丁
├── icon.png
├── README.md
├── locale/               多语言
│   ├── zh.json
│   └── en.json
├── docs/                 详情页文档
├── client/               客户端页面
│   └── client.js
└── src/
    ├── schema.js         Config schema
    ├── config.js         配置解析
    ├── sse.js            SSE 解析器
    ├── client.js         1024 SSE 客户端
    └── tools.js          工具定义
```

## 附录 C：新增文件（bridge-manager.js）目录结构

```
dsh-nexaudit-plugin/
├── ...
├── bridge.mjs            [可选] 桥接脚本放入插件目录
└── src/
    ├── bridge-manager.js  [新增] Bridge 子进程管理器
    ├── schema.js
    ├── config.js
    ├── sse.js
    ├── client.js
    └── tools.js
```
