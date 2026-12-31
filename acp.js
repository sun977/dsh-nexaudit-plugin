#!/usr/bin/env node
/**
 * stdio ↔ Host ACP socket proxy for dsh-ntr.
 *
 * `dsh-ntr` still launches `node acp.js`; the ACP server, config and
 * `dsh-sso-mt` identity resolution live in the NexAudit Host plugin. This
 * process only forwards ACP JSON-RPC frames over the local socket named by
 * `NEXAUDIT_ACP_SOCKET` (set by the Host plugin and inherited by NTR children).
 *
 * stdout carries ACP protocol frames only; diagnostics go to stderr.
 */

import net from 'node:net'

process.stdout.on('error', () => {})

const socketPath = typeof process.env.NEXAUDIT_ACP_SOCKET === 'string'
  ? process.env.NEXAUDIT_ACP_SOCKET.trim()
  : ''

if (socketPath === '') {
  process.stderr.write(
    '[NexAudit][acp] NEXAUDIT_ACP_SOCKET 未设置：请确认 DSH 已加载并启用 NexAudit 插件（acp.js 本身不再读取配置或登录 SSO）。\n',
  )
  process.exit(1)
}

let connected = false
let inputEnded = false
let exiting = false
const exit = (code) => {
  if (exiting) return
  exiting = true
  process.exit(code)
}

const socket = net.connect(socketPath)

socket.on('connect', () => {
  connected = true
  process.stdin.pipe(socket, { end: false })
  socket.pipe(process.stdout, { end: false })
  if (inputEnded) socket.end()
})

socket.on('error', (error) => {
  process.stderr.write(
    `[NexAudit][acp] 无法连接 Host ACP socket（${socketPath}）：${error.message}。请确认 DSH 正在运行且 NexAudit 插件已启用。\n`,
  )
  exit(1)
})

socket.on('close', () => {
  // ACP stdout has been flushed by the pipe; the client sees EOF and can
  // restart the agent if needed.
  exit(0)
})

const onInputEnd = () => {
  inputEnded = true
  if (connected) socket.end()
}
process.stdin.on('end', onInputEnd)
process.stdin.on('close', onInputEnd)
