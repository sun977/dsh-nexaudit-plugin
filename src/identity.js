/**
 * Single identity source for every NexAudit entry (tools, ACP Host, chat page).
 *
 * The only user identity is the current `dsh-sso-mt` session. There is no
 * manual MIS fallback and no second login. `dsh-sso-mt` is an optional Host
 * service; callers receive an actionable error when it is missing or signed
 * out.
 */

import { createHash } from 'node:crypto'

export class IdentityError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, cause?: unknown }} [info]
   */
  constructor(message, info = {}) {
    super(message)
    this.name = 'IdentityError'
    if (info.code !== undefined) this.code = info.code
    if (info.cause !== undefined) this.cause = info.cause
  }
}

const MISSING_SERVICE = '[NexAudit] 未安装或未启用 dsh-sso-mt。请先安装并登录 DSH 的「美团 SSO」插件后重试。'
const NOT_SIGNED_IN = '[NexAudit] 未登录美团 SSO。请先在 DSH 设置 → 美团 SSO 登录后重试。'

/**
 * Resolve the current employee identity from the dsh-sso-mt Host service.
 *
 * Prefer the token-free snapshot (`connected` already carries the user);
 * fall back to a non-interactive check/whoami when the snapshot is not yet
 * connected. Never opens a browser and never reads credentials files.
 *
 * @param {any} mtSso
 * @returns {Promise<{ mis: string, name: string, empId?: string }>}
 */
export async function resolveIdentity(mtSso) {
  if (!mtSso || typeof mtSso !== 'object') throw new IdentityError(MISSING_SERVICE, { code: 'sso-unavailable' })

  /** @type {any} */
  let snapshot
  try {
    if (typeof mtSso.snapshot === 'function') snapshot = mtSso.snapshot()
  } catch {
    // fall through to check/whoami
  }

  const pickUser = (snap) => {
    if (snap === null || typeof snap !== 'object') return null
    if (snap.status !== 'connected') return null
    const mis = typeof snap.user?.mis === 'string' ? snap.user.mis.trim() : ''
    if (mis === '') return null
    return {
      mis,
      name: typeof snap.user?.name === 'string' ? snap.user.name : '',
      ...(typeof snap.user?.empId === 'string' && snap.user.empId !== '' ? { empId: snap.user.empId } : {}),
    }
  }

  let user = pickUser(snapshot)
  if (user !== null) return user

  if (typeof mtSso.check === 'function') {
    try {
      snapshot = await mtSso.check()
      user = pickUser(snapshot)
      if (user !== null) return user
    } catch {
      // continue with whoami for a more specific last attempt
    }
  }

  if (typeof mtSso.whoami === 'function') {
    try {
      const who = await mtSso.whoami()
      const mis = typeof who?.mis === 'string' ? who.mis.trim() : ''
      if (mis !== '') {
        return {
          mis,
          name: typeof who?.name === 'string' ? who.name : '',
          ...(typeof who?.empId === 'string' && who.empId !== '' ? { empId: who.empId } : {}),
        }
      }
    } catch (cause) {
      throw new IdentityError(NOT_SIGNED_IN, { code: 'not-signed-in', cause })
    }
  }

  throw new IdentityError(NOT_SIGNED_IN, { code: 'not-signed-in' })
}

/**
 * 1024 SSO audience clientId for the configured base URL.
 * Production: a3843acba7; test: 12430a9efe (per 1024 Gateway/Web SDK docs).
 *
 * @param {string} baseUrl
 * @returns {'a3843acba7' | '12430a9efe'}
 */
export function authAudienceForBaseUrl(baseUrl) {
  let hostname = ''
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase()
  } catch {
    // ignore: default to production audience
  }
  return hostname === '1024.inf.test.sankuai.com' || hostname.endsWith('.inf.test.sankuai.com')
    ? '12430a9efe'
    : 'a3843acba7'
}

/**
 * Exchange the dsh-sso-mt session for a 1024-audience employee AT.
 *
 * @param {any} mtSso
 * @param {string} baseUrl
 * @returns {Promise<string>}
 */
export async function resolveEmployeeAccessToken(mtSso, baseUrl) {
  if (!mtSso || typeof mtSso.getAccessToken !== 'function') {
    throw new IdentityError(MISSING_SERVICE, { code: 'sso-unavailable' })
  }
  const token = await mtSso.getAccessToken(authAudienceForBaseUrl(baseUrl))
  if (typeof token !== 'string' || token.trim() === '') {
    throw new IdentityError('[NexAudit] 美团 SSO 返回了空的员工访问凭证', { code: 'empty-token' })
  }
  return token.trim()
}

/**
 * Resolve MIS plus the optional authCredential for one outgoing request.
 *
 * When `useSsoAuthCredential` is enabled and token exchange fails, call
 * `onAuthError` once per caller-managed warning scope and continue WITHOUT
 * authCredential (1024 falls back to its CIBA/sandbox auth chain). Token
 * values are never included in errors or logs.
 *
 * @param {any} mtSso
 * @param {any} config
 * @param {(error: unknown) => void} [onAuthError]
 * @returns {Promise<{ mis: string, name: string, empId?: string, authCredential?: { accessToken: string } }>}
 */
export async function resolveRequestIdentity(mtSso, config, onAuthError) {
  const identity = await resolveIdentity(mtSso)
  if (!config || config.useSsoAuthCredential !== true) return identity
  try {
    const accessToken = await resolveEmployeeAccessToken(mtSso, config.baseUrl)
    return { ...identity, authCredential: { accessToken } }
  } catch (error) {
    if (typeof onAuthError === 'function') onAuthError(error)
    return identity
  }
}

/**
 * Short, non-reversible API Key fingerprint used to scope local conversation
 * mappings and caches without storing the key itself.
 *
 * @param {string} apiKey
 */
export function apiKeyFingerprint(apiKey) {
  if (typeof apiKey !== 'string' || apiKey === '') return ''
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 16)
}

/**
 * Conversation namespace: a conversation id must never be reused across a
 * different user, API Key/Agent, channel or environment.
 *
 * @param {{ baseUrl: string, channelKey: string, apiKey: string }} config
 * @param {string} mis
 */
export function conversationScope(config, mis) {
  return JSON.stringify([
    config.baseUrl,
    config.channelKey || '',
    apiKeyFingerprint(config.apiKey),
    mis,
  ])
}
