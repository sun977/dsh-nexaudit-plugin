/**
 * Plugin configuration: shape, defaults and load-time validation.
 *
 * The profile row (`cordis.patch.yml` → id `NexAudit-CatPawStudio`) passes a plain
 * object to `apply(ctx, config)`. Structural mistakes (bad baseUrl, unknown
 * channelKey, non-positive timeoutMs) fail the plugin load loudly; empty
 * credentials are tolerated so the plugin still loads before the user pastes
 * an API key, and every tool call reports what is missing.
 *
 * This module also carries the config reader for the ACP bridge child process
 * (`acp.js`): the bridge has no Cordis context, so it reads the same profile
 * patch row directly on every turn, with environment variables and a JSON file
 * as overrides.
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { STREAM_PATH } from './client.js'

export class ConfigError extends Error {
  /**
   * @param {string[]} violations
   */
  constructor(violations) {
    super(`NexAudit-CatPawStudio configuration is invalid:\n  - ${violations.join('\n  - ')}`)
    this.name = 'ConfigError'
    this.violations = violations
  }
}

export const DEFAULTS = Object.freeze({
  baseUrl: 'https://1024.sankuai.com',
  mis: '',
  channelKey: 'openapi',
  timeoutMs: 300_000,
  includeReasoning: false,
  includeThinking: false,
  conversationId: '',
})

/**
 * @param {string} value
 */
function trimToUndefined(value) {
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * @typedef {object} ResolvedConfig
 * @property {string} baseUrl
 * @property {string} apiKey
 * @property {string} mis
 * @property {'' | 'openapi' | 'dx'} channelKey
 * @property {number} timeoutMs
 * @property {boolean} includeReasoning
 * @property {boolean} includeThinking
 * @property {string} conversationId
 */

/**
 * Cordis hands a plugin the schema-resolved config: every field declared
 * `.extra('volatile', true)` arrives as a live reference (`{ get() }`) instead
 * of a plain value. Read those references so callers always see the value DSH
 * currently holds — the settings page writes new values into the same references.
 * @param {unknown} raw
 */
export function unwrapConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const plain = {}
  for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (raw))) {
    plain[key] = typeof value?.get === 'function' ? value.get() : value
  }
  return plain
}

/**
 * @param {unknown} raw - plain config object, or a schema-resolved config whose fields are volatile references.
 * @returns {ResolvedConfig}
 */
export function resolveConfig(raw) {
  const violations = []
  const input = unwrapConfig(raw ?? {})
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new ConfigError(['config must be an object'])
  }
  const obj = /** @type {Record<string, unknown>} */ (input)

  // baseUrl — must be an absolute http(s) URL; trailing slashes are trimmed so
  // `new URL('/openapi-v3/...', baseUrl)` always resolves at the origin root.
  let baseUrl = DEFAULTS.baseUrl
  const rawBaseUrl = obj.baseUrl
  if (rawBaseUrl === undefined || rawBaseUrl === null) {
    // keep default
  } else if (typeof rawBaseUrl !== 'string' || rawBaseUrl.trim() === '') {
    violations.push(`baseUrl must be a non-empty string, received ${JSON.stringify(rawBaseUrl)}`)
  } else {
    try {
      const url = new URL(rawBaseUrl.trim())
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        violations.push(`baseUrl must use http or https, received ${url.protocol}`)
      } else {
        baseUrl = url.toString().replace(/\/+$/, '')
      }
    } catch {
      violations.push(`baseUrl must be an absolute URL, received ${JSON.stringify(rawBaseUrl)}`)
    }
  }

  // apiKey / mis / conversationId — optional at load, required at call time.
  const apiKey = typeof obj.apiKey === 'string' ? (trimToUndefined(obj.apiKey) ?? '') : ''
  if (obj.apiKey !== undefined && obj.apiKey !== null && typeof obj.apiKey !== 'string') {
    violations.push(`apiKey must be a string, received ${JSON.stringify(obj.apiKey)}`)
  }
  const mis = typeof obj.mis === 'string' ? (trimToUndefined(obj.mis) ?? DEFAULTS.mis) : DEFAULTS.mis
  if (obj.mis !== undefined && obj.mis !== null && typeof obj.mis !== 'string') {
    violations.push(`mis must be a string, received ${JSON.stringify(obj.mis)}`)
  }
  const conversationId = typeof obj.conversationId === 'string' ? (trimToUndefined(obj.conversationId) ?? '') : ''
  if (obj.conversationId !== undefined && obj.conversationId !== null && typeof obj.conversationId !== 'string') {
    violations.push(`conversationId must be a string, received ${JSON.stringify(obj.conversationId)}`)
  }

  // channelKey — '' (omit → server default dx), 'openapi' (isolated) or 'dx'.
  let channelKey = /** @type {'' | 'openapi' | 'dx'} */ (DEFAULTS.channelKey)
  if (obj.channelKey !== undefined && obj.channelKey !== null) {
    if (typeof obj.channelKey !== 'string') {
      violations.push('channelKey must be a string ("" | "openapi" | "dx")')
    } else {
      const value = obj.channelKey.trim()
      if (value === '' || value === 'openapi' || value === 'dx') channelKey = value
      else violations.push(`channelKey must be "" | "openapi" | "dx", received ${JSON.stringify(value)}`)
    }
  }

  // timeoutMs
  let timeoutMs = DEFAULTS.timeoutMs
  if (obj.timeoutMs !== undefined && obj.timeoutMs !== null) {
    if (typeof obj.timeoutMs !== 'number' || !Number.isFinite(obj.timeoutMs) || obj.timeoutMs <= 0) {
      violations.push(`timeoutMs must be a positive number, received ${JSON.stringify(obj.timeoutMs)}`)
    } else {
      timeoutMs = Math.max(1, Math.floor(obj.timeoutMs))
    }
  }

  // booleans
  const boolField = (key) => {
    const value = obj[key]
    if (value === undefined || value === null) return DEFAULTS[key]
    if (typeof value === 'boolean') return value
    violations.push(`${key} must be a boolean, received ${JSON.stringify(value)}`)
    return DEFAULTS[key]
  }
  const includeReasoning = boolField('includeReasoning')
  const includeThinking = boolField('includeThinking')

  if (violations.length > 0) throw new ConfigError(violations)

  return { baseUrl, apiKey, mis, channelKey, timeoutMs, includeReasoning, includeThinking, conversationId }
}

/**
 * Throw an actionable error when credentials are missing.
 * @param {ResolvedConfig} config
 */
export function assertReady(config) {
  const missing = []
  if (config.apiKey === '') {
    missing.push('apiKey（1024 管理台 → 目标 Agent →「渠道接入 / OpenApi」生成，rmk_ 开头）')
  }
  if (config.mis === '') {
    missing.push('mis（你的员工 MIS，用于沙箱隔离）')
  }
  if (missing.length > 0) {
    throw new Error(
      '[NexAudit] 配置未完成：请在 DSH 的【设置】→【灵猫】页面填写 '
      + `${missing.join('、')} 并保存（保存后立即生效，无需重启 DSH）。`,
    )
  }
}

// ---------------------------------------------------------------------------
// ACP bridge config reader (shared profile settings)
// ---------------------------------------------------------------------------

const SKIP = Symbol('skip')

/** @param {string} line */
function lineIndent(line) {
  const match = line.match(/^[ \t]*/)
  return match === null ? 0 : match[0].length
}

/** @param {string} line */
function isBlankOrComment(line) {
  const trimmed = line.trim()
  return trimmed === '' || trimmed.startsWith('#')
}

/**
 * Remove a YAML inline comment while leaving `#` inside quotes alone.
 * @param {string} value
 */
function stripYamlComment(value) {
  let quote = ''
  for (let index = 0; index < value.length; index++) {
    const char = value[index]
    if (quote !== '') {
      if (char === '\\' && quote === '"') {
        index++
      } else if (char === quote) {
        if (quote === "'" && value[index + 1] === "'") index++
        else quote = ''
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === '#' && (index === 0 || /\s/.test(value[index - 1]))) return value.slice(0, index).trimEnd()
  }
  return value.trimEnd()
}

/**
 * Parse a scalar YAML value for the plugin patch row. Complex values (`!!js`,
 * flow maps/lists) yield SKIP so one unsupported field never breaks the row.
 * @param {string} raw
 * @returns {unknown}
 */
function parseYamlScalar(raw) {
  const text = stripYamlComment(raw).trim()
  if (text === '') return undefined
  if (text.startsWith('!!') || text.startsWith('&') || text.startsWith('*')) return SKIP
  if (text.startsWith('{') || text.startsWith('[')) return SKIP
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'")
  }
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text)
    } catch {
      return text.slice(1, -1)
    }
  }
  if (text === 'true') return true
  if (text === 'false') return false
  if (text === 'null' || text === '~') return null
  if (/^-?\d+$/.test(text)) return Number(text)
  if (/^-?(?:\d+\.\d*|\.\d+)$/.test(text)) return Number(text)
  return text
}

/**
 * Split `key: value`, ignoring a colon-less line.
 * @param {string} line
 * @returns {{ key: string, raw: string } | undefined}
 */
function splitKeyValue(line) {
  const colon = line.indexOf(':')
  if (colon === -1) return undefined
  let key = line.slice(0, colon).trim()
  if (key.length >= 2) {
    if ((key.startsWith("'") && key.endsWith("'")) || (key.startsWith('"') && key.endsWith('"'))) {
      key = key.slice(1, -1)
    }
  }
  if (key === '') return undefined
  return { key, raw: line.slice(colon + 1) }
}

/** @param {string[]} block @param {number} entryIndent */
function entryIdOf(block, entryIndent) {
  for (let index = 0; index < block.length; index++) {
    let line = block[index]
    if (index === 0) {
      const dash = line.match(/^[ \t]*-\s+/)
      if (dash !== null) line = line.slice(dash[0].length)
    } else if (lineIndent(line) <= entryIndent) {
      continue
    }
    const pair = splitKeyValue(line.trim())
    if (pair !== undefined && pair.key === 'id') {
      const value = parseYamlScalar(pair.raw)
      if (typeof value === 'string') return value.trim()
    }
  }
  return undefined
}

/** @param {string[]} block @param {number} entryIndent */
function parseEntryConfig(block, entryIndent) {
  let configIndex = -1
  let configIndent = -1
  for (let index = 0; index < block.length; index++) {
    const line = block[index]
    if (isBlankOrComment(line)) continue
    let indent = lineIndent(line)
    let content = line
    if (index === 0) {
      const dash = line.match(/^[ \t]*-\s+/)
      if (dash !== null) {
        content = line.slice(dash[0].length)
        indent = dash[0].length
      }
    }
    if (indent <= entryIndent && index > 0) continue
    const pair = splitKeyValue(content.trim())
    if (pair !== undefined && pair.key === 'config') {
      configIndex = index
      configIndent = indent
      break
    }
  }
  if (configIndex === -1) return undefined

  const fields = {}
  let keyIndent = -1
  for (let index = configIndex + 1; index < block.length; index++) {
    const line = block[index]
    if (isBlankOrComment(line)) continue
    const indent = lineIndent(line)
    if (indent <= configIndent) break
    if (keyIndent === -1) keyIndent = indent
    if (indent !== keyIndent) continue
    const pair = splitKeyValue(line.trim())
    if (pair === undefined) continue
    const value = parseYamlScalar(pair.raw)
    if (value === SKIP || value === undefined) continue
    fields[pair.key] = value
  }
  return fields
}

/**
 * Extract one top-level row's `config:` mapping from a DSH profile patch.
 * Deliberately narrow: it understands only the flat `key: scalar` entries this
 * plugin declares, so the plugin stays zero-dependency.
 *
 * @param {string} text - contents of cordis.patch.yml
 * @param {string} [id] - row id to look for
 * @returns {Record<string, unknown> | undefined}
 */
export function parseProfilePatchRow(text, id = 'NexAudit-CatPawStudio') {
  const lines = String(text ?? '').split(/\r?\n/)
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const dash = line.match(/^([ \t]*)-\s+/)
    if (dash === null) {
      index++
      continue
    }
    const entryIndent = dash[1].length
    const start = index
    index++
    while (index < lines.length) {
      const next = lines[index]
      if (!isBlankOrComment(next)) {
        const indent = lineIndent(next)
        const nextIsEntry = /^[ \t]*-\s+/.test(next)
        if (indent < entryIndent) break
        if (indent === entryIndent && nextIsEntry) break
      }
      index++
    }
    const block = lines.slice(start, index)
    if (entryIdOf(block, entryIndent) !== id) continue
    return parseEntryConfig(block, entryIndent) ?? {}
  }
  return undefined
}

/**
 * Normalize an endpoint URL (full SSE address or bare origin) to a baseUrl that
 * `resolveConfig` accepts and `client.js` resolves `STREAM_PATH` against.
 * @param {string} endpoint
 */
export function endpointToBaseUrl(endpoint) {
  const value = typeof endpoint === 'string' ? endpoint.trim() : ''
  if (value === '' || !/^https?:\/\//i.test(value)) return value
  try {
    return new URL(value).origin
  } catch {
    return value
  }
}

/** @param {Record<string, unknown>} obj */
function pluginFieldsFromObject(obj) {
  /** @type {Record<string, unknown>} */
  const fields = {}
  if (typeof obj.baseUrl === 'string') fields.baseUrl = obj.baseUrl
  else if (typeof obj.endpoint === 'string') fields.baseUrl = endpointToBaseUrl(obj.endpoint)
  if (typeof obj.apiKey === 'string') fields.apiKey = obj.apiKey
  if (typeof obj.mis === 'string') fields.mis = obj.mis
  if (typeof obj.channelKey === 'string') fields.channelKey = obj.channelKey
  if (typeof obj.timeoutMs === 'number' && Number.isFinite(obj.timeoutMs)) fields.timeoutMs = obj.timeoutMs
  if (typeof obj.includeReasoning === 'boolean') fields.includeReasoning = obj.includeReasoning
  if (typeof obj.includeThinking === 'boolean') fields.includeThinking = obj.includeThinking
  else if (typeof obj.forwardThinking === 'boolean') fields.includeThinking = obj.forwardThinking
  if (typeof obj.conversationId === 'string') fields.conversationId = obj.conversationId
  return fields
}

/** @param {string | undefined} text */
function parseJsonObject(text) {
  if (typeof text !== 'string') return undefined
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? /** @type {Record<string, unknown>} */ (parsed)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * @typedef {object} BridgeConfig
 * @property {ResolvedConfig} config
 * @property {string} endpoint - full SSE URL derived from `config.baseUrl`
 * @property {string} systemPrompt - optional system prompt override
 */

/**
 * Load the configuration for the ACP bridge.
 *
 * Priority (high → low, merged field by field):
 *   1. `A1024_*` environment variables (legacy bridge compatibility)
 *   2. the JSON file pointed to by `NEXAUDIT_SETTINGS`
 *   3. the DSH profile patch row `id: NexAudit-CatPawStudio` (the same row
 *      【设置】→【灵猫】 writes; `NEXAUDIT_PROFILE_PATCH` overrides the path)
 *   4. legacy `~/.1024/settings.json` (`A1024_SETTINGS` overrides the path)
 *
 * The bridge calls this at the start of every turn, so saving the settings
 * page takes effect on the next message without restarting the child process.
 *
 * @param {{ env?: Record<string, string | undefined>, home?: string, readFile?: (path: string, encoding: string) => Promise<string> }} [options]
 * @returns {Promise<BridgeConfig>}
 */
export async function loadBridgeConfig(options = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const read = options.readFile ?? ((path, encoding) => readFile(path, encoding))
  const readText = async (path) => {
    try {
      const content = await read(path, 'utf8')
      return typeof content === 'string' ? content : undefined
    } catch {
      return undefined
    }
  }
  const envText = (name) => {
    const raw = env[name]
    return typeof raw === 'string' ? raw.trim() : ''
  }

  /** @type {Record<string, unknown>} */
  let merged = {}
  let systemPrompt = ''

  const readJsonSource = async (path) => {
    const content = await readText(path)
    const parsed = parseJsonObject(content)
    if (parsed === undefined) return undefined
    return parsed
  }
  const takeSource = (source) => {
    if (source === undefined) return
    merged = { ...merged, ...pluginFieldsFromObject(source) }
    if (typeof source.systemPrompt === 'string' && source.systemPrompt.trim() !== '') {
      systemPrompt = source.systemPrompt.trim()
    }
  }

  // 4. legacy settings file
  const legacyPath = envText('A1024_SETTINGS') || join(home, '.1024', 'settings.json')
  takeSource(await readJsonSource(legacyPath))

  // 3. DSH profile patch row (what the 【灵猫】 settings page writes)
  const patchPath = envText('NEXAUDIT_PROFILE_PATCH')
    || join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml')
  const patchText = await readText(patchPath)
  if (patchText !== undefined) takeSource(parseProfilePatchRow(patchText))

  // 2. explicit JSON override file
  const extraPath = envText('NEXAUDIT_SETTINGS')
  if (extraPath !== '') takeSource(await readJsonSource(extraPath))

  // 1. legacy environment variables (highest priority)
  const apiKey = envText('A1024_API_KEY')
  if (apiKey !== '') merged.apiKey = apiKey
  const mis = envText('A1024_MIS')
  if (mis !== '') merged.mis = mis
  const endpoint = envText('A1024_ENDPOINT')
  if (endpoint !== '') merged.baseUrl = endpointToBaseUrl(endpoint)
  const channel = envText('A1024_CHANNEL')
  if (channel !== '') merged.channelKey = channel
  const timeout = envText('A1024_TIMEOUT')
  if (/^\d+$/.test(timeout)) merged.timeoutMs = Number(timeout)
  const thinking = envText('A1024_THINKING')
  if (thinking !== '') {
    merged.includeThinking = !(thinking === '0' || thinking.toLowerCase() === 'false')
  }
  const promptOverride = envText('A1024_SYS_PROMPT')
  if (promptOverride !== '') systemPrompt = promptOverride

  const config = resolveConfig(merged)
  assertReady(config)
  const endpointUrl = new URL(STREAM_PATH, config.baseUrl).toString()
  return { config, endpoint: endpointUrl, systemPrompt }
}
