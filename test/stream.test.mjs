import test from 'node:test'
import assert from 'node:assert/strict'

import { chatStream, streamChat } from '../src/client.js'
import { resolveConfig } from '../src/config.js'
import { sseFrame, startServer } from './helpers.mjs'

/** @param {string} baseUrl */
const configFor = (baseUrl) => resolveConfig({
  baseUrl,
  apiKey: 'rmk_test_key',
  timeoutMs: 5000,
})

test('streamChat invokes onFrame in order and folds the same canonical value as chatStream', async (t) => {
  const server = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-s', traceId: 'trace-s', model: 'smart-1024' }))
    res.write(sseFrame({ type: 'thinking', content: '想' }))
    res.write(sseFrame({ type: 'delta', content: '你' }))
    res.write(sseFrame({ type: 'delta', content: '好' }))
    res.write(sseFrame({ type: 'done', conversationId: 'conv-s', messageId: 'msg-s', model: 'smart-1024', promptTokens: 3, completionTokens: 2, totalTokens: 5 }))
    res.write('data: [DONE]\n\n')
    res.end()
  })
  t.after(() => server.close())

  /** @type {Record<string, unknown>[]} */
  const frames = []
  const streamed = await streamChat(
    configFor(server.baseUrl),
    { message: 'hi', mis: 'sunhaobo05' },
    { onFrame: (frame) => frames.push(frame) },
  )
  assert.deepEqual(frames.map((frame) => frame.type), ['meta', 'thinking', 'delta', 'delta', 'done'])
  assert.equal(frames[0].conversationId, 'conv-s')

  const folded = await chatStream(configFor(server.baseUrl), { message: 'hi', mis: 'sunhaobo05' }, undefined)
  for (const key of ['content', 'conversationId', 'messageId', 'model', 'traceId', 'tokens']) {
    assert.deepEqual(streamed[key], folded[key], `${key} should match chatStream`)
  }
})
