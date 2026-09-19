import { randomBytes } from 'node:crypto'

type Envelope<T> = { code?: number; message?: string; data?: T } & Record<string, unknown>

const rawBase = process.env.SUB2API_BASE_URL
  || (process.env.NODE_ENV !== 'production' ? (process.env.NEXT_PUBLIC_SUB2API_URL || process.env.NEXT_PUBLIC_API_URL) : '')
  || 'https://api.cinlan.online'

export const SUB2API_BASE_URL = rawBase.replace(/\/$/, '').replace(/\/v1$/, '')

const HEADER_VALUE_MAX_LENGTH = 200

export function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n\t]/g, '').slice(0, HEADER_VALUE_MAX_LENGTH)
}

export class Sub2ApiError extends Error {
  status: number
  code?: string
  details?: unknown
  /** False when resubmitting could duplicate work already accepted upstream. */
  retryable?: boolean

  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message)
    this.name = 'Sub2ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export function parseEventStream(text: string): unknown {
  const events: unknown[] = []
  let eventName = ''
  let dataLines: string[] = []

  function flush() {
    const data = dataLines.join('\n').trim()
    dataLines = []
    if (!data || data === '[DONE]') {
      eventName = ''
      return
    }
    try {
      const parsed = JSON.parse(data) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const value = { ...(parsed as Record<string, unknown>) }
        if (eventName && !value.type) value.type = eventName
        events.push(value)
      } else {
        events.push(parsed)
      }
    } catch {
      // Ignore keepalive and non-JSON SSE frames.
    }
    eventName = ''
  }

  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line) {
      flush()
    } else if (line.startsWith('event:')) {
      eventName = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''))
    }
  }
  flush()

  const objects = events.filter((event): event is Record<string, unknown> => Boolean(event) && typeof event === 'object' && !Array.isArray(event))
  if (!events.length) return text
  if (events.length === 1) return events[0]
  // Keep every frame: providers commonly put the task ID in an initial
  // frame and the final image in a later frame. Returning only the last
  // frame loses one half of that response and causes false 502 errors.
  return { ...objects.reduce<Record<string, unknown>>((merged, event) => ({ ...merged, ...event }), {}), events }
}

export interface UpstreamResponseFailure { message: string; code?: string; status?: number }

/** Explicit API failures only: a successful response may also contain a message. */
export function upstreamResponseFailure(payload: unknown): UpstreamResponseFailure | undefined {
  let remaining = 256
  function visit(value: unknown, depth = 0): UpstreamResponseFailure | undefined {
    if (depth > 8 || --remaining < 0 || !value || typeof value !== 'object') return undefined
    if (Array.isArray(value)) {
      for (const item of value) { const found = visit(item, depth + 1); if (found) return found }
      return undefined
    }
    const item = value as Record<string, unknown>
    const error = item.error && typeof item.error === 'object' ? item.error as Record<string, unknown> : undefined
    const failedEnvelope = typeof item.code === 'number' && ![0, 200].includes(item.code) && 'data' in item && typeof item.message === 'string'
    if (failedEnvelope) {
      const nested = visit(item.data, depth + 1)
      if (nested) return { ...nested, status: nested.status ?? (Number(item.code) >= 400 && Number(item.code) <= 599 ? Number(item.code) : undefined) }
    }
    if (item.error || failedEnvelope || /^(failed|error|cancelled|canceled|expired)$/i.test(String(item.status ?? '')) || /(?:^|[._])(error|failed)$/i.test(String(item.type ?? ''))) {
      const status = Number(error?.status ?? error?.status_code ?? item.upstream_status_code ?? item.status_code ?? (typeof item.status === 'number' ? item.status : item.code))
      const message = typeof item.error === 'string' ? item.error : error?.message ?? error?.detail ?? item.message ?? item.detail ?? error?.code ?? 'Upstream request failed'
      const code = error?.code ?? item.code
      return { message: String(message).slice(0, 4000), code: typeof code === 'string' ? code : undefined, status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined }
    }
    for (const key of ['data', 'result', 'response', 'task', 'job', 'events']) {
      const found = visit(item[key], depth + 1)
      if (found) return found
    }
  }
  return visit(payload)
}

export async function sub2apiFetch<T>(
  path: string,
  init: RequestInit & { accessToken?: string; apiKey?: string } = {}
): Promise<T> {
  const { accessToken, apiKey, ...requestInit } = init
  const headers = new Headers(requestInit.headers)
  if (!headers.has('Accept')) headers.set('Accept', 'application/json')
  const multipart = typeof FormData !== 'undefined' && requestInit.body instanceof FormData
  if (requestInit.body && !multipart && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
  else if (apiKey) headers.set('Authorization', `Bearer ${apiKey}`)

  let response: Response
  try {
    response = await fetch(`${SUB2API_BASE_URL}${path}`, {
      ...requestInit,
      headers,
      cache: 'no-store',
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Sub2ApiError(504, 'Sub2API upstream request timed out', 'SUB2API_TIMEOUT')
    }
    throw new Sub2ApiError(502, 'Sub2API upstream request failed', 'SUB2API_FETCH_FAILED', {
      message: error instanceof Error ? error.message : String(error),
    })
  }
  const text = await response.text()
  const contentType = response.headers.get('content-type') ?? ''
  let payload: unknown = null
  if (contentType.includes('text/event-stream') || /^\s*(?:event|data):/m.test(text)) {
    payload = parseEventStream(text)
  } else {
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      payload = text
    }
  }

  if (!response.ok) {
    const envelope = payload as Envelope<unknown> | null
    const errorValue = envelope && typeof envelope === 'object' ? envelope.error : undefined
    const errorObject = errorValue && typeof errorValue === 'object' ? errorValue as Record<string, unknown> : null
    const statusText = response.statusText?.trim()
    const failure = upstreamResponseFailure(payload)
    const rawMessage = String(
      failure?.message ?? (typeof errorValue === 'string' ? errorValue
      : errorObject?.message
      ?? envelope?.message
      ?? (typeof payload === 'string' && payload.trim() ? payload.trim() : undefined)
      ?? (statusText && statusText !== '<none>' ? statusText : undefined)
      ?? `Sub2API request failed with HTTP ${response.status}`)
    ).slice(0, 4000)
    const message = response.status >= 500 && /bad gateway|<html|nginx|cloudflare/i.test(rawMessage)
      ? 'Sub2API upstream request failed'
      : rawMessage
    const code = failure?.code ?? (typeof errorObject?.code === 'string' ? errorObject.code : typeof (envelope as Record<string, unknown>)?.code === 'string' ? String((envelope as Record<string, unknown>).code) : `UPSTREAM_HTTP_${response.status}`)
    throw new Sub2ApiError(response.status, message, code, payload)
  }

  const envelope = payload as Envelope<T> | null
  if (envelope && typeof envelope === 'object' && typeof envelope.code === 'number' && envelope.data !== undefined && !upstreamResponseFailure(envelope)) {
    return envelope.data as T
  }
  return payload as T
}

export async function sub2apiStream(
  path: string,
  init: RequestInit & { accessToken?: string; apiKey?: string } = {},
): Promise<Response> {
  const { accessToken, apiKey, ...requestInit } = init
  const headers = new Headers(requestInit.headers)
  if (!headers.has('Accept')) headers.set('Accept', 'text/event-stream')
  const multipart = typeof FormData !== 'undefined' && requestInit.body instanceof FormData
  if (requestInit.body && !multipart && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
  else if (apiKey) headers.set('Authorization', `Bearer ${apiKey}`)

  let response: Response
  try {
    response = await fetch(`${SUB2API_BASE_URL}${path}`, {
      ...requestInit,
      headers,
      cache: 'no-store',
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Sub2ApiError(504, 'Sub2API upstream request timed out', 'SUB2API_TIMEOUT')
    }
    throw new Sub2ApiError(502, 'Sub2API upstream request failed', 'SUB2API_FETCH_FAILED', {
      message: error instanceof Error ? error.message : String(error),
    })
  }

  if (response.ok) return response

  const text = await response.text()
  const contentType = response.headers.get('content-type') ?? ''
  let payload: unknown = null
  if (contentType.includes('text/event-stream') || /^\s*(?:event|data):/m.test(text)) {
    payload = parseEventStream(text)
  } else {
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      payload = text
    }
  }
  const envelope = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const errorValue = envelope.error
  const errorObject = errorValue && typeof errorValue === 'object' ? errorValue as Record<string, unknown> : null
  const statusText = response.statusText?.trim()
  const rawMessage = String(
    typeof errorValue === 'string' ? errorValue
    : errorObject?.message
    ?? envelope.message
    ?? (typeof payload === 'string' && payload.trim() ? payload.trim() : undefined)
    ?? (statusText && statusText !== '<none>' ? statusText : undefined)
    ?? `Sub2API request failed with HTTP ${response.status}`
  )
  const message = response.status >= 500 && /bad gateway|<html|nginx|cloudflare/i.test(rawMessage)
    ? 'Sub2API upstream request failed'
    : rawMessage
  const code = typeof errorObject?.code === 'string' ? errorObject.code : typeof envelope.code === 'string' ? envelope.code : `UPSTREAM_HTTP_${response.status}`
  throw new Sub2ApiError(response.status, message, code, payload)
}
export function newRequestId(prefix = 'cinlan') {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(8).toString('hex')}`
}

export function safeIdempotencyKey(input: unknown, fallbackPrefix: string): string {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return newRequestId(fallbackPrefix)
  return sanitizeHeader(raw)
}
