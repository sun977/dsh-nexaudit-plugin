import test from 'node:test'
import assert from 'node:assert/strict'

import { apply, inject, name } from '../index.js'
import { ConfigError, resolveConfig } from '../src/config.js'
import { createTools, renderResult } from '../src/tools.js'
import { assertMatchesSchema, createFakeMtSso, sseFrame, startServer } from './helpers.mjs'

const MTSO = createFakeMtSso()
/** @param {any} configOrRead @param {any} [mtSso] */
const tools = (configOrRead, mtSso = MTSO) => createTools(configOrRead, { getMtSso: () => mtSso })

/** @param {unknown} [config] */
function fakeContext(config) {
  /** @type {any[]} */
  const registered = []
  /** @type {string[]} */
  const warnings = []
  const ctx = {
    mtSso: MTSO,
    tools: {
      register(definition) {
        registered.push(definition)
      },
    },
    logger: {
      info() {},
      warn(message) {
        warnings.push(message)
      },
    },
  }
  return { ctx, registered, warnings, config }
}

test('plugin exports the Cordis contract and registers the ask and conversation-info tools', () => {
  assert.equal(name, 'NexAudit-CatPawStudio')
  assert.deepEqual(inject, ['tools'])

  const { ctx, registered } = fakeContext()
  apply(ctx, { apiKey: 'rmk_x', mis: 'sunhaobo05' })
  assert.equal(registered.length, 2)
  assert.deepEqual(registered.map((tool) => tool.name), ['ask_nexaudit_agent', 'get_nexaudit_conversation'])
  assert.ok(Array.isArray(registered[0].output.render(['x'], {
    content: 'c', conversationId: '', messageId: '', model: '', traceId: '', thinking: '',
    elapsedMs: 1, tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 },
    toolCalls: [],
  })))
  const info = registered[1].output.render({}, { conversationId: '', sessionId: '' })
  assert.match(info[0].text, /还没有绑定 1024 会话 ID/)
  const linked = registered[1].output.render({}, { conversationId: 'dsn-A', sessionId: 'dsn-A' })
  assert.match(linked[0].text, /当前 1024 会话 ID：dsn-A/)
  assert.match(linked[0].text, /与 1024 会话 ID 相同/)
})

test('apply warns but still loads when credentials are empty', () => {
  const { ctx, registered, warnings } = fakeContext()
  apply(ctx, {})
  assert.equal(registered.length, 2)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /apiKey is empty/)
  assert.match(warnings[0], /美团 SSO/)
})

test('apply rejects structurally invalid config with ConfigError', () => {
  const { ctx } = fakeContext()
  assert.throws(() => apply(ctx, { baseUrl: 'not-a-url' }), ConfigError)
  assert.throws(() => apply(ctx, { channelKey: 'bogus' }), ConfigError)
  assert.throws(() => apply(ctx, { timeoutMs: 0 }), ConfigError)
  assert.throws(() => apply(ctx, { includeReasoning: 'yes' }), ConfigError)
  assert.throws(() => apply(ctx, { apiKey: 123 }), ConfigError)
})

test('execute streams a 1024 answer and produces a schema-valid canonical value', async (t) => {
  /** @type {any} */
  let received
  const server = await startServer((_req, res, body) => {
    received = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-1', traceId: 't-1', model: 'smart-1024' }))
    res.write(sseFrame({ type: 'tool', content: '查订单', extension: { toolName: 'order_query', status: 'done' } }))
    res.write(sseFrame({ type: 'delta', content: '答案' }))
    res.write(sseFrame({ type: 'delta', content: '正文' }))
    res.write(sseFrame({
      type: 'done', conversationId: 'conv-1', messageId: 'm-1', model: 'smart-1024',
      promptTokens: 7, completionTokens: 3, totalTokens: 10, cachedTokens: 0, cacheWriteTokens: 0,
    }))
    res.write('data: [DONE]\n\n')
    res.end()
  })
  t.after(() => server.close())

  const [tool] = tools(resolveConfig({
    baseUrl: server.baseUrl, apiKey: 'rmk_test_key', mis: 'sunhaobo05', timeoutMs: 5000,
  }))
  const value = await tool.execute({ message: '  查一下订单  ', conversationId: 'conv-1' }, {})
  assert.equal(received.contentList[0].content, '查一下订单')
  assert.equal(received.conversationId, 'conv-1')
  assert.equal(received.outputType, 'INCREMENTAL')
  assert.equal(received.persistSessionPointer, false)
  assert.equal(received.mis, 'sunhaobo05')

  assertMatchesSchema(tool.output.schema, value)
  assert.equal(value.content, '答案正文')
  assert.equal(value.conversationId, 'conv-1')
  assert.equal(value.messageId, 'm-1')
  assert.equal(value.traceId, 't-1')

  const rendered = tool.output.render({ message: '查一下订单' }, value)
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /答案正文/)
  assert.match(rendered[0].text, /conversationId=conv-1/)
  assert.match(rendered[0].text, /model=smart-1024/)
  assert.match(rendered[0].text, /tokens=7\+3=10/)
  assert.match(rendered[0].text, /tools=order_query/)
  assert.match(rendered[0].text, /traceId=t-1/)
})

test('execute refuses to call out before credentials are filled in', async () => {
  const [tool] = tools(resolveConfig({ baseUrl: 'https://1024.sankuai.com' }))
  await assert.rejects(tool.execute({ message: 'hi' }, {}), /配置未完成/)
  await assert.rejects(tool.execute({ message: 'hi' }, {}), /apiKey/)
  await assert.rejects(tool.execute({ message: 'hi' }, {}), /美团 SSO/)
})

test('execute validates arguments before touching the network', async () => {
  const [tool] = tools(resolveConfig({ apiKey: 'rmk_x', mis: 'sunhaobo05' }))
  await assert.rejects(tool.execute({}, {}), /message 必填/)
  await assert.rejects(tool.execute({ message: '   ' }, {}), /message 必填/)
  await assert.rejects(tool.execute({ message: null }, {}), /message 必填/)
  await assert.rejects(tool.execute({ message: 'hi', conversationId: 42 }, {}), /conversationId/)
  await assert.rejects(tool.execute({ message: 'hi', includeReasoning: 'maybe' }, {}), /includeReasoning/)
})

test('empty string and null optional arguments fall back to the documented defaults', async (t) => {
  /** @type {any} */
  let received
  const server = await startServer((_req, res, body) => {
    received = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'delta', content: 'ok' }))
    res.write(sseFrame({ type: 'done', conversationId: 'c-blank' }))
    res.end('data: [DONE]\n\n')
  })
  t.after(() => server.close())

  const [tool] = tools(resolveConfig({
    baseUrl: server.baseUrl, apiKey: 'rmk_x', mis: 'sunhaobo05', channelKey: '', timeoutMs: 5000,
  }))

  // The model filling every optional property with "" or null must not error.
  const value = await tool.execute({
    message: 'hi',
    conversationId: '',
    systemPrompt: '   ',
    model: null,
    includeReasoning: '',
  }, {})
  assert.equal(value.content, 'ok')
  assert.equal(received.conversationId, undefined)
  assert.equal(received.systemPrompt, undefined)
  assert.equal(received.model, undefined)
  assert.equal(received.includeReasoning, undefined)
  assert.equal(received.channelKey, undefined)

  // Null optionals behave the same way.
  await tool.execute({ message: 'hi', conversationId: null, systemPrompt: null, includeReasoning: null }, {})
  assert.equal(received.includeReasoning, undefined)

  // Boolean strings, which models sometimes emit, are honoured.
  await tool.execute({ message: 'hi', includeReasoning: 'true' }, {})
  assert.equal(received.includeReasoning, true)
  await tool.execute({ message: 'hi', includeReasoning: 'false' }, {})
  assert.equal(received.includeReasoning, undefined)
})

test('execute propagates 1024 errors and does not snapshot timeoutMs into the definition', async (t) => {
  const server = await startServer((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: '401', message: '无效或已禁用的 API Key', status: 'error' }))
  })
  t.after(() => server.close())

  const [tool] = tools(resolveConfig({
    baseUrl: server.baseUrl, apiKey: 'rmk_bad', mis: 'sunhaobo05', timeoutMs: 12345,
  }))
  // The live config is the only timeout authority; a definition-level snapshot
  // would cap a timeout the user raised in 【设置】.
  assert.equal(tool.timeoutMs, undefined)
  await assert.rejects(tool.execute({ message: 'hi' }, {}), (error) => {
    assert.equal(error.status, 401)
    assert.match(error.message, /无效或已禁用的 API Key/)
    return true
  })
})

test('raising timeoutMs through the config reader takes effect without re-registering', async (t) => {
  const server = await startServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
      res.write(sseFrame({ type: 'delta', content: 'slow answer' }))
      res.write(sseFrame({ type: 'done', conversationId: 'c-slow', messageId: 'm-slow' }))
      res.end('data: [DONE]\n\n')
    }, 120)
  })
  t.after(() => server.close())

  const live = { baseUrl: server.baseUrl, apiKey: 'rmk_x', mis: 'sunhaobo05', timeoutMs: 40 }
  const [tool] = tools(() => resolveConfig(live))

  await assert.rejects(tool.execute({ message: 'hi' }, {}), /请求超时/)
  live.timeoutMs = 5000
  const value = await tool.execute({ message: 'hi' }, {})
  assert.equal(value.content, 'slow answer')
  assert.equal(value.conversationId, 'c-slow')
})

test('reuses the last conversationId per DSH session until newConversation is requested', async (t) => {
  /** @type {any[]} */
  const payloads = []
  let created = 0
  const server = await startServer((_req, res, body) => {
    const payload = JSON.parse(body)
    payloads.push(payload)
    const conversationId = typeof payload.conversationId === 'string' && payload.conversationId !== ''
      ? payload.conversationId
      : `conv-new-${++created}`
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'meta', conversationId, model: 'm' }))
    res.write(sseFrame({ type: 'delta', content: 'ok' }))
    res.write(sseFrame({ type: 'done', conversationId, messageId: 'msg' }))
    res.end('data: [DONE]\n\n')
  })
  t.after(() => server.close())

  const [tool, infoTool] = tools(resolveConfig({
    baseUrl: server.baseUrl, apiKey: 'rmk_x', mis: 'sunhaobo05', timeoutMs: 5000,
  }))

  const sessionA = { agent: { id: 'dsn-A' } }
  const sessionB = { agent: { id: 'dsn-B' } }

  // The DSH session id itself is the 1024 conversationId, even before any call.
  const before = await infoTool.execute({}, sessionA)
  assert.deepEqual(before, { conversationId: 'dsn-A', sessionId: 'dsn-A' })
  assertMatchesSchema(infoTool.output.schema, before)
  const beforeText = infoTool.output.render({}, before)[0].text
  assert.match(beforeText, /当前 1024 会话 ID：dsn-A/)
  assert.match(beforeText, /与 1024 会话 ID 相同/)

  // First call in session A sends the DSH session id as conversationId.
  const first = await tool.execute({ message: 'one' }, sessionA)
  assert.equal(first.conversationId, 'dsn-A')
  assert.equal(payloads[0].conversationId, 'dsn-A')

  // The info tool shows the shared id.
  const bound = await infoTool.execute({}, sessionA)
  assert.deepEqual(bound, { conversationId: 'dsn-A', sessionId: 'dsn-A' })
  assertMatchesSchema(infoTool.output.schema, bound)
  assert.match(infoTool.output.render({}, bound)[0].text, /DSH 会话 ID：dsn-A/)

  // Follow-up calls in the same DSH session reuse it without passing conversationId.
  await tool.execute({ message: 'two' }, sessionA)
  assert.equal(payloads[1].conversationId, 'dsn-A')
  await tool.execute({ message: 'three', conversationId: '' }, sessionA)
  assert.equal(payloads[2].conversationId, 'dsn-A')

  // A different DSH session uses its own session id.
  const other = await tool.execute({ message: 'hi' }, sessionB)
  assert.equal(other.conversationId, 'dsn-B')
  assert.equal(payloads[3].conversationId, 'dsn-B')

  // An explicit conversationId still overrides the inferred one, and becomes the new memory.
  await tool.execute({ message: 'explicit', conversationId: 'conv-explicit' }, sessionA)
  assert.equal(payloads[4].conversationId, 'conv-explicit')
  await tool.execute({ message: 'after explicit' }, sessionA)
  assert.equal(payloads[5].conversationId, 'conv-explicit')

  // Starting a new conversation derives a fresh id from the DSH session id and remembers it.
  const fresh = await tool.execute({ message: 'new', newConversation: true }, sessionA)
  assert.match(payloads[6].conversationId, /^dsn-A-[0-9a-f]{8}$/)
  assert.equal(fresh.conversationId, payloads[6].conversationId)
  await tool.execute({ message: 'continue new' }, sessionA)
  assert.equal(payloads[7].conversationId, payloads[6].conversationId)
  await tool.execute({ message: 'b again' }, sessionB)
  assert.equal(payloads[8].conversationId, 'dsn-B')

  // Without a DSH session id and without a configured default, nothing is sent and 1024 assigns one.
  const [plainTool, plainInfo] = tools(resolveConfig({
    baseUrl: server.baseUrl, apiKey: 'rmk_x', mis: 'sunhaobo05', timeoutMs: 5000,
  }))
  assert.deepEqual(await plainInfo.execute({}, {}), { conversationId: '', sessionId: '' })
  assert.match(plainInfo.output.render({}, { conversationId: '', sessionId: '' })[0].text, /还没有绑定 1024 会话 ID/)
  const unbound = await plainTool.execute({ message: 'no session' }, {})
  assert.equal(payloads[9].conversationId, undefined)
  assert.match(unbound.conversationId, /^conv-new-\d+$/)
})

test('renderResult reports an empty answer explicitly and hides the token footer when absent', () => {
  const rendered = renderResult({
    content: '', conversationId: '', messageId: '', model: '', traceId: '', thinking: '',
    elapsedMs: 12, tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 },
    toolCalls: [],
  })
  assert.match(rendered[0].text, /空内容/)
  assert.match(rendered[0].text, /conversationId=-/)
  assert.ok(!rendered[0].text.includes('tokens='))
  assert.match(rendered[0].text, /elapsed=12ms/)
})

test('renderResult includes thinking inside a wrapper when present', () => {
  const rendered = renderResult({
    content: '答案', conversationId: 'c', messageId: '', model: 'm', traceId: '', thinking: '思考过程',
    elapsedMs: 5, tokens: { promptTokens: 1, completionTokens: 1, totalTokens: 2, cachedTokens: 0, cacheWriteTokens: 0 },
    toolCalls: [],
  })
  assert.match(rendered[0].text, /<thinking>\n思考过程\n<\/thinking>/)
})

test('legacy mis in the profile is ignored with a warning', () => {
  const { ctx, warnings } = fakeContext()
  apply(ctx, { apiKey: 'rmk_x', mis: 'legacy-user' })
  assert.ok(warnings.some((message) => /mis 字段已忽略/.test(message)))
})

test('missing dsh-sso-mt fails closed with an actionable error', async () => {
  const [tool] = createTools(resolveConfig({ apiKey: 'rmk_x' }), { getMtSso: () => undefined })
  await assert.rejects(tool.execute({ message: 'hi' }, {}), (error) => {
    assert.match(error.message, /dsh-sso-mt/)
    assert.match(error.message, /美团 SSO/)
    return true
  })
})

test('switching SSO accounts never continues the previous account conversation', async (t) => {
  /** @type {any[]} */
  const payloads = []
  const server = await startServer((_req, res, body) => {
    const payload = JSON.parse(body)
    payloads.push(payload)
    const conversationId = payload.conversationId || `conv-${payloads.length}`
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'meta', conversationId }))
    res.write(sseFrame({ type: 'delta', content: 'ok' }))
    res.write(sseFrame({ type: 'done', conversationId }))
    res.end('data: [DONE]\n\n')
  })
  t.after(() => server.close())

  const mtSso = createFakeMtSso({ mis: 'user-a' })
  const [tool] = tools(resolveConfig({ baseUrl: server.baseUrl, apiKey: 'rmk_x', timeoutMs: 5000 }), mtSso)
  const exec = { agent: { id: 'dsn-A' } }

  await tool.execute({ message: 'one' }, exec)
  assert.equal(payloads[0].mis, 'user-a')
  assert.equal(payloads[0].conversationId, 'dsn-A')

  mtSso.state.mis = 'user-b'
  await tool.execute({ message: 'two' }, exec)
  assert.equal(payloads[1].mis, 'user-b')
  assert.match(payloads[1].conversationId, /^dsn-A-[0-9a-f]{8}$/)
  assert.notEqual(payloads[1].conversationId, 'dsn-A')

  mtSso.state.mis = 'user-a'
  await tool.execute({ message: 'three' }, exec)
  assert.equal(payloads[2].mis, 'user-a')
  assert.equal(payloads[2].conversationId, 'dsn-A')
})

test('useSsoAuthCredential is off by default and degrades when token exchange fails', async (t) => {
  /** @type {any[]} */
  const payloads = []
  const server = await startServer((_req, res, body) => {
    payloads.push(JSON.parse(body))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-auth' }))
    res.write(sseFrame({ type: 'delta', content: 'ok' }))
    res.write(sseFrame({ type: 'done', conversationId: 'conv-auth' }))
    res.end('data: [DONE]\n\n')
  })
  t.after(() => server.close())

  const base = resolveConfig({ baseUrl: server.baseUrl, apiKey: 'rmk_x', timeoutMs: 5000 })
  const offSso = createFakeMtSso()
  const [offTool] = tools(base, offSso)
  await offTool.execute({ message: 'hi' }, {})
  assert.equal(payloads[0].authCredential, undefined)
  assert.equal(offSso.state.tokenCalls.length, 0)

  const onSso = createFakeMtSso({ token: 'employee-at' })
  const [onTool] = tools(resolveConfig({ baseUrl: server.baseUrl, apiKey: 'rmk_x', timeoutMs: 5000, useSsoAuthCredential: true }), onSso)
  await onTool.execute({ message: 'hi' }, {})
  assert.deepEqual(payloads[1].authCredential, { accessToken: 'employee-at' })
  assert.deepEqual(onSso.state.tokenCalls, ['a3843acba7'])

  const failingSso = createFakeMtSso({ tokenError: new Error('permission-denied') })
  /** @type {unknown[]} */
  const authErrors = []
  const [failingTool] = createTools(
    resolveConfig({ baseUrl: server.baseUrl, apiKey: 'rmk_x', timeoutMs: 5000, useSsoAuthCredential: true }),
    { getMtSso: () => failingSso, onAuthError: (error) => authErrors.push(error) },
  )
  const value = await failingTool.execute({ message: 'hi' }, {})
  assert.equal(value.content, 'ok')
  assert.equal(payloads[2].authCredential, undefined)
  assert.equal(authErrors.length, 1)
})
