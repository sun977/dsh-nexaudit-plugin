/**
 * ACP v1 server (newline-delimited JSON-RPC 2.0 over stdio) that forwards
 * prompts to the 1024 OpenAPI SSE stream.
 *
 * dsh-ntr spawns this process as a local ACP agent and owns the child lifecycle,
 * handshake probing and idle release. This module owns only the protocol
 * translation: ACP requests in, SSE frames mapped to `session/update`
 * notifications out. The SSE client, frame parser and config resolution are
 * shared with the plugin's tool mode (`./client.js`, `./config.js`), so there
 * is exactly one implementation of the 1024 protocol.
 *
 * Anything diagnostic goes to `error` (stderr); `output` (stdout) carries
 * protocol frames only.
 */

import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

import { streamChat } from './client.js'

const PROTOCOL_VERSION = 1

/** @param {unknown} value */
const toCount = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)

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
 * @typedef {{
 *   id: string,
 *   conversationId: string | undefined,
 *   abort: AbortController | null,
 *   busy: boolean,
 *   toolSeq: number,
 *   tools: Map<string, { id: string, status: string }>,
 * }} Session
 */

/**
 * @param {object} options
 * @param {NodeJS.ReadableStream} options.input
 * @param {NodeJS.WritableStream} options.output
 * @param {NodeJS.WritableStream} [options.error]
 * @param {() => Promise<{ config: import('./config.js').ResolvedConfig, systemPrompt?: string }>} options.loadConfig
 * @param {string} [options.version]
 * @param {string} [options.agentName]
 */
export function createAcpServer(options) {
  const {
    input,
    output,
    error = process.stderr,
    loadConfig,
    version = '1.0.0',
    agentName = 'NexAudit (灵猫)',
  } = options

  /** @type {Map<string, Session>} */
  const sessions = new Map()
  /** @type {import('node:readline').Interface | undefined} */
  let reader
  let stopped = false

  /** @param {string} message */
  const log = (message) => {
    try {
      error.write(`[NexAudit][acp] ${message}\n`)
    } catch {
      // stderr may already be closed during shutdown.
    }
  }

  /** @param {Record<string, unknown>} message */
  const send = (message) => {
    if (stopped) return
    try {
      output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    } catch (cause) {
      log(`write failed: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
  const respond = (id, result) => send({ id, result: result ?? {} })
  const respondError = (id, code, message) => send({ id, error: { code, message } })
  const notify = (method, params) => send({ method, params })

  /** @param {string} sessionId @param {Record<string, unknown>} payload */
  const update = (sessionId, payload) => notify('session/update', { sessionId, update: payload })

  /** @param {string} sessionId @param {string} text */
  const textChunk = (sessionId, text) => update(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
  })
  /** @param {string} sessionId @param {string} text */
  const thoughtChunk = (sessionId, text) => update(sessionId, {
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text },
  })

  /**
   * Translate one 1024 `tool` frame into an ACP tool_call / tool_call_update.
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
   * @param {Session} session
   * @param {import('./config.js').ResolvedConfig} config
   * @param {Record<string, unknown>} frame
   */
  function handleFrame(session, config, frame) {
    switch (frame.type) {
      case 'meta':
      case 'done': {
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
        const forward = config.includeThinking || config.includeReasoning
        if (forward && typeof frame.content === 'string' && frame.content !== '') {
          thoughtChunk(session.id, frame.content)
        }
        break
      }
      case 'tool': {
        handleToolFrame(session, frame)
        break
      }
      default:
        // `error` is turned into a thrown GatewayError by streamChat; `audit`
        // and future frame types are ignored on purpose.
        break
    }
  }

  /**
   * One prompt turn: stream from 1024 and forward frames as ACP updates.
   * @param {Session} session
   * @param {string} text
   * @returns {Promise<{ stopReason: string, usage?: Record<string, number> }>}
   */
  async function runTurn(session, text) {
    let loaded
    try {
      loaded = await loadConfig()
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      log(message)
      textChunk(session.id, `⚠️ ${message}`)
      return { stopReason: 'end_turn' }
    }

    const { config, systemPrompt = '', mis, authCredential } = loaded
    if (typeof mis !== 'string' || mis.trim() === '') {
      const message = '[NexAudit] 缺少用户身份 MIS，请先登录美团 SSO 后重试'
      log(message)
      textChunk(session.id, `⚠️ ${message}`)
      return { stopReason: 'end_turn' }
    }
    const controller = session.abort
    try {
      const result = await streamChat(
        // The plugin's configured conversationId belongs to tool mode; each ACP
        // session keeps its own 1024 conversation id in memory.
        { ...config, conversationId: '' },
        {
          message: text,
          conversationId: session.conversationId,
          mis,
          ...(authCredential !== undefined ? { authCredential } : {}),
          ...(systemPrompt !== '' ? { systemPrompt } : {}),
        },
        {
          signal: controller?.signal,
          onFrame: (frame) => handleFrame(session, config, frame),
        },
      )
      if (controller !== null && controller.signal.aborted) return { stopReason: 'cancelled' }
      const tokens = result.tokens
      const total = toCount(tokens.totalTokens) || toCount(tokens.promptTokens) + toCount(tokens.completionTokens)
      if (total > 0) {
        return {
          stopReason: 'end_turn',
          usage: {
            totalTokens: total,
            inputTokens: toCount(tokens.promptTokens),
            outputTokens: toCount(tokens.completionTokens),
            cachedReadTokens: toCount(tokens.cachedTokens),
          },
        }
      }
      return { stopReason: 'end_turn' }
    } catch (cause) {
      if (controller !== null && controller.signal.aborted) return { stopReason: 'cancelled' }
      const message = cause instanceof Error ? cause.message : String(cause)
      log(message)
      textChunk(session.id, `⚠️ ${message}`)
      return { stopReason: 'end_turn' }
    }
  }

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
          agentInfo: { name: agentName, version },
        })
        return
      }
      case 'authenticate': {
        respond(id, {})
        return
      }
      case 'session/new': {
        const sessionId = `lc-acp-${randomUUID()}`
        /** @type {Session} */
        const session = {
          id: sessionId,
          // Seed the 1024 conversationId with the local ACP session id, mirroring
          // tool mode's use of the DSH session id. A conversationId reported by
          // 1024 in meta/done overrides it for later turns.
          conversationId: sessionId,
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

  /** @param {string} line */
  function handleLine(line) {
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
    handleRequest(message).catch((cause) => {
      respondError(message.id, -32603, cause instanceof Error ? cause.message : String(cause))
    })
  }

  function abortAll() {
    for (const session of sessions.values()) {
      if (session.abort !== null) session.abort.abort()
    }
  }

  return {
    start() {
      if (reader !== undefined) return
      reader = createInterface({ input, crlfDelay: Infinity })
      reader.on('line', handleLine)
      reader.on('close', () => {
        abortAll()
        stopped = true
      })
    },
    stop() {
      if (stopped) return
      stopped = true
      abortAll()
      reader?.close()
      sessions.clear()
    },
  }
}
