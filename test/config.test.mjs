import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { endpointToBaseUrl, loadBridgeConfig, parseProfilePatchRow } from '../src/config.js'

const HOME = '/fake/home'
const PATCH_PATH = join(HOME, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml')
const LEGACY_PATH = join(HOME, '.1024', 'settings.json')
const EXTRA_PATH = '/fake/extra-settings.json'

/**
 * @param {Record<string, string>} files
 */
function fakeReadFile(files) {
  return async (path) => {
    if (Object.hasOwn(files, path)) return files[path]
    throw new Error(`ENOENT: ${path}`)
  }
}

test('parseProfilePatchRow extracts only the plugin row config from a profile patch', () => {
  const patch = `
# profile patch
- id: other-plugin
  config:
    apiKey: wrong-key
- id: NexAudit-CatPawStudio
  name: "@local/NexAudit-CatPawStudio"
  config:
    baseUrl: https://1024.sankuai.com
    apiKey: "rmk_abc#123" # inline comment
    mis: sunhaobo05
    channelKey: ''
    timeoutMs: 120000
    includeReasoning: true
    includeThinking: false
    conversationId: conv-1
    weird: !!js/function "() => 1"
  disabled: false
- id: after-plugin
  config:
    apiKey: never
`
  assert.deepEqual(parseProfilePatchRow(patch), {
    baseUrl: 'https://1024.sankuai.com',
    apiKey: 'rmk_abc#123',
    mis: 'sunhaobo05',
    channelKey: '',
    timeoutMs: 120000,
    includeReasoning: true,
    includeThinking: false,
    conversationId: 'conv-1',
  })

  assert.equal(parseProfilePatchRow(patch, 'does-not-exist'), undefined)
  assert.equal(parseProfilePatchRow('', 'NexAudit-CatPawStudio'), undefined)
  assert.deepEqual(
    parseProfilePatchRow("- id: 'NexAudit-CatPawStudio'\n  config:\n    mis: 'single''quote'\n"),
    { mis: "single'quote" },
  )
})

test('loadBridgeConfig merges sources field by field in priority order', async () => {
  const patch = `
- id: NexAudit-CatPawStudio
  config:
    baseUrl: https://patch.example.com
    apiKey: patch_key
    mis: patch_mis
    timeoutMs: 2000
    includeReasoning: true
    includeThinking: false
`
  const files = {
    [LEGACY_PATH]: JSON.stringify({
      apiKey: 'legacy_key',
      mis: 'legacy_mis',
      endpoint: 'https://legacy.example.com/openapi-v3/react/chat/stream',
      timeoutMs: 1000,
      forwardThinking: true,
      channelKey: 'dx',
      systemPrompt: 'legacy prompt',
    }),
    [PATCH_PATH]: patch,
    [EXTRA_PATH]: JSON.stringify({
      mis: 'extra_mis',
      channelKey: 'openapi',
      timeoutMs: 3000,
    }),
  }
  const { config, endpoint, systemPrompt } = await loadBridgeConfig({
    home: HOME,
    readFile: fakeReadFile(files),
    env: {
      NEXAUDIT_SETTINGS: EXTRA_PATH,
      A1024_API_KEY: 'env_key',
      A1024_MIS: '   ',
      A1024_THINKING: '0',
      A1024_SYS_PROMPT: 'env prompt',
    },
  })

  assert.equal(config.baseUrl, 'https://patch.example.com')
  assert.equal(config.apiKey, 'env_key')
  assert.equal(config.mis, 'extra_mis')
  assert.equal(config.channelKey, 'openapi')
  assert.equal(config.timeoutMs, 3000)
  assert.equal(config.includeReasoning, true)
  assert.equal(config.includeThinking, false)
  assert.equal(systemPrompt, 'env prompt')
  assert.equal(endpoint, 'https://patch.example.com/openapi-v3/react/chat/stream')
})

test('loadBridgeConfig supports env-only config and endpoint normalization', async () => {
  const { config, endpoint, systemPrompt } = await loadBridgeConfig({
    home: HOME,
    readFile: fakeReadFile({}),
    env: {
      A1024_API_KEY: 'rmk_env',
      A1024_MIS: 'sunhaobo05',
      A1024_ENDPOINT: 'https://env.example.com/openapi-v3/react/chat/stream',
      A1024_TIMEOUT: '4500',
      A1024_CHANNEL: 'dx',
      A1024_THINKING: 'true',
    },
  })
  assert.equal(config.baseUrl, 'https://env.example.com')
  assert.equal(config.apiKey, 'rmk_env')
  assert.equal(config.mis, 'sunhaobo05')
  assert.equal(config.timeoutMs, 4500)
  assert.equal(config.channelKey, 'dx')
  assert.equal(config.includeThinking, true)
  assert.equal(endpoint, 'https://env.example.com/openapi-v3/react/chat/stream')
  assert.equal(systemPrompt, '')
})

test('loadBridgeConfig reports missing credentials with the settings page hint', async () => {
  await assert.rejects(
    loadBridgeConfig({ home: HOME, readFile: fakeReadFile({}), env: {} }),
    (error) => {
      assert.match(error.message, /配置未完成/)
      assert.match(error.message, /灵猫/)
      assert.match(error.message, /apiKey/)
      assert.match(error.message, /mis/)
      return true
    },
  )
})

test('endpointToBaseUrl accepts full stream endpoints and bare origins', () => {
  assert.equal(endpointToBaseUrl('https://1024.sankuai.com/openapi-v3/react/chat/stream'), 'https://1024.sankuai.com')
  assert.equal(endpointToBaseUrl('https://1024.sankuai.com/'), 'https://1024.sankuai.com')
  assert.equal(endpointToBaseUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080')
  assert.equal(endpointToBaseUrl('not-a-url'), 'not-a-url')
})
