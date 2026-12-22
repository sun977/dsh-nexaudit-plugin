import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Readable, Writable } from 'node:stream'

const here = dirname(fileURLToPath(import.meta.url))
const BRIDGE = join(here, '..', 'bridge.mjs')

/**
 * The ACP client SDK used to drive the bridge in tests. dsh-ntr ships it in the
 * DSH profile; allow an explicit override for other machines.
 */
async function loadSdk() {
  const candidates = [
    process.env.ACP_SDK_PATH,
    join(homedir(), '.dsh/profiles/desktop/node_modules/@agentclientprotocol/sdk/dist/acp.js'),
    join(homedir(), '.dsh/profiles/desktop/node_modules/dsh-ntr/node_modules/@agentclientprotocol/sdk/dist/acp.js'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      return await import(pathToFileURL(candidate).href)
    } catch {
      // try the next candidate
    }
  }
  return null
}

const sdk = await loadSdk()

/** @param {string} frame */
const sse = (frame) => `data: ${JSON.stringify(frame)}\n\n`

/** @param {(req: http.IncomingMessage, res: http.ServerResponse, body: string) => void | Promise<void>} handler */
async function startServer(handler) {
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    /** @type {Buffer[]} */
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      Promise.resolve(handler(req, res, Buffer.concat(chunks).toString('utf8'))).catch((error) => {
        if (!res.headersSent) res.writeHead(500)
        res.end(String(error))
      })
    })
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/**
 * Spawn the bridge and connect an ACP client to it.
 *
 * @param {object} options
 * @param {string} [options.settingsPath]
 * @param {(ctx: any, updates: any[], sessionId: string) => Promise<any>} options.run
 */
async function withBridge({ settingsPath, run }) {
  const child = spawn(process.execPath, [BRIDGE], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, A1024_SETTINGS: settingsPath ?? join(tmpdir(), 'no-such-settings.json') },
  })
  const stderr = []
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => stderr.push(chunk))
  const stream = sdk.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
  /** @type {any[]} */
  const updates = []
  try {
    return await sdk
      .client({ name: 'bridge-test' })
      .onNotification('session/update', (c) => {
        updates.push(c.params.update)
      })
      .connectWith(stream, async (ctx) => {
        const init = await ctx.request('initialize', { protocolVersion: sdk.PROTOCOL_VERSION, clientCapabilities: {} })
        return run({ ctx, init }, updates)
      })
  } finally {
    child.kill()
    await new Promise((resolve) => child.once('exit', resolve)).catch(() => {})
  }
}

async function writeSettings(contents) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-test-'))
  const path = join(dir, 'settings.json')
  await writeFile(path, typeof contents === 'string' ? contents : JSON.stringify(contents))
  return { path, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test('ACP handshake works without any settings file', async (t) => {
  if (sdk === null) return t.skip('ACP SDK not found; set ACP_SDK_PATH')
  const result = await withBridge({
    run: async ({ ctx }, updates) => {
      const init = await ctx.request('initialize', { protocolVersion: sdk.PROTOCOL_VERSION, clientCapabilities: {} })
      const created = await ctx.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      return { init, created, updates }
    },
  })
  assert.equal(result.init.protocolVersion, 1)
  assert.equal(result.init.agentInfo.name, '1024 Managed Agent')
  assert.equal(result.init.agentCapabilities.loadSession, false)
  assert.match(result.created.sessionId, /^s_/)
})

test('prompt streams deltas, thoughts and tool calls as ACP updates', async (t) => {
  if (sdk === null) return t.skip('ACP SDK not found; set ACP_SDK_PATH')
  /** @type {any} */
  let received
  /** @type {Record<string, string>} */
  let headers
  const server = await startServer((req, res, body) => {
    headers = /** @type {any} */ (req.headers)
    received = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sse({ type: 'meta', conversationId: 'conv-1', traceId: 't-1', model: 'smart-1024' }))
    res.write(sse({ type: 'thinking', content: '先想' }))
    res.write(sse({ type: 'thinking', content: '一下' }))
    res.write(sse({ type: 'tool', content: '查订单', extension: { toolName: 'order_query', status: 'running' } }))
    res.write(sse({ type: 'delta', content: '答案' }))
    res.write(sse({ type: 'delta', content: '正文' }))
    res.write(sse({ type: 'tool', content: '查到 1 条', extension: { toolName: 'order_query', status: 'done' } }))
    res.write(sse({
      type: 'done', conversationId: 'conv-1', messageId: 'm-1', model: 'smart-1024',
      promptTokens: 7, completionTokens: 3, totalTokens: 10, cachedTokens: 0,
    }))
    res.write('data: [DONE]\n\n')
    res.end()
  })
  t.after(() => server.close())

  const settings = await writeSettings({
    apiKey: 'rmk_test', endpoint: `${server.baseUrl}/openapi-v3/react/chat/stream`, mis: 'sunhaobo05',
  })
  t.after(settings.cleanup)

  const result = await withBridge({
    settingsPath: settings.path,
    run: async ({ ctx }, updates) => {
      const { sessionId } = await ctx.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const response = await ctx.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '  查一下订单  ' }] })
      return { response, updates }
    },
  })

  assert.equal(received.contentList[0].content, '查一下订单')
  assert.equal(received.mis, 'sunhaobo05')
  assert.equal(received.outputType, 'INCREMENTAL')
  assert.equal(received.conversationId, undefined)
  assert.equal(headers['x-api-key'], 'rmk_test')
  assert.match(headers['accept'], /text\/event-stream/)

  assert.equal(result.response.stopReason, 'end_turn')
  assert.deepEqual(result.response.usage, {
    totalTokens: 10, inputTokens: 7, outputTokens: 3, cachedReadTokens: 0,
  })

  const kinds = result.updates.map((u) => u.sessionUpdate)
  assert.deepEqual(kinds, [
    'agent_thought_chunk', 'agent_thought_chunk',
    'tool_call', 'agent_message_chunk', 'agent_message_chunk',
    'tool_call_update',
  ])
  assert.equal(result.updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => u.content.text).join(''), '答案正文')
  assert.equal(result.updates.filter((u) => u.sessionUpdate === 'agent_thought_chunk').map((u) => u.content.text).join(''), '先想一下')

  const call = result.updates.find((u) => u.sessionUpdate === 'tool_call')
  const callUpdate = result.updates.find((u) => u.sessionUpdate === 'tool_call_update')
  assert.equal(call.title, 'order_query')
  assert.equal(call.status, 'in_progress')
  assert.equal(callUpdate.toolCallId, call.toolCallId)
  assert.equal(callUpdate.status, 'completed')
  assert.equal(callUpdate.content[0].content.text, '查到 1 条')
})

test('second prompt carries the conversationId from the first turn', async (t) => {
  if (sdk === null) return t.skip('ACP SDK not found; set ACP_SDK_PATH')
  /** @type {any[]} */
  const bodies = []
  const server = await startServer((_req, res, body) => {
    bodies.push(JSON.parse(body))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sse({ type: 'meta', conversationId: 'conv-9', traceId: 't', model: 'm' }))
    res.write(sse({ type: 'delta', content: 'ok' }))
    res.write(sse({ type: 'done', conversationId: 'conv-9', messageId: 'm', model: 'm' }))
    res.write('data: [DONE]\n\n')
    res.end()
  })
  t.after(() => server.close())

  const settings = await writeSettings({ apiKey: 'rmk_test', endpoint: server.baseUrl, mis: 'u1', channelKey: 'openapi' })
  t.after(settings.cleanup)

  await withBridge({
    settingsPath: settings.path,
    run: async ({ ctx }) => {
      const { sessionId } = await ctx.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      await ctx.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '第一句' }] })
      await ctx.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '第二句' }] })
    },
  })

  assert.equal(bodies.length, 2)
  assert.equal(bodies[0].conversationId, undefined)
  assert.equal(bodies[1].conversationId, 'conv-9')
  assert.equal(bodies[0].channelKey, 'openapi')
  // A bare origin is completed with the canonical stream path.
  assert.ok(bodies[0].contentList[0].content === '第一句')
})

test('session/cancel aborts the HTTP stream and answers cancelled', async (t) => {
  if (sdk === null) return t.skip('ACP SDK not found; set ACP_SDK_PATH')
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(sse({ type: 'meta', conversationId: 'conv-c', traceId: 't', model: 'm' }))
    res.write(sse({ type: 'delta', content: '半截' }))
    // Never ends on its own; the cancel must tear it down.
  })
  t.after(() => server.close())

  const settings = await writeSettings({ apiKey: 'rmk_test', endpoint: server.baseUrl, mis: 'u1' })
  t.after(settings.cleanup)

  const result = await withBridge({
    settingsPath: settings.path,
    run: async ({ ctx }, updates) => {
      const { sessionId } = await ctx.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const promptPromise = ctx.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '慢慢说' }] })
      await new Promise((resolve) => setTimeout(resolve, 100))
      await ctx.notify('session/cancel', { sessionId })
      return { response: await promptPromise, updates }
    },
  })

  assert.equal(result.response.stopReason, 'cancelled')
  assert.ok(result.updates.some((u) => u.sessionUpdate === 'agent_message_chunk' && u.content.text === '半截'))
})

test('HTTP errors and error frames surface as a visible warning', async (t) => {
  if (sdk === null) return t.skip('ACP SDK not found; set ACP_SDK_PATH')
  const server = await startServer((req, res, body) => {
    if (body.includes('触发错误帧')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(sse({ type: 'error', code: '500', message: '远端炸了' }))
      res.end()
      return
    }
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: '401', message: '无效或已禁用的 API Key', status: 'error' }))
  })
  t.after(() => server.close())

  const settings = await writeSettings({ apiKey: 'rmk_bad', endpoint: server.baseUrl, mis: 'u1' })
  t.after(settings.cleanup)

  const result = await withBridge({
    settingsPath: settings.path,
    run: async ({ ctx }, updates) => {
      const { sessionId } = await ctx.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const first = await ctx.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '你好' }] })
      const second = await ctx.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '触发错误帧' }] })
      return { first, second, updates }
    },
  })

  assert.equal(result.first.stopReason, 'end_turn')
  assert.equal(result.second.stopReason, 'end_turn')
  const text = result.updates.map((u) => u.content?.text ?? '').join('\n')
  assert.match(text, /401/)
  assert.match(text, /无效或已禁用的 API Key/)
  assert.match(text, /远端炸了/)
})

test('missing or incomplete settings show a warning instead of crashing', async (t) => {
  if (sdk === null) return t.skip('ACP SDK not found; set ACP_SDK_PATH')
  const settings = await writeSettings({ apiKey: '', endpoint: '', mis: '' })
  t.after(settings.cleanup)

  const result = await withBridge({
    settingsPath: settings.path,
    run: async ({ ctx }, updates) => {
      const { sessionId } = await ctx.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const response = await ctx.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] })
      return { response, updates }
    },
  })
  assert.equal(result.response.stopReason, 'end_turn')
  const text = result.updates.map((u) => u.content?.text ?? '').join('\n')
  assert.match(text, /配置未完成/)
  assert.match(text, /apiKey/)
  assert.match(text, /mis/)
})
