const STREAM_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
}

function jsonAsTextStream(payload: unknown) {
  const body = 'data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n'
  return new Response(body, { headers: STREAM_HEADERS })
}

/** Normalize JSON/plain-text providers while preserving UTF-8 boundaries in SSE. */
export async function textStreamResponse(upstream: Response): Promise<Response> {
  if (!upstream.body) return jsonAsTextStream(null)
  const reader = upstream.body.getReader()
  const decoder = new TextDecoder()
  const probeChunks: Uint8Array[] = []
  let probe = ''
  let done = false
  let streaming = false
  let released = false
  const release = () => {
    if (released) return
    released = true
    reader.releaseLock()
  }
  const isSse = (value: string) => /^(?::|(?:event|data|id|retry):)/.test(value.trimStart()) || /(?:\n|\r)(?::|(?:event|data|id|retry):)/.test(value)
  try {
    while (!done) {
      const next = await reader.read()
      if (next.value) {
        probeChunks.push(next.value)
        probe += decoder.decode(next.value, { stream: true })
      }
      done = next.done
      const trimmed = probe.trimStart()
      const partialSse = ['e', 'ev', 'eve', 'even', 'event', 'event:', 'd', 'da', 'dat', 'data', 'data:', 'i', 'id', 'r', 're', 'ret', 'retr', 'retry', ':'].includes(trimmed)
      if (isSse(probe) || (!partialSse && (trimmed.startsWith('{') || trimmed.startsWith('[') || (trimmed.length > 0 && /[\n\r]/.test(probe)) || probe.length >= 256)) || done) break
    }
    if (isSse(probe)) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of probeChunks) controller.enqueue(chunk)
        },
        async pull(controller) {
          try {
            if (!done) {
              const next = await reader.read()
              if (next.value) controller.enqueue(next.value)
              done = next.done
            }
            if (done) { controller.close(); release() }
          } catch (error) {
            controller.error(error)
            release()
          }
        },
        async cancel(reason) {
          try { await reader.cancel(reason) } finally { release() }
        },
      })
      streaming = true
      return new Response(body, { headers: STREAM_HEADERS })
    }
    let text = probe
    while (!done) {
      const next = await reader.read()
      if (next.value) text += decoder.decode(next.value, { stream: true })
      done = next.done
    }
    text += decoder.decode()
    let payload: unknown = text
    try { payload = text ? JSON.parse(text) : null } catch { /* plain text fallback */ }
    return jsonAsTextStream(payload)
  } finally {
    if (!streaming) {
      await reader.cancel().catch(() => {})
      release()
    }
  }
}
