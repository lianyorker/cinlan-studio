import { resultUrls } from '../generation'
import { Sub2ApiError, upstreamResponseFailure } from '../sub2api'

export class ImageProviderResponseError extends Sub2ApiError {
  readonly retryable = false
  constructor(message: string, code: string, payload: unknown, readonly accepted: boolean, status = 502) {
    super(status, message, code, payload)
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function partialImage(value: unknown) {
  const item = record(value)
  return item?.partial_image_index !== undefined || /(?:^|[._])partial_image$/.test(String(item?.type ?? ''))
}

function acceptedTask(value: unknown, depth = 0): boolean {
  if (depth > 8) return false
  const item = record(value)
  if (!item) return false
  // A request_id is only a correlation ID. A task ID in an earlier non-error
  // frame or a running task is evidence that a provider accepted the request.
  if (!upstreamResponseFailure(item) && ['task_id', 'taskId', 'job_id', 'jobId'].some((key) => item[key])) return true
  if (/^(queued|pending|processing|running|in_progress)$/i.test(String(item.status ?? '')) && item.id) return true
  return ['data', 'result', 'task', 'job', 'response'].some((key) => acceptedTask(item[key], depth + 1))
}

export function imagePayloadAccepted(payload: unknown) {
  const item = record(payload)
  const frames: unknown[] = Array.isArray(item?.events) ? item.events : [payload]
  return frames.some((frame) => partialImage(frame) || resultUrls(frame).length > 0 || acceptedTask(frame))
}

/** Check semantic JSON/SSE failures before compatibility handling, and exclude preview frames. */
export function checkedImageProviderPayload(payload: unknown): unknown {
  const item = record(payload)
  const frames: unknown[] = Array.isArray(item?.events) ? item.events : [payload]
  const accepted = imagePayloadAccepted(payload)
  const error = upstreamResponseFailure(frames)
  if (error) {
    const validation = /(?:width|height)\s+must\s+be|invalid\s+(?:image\s+)?size|size\s+must\s+be|async.*(?:disabled|unsupported|not.?enabled)|image generation is not enabled for this group/i.test(error.message)
    throw new ImageProviderResponseError(error.message, error.code || 'IMAGE_PROVIDER_ERROR', payload, accepted, error.status ?? (validation ? 400 : 502))
  }
  const finalFrames = frames.filter((frame) => !partialImage(frame))
  if (finalFrames.length !== frames.length && !finalFrames.some((frame) => resultUrls(frame).length > 0)) {
    throw new ImageProviderResponseError('Image stream ended without a completed image', 'INCOMPLETE_IMAGE_STREAM', payload, true)
  }
  if (typeof payload === 'string' && !resultUrls(payload).length) {
    throw new ImageProviderResponseError(payload.trim() || 'Image provider returned an empty response', 'IMAGE_PROVIDER_ERROR', payload, false)
  }
  return Array.isArray(item?.events) ? { events: finalFrames } : payload
}

export function imageSubmissionAccepted(error: unknown) {
  return error instanceof ImageProviderResponseError && error.accepted
}
