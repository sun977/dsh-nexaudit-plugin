import test from 'node:test'
import assert from 'node:assert/strict'

import {
  IdentityError,
  apiKeyFingerprint,
  authAudienceForBaseUrl,
  conversationScope,
  resolveIdentity,
  resolveRequestIdentity,
} from '../src/identity.js'
import { createFakeMtSso } from './helpers.mjs'

test('resolveIdentity uses the dsh-sso-mt connected snapshot and never falls back to manual config', async () => {
  const mtSso = createFakeMtSso({ mis: 'zhangsan', name: '张三' })
  assert.deepEqual(await resolveIdentity(mtSso), { mis: 'zhangsan', name: '张三' })
})

test('resolveIdentity fails closed when dsh-sso-mt is missing or signed out', async () => {
  await assert.rejects(resolveIdentity(undefined), (error) => {
    assert.ok(error instanceof IdentityError)
    assert.equal(error.code, 'sso-unavailable')
    assert.match(error.message, /dsh-sso-mt/)
    return true
  })
  const signedOut = createFakeMtSso({ connected: false })
  await assert.rejects(resolveIdentity(signedOut), (error) => {
    assert.ok(error instanceof IdentityError)
    assert.equal(error.code, 'not-signed-in')
    assert.match(error.message, /未登录美团 SSO/)
    return true
  })
})

test('resolveIdentity falls back to whoami when check is temporarily unavailable', async () => {
  const mtSso = createFakeMtSso({ checkThrows: true, mis: 'lisi' })
  mtSso.state.connected = true
  // snapshot is connected -> no check needed; simulate a snapshot with no user
  const original = mtSso.snapshot
  mtSso.snapshot = () => ({ status: 'checking', user: null })
  const identity = await resolveIdentity(mtSso)
  assert.equal(identity.mis, 'lisi')
  mtSso.snapshot = original
})

test('1024 audience selection follows the configured base URL', () => {
  assert.equal(authAudienceForBaseUrl('https://1024.sankuai.com'), 'a3843acba7')
  assert.equal(authAudienceForBaseUrl('https://1024.inf.test.sankuai.com'), '12430a9efe')
  assert.equal(authAudienceForBaseUrl('http://127.0.0.1:1234'), 'a3843acba7')
})

test('resolveRequestIdentity adds authCredential only when enabled and degrades on exchange failure', async () => {
  const mtSso = createFakeMtSso({ token: 'employee-at-1024' })
  const off = await resolveRequestIdentity(mtSso, { baseUrl: 'https://1024.sankuai.com', useSsoAuthCredential: false })
  assert.equal(off.mis, 'sunhaobo05')
  assert.equal('authCredential' in off, false)
  assert.equal(mtSso.state.tokenCalls.length, 0)

  const on = await resolveRequestIdentity(mtSso, { baseUrl: 'https://1024.sankuai.com', useSsoAuthCredential: true })
  assert.deepEqual(on.authCredential, { accessToken: 'employee-at-1024' })
  assert.deepEqual(mtSso.state.tokenCalls, ['a3843acba7'])

  const failing = createFakeMtSso({ tokenError: new Error('permission-denied') })
  /** @type {unknown[]} */
  const errors = []
  const fallback = await resolveRequestIdentity(
    failing,
    { baseUrl: 'https://1024.sankuai.com', useSsoAuthCredential: true },
    (error) => errors.push(error),
  )
  assert.equal(fallback.mis, 'sunhaobo05')
  assert.equal('authCredential' in fallback, false)
  assert.equal(errors.length, 1)
})

test('conversationScope changes with mis, API key, channel and base URL', () => {
  const base = { baseUrl: 'https://1024.sankuai.com', channelKey: 'openapi', apiKey: 'rmk_a' }
  const scope = conversationScope(base, 'sunhaobo05')
  assert.equal(scope, conversationScope({ ...base }, 'sunhaobo05'))
  assert.notEqual(scope, conversationScope(base, 'other-user'))
  assert.notEqual(scope, conversationScope({ ...base, apiKey: 'rmk_b' }, 'sunhaobo05'))
  assert.notEqual(scope, conversationScope({ ...base, channelKey: 'dx' }, 'sunhaobo05'))
  assert.notEqual(scope, conversationScope({ ...base, baseUrl: 'https://1024.inf.test.sankuai.com' }, 'sunhaobo05'))
  assert.ok(!scope.includes('rmk_a'), 'scope must not contain the raw API key')
  assert.match(apiKeyFingerprint('rmk_a'), /^[0-9a-f]{16}$/)
})
