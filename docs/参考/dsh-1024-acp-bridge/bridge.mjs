#!/usr/bin/env node
/**
 * 1024 ACP bridge — a zero-dependency stdio ACP agent that forwards prompts to
 * the 1024 OpenAPI v3 SSE chat endpoint (`POST /openapi-v3/react/chat/stream`).
 *
 * Wire shape: newline-delimited JSON-RPC 2.0 over stdin/stdout (ACP v1).
 * Anything diagnostic goes to stderr; stdout carries protocol frames only.
 *
 * ── Configuration priority ──────────────────────────────────────────────────
 * Environment variables (highest priority, recommended):
 *   A1024_API_KEY   — API Key (rmk_...)
 *   A1024_MIS       — 你的 user ID
 *   A1024_ENDPOINT  — full SSE endpoint (default: https://1024.sankuai.com/...)
 *   A1024_CHANNEL   — "openapi" / "dx" / ""
 *   A1024_SYS_PROMPT — system prompt override
 *   A1024_TIMEOUT    — per-turn timeout in ms (default 600000)
 *   A1024_THINKING   — "0"/"false" to disable thinking frame forwarding
 *
 * File fallback (lowest priority): ~/.1024/settings.json (or A1024_SETTINGS)
 *   {
 *     "apiKey": "rmk_...",
 *     "mis": "your-mis",
 *     "endpoint": "https://1024.sankuai.com/openapi-v3/react/chat/stream",
 *     "systemPrompt": "…",
 *     "channelKey": "openapi",
 *     "timeoutMs": 600000,
 *     "forwardThinking": true
 *   }
 *
 * In DSH Agent settings, use the "环境变量" field:
 *   A1024_API_KEY=rmk_xxxxx
 *   A1024_MIS=sunhaobo05
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

const STREAM_PATH = '/openapi-v3/react/chat/stream'
const PROTOCOL_VERSION = 1
const DEFAULT_TIMEOUT_MS = 600_000
const DEFAULT_SETTINGS_PATH = join(homedir(), '.1024', 'settings.json')

// ---------------------------------------------------------------------------
// Environment variable helpers
// ---------------------------------------------------------------------------

/** @param {string} name */
const env = (name) => (process.env[name] ?? '').trim()

const log = (message) => {
  process.stderr.write(`[1024-acp-bridge] ${message}\n`)
}

// ---------------------------------------------------------------------------
// JSON-RPC over stdio
// ---------------------------------------------------------------------------

/** @param {Record<string, unknown>} message */
const send = (message) => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}
const respond = (id, result) => send({ id, result: result ?? {} })
const respondError = (id, code, message) => send({ id, error: { code, message } })
const notify = (method, params) => send({ method, params })

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

class ConfigError extends Error {}

/**
 * Build configuration from env vars first, falling back to file config.
 *
 * Priority: environment variables > file > defaults.
 */
async function loadSettings() {
  // --- 1. Read file config (lowest priority) ---
  const fileKey = env('A1024_API_KEY')
  const fileMis = env('A1024_MIS')
  const fileEndpoint = env('A1024_ENDPOINT')

  /** @type {Record<string, unknown> | null} */
  let fileCfg = null

  if (fileKey === '' && fileMis === '' && fileEndpoint === '') {
    // No env vars — try file fallback
    const path = process.env.A1024_SETTINGS || DEFAULT_SETTINGS_PATH
    let content
    try {
      content = await readFile(path, 'utf8')
    } catch {
      // file missing — we'll fill from env below
    }
    if (content) {
      try {
        const parsed = JSON.parse(content)
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          fileCfg = parsed
        }
      } catch {
        // not valid JSON — ignore
      }
    }
  }

  // --- 2. Resolve from env vars (override file values) ---
  const text = (value) => (typeof value === 'string' ? value.trim() : '')
  const apiKey = fileKey || text(fileCfg?.apiKey)
  let endpoint = fileEndpoint || text(fileCfg?.endpoint)
  const mis = fileMis || text(fileCfg?.mis)
  const channelKey = env('A1024_CHANNEL') || text(fileCfg?.channelKey)
  const systemPrompt = env('A1024_SYS_PROMPT') || text(fileCfg?.systemPrompt)
  const timeoutRaw = env('A1024_TIMEOUT') || fileCfg?.timeoutMs
  const timeoutMs = typeof timeoutRaw === 'number' && Number.isFinite(timeoutRaw) && timeoutRaw > 0
    ? timeoutRaw
    : (typeof timeoutRaw === 'string' && /^[\d]+$/.test(timeoutRaw.trim()) ? Number(timeoutRaw) : DEFAULT_TIMEOUT_MS)
  const rawForwardThinking = env('A1024_THINKING')
  const forwardThinking = rawForwardThinking !== '0' && rawForwardThinking !== 'false' &&
    (fileCfg?.forwardThinking !== false || rawForwardThinking !== '')

  // --- 3. Validate ---
  const missing = []
  if (apiKey === '') missing.push('A1024_API_KEY (or apiKey in ~/.1024/settings.json)')
  if (mis === '') missing.push('A1024_MIS (or mis in ~/.1024/settings.json)')
  if (missing.length > 0) {
    throw new ConfigError(`配置未完成：请设置环境变量 ${missing.join(' / ')}`)
  }

  if (endpoint === '') endpoint = `https://1024.sankuai.com${STREAM_PATH}`
  if (!/^https?:\/\//i.test(endpoint)) {
    throw new ConfigError('配置无效：endpoint 需要是 http(s):// 开头的完整地址')
  }
  if (!endpoint.includes('/openapi-v3/')) {
    endpoint = endpoint.replace(/\/+$/, '') + STREAM_PATH
  }

  return {
    apiKey,
    endpoint,
    mis,
    systemPrompt,
    channelKey,
    timeoutMs,
    forwardThinking,
  }
}

// ---------------------------------------------------------------------------
// SSE parsing (same tolerances as the gateway plugin)
// ---------------------------------------------------------------------------

/**
 * @param {(data: string) => void} onEvent
 */
function createSseParser(onEvent) {
  let buffer = ''
  /** @param {string} block */
  const dispatch = (block) => {
    const dataLines = []
    for (const line of block.split(/\r?\n/)) {
      if (line === '' || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      let value = colon === -1 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'data') dataLines.push(value)
    }
    if (dataLines.length > 0) onEvent(dataLines.join('\n'))
  }
  return {
    /** @param {string} text */
    push(text) {
      buffer += text
      const separator = /\r?\n\r?\n/
      let match = separator.exec(buffer)
      while (match !== null) {
        const block = buffer.slice(0, match.index)
        buffer = buffer.slice(match.index + match[0].length)
        dispatch(block)
        match = separator.exec(buffer)
      }
    },
    end() {
      if (buffer.trim() !== '') dispatch(buffer)
      buffer = ''
    },
  }
}

/** @param {string} body */
function reasonOf(body) {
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
  const collapsed = body.replace(/\s+/g, ' ').trim()
  return collapsed.length > 300 ? `${collapsed.slice(0, 300)}…` : collapsed
}

/** @param {unknown} value */
const toCount = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/**
 * @typedef {{
 *   id: string,
 *   conversationId: string | undefined,
 *   abort: AbortController | null,
 *   busy: boolean,
 *   toolSeq: number,
 *   tools: Map<string, { id: string, status: string }>,
 * }} Session
 */

/** @type {Map<string, Session>} */
const sessions = new Map()

/** @param {string} method */
const toolCallIdForMethod = (method) => `call_${method}`

const update = (sessionId, payload) => notify('session/update', { sessionId, update: payload })
const textChunk = (sessionId, text) => update(sessionId, {
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text },
})
const thoughtChunk = (sessionId, text) => update(sessionId, {
  sessionUpdate: 'agent_thought_chunk',
  content: { type: 'text', text },
})

/** @param {string} status */
function mapToolStatus(status) {
  switch (status.toLowerCase()) {
    case 'done':
    case 'completed':
    case 'success':
    case 'succeeded':
      return 'completed'
    case 'failed':
    case 'error':
      return 'failed'
    case 'pending':
      return 'pending'
    default:
      return 'in_progress'
  }
}

/**
 * Translate one 1024 `tool` frame into an ACP tool_call / tool_call_update.
 *
 * @param {Session} session
 * @param {Record<string, unknown>} frame
 */
function handleToolFrame(session, frame) {
  const extension = frame.extension !== null && typeof frame.extension === 'object'
    ? /** @type {Record<string, unknown>} */ (frame.extension)
    : {}
  const toolName = typeof extension.toolName === 'string' ? extension.toolName.trim() : ''
  const rawStatus = typeof extension.status === 'string' ? extension.status : ''
  const content = typeof frame.content === 'string' ? frame.content : ''
  const key = typeof extension.toolCallId === 'string' && extension.toolCallId !== ''
    ? extension.toolCallId
    : typeof extension.id === 'string' && extension.id !== ''
      ? extension.id
      : toolName || 'tool'
  const status = mapToolStatus(rawStatus)
  const parameters = extension.parameters
  const rawInput = parameters !== undefined && parameters !== null ? parameters : undefined
  const contentBlocks = content !== ''
    ? [{ type: 'content', content: { type: 'text', text: content } }]
    : undefined

  const existing = session.tools.get(key)
  const terminal = existing !== undefined && (existing.status === 'completed' || existing.status === 'failed')
  if (existing === undefined || (terminal && status !== 'completed' && status !== 'failed')) {
    const toolCallId = `call_${++session.toolSeq}`
    session.tools.set(key, { id: toolCallId, status })
    update(session.id, {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: toolName || content || 'tool',
      kind: 'other',
      status,
      ...(rawInput !== undefined ? { rawInput } : {}),
      ...(contentBlocks !== undefined ? { content: contentBlocks } : {}),
    })
    return
  }

  existing.status = status
  update(session.id, {
    sessionUpdate: 'tool_call_update',
    toolCallId: existing.id,
    status,
    ...(rawInput !== undefined ? { rawInput } : {}),
    ...(contentBlocks !== undefined ? { content: contentBlocks } : {}),
  })
}

/**
 * One prompt turn: POST the SSE stream and forward 1024 frames as ACP updates.
 *
 * @param {Session} session
 * @param {string} text
 * @returns {Promise<{ stopReason: string, usage?: Record<string, number> }>}
 */
async function runTurn(session, text) {
  let config
  try {
    config = await loadSettings()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log(message)
    textChunk(session.id, `⚠️ ${message}`)
    return { stopReason: 'end_turn' }
  }

  const controller = session.abort
  const timeoutSignal = AbortSignal.timeout(config.timeoutMs)
  const signal = controller !== null ? AbortSignal.any([controller.signal, timeoutSignal]) : timeoutSignal

  /** @type {Record<string, unknown>} */
  const payload = {
    contentList: [{ type: 'TEXT', content: text }],
    mis: config.mis,
    outputType: 'INCREMENTAL',
  }
  if (session.conversationId !== undefined) payload.conversationId = session.conversationId
  if (config.channelKey !== '') payload.channelKey = config.channelKey
  if (config.systemPrompt !== '') payload.systemPrompt = config.systemPrompt

  let streamDone = false
  /** @type {{ promptTokens: number, completionTokens: number, totalTokens: number, cachedTokens: number } | undefined} */
  let usage
  /** @type {Error | null} */
  let frameError = null

  /** @param {string} raw */
  const accept = (raw) => {
    const data = raw.trim()
    if (data === '' || data === '[DONE]') {
      streamDone = true
      return
    }
    let frame
    try {
      frame = JSON.parse(data)
    } catch {
      return
    }
    if (frame === null || typeof frame !== 'object') return
    switch (frame.type) {
      case 'meta': {
        if (typeof frame.conversationId === 'string' && frame.conversationId !== '') {
          session.conversationId = frame.conversationId
        }
        break
      }
      case 'delta': {
        if (typeof frame.content === 'string' && frame.content !== '') textChunk(session.id, frame.content)
        break
      }
      case 'thinking':
      case 'reasoning': {
        if (config.forwardThinking && typeof frame.content === 'string' && frame.content !== '') {
          thoughtChunk(session.id, frame.content)
        }
        break
      }
      case 'tool': {
        handleToolFrame(session, frame)
        break
      }
      case 'done': {
        if (typeof frame.conversationId === 'string' && frame.conversationId !== '') {
          session.conversationId = frame.conversationId
        }
        const prompt = toCount(frame.promptTokens)
        const completion = toCount(frame.completionTokens)
        const total = toCount(frame.totalTokens) || prompt + completion
        usage = {
          promptTokens: prompt,
          completionTokens: completion,
          totalTokens: total,
          cachedTokens: toCount(frame.cachedTokens),
        }
        streamDone = true
        break
      }
      case 'error': {
        const detail = typeof frame.message === 'string' && frame.message !== ''
          ? frame.message
          : typeof frame.errorMessage === 'string' && frame.errorMessage !== ''
            ? frame.errorMessage
            : typeof frame.error === 'string' && frame.error !== ''
              ? frame.error
              : JSON.stringify(frame)
        frameError = new Error(detail)
        streamDone = true
        break
      }
      default:
        break
    }
  }

  const parser = createSseParser(accept)

  try {
    const response = await fetch(config.endpoint, {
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
        // The status alone still explains the failure.
      }
      const message = `1024 调用失败：HTTP ${response.status}：${reasonOf(body) || response.statusText || '请求失败'}`
      log(message)
      textChunk(session.id, `⚠️ ${message}`)
      return { stopReason: 'end_turn' }
    }
    if (response.body === null) {
      textChunk(session.id, '⚠️ 1024 调用失败：返回了空响应体')
      return { stopReason: 'end_turn' }
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    try {
      while (!streamDone) {
        const { value, done } = await reader.read()
        if (done) break
        parser.push(decoder.decode(value, { stream: true }))
      }
      parser.push(decoder.decode())
      parser.end()
    } finally {
      try {
        await reader.cancel()
      } catch {
        // Already closed.
      }
    }

    if (frameError !== null) {
      log(frameError.message)
      textChunk(session.id, `⚠️ 1024 调用失败：${frameError.message}`)
      return { stopReason: 'end_turn' }
    }
    if (controller !== null && controller.signal.aborted) return { stopReason: 'cancelled' }
    if (usage !== undefined) {
      return {
        stopReason: 'end_turn',
        usage: {
          totalTokens: usage.totalTokens,
          inputTokens: usage.promptTokens,
          outputTokens: usage.completionTokens,
          cachedReadTokens: usage.cachedTokens,
        },
      }
    }
    return { stopReason: 'end_turn' }
  } catch (error) {
    if (controller !== null && controller.signal.aborted) return { stopReason: 'cancelled' }
    if (timeoutSignal.aborted) {
      const message = `1024 调用超时：超过 ${config.timeoutMs} ms 仍未完成`
      log(message)
      textChunk(session.id, `⚠️ ${message}`)
      return { stopReason: 'end_turn' }
    }
    const message = `1024 调用失败：${error instanceof Error ? error.message : String(error)}`
    log(message)
    textChunk(session.id, `⚠️ ${message}`)
    return { stopReason: 'end_turn' }
  }
}

// ---------------------------------------------------------------------------
// Request dispatch
// ---------------------------------------------------------------------------

/** @param {any} request */
async function handleRequest(request) {
  const { id, method, params } = request
  switch (method) {
    case 'initialize': {
      respond(id, {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
        },
        authMethods: [],
        agentInfo: { name: '1024 Managed Agent', version: '1.0.0' },
      })
      return
    }
    case 'authenticate': {
      respond(id, {})
      return
    }
    case 'session/new': {
      const sessionId = `s_${randomUUID()}`
      /** @type {Session} */
      const session = {
        id: sessionId,
        conversationId: undefined,
        abort: null,
        busy: false,
        toolSeq: 0,
        tools: new Map(),
      }
      sessions.set(sessionId, session)
      log(`session/new -> ${sessionId}`)
      respond(id, { sessionId })
      return
    }
    case 'session/prompt': {
      const sessionId = params?.sessionId
      const session = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined
      if (session === undefined) {
        respondError(id, -32000, `unknown session ${String(sessionId)}`)
        return
      }
      if (session.busy) {
        respondError(id, -32000, 'a turn is already in flight for this session')
        return
      }
      const blocks = Array.isArray(params?.prompt) ? params.prompt : []
      const text = blocks
        .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n')
        .trim()
      if (text === '') {
        respond(id, { stopReason: 'end_turn' })
        return
      }
      session.busy = true
      session.abort = new AbortController()
      try {
        const result = await runTurn(session, text)
        respond(id, result)
      } finally {
        session.busy = false
        session.abort = null
      }
      return
    }
    case 'session/load': {
      respondError(id, -32601, 'session/load is not supported by this bridge')
      return
    }
    case 'session/set_mode':
    case 'session/set_config_option':
    case 'session/set_model': {
      respond(id, {})
      return
    }
    default: {
      log(`unhandled request: ${String(method)}`)
      respondError(id, -32601, `method not found: ${String(method)}`)
    }
  }
}

/** @param {any} notification */
function handleNotification(notification) {
  const { method, params } = notification
  if (method === 'session/cancel') {
    const session = typeof params?.sessionId === 'string' ? sessions.get(params.sessionId) : undefined
    if (session !== undefined && session.abort !== null) session.abort.abort()
    return
  }
  if (method === 'session/close' || method === 'session/delete') {
    const session = typeof params?.sessionId === 'string' ? sessions.get(params.sessionId) : undefined
    if (session !== undefined) {
      if (session.abort !== null) session.abort.abort()
      sessions.delete(session.id)
    }
    return
  }
  // Unknown notifications are ignored on purpose (protocol is extensible).
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed === '') return
  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    log(`ignoring non-JSON line: ${trimmed.slice(0, 120)}`)
    return
  }
  if (message === null || typeof message !== 'object' || typeof message.method !== 'string') return
  if (message.id === undefined) {
    handleNotification(message)
    return
  }
  handleRequest(message).catch((error) => {
    respondError(message.id, -32603, error instanceof Error ? error.message : String(error))
  })
})
input.on('close', () => {
  for (const session of sessions.values()) {
    if (session.abort !== null) session.abort.abort()
  }
  process.exit(0)
})
