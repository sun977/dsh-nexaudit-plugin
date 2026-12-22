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

    /** Host Loader entry id: the settings namespace, and this page's section id. */
    const ENTRY_ID = 'NexAudit-CatPawStudio'
    /** Dictionary namespace owned by this plugin. */
    const NS = 'settings.NexAudit-CatPawStudio'

    // ---------------------------------------------------------------- copy

    const zh = {
      title: '灵猫',
      description: 'NexAudit（灵猫）：让 DSH 里的 Agent 通过 1024 OpenAPI 调用远端 1024 Agent。密钥只保存在本机 profile，由 DSH 后台写入，不会回显到页面。',
      apiKey: 'API Key',
      apiKeyHint: '在 1024 管理台 → 目标 Agent → 渠道接入 / OpenApi 生成（rmk_ 开头）。留空保存不会清除已保存的密钥；填写后保存即覆盖。',
      configured: '已配置',
      notConfigured: '未配置',
      mis: 'MIS 账号',
      misHint: '你的员工 MIS（例如 sunhaobo05），1024 用它隔离会话沙箱。',
      baseUrl: '1024 地址',
      baseUrlHint: '1024 平台地址，默认 https://1024.sankuai.com。',
      channelKey: '渠道标识（channelKey）',
      channelKeyHint: '填 openapi 走独立的 OpenAPI 渠道；填 dx 或留空表示走 1024 默认渠道。',
      timeoutMs: '调用超时（毫秒）',
      timeoutMsHint: '单次 SSE 调用的最长等待时间。',
      conversationId: '默认会话 ID（可选）',
      conversationIdHint: '留空时直接使用当前 DSH 会话 ID 作为 1024 会话 ID（两边同一个 ID，同一 DSH 对话自动沿用）；填了则优先使用这里的值。用户明确要求重新开启时会派生一个新的会话 ID。',
      includeReasoning: '返回推理内容（includeReasoning）',
      includeReasoningHint: '开启后每次调用都会要求 1024 返回 reasoning 块，并收进结果的 thinking 字段（单次调用仍可用参数覆盖）。',
      includeThinking: '收集 thinking（includeThinking）',
      includeThinkingHint: '开启后把 1024 流里的 thinking / reasoning 文本合并进结果的 thinking 字段。',
      overridden: '已覆盖',
      reset: '恢复默认',
      save: '保存',
      saving: '保存中…',
      saveFailed: 'DSH 没有接受这些值，草稿已保留供你修改。',
      readOnly: '当前 profile 的设置是只读的，无法保存。',
      unavailable: '灵猫插件尚未就绪，暂时无法配置。',
      invalidNumber: '请填数字；留空表示恢复默认值。',
      invalidChannelKey: '只能填 openapi、dx，或留空。',
    }

    const en = {
      title: 'NexAudit',
      description: 'NexAudit (灵猫): let DSH agents call remote 1024 Agents over the 1024 OpenAPI. Credentials stay in this profile and are written by the DSH Host; they are never shown back on this page.',
      apiKey: 'API Key',
      apiKeyHint: 'Mint one under your 1024 Agent → 渠道接入 / OpenApi (starts with rmk_). Saving with this box blank keeps the stored key; typing a new key replaces it.',
      configured: 'Configured',
      notConfigured: 'Not set',
      mis: 'MIS account',
      misHint: 'Your staff MIS (e.g. sunhaobo05); 1024 uses it to isolate the session sandbox.',
      baseUrl: '1024 base URL',
      baseUrlHint: 'The 1024 platform address. Defaults to https://1024.sankuai.com.',
      channelKey: 'Channel key',
      channelKeyHint: 'openapi uses the dedicated OpenAPI channel; dx or blank uses the 1024 default channel.',
      timeoutMs: 'Timeout (ms)',
      timeoutMsHint: 'How long one SSE call may wait before it is aborted.',
      conversationId: 'Default conversation id (optional)',
      conversationIdHint: 'Leave blank to use the current DSH session id directly as the 1024 conversation id (one shared id, reused across the DSH conversation); a value here overrides it. Asking for a new conversation derives a fresh id.',
      includeReasoning: 'Include reasoning (includeReasoning)',
      includeReasoningHint: 'Ask 1024 for reasoning blocks on every call and fold them into the result thinking field; a call may override this.',
      includeThinking: 'Collect thinking (includeThinking)',
      includeThinkingHint: 'Merge thinking / reasoning frames from the 1024 stream into the result thinking field.',
      overridden: 'Overridden',
      reset: 'Reset to default',
      save: 'Save',
      saving: 'Saving…',
      saveFailed: 'DSH did not accept these values; they were left for you to correct.',
      readOnly: 'This profile stores settings read-only.',
      unavailable: 'The NexAudit plugin is not ready, so it cannot be configured right now.',
      invalidNumber: 'Enter a number, or leave blank to use the default.',
      invalidChannelKey: 'Use openapi, dx, or leave blank.',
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
     * `channelKey` accepts '', 'openapi' or 'dx'. An empty draft stores the
     * empty string (the Host then omits channelKey and 1024 uses its default
     * channel) instead of clearing back to the schema default 'openapi'.
     */
    function channelKeyField() {
      return {
        field: 'channelKey',
        format: (value) => typeof value === 'string' ? value : '',
        parse: (text) => {
          const value = text.trim()
          if (value === '' || value === 'openapi' || value === 'dx') return { kind: 'set', value }
          return undefined
        },
      }
    }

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
            primitives.settingsTextField('mis'),
            channelKeyField(),
            primitives.settingsNumberField('timeoutMs'),
            primitives.settingsTextField('conversationId'),
            booleanField('includeReasoning'),
            booleanField('includeThinking'),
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
          mis: this.form.field('mis'),
          channelKey: this.form.field('channelKey'),
          timeoutMs: this.form.field('timeoutMs'),
          conversationId: this.form.field('conversationId'),
          includeReasoning: this.form.field('includeReasoning'),
          includeThinking: this.form.field('includeThinking'),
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
          'div',
          null,
          React.createElement('h2', { style: { margin: 0, fontSize: '15px', fontWeight: 600 } }, t('title')),
          React.createElement('p', { style: { margin: '4px 0 0', fontSize: '12px', lineHeight: 1.5, opacity: 0.7 } }, t('description')),
        ),
        React.createElement(
          primitives.SettingsForm,
          { labels: formLabels(t), state, onSave: save, onDiscard: discard },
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
          valueField('mis', 'mis', 'misHint', { placeholder: 'sunhaobo05' }),
          valueField('baseUrl', 'baseUrl', 'baseUrlHint', {}),
          valueField('channelKey', 'channelKey', 'channelKeyHint', { invalidLabel: 'invalidChannelKey', placeholder: 'openapi' }),
          valueField('timeoutMs', 'timeoutMs', 'timeoutMsHint', { numeric: true, placeholder: '300000' }),
          valueField('conversationId', 'conversationId', 'conversationIdHint', {}),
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
        ),
      )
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
    exports.inject = ['slots', 'locale', 'configForms']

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
    }

    return module.exports
  },
})
