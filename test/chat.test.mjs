import test from 'node:test'
import assert from 'node:assert/strict'

import { NexAuditChatService } from '../src/chat-service.js'
import { handleChatRequest } from '../src/chat-routes.js'
import { resolveConfig } from '../src/config.js'
import { createFakeMtSso, sleep, sseFrame, startServer } from './helpers.mjs'

/** @param {() => boolean} predicate @param {number} [timeoutMs] */
async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleep(10)
  }
  throw new Error('timed out waiting for condition')
}

test('chat send uses REALTIME, resolves MIS, creates a draft and renames it from the meta frame', async (t) => {
  /** @type {any[]} */
  const bodies = []
  const server = await startServer((req, res, body) => {
    if (req.url === '/openapi-v3/react/chat/stream') {
      const payload = JSON.parse(body)
      bodies.push(payload)
      const conversationId = payload.conversationId || 'conv-chat-1'
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(sseFrame({ type: 'meta', conversationId, model: 'm-1', traceId: 't-1' }))
      res.write(sseFrame({ type: 'thinking', content: '思考' }))
      res.write(sseFrame({ type: 'tool', content: '查询', extension: { toolName: 'order_query', status: 'done' } }))
      res.write(sseFrame({ type: 'delta', content: '你好' }))
      res.write(sseFrame({ type: 'delta', content: '你好世界' }))
      res.write(sseFrame({ type: 'done', conversationId, messageId: 'msg-1', model: 'm-1', totalTokens: 10 }))
      res.end('data: [DONE]\n\n')
      return
    }
    res.writeHead(500)
    res.end('unexpected')
  })
  t.after(() => server.close())

  const config = resolveConfig({
    baseUrl: server.baseUrl,
    apiKey: 'rmk_key',
    timeoutMs: 5000,
    includeReasoning: true,
    includeThinking: true,
  })
  const mtSso = createFakeMtSso()
  const service = new NexAuditChatService({ readConfig: () => config, getMtSso: () => mtSso })
  const result = await service.send({ message: '你好', images: ['https://assets.example/a.png'] })
  assert.match(result.conversationId, /^lc-dsh-[0-9a-f-]{36}$/)
  await waitFor(() => service.events.some((event) => event.type === 'turn-end'))

  const payload = bodies[0]
  assert.equal(payload.outputType, 'REALTIME')
  assert.equal(payload.persistSessionPointer, false)
  assert.equal(payload.mis, 'sunhaobo05')
  assert.equal(payload.includeReasoning, true)
  assert.equal(payload.conversationId, result.conversationId)
  assert.deepEqual(payload.contentList, [
    { type: 'TEXT', content: '你好' },
    { type: 'IMAGE', content: 'https://assets.example/a.png' },
  ])

  const types = service.events.map((event) => event.type)
  assert.ok(types.includes('turn-start'))
  assert.ok(types.includes('conversation-updated'))
  const deltas = service.events.filter((event) => event.type === 'frame' && event.frame.type === 'delta').map((event) => event.frame.content)
  assert.deepEqual(deltas, ['你好', '你好世界'])
  assert.ok(service.events.some((event) => event.type === 'frame' && event.frame.type === 'thinking'))
  const end = service.events.find((event) => event.type === 'turn-end')
  assert.equal(end.status, 'completed')
  assert.equal(end.conversationId, result.conversationId)
  assert.equal(end.result.messageId, 'msg-1')
  service.dispose()
})

test('chat page honours includeReasoning (request) and includeThinking (display) settings', async (t) => {
  /** @type {any[]} */
  const bodies = []
  const server = await startServer((req, res, body) => {
    if (req.url === '/openapi-v3/react/chat/stream') {
      bodies.push(JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(sseFrame({ type: 'meta', conversationId: `conv-${bodies.length}` }))
      res.write(sseFrame({ type: 'thinking', content: '思考内容' }))
      res.write(sseFrame({ type: 'reasoning', content: '推理内容' }))
      res.write(sseFrame({ type: 'delta', content: '答案' }))
      res.write(sseFrame({ type: 'done', conversationId: `conv-${bodies.length}` }))
      res.end('data: [DONE]\n\n')
      return
    }
    res.writeHead(500)
    res.end('unexpected')
  })
  t.after(() => server.close())

  let config = resolveConfig({ baseUrl: server.baseUrl, apiKey: 'rmk_key', timeoutMs: 5000 })
  const service = new NexAuditChatService({ readConfig: () => config, getMtSso: () => createFakeMtSso(), version: '1.3.1', author: 'Sun977' })
  const versionResponse = await handleChatRequest(service, new Request('http://localhost/api/nexaudit/chat?action=version'))
  assert.equal(versionResponse.status, 200)
  assert.deepEqual(await versionResponse.json(), { version: '1.3.1', author: 'Sun977' })

  await service.send({ message: 'one' })
  await waitFor(() => service.events.filter((event) => event.type === 'turn-end').length === 1)
  assert.equal(bodies[0].includeReasoning, undefined)
  assert.equal(service.events.some((event) => event.type === 'frame' && ['thinking', 'reasoning'].includes(event.frame.type)), false)

  config = resolveConfig({
    baseUrl: server.baseUrl,
    apiKey: 'rmk_key',
    timeoutMs: 5000,
    includeReasoning: true,
    includeThinking: true,
  })
  service.events = []
  await service.send({ message: 'two' })
  await waitFor(() => service.events.some((event) => event.type === 'turn-end'))
  assert.equal(bodies[1].includeReasoning, true)
  assert.ok(service.events.some((event) => event.type === 'frame' && event.frame.type === 'thinking'))
  assert.ok(service.events.some((event) => event.type === 'frame' && event.frame.type === 'reasoning'))
  service.dispose()
})

test('chat cancel aborts locally and calls the 1024 terminate endpoint', async (t) => {
  /** @type {any[]} */
  const bodies = []
  /** @type {any[]} */
  const terminated = []
  const server = await startServer((req, res, body) => {
    if (req.url === '/openapi-v3/react/chat/stream') {
      bodies.push(JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(sseFrame({ type: 'meta', conversationId: 'conv-cancel' }))
      res.write(sseFrame({ type: 'delta', content: 'partial' }))
      // keep open until aborted
      req.on('close', () => {})
      return
    }
    if (req.url === '/openapi-v3/react/conversation/terminate') {
      terminated.push(JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: '200', status: 'success', result: { conversationId: 'conv-cancel', status: 'CANCELLED' } }))
      return
    }
    res.writeHead(500)
    res.end('unexpected')
  })
  t.after(() => server.close())

  const config = resolveConfig({ baseUrl: server.baseUrl, apiKey: 'rmk_key', timeoutMs: 5000 })
  const service = new NexAuditChatService({ readConfig: () => config, getMtSso: () => createFakeMtSso() })
  const { conversationId } = await service.send({ message: 'long' })
  await waitFor(() => service.events.some((event) => event.type === 'frame' && event.frame.type === 'meta'))
  await service.cancel(conversationId)
  await waitFor(() => service.events.some((event) => event.type === 'turn-end'))
  assert.deepEqual(terminated, [{ conversationId: 'conv-cancel' }])
  const end = service.events.find((event) => event.type === 'turn-end')
  assert.equal(end.status, 'cancelled')
  assert.equal(bodies[0].persistSessionPointer, false)
  service.dispose()
})

test('chat list, history (with tool calls) and image upload use the 1024 REST endpoints', async (t) => {
  /** @type {any[]} */
  const requests = []
  /** @type {string[]} */
  const uploaded = []
  const server = await startServer((req, res, body) => {
    requests.push({ url: req.url, body, headers: req.headers })
    if (req.url === '/openapi-v2/ai-message/conversation/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        code: '200', status: 'success',
        result: {
          records: [{ conversationId: 'conv-old', status: 'COMPLETED', roundCount: 2, createTime: '2026-12-01 10:00:00', updateTime: '2026-12-02 10:00:00' }],
          page: 1, size: 50, total: 1, pages: 1,
        },
      }))
      return
    }
    if (req.url === '/openapi-v2/ai-message/conversation/messages') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        code: '200', status: 'success',
        result: {
          records: [
            { id: 102, messageRole: 'assistant', messageContent: '回答', messageContentType: 'TEXT', modelName: 'm', createTime: '2026-12-02 10:01:00', token: { totalTokens: 5 } },
            { id: 101, messageRole: 'user', messageContent: '问题 [图像: https://assets.example/pic.png]', messageContentType: 'TEXT', createTime: '2026-12-02 10:00:30' },
          ],
          page: 1, size: 20, total: 2, pages: 1,
        },
      }))
      return
    }
    if (req.url === '/openapi-v2/ai-message/conversation/tool-calls') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: '200', status: 'success', result: { records: [{ toolCallId: 'tc-1', toolName: 'db_query', toolResult: 'rows', toolArguments: '{"sql":"select 1"}', toolSuccess: true }] } }))
      return
    }
    if (req.url === '/openapi-v3/assets/images') {
      uploaded.push(body)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: '200', status: 'success', result: { url: 'https://assets.example/uploaded.png' } }))
      return
    }
    res.writeHead(500)
    res.end('unexpected')
  })
  t.after(() => server.close())

  const config = resolveConfig({ baseUrl: server.baseUrl, apiKey: 'rmk_key', timeoutMs: 5000 })
  const service = new NexAuditChatService({ readConfig: () => config, getMtSso: () => createFakeMtSso() })

  const list = await service.listConversations({ page: 1, size: 50, days: 30 })
  assert.equal(typeof list.identityKey, 'string')
  assert.equal(list.identityKey.length, 16)
  assert.equal(list.conversations[0].conversationId, 'conv-old')
  const listReq = requests.find((item) => item.url === '/openapi-v2/ai-message/conversation/list')
  const listBody = JSON.parse(listReq.body)
  assert.equal(listBody.mis, 'sunhaobo05')
  assert.equal(listBody.size, 50)
  assert.match(listBody.startDate, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  assert.equal(listReq.headers['x-api-key'], 'rmk_key')

  const history = await service.getMessages('conv-old')
  assert.equal(history.messages.length, 2)
  assert.deepEqual(history.messages.map((message) => message.role), ['user', 'assistant'])
  assert.equal(history.messages[0].content, '问题')
  assert.deepEqual(history.messages[0].images, ['https://assets.example/pic.png'])
  assert.equal(history.messages[1].toolCalls[0].toolName, 'db_query')
  assert.equal(history.messages[1].toolCalls[0].status, 'done')
  const messagesReq = requests.find((item) => item.url === '/openapi-v2/ai-message/conversation/messages')
  assert.equal(JSON.parse(messagesReq.body).sortOrder, 'desc')
  const toolReq = requests.find((item) => item.url === '/openapi-v2/ai-message/conversation/tool-calls')
  assert.equal(JSON.parse(toolReq.body).messageId, '102')

  const blob = new Blob(['image-bytes'], { type: 'image/png' })
  const upload = await service.uploadImage(blob)
  assert.equal(upload.url, 'https://assets.example/uploaded.png')
  const uploadReq = requests.find((item) => item.url === '/openapi-v3/assets/images')
  assert.equal(uploadReq.headers['x-api-key'], 'rmk_key')
  assert.equal(uploaded.length, 1)
  service.dispose()
})

test('chat routes dispatch JSON actions and reject unknown actions', async (t) => {
  let upstreamRequests = 0
  const server = await startServer((req, res, body) => {
    upstreamRequests += 1
    if (req.url === '/openapi-v2/ai-message/conversation/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: '200', status: 'success', result: { records: [], page: 1, size: 50, total: 0, pages: 1 } }))
      return
    }
    res.writeHead(500)
    res.end('unexpected')
  })
  t.after(() => server.close())

  const config = resolveConfig({ baseUrl: server.baseUrl, apiKey: 'rmk_key', timeoutMs: 5000 })
  const service = new NexAuditChatService({ readConfig: () => config, getMtSso: () => createFakeMtSso() })
  const identityResponse = await handleChatRequest(service, new Request('http://localhost/api/nexaudit/chat?action=identity'))
  assert.equal(identityResponse.status, 200)
  const identity = await identityResponse.json()
  assert.match(identity.identityKey, /^[0-9a-f]{16}$/)
  assert.equal(upstreamRequests, 0)
  const listResponse = await handleChatRequest(service, new Request('http://localhost/api/nexaudit/chat?action=list'))
  assert.equal(listResponse.status, 200)
  const list = await listResponse.json()
  assert.equal(list.conversations.length, 0)
  const missing = await handleChatRequest(service, new Request('http://localhost/api/nexaudit/chat?action=nope'))
  assert.equal(missing.status, 404)
  const noConversation = await handleChatRequest(service, new Request('http://localhost/api/nexaudit/chat?action=messages'))
  assert.equal(noConversation.status, 400)
  service.dispose()
})
