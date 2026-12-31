/**
 * Host-side ACP endpoint for the NexAudit bridge.
 *
 * `dsh-ntr` keeps spawning `node acp.js`; that process is now only a stdio
 * proxy. All ACP protocol handling, config reading and identity resolution
 * (dsh-sso-mt / MIS) stay in this Host process. No dsh-ntr changes are needed.
 */

import net from 'node:net'
import { chmod, mkdir, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { createAcpServer } from './acp-server.js'

/**
 * Build a per-instance socket path. On POSIX keep it short and inside the DSH
 * home (falling back to a temp directory when the path would be too long);
 * on Windows use a named pipe.
 *
 * @param {{ dshHome?: string, platform?: NodeJS.Platform, random?: string }} [options]
 */
export function createAcpSocketPath(options = {}) {
  const platform = options.platform ?? process.platform
  const random = options.random ?? randomBytes(6).toString('hex')
  if (platform === 'win32') return `\\\\.\\pipe\\nexaudit-acp-${random}`
  const home = options.dshHome ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const preferred = join(home, 'nexaudit', `acp-${random}.sock`)
  // AF_UNIX paths are limited to ~104 bytes on macOS. Keep a safe margin.
  if (Buffer.byteLength(preferred) <= 95) return preferred
  return join(tmpdir(), `nexaudit-acp-${random}.sock`)
}

/**
 * @typedef {object} AcpHostOptions
 * @property {string} [socketPath]
 * @property {() => Promise<{ config: any, systemPrompt?: string, mis: string, authCredential?: { accessToken: string } }>} loadConfig
 * @property {{ info?: (message: string) => void, warn?: (message: string) => void }} [logger]
 * @property {string} [version]
 * @property {string} [agentName]
 * @property {NodeJS.Platform} [platform]
 */

/**
 * @param {AcpHostOptions} options
 */
export function createAcpHost(options) {
  const {
    socketPath = createAcpSocketPath({ platform: options.platform }),
    loadConfig,
    logger,
    version,
    agentName = 'NexAudit (灵猫)',
    platform = process.platform,
  } = options

  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set()
  /** @type {Set<{ stop: () => void }>} */
  const servers = new Set()
  let stopped = false
  let startError

  const log = (message) => {
    try {
      logger?.info?.(`[NexAudit][acp-host] ${message}`)
    } catch {
      // logging must never break the ACP connection
    }
  }
  const logError = (message) => {
    try {
      logger?.warn?.(`[NexAudit][acp-host] ${message}`)
    } catch {
      // ignore
    }
  }

  /**
   * @param {import('node:net').Socket} socket
   */
  function attach(socket) {
    sockets.add(socket)
    const errorStream = {
      /** @param {string | Uint8Array} chunk */
      write(chunk) {
        const message = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
        for (const line of message.split(/\r?\n/)) {
          if (line.trim() !== '') logError(line)
        }
        return true
      },
    }
    let acp
    try {
      acp = createAcpServer({
        input: socket,
        output: socket,
        error: /** @type {any} */ (errorStream),
        loadConfig,
        version,
        agentName,
      })
      servers.add(acp)
      acp.start()
    } catch (error) {
      logError(`failed to attach ACP connection: ${error instanceof Error ? error.message : String(error)}`)
      socket.destroy()
      return
    }

    const cleanup = () => {
      sockets.delete(socket)
      servers.delete(acp)
      try {
        acp.stop()
      } catch {
        // already stopped
      }
    }
    socket.once('close', cleanup)
    socket.once('error', (error) => {
      logError(`socket error: ${error.message}`)
      try {
        socket.destroy()
      } catch {
        // already destroyed
      }
    })
  }

  const server = net.createServer(attach)

  /** @type {Promise<void>} */
  let readyPromise = Promise.resolve()
  let readyResolve
  let readyReject
  if (platform !== 'win32') {
    readyPromise = new Promise((resolve, reject) => {
      readyResolve = resolve
      readyReject = reject
    })
  }

  /**
   * Start listening. Returns the readiness promise (resolves with the actual
   * socket path after `listening`/`error`).
   * @returns {Promise<string>}
   */
  function start() {
    if (stopped) return Promise.reject(new Error('ACP host is stopped'))
    const onError = (error) => {
      startError = error
      if (readyReject) readyReject(error)
      logError(`socket listen failed: ${error.message}`)
    }
    server.once('error', onError)
    server.once('listening', () => {
      if (readyResolve) readyResolve()
      log(`listening on ${socketPath}`)
    })
    if (platform !== 'win32') {
      // Create parent directory, clean stale socket, and set private modes.
      const parent = dirname(socketPath)
      Promise.resolve()
        .then(() => mkdir(parent, { recursive: true, mode: 0o700 }))
        .then(() => rm(socketPath, { force: true }))
        .then(() => {
          server.listen(socketPath, () => {
            // chmod is best-effort; the socket is inside a per-user directory.
            void chmod(socketPath, 0o600).catch(() => {})
          })
        })
        .catch((error) => onError(error))
    } else {
      server.listen(socketPath)
    }
    return readyPromise.then(() => socketPath)
  }

  function stop() {
    if (stopped) return Promise.resolve()
    stopped = true
    for (const socket of [...sockets]) {
      try {
        socket.destroy()
      } catch {
        // already closed
      }
    }
    sockets.clear()
    for (const acp of [...servers]) {
      try {
        acp.stop()
      } catch {
        // ignore
      }
    }
    servers.clear()
    /** @type {Promise<void>} */
    const closed = new Promise((resolve) => {
      if (!server.listening) {
        resolve()
        return
      }
      server.close(() => resolve())
    })
    return closed
      .then(() => {
        if (platform !== 'win32') return rm(socketPath, { force: true }).catch(() => {})
        return undefined
      })
  }

  return {
    socketPath,
    start,
    stop,
    get startError() {
      return startError
    },
    /** Test hook: number of live ACP connections. */
    get connectionCount() {
      return sockets.size
    },
  }
}
