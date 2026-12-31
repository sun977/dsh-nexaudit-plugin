/**
 * 1024 OpenAPI chat client (SSE stream mode).
 *
 * Calls `POST <baseUrl>/openapi-v3/react/chat/stream` with `X-API-Key` and
 * consumes the `text/event-stream` response frame by frame:
 *
 *   meta      → conversationId / traceId / model
 *   thinking  → 模型思考过程（按需收集）
 *   reasoning → 原生推理内容（需请求 includeReasoning=true，按需收集）
 *   tool      → 1024 Agent 的工具调用事件（toolName / status / 文案）
 *   delta     → 增量回答文本（请求 outputType=INCREMENTAL，逐帧拼接）
 *   audit     → 审计结果（忽略）
 *   done      → messageId 与 token 统计
 *   error     → 抛错（不把空答案静默交给模型）
 *
 * No external dependencies: only global `fetch`, `TextDecoder` and AbortSignal.
 */

import { createSseParser } from './sse.js'

export const STREAM_PATH = '/openapi-v3/react/chat/stream'
/** Upper bounds so a runaway stream cannot bloat the persisted canonical value. */
const TOOL_CALL_LIMIT = 50
const TOOL_CONTENT_LIMIT = 2000

export class GatewayError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string }} [info]
   */
  constructor(message, info = {}) {
    super(message)
    this.name = 'GatewayError'
    if (info.status !== undefined) this.status = info.status
    if (info.code !== undefined) this.code = info.code
  }
}

/**
 * Trim a response body for an error message without echoing a whole page.
 * @param {string} body
 * @param {number} [max]
 */
export function snippet(body, max = 300) {
  const collapsed = body.replace(/\s+/g, ' ').trim()
  return collapsed.length > max ? `${collapsed.slice(0, max)}…` : collapsed
}

/**
 * Extract a human-readable reason from 1024's error envelope
 * (`{ code, status, message }`); fall back to a body snippet (a gateway may
 * answer with HTML).
 * @param {string} body
 */
export function reasonOf(body) {
  try {
    const parsed = JSON.parse(body)
    if (parsed !== null && typeof parsed === 'object') {
      if (typeof parsed.message === 'string' && parsed.message !== '') return parsed.message
      if (parsed.error !== null && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
        return parsed.error.message
      }
      if (typeof parsed.error === 'string' && parsed.error !== '') return parsed.error
    }
  } catch {
    // not JSON
  }
  return snippet(body)
}

/**
 * @param {string} body
 * @returns {string | undefined}
 */
function codeOf(body) {
  try {
    const parsed = JSON.parse(body)
    if (parsed !== null && typeof parsed === 'object' && (typeof parsed.code === 'string' || typeof parsed.code === 'number')) {
      return String(parsed.code)
    }
  } catch {
    // not JSON
  }
  return undefined
}

/**
 * Build the request body for `/openapi-v3/react/chat/stream`.
 *
 * @param {import('./config.js').ResolvedConfig} config
 * @param {{ message?: string, contentList?: Array<{ type: string, content: string }>, conversationId?: string, systemPrompt?: string, model?: string, includeReasoning?: boolean, mis: string, authCredential?: { accessToken: string }, outputType?: 'INCREMENTAL' | 'REALTIME' }} input
 */
export function buildPayload(config, input) {
  /** @type {Record<string, unknown>} */
  const payload = {
    contentList: Array.isArray(input.contentList)
      ? input.contentList
      : [{ type: 'TEXT', content: input.message ?? '' }],
    mis: input.mis,
    // This plugin owns its conversation ids; never update the shared active
    // session pointer used by 1024 web / IM channels.
    persistSessionPointer: false,
    // Tool/ACP paths keep INCREMENTAL; the native chat page opts into REALTIME
    // (per-round cumulative text, overwrite display).
    outputType: input.outputType === 'REALTIME' ? 'REALTIME' : 'INCREMENTAL',
  }
  const conversationId = input.conversationId || config.conversationId
  if (conversationId) payload.conversationId = conversationId
  if (config.channelKey !== '') payload.channelKey = config.channelKey
  if (input.systemPrompt) payload.systemPrompt = input.systemPrompt
  if (input.model) payload.model = input.model
  if (input.includeReasoning ?? config.includeReasoning) payload.includeReasoning = true
  if (input.authCredential && typeof input.authCredential.accessToken === 'string' && input.authCredential.accessToken !== '') {
    payload.authCredential = { accessToken: input.authCredential.accessToken }
  }
  return payload
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function toCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/**
 * Frame accumulator: turns raw SSE `data:` strings into the canonical tool value.
 *
 * @param {{ collectThinking?: boolean }} [options]
 */
export function createAccumulator(options = {}) {
  const collectThinking = options.collectThinking === true
  const onFrame = typeof options.onFrame === 'function' ? options.onFrame : undefined

  const contentParts = []
  const thinkingParts = []
  /** @type {{ toolName: string, status: string, content: string }[]} */
  const toolCalls = []

  let conversationId = ''
  let messageId = ''
  let model = ''
  let traceId = ''
  let qid = ''
  const tokens = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 }

  /**
   * @param {string} raw
   */
  const accept = (raw) => {
    const payload = raw.trim()
    if (payload === '' || payload === '[DONE]') return
    let frame
    try {
      frame = JSON.parse(payload)
    } catch {
      // The protocol is extensible; unparseable or unknown frames are ignored.
      return
    }
    if (frame === null || typeof frame !== 'object') return
    if (onFrame !== undefined) onFrame(frame)

    switch (frame.type) {
      case 'meta': {
        if (typeof frame.conversationId === 'string' && frame.conversationId !== '') conversationId = frame.conversationId
        if (typeof frame.traceId === 'string' && frame.traceId !== '') traceId = frame.traceId
        if (typeof frame.model === 'string' && frame.model !== '') model = frame.model
        if (typeof frame.qid === 'string' && frame.qid !== '') qid = frame.qid
        break
      }
      case 'delta': {
        if (typeof frame.content === 'string' && frame.content !== '') contentParts.push(frame.content)
        break
      }
      case 'thinking': {
        if (collectThinking && typeof frame.content === 'string' && frame.content !== '') thinkingParts.push(frame.content)
        break
      }
      case 'reasoning': {
        if (collectThinking && typeof frame.content === 'string' && frame.content !== '') thinkingParts.push(frame.content)
        break
      }
      case 'tool': {
        const extension = frame.extension !== null && typeof frame.extension === 'object' ? frame.extension : {}
        if (toolCalls.length < TOOL_CALL_LIMIT) {
          const rawContent = typeof frame.content === 'string' ? frame.content : ''
          toolCalls.push({
            toolName: typeof extension.toolName === 'string' ? extension.toolName : '',
            status: typeof extension.status === 'string' ? extension.status : '',
            content: rawContent.length > TOOL_CONTENT_LIMIT ? `${rawContent.slice(0, TOOL_CONTENT_LIMIT)}…` : rawContent,
          })
        }
        break
      }
      case 'done': {
        if (typeof frame.conversationId === 'string' && frame.conversationId !== '') conversationId = frame.conversationId
        if (typeof frame.messageId === 'string' && frame.messageId !== '') messageId = frame.messageId
        if (typeof frame.model === 'string' && frame.model !== '') model = frame.model
        tokens.promptTokens = toCount(frame.promptTokens)
        tokens.completionTokens = toCount(frame.completionTokens)
        tokens.totalTokens = toCount(frame.totalTokens)
        tokens.cachedTokens = toCount(frame.cachedTokens)
        tokens.cacheWriteTokens = toCount(frame.cacheWriteTokens)
        break
      }
      case 'error': {
        const message = typeof frame.message === 'string' && frame.message !== ''
          ? frame.message
          : typeof frame.errorMessage === 'string' && frame.errorMessage !== ''
            ? frame.errorMessage
            : typeof frame.error === 'string' && frame.error !== ''
              ? frame.error
              : JSON.stringify(frame)
        const code = typeof frame.code === 'string' || typeof frame.code === 'number' ? String(frame.code) : undefined
        throw new GatewayError(`[NexAudit] 1024 返回错误帧：${message}`, { code })
      }
      case 'audit':
      default:
        // 'audit' results and unknown future frame types are ignored on purpose.
        break
    }
  }

  /**
   * @param {{ elapsedMs: number, fallbackConversationId: string }} meta
   */
  const snapshot = ({ elapsedMs, fallbackConversationId }) => ({
    content: contentParts.join(''),
    conversationId: conversationId || fallbackConversationId || '',
    messageId,
    model,
    traceId,
    thinking: thinkingParts.join(''),
    tokens: { ...tokens },
    toolCalls: toolCalls.map((call) => ({ ...call })),
    elapsedMs: Math.max(0, Math.round(elapsedMs)),
  })

  return { accept, snapshot, qid: () => qid }
}

/**
 * Describe a transport failure caused by aborts/timeouts in plain words.
 * @param {unknown} cause
 * @param {AbortSignal} combined
 */
function transportDetail(cause, combined) {
  if (cause instanceof Error) {
    if (cause.name === 'TimeoutError') return '请求超时'
    if (cause.name === 'AbortError') return combined.aborted ? '请求被中止' : cause.message
    return cause.message
  }
  return String(cause)
}

/**
 * Stream a 1024 Agent turn, invoking `onFrame` for every parsed SSE frame as
 * it arrives, and fold the frames into the same canonical value `chatStream`
 * returns. The ACP bridge uses the frame callback to forward incremental
 * updates; tool calls ignore it and read the folded value.
 *
 * @param {import('./config.js').ResolvedConfig} config
 * @param {{ message?: string, contentList?: Array<{ type: string, content: string }>, conversationId?: string, systemPrompt?: string, model?: string, includeReasoning?: boolean, mis: string, authCredential?: { accessToken: string }, outputType?: 'INCREMENTAL' | 'REALTIME' }} input
 * @param {{ onFrame?: (frame: Record<string, unknown>) => void, signal?: AbortSignal }} [options]
 */
export async function streamChat(config, input, options = {}) {
  if (typeof input.mis !== 'string' || input.mis.trim() === '') {
    throw new GatewayError('[NexAudit] 缺少用户身份 MIS，请先登录美团 SSO 后重试')
  }
  input = { ...input, mis: input.mis.trim() }
  const startedAt = Date.now()
  const timeoutSignal = AbortSignal.timeout(config.timeoutMs)
  const callerSignal = options.signal
  const combined = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal

  try {
    return await runOnce(config, input, combined, startedAt, options.onFrame)
  } catch (cause) {
    if (callerSignal?.aborted) {
      // The harness aborted the call: propagate an AbortError so the registry
      // records TOOL_ABORTED rather than a generic tool failure.
      if (cause instanceof Error && cause.name === 'AbortError') throw cause
      const aborted = new Error('The NexAudit request was aborted')
      aborted.name = 'AbortError'
      aborted.cause = cause
      throw aborted
    }
    if (timeoutSignal.aborted) {
      throw new GatewayError(`[NexAudit] 请求超时：超过 ${config.timeoutMs} ms 仍未完成`)
    }
    if (cause instanceof GatewayError) throw cause
    throw new GatewayError(`[NexAudit] 请求失败：${transportDetail(cause, combined)}`)
  }
}

/**
 * Ask a 1024 Agent and wait for the complete answer (SSE frames are consumed
 * inside this call and folded into one canonical value).
 *
 * @param {import('./config.js').ResolvedConfig} config
 * @param {{ message?: string, contentList?: Array<{ type: string, content: string }>, conversationId?: string, systemPrompt?: string, model?: string, includeReasoning?: boolean, mis: string, authCredential?: { accessToken: string }, outputType?: 'INCREMENTAL' | 'REALTIME' }} input
 * @param {AbortSignal | undefined} callerSignal
 */
export function chatStream(config, input, callerSignal) {
  return streamChat(config, input, { signal: callerSignal })
}

/**
 * @param {import('./config.js').ResolvedConfig} config
 * @param {{ message: string, conversationId?: string, systemPrompt?: string, model?: string, includeReasoning?: boolean }} input
 * @param {AbortSignal} signal
 * @param {number} startedAt
 * @param {((frame: Record<string, unknown>) => void) | undefined} onFrame
 */
async function runOnce(config, input, signal, startedAt, onFrame) {
  const url = new URL(STREAM_PATH, config.baseUrl).toString()
  const payload = buildPayload(config, input)

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
      'X-API-Key': config.apiKey,
    },
    body: JSON.stringify(payload),
    signal,
  })

  if (!response.ok) {
    let body = ''
    try {
      body = await response.text()
    } catch {
      // An error response may have no body; the status still explains enough.
    }
    const reason = reasonOf(body) || response.statusText || '请求失败'
    throw new GatewayError(`[NexAudit] HTTP ${response.status}：${reason}`, {
      status: response.status,
      code: codeOf(body),
    })
  }
  if (response.body === null) {
    throw new GatewayError('[NexAudit] 1024 返回了空响应体')
  }

  const requestReasoning = input.includeReasoning ?? config.includeReasoning
  const accumulator = createAccumulator({
    collectThinking: config.includeThinking || requestReasoning,
    onFrame,
  })
  const parser = createSseParser((data) => accumulator.accept(data))

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  try {
    let finished = false
    while (!finished) {
      const { value, done } = await reader.read()
      if (done) {
        finished = true
      } else {
        // { stream: true } keeps a multi-byte UTF-8 character split across two
        // network chunks intact until the remaining bytes arrive.
        parser.push(decoder.decode(value, { stream: true }))
      }
    }
    parser.push(decoder.decode())
    parser.end()
  } finally {
    try {
      await reader.cancel()
    } catch {
      // Already closed or errored; nothing left to release.
    }
  }

  return accumulator.snapshot({
    elapsedMs: Date.now() - startedAt,
    fallbackConversationId: input.conversationId || config.conversationId || '',
  })
}
