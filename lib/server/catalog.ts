import type { Model } from '@/lib/types'
import { isGptImageModel, modelCapabilitiesForSlug } from '@/lib/model-capabilities'
import { parseVideoCapabilityOverrides, resolveVideoCapabilities, videoCapabilitiesMetadata, videoFormConfig, VIDEO_CAPABILITIES_ENV, type VideoModelCapabilities } from '@/lib/video-capabilities'

const IMAGE_QUALITY_FIELD = { type: 'quality', options: ['low', 'medium', 'high'], default: 'high' }
const REASONING_EFFORT_FIELD = { type: 'reasoning_effort', options: ['low', 'medium', 'high', 'xhigh'], default: 'xhigh' }

const FALLBACK = [
  { id: 'gpt-image-2-5-sunburst', name: 'GPT Image 2.5 Sunburst', type: 'image', creator: 'OpenAI' },
  { id: 'gpt-image-2', name: 'GPT Image 2', type: 'image', creator: 'OpenAI' },
  { id: 'grok-imagine-image', name: 'Grok Imagine', type: 'image', creator: 'xAI' },
  { id: 'grok-imagine-video', name: 'Grok Imagine Video', type: 'video', creator: 'xAI' },
  { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', type: 'text', creator: 'OpenAI' },
]

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function string(value: unknown) { return typeof value === 'string' ? value.trim() : '' }

function classify(id: string, entry: Record<string, unknown>, configuredVideo: boolean): Model['type'] {
  const explicit = string(entry.type ?? entry.model_type).toLowerCase()
  if (['image', 'video', 'text'].includes(explicit)) return explicit
  const modalities = entry.output_modalities ?? record(entry.modalities)?.output ?? record(entry.capabilities)?.output_modalities
  if (Array.isArray(modalities)) {
    if (modalities.includes('video')) return 'video'
    if (modalities.includes('image')) return 'image'
    if (modalities.includes('text')) return 'text'
  }
  const capability = record(entry.capabilities)
  const metadata = record(entry.metadata)
  const videoMetadata = entry.video_capabilities !== undefined || capability?.video !== undefined || metadata?.video_capabilities !== undefined
    || capability?.video_input !== undefined || capability?.durations !== undefined || metadata?.video_input !== undefined || metadata?.durations !== undefined
  const formFields = record(entry.form_config)?.fields
  const videoField = Array.isArray(formFields) && formFields.some((field) => ['video_upload', 'duration'].includes(String(record(field)?.type)))
  if (configuredVideo || videoMetadata || videoField) return 'video'
  const lower = id.toLowerCase()
  if (/(video|veo|sora|kling|seedance|hailuo|vidu|pixverse)/.test(lower)) return 'video'
  if (/(image|dall-e|imagen|nano-banana|grok-imagine)/.test(lower) || /^(seedream|flux|recraft|ideogram)(?:[-_.]|$)/.test(lower)) return 'image'
  return 'text'
}

function displayName(id: string) {
  return id.replace(/[-_]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())
}

function creatorFor(slug: string, type: Model['type']) {
  const lower = slug.toLowerCase()
  if (/^(gpt|chatgpt|o[134](?:-|$)|dall-e|sora)/.test(lower)) return 'OpenAI'
  if (/^(grok|xai)/.test(lower)) return 'xAI'
  if (/^(gemini|imagen|veo|nano-banana)/.test(lower)) return 'Google'
  if (/^(seedream|seedance|doubao|jimeng)/.test(lower)) return 'ByteDance'
  if (/^flux/.test(lower)) return 'Black Forest Labs'
  if (/^recraft/.test(lower)) return 'Recraft'
  if (/^(qwen|wan)/.test(lower)) return 'Alibaba'
  if (/^ideogram/.test(lower)) return 'Ideogram'
  if (/^krea/.test(lower)) return 'Krea'
  if (/^(ernie|baidu)/.test(lower)) return 'Baidu'
  if (/^kling/.test(lower)) return 'Kuaishou'
  if (/^(hailuo|minimax)/.test(lower)) return 'MiniMax'
  if (/^vidu/.test(lower)) return 'Shengshu'
  if (/^pixverse/.test(lower)) return 'PixVerse'
  if (/^(ltx|lightricks)/.test(lower)) return 'Lightricks'
  return type === 'video' ? 'Sub2API Provider' : 'Sub2API'
}

function formConfigFor(slug: string, type: Model['type']) {
  const lower = slug.toLowerCase()
  if (type === 'image' && (isGptImageModel(slug) || lower === 'mock-sync-image')) return { fields: [IMAGE_QUALITY_FIELD] }
  if (type === 'text' && (/^gpt-5(?:[.-]|$)/.test(lower) || /^o[134](?:-|$)/.test(lower) || lower.includes('codex'))) return { fields: [REASONING_EFFORT_FIELD] }
  return undefined
}

type FormFieldRecord = Record<string, unknown>

function formFieldRecord(value: unknown) {
  return record(value) as FormFieldRecord | undefined
}

function mergeKnownFormField(fallback: FormFieldRecord, upstream: FormFieldRecord) {
  const merged: FormFieldRecord = { ...fallback, ...upstream }
  if (upstream.options === undefined) merged.options = fallback.options
  if (upstream.default === undefined) {
    const options = Array.isArray(upstream.options) && upstream.options.length > 0 ? upstream.options : fallback.options
    merged.default = Array.isArray(options) && options.length > 0 && !options.includes(fallback.default) ? options[0] : fallback.default
  }
  return merged
}

/** Fill missing known controls without replacing explicit provider metadata. */
function mergeFormConfig(slug: string, type: Model['type'], upstreamValue: unknown) {
  const upstream = record(upstreamValue)
  const fallback = formConfigFor(slug, type)
  if (!fallback) return upstream

  const fallbackFields = Array.isArray(fallback.fields) ? fallback.fields as FormFieldRecord[] : []
  const upstreamFields = Array.isArray(upstream?.fields) ? upstream.fields : []
  const fallbackByType = new Map(fallbackFields.map((field) => [String(field.type), field]))
  const seen = new Set<string>()
  const fields = upstreamFields.map((value) => {
    const field = formFieldRecord(value)
    const typeName = field ? String(field.type) : ''
    const known = typeName ? fallbackByType.get(typeName) : undefined
    if (!known || !field) return value
    seen.add(typeName)
    return mergeKnownFormField(known, field)
  })
  for (const field of fallbackFields) {
    const typeName = String(field.type)
    if (!seen.has(typeName) && !upstreamFields.some((value) => String(formFieldRecord(value)?.type) === typeName)) fields.push(field)
  }
  return { ...(upstream ?? {}), fields }
}

export interface CatalogOptions {
  videoOverrides?: Map<string, VideoModelCapabilities>
}

/** Preserve the complete upstream catalog, including explicit model metadata. */
export function normalizeModels(payload: unknown, options: CatalogOptions = {}): Model[] {
  const root = record(payload)
  const raw = Array.isArray(root?.data) ? root.data : Array.isArray(root?.models) ? root.models : Array.isArray(payload) ? payload : []
  const videoOverrides = options.videoOverrides ?? parseVideoCapabilityOverrides(process.env[VIDEO_CAPABILITIES_ENV])
  const models = new Map<string, Model>()
  for (const rawEntry of raw) {
    const entry = typeof rawEntry === 'string' ? { id: rawEntry } : record(rawEntry)
    if (!entry) continue
    const slug = string(entry.id) || string(entry.slug) || string(entry.name)
    if (!slug || models.has(slug)) continue
    const configured = videoOverrides.get(slug.toLowerCase())
    const type = classify(slug, entry, configured !== undefined)
    const video = type === 'video' ? resolveVideoCapabilities(slug, { metadata: videoCapabilitiesMetadata(entry), configured }) : undefined
    models.set(slug, {
      slug, name: string(entry.name) || displayName(slug), type,
      creator: string(entry.creator) || string(entry.provider) || creatorFor(slug, type),
      form_config: video ? videoFormConfig(video) : mergeFormConfig(slug, type, entry.form_config),
      capabilities: modelCapabilitiesForSlug(slug, type, { form_config: entry.form_config }),
      ...(video ? { video_capabilities: video } : {}),
    })
  }
  const all = [...models.values()]
  return [...all.filter((model) => model.type !== 'text'), ...all.filter((model) => model.type === 'text')]
}

export function fallbackModels(options: CatalogOptions = {}) { return normalizeModels(FALLBACK, options) }
