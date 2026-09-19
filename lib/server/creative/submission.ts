import { randomUUID } from 'node:crypto'
import { IMAGE_PROMPT_MAX_LENGTH, VIDEO_PROMPT_MAX_LENGTH } from '@/lib/prompt-limits'
import { validateVideoGenerationInput } from '@/lib/video-capabilities'
import type { CreativeAnalysisMode, ModelCapabilities } from '@/lib/creative-types'
import { imageSizeIntentFromPrompt, normalizeImageAspectRatio } from '@/lib/image-aspect-ratio'
import { assetIdFromUrl, parseDataImage, storeCreativeAsset, storeCreativeResult, storeCreativeVideoResult } from './assets'
import { creativeSubmissionContext } from './context'
import { CreativeCoreError } from './errors'
import { createCreativeJob, creativeJobDto, getAssetForOwner, getJobForOwner, jobAssets } from './repository'
import { scheduleCreativeDrain } from './worker'
import { resolveModelCapabilities, resolveVideoModelCapabilities } from './capabilities'
import { resolveStudioCredential, withStudioCredential } from './provider-credentials'
import { sub2apiFetch } from '../sub2api'
import { normalizeGptImageSize } from './provider'

type ParsedSubmission = {
  input: Record<string, unknown>
  imageFiles: File[]
  maskFile?: File
}

async function parseSubmission(request: Request): Promise<ParsedSubmission> {
  const contentType = request.headers.get('content-type') || ''
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    return { input: await request.json() as Record<string, unknown>, imageFiles: [] }
  }
  const form = await request.formData()
  const input: Record<string, unknown> = {}
  for (const [key, value] of form.entries()) {
    if (value instanceof File) continue
    input[key] = value
  }
  const imageFiles = [...form.getAll('image'), ...form.getAll('image[]')].filter((value): value is File => value instanceof File)
  const mask = form.get('mask')
  return { input, imageFiles, maskFile: mask instanceof File ? mask : undefined }
}

function strings(input: unknown) {
  return Array.isArray(input) ? input.filter((value): value is string => typeof value === 'string') : typeof input === 'string' && input ? [input] : []
}

async function inputAssets(ownerId: string, parsed: ParsedSubmission) {
  const assets = []
  const urls = strings(parsed.input.imageUrls ?? parsed.input.imageUrl)
  if (parsed.imageFiles.length + urls.length > 4) throw new CreativeCoreError(400, 'TOO_MANY_REFERENCE_IMAGES', 'A maximum of four reference images is supported')
  for (const file of parsed.imageFiles) {
    assets.push(await storeCreativeAsset({ ownerId, kind: 'reference', bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type, originalName: file.name }))
  }
  for (const value of urls) {
    const assetId = assetIdFromUrl(value)
    if (assetId) {
      assets.push(await getAssetForOwner(ownerId, assetId))
      continue
    }
    const data = parseDataImage(value)
    if (!data) throw new CreativeCoreError(400, 'INVALID_REFERENCE_IMAGE', 'Reference images must be uploaded creative assets')
    assets.push(await storeCreativeAsset({ ownerId, kind: 'reference', bytes: data.bytes, mime: data.mime, originalName: 'reference' }))
  }
  return assets
}

function normalizedParameters(input: Record<string, unknown>, capability: ModelCapabilities, prompt: string, model: string) {
  const requestedCount = Number(input.count ?? input.n ?? 1)
  if (!Number.isInteger(requestedCount) || requestedCount < 1) throw new CreativeCoreError(400, 'INVALID_OUTPUT_COUNT', 'Output count must be a positive integer')
  const count = Math.min(capability.max_outputs, Math.min(4, requestedCount))
  const promptSize = imageSizeIntentFromPrompt(prompt, capability.aspect_ratios)
  const explicitSize = typeof input.size === 'string' ? /^(\d{2,6})\s*[xX×*]\s*(\d{2,6})$/.exec(input.size.trim()) : null
  const explicitAspectRatio = explicitSize ? normalizeImageAspectRatio(`${explicitSize[1]}:${explicitSize[2]}`) : undefined
  const aspectRatio = String(input.aspect_ratio ?? input.aspectRatio ?? promptSize?.aspectRatio ?? explicitAspectRatio ?? '')
  const quality = String(input.quality ?? capability.qualities[capability.qualities.length - 1] ?? '')
  const resolution = String(input.resolution ?? capability.resolutions[capability.resolutions.length - 1] ?? '')
  const analysisMode: CreativeAnalysisMode = input.analysis_mode === 'standard' ? 'standard' : 'deep'
  const gptFlexibleSize = /^gpt-image-/i.test(model)
  if (aspectRatio && !capability.aspect_ratios.includes(aspectRatio) && aspectRatio !== promptSize?.aspectRatio && !(gptFlexibleSize && explicitSize)) {
    throw new CreativeCoreError(400, 'INVALID_ASPECT_RATIO', 'Selected model does not support this aspect ratio')
  }
  if (quality && !capability.qualities.includes(quality)) throw new CreativeCoreError(400, 'INVALID_IMAGE_QUALITY', 'Selected model does not support this quality')
  const normalizedResolution = resolution.toUpperCase()
  if (resolution && !capability.resolutions.includes(normalizedResolution) && !(gptFlexibleSize && ['1K', '2K', '4K'].includes(normalizedResolution))) throw new CreativeCoreError(400, 'INVALID_IMAGE_RESOLUTION', 'Selected model does not support this resolution')
  const requestedPromptSize = promptSize?.source === 'dimensions' ? promptSize : undefined
  const requestedSize = explicitSize
    ? { width: Number(explicitSize[1]), height: Number(explicitSize[2]) }
    : requestedPromptSize
  const normalizedSize = gptFlexibleSize
    ? normalizeGptImageSize(input.size, aspectRatio, normalizedResolution || '1K', requestedSize)
    : (typeof input.size === 'string' && input.size.trim() ? input.size.trim() : undefined)
  return {
    count,
    aspect_ratio: aspectRatio || undefined,
    requested_width: explicitSize ? Number(explicitSize[1]) : requestedPromptSize?.width,
    requested_height: explicitSize ? Number(explicitSize[2]) : requestedPromptSize?.height,
    quality: quality || undefined,
    resolution: normalizedResolution || undefined,
    size: normalizedSize,
    analysis_mode: analysisMode,
    background: input.background || undefined,
    output_format: input.output_format || undefined,
    output_compression: input.output_compression || undefined,
    input_fidelity: input.input_fidelity || undefined,
    parent_job_id: typeof input.parent_job_id === 'string' ? input.parent_job_id : undefined,
  }
}

export async function submitCreativeImageJob(request: Request) {
  const { session, owner } = await creativeSubmissionContext()
  const parsed = await parseSubmission(request)
  const model = String(parsed.input.model || '').trim()
  const prompt = String(parsed.input.prompt || '').trim()
  if (!model || !prompt) throw new CreativeCoreError(400, 'INVALID_CREATIVE_REQUEST', 'Model and prompt are required')
  if (model.length > 200 || prompt.length > IMAGE_PROMPT_MAX_LENGTH) throw new CreativeCoreError(400, 'CREATIVE_REQUEST_TOO_LARGE', 'Model or prompt exceeds the supported length')
  const providerCredential = await resolveStudioCredential(session, 'image', model)
  const capability = await resolveModelCapabilities(model, 'image')
  if (!capability?.text_to_image) throw new CreativeCoreError(400, 'MODEL_IMAGE_UNSUPPORTED', 'Selected model does not support image generation')
  const references = await inputAssets(owner.id, parsed)
  if (references.length && !capability.image_edit) throw new CreativeCoreError(400, 'MODEL_EDIT_UNSUPPORTED', 'Selected model does not support image editing')
  if (references.length > capability.max_reference_images) throw new CreativeCoreError(400, 'TOO_MANY_REFERENCE_IMAGES', 'Selected model does not support this many reference images')
  let maskAssetId: string | undefined
  if (parsed.maskFile) {
    if (!capability.mask) throw new CreativeCoreError(400, 'MODEL_MASK_UNSUPPORTED', 'Selected model does not support mask editing')
    const mask = await storeCreativeAsset({ ownerId: owner.id, kind: 'mask', bytes: new Uint8Array(await parsed.maskFile.arrayBuffer()), mime: parsed.maskFile.type, originalName: parsed.maskFile.name })
    maskAssetId = mask.id
  }
  const parameters: Record<string, unknown> = normalizedParameters(parsed.input, capability, prompt, model)
  parameters.provider_credential_id = providerCredential.id || undefined
  parameters.provider_group_id = providerCredential.groupId || undefined
  parameters.provider_credential_rotation = providerCredential.rotationVersion
  parameters.provider_credential_retry_count = 0
  parameters.provider_credential_rejected_rotation = 0
  const parentJobId = typeof parameters.parent_job_id === 'string' ? parameters.parent_job_id : undefined
  if (parentJobId) {
    const parent = await getJobForOwner(owner.id, parentJobId)
    if (parent.status !== 'COMPLETED' && parent.status !== 'PARTIAL_SUCCESS') {
      throw new CreativeCoreError(409, 'PARENT_JOB_NOT_COMPLETED', 'Parent creative job is not completed')
    }
    const parentOutputs = await jobAssets(parent.id, 'output')
    if (!parentOutputs.some((output) => references.some((reference) => reference.id === output.id))) {
      throw new CreativeCoreError(400, 'PARENT_ASSET_REQUIRED', 'A parent job result must be included as a reference image')
    }
  }
  const rawIdempotencyKey = String(parsed.input.idempotency_key || `image_${randomUUID()}`).trim()
  if (!rawIdempotencyKey || rawIdempotencyKey.length > 200) throw new CreativeCoreError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency key must be between 1 and 200 characters')
  const job = await createCreativeJob({
    ownerId: owner.id,
    mode: references.length ? 'EDIT' : 'GENERATE',
    model,
    prompt,
    parameters,
    idempotencyKey: rawIdempotencyKey,
    inputAssetIds: references.map((asset) => asset.id),
    maskAssetId,
  })
  scheduleCreativeDrain()
  return creativeJobDto(job)
}

export async function prepareCreativeVideoInput(input: Record<string, unknown>, metadata?: unknown) {
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!model || !prompt) throw new CreativeCoreError(400, 'INVALID_CREATIVE_REQUEST', 'Model and prompt are required')
  if (model.length > 200 || prompt.length > VIDEO_PROMPT_MAX_LENGTH) throw new CreativeCoreError(400, 'CREATIVE_REQUEST_TOO_LARGE', 'Model or prompt exceeds the supported length')
  const capabilities = await resolveVideoModelCapabilities(model, metadata)
  const validated = validateVideoGenerationInput(input, capabilities)
  const count = Number(input.count ?? input.n ?? 1)
  if (!Number.isInteger(count) || count < 1 || count > 4) throw new CreativeCoreError(400, 'INVALID_OUTPUT_COUNT', 'Video output count must be between one and four')
  const parameters: Record<string, unknown> = { count, duration: validated.duration, aspect_ratio: validated.aspect_ratio, video_capabilities: capabilities, reference_image_count: validated.imageUrls.length, has_reference_video: Boolean(validated.videoUrl) }
  return { model, prompt, parameters, ...validated }
}

export async function prepareStudioVideoInput(session: Awaited<ReturnType<typeof creativeSubmissionContext>>['session'], input: Record<string, unknown>) {
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  if (!model || model.length > 200) throw new CreativeCoreError(400, 'INVALID_MODEL', 'A valid video model is required')
  return withStudioCredential(session, 'video', model, async (credential) => {
    const catalog = await sub2apiFetch<unknown>('/v1/models', { apiKey: credential.apiKey, signal: AbortSignal.timeout(15_000) })
    const entries = (value: unknown, depth = 0): unknown[] => {
      if (depth > 3) return []
      if (Array.isArray(value)) return value
      if (!value || typeof value !== 'object') return []
      const object = value as Record<string, unknown>
      return entries(object.data ?? object.models, depth + 1)
    }
    const metadata = entries(catalog).find((entry) => entry && typeof entry === 'object' && String((entry as Record<string, unknown>).id ?? (entry as Record<string, unknown>).slug ?? (entry as Record<string, unknown>).model ?? '').toLowerCase() === model.toLowerCase())
    return { prepared: await prepareCreativeVideoInput(input, metadata), credential }
  })
}

export async function submitCreativeVideoJob(request: Request, existingSession?: Parameters<typeof creativeSubmissionContext>[0]) {
  const { session, owner } = await creativeSubmissionContext(existingSession)
  const input = await request.json() as Record<string, unknown>
  const { prepared, credential } = await prepareStudioVideoInput(session, input)
  const rawKey = input.idempotency_key ?? ('video_' + randomUUID())
  if (typeof rawKey !== 'string' || !rawKey.trim() || rawKey.length > 200) throw new CreativeCoreError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency key must be between one and 200 characters')
  const inputAssetIds: string[] = []
  for (const [index, value] of [...prepared.imageUrls, ...(prepared.videoUrl ? [prepared.videoUrl] : [])].entries()) {
    const mediaType = index < prepared.imageUrls.length ? 'image' : 'video'
    const assetId = assetIdFromUrl(value)
    const asset = assetId ? await getAssetForOwner(owner.id, assetId)
      : mediaType === 'video' ? await storeCreativeVideoResult(owner.id, value, index, undefined, 'reference')
      : await storeCreativeResult(owner.id, value, index, 'reference')
    if (!asset.mime_type.startsWith(mediaType + '/')) throw new CreativeCoreError(400, 'INVALID_VIDEO_REFERENCE', 'Reference media type does not match the requested input')
    inputAssetIds.push(asset.id)
  }
  const parameters = { ...prepared.parameters,
    provider_credential_id: credential.id || undefined, provider_group_id: credential.groupId || undefined,
    provider_credential_rotation: credential.rotationVersion, provider_credential_retry_count: 0, provider_credential_rejected_rotation: 0,
  }
  const job = await createCreativeJob({ ownerId: owner.id, mode: 'VIDEO', model: prepared.model, prompt: prepared.prompt, parameters, idempotencyKey: rawKey.trim(), inputAssetIds })
  scheduleCreativeDrain()
  return creativeJobDto(job)
}
