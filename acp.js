#!/usr/bin/env node
/**
 * ACP bridge entrypoint for DeepSeek Harness NTR mode.
 *
 * Point dsh-ntr's agent launch command at this file:
 *   node <path-to-plugin>/acp.js
 *
 * Credentials and 1024 settings come from the same 【设置】→【灵猫】 profile row
 * the plugin's tool mode uses (see `loadBridgeConfig` in src/config.js), so
 * there is one place to configure and no environment variables are required.
 * This process behaves as an ACP v1 agent over stdio; dsh-ntr owns its
 * lifecycle.
 */

import { createRequire } from 'node:module'

import { createAcpServer } from './src/acp-server.js'
import { loadBridgeConfig } from './src/config.js'

const pkg = createRequire(import.meta.url)('./package.json')

// A closed stdout (client gone) must not crash the process with EPIPE before
// the stdin close handler exits cleanly.
process.stdout.on('error', () => {})

const server = createAcpServer({
  input: process.stdin,
  output: process.stdout,
  error: process.stderr,
  loadConfig: () => loadBridgeConfig(),
  version: pkg.version,
})

server.start()

let exiting = false
const shutdown = () => {
  if (exiting) return
  exiting = true
  server.stop()
  process.exit(0)
}
process.stdin.on('close', shutdown)
process.stdin.on('end', shutdown)
