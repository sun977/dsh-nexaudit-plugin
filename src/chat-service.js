/**
 * Host-owned conversation service for the native NexAudit right-sidebar chat.
 *
 * The service keeps only in-memory turn state and short-lived event buffers.
 * Conversation history lives on 1024 and is fetched on demand. Every request
 * resolves MIS from dsh-sso-mt; no API key or employee token reaches the browser.
 */

import { randomUUID } from 'node:crypto'

import { assertReady } from './config.js'
import { reasonOf, streamChat } from './client.js'
import { apiKeyFingerprint, conversationScope, resolveIdentity, resolveRequestIdentity } from './identity.js'

const LIST_PATH = '/openapi-v2/ai-message/conversation/list'
const MESSAGES_PATH = '/openapi-v2/ai-message/conversation/messages'
const TOOL_CALLS_PATH = '/openapi-v2/ai-message/conversation/tool-calls'
const UPLOAD_PATH = '/openapi-v3/assets/images'
const TERMINATE_PATH = '/openapi-v3/react/conversation/terminate'

const MAX_EVENTS = 500
const MAX_IMAGES = 10
const MAX_IMAGE_BYTES = 25 * 1024 * 1024

/** @param {number} n */
const pad = (n) => String(n).padStart(2, '0')

/** @param {unknown} value */
function timeValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value !== '') {
    const parsed = Date.parse(value.includes('T') ? value : value.replace(' ', 'T'))
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

/** 1024 expects `yyyy-MM-dd HH:mm:ss` in local time. @param {Date} date */
export function formatDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** @param {any} value */
function toPositiveInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(max, Math.floor(n))
}

/**
 * @param {any} config
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @param {AbortSignal} [signal]
 */
async function apiCall(config, path, body, signal) {
  const response = await fetch(new URL(path, config.baseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': config.apiKey,
    },
    body: JSON.stringify(body),
    signal,
  })
  let text = ''
  try {
    text = await response.text()
  } catch {
    // keep the status-based message
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    // non-JSON error body
  }
  if (!response.ok || parsed === null || typeof parsed !== 'object' || String(parsed.code ?? '200') !== '200') {
    const reason = parsed && typeof parsed.message === 'string' && parsed.message !== ''
      ? parsed.message
      : reasonOf(text) || response.statusText || '请求失败'
    const error = new Error(`[NexAudit] 1024 ${path} 请求失败：${reason}`)
    error.status = response.status
    error.code = parsed?.code
    throw error
  }
  return parsed.result
}

/**
 * 1024 history stores user images inline as `[图像: https://...]` (or
 * `[图片: ...]`) inside messageContent. Extract them so the native page can
 * render the original image again after switching / refreshing.
 *
 * @param {string} content
 */
export function extractUserImageContent(content) {
  const images = []
  let text = typeof content === 'string' ? content : ''
  text = text.replace(/\[(?:图像|图片)\s*[:：]\s*(https?:\/\/[^\]\s]+)\]/g, (_match, url) => {
    images.push(url)
    return ''
  })
  text = text.replace(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g, (_match, url) => {
    images.push(url)
    return ''
  })
  return { content: text.replace(/[ \t]+\n/g, '\n').trim(), images: [...new Set(images)] }
}

/** @param {any} record */
function serializeConversation(record) {
  return {
    id: record.id,
    conversationId: record.conversationId || '',
    title: record.title || '',
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

export class NexAuditChatService {
  /**
   * @param {object} options
   * @param {() => import('./config.js').ResolvedConfig} options.readConfig
   * @param {() => any} options.getMtSso
   * @param {(error: unknown) => void} [options.onAuthError]
   * @param {{ info?: (m: string) => void, warn?: (m: string) => void }} [options.logger]
   */
  constructor(options) {
    this.readConfig = options.readConfig
    this.getMtSso = options.getMtSso
    this.onAuthError = options.onAuthError
    this.logger = options.logger
    this.version = typeof options.version === 'string' ? options.version : ''
    this.author = typeof options.author === 'string' ? options.author : ''
    /** @type {Map<string, any>} */
    this.conversations = new Map()
    /** @type {Map<string, string>} old draft id -> renamed conversation id */
    this.aliases = new Map()
    /** @type {Array<{seq: number, type: string, [key: string]: any}>} */
    this.events = []
    /** @type {Set<() => void>} */
    this.waiters = new Set()
    this.seq = 0
  }

  /** @param {boolean} includeAuth */
  async resolveContext(includeAuth) {
    const config = this.readConfig()
    assertReady(config)
    const identity = includeAuth
      ? await resolveRequestIdentity(this.getMtSso(), config, this.onAuthError)
      : await resolveIdentity(this.getMtSso())
    const scope = conversationScope(config, identity.mis)
    return { config, identity, mis: identity.mis, scope }
  }

  /** @param {string} type @param {Record<string, unknown>} payload */
  publish(type, payload) {
    const event = { seq: ++this.seq, type, ...payload }
    this.events.push(event)
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS)
    for (const wake of [...this.waiters]) {
      try {
        wake()
      } catch {
        // a waiter may already be gone
      }
    }
    this.waiters.clear()
    return event
  }

  /** @param {number} afterSeq @param {AbortSignal} signal */
  async *watch(afterSeq, signal) {
    let cursor = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0
    while (!signal.aborted) {
      const pending = this.events.filter((event) => event.seq > cursor)
      if (pending.length === 0) {
        await new Promise((resolve) => {
          const wake = () => {
            signal.removeEventListener('abort', wake)
            resolve()
          }
          this.waiters.add(wake)
          signal.addEventListener('abort', wake, { once: true })
          if (signal.aborted) wake()
        })
        continue
      }
      for (const event of pending) {
        cursor = event.seq
        yield event
        if (signal.aborted) return
      }
    }
  }

  /** @param {string} id */
  findConversation(id) {
    if (typeof id !== 'string' || id === '') return undefined
    const direct = this.conversations.get(id)
    if (direct !== undefined) return direct
    const alias = this.aliases.get(id)
    if (alias !== undefined) {
      const mapped = this.conversations.get(alias)
      if (mapped !== undefined) return mapped
    }
    for (const record of this.conversations.values()) {
      if (record.conversationId === id) return record
    }
    return undefined
  }

  /** @param {string} scope @param {string} mis */
  createDraft(scope, mis) {
    // Sidebar conversations own their 1024 conversationId. The id is sent on
    // the first stream request (and reused for every later turn / history load).
    const id = `lc-dsh-${randomUUID()}`
    const now = Date.now()
    const record = {
      id,
      conversationId: id,
      mis,
      scope,
      title: '',
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      controller: null,
      turnId: '',
      cancelRequested: false,
    }
    this.conversations.set(id, record)
    return record
  }

  /**
   * Start one turn; the Host owns the stream and keeps running when the tab
   * switches or closes. Resolves quickly with the local conversation id.
   *
   * @param {{ conversationId?: string, message?: string, images?: string[] }} input
   */
  async send(input) {
    const text = typeof input?.message === 'string' ? input.message.trim() : ''
    const images = Array.isArray(input?.images)
      ? [...new Set(input.images.filter((url) => typeof url === 'string' && url.trim() !== '').map((url) => url.trim()))]
      : []
    if (text === '' && images.length === 0) throw new Error('[NexAudit] 消息不能为空')
    if (images.length > MAX_IMAGES) throw new Error(`[NexAudit] 单条消息最多 ${MAX_IMAGES} 张图片`)

    const { config, identity, mis, scope } = await this.resolveContext(true)
    let record = input?.conversationId ? this.findConversation(input.conversationId) : undefined
    if (record !== undefined && record.scope !== scope) {
      throw new Error('[NexAudit] 当前 SSO 账号或 1024 配置已变化，请新建会话后再发送')
    }
    if (record !== undefined && record.status === 'running') {
      throw new Error('[NexAudit] 该会话正在生成回复，请先停止或等待完成')
    }
    if (record === undefined) {
      if (typeof input?.conversationId === 'string' && input.conversationId !== '') {
        const id = input.conversationId
        const now = Date.now()
        record = {
          id,
          conversationId: id,
          mis,
          scope,
          title: '',
          status: 'idle',
          createdAt: now,
          updatedAt: now,
          controller: null,
          turnId: '',
          cancelRequested: false,
        }
        this.conversations.set(id, record)
      } else {
        record = this.createDraft(scope, mis)
      }
    }

    if (text !== '') record.title = record.title || text.replace(/\s+/g, ' ').slice(0, 60)
    record.status = 'running'
    record.cancelRequested = false
    record.updatedAt = Date.now()
    record.turnId = randomUUID()
    record.controller = new AbortController()
    const turnId = record.turnId

    /** @type {Array<{type: string, content: string}>} */
    const contentList = []
    if (text !== '') contentList.push({ type: 'TEXT', content: text })
    for (const url of images) contentList.push({ type: 'IMAGE', content: url })

    const requestConfig = { ...config, conversationId: '' }
    const requestInput = {
      contentList,
      mis,
      outputType: 'REALTIME',
      includeReasoning: config.includeReasoning === true,
      ...(identity.authCredential !== undefined ? { authCredential: identity.authCredential } : {}),
      ...(record.conversationId !== '' ? { conversationId: record.conversationId } : {}),
    }

    this.publish('turn-start', { conversationId: record.id, turnId, conversation: serializeConversation(record) })
    this.publish('conversation-updated', { conversationId: record.id, conversation: serializeConversation(record) })
    void this.runTurn(record, requestConfig, requestInput, turnId)
    return { conversationId: record.id, turnId }
  }

  /**
   * @param {any} record
   * @param {any} config
   * @param {any} input
   * @param {string} turnId
   */
  async runTurn(record, config, input, turnId) {
    let result
    let failure
    let status = 'completed'
    try {
      result = await streamChat(config, input, {
        signal: record.controller?.signal,
        onFrame: (frame) => this.handleFrame(record, turnId, frame, config),
      })
      if (record.cancelRequested || record.controller?.signal.aborted) status = 'cancelled'
    } catch (error) {
      if (record.cancelRequested || record.controller?.signal.aborted) status = 'cancelled'
      else {
        status = 'failed'
        failure = error
      }
    }
    const cancelled = record.cancelRequested
    record.status = status
    record.cancelRequested = false
    record.controller = null
    record.updatedAt = Date.now()
    const conversationId = record.id
    this.publish('turn-end', {
      conversationId,
      turnId,
      status,
      ...(failure instanceof Error ? { error: failure.message } : {}),
      ...(result !== undefined && status !== 'cancelled' ? {
        result: {
          messageId: result.messageId || '',
          model: result.model || '',
          traceId: result.traceId || '',
          tokens: result.tokens,
          elapsedMs: result.elapsedMs,
        },
      } : {}),
    })
    this.publish('conversation-updated', { conversationId, conversation: serializeConversation(record) })
    if (cancelled) {
      this.logger?.info?.(`[NexAudit] turn cancelled for ${conversationId}`)
    }
  }

  /**
   * @param {any} record
   * @param {string} turnId
   * @param {Record<string, any>} frame
   * @param {any} [config]
   */
  handleFrame(record, turnId, frame, config) {
    if ((frame.type === 'thinking' || frame.type === 'reasoning') && config?.includeThinking !== true) return
    if (frame.type === 'meta' && typeof frame.conversationId === 'string' && frame.conversationId !== '') {
      const reported = frame.conversationId
      if (record.id.startsWith('draft-') && record.id !== reported) {
        const oldId = record.id
        this.conversations.delete(oldId)
        record.id = reported
        record.conversationId = reported
        this.conversations.set(reported, record)
        this.aliases.set(oldId, reported)
        this.publish('conversation-updated', {
          conversationId: reported,
          oldId,
          conversation: serializeConversation(record),
        })
      } else if (record.conversationId !== reported) {
        record.conversationId = reported
      }
    }
    this.publish('frame', { conversationId: record.id, turnId, frame })
  }

  /**
   * Abort locally and ask 1024 to terminate the RUNNING conversation when its
   * server-side conversationId is already known.
   *
   * @param {string} conversationId
   */
  async cancel(conversationId) {
    const record = this.findConversation(conversationId)
    if (record === undefined) return { aborted: false, terminated: false }
    const wasRunning = record.status === 'running'
    record.cancelRequested = true
    const controller = record.controller
    if (controller !== null) controller.abort()
    let terminated = false
    if (wasRunning && record.conversationId !== '') {
      try {
        const { config } = await this.resolveContext(false)
        await apiCall(config, TERMINATE_PATH, { conversationId: record.conversationId })
        terminated = true
      } catch (error) {
        this.logger?.warn?.(
          `[NexAudit] 终止 1024 会话 ${record.conversationId} 失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    return { conversationId: record.id, aborted: true, terminated }
  }

  /**
   * @param {{ page?: number, size?: number, days?: number }} [options]
   */
  async getIdentityKey() {
    const { scope } = await this.resolveContext(false)
    return { identityKey: apiKeyFingerprint(scope) }
  }

  getVersion() {
    return { version: this.version, author: this.author }
  }

  /**
   * @param {{ page?: number, size?: number, days?: number }} [options]
   */
  async listConversations(options = {}) {
    const { config, identity, mis, scope } = await this.resolveContext(false)
    const page = toPositiveInt(options.page, 1)
    const size = toPositiveInt(options.size, 50, 100)
    const days = toPositiveInt(options.days, 30, 365)
    const end = new Date()
    const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000)
    const result = await apiCall(config, LIST_PATH, {
      mis,
      startDate: formatDate(start),
      endDate: formatDate(end),
      page,
      size,
    })
    const records = Array.isArray(result?.records) ? result.records : []
    const merged = records.map((serverRecord) => {
      const serverId = String(serverRecord.conversationId ?? '')
      const local = this.findConversation(serverId)
      const sameScope = local !== undefined && local.scope === scope
      return {
        id: sameScope ? local.id : serverId,
        conversationId: serverId,
        title: sameScope ? (local.title || '') : '',
        status: sameScope && local.status === 'running' ? 'running' : (serverRecord.status || 'idle'),
        roundCount: serverRecord.roundCount ?? 0,
        createdAt: serverRecord.createTime || (sameScope ? local.createdAt : Date.now()),
        updatedAt: serverRecord.updateTime || (sameScope ? local.updatedAt : Date.now()),
      }
    })
    const seen = new Set(merged.map((item) => item.id))
    for (const local of this.conversations.values()) {
      if (local.scope !== scope || seen.has(local.id)) continue
      merged.push({ ...serializeConversation(local), roundCount: 0 })
    }
    merged.sort((a, b) => timeValue(b.updatedAt) - timeValue(a.updatedAt))
    const total = typeof result?.total === 'number' ? result.total : undefined
    const serverPages = typeof result?.pages === 'number' ? result.pages : undefined
    const pages = serverPages !== undefined
      ? Math.max(1, serverPages)
      : total !== undefined
        ? Math.max(1, Math.ceil(total / size))
        : records.length >= size ? page + 1 : page
    const pageNumber = result?.page ?? page
    return {
      identityKey: apiKeyFingerprint(scope),
      conversations: merged,
      page: pageNumber,
      size: result?.size ?? size,
      total: total ?? merged.length,
      pages,
      hasMore: pageNumber < pages,
    }
  }

  /**
   * @param {string} conversationId
   * @param {{ page?: number, size?: number }} [options]
   */
  async getMessages(conversationId, options = {}) {
    const { config } = await this.resolveContext(false)
    const record = this.findConversation(conversationId)
    const targetId = record?.conversationId || conversationId
    if (typeof targetId !== 'string' || targetId === '') {
      return { conversationId: '', messages: [], page: 1, size: 20, total: 0, pages: 1 }
    }
    const page = toPositiveInt(options.page, 1)
    const size = toPositiveInt(options.size, 20, 100)
    const result = await apiCall(config, MESSAGES_PATH, {
      conversationId: targetId,
      page,
      size,
      // Page 1 with `desc` returns the newest messages; reverse below so the
      // UI renders them in chronological order (older pages prepend).
      sortOrder: 'desc',
    })
    const records = Array.isArray(result?.records) ? result.records : []
    const messages = []
    for (const item of records) {
      const role = item.messageRole === 'assistant' ? 'assistant' : item.messageRole === 'user' ? 'user' : 'system'
      const message = {
        id: String(item.id ?? ''),
        role,
        content: typeof item.messageContent === 'string'
          ? item.messageContent
          : item.messageContent != null ? JSON.stringify(item.messageContent) : '',
        contentType: item.messageContentType || 'TEXT',
        model: item.modelName || '',
        createdAt: item.createTime || '',
        tokens: item.token || null,
        toolCalls: [],
        images: [],
      }
      if (role === 'user') {
        const extracted = extractUserImageContent(message.content)
        message.content = extracted.content
        message.images = extracted.images
      }
      if (role === 'assistant' && message.id !== '') {
        try {
          const toolResult = await apiCall(config, TOOL_CALLS_PATH, {
            conversationId: targetId,
            messageId: message.id,
          })
          const toolRecords = Array.isArray(toolResult?.records) ? toolResult.records : []
          message.toolCalls = toolRecords.map((tool) => ({
            toolCallId: tool.toolCallId || '',
            toolName: tool.toolName || '',
            status: tool.toolSuccess === true ? 'done' : tool.toolSuccess === false ? 'failed' : 'unknown',
            content: typeof tool.toolResult === 'string'
              ? tool.toolResult
              : tool.toolResult != null ? JSON.stringify(tool.toolResult) : '',
            parameters: typeof tool.toolArguments === 'string'
              ? tool.toolArguments
              : tool.toolArguments != null ? JSON.stringify(tool.toolArguments) : '',
          }))
        } catch (error) {
          this.logger?.warn?.(
            `[NexAudit] 读取消息 ${message.id} 的工具调用失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
      messages.push(message)
    }
    messages.reverse()
    return {
      conversationId: targetId,
      messages,
      page: result?.page ?? page,
      size: result?.size ?? size,
      total: result?.total ?? messages.length,
      pages: result?.pages ?? 1,
    }
  }

  /** @param {any} file */
  async uploadImage(file) {
    if (file === null || typeof file !== 'object' || typeof file.arrayBuffer !== 'function') {
      throw new Error('[NexAudit] 缺少图片文件')
    }
    if (typeof file.size === 'number' && file.size <= 0) throw new Error('[NexAudit] 图片文件为空')
    if (typeof file.size === 'number' && file.size > MAX_IMAGE_BYTES) {
      throw new Error(`[NexAudit] 图片过大，最大 ${Math.floor(MAX_IMAGE_BYTES / 1024 / 1024)} MB`)
    }
    if (typeof file.type === 'string' && file.type !== '' && !file.type.startsWith('image/')) {
      throw new Error('[NexAudit] 只支持图片文件')
    }
    const { config } = await this.resolveContext(false)
    const form = new FormData()
    form.append('file', file, typeof file.name === 'string' && file.name !== '' ? file.name : 'image.png')
    const response = await fetch(new URL(UPLOAD_PATH, config.baseUrl), {
      method: 'POST',
      headers: { 'X-API-Key': config.apiKey },
      body: form,
    })
    let text = ''
    try {
      text = await response.text()
    } catch {
      // ignore
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      // ignore
    }
    const url = parsed?.result?.url
    if (!response.ok || String(parsed?.code ?? '200') !== '200' || typeof url !== 'string' || url === '') {
      throw new Error(`[NexAudit] 图片上传失败：${parsed?.message || response.statusText || '请求失败'}`)
    }
    return { url }
  }

  dispose() {
    for (const record of this.conversations.values()) {
      if (record.controller !== null) {
        try {
          record.controller.abort()
        } catch {
          // ignore
        }
      }
    }
    for (const wake of [...this.waiters]) {
      try {
        wake()
      } catch {
        // ignore
      }
    }
    this.waiters.clear()
    this.conversations.clear()
    this.aliases.clear()
    this.events = []
  }
}
