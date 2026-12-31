/**
 * Test helpers: a loopback HTTP server for fake 1024 responses plus a tiny
 * JSON Schema checker (covers only the keywords this plugin's schemas use).
 */

import http from 'node:http'
import assert from 'node:assert/strict'

/**
 * Start a loopback server. `handler(req, res, body)` receives the fully read
 * request body as a string.
 *
 * @param {(req: http.IncomingMessage, res: http.ServerResponse, body: string) => void | Promise<void>} handler
 * @returns {Promise<{ baseUrl: string, port: number, close: () => Promise<void> }>}
 */
export async function startServer(handler) {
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
    port: address.port,
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/**
 * @param {unknown} frame
 */
export function sseFrame(frame) {
  return `data: ${JSON.stringify(frame)}\n\n`
}

/**
 * Tiny recursive JSON Schema check for the subset this plugin emits.
 *
 * @param {any} schema
 * @param {unknown} value
 * @param {string} [path]
 */
export function assertMatchesSchema(schema, value, path = '$') {
  const type = schema.type
  if (type === 'object') {
    assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), `${path} should be an object`)
    const record = /** @type {Record<string, unknown>} */ (value)
    for (const key of schema.required ?? []) {
      assert.ok(key in record, `${path}.${key} is required`)
    }
    for (const [key, field] of Object.entries(record)) {
      const property = schema.properties?.[key]
      if (property === undefined) {
        assert.notEqual(schema.additionalProperties, false, `${path}.${key} is not allowed`)
        continue
      }
      assertMatchesSchema(property, field, `${path}.${key}`)
    }
    return
  }
  if (type === 'array') {
    assert.ok(Array.isArray(value), `${path} should be an array`)
    value.forEach((item, index) => assertMatchesSchema(schema.items, item, `${path}[${index}]`))
    return
  }
  if (type === 'string') {
    assert.equal(typeof value, 'string', `${path} should be a string`)
    return
  }
  if (type === 'integer') {
    assert.ok(Number.isInteger(value), `${path} should be an integer, got ${JSON.stringify(value)}`)
    return
  }
  if (type === 'number') {
    assert.ok(typeof value === 'number' && Number.isFinite(value), `${path} should be a finite number`)
    return
  }
  if (type === 'boolean') {
    assert.equal(typeof value, 'boolean', `${path} should be a boolean`)
    return
  }
  assert.fail(`unsupported schema type in test helper: ${type}`)
}

/** Resolve after `ms` milliseconds. @param {number} ms */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Minimal fake of the dsh-sso-mt Host service for unit tests.
 *
 * @param {{ connected?: boolean, mis?: string, name?: string, token?: string, tokenError?: Error | null, checkThrows?: boolean }} [options]
 */
export function createFakeMtSso(options = {}) {
  const state = {
    connected: options.connected ?? true,
    mis: options.mis ?? 'sunhaobo05',
    name: options.name ?? '测试用户',
    token: options.token ?? 'at_test_1024',
    tokenError: options.tokenError ?? null,
    checkThrows: options.checkThrows ?? false,
    tokenCalls: [],
  }
  const service = {
    state,
    snapshot() {
      if (!state.connected) return { status: 'signed-out', user: null, error: null }
      return { status: 'connected', user: { mis: state.mis, name: state.name }, error: null }
    },
    async check() {
      if (state.checkThrows) throw new Error('temporary SSO error')
      return service.snapshot()
    },
    async whoami() {
      if (!state.connected) throw new Error('not signed in')
      return { mis: state.mis, name: state.name }
    },
    async getAccessToken(audience) {
      state.tokenCalls.push(audience)
      if (state.tokenError !== null) throw state.tokenError
      return state.token
    },
  }
  return service
}
