# NexAudit-CatPawStudio（灵猫功能接入）升级说明

> 当前版本：1.3.2 ｜ 更新日期：2026-12-31

本文说明从早期版本升级到当前实现时需要注意的变化。当前功能与配置以 [README.md](../README.md) 和 [DETAIL.md](./DETAIL.md) 为准。

## 升级前检查

- 确认 DSH 为 `^0.4.0-rc.1`、Node.js `>=20.11`，并已安装 `dsh-sso-mt`。
- 确认 profile 的插件依赖仍指向要使用的版本目录；如果仍在使用保留的正式版克隆 `~/.dsh/profiles/desktop/packages/dsh-nexaudit-plugin`，先完成代码更新/切换，不要直接改动该保留目录。
- 备份 `~/.dsh/profiles/desktop/cordis.patch.yml`。其中 `id: NexAudit-CatPawStudio` 条目保存了用户配置与 `apiKey`，不要随插件目录一起覆盖。

## 升级步骤

1. 更新插件代码，或把 profile 的 `node_modules/@local/NexAudit-CatPawStudio` 软链切到新版本目录。
2. 检查 profile 里的配置条目：

   ```yaml
   - id: NexAudit-CatPawStudio
     name: "@local/NexAudit-CatPawStudio"
     config:
       baseUrl: https://1024.sankuai.com
       timeoutMs: 300000
     disabled: false
   ```

   - **删除 `mis`**：现在只从 `dsh-sso-mt` 解析当前员工身份；残留的 `mis` 会被忽略并告警。
   - **删除默认 `conversationId`**：该配置项已移除；残留值会被静默忽略。工具模式使用当前 DSH 会话记住的 ID 或 DSH 会话 ID，右侧栏与 ACP 各自使用独立 ID。
   - **删除 `channelKey` 的其他取值**（如 `dx` 或空串）：运行时固定使用 `openapi`，设置页只读展示；残留值会被忽略。
   - **不要把 `apiKey: ''` 当占位值**：它可能被设置页当成“已配置”的空凭证，而实际调用仍会报配置未完成；需要填写时在设置页保存真实 Key，不需要修改 Key 时保持原字段不变。旧的 secret 值可保留。
   - 删除 `disabled: true`，确保插件启用。
3. 如果使用「灵猫本地助手」preset，确认独立 bundle `@local/dsh-nexaudit-preset` 已安装并启用；它与 `NexAudit-CatPawStudio` 是两个独立 bundle，不要重复声明同一个 preset row。
4. **完整重启一次 DSH**。Host 代码与配置 schema 变更不能只靠刷新浏览器；设置值保存后才会在下一次调用中热生效。
5. 刷新 DSH 页面，打开 **设置 → 灵猫设置**，确认新的头部（图标、标题、版本徽章、作者、说明）和字段顺序；再确认 **设置 → 美团 SSO** 已登录。

## 主要行为变化

### 身份与配置

- 不再支持手填 `mis`，也不新增第二种 SSO 登录。工具、右侧栏对话、NTR/ACP 都从 `dsh-sso-mt` 取当前身份。
- 插件管理器中的显示名：主插件为 **「灵猫功能接入」**，独立 preset 为 **「灵猫本地助手」**；设置页名称仍是原来的 **「灵猫设置」**。内部包名、preset id、row id 不变。
- 设置页名称和页面标题保持为 **「灵猫设置」**；地址字段标签只显示 **BaseUrl**，具体用途放在小字 hint。**API Key 紧跟在 BaseUrl 下方**。
- `channelKey` 固定为 `openapi`，设置页只读置灰，不能修改。
- `useSsoAuthCredential` 默认关闭；开启后由 Host 换取受众为 1024 的员工 AT，取票失败会省略票据、提示一次并退回 CIBA，不循环重试。仅对使用 BootTicket / Token Exchange 沙箱模板的 Agent 有意义。
- `includeReasoning` 控制是否请求 reasoning；`includeThinking` 控制是否收集/展示 thinking/reasoning，右侧栏需两者配合显示推理内容。
- 设置页的 SSO 说明是静态文案；实时账号状态由 DSH 的「美团 SSO」设置页查看。

### 右侧栏「灵猫对话」

- 使用原生 React 页面和 DSH 主题/locale，不嵌入官方 1024 Web 组件或 iframe。
- 多会话列表位于对话区右侧，顶部 ☰ 可收起/展开；收起时保留「＋」新对话入口。
- 打开侧栏时不自动加载历史。点击「加载历史对话」后按近 30 天、每批 20 条加载，不自动选中第一条；列表顶部和底部都可「加载更多」。支持内联重命名、内联移除确认；移除只影响本地列表，不删除 1024 服务端记录。
- 新会话使用 `lc-dsh-<uuid>` 作为会话 ID；旧会话保留 1024 原 ID。
- 支持多图上传与缩略图、流式 Markdown、思考块、工具卡片、停止、多会话并行和后台回合；历史图片标记（`[图像: URL]` 等）会恢复为图片，但源 URL 失效时无法显示。
- 输入区为圆角卡片，左侧图片按钮、右侧圆形发送/停止按钮；等待正文时显示三点跳动动画。
- 消息正文与思考不保存在本地浏览器；仅保存选中会话、草稿、标题缓存和隐藏列表。历史思考文本不会从 1024 历史接口恢复。

### ACP / NTR

- ACP 服务端已经在 Host 内运行；`acp.js` 只是 stdio ↔ Host 本地 socket 的薄代理，不再读取 `A1024_*`、`NEXAUDIT_SETTINGS`、`NEXAUDIT_PROFILE_PATCH`、`~/.1024/settings.json`，也不接触 SSO。
- Host 通过 `NEXAUDIT_ACP_SOCKET` 告诉 `acp.js` 连接本实例；该变量由 dsh-ntr 子进程继承，**不需要在 NTR Agent 里手填**。
- NTR Agent 启动命令使用 `node <插件目录>/acp.js`，环境变量留空；「空闲释放覆盖（毫秒）」必须填 `0`，权限档不要用 Auto，否则可能提前回收或出现工具卡误报。
- **不支持 `session/load`**：`initialize` 返回 `loadSession: false`，`session/load` 返回 `-32601`。强制空闲释放或 `acp.js` 退出后，ACP 会话表丢失，dsh-ntr 会提示 `agent "..." does not advertise the loadSession capability; start a new session`。这不是本次升级故障，而是当前已知限制；新建 NTR 会话即可继续使用。若需要空闲释放后自动恢复，需要另行实现持久化 ACP 会话与 `session/load`（见 [ACP-SESSION-RESUME.md](./ACP-SESSION-RESUME.md)，未实施）。

### 其他

- 所有入口请求固定 `persistSessionPointer: false`，不使用 `/session/open`、`/session/current`、`inheritFromChannel` 共享活跃会话指针。
- 右侧栏对话页使用 `REALTIME` 输出，工具与 ACP 使用 `INCREMENTAL`。
- `dsh-1024-gateway` 仍是给其他远端 1024 Agent 预留的独立通道，不在本插件改动范围内。

## 回退与问题定位

- 回退到旧版本时，先恢复对应插件目录/软链并完整重启 DSH；旧版本可能仍读取 `mis` 或默认 `conversationId`，不要把新版本已删除的字段当成正常配置保留。
- 设置页不显示/仍是旧界面：确认 Host 已加载新代码并重启 DSH，再刷新页面；查看 DSH 日志中的 `NexAudit-CatPawStudio`。
- 调用报未登录/配置未完成：检查 `dsh-sso-mt` 登录态和设置页的 `apiKey`。
- NTR 报无法连接 socket：确认 Host 已启用、NTR Agent 启动命令正确且环境变量没有被覆盖；必要时查看 NTR 与 DSH 日志中的 `NEXAUDIT_ACP_SOCKET` 错误。
