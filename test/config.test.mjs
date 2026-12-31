import test from 'node:test'
import assert from 'node:assert/strict'

import { ConfigError, assertReady, resolveConfig, unwrapConfig } from '../src/config.js'

test('resolveConfig applies defaults and removes the legacy mis field', () => {
  assert.deepEqual(resolveConfig({}), {
    baseUrl: 'https://1024.sankuai.com',
    apiKey: '',
    channelKey: 'openapi',
    timeoutMs: 300000,
    includeReasoning: false,
    includeThinking: false,
    useSsoAuthCredential: false,
    conversationId: '',
  })
  const legacy = resolveConfig({ apiKey: 'rmk_x', mis: 'sunhaobo05' })
  assert.equal('mis' in legacy, false)
  assert.equal(legacy.apiKey, 'rmk_x')
})

test('resolveConfig validates structural values and the new auth switch', () => {
  assert.throws(() => resolveConfig({ baseUrl: 'not-a-url' }), ConfigError)
  assert.throws(() => resolveConfig({ channelKey: 'bogus' }), ConfigError)
  assert.throws(() => resolveConfig({ timeoutMs: 0 }), ConfigError)
  assert.throws(() => resolveConfig({ includeReasoning: 'yes' }), ConfigError)
  assert.throws(() => resolveConfig({ useSsoAuthCredential: 'yes' }), ConfigError)
  assert.throws(() => resolveConfig({ apiKey: 123 }), ConfigError)
  assert.equal(resolveConfig({ useSsoAuthCredential: true }).useSsoAuthCredential, true)
})

test('unwrapConfig reads volatile references', () => {
  let apiKey
  const refs = {
    baseUrl: { get: () => 'https://1024.sankuai.com' },
    apiKey: { get: () => apiKey },
    timeoutMs: { get: () => 9000 },
  }
  assert.equal(unwrapConfig(refs).apiKey, undefined)
  apiKey = 'rmk_live'
  assert.equal(resolveConfig(refs).apiKey, 'rmk_live')
  assert.equal(resolveConfig(refs).timeoutMs, 9000)
})

test('assertReady requires only the API key and points MIS to dsh-sso-mt', () => {
  assert.throws(() => assertReady(resolveConfig({})), (error) => {
    assert.match(error.message, /配置未完成/)
    assert.match(error.message, /apiKey/)
    assert.match(error.message, /美团 SSO/)
    return true
  })
  assert.doesNotThrow(() => assertReady(resolveConfig({ apiKey: 'rmk_x' })))
})
