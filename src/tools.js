/**
 * Tool definitions exposed to the DSH agent.
 *
 * Definitions are plain objects matching what `ctx.tools.register()` accepts
 * (`name`, `description`, `parameters` as raw JSON Schema,
 * `output: { schema, render }`, `execute`), so the plugin has no runtime
 * dependency on `@deepseek-ai/*` or `schemastery`.
 *
 * The definition deliberately carries no `timeoutMs`: a definition-level
 * timeout is a declaration fixed at registration, while `timeoutMs` is a
 * volatile setting the user may raise at runtime. The single authority for
 * the timeout is `chatStream`, which reads the live config and arms
 * `AbortSignal.timeout(config.timeoutMs)` on every call.
 */

import { randomBytes } from 'node:crypto'
import { assertReady } from './config.js'
import { chatStream } from './client.js'
import { apiKeyFingerprint, conversationScope, resolveIdentity, resolveRequestIdentity } from './identity.js'

/** @param {string} value */
const text = (value) => [{ type: 'text', text: value }]

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Optional text argument. Absent, null and blank all mean "omitted", so a
 * model that fills every property with "" or null gets the documented default
 * instead of a validation failure.
 * @param {unknown} value
 * @param {string} name
 * @returns {string}
 */
function optionalText(value, name) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new Error(`[NexAudit] 参数 ${name} 必须是字符串（可省略，不要传空字符串或 null）`)
  }
  return value.trim()
}

/**
 * Optional boolean argument. Absent, null and blank mean "use the plugin config";
 * 'true' / 'false' strings (which models sometimes emit) are accepted too.
 * @param {unknown} value
 * @param {string} name
 * @returns {boolean | undefined}
 */
function optionalBoolean(value, name) {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === '') return undefined
    if (normalized === 'true') return true
    if (normalized === 'false') return false
  }
  throw new Error(`[NexAudit] 参数 ${name} 必须是布尔值（可省略，不要传空字符串或 null）`)
}

/**
 * Accept the model's arguments conservatively: only strings/booleans are
 * forwarded, everything else (absent, null, blank) falls back to the plugin
 * config default. An otherwise invalid non-empty value still errors loudly.
 * @param {unknown} raw
 */
function normalizeArgs(raw) {
  const args = isRecord(raw) ? raw : {}

  const message = typeof args.message === 'string' ? args.message.trim() : ''
  if (message === '') {
    throw new Error('[NexAudit] 参数 message 必填，且必须是非空字符串')
  }

  return {
    message,
    conversationId: optionalText(args.conversationId, 'conversationId'),
    systemPrompt: optionalText(args.systemPrompt, 'systemPrompt'),
    model: optionalText(args.model, 'model'),
    includeReasoning: optionalBoolean(args.includeReasoning, 'includeReasoning'),
    newConversation: optionalBoolean(args.newConversation, 'newConversation'),
  }
}

/**
 * Render the canonical value into the text the DSH model actually reads.
 * @param {{ content: string, conversationId: string, messageId: string, model: string, traceId: string, thinking: string, elapsedMs: number, tokens: { promptTokens: number, completionTokens: number, totalTokens: number, cachedTokens: number, cacheWriteTokens: number }, toolCalls: { toolName: string, status: string, content: string }[] }} value
 */
export function renderResult(value) {
  const lines = []
  lines.push(value.content === '' ? '（NexAudit 返回了空内容）' : value.content)

  if (value.thinking !== '') {
    lines.push('', '<thinking>', value.thinking, '</thinking>')
  }

  const { promptTokens, completionTokens, totalTokens } = value.tokens
  const parts = [
    `conversationId=${value.conversationId || '-'}`,
    `model=${value.model || '-'}`,
  ]
  if (totalTokens > 0 || promptTokens > 0 || completionTokens > 0) {
    parts.push(`tokens=${promptTokens}+${completionTokens}=${totalTokens}`)
  }
  if (value.traceId !== '') parts.push(`traceId=${value.traceId}`)
  if (value.toolCalls.length > 0) {
    const names = [...new Set(value.toolCalls.map((call) => call.toolName).filter((n) => n !== ''))]
    if (names.length > 0) parts.push(`tools=${names.join(',')}`)
  }
  parts.push(`elapsed=${value.elapsedMs}ms`)

  lines.push('', '---', `[NexAudit] ${parts.join(' | ')}`)
  return text(lines.join('\n'))
}

/**
 * The DSH session id. `exec.agent.id` is the SessionId in DSH; it is used
 * directly as the default 1024 conversationId so both sides share one id.
 * Calls without an agent share the '' bucket.
 * @param {{ agent?: { id?: string } } | undefined} exec
 */
function sessionIdOf(exec) {
  return typeof exec?.agent?.id === 'string' ? exec.agent.id : ''
}

/**
 * A fresh, recognizable 1024 conversationId for `newConversation: true`:
 * derived from the DSH session id plus a random suffix so it stays visible
 * in the same namespace while never colliding with the previous conversation.
 * @param {string} sessionId
 */
function freshConversationId(sessionId) {
  return sessionId === '' ? '' : `${sessionId}-${randomBytes(4).toString('hex')}`
}

/**
 * Render the current conversation binding for the user (and the model).
 * @param {{ conversationId: string, sessionId: string }} value
 */
export function renderConversationStatus(value) {
  if (value.conversationId === '') {
    const session = value.sessionId === '' ? '无 DSH 会话标识' : `DSH 会话 ID：${value.sessionId}`
    return text(`当前 DSH 对话还没有绑定 1024 会话 ID（${session}）。下一次调用 ask_nexaudit_agent 会由 1024 新分配一个会话。`)
  }
  const sameAsSession = value.sessionId !== '' && value.conversationId === value.sessionId
  const session = value.sessionId === ''
    ? '无 DSH 会话标识'
    : `DSH 会话 ID：${value.sessionId}${sameAsSession ? '（与 1024 会话 ID 相同）' : ''}`
  return text(
    `当前 1024 会话 ID：${value.conversationId}（${session}）。`
    + '同一 DSH 对话后续调用会自动沿用这个会话；如需重新开启，请说“重新开启 1024 对话”。',
  )
}

/**
 * @param {import('./config.js').ResolvedConfig | (() => import('./config.js').ResolvedConfig)} configOrRead
 *   the resolved config, or a reader returning the latest one. DSH hands the
 *   plugin volatile config references that the settings page updates in place,
 *   so passing a reader lets each call pick up edits saved after registration.
 */
export function createTools(configOrRead, options = {}) {
  const read = typeof configOrRead === 'function' ? configOrRead : () => configOrRead
  /** @param {any} mtSso */
  const getMtSso = typeof options.getMtSso === 'function' ? options.getMtSso : () => options.mtSso
  const onAuthError = typeof options.onAuthError === 'function' ? options.onAuthError : undefined
  /**
   * Last 1024 conversationId per (identity scope + DSH session). The scope
   * includes SSO MIS, API Key fingerprint, baseUrl and channelKey, so switching
   * the SSO account or Agent never continues the previous account's conversation.
   * @type {Map<string, string>}
   */
  const lastConversationIds = new Map()
  /** @type {Map<string, string>} DSH session id -> first scope that may reuse the raw session id */
  const sessionOwners = new Map()
  /** @type {Map<string, string>} configured default conversationId -> owning scope */
  const configuredOwners = new Map()

  /** @param {string} scope @param {string} sessionId */
  const mapKey = (scope, sessionId) => `${scope}\u0000${sessionId}`

  /**
   * The DSH session id is the default 1024 conversationId for the first SSO
   * scope that uses it. A later different scope in the same process receives a
   * derived id instead, avoiding cross-account reuse of the same conversation.
   * @param {string} sessionId @param {string} scope
   */
  function sessionConversationId(sessionId, scope) {
    if (sessionId === '') return ''
    const owner = sessionOwners.get(sessionId)
    if (owner === undefined || owner === scope) {
      sessionOwners.set(sessionId, scope)
      return sessionId
    }
    return `${sessionId}-${apiKeyFingerprint(scope).slice(0, 8)}`
  }

  /**
   * A configured default conversationId is accepted only for the first scope
   * that uses it; another SSO account / Agent ignores it.
   * @param {import('./config.js').ResolvedConfig} config @param {string} scope
   */
  function configuredConversationId(config, scope) {
    const id = config.conversationId
    if (id === '') return ''
    const owner = configuredOwners.get(id)
    if (owner === undefined) {
      configuredOwners.set(id, scope)
      return id
    }
    return owner === scope ? id : ''
  }

  /**
   * @param {import('./config.js').ResolvedConfig} config @param {string} scope @param {string} sessionId
   */
  function inheritedConversationId(config, scope, sessionId) {
    return lastConversationIds.get(mapKey(scope, sessionId))
      || configuredConversationId(config, scope)
      || sessionConversationId(sessionId, scope)
  }

  return [
    {
      name: 'ask_nexaudit_agent',
      description:
        'NexAudit (灵猫): send one message to a 1024 platform Agent (Meituan internal agent platform) over its OpenAPI SSE stream '
        + 'endpoint and return the complete answer once the stream finishes. Use this when the user explicitly wants '
        + 'a 1024 Agent\'s answer, or a task is best delegated to an agent published on 1024. By default the DSH '
        + 'session id itself is sent as the 1024 conversationId (falling back to the last id 1024 returned), so '
        + 'every call in this DSH conversation continues the same 1024 conversation without passing conversationId. '
        + 'Set newConversation=true ONLY when the user explicitly asks to start a new/separate 1024 conversation.',
      parameters: {
        type: 'object',
        properties: {
          message: {
            type: 'string',
            description: 'Required. The complete message/question to send to the 1024 Agent. Self-contained: the 1024 Agent does not see this conversation.',
          },
          conversationId: {
            type: 'string',
            description: 'Optional. A specific 1024 conversationId to continue. Omit this property (do not send null or an empty string) to keep using the DSH session id as the 1024 conversationId (or the configured default / remembered id).',
          },
          systemPrompt: {
            type: 'string',
            description: 'Optional. System prompt override for this call. Omit this property (do not send null or an empty string) to use the 1024 Agent\'s own configuration.',
          },
          model: {
            type: 'string',
            description: 'Optional. Model name override. Omit this property (do not send null or an empty string) to use the 1024 Agent\'s default model.',
          },
          includeReasoning: {
            type: 'boolean',
            description: 'Optional. Set true to ask 1024 to also stream the model reasoning into the result. Omit this property (do not send null or an empty string) to use the plugin configuration (false).',
          },
          newConversation: {
            type: 'boolean',
            description: 'Optional. Set true ONLY when the user explicitly asks to start a new 1024 conversation. It forgets the remembered conversationId for this DSH conversation, ignores the DSH session id / configured default, and starts fresh with a new id derived from the DSH session id.',
          },
        },
        required: ['message'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            content: { type: 'string', description: 'The final answer text accumulated from all delta frames.' },
            conversationId: { type: 'string', description: 'Conversation id to reuse for a follow-up call; empty when 1024 did not report one.' },
            messageId: { type: 'string', description: 'Message id reported by the done frame.' },
            model: { type: 'string', description: 'Model name reported by 1024.' },
            traceId: { type: 'string', description: 'Trace id reported by 1024 for troubleshooting.' },
            thinking: { type: 'string', description: 'Collected thinking/reasoning text when enabled; otherwise empty.' },
            elapsedMs: { type: 'integer', description: 'Wall-clock duration of the SSE call in milliseconds.' },
            tokens: {
              type: 'object',
              additionalProperties: false,
              properties: {
                promptTokens: { type: 'integer' },
                completionTokens: { type: 'integer' },
                totalTokens: { type: 'integer' },
                cachedTokens: { type: 'integer' },
                cacheWriteTokens: { type: 'integer' },
              },
              required: ['promptTokens', 'completionTokens', 'totalTokens', 'cachedTokens', 'cacheWriteTokens'],
            },
            toolCalls: {
              type: 'array',
              description: 'Tool-call events the 1024 Agent emitted while answering (capped at 50).',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  toolName: { type: 'string' },
                  status: { type: 'string' },
                  content: { type: 'string' },
                },
                required: ['toolName', 'status', 'content'],
              },
            },
          },
          required: ['content', 'conversationId', 'messageId', 'model', 'traceId', 'thinking', 'elapsedMs', 'tokens', 'toolCalls'],
        },
        render: (_args, value) => renderResult(value),
      },
      /**
       * @param {unknown} rawArgs
       * @param {{ signal?: AbortSignal, agent?: { id?: string } }} [exec]
       */
      async execute(rawArgs, exec) {
        const input = normalizeArgs(rawArgs)
        const config = read()
        assertReady(config)

        const identity = await resolveRequestIdentity(getMtSso(), config, onAuthError)
        const sessionId = sessionIdOf(exec)
        const scope = conversationScope(config, identity.mis)
        const key = mapKey(scope, sessionId)

        // Priority: explicit arg > remembered (per identity scope) > configured default > DSH session id.
        const reset = input.newConversation === true
        if (reset) lastConversationIds.delete(key)
        const remembered = reset ? '' : (lastConversationIds.get(key) ?? '')
        const conversationId = reset
          ? freshConversationId(sessionId)
          : (input.conversationId || remembered || configuredConversationId(config, scope) || sessionConversationId(sessionId, scope))

        // AbortError from the caller's signal propagates untouched so the
        // registry classifies the call as aborted rather than failed.
        const value = await chatStream(
          { ...config, conversationId },
          {
            ...input,
            conversationId,
            mis: identity.mis,
            ...(identity.authCredential !== undefined ? { authCredential: identity.authCredential } : {}),
          },
          exec?.signal,
        )
        // Prefer the id 1024 reports; if it omits it (or 1024 ignored the
        // custom id), remember the id we actually sent so continuity holds.
        const effectiveId = value.conversationId || conversationId
        if (effectiveId !== '') lastConversationIds.set(key, effectiveId)
        return value
      },
    },
    {
      name: 'get_nexaudit_conversation',
      description:
        'NexAudit (灵猫): report the 1024 conversationId currently used for this DSH conversation, plus the DSH session id. By '
        + 'default the two are the same (the DSH session id is sent as the 1024 conversationId). Use this when the '
        + 'user asks which 1024 conversation/session this chat is using. It makes no network call and does not '
        + 'change the conversation.',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            conversationId: { type: 'string', description: 'The effective 1024 conversationId for this DSH conversation (same as sessionId unless overridden or configured).' },
            sessionId: { type: 'string', description: 'The DSH session id used as the default 1024 conversationId; empty for calls without an agent.' },
          },
          required: ['conversationId', 'sessionId'],
        },
        render: (_args, value) => renderConversationStatus(value),
      },
      /**
       * @param {unknown} _rawArgs
       * @param {{ signal?: AbortSignal, agent?: { id?: string } }} [exec]
       */
      async execute(_rawArgs, exec) {
        const config = read()
        const identity = await resolveIdentity(getMtSso())
        const scope = conversationScope(config, identity.mis)
        const sessionId = sessionIdOf(exec)
        return {
          conversationId: inheritedConversationId(config, scope, sessionId),
          sessionId,
        }
      },
    },
  ]
}
