import test from 'node:test'
import assert from 'node:assert/strict'

import { createSseParser } from '../src/sse.js'

/**
 * @param {string[]} chunks
 */
function collect(chunks) {
  const events = []
  const parser = createSseParser((data) => events.push(data))
  for (const chunk of chunks) parser.push(chunk)
  parser.end()
  return events
}

test('dispatches one event per blank-line separated block', () => {
  const events = collect(['data: one\n\ndata: two\n\n'])
  assert.deepEqual(events, ['one', 'two'])
})

test('reassembles a frame split across chunk boundaries', () => {
  const events = collect(['data: {"type":"del', 'ta","content":"你', '好"}\n', '\n'])
  assert.deepEqual(events, ['{"type":"delta","content":"你好"}'])
})

test('accepts CRLF line endings, including a separator split across chunks', () => {
  const events = collect(['data: a\r', '\n\r\ndata: b\r\n\r\n'])
  assert.deepEqual(events, ['a', 'b'])
})

test('accepts data: with no space and ignores comments/heartbeats', () => {
  const events = collect([': keep-alive\n\ndata:payload\n\n'])
  assert.deepEqual(events, ['payload'])
})

test('joins multi-line data fields with a newline', () => {
  const events = collect(['data: line1\ndata: line2\n\n'])
  assert.deepEqual(events, ['line1\nline2'])
})

test('ignores non-data fields such as event and id', () => {
  const events = collect(['event: message\nid: 7\ndata: x\n\n'])
  assert.deepEqual(events, ['x'])
})

test('flushes a trailing frame that has no final blank line on end()', () => {
  const events = collect(['data: last'])
  assert.deepEqual(events, ['last'])
})

test('emits nothing for an empty or comment-only stream', () => {
  assert.deepEqual(collect(['', ': ping\n\n', '\n\n']), [])
})

test('keeps payload text verbatim, including colons and spaces', () => {
  const events = collect(['data: {"content":"a: b"}\n\n'])
  assert.deepEqual(events, ['{"content":"a: b"}'])
})
