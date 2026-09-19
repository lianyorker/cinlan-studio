import { mediaTaskDetails, providerTaskId, resultError, resultUrls } from '../generation'
import { sanitizeHeader, Sub2ApiError, sub2apiFetch } from '../sub2api'

export function videoProviderBody(model: string, prompt: string, parameters: Record<string, unknown>, imageUrls: string[] = [], videoUrl?: string) {
  const body: Record<string, unknown> = { model, prompt }
  for (const key of ['duration', 'aspect_ratio']) {
    if (parameters[key] !== undefined) body[key] = parameters[key]
  }
  const count = Number(parameters.count || 1)
  if (count > 1) body.n = count
  if (imageUrls.length === 1) body.image_url = imageUrls[0]
  else if (imageUrls.length > 1) body.image_urls = imageUrls
  if (videoUrl) body.video_url = videoUrl
  return body
}

export async function requestProviderVideo(input: {
  apiKey: string; model: string; prompt: string; parameters: Record<string, unknown>;
  imageUrls?: string[]; videoUrl?: string; idempotencyKey: string; signal?: AbortSignal;
}) {
  const payload = await sub2apiFetch<unknown>('/v1/videos/generations', {
    apiKey: input.apiKey, method: 'POST', headers: { 'Idempotency-Key': sanitizeHeader(input.idempotencyKey) },
    body: JSON.stringify(videoProviderBody(input.model, input.prompt, input.parameters, input.imageUrls, input.videoUrl)),
    signal: input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
  })
  const id = providerTaskId(payload)
  const details = mediaTaskDetails(payload, id, 'video')
  if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(details.status)) throw new Sub2ApiError(502, details.error || 'Video provider rejected the task', 'VIDEO_PROVIDER_FAILED')
  const urls = resultUrls(payload)
  if (urls.length) return { ...details, status: 'COMPLETED' as const, result_urls: urls }
  if (!id) throw new Sub2ApiError(502, resultError(payload) || 'Video provider returned neither a task ID nor a video result', 'INVALID_PROVIDER_RESPONSE')
  if (details.status === 'COMPLETED') throw new Sub2ApiError(502, 'Video provider completed without a video result', 'EMPTY_PROVIDER_RESULT')
  return { ...details, status: 'IN_PROGRESS' as const, result_urls: [] }
}
