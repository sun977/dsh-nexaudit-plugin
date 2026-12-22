/**
 * Plugin configuration: shape, defaults and load-time validation.
 *
 * The profile row (`cordis.patch.yml` → id `NexAudit-CatPawStudio`) passes a plain
 * object to `apply(ctx, config)`. Structural mistakes (bad baseUrl, unknown
 * channelKey, non-positive timeoutMs) fail the plugin load loudly; empty
 * credentials are tolerated so the plugin still loads before the user pastes
 * an API key, and every tool call reports what is missing.
 */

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
