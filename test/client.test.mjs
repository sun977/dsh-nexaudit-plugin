import test from 'node:test'
import assert from 'node:assert/strict'

import { GatewayError, buildPayload, chatStream } from '../src/client.js'
import { resolveConfig } from '../src/config.js'
import { sleep, sseFrame, startServer } from './helpers.mjs'

/** @param {string} baseUrl @param {Record<string, unknown>} [overrides] */
function configFor(baseUrl, overrides = {}) {
  return resolveConfig({
    baseUrl,
    apiKey: 'rmk_test_key',
    timeoutMs: 5000,
    ...overrides,
  })
}

/** @param {any} config @param {any} input @param {AbortSignal} [signal] */
function ask(config, input, signal) {
  return chatStream(config, { mis: 'sunhaobo05', ...input }, signal)
}

test('buildPayload uses INCREMENTAL deltas and omits unset optional fields', () => {
  const config = configFor('https://1024.sankuai.com')
  const payload = buildPayload(config, { message: 'hi', mis: 'sunhaobo05' })
  assert.deepEqual(payload, {
    contentList: [{ type: 'TEXT', content: 'hi' }],
    mis: 'sunhaobo05',
    persistSessionPointer: false,
    outputType: 'INCREMENTAL',
    channelKey: 'openapi',
  })

  const bare = buildPayload(configFor('https://1024.sankuai.com', { channelKey: '' }), {
    message: 'hi',
    mis: 'sunhaobo05',
    conversationId: 'conv-1',
    systemPrompt: 'be terse',
    model: 'deepseek-chat',
    includeReasoning: true,
  })
  assert.equal(bare.persistSessionPointer, false)
  assert.equal(bare.channelKey, 'openapi')
  assert.equal(bare.conversationId, 'conv-1')
  assert.equal(bare.systemPrompt, 'be terse')
  assert.equal(bare.model, 'deepseek-chat')
  assert.equal(bare.includeReasoning, true)
})

test('chatStream posts to the SSE endpoint with the expected headers and folds all frames', async (t) => {
  /** @type {{ method?: string, url?: string, headers?: import('node:http').IncomingHttpHeaders, body?: any }} */
  const seen = {}
  const server = await startServer((req, res, body) => {
    seen.method = req.method
    seen.url = req.url
    seen.headers = req.headers
    seen.body = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-abc', traceId: 'trace-1', model: 'smart-1024', qid: 'q1' }))
    res.write(sseFrame({ type: 'audit', pass: true }))
    res.write(sseFrame({ type: 'thinking', index: 0, content: '先想一下' }))
    res.write(sseFrame({ type: 'reasoning', index: 0, content: '推理' }))
    res.write(sseFrame({ type: 'tool', index: 0, content: '正在查询订单', extension: { toolName: 'order_query', status: 'running', parameters: {} } }))
    res.write(sseFrame({ type: 'delta', index: 0, content: '你好，' }))
    res.write(sseFrame({ type: 'delta', index: 0, content: '世界' }))
    res.write(sseFrame({ type: 'future-frame-type', content: 'ignore me' }))
    res.write(sseFrame({
      type: 'done',
      conversationId: 'conv-abc',
      messageId: 'msg-9',
      model: 'smart-1024',
      promptTokens: 10,
      completionTokens: 4,
      totalTokens: 14,
      cachedTokens: 2,
      cacheWriteTokens: 1,
    }))
    res.write('data: [DONE]\n\n')
    res.end()
  })
  t.after(() => server.close())

  const config = configFor(server.baseUrl, { includeThinking: true })
  const result = await ask(config, { message: '查一下我的订单' }, undefined)

  assert.equal(seen.method, 'POST')
  assert.equal(seen.url, '/openapi-v3/react/chat/stream')
  assert.equal(seen.headers?.['x-api-key'], 'rmk_test_key')
  assert.equal(seen.headers?.['accept'], 'text/event-stream')
  assert.equal(seen.headers?.['content-type'], 'application/json')
  assert.deepEqual(seen.body.contentList, [{ type: 'TEXT', content: '查一下我的订单' }])
  assert.equal(seen.body.outputType, 'INCREMENTAL')
  assert.equal(seen.body.mis, 'sunhaobo05')

  assert.equal(result.content, '你好，世界')
  assert.equal(result.conversationId, 'conv-abc')
  assert.equal(result.messageId, 'msg-9')
  assert.equal(result.model, 'smart-1024')
  assert.equal(result.traceId, 'trace-1')
  assert.equal(result.thinking, '先想一下推理')
  assert.deepEqual(result.tokens, {
    promptTokens: 10,
    completionTokens: 4,
    totalTokens: 14,
    cachedTokens: 2,
    cacheWriteTokens: 1,
  })
  assert.equal(result.toolCalls.length, 1)
  assert.equal(result.toolCalls[0].toolName, 'order_query')
  assert.equal(result.toolCalls[0].status, 'running')
  assert.equal(result.toolCalls[0].content, '正在查询订单')
  assert.ok(result.elapsedMs >= 0)
})

test('chatStream survives a multi-byte character split across network chunks', async (t) => {
  const full = sseFrame({ type: 'meta', conversationId: 'c1', model: 'm' })
    + sseFrame({ type: 'delta', content: '中文 emoji 🚀 混排' })
    + sseFrame({ type: 'delta', content: '结束' })
    + sseFrame({ type: 'done', promptTokens: 1, completionTokens: 2, totalTokens: 3 })
  const bytes = Buffer.from(full, 'utf8')

  const server = await startServer(async (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    // Dribble out one byte at a time so UTF-8 sequences and CRLF/blank-line
    // separators are constantly split across chunks.
    for (let i = 0; i < bytes.length; i += 1) {
      res.write(bytes.subarray(i, i + 1))
      if (i % 16 === 0) await sleep(1)
    }
    res.end()
  })
  t.after(() => server.close())

  const result = await ask(configFor(server.baseUrl), { message: 'hi' }, undefined)
  assert.equal(result.content, '中文 emoji 🚀 混排结束')
  assert.equal(result.conversationId, 'c1')
  assert.equal(result.model, 'm')
  assert.equal(result.tokens.totalTokens, 3)
})

test('thinking/reasoning text is dropped unless collection is enabled', async (t) => {
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'thinking', content: 'secret' }))
    res.write(sseFrame({ type: 'reasoning', content: 'more' }))
    res.write(sseFrame({ type: 'delta', content: 'answer' }))
    res.end('data: [DONE]\n\n')
  })
  t.after(() => server.close())

  const result = await ask(configFor(server.baseUrl), { message: 'hi' }, undefined)
  assert.equal(result.content, 'answer')
  assert.equal(result.thinking, '')
})

test('chatStream forwards only a conversationId passed by the caller', async (t) => {
  /** @type {any} */
  let payload
  const server = await startServer((_req, res, body) => {
    payload = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(sseFrame({ type: 'delta', content: 'ok' }))
  })
  t.after(() => server.close())

  const config = configFor(server.baseUrl, { conversationId: 'ignored-config-id' })
  const result = await ask(config, { message: 'hi' }, undefined)
  assert.equal(payload.conversationId, undefined)

  const explicit = await ask(config, { message: 'hi', conversationId: 'conv-arg' }, undefined)
  assert.equal(payload.conversationId, 'conv-arg')
  assert.equal(result.conversationId, '')
  assert.equal(explicit.conversationId, 'conv-arg')
})

test('chatStream turns a 401 error envelope into an actionable GatewayError', async (t) => {
  const server = await startServer((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: '401', message: '无效或已禁用的 API Key', status: 'error' }))
  })
  t.after(() => server.close())

  await assert.rejects(
    ask(configFor(server.baseUrl), { message: 'hi' }, undefined),
    (error) => {
      assert.ok(error instanceof GatewayError)
      assert.equal(error.status, 401)
      assert.equal(error.code, '401')
      assert.match(error.message, /HTTP 401/)
      assert.match(error.message, /无效或已禁用的 API Key/)
      return true
    },
  )
})

test('chatStream reports a non-JSON error body by its status and snippet', async (t) => {
  const server = await startServer((_req, res) => {
    res.writeHead(502, { 'Content-Type': 'text/html' })
    res.end('<html><body>Bad Gateway</body></html>')
  })
  t.after(() => server.close())

  await assert.rejects(
    ask(configFor(server.baseUrl), { message: 'hi' }, undefined),
    (error) => {
      assert.ok(error instanceof GatewayError)
      assert.equal(error.status, 502)
      assert.match(error.message, /HTTP 502/)
      assert.match(error.message, /Bad Gateway/)
      return true
    },
  )
})

test('chatStream throws when the stream carries an error frame', async (t) => {
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'delta', content: '部分输出' }))
    res.write(sseFrame({ type: 'error', code: 'E_QUOTA', message: '额度已用尽' }))
    res.end()
  })
  t.after(() => server.close())

  await assert.rejects(
    ask(configFor(server.baseUrl), { message: 'hi' }, undefined),
    (error) => {
      assert.ok(error instanceof GatewayError)
      assert.equal(error.code, 'E_QUOTA')
      assert.match(error.message, /额度已用尽/)
      return true
    },
  )
})

test('chatStream fails with a timeout message when the stream stalls', async (t) => {
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'meta', conversationId: 'c' }))
    // never end
  })
  t.after(() => server.close())

  await assert.rejects(
    ask(configFor(server.baseUrl, { timeoutMs: 80 }), { message: 'hi' }, undefined),
    (error) => {
      assert.ok(error instanceof GatewayError)
      assert.match(error.message, /请求超时/)
      assert.match(error.message, /80 ms/)
      return true
    },
  )
})

test('chatStream preserves AbortError when the caller aborts', async (t) => {
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'delta', content: 'start' }))
    // keep the stream open
  })
  t.after(() => server.close())

  const controller = new AbortController()
  const pending = ask(configFor(server.baseUrl), { message: 'hi' }, controller.signal)
  setTimeout(() => controller.abort(), 60)

  await assert.rejects(pending, (error) => {
    assert.ok(error instanceof Error)
    assert.equal(error.name, 'AbortError')
    return true
  })
})

test('chatStream wraps a connection refusal into a GatewayError', async () => {
  // Port 1 on loopback: nothing listens there, so connect fails immediately.
  const config = configFor('http://127.0.0.1:1', { timeoutMs: 2000 })
  await assert.rejects(
    ask(config, { message: 'hi' }, undefined),
    (error) => {
      assert.ok(error instanceof GatewayError)
      assert.match(error.message, /请求失败/)
      return true
    },
  )
})

test('chatStream tolerates a stream that ends without done or [DONE]', async (t) => {
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'delta', content: 'partial answer' }))
    res.end()
  })
  t.after(() => server.close())

  const result = await ask(configFor(server.baseUrl), { message: 'hi' }, undefined)
  assert.equal(result.content, 'partial answer')
  assert.deepEqual(result.tokens, {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
  })
})
