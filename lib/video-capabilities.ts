/** Capability contract shared by model discovery, the composer, and video submission. */
export interface VideoModelCapabilities {
  durations: number[]
  aspect_ratios: string[]
  image_input: boolean
  video_input: boolean
  max_reference_images: number
  required_inputs: Array<'image' | 'video'>
  allow_mixed_inputs?: boolean
  default_duration?: number
  default_aspect_ratio?: string
  source?: 'unknown' | 'builtin' | 'metadata' | 'configured' | 'verified'
}

export const VIDEO_CAPABILITIES_ENV = 'SUB2API_STUDIO_VIDEO_CAPABILITIES_MAP'

// These are exact provider model IDs, not guesses based on a provider-name prefix.
// OpenAI's generated official API schema documents one optional image reference,
// 4/8/12 seconds and portrait/landscape output sizes.
export const VIDEO_CAPABILITY_SOURCES = {
  sora: 'https://github.com/openai/openai-python/blob/main/src/openai/types/video_create_params.py',
  soraModels: 'https://github.com/openai/openai-python/blob/main/src/openai/types/video_model.py',
  grok: 'https://github.com/xai-org/xai-sdk-python/blob/main/src/xai_sdk/sync/video.py',
  grokRatios: 'https://github.com/xai-org/xai-sdk-python/blob/main/src/xai_sdk/types/video.py',
} as const

export class VideoCapabilityError extends Error {
  readonly status = 400
  constructor(readonly code: string, message: string) { super(message); this.name = 'VideoCapabilityError' }
}

export class VideoCapabilityConfigurationError extends Error {
  readonly status = 500
  readonly code = 'INVALID_VIDEO_CAPABILITIES_CONFIG'
  constructor(message: string) { super(message); this.name = 'VideoCapabilityConfigurationError' }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function unknownCapabilities(): VideoModelCapabilities {
  return { durations: [], aspect_ratios: [], image_input: false, video_input: false, max_reference_images: 0, required_inputs: [], allow_mixed_inputs: false, source: 'unknown' }
}

const SORA_MODELS = new Set(['sora-2', 'sora-2-pro', 'sora-2-2025-10-06', 'sora-2-pro-2025-10-06', 'sora-2-2025-12-08'])
export function builtinVideoCapabilities(slug: string): VideoModelCapabilities {
  const id = slug.trim().toLowerCase()
  if (SORA_MODELS.has(id)) {
    return { durations: [4, 8, 12], aspect_ratios: ['9:16', '16:9'], image_input: true, video_input: false, max_reference_images: 1, required_inputs: [], allow_mixed_inputs: false, default_duration: 4, default_aspect_ratio: '9:16', source: 'builtin' }
  }
  if (id === 'grok-imagine-video') {
    // The official generate() contract documents 1–15s, default 8s, and mutually
    // exclusive starting image/video inputs. Multi-reference R2V is a separate mode.
    return { durations: Array.from({ length: 15 }, (_, i) => i + 1), aspect_ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'], image_input: true, video_input: true, max_reference_images: 1, required_inputs: [], allow_mixed_inputs: false, default_duration: 8, default_aspect_ratio: '16:9', source: 'builtin' }
  }
  return unknownCapabilities()
}

const CAPABILITY_KEYS = ['durations', 'aspect_ratios', 'aspectRatios', 'image_input', 'video_input', 'max_reference_images', 'required_inputs', 'required_fields', 'allow_mixed_inputs', 'default_duration', 'default_aspect_ratio']

/** Parse an explicit configuration. Missing capabilities are disabled, never inherited. */
export function parseVideoCapabilities(value: unknown): VideoModelCapabilities {
  const input = record(value)
  const invalid = (field: string): never => { throw new VideoCapabilityConfigurationError('Invalid video capability field: ' + field) }
  if (!input || !CAPABILITY_KEYS.some((key) => Object.hasOwn(input, key))) return invalid('configuration')
  const boolean = (field: string) => input[field] === undefined ? false : typeof input[field] === 'boolean' ? input[field] as boolean : invalid(field)
  const durations = input.durations ?? []
  if (!Array.isArray(durations) || durations.length > 200 || !durations.every((duration) => typeof duration === 'number' && Number.isInteger(duration) && duration > 0 && duration <= 86400)) return invalid('durations')
  const ratios = input.aspect_ratios ?? input.aspectRatios ?? []
  if (input.aspect_ratios !== undefined && input.aspectRatios !== undefined && JSON.stringify(input.aspect_ratios) !== JSON.stringify(input.aspectRatios)) return invalid('aspect_ratios')
  if (!Array.isArray(ratios) || ratios.length > 64 || !ratios.every((ratio) => typeof ratio === 'string' && /^[1-9][0-9]{0,3}:[1-9][0-9]{0,3}$/.test(ratio))) return invalid('aspect_ratios')
  const image = boolean('image_input')
  const video = boolean('video_input')
  const mixed = boolean('allow_mixed_inputs')
  const maxImages = input.max_reference_images ?? (image ? 1 : 0)
  if (typeof maxImages !== 'number' || !Number.isInteger(maxImages) || maxImages < 0 || maxImages > 64 || (image ? maxImages < 1 : maxImages !== 0)) return invalid('max_reference_images')
  if (input.required_inputs !== undefined && input.required_fields !== undefined) return invalid('required_inputs')
  const required = input.required_inputs ?? input.required_fields ?? []
  if (!Array.isArray(required)) return invalid('required_inputs')
  const requiredInputs = required.map((field) => field === 'image_upload' ? 'image' : field === 'video_upload' ? 'video' : field)
  if (!requiredInputs.every((field) => field === 'image' || field === 'video')) return invalid('required_inputs')
  if (requiredInputs.includes('image') && !image || requiredInputs.includes('video') && !video) return invalid('required_inputs')
  if (requiredInputs.includes('image') && requiredInputs.includes('video') && !mixed) return invalid('allow_mixed_inputs')
  if (mixed && (!image || !video)) return invalid('allow_mixed_inputs')
  if (input.default_duration !== undefined && !durations.includes(input.default_duration)) return invalid('default_duration')
  if (input.default_aspect_ratio !== undefined && !ratios.includes(input.default_aspect_ratio)) return invalid('default_aspect_ratio')
  return {
    durations: [...new Set(durations)] as number[], aspect_ratios: [...new Set(ratios)] as string[],
    image_input: image, video_input: video, max_reference_images: maxImages,
    required_inputs: [...new Set(requiredInputs)] as Array<'image' | 'video'>, allow_mixed_inputs: mixed,
    ...(input.default_duration !== undefined ? { default_duration: input.default_duration as number } : {}),
    ...(input.default_aspect_ratio !== undefined ? { default_aspect_ratio: input.default_aspect_ratio as string } : {}),
  }
}

/** Invalid administrator overrides fail explicitly instead of silently enabling defaults. */
export function parseVideoCapabilityOverrides(raw: string | undefined): Map<string, VideoModelCapabilities> {
  if (!raw?.trim()) return new Map()
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { throw new VideoCapabilityConfigurationError(VIDEO_CAPABILITIES_ENV + ' must be a JSON object keyed by model ID') }
  const input = record(parsed)
  if (!input) throw new VideoCapabilityConfigurationError(VIDEO_CAPABILITIES_ENV + ' must be a JSON object keyed by model ID')
  const entries = new Map<string, VideoModelCapabilities>()
  for (const [key, value] of Object.entries(input)) {
    const id = key.trim().toLowerCase()
    if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id) || entries.has(id)) throw new VideoCapabilityConfigurationError('Invalid or duplicate video model ID in ' + VIDEO_CAPABILITIES_ENV)
    const capability = record(value)
    if (capability && Object.keys(capability).some((field) => !CAPABILITY_KEYS.includes(field))) throw new VideoCapabilityConfigurationError('Unknown video capability field in ' + VIDEO_CAPABILITIES_ENV)
    entries.set(id, { ...parseVideoCapabilities(value), source: 'configured' })
  }
  return entries
}

/** Extract only documented capability metadata or explicit form fields, never UI guesses. */
export function videoCapabilitiesMetadata(value: unknown): unknown {
  const entry = record(value)
  if (!entry) return undefined
  if (entry.video_capabilities !== undefined) return entry.video_capabilities
  const capabilities = record(entry.capabilities)
  if (capabilities?.video !== undefined) return capabilities.video
  if (capabilities && CAPABILITY_KEYS.some((key) => Object.hasOwn(capabilities, key))) return capabilities
  if (CAPABILITY_KEYS.some((key) => Object.hasOwn(entry, key))) return entry
  const metadata = record(entry.metadata)
  if (metadata) {
    const nested = videoCapabilitiesMetadata(metadata)
    if (nested !== undefined) return nested
  }
  const form = record(entry.form_config)
  if (!Array.isArray(form?.fields)) return undefined
  const fields = form.fields.map(record).filter((field): field is Record<string, unknown> => Boolean(field))
  const image = fields.find((field) => field.type === 'image_upload')
  const video = fields.find((field) => field.type === 'video_upload')
  const duration = fields.find((field) => field.type === 'duration')
  const aspect = fields.find((field) => field.type === 'aspect_ratio')
  if (!image && !video && !duration && !aspect) return undefined
  return {
    durations: duration?.options ?? [], aspect_ratios: aspect?.options ?? [],
    image_input: Boolean(image), video_input: Boolean(video), max_reference_images: image?.max_reference_images ?? image?.max_files ?? (image ? 1 : 0),
    required_inputs: [...(image?.required === true ? ['image'] : []), ...(video?.required === true ? ['video'] : [])],
    ...(duration?.default !== undefined ? { default_duration: duration.default } : {}),
    ...(aspect?.default !== undefined ? { default_aspect_ratio: aspect.default } : {}),
  }
}

export function resolveVideoCapabilities(slug: string, options: { metadata?: unknown; configured?: unknown; verified?: unknown } = {}): VideoModelCapabilities {
  for (const [source, value] of [['configured', options.configured], ['verified', options.verified], ['metadata', options.metadata]] as const) {
    if (value === undefined) continue
    try { return { ...parseVideoCapabilities(value), source } } catch (error) {
      if (source === 'configured') throw error
      // Malformed explicit metadata must not accidentally broaden into a builtin model.
      return unknownCapabilities()
    }
  }
  return builtinVideoCapabilities(slug)
}

export function videoFormConfig(capabilities: VideoModelCapabilities) {
  const fields: Array<Record<string, unknown>> = []
  if (capabilities.aspect_ratios.length) fields.push({ type: 'aspect_ratio', options: [...capabilities.aspect_ratios], default: capabilities.default_aspect_ratio ?? capabilities.aspect_ratios[0] })
  if (capabilities.durations.length) fields.push({ type: 'duration', options: [...capabilities.durations], default: capabilities.default_duration ?? capabilities.durations[0] })
  if (capabilities.image_input) fields.push({ type: 'image_upload', required: capabilities.required_inputs.includes('image'), max_reference_images: capabilities.max_reference_images })
  if (capabilities.video_input) fields.push({ type: 'video_upload', required: capabilities.required_inputs.includes('video') })
  return { fields }
}

function aliased(input: Record<string, unknown>, keys: string[], normalize: (value: unknown) => unknown) {
  const entries = keys.filter((key) => input[key] !== undefined).map((key) => normalize(input[key]))
  if (entries.some((value) => JSON.stringify(value) !== JSON.stringify(entries[0]))) throw new VideoCapabilityError('CONFLICTING_VIDEO_INPUT', 'Conflicting aliases for ' + keys[0])
  return entries[0]
}

function mediaList(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value]
  return values.map((entry) => {
    const object = record(entry)
    const url = object ? object.url ?? object.image_url ?? object.video_url : entry
    if (typeof url !== 'string' || !url.trim()) throw new VideoCapabilityError('INVALID_VIDEO_REFERENCE', 'Video references must be non-empty URL strings')
    return url.trim()
  })
}

export interface ValidatedVideoInput {
  duration?: number
  aspect_ratio?: string
  imageUrls: string[]
  videoUrl?: string
}

/** The server must call this with server-resolved capabilities, never client-supplied ones. */
export function validateVideoGenerationInput(input: Record<string, unknown>, capabilities: VideoModelCapabilities): ValidatedVideoInput {
  const duration = aliased(input, ['duration', 'seconds'], (value) => {
    if (!(typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value.trim()))) throw new VideoCapabilityError('INVALID_VIDEO_DURATION', 'Video duration must be an integer number of seconds')
    const number = Number(value)
    if (!Number.isInteger(number) || !capabilities.durations.includes(number)) throw new VideoCapabilityError('INVALID_VIDEO_DURATION', 'Selected model does not support this video duration')
    return number
  }) as number | undefined
  const aspectRatio = aliased(input, ['aspect_ratio', 'aspectRatio'], (value) => {
    if (typeof value !== 'string' || !capabilities.aspect_ratios.includes(value.trim())) throw new VideoCapabilityError('INVALID_VIDEO_ASPECT_RATIO', 'Selected model does not support this aspect ratio')
    return value.trim()
  }) as string | undefined
  const images = aliased(input, ['imageUrls', 'image_urls', 'imageUrl', 'image_url', 'image', 'input_reference', 'reference_image_urls'], mediaList) as string[] | undefined ?? []
  const videos = aliased(input, ['videoUrl', 'video_url', 'video'], mediaList) as string[] | undefined ?? []
  if (images.length && !capabilities.image_input) throw new VideoCapabilityError('VIDEO_IMAGE_INPUT_UNSUPPORTED', 'Selected model does not support image input')
  if (images.length > capabilities.max_reference_images) throw new VideoCapabilityError('TOO_MANY_REFERENCE_IMAGES', 'Too many image references for the selected video model')
  if (videos.length && !capabilities.video_input) throw new VideoCapabilityError('VIDEO_INPUT_UNSUPPORTED', 'Selected model does not support video input')
  if (videos.length > 1) throw new VideoCapabilityError('TOO_MANY_REFERENCE_VIDEOS', 'Only one input video is supported')
  if (images.length && videos.length && !capabilities.allow_mixed_inputs) throw new VideoCapabilityError('MIXED_VIDEO_INPUT_UNSUPPORTED', 'Use either an image or a video input for this model')
  if (capabilities.required_inputs.includes('image') && !images.length) throw new VideoCapabilityError('REFERENCE_IMAGE_REQUIRED', 'Selected video model requires an image input')
  if (capabilities.required_inputs.includes('video') && !videos.length) throw new VideoCapabilityError('REFERENCE_VIDEO_REQUIRED', 'Selected video model requires a video input')
  return { ...(duration !== undefined ? { duration } : {}), ...(aspectRatio !== undefined ? { aspect_ratio: aspectRatio } : {}), imageUrls: images, ...(videos.length ? { videoUrl: videos[0] } : {}) }
}
