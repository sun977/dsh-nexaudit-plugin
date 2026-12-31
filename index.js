/**
 * NexAudit-CatPawStudio (灵猫): a DeepSeek Harness plugin that lets the DSH agent call
 * 1024 platform Agents through their OpenAPI SSE stream endpoint
 * (`POST /openapi-v3/react/chat/stream`).
 *
 * apiKey / mis are not written in `cordis.patch.yml` by hand: the `Config`
 * schema below declares every field volatile, so DSH renders this row in
 * 【设置】 and saves edits back into the profile patch; `apiKey` is a secret
 * field and never crosses to the browser as a value.
 *
 * @module NexAudit-CatPawStudio
 * @author Sun977
 */

import { createRequire } from 'node:module'

import { assertReady, resolveConfig, unwrapConfig } from './src/config.js'
import { createTools } from './src/tools.js'
import { createAcpHost, createAcpSocketPath } from './src/acp-host.js'
import { resolveRequestIdentity } from './src/identity.js'
import { NexAuditChatService } from './src/chat-service.js'
import { handleChatEventsRequest, handleChatRequest } from './src/chat-routes.js'

const pkg = createRequire(import.meta.url)('./package.json')

export { Config } from './src/schema.js'

export const name = 'NexAudit-CatPawStudio'

/** Log prefix carrying the package version and author for troubleshooting. */
const BUILD_LABEL = `${name} v${pkg.version} by ${pkg.author}`

/** Cordis waits for the tool registry before applying this plugin. */
export const inject = ['tools']

export { ConfigError, DEFAULTS, assertReady, resolveConfig, unwrapConfig } from './src/config.js'
export { GatewayError, buildPayload, chatStream, createAccumulator, reasonOf } from './src/client.js'
export { createSseParser } from './src/sse.js'
export { createTools, renderConversationStatus, renderResult } from './src/tools.js'
export { conversationScope, resolveIdentity, resolveRequestIdentity } from './src/identity.js'

/**
 * Register the 1024 tool(s) against the row's config.
 *
 * Volatile fields arrive as live `{ get() }` references that the settings page
 * updates in place, so the config is re-read on every tool call: saving the
 * settings form takes effect immediately, without restarting the plugin.
 *
 * @param {import('cordis').Context} ctx - Cordis context with `ctx.tools` injected.
 * @param {unknown} rawConfig - the `config` of the `NexAudit-CatPawStudio` row: plain,
 *   or schema-resolved with volatile references per field.
 */
export function apply(ctx, rawConfig) {
  // Validates once up front so a malformed profile row fails loudly at load.
  const initial = resolveConfig(rawConfig)
  const readConfig = () => resolveConfig(rawConfig)
  const legacyMis = typeof unwrapConfig(rawConfig)?.mis === 'string' ? unwrapConfig(rawConfig).mis.trim() : ''
  if (legacyMis !== '') {
    ctx.logger?.warn?.(
      `${BUILD_LABEL}: profile 里的 mis 字段已忽略；用户 MIS 统一取自 DSH 设置 → 美团 SSO 的当前登录账号，请从用户层补丁中删除旧 mis。`,
    )
  }
  const getMtSso = () => {
    try {
      if (typeof ctx.get === 'function') {
        const service = ctx.get('mtSso')
        if (service) return service
      }
    } catch {
      // optional service is not available in this context
    }
    try {
      return ctx.mtSso
    } catch {
      return undefined
    }
  }
  let authWarningShown = false
  const onAuthError = (error) => {
    if (authWarningShown) return
    authWarningShown = true
    const reason = error instanceof Error ? error.message : String(error)
    ctx.logger?.warn?.(
      `${BUILD_LABEL}: 无法通过 dsh-sso-mt 获取 1024 员工 AT，已省略 authCredential 并退回 1024 的 CIBA 链路：${reason}`,
    )
  }
  const definitions = createTools(readConfig, { getMtSso, onAuthError })
  for (const definition of definitions) {
    ctx.tools.register(definition)
  }
  const names = definitions.map((definition) => definition.name).join(', ')
  if (initial.apiKey === '') {
    ctx.logger?.warn(
      `${BUILD_LABEL}: registered ${names}, but apiKey is empty — fill it in under `
      + 'DSH 设置 → 灵猫; tool calls report the missing field until then. '
      + 'MIS 统一取自 DSH 设置 → 美团 SSO 的当前登录用户。',
    )
  } else {
    ctx.logger?.info(`${BUILD_LABEL}: registered ${names} against ${initial.baseUrl}; identity from dsh-sso-mt`)
  }

  // Host-side ACP endpoint: `acp.js` is only a stdio ↔ socket proxy. Skip in
  // minimal fake contexts (unit tests) that do not provide Cordis effects.
  if (typeof ctx.effect === 'function') {
    const socketPath = createAcpSocketPath()
    const previousSocket = process.env.NEXAUDIT_ACP_SOCKET
    const acpHost = createAcpHost({
      socketPath,
      version: pkg.version,
      logger: ctx.logger,
      loadConfig: async () => {
        const config = readConfig()
        assertReady(config)
        const identity = await resolveRequestIdentity(getMtSso(), config, onAuthError)
        return {
          config,
          mis: identity.mis,
          ...(identity.authCredential !== undefined ? { authCredential: identity.authCredential } : {}),
          systemPrompt: '',
        }
      },
    })
    ctx.effect(() => {
      if (previousSocket !== undefined && previousSocket !== socketPath) {
        ctx.logger?.warn?.(
          `${BUILD_LABEL}: NEXAUDIT_ACP_SOCKET was already set; this Host instance takes over ACP routing (another NexAudit instance may be loaded).`,
        )
      }
      process.env.NEXAUDIT_ACP_SOCKET = socketPath
      acpHost.start().catch((error) => {
        ctx.logger?.warn?.(
          `${BUILD_LABEL}: ACP host socket failed to start at ${socketPath}: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
      return () => {
        void acpHost.stop()
        if (process.env.NEXAUDIT_ACP_SOCKET === socketPath) {
          if (previousSocket !== undefined) process.env.NEXAUDIT_ACP_SOCKET = previousSocket
          else delete process.env.NEXAUDIT_ACP_SOCKET
        }
      }
    }, 'NexAudit-CatPawStudio: ACP host')
  }

  const chatService = new NexAuditChatService({
    readConfig,
    getMtSso,
    onAuthError,
    logger: ctx.logger,
    version: pkg.version,
    author: pkg.author,
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => { chatService.dispose() }, 'NexAudit-CatPawStudio: chat service')
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer', 'connection'], (scope) => {
      scope.effect(() => scope.webServer.register({
        kind: 'exact',
        path: '/api/nexaudit/events',
        auth: 'required',
        resource: (request) => handleChatEventsRequest(chatService, request),
      }), 'NexAudit-CatPawStudio: chat event route')
      scope.effect(() => scope.connection.fetch.register({
        path: '/api/nexaudit/chat',
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: (request) => handleChatRequest(chatService, request),
      }), 'NexAudit-CatPawStudio: chat action routes')
    })
  }
}
