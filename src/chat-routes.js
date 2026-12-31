/**
 * Same-origin HTTP routes for the native right-sidebar chat.
 * Registered on the DSH webServer as one authenticated exact route; the
 * browser never receives the API key or employee access token.
 */

import { IdentityError } from './identity.js'

/** @param {unknown} error */
function errorResponse(error) {
  const status = error instanceof IdentityError
    ? 401
    : (error && typeof error === 'object' && typeof error.status === 'number' && error.status >= 400 && error.status < 600
      ? error.status
      : 400)
  return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

/** @param {unknown} value */
function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

/** @param {string} name @param {number} fallback @param {number} max */
function intParam(name, fallback, max) {
  const n = Number(name)
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(max, Math.floor(n))
}

/**
 * @param {import('./chat-service.js').NexAuditChatService} service
 * @param {Request} request
 */
export async function handleChatRequest(service, request) {
  const url = new URL(request.url)
  const action = url.searchParams.get('action') || ''

  try {
    if (request.method === 'GET' && action === 'events') {
      const signal = request.signal
      const after = intParam(url.searchParams.get('after') || '0', 0, Number.MAX_SAFE_INTEGER)
      return eventStream(service, request, after, signal)
    }
    if (request.method === 'GET' && action === 'identity') {
      return json(await service.getIdentityKey())
    }
    if (request.method === 'GET' && action === 'version') {
      return json(typeof service.getVersion === 'function' ? service.getVersion() : { version: '' })
    }
    if (request.method === 'GET' && action === 'list') {
      const page = intParam(url.searchParams.get('page') || '', 1, 100000)
      const size = intParam(url.searchParams.get('size') || '', 50, 100)
      const days = intParam(url.searchParams.get('days') || '', 30, 365)
      return json(await service.listConversations({ page, size, days }))
    }
    if (request.method === 'GET' && action === 'messages') {
      const conversationId = url.searchParams.get('conversationId') || ''
      const page = intParam(url.searchParams.get('page') || '', 1, 100000)
      const size = intParam(url.searchParams.get('size') || '', 20, 100)
      if (conversationId === '') return json({ error: '[NexAudit] 缺少 conversationId' }, 400)
      return json(await service.getMessages(conversationId, { page, size }))
    }
    if (request.method === 'POST' && action === 'send') {
      const body = await request.json()
      return json(await service.send(body))
    }
    if (request.method === 'POST' && action === 'cancel') {
      const body = await request.json()
      if (typeof body?.conversationId !== 'string' || body.conversationId === '') {
        return json({ error: '[NexAudit] 缺少 conversationId' }, 400)
      }
      return json(await service.cancel(body.conversationId))
    }
    if (request.method === 'POST' && action === 'upload') {
      const form = await request.formData()
      const file = form.get('file')
      return json(await service.uploadImage(file))
    }
    return json({ error: '[NexAudit] 未知的 action 或方法' }, 404)
  } catch (error) {
    return errorResponse(error)
  }
}

/**
 * Long-lived SSE subscription route. It lives on an exact webServer resource
 * route so the desktop update drain does not wait for it (same lesson as the
 * NTR SSE route); POST actions use the connection.fetch route instead because
 * webServer resource routes only answer GET/HEAD.
 *
 * @param {import('./chat-service.js').NexAuditChatService} service
 * @param {Request} request
 */
export function handleChatEventsRequest(service, request) {
  if (request.method !== 'GET') {
    return json({ error: '[NexAudit] SSE 路由只支持 GET' }, 405)
  }
  const url = new URL(request.url)
  const after = intParam(url.searchParams.get('after') || '0', 0, Number.MAX_SAFE_INTEGER)
  return eventStream(service, request, after, request.signal)
}

/**
 * @param {import('./chat-service.js').NexAuditChatService} service
 * @param {Request} request
 * @param {number} after
 * @param {AbortSignal} signal
 */
function eventStream(service, request, after, signal) {
  const encoder = new TextEncoder()
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })

  const stream = new ReadableStream({
    start(streamController) {
      let closed = false
      const close = () => {
        if (closed) return
        closed = true
        clearInterval(keepalive)
        signal.removeEventListener('abort', abort)
        try {
          streamController.close()
        } catch {
          // already closed/cancelled
        }
      }
      const keepalive = setInterval(() => {
        if (closed) return
        try {
          streamController.enqueue(encoder.encode(': keepalive\n\n'))
        } catch {
          close()
        }
      }, 15000)
      keepalive.unref?.()

      void (async () => {
        try {
          for await (const event of service.watch(after, controller.signal)) {
            if (closed) return
            streamController.enqueue(encoder.encode(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`))
          }
        } catch (error) {
          if (!closed && !controller.signal.aborted) {
            try {
              streamController.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'stream-error', error: error instanceof Error ? error.message : String(error) })}\n\n`))
            } catch {
              // ignore
            }
          }
        } finally {
          close()
        }
      })()
    },
    cancel() {
      abort()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
}
