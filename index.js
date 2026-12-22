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

import { resolveConfig } from './src/config.js'
import { createTools } from './src/tools.js'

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
  const definitions = createTools(readConfig)
  for (const definition of definitions) {
    ctx.tools.register(definition)
  }
  const names = definitions.map((definition) => definition.name).join(', ')
  if (initial.apiKey === '' || initial.mis === '') {
    ctx.logger?.warn(
      `${BUILD_LABEL}: registered ${names}, but apiKey/mis is empty — fill them in under `
      + 'DSH 设置 → 灵猫; tool calls report the missing fields until then.',
    )
  } else {
    ctx.logger?.info(`${BUILD_LABEL}: registered ${names} against ${initial.baseUrl}`)
  }
}
