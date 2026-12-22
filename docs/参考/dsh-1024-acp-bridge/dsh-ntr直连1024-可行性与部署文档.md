# DSH 直连 1024 Agent：可行性分析与部署文档

> 路线：**自写一个本地 stdio ACP 桥接（`dsh-1024-acp-bridge`） + 已安装的 dsh-ntr**
> 目标：在 DSH 里与 1024 上的 Agent 直接对话，不经过 DSH 自己的 agent 预设转发
> 约束：1024 只开放 HTTP SSE 接口；不修改 DSH / dsh-ntr 任何代码
> 日期：2026-12-22 ｜ 状态：桥接已实现，本地集成测试 6/6 通过，真实 1024 接口端到端验证通过

---

## 1. 结论

**可行，且是当前约束下唯一能实现“直接对话”体验的路线。**

- DSH 侧的缺口是“ACP 客户端”，而本机 desktop profile 已装好 **dsh-ntr 0.8.3** 并在 `dsh.profile.bundles` 里激活。dsh-ntr 不关心对面是谁，只要是一个说 ACP 的本地 stdio 进程就能当底座。
- 1024 侧只有 HTTP SSE（`POST /openapi-v3/react/chat/stream`），但 ACP 的会话逻辑全部可以在本地完成：**桥接进程 = ACP 服务端 + 1024 SSE 客户端**，对外表现为“一个本地的 1024 Agent”。
- 桥接只用 Node 内置模块实现（`bridge.mjs`，单文件约 530 行），不依赖内部 beta 包，不需要 1024 平台开放任何新能力。

```
DSH 界面（NTR 模式会话）
   │  ACP over stdio（JSON-RPC 2.0 / NDJSON）
   ▼
dsh-ntr 0.8.3（ACP 客户端）
   │
   ▼
bridge.mjs（本地子进程：ACP 服务端 ⇄ 1024 SSE 客户端）
   │  HTTPS POST /openapi-v3/react/chat/stream（X-API-Key）
   ▼
1024 Gateway → 1024 上的 Agent（模型 + Skills + 远端沙箱）
```

---

## 2. 可行性依据

### 2.1 dsh-ntr 侧（读 `~/.dsh/profiles/desktop/node_modules/dsh-ntr` 0.8.5 源码逐条核对）

| 检查项 | 实际行为 | 对桥接的要求 |
| --- | --- | --- |
| `initialize` | 发 `protocolVersion: 1`、`clientCapabilities.fs/terminal/elicitation/session`、`clientInfo` | 返回 `protocolVersion: 1` + `agentCapabilities` + `agentInfo`；`authMethods: []` 即不出现登录入口 |
| 设置页「测试」 | `testAgent()` 只拉起子进程做 `initialize`，不建会话、不校验凭证 | 握手必须永远成功（桥接做到了：无配置文件也可握手） |
| 模型探测（保存后） | 后台 `probeAgentModels` → `session/new` 读 `configOptions`，空结果被容忍 | `session/new` 返回 `{ sessionId }` 即可，可不报 `configOptions`/`modes` |
| `session/new` | 发 `{ cwd, mcpServers }`，只读回 `sessionId`、可选 `modes`/`configOptions` | 忽略 `mcpServers`（1024 侧不吃 DSH 的 MCP），分配会话 ID |
| `session/prompt` | 发 `{ sessionId, prompt: [{type:'text',text}] }`，等响应 `{ stopReason, usage? }` | 把 1024 流消费完再回包，流中帧以 `session/update` 通知推送 |
| `session/cancel` | 通知（无 id）；等一个宽限期后强制收尾 | 收到后 abort HTTP 请求，prompt 回 `stopReason: 'cancelled'` |
| `session/load` | 仅当 `initialize.agentCapabilities.loadSession === true` 才调用，否则直接报“不支持恢复” | 声明 `loadSession: false`，实现上不提供 |
| 更新渲染 | `agent_message_chunk` / `agent_thought_chunk` / `tool_call` / `tool_call_update` 等按 `sessionUpdate` 分发；工具卡有 `toolCallId` 关联 | 文本、思考用 `content: {type:'text', text}`；工具卡首帧 `tool_call`，后续 `tool_call_update` |
| 进程拉起 | `spawn(program, args, { shell:false })`，程序按宿主 PATH + 固定目录解析 | 启动命令写 `node` 的**绝对路径**最稳（桌面 App 的 PATH 可能不含 CatDesk 运行时） |
| 进程驻留 | 每 agent 的 `idleTimeoutMs` 覆盖 > 设置页「进程管理」滑动条 > 部署默认值；`0` = 永不释放 | 在 agent「高级」里把「空闲释放覆盖（毫秒）」填 `0` |

### 2.2 桥接侧验证记录（2026-12-22）

| 验证 | 方式 | 结果 |
| --- | --- | --- |
| ACP 协议合规 | 用 dsh-ntr 同一版本的 `@agentclientprotocol/sdk` 1.9.0 作为客户端，起本地 mock SSE 服务跑集成测试 | **6/6 通过**：握手；文本/思考/工具卡流式映射；第二轮携带 `conversationId`；`session/cancel` → `cancelled`；HTTP 401 与 `error` 帧；配置缺失提示 |
| 真实 1024 接口连通 | 用无效 `rmk_invalid` 对 `https://1024.sankuai.com/openapi-v3/react/chat/stream` 发一轮对话 | 返回 `HTTP 401：无效或已禁用的 API Key`，被包装成对话内 `⚠️` 文本，`stopReason: end_turn`，进程不崩 |
| 真实成功链路 | 用本机 DSH profile 中已有的 `rmk_` Key 对 `https://1024.sankuai.com` 发一轮对话 | **已通过**：收到 `delta` 文本「收到」，`done` 返回 usage（input 30939 / output 36 / total 30975），`stopReason: end_turn` |

### 2.3 为什么不用 `@bfe/managed-agents-assistant-acp`

它本质上是同一条思路的官方预制版：本地 stdio ACP 服务端，`ChatConfig { endpoint, apiKey, mis, protocol: 'sse' }` 走 HTTP SSE。区别与取舍：

| | 官方 beta 适配器 | 自写 `bridge.mjs` |
| --- | --- | --- |
| 可用性 | 内部 npm beta（`0.2.1-beta.12`），需装全局 | 工作区已有单文件，零依赖 |
| 依赖 | 拉 4 个 `@bfe/*` 包 + ACP SDK 0.22 | 仅 Node 内置模块 |
| 附加行为 | 默认启动本机 vmAgent(9682) 与 CDP | 无任何本地反向通道 |
| 可控性 | 黑盒；thinking 是否转发、错误展示方式不可调 | 全透明，按 DSH 习惯输出 |

如果团队允许使用内部 beta 包，两者都能接入 dsh-ntr；自写版没有额外安装和默认端口监听的负担。

---

## 3. 与其它方案对比

| 方案 | 是否“直接对话” | 是否改代码 | 结论 |
| --- | --- | --- | --- |
| **本方案：桥接 + dsh-ntr** | 是（Agent 回复、思考、工具卡都在主聊天区） | 只新增一个独立脚本，DSH/dsh-ntr 零改动 | ✅ 推荐 |
| dsh-ntr + 官方 beta 适配器 | 是 | 否 | 可作备选，见 §2.3 |
| 现有 `dsh-1024-gateway` 插件 | 否（工具转发，DSH 模型做主） | — | 保留，适合让 DSH 自己的模型“调用”1024 |
| 配置 OpenAI 兼容模型 | 否（DSH 仍跑自己的 agent 预设，且 1024 SSE 不是 OpenAI 格式） | 否 | ❌ |
| 1024 官方 TUI（`@bfe/managed-agents-cli` 的 `agents`） | 是，但不在 DSH 里 | 否 | 仅作对照/应急 |

---

## 4. 部署步骤

> 本机现状：desktop profile 已装 dsh-ntr 0.8.5，无需再装插件；`~/.1024/settings.json` 尚不存在（本机 profile 的 1024 配置里已有一枚 `rmk_` Key，可抄到该文件，注意不要提交到仓库）。
> 下文命令需要在 DSH 之外的本机终端执行。

### Step 1｜准备凭证文件

适配器只读这一个文件，不读环境变量；每轮对话开始前都会重新读取，改完不用重启 DSH。

```bash
mkdir -p ~/.1024
cat > ~/.1024/settings.json <<'EOF'
{
  "apiKey": "rmk_在这里填入你的Key",
  "endpoint": "https://1024.sankuai.com/openapi-v3/react/chat/stream",
  "mis": "你的mis"
}
EOF
chmod 600 ~/.1024/settings.json
```

可选字段：`systemPrompt`（覆盖 1024 侧系统提示词）、`channelKey`（`openapi` / `dx` / 不填）、`timeoutMs`（默认 `600000`）、`forwardThinking`（默认 `true`）。`endpoint` 也可以直接写 `https://1024.sankuai.com`，桥接会补全路径；线下联调环境换成对应域名。

### Step 2｜确认桥接脚本与 Node 路径

脚本已在工作区：`/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/bridge.mjs`（`package.json`、`test/`、`README.md` 同目录）。

```bash
which node
# 本机当前输出：/Users/sun/.catdesk/runtimes/node/versions/24.18.0/bin/node
```

建议把桥接目录挪到一个不依赖工作区的稳定位置（可选，原地也能用）：

```bash
mkdir -p ~/.dsh/bridges
cp -R /Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge ~/.dsh/bridges/1024-acp-bridge
```

### Step 3｜命令行冒烟（不依赖 DSH，30 秒）

```bash
(printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}'; sleep 2) \
  | /Users/sun/.catdesk/runtimes/node/versions/24.18.0/bin/node /Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/bridge.mjs
```

预期输出一行 JSON，含 `"agentInfo":{"name":"1024 Managed Agent","version":"1.0.0"}`。这一步只看握手（不校验凭证）。

要连凭证和网络一起验，可以在 DSH 装好后再发第一句话，或参考 `test/` 的写法跑本地 mock：

```bash
cd /Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge && node --test test/*.test.mjs
```

### Step 4｜在 DSH 里新建自定义 Agent

重启/刷新 DSH → **设置 → NTR → Agent 列表 → 「从零新建自定义 Agent」**，按下表填写：

| 字段 | 值 |
| --- | --- |
| 显示名（title） | `1024 Agent`（或目标 Agent 名） |
| 启动命令（command） | `/Users/sun/.catdesk/runtimes/node/versions/24.18.0/bin/node /Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/bridge.mjs` |
| 工作目录（cwd） | 任选一个存在的目录；只影响桥接进程 cwd，不影响 1024 远端沙箱 |
| 环境变量 | 留空（凭证在 `~/.1024/settings.json`；也可用 `A1024_SETTINGS` 指别的文件） |
| npm 包名 | 留空 |
| 模型列表 | 留空（桥接不上报模型） |
| 高级 → 空闲释放覆盖（毫秒） | **`0`**（永不释放，见风险 2） |

输入框下方会显示解析出的「程序 / 参数」，确认无误后点 **「测试」**：应显示 `1024 Managed Agent` 与握手耗时。保存。

> 「测试」只验证握手；凭证错误、网络不通要到第一轮对话时以 `⚠️` 文本出现。

### Step 5｜开始对话

1. **新建会话** → 模式选择里选 **「NTR 模式」**。
2. 输入框行尾的 NTR 底座里选 `1024 Agent`。
3. 直接发消息。回复、思考过程（`thinking` 帧）和 1024 的工具卡按顺序出现在主聊天区；工具完整输出与原始流在对话头部的 **NTR** 标签页。
4. 停止按钮 → `session/cancel` → HTTP 流被中止 → 本轮以 `cancelled` 结束。
5. 一个会话锁定一个 Agent；换 Agent 请新建会话。**不要用 DSH 的 Auto 权限档**（见风险 4）。

### Step 6｜回滚 / 卸载

DSH 设置 → NTR → 删除 `1024 Agent`；需要的话再删 `~/.1024/settings.json` 与桥接目录。dsh-ntr 插件保留不影响普通会话。

---

## 5. 风险、限制与规避

| # | 事项 | 现状 / 影响 | 规避 |
| --- | --- | --- | --- |
| 1 | 真实链路的复杂帧未实测 | 简单的 `meta/delta/done` 文本链路已对真实接口跑通（2026-12-22）；`thinking/tool` 帧的真实行为仍只有 mock 与 gateway 既有实现作依据 | 首次遇到工具/思考场景时看 `⚠️` 文案与 DSH 日志里 `[1024-acp-bridge]` 开头的 stderr |
| 2 | 无 `session/load`，上下文在桥接进程内存里 | 子进程被回收、崩溃、DSH 重启、手动重启会话 → 1024 侧上下文丢失，需要新建会话 | 每 agent「空闲释放覆盖」填 `0`；「进程管理」滑动条只是兜底（每 agent 覆盖优先）；对话进行中不要重启 DSH |
| 3 | 不经过 DSH agent 预设 | 1024 侧看不到 DSH 的工具/系统提示/工作区；`session/new` 里的 `mcpServers` 被忽略；DSH 的 cwd 无实际作用 | 这是需求本身；1024 Agent 的工具、Skills、沙箱仍由 1024 侧提供 |
| 4 | DSH Auto 权限档 | dsh-ntr 已知限制：Auto 档会对每张 ACP 工具卡做自动审查，NTR 下永远得不出结论，卡片报红（工具实际已执行） | 用非 Auto 权限档；桥接从不向 DSH 发权限请求，审批都在 1024 侧完成 |
| 5 | 模型 / 思考 / 权限模式芯片为空 | 桥接不报 `modes`、`configOptions`；1024 侧的真实模型与权限由 1024 Agent 自己控制 | 正常现象，不影响对话 |
| 6 | `thinking` 帧按“增量”转发 | 与 `dsh-1024-gateway` 一致；若真实流其实是快照会重复显示 | `~/.1024/settings.json` 设 `"forwardThinking": false` 关闭 |
| 7 | 工具卡映射是启发式 | 1024 `tool` 帧无稳定调用 ID，桥接按 `extension.toolCallId/id` 或 `toolName` 归并；同名工具完成后再次出现会开新卡 | 只影响卡片归并观感，不影响 1024 侧执行 |
| 8 | 单轮超时 | 默认 600s；dsh-ntr 自身还有无输出看门狗：无活跃工具 10 分钟、有工具在跑 30 分钟（有任意 update 就续期） | 长任务调大 `timeoutMs` |
| 9 | 凭证位置 | `~/.1024/settings.json` 明文保存 Key，不进 DSH 配置页 | `chmod 600`；不要把该文件放进仓库 |
| 10 | 1024 协议演进 | 帧字段变化会导致桥接需要小改 | 桥接未知帧全部忽略，只有 `meta/delta/thinking/reasoning/tool/done/error` 参与逻辑 |

---

## 6. 排障速查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 「测试」报 `spawn ... ENOENT` | 启动命令里 `node` 没被解析到 | 把命令第一段换成 `which node` 的绝对路径 |
| 「测试」通过，第一轮回复 `⚠️ 配置未完成：读不到 …/settings.json` | 文件不存在或路径不对 | 按 Step 1 建文件；或用 `A1024_SETTINGS` 指定路径 |
| `⚠️ 1024 调用失败：HTTP 401：无效或已禁用的 API Key` | Key 无效/已禁用/与目标 Agent 不匹配 | 在 1024 管理台该 Agent 的「渠道接入 / OpenApi」重新生成 |
| `⚠️ 1024 调用失败：HTTP 403/404` | endpoint 域名或路径不对、网络不通 | 确认 `endpoint` 为 `https://1024.sankuai.com/openapi-v3/react/chat/stream`；线下换对应域名 |
| 回复正常但停在半截、随后超时 | 1024 侧流长时间无帧 | 看 NTR 标签页；调大 `timeoutMs`；必要时点停止 |
| 子进程断了之后继续问，模型“失忆” | 上下文在桥接进程里（无 `session/load`） | 新建会话重开；查清为什么进程会退（空闲释放是否填了 0） |
| 每张工具卡红色报错，但 1024 答案完整 | DSH 处于 Auto 权限档 | 切到非 Auto 档 |
| 输入框没有模型/权限下拉 | 桥接未上报 | 正常，见风险 5 |
| NTR 标签页空白 | 还没绑定 agent | 先选 NTR 模式再在行尾底座选 `1024 Agent` |
| 想抓桥接日志 | dsh-ntr 把子进程 stderr 收在设置页测试失败信息里 | 复现时也可直接用 Step 3 的管道命令在终端跑 |

---

## 7. 附录：协议映射与文件清单

### 7.1 1024 帧 → ACP `session/update`

| 1024 SSE 帧 | ACP 更新 | 说明 |
| --- | --- | --- |
| `meta` / `done` 里的 `conversationId` | 不外发 | 存在会话内存，下一轮写回请求体 `conversationId` |
| `delta.content` | `agent_message_chunk` `{type:'text'}` | 原样透传，DSH 拼接为主聊天区正文 |
| `thinking.content` / `reasoning.content` | `agent_thought_chunk` | 可用 `forwardThinking:false` 关掉 |
| `tool` | 首帧 `tool_call`，后续 `tool_call_update` | `title = extension.toolName`，`status`：`done→completed` / `failed→failed` / 其余 `in_progress`，`content` 帧 → 工具卡内容 |
| `done` 的 token 字段 | `session/prompt` 响应 `usage` | `promptTokens→inputTokens`，`completionTokens→outputTokens`，`cachedTokens→cachedReadTokens` |
| `error` 帧 / 非 2xx / 网络错误 / 超时 | `agent_message_chunk` 文本 `⚠️ …` + `end_turn` | 错误始终在对话里可见，同时写 stderr |
| `audit` / `[DONE]` / 未知帧 | 忽略（`[DONE]` 结束读取） | 协议可扩展 |
| 用户点停止（`session/cancel`） | abort fetch → `stopReason: 'cancelled'` | — |

### 7.2 工作区文件

| 路径 | 作用 |
| --- | --- |
| `/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/bridge.mjs` | 桥接本体（单文件、零依赖、可执行） |
| `/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/package.json` | 便于 `node --test` 与 bin 声明 |
| `/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/test/bridge.test.mjs` | ACP SDK 客户端 + mock SSE 集成测试（6 项） |
| `/Users/sun/mytools/code/nodejs/dsh-plugins/dsh-1024-acp-bridge/README.md` | 一页速查 |
| 本文档 | 可行性分析 + 部署 + 排障 |

### 7.3 证据快照（2026-12-22）

- `node --test test/*.test.mjs` → `pass 6 / fail 0`
- 真实接口冒烟（`rmk_invalid`）→ 对话内出现 `⚠️ 1024 调用失败：HTTP 401：无效或已禁用的 API Key`，`stopReason: end_turn`
- 本机 `dsh-ntr@0.8.5` 已在 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 中；`@agentclientprotocol/sdk@1.9.0` 位于 profile `node_modules`
- 真实接口端到端（2026-12-22）→ `delta` 文本「收到」，`done` usage 30975 tokens，`stopReason: end_turn`
