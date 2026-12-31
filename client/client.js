/**
 * NexAudit-CatPawStudio — browser half: the plugin's page in DSH 【设置】.
 *
 * DSH projects every plugin row's `Config` schema into a settings form served
 * by the Host; this bundle registers the page a user actually sees. It renders
 * a staged form (edit → 保存) over the `NexAudit-CatPawStudio` profile entry:
 *
 * - ordinary fields (mis / baseUrl / timeoutMs …) ride the settings document
 *   as path edits through `SettingsFormModel`;
 * - `apiKey` is a Host-side secret: the browser only ever learns whether one is
 *   stored (`secrets: [{ path: ['apiKey'], set }]`), and a non-blank draft is
 *   written as a `set` path op. A blank draft writes nothing, so saving an
 *   unrelated field never clears the stored key.
 *
 * The Host applies these edits to the plugin's live volatile config, so a save
 * takes effect on the next tool call — no restart.
 *
 * Hand-written bundle (no build step): the module loader expects
 * `window.__ModuleLoader__.load({ id: <manifest package name>, factory })`,
 * with `id` equal to the package name the Host graph files this bundle under.
 */
window.__ModuleLoader__.load({
  id: '@local/NexAudit-CatPawStudio',
  factory(require) {
    'use strict'

    const module = { exports: {} }
    const exports = module.exports

    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    let markdownPrimitives = primitives
    try {
      markdownPrimitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
    } catch {
      // older hosts may only expose MarkdownText from the root module
    }

    /** Host Loader entry id: the settings namespace, and this page's section id. */
    const ENTRY_ID = 'NexAudit-CatPawStudio'
    /** Dictionary namespace owned by this plugin. */
    const NS = 'settings.NexAudit-CatPawStudio'

    // ---------------------------------------------------------------- copy

    const zh = {
      title: '灵猫设置',
      versionTitle: '插件版本',
      authorLabel: '作者',
      description: 'NexAudit（灵猫）：让 DSH 里的 Agent 通过 1024 OpenAPI 调用远端 1024 Agent。密钥只保存在本机 profile，由 DSH 后台写入，不会回显到页面。',
      apiKey: 'API Key',
      apiKeyHint: '在 1024 管理台 → 目标 Agent → 渠道接入 / OpenApi 生成（rmk_ 开头）。留空保存不会清除已保存的密钥；填写后保存即覆盖。',
      configured: '已配置',
      notConfigured: '未配置',
      ssoNote: '用户 MIS 自动取自 DSH「设置 → 美团 SSO」当前登录账号，无需在此填写；未登录时调用会提示先登录。',
      baseUrl: 'BaseUrl',
      baseUrlHint: '所有 1024 SSE、REST、图片上传请求以及 SSO 员工票据受众都按此地址解析。默认 https://1024.sankuai.com，测试环境填 https://1024.inf.test.sankuai.com。',
      channelKey: '渠道标识（channelKey）',
      channelKeyHint: '固定为 openapi（独立 OpenAPI 渠道），不允许修改，避免与其他渠道共享会话。',
      timeoutMs: '调用超时（毫秒）',
      timeoutMsHint: '单次 SSE 调用的最长等待时间。',
      includeReasoning: '返回推理内容（includeReasoning）',
      includeReasoningHint: '开启后工具、ACP 和侧边对话都会要求 1024 返回 reasoning 块（单次工具调用仍可用参数覆盖）；侧边对话还需要开启「收集 thinking」才会展示思考块。',
      includeThinking: '收集 thinking（includeThinking）',
      includeThinkingHint: '开启后把 1024 流里的 thinking / reasoning 文本收进工具/ACP 结果；侧边对话中也用于控制是否展示思考块。',
      useSsoAuthCredential: '使用 SSO 员工票据（减少云端 CIBA 授权）',
      useSsoAuthCredentialHint: '默认关闭。关闭：请求不带 authCredential，1024 按自身流程使用沙箱票据或 CIBA；普通问答不受影响。开启：每轮由 Host 用 dsh-sso-mt 换取受众为 1024 的员工 AT 随请求发送，仅对 BootTicket / Token Exchange 沙箱模板生效；取票失败会省略票据、提示一次并退回 CIBA，不会循环重试。',
      overridden: '已覆盖',
      reset: '恢复默认',
      save: '保存',
      saving: '保存中…',
      saveFailed: 'DSH 没有接受这些值，草稿已保留供你修改。',
      readOnly: '当前 profile 的设置是只读的，无法保存。',
      unavailable: '灵猫功能接入尚未就绪，暂时无法配置。',
      invalidNumber: '请填数字；留空表示恢复默认值。',
      chatTitle: '灵猫对话',
      chatGuideDesc: '在右侧栏直接与云端灵猫对话',
      chatNew: '新对话',
      chatNoConversations: '还没有对话',
      chatNoHistory: '没有找到历史会话',
      chatLoadHistory: '加载历史对话',
      chatSend: '发送',
      chatStop: '停止',
      chatInputPlaceholder: '给灵猫发消息…',
      chatRename: '重命名',
      chatRemove: '从列表移除',
      chatRemoveConfirm: '确定从列表移除这个会话吗？只影响本地列表。',
      chatRemoveRunningConfirm: '该会话正在运行，先停止并移除吗？',
      chatThinking: '思考过程',
      chatTools: '工具调用',
      chatError: '对话出错',
      chatLoading: '加载中…',
      chatEmpty: '开始一个新的对话吧',
      chatUpload: '图片',
      chatUploading: '上传中…',
      chatNewTitle: '新对话',
      chatStopped: '已停止',
      chatFailed: '生成失败',
      chatCancelled: '已取消',
      chatCompleted: '完成',
      chatRunning: '生成中',
      chatInputEmpty: '请输入内容或选择图片',
      chatStopFailed: '停止失败',
      chatSendFailed: '发送失败',
      chatHistoryLoadFailed: '加载历史失败',
      chatImages: '图片',
      chatRemoveImage: '移除图片',
      chatLoadMore: '加载更多',
      chatNoTitle: '未命名会话',
      chatSelect: '选择会话',
      chatConfirm: '确认',
      chatCancel: '取消',
      chatConversationId: '会话 ID',
      chatShowList: '展开会话列表',
      chatHideList: '收起会话列表',
      mdCopy: '复制代码',
      mdCopied: '已复制',
      mdCode: '代码',
      mdWrap: '自动换行',
      mdUnwrap: '取消换行',
    }

    const en = {
      title: 'NexAudit settings',
      versionTitle: 'Plugin version',
      authorLabel: 'Author',
      description: 'NexAudit (灵猫): let DSH agents call remote 1024 Agents over the 1024 OpenAPI. Credentials stay in this profile and are written by the DSH Host; they are never shown back on this page.',
      apiKey: 'API Key',
      apiKeyHint: 'Mint one under your 1024 Agent → 渠道接入 / OpenApi (starts with rmk_). Saving with this box blank keeps the stored key; typing a new key replaces it.',
      configured: 'Configured',
      notConfigured: 'Not set',
      ssoNote: 'User MIS is taken automatically from the signed-in account in DSH Settings → Meituan SSO. There is no MIS field here; if you are signed out, calls ask you to sign in first.',
      baseUrl: 'BaseUrl',
      baseUrlHint: 'Used for every 1024 SSE, REST and image-upload request, and for the SSO employee-token audience. Defaults to https://1024.sankuai.com; test is https://1024.inf.test.sankuai.com.',
      channelKey: 'Channel key',
      channelKeyHint: 'Fixed to openapi (the isolated OpenAPI channel); not editable, so conversations cannot be shared across channels.',
      timeoutMs: 'Timeout (ms)',
      timeoutMsHint: 'How long one SSE call may wait before it is aborted.',
      includeReasoning: 'Include reasoning (includeReasoning)',
      includeReasoningHint: 'Ask 1024 for reasoning frames in tools, ACP and the side chat (a tool call may override). The side chat also needs "Collect thinking" to display them.',
      includeThinking: 'Collect thinking (includeThinking)',
      includeThinkingHint: 'Collect thinking / reasoning text into tool/ACP results; in the side chat this also controls whether thinking blocks are shown.',
      useSsoAuthCredential: 'Use SSO employee token (reduce cloud CIBA prompts)',
      useSsoAuthCredentialHint: 'Off by default. Off: no authCredential is sent; 1024 uses its own sandbox ticket or CIBA flow, and ordinary chat is unaffected. On: Host exchanges the dsh-sso-mt session for a 1024-audience employee AT on each turn; only BootTicket / Token Exchange sandboxes honour it. If exchange fails, the credential is omitted with a one-time notice and the request falls back to CIBA without retrying in a loop.',
      overridden: 'Overridden',
      reset: 'Reset to default',
      save: 'Save',
      saving: 'Saving…',
      saveFailed: 'DSH did not accept these values; they were left for you to correct.',
      readOnly: 'This profile stores settings read-only.',
      unavailable: 'NexAudit Integration is not ready, so it cannot be configured right now.',
      invalidNumber: 'Enter a number, or leave blank to use the default.',
      chatTitle: '灵猫对话',
      chatGuideDesc: 'Chat with the cloud 灵猫 directly in the right sidebar',
      chatNew: 'New chat',
      chatNoConversations: 'No conversations yet',
      chatNoHistory: 'No history conversations found',
      chatLoadHistory: 'Load history',
      chatSend: 'Send',
      chatStop: 'Stop',
      chatInputPlaceholder: 'Message 灵猫…',
      chatRename: 'Rename',
      chatRemove: 'Remove from list',
      chatRemoveConfirm: 'Remove this conversation from the local list only?',
      chatRemoveRunningConfirm: 'This conversation is running. Stop it and remove it from the list?',
      chatThinking: 'Thinking',
      chatTools: 'Tool calls',
      chatError: 'Chat error',
      chatLoading: 'Loading…',
      chatEmpty: 'Start a new conversation',
      chatUpload: 'Image',
      chatUploading: 'Uploading…',
      chatNewTitle: 'New chat',
      chatStopped: 'Stopped',
      chatFailed: 'Failed',
      chatCancelled: 'Cancelled',
      chatCompleted: 'Completed',
      chatRunning: 'Generating',
      chatInputEmpty: 'Type something or choose an image',
      chatStopFailed: 'Failed to stop',
      chatSendFailed: 'Failed to send',
      chatHistoryLoadFailed: 'Failed to load history',
      chatImages: 'Images',
      chatRemoveImage: 'Remove image',
      chatLoadMore: 'Load more',
      chatNoTitle: 'Untitled conversation',
      chatSelect: 'Select conversation',
      chatConfirm: 'Confirm',
      chatCancel: 'Cancel',
      chatConversationId: 'Conversation ID',
      chatShowList: 'Show conversations',
      chatHideList: 'Hide conversations',
      mdCopy: 'Copy code',
      mdCopied: 'Copied',
      mdCode: 'Code',
      mdWrap: 'Wrap lines',
      mdUnwrap: 'Unwrap lines',
    }

    /** Form frame copy, read from this page's dictionary. */
    function formLabels(t) {
      return {
        unavailable: t('unavailable'),
        readOnly: t('readOnly'),
        saveFailed: t('saveFailed'),
        save: t('save'),
        saving: t('saving'),
      }
    }

    // --------------------------------------------------------------- model

    /**
     * Boolean fields ride the same text protocol as the rest of the form
     * ('true' / 'false'); the checkbox in `ToggleField` writes one of them.
     */
    function booleanField(field) {
      return {
        field,
        format: (value) => value === true ? 'true' : 'false',
        parse: (text) => {
          if (text === 'true') return { kind: 'set', value: true }
          if (text === 'false') return { kind: 'set', value: false }
          return undefined
        },
      }
    }

    /**
     * Whether the Host reports a stored apiKey. The describe mirror carries
     * secrets as `{ path, set }`; the value itself never leaves the Host.
     */
    function apiKeyConfigured(describeFace) {
      const view = describeFace.getSnapshot().view
      const namespace = view?.namespaces.find((row) => row.ns === ENTRY_ID)
      const secret = namespace?.secrets?.find((item) => item.path.length === 1 && item.path[0] === 'apiKey')
      return secret?.set === true
    }

    /** Bridges the `NexAudit-CatPawStudio` entry's settings form onto the page. */
    class GatewaySettingsController {
      /**
       * @param scope - shared configuration form of the `NexAudit-CatPawStudio` entry.
       * @param describeFace - shared describe mirror, read for the secret's `set` flag.
       */
      constructor(scope, describeFace) {
        this.describeFace = describeFace
        this.form = new primitives.SettingsFormModel(
          scope,
          [
            primitives.settingsTextField('baseUrl'),
            primitives.settingsNumberField('timeoutMs'),
            booleanField('includeReasoning'),
            booleanField('includeThinking'),
            booleanField('useSsoAuthCredential'),
          ],
          [
            {
              field: 'apiKey',
              // The model trims secret drafts and skips blank ones, so this runs
              // only when the user actually typed a key.
              write: (text) => scope.mutate([{ op: 'set', path: ['apiKey'], value: text }]),
            },
          ],
        )
        this.store = this.form.bind(() => this.projection())
        // The configured badge reads the describe mirror rather than the form,
        // so republish whenever the Host folds a fresh namespace view in.
        this.stopDescribe = describeFace.subscribe(() => { this.store.set(this.projection()) })
      }

      projection() {
        return {
          ...this.form.shell(),
          apiKey: this.form.field('apiKey'),
          apiKeyConfigured: apiKeyConfigured(this.describeFace),
          baseUrl: this.form.field('baseUrl'),
          timeoutMs: this.form.field('timeoutMs'),
          includeReasoning: this.form.field('includeReasoning'),
          includeThinking: this.form.field('includeThinking'),
          useSsoAuthCredential: this.form.field('useSsoAuthCredential'),
        }
      }

      /** The face the slot registration injects: snapshot hook + form actions. */
      inject() {
        return { hooks: { gatewaySettings: this.store }, ...this.form.actions() }
      }

      dispose() {
        this.stopDescribe()
        this.form.dispose()
      }
    }

    // ---------------------------------------------------------------- page

    /**
     * A native checkbox for a boolean setting. Its staged state rides the same
     * text protocol as the other fields, so the form model stages and saves it
     * like any other field.
     */
    function ToggleField(props) {
      const { t, id, label, hint, text, overridden, disabled, onEdit, onReset } = props
      return React.createElement(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
        React.createElement(
          'label',
          { htmlFor: id, style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 500, cursor: disabled ? 'default' : 'pointer' } },
          React.createElement('input', {
            id,
            type: 'checkbox',
            checked: text === 'true',
            disabled,
            onChange: (event) => onEdit(event.target.checked ? 'true' : 'false'),
          }),
          label,
        ),
        React.createElement('p', { style: { margin: 0, fontSize: '12px', lineHeight: 1.5, opacity: 0.7 } }, hint),
        overridden
          ? React.createElement(
              'button',
              {
                type: 'button',
                disabled,
                onClick: onReset,
                style: { alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, fontSize: '12px', textDecoration: 'underline', cursor: disabled ? 'default' : 'pointer', opacity: 0.8 },
              },
              t('reset'),
            )
          : null,
      )
    }

    function PluginVersionBadge({ t }) {
      const [version, setVersion] = React.useState('')
      const [author, setAuthor] = React.useState('')
      React.useEffect(() => {
        let cancelled = false
        fetch('/api/nexaudit/chat?action=version', { credentials: 'same-origin' })
          .then((response) => response.ok ? response.json() : null)
          .then((payload) => {
            if (!cancelled && payload && typeof payload.version === 'string' && payload.version !== '') {
              setVersion(payload.version)
            }
            if (!cancelled && payload && typeof payload.author === 'string' && payload.author !== '') {
              setAuthor(payload.author)
            }
          })
          .catch(() => {})
        return () => { cancelled = true }
      }, [])
      if (version === '' && author === '') return null
      return React.createElement('span', {
        style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0 },
      },
      version !== '' && React.createElement('span', {
        style: {
          fontSize: '11px', lineHeight: 1.4, borderRadius: '999px', padding: '2px 8px',
          background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)',
          fontWeight: 550, fontFamily: 'var(--ds-font-family-code, monospace)', whiteSpace: 'nowrap',
        },
        title: t('versionTitle'),
      }, `v${version}`),
      author !== '' && React.createElement('span', {
        style: { fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap', fontWeight: 400 },
      }, `${t('authorLabel')}: ${author}`))
    }

    function SettingsSectionIcon() {
      return React.createElement('img', {
        src: NEXAUDIT_ICON_DATA_URL,
        alt: '',
        width: 16,
        height: 16,
        style: { width: '16px', height: '16px', borderRadius: '4px', objectFit: 'cover', display: 'block' },
      })
    }

    function GatewaySettingsPage(props) {
      const { t, edit, resetField, save, discard } = props
      const state = props.useGatewaySettings((snapshot) => snapshot)
      const disabled = !state.writable

      const valueField = (field, label, hint, options) => React.createElement(primitives.SettingsValueField, {
        id: `plugin-config-1024-${field}`,
        label: t(label),
        hint: t(hint),
        overriddenLabel: t('overridden'),
        resetLabel: t('reset'),
        invalidLabel: t((options && options.invalidLabel) || 'invalidNumber'),
        disabled,
        ...(options && options.numeric ? { numeric: true } : {}),
        ...(options && options.placeholder ? { placeholder: options.placeholder } : {}),
        ...state[field],
        onEdit: (text) => edit(field, text),
        onReset: () => resetField(field),
      })

      return React.createElement(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        React.createElement(
          'header',
          { style: { display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 } },
          React.createElement(
            'h2',
            { style: { margin: 0, fontSize: '20px', lineHeight: '27px', fontWeight: 550, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            React.createElement('img', {
              src: NEXAUDIT_ICON_DATA_URL,
              alt: '',
              width: 18,
              height: 18,
              style: { width: '18px', height: '18px', borderRadius: '4px', objectFit: 'cover', display: 'block', flex: 'none' },
            }),
            t('title'),
            React.createElement(PluginVersionBadge, { t }),
          ),
          React.createElement('p', { style: { margin: 0, fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)' } }, t('description')),
        ),
        React.createElement(
          primitives.SettingsForm,
          { labels: formLabels(t), state, onSave: save, onDiscard: discard },
          React.createElement('p', { style: { margin: 0, fontSize: '12px', lineHeight: 1.5, opacity: 0.7 } }, t('ssoNote')),
          valueField('baseUrl', 'baseUrl', 'baseUrlHint', {}),
          React.createElement(primitives.SettingsSecretField, {
            id: 'plugin-config-1024-apiKey',
            label: t('apiKey'),
            hint: t('apiKeyHint'),
            text: state.apiKey.text,
            configured: state.apiKeyConfigured,
            stateLabel: t(state.apiKeyConfigured ? 'configured' : 'notConfigured'),
            disabled,
            onEdit: (text) => edit('apiKey', text),
          }),
          React.createElement(primitives.SettingsValueField, {
            id: 'plugin-config-1024-channelKey',
            label: t('channelKey'),
            hint: t('channelKeyHint'),
            overriddenLabel: t('overridden'),
            resetLabel: t('reset'),
            text: 'openapi',
            overridden: false,
            invalid: false,
            disabled: true,
            onEdit: () => {},
            onReset: () => {},
          }),
          valueField('timeoutMs', 'timeoutMs', 'timeoutMsHint', { numeric: true, placeholder: '300000' }),
          React.createElement(ToggleField, {
            t,
            id: 'plugin-config-1024-includeReasoning',
            label: t('includeReasoning'),
            hint: t('includeReasoningHint'),
            disabled,
            ...state.includeReasoning,
            onEdit: (text) => edit('includeReasoning', text),
            onReset: () => resetField('includeReasoning'),
          }),
          React.createElement(ToggleField, {
            t,
            id: 'plugin-config-1024-includeThinking',
            label: t('includeThinking'),
            hint: t('includeThinkingHint'),
            disabled,
            ...state.includeThinking,
            onEdit: (text) => edit('includeThinking', text),
            onReset: () => resetField('includeThinking'),
          }),
          React.createElement(ToggleField, {
            t,
            id: 'plugin-config-1024-useSsoAuthCredential',
            label: t('useSsoAuthCredential'),
            hint: t('useSsoAuthCredentialHint'),
            disabled,
            ...state.useSsoAuthCredential,
            onEdit: (text) => edit('useSsoAuthCredential', text),
            onReset: () => resetField('useSsoAuthCredential'),
          }),
        ),
      )
    }

    // ------------------------------------------------------------ chat page

    const CHAT_API = '/api/nexaudit/chat'
    const CHAT_TAB_ID = '@local/NexAudit-CatPawStudio/chat'
    const CHAT_KIND = 'nexaudit-chat'
    const NEXAUDIT_ICON_DATA_URL = 'data:image/png;base64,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'
    const chatH = React.createElement
    const CHAT_TYPING_CSS = '@keyframes nexaudit-typing-pulse{0%,80%,100%{transform:scale(.7);opacity:.35}40%{transform:scale(1);opacity:1}}.nexaudit-typing-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor;animation:nexaudit-typing-pulse 1.2s infinite ease-in-out}'

    /** @param {string} action @param {{ method?: string, body?: any, form?: FormData, signal?: AbortSignal, query?: Record<string, string | number> }} [options] */
    async function chatApi(action, options = {}) {
      const params = new URLSearchParams({ action, ...(options.query || {}) })
      const init = {
        method: options.method || 'GET',
        credentials: 'same-origin',
        signal: options.signal,
      }
      if (options.form !== undefined) {
        init.body = options.form
      } else if (options.body !== undefined) {
        init.headers = { 'Content-Type': 'application/json' }
        init.body = JSON.stringify(options.body)
      }
      const response = await fetch(`${CHAT_API}?${params.toString()}`, init)
      let payload
      try { payload = await response.json() } catch { payload = undefined }
      if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`)
      return payload
    }

    function readChatLocal(identityKey) {
      try {
        return JSON.parse(localStorage.getItem(`nexaudit.chat.v1.${identityKey}`) || '{}') || {}
      } catch {
        return {}
      }
    }

    function writeChatLocal(identityKey, value) {
      try {
        localStorage.setItem(`nexaudit.chat.v1.${identityKey}`, JSON.stringify(value))
      } catch {
        // storage may be unavailable; chat still works in memory
      }
    }

    function chatStatusLabel(t, status) {
      if (status === 'running' || status === 'streaming') return t('chatRunning')
      if (status === 'failed') return t('chatFailed')
      if (status === 'cancelled') return t('chatCancelled')
      if (status === 'completed') return t('chatCompleted')
      return ''
    }

    function parseChatTime(value) {
      if (typeof value === 'number' && Number.isFinite(value)) return value
      if (typeof value === 'string' && value !== '') {
        const parsed = Date.parse(value.includes('T') ? value : value.replace(' ', 'T'))
        if (Number.isFinite(parsed)) return parsed
      }
      return 0
    }

    function sortChatConversations(list) {
      return list.slice().sort((a, b) => parseChatTime(b.updatedAt) - parseChatTime(a.updatedAt))
    }

    function ChatAvatar({ role }) {
      const isAssistant = role === 'assistant'
      const size = 26
      return chatH('span', {
        'aria-hidden': 'true',
        style: {
          width: `${size}px`, height: `${size}px`, flex: '0 0 auto', borderRadius: '50%',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          background: isAssistant ? 'var(--dsw-alias-brand-primary, #708FF8)' : 'var(--dsw-alias-bg-secondary, rgba(127,127,127,0.18))',
          color: isAssistant ? '#fff' : 'var(--dsw-alias-label-secondary, currentColor)',
          overflow: 'hidden',
        },
      }, isAssistant
        ? chatH('img', { src: NEXAUDIT_ICON_DATA_URL, alt: '', style: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' } })
        : chatH('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none' },
          chatH('circle', { cx: 12, cy: 8, r: 3.6, stroke: 'currentColor', strokeWidth: 1.8 }),
          chatH('path', { d: 'M4.8 20c.7-4 3.4-6 7.2-6s6.5 2 7.2 6', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' })))
    }

    function TypingIndicator({ t }) {
      return chatH('div', { role: 'status', 'aria-label': t('chatRunning'), style: { display: 'inline-flex', alignItems: 'center', gap: '4px', height: '22px', opacity: 0.65 } },
        [0, 1, 2].map((index) => chatH('span', {
          key: index,
          className: 'nexaudit-typing-dot',
          style: { animationDelay: `${index * 0.15}s` },
        })))
    }

    function mapHistoryToolCall(tool) {
      return {
        key: tool.toolCallId || tool.toolName || 'tool',
        toolName: tool.toolName || '',
        status: tool.status || 'unknown',
        content: tool.content || '',
        parameters: tool.parameters || '',
      }
    }

    function applyRealtimeFrame(previous, frame) {
      const messages = previous.slice()
      let index = messages.length - 1
      while (index >= 0 && messages[index].role !== 'assistant') index -= 1
      if (index < 0) {
        messages.push({ id: `live-assistant-${Date.now()}`, role: 'assistant', content: '', thinking: '', toolCalls: [], status: 'streaming' })
        index = messages.length - 1
      }
      const current = { ...messages[index], toolCalls: messages[index].toolCalls.slice() }
      if (frame.type === 'delta') {
        current.content = typeof frame.content === 'string' ? frame.content : ''
        current.status = 'streaming'
      } else if (frame.type === 'thinking' || frame.type === 'reasoning') {
        if (typeof frame.content === 'string') current.thinking = frame.content
      } else if (frame.type === 'tool') {
        const extension = frame.extension && typeof frame.extension === 'object' ? frame.extension : {}
        const toolName = typeof extension.toolName === 'string' ? extension.toolName : ''
        const key = extension.toolCallId || extension.id || toolName || `tool-${current.toolCalls.length}`
        const rawStatus = typeof extension.status === 'string' ? extension.status.toLowerCase() : ''
        const status = ['done', 'completed', 'success', 'succeeded'].includes(rawStatus)
          ? 'done'
          : ['failed', 'error'].includes(rawStatus) ? 'failed' : 'running'
        const content = typeof frame.content === 'string' ? frame.content : ''
        const parameters = extension.parameters !== undefined ? extension.parameters : ''
        const existing = current.toolCalls.find((tool) => tool.key === key)
        if (existing) {
          existing.toolName = toolName || existing.toolName
          existing.status = status
          existing.content = content || existing.content
          existing.parameters = parameters !== '' ? parameters : existing.parameters
        } else {
          current.toolCalls.push({ key, toolName, status, content, parameters })
        }
      }
      messages[index] = current
      return messages
    }

    async function readEventStream(after, signal, onEvent) {
      const response = await fetch(`/api/nexaudit/events?after=${encodeURIComponent(String(after))}`, {
        headers: { Accept: 'text/event-stream' },
        credentials: 'same-origin',
        signal,
      })
      if (!response.ok || response.body === null) {
        let message = `HTTP ${response.status}`
        try {
          const payload = await response.json()
          if (payload?.error) message = payload.error
        } catch {
          // ignore
        }
        throw new Error(message)
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let separator
          while ((separator = buffer.indexOf('\n\n')) !== -1) {
            const raw = buffer.slice(0, separator)
            buffer = buffer.slice(separator + 2)
            let data = ''
            for (const line of raw.split(/\r?\n/)) {
              if (line.startsWith('data:')) data += line.slice(5).trim()
            }
            if (data !== '') {
              try { onEvent(JSON.parse(data)) } catch { /* ignore malformed event */ }
            }
          }
        }
      } finally {
        try { await reader.cancel() } catch { /* ignore */ }
      }
    }

    function NexAuditGuideIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 22
      return chatH('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
        chatH('circle', { cx: 12, cy: 12, r: 9, fill: 'none', stroke: '#708FF8', strokeWidth: 2 }),
        chatH('path', { d: 'M8 10.5h8M8 14h5', stroke: '#708FF8', strokeWidth: 2, strokeLinecap: 'round' }))
    }

    function NexAuditGuideEntry(props) {
      const { t, openChat, useTabInfo } = props
      const info = typeof useTabInfo === 'function' ? useTabInfo() : undefined
      const tabId = info?.tab?.id
      return chatH('button', {
        type: 'button',
        onClick: () => openChat(tabId !== undefined ? { replaceTab: tabId } : {}),
        style: {
          display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px',
          width: '100%', padding: '10px 12px', border: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.25))',
          borderRadius: '8px', background: 'var(--dsw-alias-bg-secondary, rgba(127,127,127,0.06))',
          color: 'inherit', cursor: 'pointer', textAlign: 'left',
        },
      },
      chatH('span', { style: { fontSize: '13px', fontWeight: 600 } }, t('chatTitle')),
      chatH('span', { style: { fontSize: '12px', opacity: 0.7 } }, t('chatGuideDesc')))
    }

    function NexAuditChatTab(props) {
      const t = props.t
      const [identityKey, setIdentityKey] = React.useState('')
      const [conversations, setConversations] = React.useState([])
      const [selectedId, setSelectedId] = React.useState(null)
      const [messages, setMessages] = React.useState([])
      const [input, setInput] = React.useState('')
      const [pendingImages, setPendingImages] = React.useState([])
      const [uploading, setUploading] = React.useState(false)
      const [sending, setSending] = React.useState(false)
      const [error, setError] = React.useState('')
      const [historyLoading, setHistoryLoading] = React.useState(false)
      const [messagePage, setMessagePage] = React.useState(1)
      const [messagePages, setMessagePages] = React.useState(1)
      const [listPage, setListPage] = React.useState(1)
      const [listPages, setListPages] = React.useState(1)
      const [historyLoaded, setHistoryLoaded] = React.useState(false)
      const [listLoading, setListLoading] = React.useState(false)
      const [listHasMore, setListHasMore] = React.useState(false)
      const [listCollapsed, setListCollapsed] = React.useState(() => {
        try {
          return localStorage.getItem('nexaudit.chat.listCollapsed') === '1'
        } catch {
          return false
        }
      })
      const [renamingId, setRenamingId] = React.useState(null)
      const [renameText, setRenameText] = React.useState('')
      const [renameSource, setRenameSource] = React.useState(null)
      const [confirmRemoveId, setConfirmRemoveId] = React.useState(null)
      const identityRef = React.useRef('')
      const selectedRef = React.useRef(null)
      const localRef = React.useRef({ titles: {}, hidden: [], drafts: {} })
      const lastSeqRef = React.useRef(0)
      const handleEventRef = React.useRef(null)
      const messagesRef = React.useRef([])
      messagesRef.current = messages

      const persistLocal = () => {
        if (identityRef.current !== '') writeChatLocal(identityRef.current, localRef.current)
      }

      const mergeLocalTitle = (item) => {
        const titles = localRef.current.titles || {}
        return { ...item, title: titles[item.id] || item.title || '' }
      }

      const mergeConversations = (incoming) => {
        const titles = localRef.current.titles || {}
        const hidden = new Set(localRef.current.hidden || [])
        setConversations((previous) => {
          const map = new Map(previous.map((item) => [item.id, item]))
          for (const item of incoming) {
            if (item === null || typeof item !== 'object' || typeof item.id !== 'string') continue
            const existing = map.get(item.id) || {}
            map.set(item.id, { ...existing, ...item, title: titles[item.id] || item.title || existing.title || '' })
          }
          return sortChatConversations([...map.values()].filter((item) => !hidden.has(item.id)))
        })
      }

      const loadMessages = async (id, page = 1, prepend = false) => {
        if (typeof id !== 'string' || id === '' || id.startsWith('draft-')) {
          if (!prepend) {
            setMessages([])
            setMessagePage(1)
            setMessagePages(1)
          }
          return
        }
        setHistoryLoading(true)
        try {
          const data = await chatApi('messages', { query: { conversationId: id, page, size: 20 } })
          const mapped = (data.messages || []).map((message) => ({
            id: `hist-${message.id}`,
            role: message.role,
            content: message.content || '',
            thinking: '',
            toolCalls: (message.toolCalls || []).map(mapHistoryToolCall),
            status: 'done',
            images: Array.isArray(message.images) ? message.images : [],
            model: message.model || '',
          }))
          setMessages((previous) => prepend ? [...mapped, ...previous] : mapped)
          setMessagePage(page)
          setMessagePages(data.pages || 1)
          if (!prepend && selectedRef.current === id) {
            const firstUser = mapped.find((message) => message.role === 'user' && message.content.trim() !== '')
            if (firstUser && !(localRef.current.titles || {})[id]) {
              const title = firstUser.content.trim().replace(/\s+/g, ' ').slice(0, 40)
              localRef.current.titles = { ...(localRef.current.titles || {}), [id]: title }
              persistLocal()
              setConversations((previous) => previous.map((item) => item.id === id ? { ...item, title: item.title || title } : item))
            }
          }
        } catch (cause) {
          setError(`${t('chatHistoryLoadFailed')}: ${cause instanceof Error ? cause.message : String(cause)}`)
        } finally {
          setHistoryLoading(false)
        }
      }

      const selectConversation = (id) => {
        selectedRef.current = id
        setSelectedId(id)
        setRenamingId(null)
        setRenameText('')
        setRenameSource(null)
        setConfirmRemoveId(null)
        setError('')
        setMessages([])
        setMessagePage(1)
        setMessagePages(1)
        if (id !== null) void loadMessages(id)
      }

      const reloadList = async (page = 1, append = false) => {
        setListLoading(true)
        try {
          const data = await chatApi('list', { query: { page, size: 20, days: 30 } })
          if (page === 1) {
            if (typeof data.identityKey === 'string' && data.identityKey !== identityRef.current) {
              const hadIdentity = identityRef.current !== ''
              identityRef.current = data.identityKey
              setIdentityKey(data.identityKey)
              localRef.current = readChatLocal(data.identityKey)
              // First identity bootstrap must not wipe a conversation the user
              // already started while the identity request was still in flight.
              // Only a real identity transition (an old identity exists and
              // differs) clears the previous account's local view.
              if (hadIdentity) {
                setConversations([])
                selectedRef.current = null
                setSelectedId(null)
                setMessages([])
              }
            }
            mergeConversations((data.conversations || []).map(mergeLocalTitle))
            setListPage(1)
            setListPages(data.pages || 1)
            setListHasMore(typeof data.hasMore === 'boolean' ? data.hasMore : (data.pages || 1) > 1)
            setHistoryLoaded(true)
          } else if (append) {
            mergeConversations((data.conversations || []).map(mergeLocalTitle))
            setListPage(page)
            setListPages(data.pages || page)
            setListHasMore(typeof data.hasMore === 'boolean' ? data.hasMore : page < (data.pages || page))
          }
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setListLoading(false)
        }
      }

      const handleEvent = (event) => {
        if (event === null || typeof event !== 'object') return
        if (typeof event.seq === 'number' && event.seq > lastSeqRef.current) lastSeqRef.current = event.seq
        if (event.type === 'turn-start') {
          if (selectedRef.current === null && typeof event.conversationId === 'string') {
            selectedRef.current = event.conversationId
            setSelectedId(event.conversationId)
          }
          if (event.conversation) mergeConversations([event.conversation])
          return
        }
        if (event.type === 'conversation-updated') {
          if (event.conversation) mergeConversations([event.conversation])
          if (event.oldId && selectedRef.current === event.oldId && typeof event.conversationId === 'string') {
            selectedRef.current = event.conversationId
            setSelectedId(event.conversationId)
          }
          if (typeof event.oldId === 'string') {
            setConversations((previous) => previous.filter((item) => item.id !== event.oldId))
          }
          return
        }
        if (event.conversationId !== selectedRef.current) return
        if (event.type === 'frame') {
          setMessages((previous) => applyRealtimeFrame(previous, event.frame))
          return
        }
        if (event.type === 'turn-end') {
          const status = event.status === 'failed' ? 'failed' : event.status === 'cancelled' ? 'cancelled' : 'completed'
          setMessages((previous) => {
            const next = previous.slice()
            let index = next.length - 1
            while (index >= 0 && next[index].role !== 'assistant') index -= 1
            if (index >= 0) next[index] = { ...next[index], status, error: event.error || next[index].error || '' }
            return next
          })
          if (event.error) setError(`${t('chatError')}: ${event.error}`)
          setConversations((previous) => previous.map((item) => item.id === event.conversationId ? { ...item, status, updatedAt: Date.now() } : item))
        }
      }
      handleEventRef.current = handleEvent

      React.useEffect(() => {
        let cancelled = false
        const loadIdentity = async () => {
          try {
            const data = await chatApi('identity')
            if (cancelled) return
            if (typeof data.identityKey === 'string' && data.identityKey !== identityRef.current) {
              identityRef.current = data.identityKey
              setIdentityKey(data.identityKey)
              localRef.current = readChatLocal(data.identityKey)
            }
          } catch {
            // Do not load history on mount; the first explicit action will surface SSO/config errors.
          }
        }
        void loadIdentity()
        return () => { cancelled = true }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      React.useEffect(() => {
        let stopped = false
        const controller = new AbortController()
        const run = async () => {
          while (!stopped) {
            try {
              await readEventStream(lastSeqRef.current, controller.signal, (event) => handleEventRef.current?.(event))
            } catch (cause) {
              if (stopped || controller.signal.aborted) return
              await new Promise((resolve) => setTimeout(resolve, 1500))
            }
          }
        }
        void run()
        return () => {
          stopped = true
          controller.abort()
        }
      }, [])

      const idle = !messages.some((message) => message.role === 'assistant' && message.status === 'streaming')
      const selectedConversation = conversations.find((item) => item.id === selectedId)
      const disabledSend = sending || uploading || !idle || (input.trim() === '' && pendingImages.length === 0)

      const sendMessage = async () => {
        if (disabledSend) return
        const text = input.trim()
        const images = pendingImages.filter((item) => typeof item.url === 'string' && item.url !== '')
        if (text === '' && images.length === 0) {
          setError(t('chatInputEmpty'))
          return
        }
        setError('')
        const userId = `optimistic-user-${Date.now()}`
        const assistantId = `optimistic-assistant-${Date.now()}`
        setMessages((previous) => [
          ...previous,
          { id: userId, role: 'user', content: text, images: images.map((item) => item.url), status: 'done', toolCalls: [] },
          { id: assistantId, role: 'assistant', content: '', thinking: '', toolCalls: [], status: 'streaming', images: [] },
        ])
        setInput('')
        setPendingImages([])
        setSending(true)
        try {
          const result = await chatApi('send', {
            method: 'POST',
            body: {
              ...(selectedRef.current !== null ? { conversationId: selectedRef.current } : {}),
              message: text,
              images: images.map((item) => item.url),
            },
          })
          if (selectedRef.current === null && typeof result.conversationId === 'string') {
            selectedRef.current = result.conversationId
            setSelectedId(result.conversationId)
          }
        } catch (cause) {
          setMessages((previous) => previous.filter((message) => message.id !== userId && message.id !== assistantId))
          setError(`${t('chatSendFailed')}: ${cause instanceof Error ? cause.message : String(cause)}`)
        } finally {
          setSending(false)
        }
      }

      const stopTurn = async () => {
        if (selectedRef.current === null) return
        try {
          await chatApi('cancel', { method: 'POST', body: { conversationId: selectedRef.current } })
        } catch (cause) {
          setError(`${t('chatStopFailed')}: ${cause instanceof Error ? cause.message : String(cause)}`)
        }
      }

      const chooseImages = async (event) => {
        const files = Array.from(event.target.files || [])
        event.target.value = ''
        if (files.length === 0) return
        setUploading(true)
        setError('')
        for (const file of files) {
          const preview = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : ''
          try {
            const form = new FormData()
            form.append('file', file)
            const result = await chatApi('upload', { method: 'POST', form })
            setPendingImages((previous) => [...previous, { preview, url: result.url, name: file.name || 'image' }])
          } catch (cause) {
            if (preview !== '') URL.revokeObjectURL(preview)
            setError(cause instanceof Error ? cause.message : String(cause))
          }
        }
        setUploading(false)
      }

      const removePendingImage = (index) => {
        setPendingImages((previous) => {
          const next = previous.slice()
          const [removed] = next.splice(index, 1)
          if (removed?.preview && typeof URL !== 'undefined') URL.revokeObjectURL(removed.preview)
          return next
        })
      }

      const startRename = (item, source = 'list') => {
        setRenamingId(item.id)
        setRenameText(item.title || '')
        setRenameSource(source)
        setConfirmRemoveId(null)
      }

      const finishRename = (item) => {
        const title = renameText.trim().slice(0, 80)
        if (title !== '') {
          localRef.current.titles = { ...(localRef.current.titles || {}), [item.id]: title }
          persistLocal()
          setConversations((previous) => previous.map((entry) => entry.id === item.id ? { ...entry, title } : entry))
        }
        setRenamingId(null)
        setRenameText('')
        setRenameSource(null)
      }

      const cancelRename = () => {
        setRenamingId(null)
        setRenameText('')
        setRenameSource(null)
      }

      const toggleListCollapsed = () => {
        setListCollapsed((previous) => {
          const next = !previous
          try {
            localStorage.setItem('nexaudit.chat.listCollapsed', next ? '1' : '0')
          } catch {
            // preference stays in memory when storage is unavailable
          }
          return next
        })
      }

      const removeConversation = async (item) => {
        setConfirmRemoveId(null)
        const running = item.status === 'running'
        if (running) {
          try { await chatApi('cancel', { method: 'POST', body: { conversationId: item.id } }) } catch { /* hide anyway */ }
        }
        const hidden = new Set(localRef.current.hidden || [])
        hidden.add(item.id)
        localRef.current.hidden = [...hidden]
        persistLocal()
        setConversations((previous) => previous.filter((entry) => entry.id !== item.id))
        if (selectedRef.current === item.id) selectConversation(null)
      }

      const rowButtonStyle = (selected) => ({
        display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px',
        flex: '1 1 auto', minWidth: 0, overflow: 'hidden',
        textAlign: 'left', padding: '8px 10px', borderRadius: '6px', cursor: 'pointer',
        border: '1px solid transparent',
        background: selected ? 'var(--dsw-alias-bg-active, rgba(127,127,127,0.16))' : 'transparent',
        color: 'inherit', fontSize: '12px',
      })

      const markdownLabels = {
        code: {
          copyLabel: t('mdCopy'),
          copiedLabel: t('mdCopied'),
          toolbarLabels: {
            codeLabel: t('mdCode'),
            wrapLabel: t('mdWrap'),
            unwrapLabel: t('mdUnwrap'),
          },
        },
        footnotes: '',
      }

      const renderAssistantText = (text) => {
        const MarkdownText = markdownPrimitives?.MarkdownText || primitives.MarkdownText
        if (MarkdownText !== undefined && MarkdownText !== null) {
          return chatH(MarkdownText, { text, labels: markdownLabels })
        }
        return chatH('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '13px', lineHeight: 1.55 } }, text)
      }

      const renderMessage = (message, index) => {
        if (message.role === 'user') {
          return chatH('div', { key: message.id || index, style: { alignSelf: 'flex-end', maxWidth: '92%', display: 'flex', flexDirection: 'row-reverse', alignItems: 'flex-start', gap: '8px' } },
            chatH(ChatAvatar, { role: 'user' }),
            chatH('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-end', minWidth: 0 } },
              (message.images || []).length > 0 && chatH('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', justifyContent: 'flex-end' } },
                (message.images || []).map((url, i) => chatH('img', { key: `${url}-${i}`, src: url, alt: '', style: { maxWidth: '120px', maxHeight: '120px', borderRadius: '6px', objectFit: 'cover' } }))),
              message.content !== '' && chatH('div', { style: { padding: '8px 10px', borderRadius: '10px', background: 'var(--dsw-alias-bg-tertiary, rgba(127,127,127,0.16))', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '13px', lineHeight: 1.5 } }, message.content)))
        }
        if (message.role === 'assistant') {
          const statusText = chatStatusLabel(t, message.status)
          return chatH('div', { key: message.id || index, style: { alignSelf: 'flex-start', width: '100%', display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: '8px' } },
            chatH(ChatAvatar, { role: 'assistant' }),
            chatH('div', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '6px' } },
              message.thinking !== '' && chatH('details', { style: { fontSize: '12px', opacity: 0.85 } },
                chatH('summary', { style: { cursor: 'pointer' } }, t('chatThinking')),
                chatH('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: '4px', lineHeight: 1.5 } }, message.thinking)),
              (message.toolCalls || []).length > 0 && chatH('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                (message.toolCalls || []).map((tool, i) => chatH('details', {
                  key: tool.key || i,
                  style: { border: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.25))', borderRadius: '6px', padding: '4px 8px', fontSize: '12px' },
                },
                chatH('summary', { style: { cursor: 'pointer' } }, `${tool.toolName || 'tool'} · ${tool.status || ''}`),
                tool.parameters !== '' && chatH('pre', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: '4px 0', opacity: 0.8 } }, typeof tool.parameters === 'string' ? tool.parameters : JSON.stringify(tool.parameters)),
                tool.content !== '' && chatH('pre', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: '4px 0', opacity: 0.8 } }, tool.content)))),
              (message.content !== '' || message.status === 'streaming') && (message.content !== '' ? renderAssistantText(message.content) : chatH(TypingIndicator, { t })),
              message.error && chatH('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-color-danger, #c44)' } }, message.error),
              statusText !== '' && chatH('div', { style: { fontSize: '11px', opacity: 0.6 } }, statusText)))
        }
        return chatH('div', { key: message.id || index, style: { fontSize: '12px', opacity: 0.7, whiteSpace: 'pre-wrap' } }, message.content)
      }

      return chatH('div', { style: { display: 'flex', flexDirection: 'row-reverse', height: '100%', minHeight: 0, width: '100%' } },
        chatH('style', null, CHAT_TYPING_CSS),
        !listCollapsed && chatH('div', { style: { width: '190px', flexShrink: 0, borderLeft: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.22))', display: 'flex', flexDirection: 'column', minHeight: 0 } },
          chatH('div', { style: { padding: '8px', display: 'flex', flexDirection: 'column', gap: '4px' } },
            chatH('button', {
              type: 'button',
              onClick: () => selectConversation(null),
              style: { width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.3))', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px' },
            }, `＋ ${t('chatNew')}`),
            !historyLoaded && chatH('button', {
              type: 'button',
              disabled: listLoading,
              onClick: () => { void reloadList(1, false) },
              style: { width: '100%', padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.2))', background: 'transparent', color: 'inherit', cursor: listLoading ? 'default' : 'pointer', fontSize: '12px', opacity: listLoading ? 0.6 : 0.85 },
            }, listLoading ? t('chatLoading') : t('chatLoadHistory')),
            historyLoaded && listHasMore && chatH('button', {
              type: 'button',
              disabled: listLoading,
              onClick: () => { void reloadList(listPage + 1, true) },
              style: { width: '100%', padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.2))', background: 'transparent', color: 'inherit', cursor: listLoading ? 'default' : 'pointer', fontSize: '12px', opacity: listLoading ? 0.6 : 0.85 },
            }, listLoading ? t('chatLoading') : t('chatLoadMore'))),
          chatH('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '0 6px 8px', display: 'flex', flexDirection: 'column', gap: '2px' } },
            conversations.length === 0 && chatH('div', { style: { padding: '8px', fontSize: '12px', opacity: 0.6 } }, historyLoaded ? t('chatNoHistory') : t('chatNoConversations')),
            conversations.map((item) => chatH('div', { key: item.id, style: { display: 'flex', alignItems: 'center', gap: '2px', minWidth: 0 } },
              renamingId === item.id && renameSource === 'list'
                ? chatH('div', { style: { display: 'flex', alignItems: 'center', gap: '2px', flex: 1, minWidth: 0 } },
                  chatH('input', {
                    value: renameText,
                    autoFocus: true,
                    onChange: (event) => setRenameText(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') { event.preventDefault(); finishRename(item) }
                      if (event.key === 'Escape') { event.preventDefault(); cancelRename() }
                    },
                    style: { flex: 1, minWidth: 0, fontSize: '12px', padding: '3px 5px', borderRadius: '4px', border: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.35))', background: 'transparent', color: 'inherit' },
                  }),
                  chatH('button', { type: 'button', title: t('chatConfirm'), onClick: () => finishRename(item), style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '11px', opacity: 0.8 } }, '✓'),
                  chatH('button', { type: 'button', title: t('chatCancel'), onClick: cancelRename, style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '11px', opacity: 0.8 } }, '✕'))
                : chatH('button', {
                  type: 'button',
                  onClick: () => selectConversation(item.id),
                  style: rowButtonStyle(item.id === selectedId),
                },
                chatH('span', { style: { fontSize: '12px', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' } }, item.title || t('chatNoTitle')),
                chatH('span', { style: { fontSize: '11px', opacity: 0.6 } }, chatStatusLabel(t, item.status))),
              !(renamingId === item.id && renameSource === 'list') && chatH('button', { type: 'button', title: t('chatRename'), onClick: () => startRename(item, 'list'), style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', opacity: 0.6, fontSize: '11px' } }, '✎'),
              !(renamingId === item.id && renameSource === 'list') && (confirmRemoveId === item.id
                ? chatH('span', { style: { display: 'flex', gap: '2px', flexShrink: 0 } },
                  chatH('button', { type: 'button', title: item.status === 'running' ? t('chatRemoveRunningConfirm') : t('chatRemove'), onClick: () => { void removeConversation(item) }, style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '11px' } }, t('chatConfirm')),
                  chatH('button', { type: 'button', onClick: () => setConfirmRemoveId(null), style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '11px' } }, t('chatCancel')))
                : chatH('button', { type: 'button', title: t('chatRemove'), onClick: () => { setRenamingId(null); setConfirmRemoveId(item.id) }, style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', opacity: 0.6, fontSize: '11px' } }, '×'))),
            listHasMore && chatH('button', {
              type: 'button',
              disabled: listLoading,
              onClick: () => { void reloadList(listPage + 1, true) },
              style: { marginTop: '4px', padding: '4px', border: 'none', background: 'transparent', color: 'inherit', cursor: listLoading ? 'default' : 'pointer', fontSize: '12px', opacity: listLoading ? 0.5 : 0.8 },
            }, t('chatLoadMore'))))),
        chatH('div', { style: { flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' } },
          chatH('div', { style: { padding: '8px 12px', borderBottom: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.22))', display: 'flex', flexDirection: 'column', gap: '3px' } },
            chatH('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, fontSize: '13px', fontWeight: 600 } },
              renamingId === selectedId && renameSource === 'header' && selectedConversation
                ? chatH('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flex: 1, minWidth: 0 } },
                  chatH('input', {
                    value: renameText,
                    autoFocus: true,
                    onChange: (event) => setRenameText(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') { event.preventDefault(); finishRename(selectedConversation) }
                      if (event.key === 'Escape') { event.preventDefault(); cancelRename() }
                    },
                    style: { flex: 1, minWidth: 0, fontSize: '13px', padding: '3px 6px', borderRadius: '4px', border: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.35))', background: 'transparent', color: 'inherit' },
                  }),
                  chatH('button', { type: 'button', title: t('chatConfirm'), onClick: () => finishRename(selectedConversation), style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px' } }, '✓'),
                  chatH('button', { type: 'button', title: t('chatCancel'), onClick: cancelRename, style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px' } }, '✕'))
                : chatH('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } }, selectedConversation?.title || t('chatTitle')),
              !(renamingId === selectedId && renameSource === 'header') && selectedConversation && chatH('button', { type: 'button', title: t('chatRename'), onClick: () => startRename(selectedConversation, 'header'), style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', opacity: 0.6, fontSize: '12px' } }, '✎'),
              chatH('div', { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 } },
                listCollapsed && chatH('button', { type: 'button', title: t('chatNew'), onClick: () => selectConversation(null), style: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '13px', opacity: 0.75 } }, '＋'),
                selectedConversation?.status && chatH('span', { style: { fontSize: '11px', opacity: 0.65, fontWeight: 400 } }, chatStatusLabel(t, selectedConversation.status)),
                chatH('button', { type: 'button', title: listCollapsed ? t('chatShowList') : t('chatHideList'), onClick: toggleListCollapsed, style: { flexShrink: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '13px', opacity: 0.7 } }, '☰'))),
            selectedConversation && chatH('div', { style: { fontSize: '11px', fontWeight: 400, opacity: 0.65, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', wordBreak: 'break-all', lineHeight: 1.4, userSelect: 'text' }, title: selectedConversation.conversationId || '' }, `${t('chatConversationId')}: ${selectedConversation.conversationId || '—'}`)),
          error !== '' && chatH('div', { style: { margin: '8px 12px 0', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--dsw-alias-color-danger, #c44)', fontSize: '12px', whiteSpace: 'pre-wrap' } }, error),
          chatH('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '10px' } },
            messagePages > 1 && messagePage < messagePages && chatH('button', {
              type: 'button',
              onClick: () => { if (selectedRef.current !== null) void loadMessages(selectedRef.current, messagePage + 1, true) },
              style: { alignSelf: 'flex-start', border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px', opacity: 0.75 },
            }, t('chatLoadMore')),
            historyLoading && chatH('div', { style: { fontSize: '12px', opacity: 0.6 } }, t('chatLoading')),
            messages.length === 0 && !historyLoading && chatH('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '13px', opacity: 0.55 } }, t('chatEmpty')),
            messages.map(renderMessage)),
          chatH('div', { style: { padding: '8px 10px 10px' } },
            chatH('div', { style: { background: 'var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1, #fff))', border: '1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-color, rgba(127,127,127,0.22)))', borderRadius: '18px', boxShadow: 'var(--dsw-shadow-lv1, 0 1px 2px rgba(0,0,0,0.04))', padding: '10px 10px 8px 12px', display: 'flex', flexDirection: 'column', gap: '6px' } },
              pendingImages.length > 0 && chatH('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                pendingImages.map((image, index) => chatH('div', { key: `${image.url}-${index}`, style: { position: 'relative', width: '44px', height: '44px' } },
                  image.preview !== '' && chatH('img', { src: image.preview, alt: '', style: { width: '44px', height: '44px', objectFit: 'cover', borderRadius: '8px' } }),
                  chatH('button', { type: 'button', title: t('chatRemoveImage'), 'aria-label': t('chatRemoveImage'), onClick: () => removePendingImage(index), style: { position: 'absolute', top: '-5px', right: '-5px', width: '16px', height: '16px', borderRadius: '50%', border: 'none', background: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.55))', color: '#fff', cursor: 'pointer', fontSize: '11px', lineHeight: '14px', padding: 0 } }, '×')))),
              uploading && chatH('div', { style: { fontSize: '11px', opacity: 0.65 } }, t('chatUploading')),
              chatH('textarea', {
                value: input,
                onChange: (event) => setInput(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    void sendMessage()
                  }
                },
                placeholder: t('chatInputPlaceholder'),
                rows: 2,
                style: { width: '100%', boxSizing: 'border-box', resize: 'none', border: 'none', outline: 'none', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: '13px', lineHeight: 1.55, minHeight: '44px', maxHeight: '160px', padding: 0, margin: 0 },
              }),
              chatH('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                chatH('label', { style: { width: '28px', height: '28px', borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: uploading || !idle ? 'default' : 'pointer', opacity: uploading || !idle ? 0.4 : 0.75, background: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.10))' }, title: t('chatUpload') },
                  chatH('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
                    chatH('rect', { x: 3.5, y: 5.5, width: 17, height: 13, rx: 2, stroke: 'currentColor', strokeWidth: 1.7 }),
                    chatH('circle', { cx: 8.5, cy: 10.5, r: 1.4, fill: 'currentColor' }),
                    chatH('path', { d: 'm5 17 4.5-4.5 3.2 3.2 2.3-2.3L19 17', stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' })),
                  chatH('input', { type: 'file', accept: 'image/*', multiple: true, disabled: uploading || !idle, onChange: (event) => { void chooseImages(event) }, style: { display: 'none' } })),
                !idle
                  ? chatH('button', { type: 'button', title: t('chatStop'), 'aria-label': t('chatStop'), onClick: () => { void stopTurn() }, style: { width: '28px', height: '28px', borderRadius: '50%', border: '1px solid var(--dsw-alias-border-color, rgba(127,127,127,0.3))', background: 'transparent', color: 'inherit', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' } },
                    chatH('span', { style: { width: '10px', height: '10px', borderRadius: '2px', background: 'currentColor', display: 'inline-block' } }))
                  : chatH('button', { type: 'button', title: t('chatSend'), 'aria-label': t('chatSend'), disabled: disabledSend, onClick: () => { void sendMessage() }, style: { width: '28px', height: '28px', borderRadius: '50%', border: 'none', background: 'var(--dsw-alias-brand-primary, #708FF8)', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: disabledSend ? 'default' : 'pointer', opacity: disabledSend ? 0.35 : 1 } },
                    chatH('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
                      chatH('path', { d: 'M12 19V5m0 0-5.5 5.5M12 5l5.5 5.5', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }))))))))
    }

    // -------------------------------------------------------------- wiring

    /** Primitives this page renders; a Host that lacks them skips the page cleanly. */
    const REQUIRED_PRIMITIVES = [
      'SettingsForm',
      'SettingsValueField',
      'SettingsSecretField',
      'SettingsFormModel',
      'settingsTextField',
      'settingsNumberField',
    ]

    exports.name = 'NexAudit-CatPawStudio'
    exports.inject = ['slots', 'locale', 'configForms', 'sidebarRight', 'sidebarRightTabs']

    exports.apply = function apply(ctx) {
      const missing = REQUIRED_PRIMITIVES.filter((key) => primitives[key] === undefined)
      if (missing.length > 0) {
        console.warn(`[NexAudit-CatPawStudio] host ui-primitives missing ${missing.join(', ')} — the settings page is not registered`)
        return
      }
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'NexAudit-CatPawStudio: dictionaries')
      const describeFace = ctx.configForms.describe()
      const controller = new GatewaySettingsController(ctx.configForms.get(ENTRY_ID), describeFace)
      ctx.effect(() => () => { controller.dispose() }, 'NexAudit-CatPawStudio: settings form')
      // Register the page only while the Host serves this entry's namespace, so
      // a profile that does not load the plugin shows no trace of the page.
      ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: ENTRY_ID,
        order: 70,
        label: () => t('title'),
        locale: NS,
        inject: () => controller.inject(),
      }, GatewaySettingsPage))), 'NexAudit-CatPawStudio: settings page')
      ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: ENTRY_ID,
        order: 70,
      }, SettingsSectionIcon)), 'NexAudit-CatPawStudio: settings icon')

      if (ctx.sidebarRight !== undefined && ctx.sidebarRightTabs !== undefined) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: CHAT_TAB_ID,
          kind: CHAT_KIND,
          title: () => t('chatTitle'),
          guide: [{ id: 'new', order: 60, title: () => t('chatTitle'), description: () => t('chatGuideDesc'), icon: NexAuditGuideIcon }],
        }), 'NexAudit-CatPawStudio: chat tab type')
        ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide.entry', () => ctx.slots.register({
          name: 'sidebar.right.tab.guide.entry', key: CHAT_TAB_ID, locale: NS,
          inject: () => ({
            openChat: (placement) => {
              ctx.sidebarRight.openTab(CHAT_KIND, placement || {})
            },
          }),
        }, NexAuditGuideEntry)), 'NexAudit-CatPawStudio: chat guide entry')
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: CHAT_TAB_ID, locale: NS,
        }, NexAuditChatTab)), 'NexAudit-CatPawStudio: chat tab body')
      }
    }

    return module.exports
  },
})
