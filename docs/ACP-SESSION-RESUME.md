# ACP Bridge 会话持久化与恢复方案

> 版本：v1.0 ｜ 日期：2026-12-23 ｜ 状态：方案设计，未实施
> 关联文档：[ACP Bridge 集成方案](./ACP-BRIDGE-INTEGRATION.md)

---

> **当前状态（2026-12-31 更新）：本文仍是未实施方案，当前插件不支持 `session/load`。**  
> ACP 服务端现在运行在 Host 内，但会话表仍只存在于单个 socket 连接的生命周期里；`initialize` 返回 `loadSession: false`，`session/load` 返回 `-32601`。空闲释放或 `acp.js` 退出后，NTR 会提示 `agent "..." does not advertise the loadSession capability; start a new session`，需要新建会话。当前的规避方式是 NTR Agent 的「空闲释放覆盖（毫秒）」填 `0`。  
> 本文中的“当前 ACP bridge”指 2026-12-23 的旧架构；实现时应以 [README.md](../README.md) 和 [DETAIL.md](./DETAIL.md) 的 Host 化架构为准，不要把 `loadSession: false` 改成 `true` 而不完整实现持久化和历史回放。

---

## 1. 问题与结论

当前 ACP bridge 的会话只存在于进程内 `sessions` Map 中：

- `session/new` 生成 `lc-acp-<uuid>`，同时把它作为首轮 1024 `conversationId` 的种子值；
- 1024 返回新的 `conversationId` 时，只更新内存里的 `session.conversationId`；
- `initialize` 声明 `agentCapabilities.loadSession: false`，`session/load` 直接返回 `-32601`；
- bridge 进程退出、崩溃或被 dsh-ntr 空闲释放后，会话状态全部丢失。

结果是：dsh-ntr 仍保存着原来的 `acpSessionId`，下次发消息时会尝试恢复会话，但 bridge 已经不认识它，只能报错让用户新建会话。

本方案要解决两件事：

1. **恢复 1024 上下文**：bridge 重启后还能拿回原来的 `conversationId`，后续提问能续上；
2. **恢复 DSH 前端历史**：按 ACP 约定在 `session/load` 返回前回放历史内容，填充 dsh-ntr 已清空的 transcript。

核心判断：这是按 `sessionId` 存放的“两文件问题”，不需要数据库、索引服务或常驻进程，也不需要修改 dsh-ntr 或 1024。

---

## 2. 约束：dsh-ntr 的实际恢复契约

dsh-ntr 0.8.5 的恢复流程（已核对源码）：

1. dsh-ntr 自己持久化 `acpSessionId`；
2. bridge 重启后重新 `initialize`，只有 `agentCapabilities.loadSession === true` 时才调用 `session/load`；
3. 调用前 dsh-ntr 会重置本地 transcript，并进入“历史回放”窗口；
4. bridge 必须在 `session/load` 响应返回前，把历史内容作为 `session/update` 通知发完；
5. `session/load` 返回后，后续 `session/prompt` 继续使用同一个 `acpSessionId`；
6. dsh-ntr 会读取 `session/load` 返回的 `configOptions` / `modes`，但它们是可选的，返回 `{}` 即可。

因此 bridge 必须同时做到：

- **持久化映射**：`acpSessionId -> conversationId`；
- **持久化回放内容**：每个已完成 turn 实际输出过的文本、思考、工具调用；
- **在 `load` 响应前按顺序回放**。

只保存 `conversationId` 的话，1024 上下文能续上，但 dsh-ntr 已经把 transcript 清空，前端历史会变成空白，属于半成品。

---

## 3. 数据模型

### 3.1 状态目录

状态目录跟随当前 DSH profile，而不是插件安装目录，也不能用进程 `cwd` 作为归属。

默认值：

```
<profileDir>/state/nexaudit-acp/
```

其中 `profileDir` 是当前 profile 的 `cordis.patch.yml` 所在目录。以桌面默认 profile 为例：

```
~/.dsh/profiles/desktop/state/nexaudit-acp/
```

`NEXAUDIT_PROFILE_PATCH` 指向其他 profile 时，状态目录自动跟随该 profile，天然做到 profile 之间隔离。

建议同时支持两个环境变量，便于运维和排查：

- `NEXAUDIT_ACP_STATE_DIR`：显式覆盖状态目录；
- `NEXAUDIT_ACP_PERSIST=0`：关闭持久化，同时不声明 `loadSession` 能力。

目录结构：

```
<stateDir>/
  v1/
    <sessionKey>/
      meta.json
      history.jsonl
```

`sessionKey` 使用 `sha256(sessionId)` 的十六进制值，不要直接拼 `sessionId`。`session/load` 的 `sessionId` 来自外部输入，直接用作路径会留下 `../` 目录穿越风险；哈希后既安全又避免平台路径字符问题。

不需要全局会话索引文件。查询时按 `sessionKey` 直接定位目录，启动时也不需要把所有会话加载进内存。

### 3.2 `meta.json`：会话映射

一个 session 的元数据，示例：

```json
{
  "schemaVersion": 1,
  "sessionId": "lc-acp-8d7f0b1e-2d4e-4f6a-9c3b-5a6d7e8f9a0b",
  "conversationId": "s_xxx",
  "cwd": "/Users/sun/work/project",
  "fingerprint": {
    "baseUrl": "https://1024.sankuai.com",
    "mis": "sun",
    "channelKey": "openapi"
  },
  "createdAt": "2026-12-23T10:00:00.000Z",
  "updatedAt": "2026-12-23T10:05:00.000Z"
}
```

约束：

- 不保存 `apiKey`。`apiKey` 轮换不应导致旧会话失效；只保存 `baseUrl`、`mis`、`channelKey` 作为环境指纹，防止把会话接到另一套 1024 环境或另一个员工空间上。
- `cwd` 保存创建会话时的绝对路径，恢复时校验。
- 更新 `meta.json` 使用“同目录临时文件 + 原子替换”，禁止直接覆盖写。
- schema 版本写在文件内，后续升级只影响读取适配。

### 3.3 `history.jsonl`：可回放历史

原则上只保存**实时 ACP 流中真正输出过的内容块**，不要保存原始 SSE 帧，也不要保存原始 JSON-RPC 帧。这样回放与实时行为一致，协议升级只改回放适配层。

每个**已结束的 turn** 追加一行 JSON：

```json
{
  "schemaVersion": 1,
  "turnId": "turn_...",
  "startedAt": "2026-12-23T10:00:00.000Z",
  "settledAt": "2026-12-23T10:00:12.000Z",
  "stopReason": "end_turn",
  "blocks": [
    { "type": "thought", "text": "..." },
    { "type": "text", "text": "..." },
    {
      "type": "tool",
      "toolCallId": "call_1",
      "title": "search",
      "kind": "other",
      "status": "completed",
      "rawInput": { "query": "..." },
      "content": "..."
    }
  ]
}
```

约定：

- `text` / `thought`：同一 turn 内连续的同类 chunk 合并成一个块，避免逐 token 落盘；
- `tool`：只保留最终快照（ID、标题、状态、输入、输出），不保存中间每次 `tool_call_update`；
- 块顺序必须与实时发送顺序一致；
- 不保存用户消息。当前 bridge 实时流本来就不发 `user_message_chunk`，用户消息由 DSH 宿主渲染；持久化用户输入只会增加敏感数据面和重复风险；
- `blocks` 为空且没有任何输出的失败 turn 可以不写；
- 被取消或异常的 turn 只要已经输出过部分内容，也要在结束时落盘；
- 落盘时仍未结束的工具调用，必须改写成 `failed` / `cancelled` 状态，不能在回放时保留 `in_progress`，否则前端会一直转圈；
- 工具调用 ID 必须在恢复后保持唯一。当前实现使用 `call_${++session.toolSeq}`，恢复会话时必须把 `toolSeq` 恢复到已持久化的最大序号之上，或者改用带随机前缀/ UUID 的 ID，避免与历史工具调用撞 ID。

---

## 4. 生命周期

### 4.1 启动与能力声明

bridge 启动时检查状态目录是否启用且可写：

- 可用：`initialize` 返回 `agentCapabilities.loadSession: true`；
- 未启用或目录不可写：返回 `false`，保持当前行为。

能力声明必须真实，不能声明 `true` 后等 `session/load` 再失败。

运行期写入失败（例如磁盘暂时满了）不应打断用户当前对话：记录一次明确的错误日志，让当前会话退化为仅内存模式，后续该会话无法恢复；不要因为持久化失败把正在进行的 `session/prompt` 直接终止。

### 4.2 `session/new`

1. 生成 `lc-acp-<uuid>`；
2. 沿用当前策略，把本地 session ID 作为首轮 `conversationId` 种子值；
3. 创建会话目录并写入 `meta.json`；
4. 再返回 `{ sessionId }`。

即使首轮还没拿到 1024 的真实 `conversationId`，会话也已经有可恢复的记录；首轮空历史回放是合法的。

### 4.3 turn 执行

1. 流式输出时，在内存中同步累积结构化内容块；
2. 1024 返回或更新 `conversationId` 时，原子更新 `meta.json`；
3. turn 结束时（正常结束、取消、异常但已有输出），把这一轮作为一行追加到 `history.jsonl`；
4. 不在每个 token 上刷盘，不做 fsync。进程崩溃最多丢掉正在进行的这一轮，代价可以接受。

### 4.4 `session/load`

处理顺序：

1. 根据 `sessionId` 的哈希定位目录；不存在则返回明确错误（例如 `-32000 unknown session ...`），不要创建空会话冒充恢复；
2. 读取并校验 `meta.json`：
   - `schemaVersion` 支持；
   - `meta.sessionId` 与请求一致；
   - `cwd` 与请求 `cwd` 的真实路径一致（处理符号链接）；
   - `baseUrl` / `mis` / `channelKey` 与当前配置一致；
3. 读取 `history.jsonl`：
   - 只允许最后一行因崩溃截断而解析失败，遇到时丢弃尾行；
   - 中间行损坏必须整体失败并报存储损坏，不能悄悄跳过中间内容；
4. 在进程内注册恢复后的 session，绑定持久化的 `conversationId`、恢复工具调用序号；
5. 按顺序把 `blocks` 翻译成 `session/update` 发送：
   - `text` -> `agent_message_chunk`
   - `thought` -> `agent_thought_chunk`
   - `tool` -> `tool_call`（带最终状态和内容）
6. 所有通知发完后，返回 `{}` 作为 `session/load` 响应；
7. 不在响应之后补发历史，否则 dsh-ntr 会把它当成新消息。

恢复后的 `session/prompt` 直接沿用内存里的 `conversationId`，现有流式处理逻辑不需要大改。

### 4.5 1024 会话过期

本地有历史，不代表 1024 上游还保留上下文。

如果 1024 返回“会话不存在 / 已过期”，首个 `prompt` 必须把错误明确告诉用户；**禁止静默新建 `conversationId` 后假装续接成功**。那样前端看似有历史，模型实际上没有上下文，比直接报错更糟。

如果 1024 提供会话查询接口，可以在 `load` 时提前校验；没有的话就在首次 `prompt` 失败时暴露。

---

## 5. 失败策略

| 场景 | 行为 |
| --- | --- |
| 状态目录可用 | `initialize` 声明 `loadSession: true` |
| 持久化关闭或启动时目录不可写 | 声明 `loadSession: false`，对话功能正常 |
| `session/load` 找不到会话记录 | 返回明确错误，不创建空会话 |
| `meta.json` 缺失、损坏或版本不支持 | 加载失败并说明原因 |
| `cwd` 或环境指纹不一致 | 拒绝恢复，避免接到错误工作区或错误 1024 环境 |
| `history.jsonl` 最后一行截断 | 丢弃尾行，恢复之前的完整 turn |
| `history.jsonl` 中间行损坏 | 整体失败，不静默丢历史 |
| 运行期磁盘写失败 | 不打断当前对话，记录错误，该会话退化为不可恢复 |
| turn 执行中进程崩溃 | 丢失当前 turn，之前已结束的 turn 正常恢复 |
| 1024 上游会话过期 | 首次 prompt 明确报错，不假装恢复成功 |

---

## 6. 容量、隐私与并发

### 6.1 容量

- 初始版本采用简单上限即可，例如单会话最多保留最近 200 个 turn 或 16 MiB；
- 单个工具输出超过约 64 KiB 可以截断，并在内容中写入截断标记；
- 过期会话按时间清理（例如 30 天），与 1024 上游的保留周期大致对齐；
- 清理时机放在启动或新建会话时的机会式扫描，不引入后台定时器。清理必须以完整 turn 为单位，保证回放序列始终自洽。

这些数值是可调初始值，不是协议约束。真正不能省的是“必须有上限”。

### 6.2 隐私

历史包含 Agent 回答、思考、工具输入输出，可能含代码、路径和密钥。

- 目录权限 `0700`，文件权限 `0600`（Windows 依赖用户目录 ACL）；
- 不保存 `apiKey`，也不在日志里打印历史内容；
- 不保存用户原始输入；
- 保留关闭持久化的开关，关闭时同时退出 `loadSession` 能力。

### 6.3 并发

默认假设同一个 session 只有一个写入者：dsh-ntr 对同一会话本来就是单活、串行恢复，重启后旧进程也已经退出。因此：

- 不引入跨进程锁；
- 不引入 SQLite；
- 多个 profile 使用各自的状态目录；
- `meta.json` 原子替换，`history.jsonl` 单行追加；
- 极端情况下最后一行损坏由读取端容错。

如果未来出现多个宿主同时操作同一会话，再考虑文件锁；现在做就是为不存在的问题增加复杂度。

---

## 7. 不采用的方案

| 方案 | 不采用原因 |
| --- | --- |
| 只保存 `conversationId`，不回放历史 | dsh-ntr 已清空 transcript，恢复后前端历史空白 |
| 每次 `load` 从 1024 拉历史作为唯一来源 | 依赖上游历史接口是否保留思考、工具调用；增加网络延迟和失败点；最多作为可选补充 |
| 持久化原始 SSE / JSON-RPC 帧 | 体积大、协议升级难兼容；应存结构化业务块，在回放层翻译 |
| SQLite / 独立会话索引 / 守护进程 | 当前只是按 ID 读写几个小文件，没有查询需求，纯属过度设计 |
| 在 bridge 内保存 DSH 会话 ID | bridge 拿不到 DSH session ID，也不需要；dsh-ntr 已维护 `DSH sessionId <-> acpSessionId` 映射 |
| 跨机器同步会话 | 不在当前目标内，涉及同步、冲突和权限问题 |

---

## 8. 实施范围（尚未开始）

### 8.1 代码改动

- 新增 `src/session-store.js`：
  - 状态目录解析与初始化检查；
  - `meta.json` 原子读写；
  - `history.jsonl` 追加、读取、尾行容错；
  - 校验、清理与容量限制。
- 修改 `src/acp-server.js`：
  - `initialize` 按持久化可用性声明 `loadSession`；
  - `session/new` 落盘元数据；
  - turn 执行时收集内容块、持久化 `conversationId`、结束时追加历史；
  - 实现 `session/load` 的校验、恢复与回放；
  - 恢复工具调用 ID 序号。
- 修改 `acp.js` / 配置辅助代码：
  - 解析 `NEXAUDIT_ACP_STATE_DIR`、`NEXAUDIT_ACP_PERSIST`；
  - 从 `NEXAUDIT_PROFILE_PATCH` 或默认 profile 路径推导状态目录。
- 不引入新依赖，不修改 `src/client.js` 的 1024 调用逻辑，不修改设置页 schema。

### 8.2 测试

至少覆盖：

1. `session/new` 写入 `meta.json`，首轮 `conversationId` 种子正确；
2. 1024 返回新 `conversationId` 后元数据更新；
3. 新 bridge 进程执行 `session/load`，能在响应前按顺序收到历史回放；
4. `session/load` 后首次 `session/prompt` 使用恢复的 `conversationId`；
5. 持久化关闭或目录不可写时声明 `loadSession: false`；
6. 未知 session、元数据损坏、中间历史损坏、`cwd` / 指纹不匹配分别返回明确错误；
7. 历史尾行截断可恢复，且不丢之前的完整 turn；
8. 恢复后的工具调用 ID 不与旧记录冲突；
9. 取消/异常 turn 的部分输出可回放，未完成工具调用显示为终止状态；
10. 权限测试（POSIX）：目录 `0700`、文件 `0600`。

### 8.3 兼容性

- 本功能上线前创建的旧会话没有磁盘记录，恢复时会得到明确的“unknown session”，用户新建会话即可；之前本来就不支持 `loadSession`，不存在行为退化。
- 已有工具模式和 ACP 正常对话路径不变；持久化失败不阻断对话。
- `loadSession` 只在真实可用时声明，dsh-ntr 不会对不可用环境发起恢复。

---

## 9. 待确认事项

1. 回放是否需要 `user_message_chunk`：当前 bridge 实时流不发该事件，dsh-ntr 也将其视为用户消息回显；首版按“重放实时事件”的原则不回放用户消息，需在真实 DSH 界面确认主对话和 ACP 视图都不缺用户消息。
2. 1024 是否提供会话存在性查询接口；如果有，可在 `session/load` 阶段提前识别过期会话。
3. 历史保留上限和是否需要在设置页暴露持久化开关，等首版运行数据后再定。
