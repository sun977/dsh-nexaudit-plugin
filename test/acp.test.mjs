import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createAcpHost } from '../src/acp-host.js'
import { assertReady, resolveConfig } from '../src/config.js'
import { resolveRequestIdentity } from '../src/identity.js'
import { createFakeMtSso, sseFrame, sleep, startServer } from './helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const ACP_ENTRY = join(here, '..', 'acp.js')

/**
 * Start a Host ACP socket (with fake mtSso + mock 1024) and spawn the real
 * acp.js proxy against it. No profile patch/env config is involved anymore.
 *
 * @param {object} options
 * @param {Record<string, unknown>} [options.config]
 * @param {any} [options.mtSso]
 * @param {Record<string, string>} [options.env]
 * @param {(context: any) => Promise<any>} options.run
 */
async function withAcp({ config: overrides = {}, mtSso = createFakeMtSso(), env: extraEnv = {}, run }) {
  const dir = await mkdtemp(join(tmpdir(), 'nexaudit-acp-test-'))
  const socketPath = join(dir, 'acp.sock')
  let currentConfig = resolveConfig({
    apiKey: 'rmk_test_key',
    timeoutMs: 5000,
    ...overrides,
  })
  /** @type {string[]} */
  const hostLogs = []
  const host = createAcpHost({
    socketPath,
    logger: { info: (m) => hostLogs.push(m), warn: (m) => hostLogs.push(m) },
    loadConfig: async () => {
      assertReady(currentConfig)
      const identity = await resolveRequestIdentity(mtSso, currentConfig)
      return {
        config: currentConfig,
        mis: identity.mis,
        ...(identity.authCredential !== undefined ? { authCredential: identity.authCredential } : {}),
        systemPrompt: '',
      }
    },
  })
  await host.start()

  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('A1024_') || key.startsWith('NEXAUDIT_')) delete env[key]
  }
  env.NEXAUDIT_ACP_SOCKET = socketPath
  Object.assign(env, extraEnv)

  const child = spawn(process.execPath, [ACP_ENTRY], { stdio: ['pipe', 'pipe', 'pipe'], env })
  /** @type {string[]} */
  const stderr = []
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => stderr.push(chunk))

  /** @type {Map<number, (message: any) => void>} */
  const pending = new Map()
  /** @type {any[]} */
  const updates = []
  let nextId = 1
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const resolve = pending.get(message.id)
      pending.delete(message.id)
      resolve(message)
      return
    }
    if (message.method === 'session/update') updates.push(message.params.update)
  })

  const client = {
    request(method, params) {
      const id = nextId++
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`timeout waiting for ${method}; stderr=${stderr.join('')}; host=${hostLogs.join('')}`))
        }, 5000)
        pending.set(id, (message) => {
          clearTimeout(timer)
          resolve(message)
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
    },
  }

  try {
    return await run({
      client,
      updates,
      stderr,
      host,
      hostLogs,
      dir,
      mtSso,
      setConfig(next) {
        currentConfig = resolveConfig({
          apiKey: 'rmk_test_key',
          timeoutMs: 5000,
          ...overrides,
          ...next,
        })
      },
    })
  } finally {
    lines.close()
    child.kill()
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve()
      else child.once('exit', resolve)
    })
    await host.stop()
    await rm(dir, { recursive: true, force: true })
  }
}

test('ACP handshake works without any config and session/new allocates an id', async () => {
  await withAcp({
    config: { apiKey: '' },
    run: async ({ client }) => {
      const init = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
      assert.equal(init.error, undefined)
      assert.equal(init.result.protocolVersion, 1)
      assert.equal(init.result.agentInfo.name, 'NexAudit (灵猫)')
      assert.match(init.result.agentInfo.version, /^\d+\.\d+\.\d+$/)
      assert.equal(init.result.agentCapabilities.loadSession, false)
      assert.deepEqual(init.result.authMethods, [])

      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      assert.match(created.result.sessionId, /^lc-acp-/)

      const load = await client.request('session/load', {
        sessionId: created.result.sessionId,
        cwd: process.cwd(),
        mcpServers: [],
      })
      assert.equal(load.error.code, -32601)
    },
  })
})

test('ACP streams text, thinking and tool cards, then continues the same conversation', async (t) => {
  /** @type {any[]} */
  const bodies = []
  /** @type {string[]} */
  const keys = []
  const server = await startServer((req, res, body) => {
    keys.push(String(req.headers['x-api-key']))
    const payload = JSON.parse(body)
    bodies.push(payload)
    const message = payload.contentList?.[0]?.content
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    if (message === 'again') {
      res.write(sseFrame({ type: 'meta', conversationId: 'conv-1', traceId: 't-2', model: 'm-1' }))
      res.write(sseFrame({ type: 'delta', content: 'ok' }))
      res.write(sseFrame({ type: 'done', conversationId: 'conv-1', messageId: 'm-2', model: 'm-1' }))
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-1', traceId: 't-1', model: 'm-1' }))
    res.write(sseFrame({ type: 'thinking', content: '想一想' }))
    res.write(sseFrame({ type: 'reasoning', content: '推理' }))
    res.write(sseFrame({
      type: 'tool',
      content: '查询中',
      extension: { toolName: 'order_query', status: 'running', parameters: { id: 1 } },
    }))
    res.write(sseFrame({
      type: 'tool',
      content: '查询完成',
      extension: { toolName: 'order_query', status: 'done' },
    }))
    res.write(sseFrame({ type: 'delta', content: '你好，' }))
    res.write(sseFrame({ type: 'delta', content: '世界' }))
    res.write(sseFrame({ type: 'audit', pass: true }))
    res.write(sseFrame({ type: 'future-frame', content: 'ignore' }))
    res.write(sseFrame({
      type: 'done',
      conversationId: 'conv-1',
      messageId: 'm-1',
      model: 'm-1',
      promptTokens: 10,
      completionTokens: 4,
      totalTokens: 14,
      cachedTokens: 2,
    }))
    res.write('data: [DONE]\n\n')
    res.end()
  })
  t.after(() => server.close())

  await withAcp({
    config: {
      baseUrl: server.baseUrl,
      apiKey: 'rmk_test_key',
      timeoutMs: 5000,
      includeThinking: true,
      includeReasoning: true,
    },
    run: async ({ client, updates }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const sessionId = created.result.sessionId
      const first = await client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'hello' }],
      })

      assert.equal(first.error, undefined)
      assert.equal(first.result.stopReason, 'end_turn')
      assert.deepEqual(first.result.usage, {
        totalTokens: 14,
        inputTokens: 10,
        outputTokens: 4,
        cachedReadTokens: 2,
      })

      assert.equal(keys[0], 'rmk_test_key')
      assert.equal(bodies[0].mis, 'sunhaobo05')
      assert.equal(bodies[0].outputType, 'INCREMENTAL')
      assert.equal(bodies[0].channelKey, 'openapi')
      assert.equal(bodies[0].persistSessionPointer, false)
      assert.equal(bodies[0].includeReasoning, true)
      assert.equal(bodies[0].conversationId, sessionId)

      assert.deepEqual(updates.map((update) => update.sessionUpdate), [
        'agent_thought_chunk',
        'agent_thought_chunk',
        'tool_call',
        'tool_call_update',
        'agent_message_chunk',
        'agent_message_chunk',
      ])
      assert.equal(updates[0].content.text, '想一想')
      assert.equal(updates[1].content.text, '推理')
      const toolCall = updates[2]
      assert.equal(toolCall.title, 'order_query')
      assert.equal(toolCall.status, 'in_progress')
      assert.deepEqual(toolCall.rawInput, { id: 1 })
      assert.equal(toolCall.content[0].content.text, '查询中')
      const toolUpdate = updates[3]
      assert.equal(toolUpdate.toolCallId, toolCall.toolCallId)
      assert.equal(toolUpdate.status, 'completed')
      assert.equal(toolUpdate.content[0].content.text, '查询完成')
      assert.equal(updates[4].content.text, '你好，')
      assert.equal(updates[5].content.text, '世界')

      updates.length = 0
      const second = await client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'again' }],
      })
      assert.equal(second.result.stopReason, 'end_turn')
      assert.equal(bodies.length, 2)
      assert.equal(bodies[1].conversationId, 'conv-1')
      assert.deepEqual(updates.map((update) => update.content?.text), ['ok'])
    },
  })
})

test('session/cancel aborts the in-flight SSE request and reports cancelled', async (t) => {
  /** @type {NodeJS.Timeout | undefined} */
  let timer
  const server = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-c' }))
    res.write(sseFrame({ type: 'delta', content: 'partial' }))
    timer = setTimeout(() => {
      res.write(sseFrame({ type: 'delta', content: 'late' }))
      res.end()
    }, 2000)
    req.on('close', () => clearTimeout(timer))
  })
  t.after(() => {
    clearTimeout(timer)
    return server.close()
  })

  await withAcp({
    config: {
      baseUrl: server.baseUrl,
      apiKey: 'rmk_test_key',
      timeoutMs: 5000,
    },
    run: async ({ client, updates }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const sessionId = created.result.sessionId
      const promptPromise = client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'long task' }],
      })
      const deadline = Date.now() + 2000
      while (updates.length === 0 && Date.now() < deadline) await sleep(10)
      assert.equal(updates.length, 1)
      assert.equal(updates[0].content.text, 'partial')

      client.notify('session/cancel', { sessionId })
      const result = await promptPromise
      assert.equal(result.result.stopReason, 'cancelled')
      await sleep(50)
      assert.equal(updates.length, 1)
    },
  })
})

test('HTTP errors and error frames surface as chat warnings and keep the process alive', async (t) => {
  const server = await startServer((req, res, body) => {
    const message = JSON.parse(body).contentList?.[0]?.content
    if (message === 'http-error') {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: 401, message: '无效或已禁用的 API Key' }))
      return
    }
    if (message === 'frame-error') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
      res.write(sseFrame({ type: 'error', message: '模型执行失败' }))
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-e' }))
    res.write(sseFrame({ type: 'delta', content: 'recovered' }))
    res.write(sseFrame({ type: 'done', conversationId: 'conv-e', messageId: 'm-e' }))
    res.end()
  })
  t.after(() => server.close())

  await withAcp({
    config: {
      baseUrl: server.baseUrl,
      apiKey: 'rmk_test_key',
      timeoutMs: 5000,
    },
    run: async ({ client, updates }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const sessionId = created.result.sessionId

      const httpError = await client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'http-error' }],
      })
      assert.equal(httpError.result.stopReason, 'end_turn')
      assert.match(updates.at(-1).content.text, /⚠️/)
      assert.match(updates.at(-1).content.text, /401/)
      assert.match(updates.at(-1).content.text, /无效或已禁用的 API Key/)

      const frameError = await client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'frame-error' }],
      })
      assert.equal(frameError.result.stopReason, 'end_turn')
      assert.match(updates.at(-1).content.text, /⚠️/)
      assert.match(updates.at(-1).content.text, /模型执行失败/)

      const recovered = await client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'ok' }],
      })
      assert.equal(recovered.result.stopReason, 'end_turn')
      assert.equal(updates.at(-1).content.text, 'recovered')

      const init = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
      assert.equal(init.result.protocolVersion, 1)
    },
  })
})

test('missing config or signed-out SSO shows a warning without killing the bridge', async () => {
  await withAcp({
    config: { apiKey: '' },
    run: async ({ client, updates }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const result = await client.request('session/prompt', {
        sessionId: created.result.sessionId,
        prompt: [{ type: 'text', text: 'hi' }],
      })
      assert.equal(result.result.stopReason, 'end_turn')
      assert.equal(updates.length, 1)
      assert.match(updates[0].content.text, /⚠️/)
      assert.match(updates[0].content.text, /配置未完成/)
      assert.match(updates[0].content.text, /美团 SSO/)

      const init = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
      assert.equal(init.result.protocolVersion, 1)
    },
  })

  const signedOut = createFakeMtSso({ connected: false })
  await withAcp({
    mtSso: signedOut,
    run: async ({ client, updates }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      await client.request('session/prompt', {
        sessionId: created.result.sessionId,
        prompt: [{ type: 'text', text: 'hi' }],
      })
      assert.match(updates.at(-1).content.text, /⚠️/)
      assert.match(updates.at(-1).content.text, /未登录美团 SSO/)
    },
  })
})

test('ACP seeds the 1024 conversationId with its session id when 1024 reports none', async (t) => {
  /** @type {any[]} */
  const bodies = []
  const server = await startServer((req, res, body) => {
    bodies.push(JSON.parse(body))
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'delta', content: 'ok' }))
    res.write(sseFrame({ type: 'done', messageId: 'm-no-conv' }))
    res.end()
  })
  t.after(() => server.close())

  await withAcp({
    config: { baseUrl: server.baseUrl, timeoutMs: 5000 },
    run: async ({ client }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const sessionId = created.result.sessionId
      assert.match(sessionId, /^lc-acp-/)
      for (const message of ['one', 'two']) {
        const result = await client.request('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: message }],
        })
        assert.equal(result.result.stopReason, 'end_turn')
      }
      assert.equal(bodies.length, 2)
      assert.equal(bodies[0].conversationId, sessionId)
      assert.equal(bodies[1].conversationId, sessionId)
    },
  })
})

test('Host re-reads the live config each turn, so settings-page saves apply without reconnecting', async (t) => {
  /** @type {string[]} */
  const keys = []
  /** @type {any[]} */
  const bodies = []
  const server = await startServer((req, res, body) => {
    keys.push(String(req.headers['x-api-key']))
    bodies.push(JSON.parse(body))
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-r' }))
    res.write(sseFrame({ type: 'delta', content: 'pong' }))
    res.write(sseFrame({ type: 'done', conversationId: 'conv-r', messageId: 'm-r' }))
    res.end()
  })
  t.after(() => server.close())

  await withAcp({
    config: { baseUrl: server.baseUrl, apiKey: 'rmk_first', timeoutMs: 5000 },
    run: async ({ client, setConfig, updates }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const sessionId = created.result.sessionId

      const first = await client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'one' }],
      })
      assert.equal(first.result.stopReason, 'end_turn')
      assert.equal(keys[0], 'rmk_first')

      setConfig({ apiKey: 'rmk_second', baseUrl: server.baseUrl, timeoutMs: 5000, includeThinking: true })
      updates.length = 0
      const second = await client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'two' }],
      })
      assert.equal(second.result.stopReason, 'end_turn')
      assert.equal(keys[1], 'rmk_second')
      assert.equal(updates.at(-1).content.text, 'pong')
    },
  })
})

test('useSsoAuthCredential passes the 1024-audience employee token and falls back on exchange failure', async (t) => {
  /** @type {any[]} */
  const bodies = []
  const server = await startServer((req, res, body) => {
    bodies.push(JSON.parse(body))
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-a' }))
    res.write(sseFrame({ type: 'delta', content: 'ok' }))
    res.write(sseFrame({ type: 'done', conversationId: 'conv-a' }))
    res.end()
  })
  t.after(() => server.close())

  const mtSso = createFakeMtSso()
  await withAcp({
    mtSso,
    config: { baseUrl: server.baseUrl, useSsoAuthCredential: true, timeoutMs: 5000 },
    run: async ({ client }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      await client.request('session/prompt', { sessionId: created.result.sessionId, prompt: [{ type: 'text', text: 'hi' }] })
      assert.equal(bodies[0].authCredential.accessToken, 'at_test_1024')
      assert.deepEqual(mtSso.state.tokenCalls, ['a3843acba7'])
      assert.equal(bodies[0].mis, 'sunhaobo05')
    },
  })

  const failing = createFakeMtSso({ tokenError: new Error('permission-denied') })
  await withAcp({
    mtSso: failing,
    config: { baseUrl: server.baseUrl, useSsoAuthCredential: true, timeoutMs: 5000 },
    run: async ({ client }) => {
      const created = await client.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      await client.request('session/prompt', { sessionId: created.result.sessionId, prompt: [{ type: 'text', text: 'hi' }] })
      assert.equal(bodies[1].authCredential, undefined)
      assert.equal(bodies[1].mis, 'sunhaobo05')
    },
  })
})

test('acp.js fails clearly when NEXAUDIT_ACP_SOCKET is not set', async () => {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('NEXAUDIT_')) delete env[key]
  const child = spawn(process.execPath, [ACP_ENTRY], { stdio: ['ignore', 'pipe', 'pipe'], env })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const code = await new Promise((resolve) => child.once('exit', resolve))
  assert.notEqual(code, 0)
  assert.match(stderr, /NEXAUDIT_ACP_SOCKET/)
  assert.match(stderr, /NexAudit/)
})
