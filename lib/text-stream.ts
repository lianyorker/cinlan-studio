export interface SseFrame {
  event: string
  data: string
}

/** Split an SSE buffer without losing a frame that spans network chunks. */
export function takeSseFrames(buffer: string, flush = false): { frames: SseFrame[]; remainder: string } {
  // Keep a trailing CR until the next network chunk supplies its LF.
  const normalized = flush
    ? buffer.replace(/\r\n?/g, '\n')
    : buffer.replace(/\r\n/g, '\n').replace(/\r(?!$)/g, '\n')
  const parts = normalized.split('\n\n')
  const remainder = flush ? '' : (parts.pop() ?? '')
  const frames = parts.map(parseSseFrame).filter((frame): frame is SseFrame => frame !== null)
  return { frames, remainder }
}

export function parseSseFrame(frame: string): SseFrame | null {
  let event = 'message'
  const data: string[] = []
  for (const line of frame.split('\n')) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      event = line.slice(6).trim() || 'message'
    } else if (line.startsWith('data:')) {
      data.push(line.slice(5).replace(/^ /, ''))
    }
  }
  const value = data.join('\n')
  return value.length ? { event, data: value } : null
}

export function parseJsonData(value: string): unknown {
  const trimmed = value.trim()
  if (!trimmed || trimmed === '[DONE]') return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

function textPart(value: unknown, depth = 0, seen = new Set<object>()): string {
  if (depth > 8 || value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((item) => textPart(item, depth + 1, seen)).join('')
  if (typeof value !== 'object') return ''
  if (seen.has(value)) return ''
  seen.add(value)
  const object = value as Record<string, unknown>
  for (const key of ['text', 'content', 'output_text', 'outputText', 'value', 'message', 'delta']) {
    if (object[key] !== undefined) {
      const result = textPart(object[key], depth + 1, seen)
      if (result) return result
    }
  }
  if (Array.isArray(object.choices)) {
    for (const choice of object.choices) {
      const result = textPart(choice, depth + 1, seen)
      if (result) return result
    }
  }
  return ''
}

/** Incremental tokens can repeat or match any prefix of the existing text. */
export function appendTextDelta(current: string, next: string): string {
  return current + next
}
/** Extract only an incremental token/chunk, not a completed message snapshot. */
export function incrementalTextFromPayload(value: unknown, depth = 0, seen = new Set<object>()): string {
  if (!value || typeof value !== 'object' || depth > 8 || seen.has(value)) return ''
  seen.add(value)
  const object = value as Record<string, unknown>
  const choices = Array.isArray(object.choices) ? object.choices : []
  for (const choice of choices) {
    if (!choice || typeof choice !== 'object') continue
    const item = choice as Record<string, unknown>
    if (item.delta !== undefined) {
      const text = textPart(item.delta)
      if (text) return text
    }
    if (typeof item.text === 'string' && item.text) return item.text
  }
  if (object.delta !== undefined) {
    const text = textPart(object.delta)
    if (text) return text
  }
  const eventType = String(object.type ?? '').toLowerCase()
  if (/(?:delta|chunk|token)/.test(eventType)) {
    for (const key of ['content', 'text', 'output_text', 'outputText', 'value']) {
      const text = textPart(object[key])
      if (text) return text
    }
  }
  for (const key of ['result', 'output', 'response', 'data']) {
    const text = incrementalTextFromPayload(object[key], depth + 1, seen)
    if (text) return text
  }
  return ''
}
/** Extract text from OpenAI-compatible deltas and common provider variants. */
export function textDeltaFromPayload(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  const object = value as Record<string, unknown>
  const choices = Array.isArray(object.choices) ? object.choices : []
  for (const choice of choices) {
    if (!choice || typeof choice !== 'object') continue
    const item = choice as Record<string, unknown>
    const delta = item.delta
    if (delta !== undefined) {
      const text = textPart(delta)
      if (text) return text
    }
    const message = item.message
    if (message !== undefined) {
      const text = textPart(message)
      if (text) return text
    }
    for (const key of ['text', 'content']) {
      const text = textPart(item[key])
      if (text) return text
    }
  }
  for (const key of ['delta', 'content', 'output_text', 'outputText', 'text']) {
    const text = textPart(object[key])
    if (text) return text
  }
  for (const key of ['result', 'output', 'response', 'data']) {
    if (object[key] === undefined) continue
    const text = textPart(object[key])
    if (text) return text
  }
  return ''
}

export function errorMessageFromPayload(value: unknown, depth = 0, seen = new Set<object>()): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  if (depth > 6 || seen.has(value)) return undefined
  seen.add(value)
  const object = value as Record<string, unknown>
  const error = object.error
  if (typeof error === 'string' && error.trim()) return error.trim()
  if (error && typeof error === 'object') {
    const nested = error as Record<string, unknown>
    for (const key of ['message', 'detail', 'code']) {
      if (typeof nested[key] === 'string' && nested[key].trim()) return nested[key].trim()
    }
  }
  if (typeof object.error_message === 'string' && object.error_message.trim()) return object.error_message.trim()
  const failed = /(?:^|[._])(?:error|failed)$/.test(String(object.type ?? object.status ?? '').toLowerCase())
    || (typeof object.code === 'number' && object.code >= 400)
    || error === true
  if (failed) {
    for (const key of ['message', 'detail']) {
      if (typeof object[key] === 'string' && object[key].trim()) return (object[key] as string).trim()
    }
  }
  for (const key of ['data', 'result', 'response', 'output']) {
    const nested = errorMessageFromPayload(object[key], depth + 1, seen)
    if (nested) return nested
  }
  return undefined
}

export class TextStreamError extends Error {
  constructor(public readonly code: 'EMPTY_RESULT' | 'INCOMPLETE_STREAM' | 'UPSTREAM_ERROR', message = '') {
    super(message || code)
    this.name = 'TextStreamError'
  }
}

function isTextSnapshot(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 8) return false
  const object = value as Record<string, unknown>
  if (['response.completed', 'response.output_text.done', 'snapshot'].includes(String(object.type ?? ''))) return true
  if (Array.isArray(object.choices) && object.choices.some((choice) => choice && typeof choice === 'object' && (choice as Record<string, unknown>).message !== undefined)) return true
  return ['data', 'result', 'response', 'output'].some((key) => isTextSnapshot(object[key], depth + 1))
}

function completedPayload(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 8) return false
  const object = value as Record<string, unknown>
  if (['response.completed', 'message_stop', 'done'].includes(String(object.type ?? ''))) return true
  if (Array.isArray(object.choices) && object.choices.some((choice) => choice && typeof choice === 'object' && Boolean((choice as Record<string, unknown>).finish_reason))) return true
  return ['data', 'result', 'response', 'output'].some((key) => completedPayload(object[key], depth + 1))
}

/** Read one response, preserving deltas and stopping even if the provider keeps the connection open. */
export async function readTextStream(body: ReadableStream<Uint8Array>, onText: (text: string) => void, signal?: AbortSignal): Promise<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let completed = false
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    while (true) {
      const { value, done } = await reader.read().catch((error) => {
        if (signal?.aborted) throw error
        throw new TextStreamError('INCOMPLETE_STREAM')
      })
      signal?.throwIfAborted()
      if (value) buffer += decoder.decode(value, { stream: true })
      if (done) buffer += decoder.decode()
      const parsed = takeSseFrames(buffer, done)
      buffer = parsed.remainder
      let terminalFrame = false
      for (const frame of parsed.frames) {
        if (frame.data.trim() === '[DONE]') {
          completed = true
          terminalFrame = true
          break
        }
        let payload = parseJsonData(frame.data)
        if (frame.event !== 'message' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
          const object = payload as Record<string, unknown>
          payload = { ...object, type: object.type ?? frame.event }
        }
        const errorEvent = /(?:^|[._])(?:error|failed)$/.test(frame.event)
        const error = errorMessageFromPayload(errorEvent ? { error: payload } : payload)
        if (error || errorEvent) throw new TextStreamError('UPSTREAM_ERROR', error)
        const delta = incrementalTextFromPayload(payload)
        const chunk = delta || textDeltaFromPayload(payload)
        // Only explicit deltas can be appended unconditionally; older providers also send cumulative text fields.
        const next = delta ? appendTextDelta(text, delta)
          : !chunk ? text
          : isTextSnapshot(payload) || chunk.startsWith(text) ? chunk
          : text.startsWith(chunk) ? text
          : text + chunk
        if (next !== text) {
          text = next
          onText(text)
        }
        if (completedPayload(payload)) {
          completed = true
          terminalFrame = true
          break
        }
      }
      if (terminalFrame || done) break
    }
    if (!completed) throw new TextStreamError('INCOMPLETE_STREAM')
    if (!text.trim()) throw new TextStreamError('EMPTY_RESULT')
    return text
  } finally {
    signal?.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
