/**
 * Minimal Server-Sent Events parser for the 1024 chat stream.
 *
 * It buffers raw text across chunk boundaries, dispatches one callback per
 * event carrying the joined `data:` payload, and tolerates the variations an
 * SSE producer may emit: comments (heartbeats), `data:` with or without the
 * optional space, CRLF or LF line endings, multi-line `data:` payloads and a
 * stream that ends without the trailing blank line.
 */

/**
 * @param {(data: string) => void} onEvent
 * @returns {{ push(text: string): void, end(): void }}
 */
export function createSseParser(onEvent) {
  let buffer = ''

  /** @param {string} block */
  const dispatch = (block) => {
    const dataLines = []
    for (const line of block.split(/\r?\n/)) {
      if (line === '' || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      let value = colon === -1 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'data') dataLines.push(value)
      // `event`, `id` and `retry` fields carry nothing the chat protocol needs.
    }
    if (dataLines.length > 0) onEvent(dataLines.join('\n'))
  }

  return {
    push(text) {
      buffer += text
      const separator = /\r?\n\r?\n/
      let match = separator.exec(buffer)
      while (match !== null) {
        const block = buffer.slice(0, match.index)
        buffer = buffer.slice(match.index + match[0].length)
        dispatch(block)
        match = separator.exec(buffer)
      }
    },
    end() {
      if (buffer.trim() !== '') dispatch(buffer)
      buffer = ''
    },
  }
}
