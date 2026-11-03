import type { ModelCapabilities } from '@/lib/creative-types'
import type { Model } from '@/lib/types'
import { modelCapabilitiesForSlug } from '@/lib/model-capabilities'
import { parseVideoCapabilityOverrides, resolveVideoCapabilities, videoCapabilitiesMetadata, videoFormConfig, VIDEO_CAPABILITIES_ENV } from '@/lib/video-capabilities'
import { creativeCoreConfigured } from './config'
import { creativeQuery } from './db'
import { normalizeModels } from '../catalog'
import { sub2apiFetch } from '../sub2api'

type CapabilityRow = { model_slug: string; capabilities: unknown }

function validCapabilities(value: unknown): value is ModelCapabilities {
  if (!value || typeof value !== 'object') return false
  const capability = value as Record<string, unknown>
  const booleans = ['text_to_image', 'image_edit', 'multi_image', 'mask', 'asynchronous']
  const arrays = ['aspect_ratios', 'qualities', 'resolutions']
  return booleans.every((key) => typeof capability[key] === 'boolean')
    && arrays.every((key) => Array.isArray(capability[key]) && (capability[key] as unknown[]).every((item) => typeof item === 'string'))
    && Number.isInteger(capability.max_reference_images)
    && Number(capability.max_reference_images) >= 0
    && Number.isInteger(capability.max_outputs)
    && Number(capability.max_outputs) >= 1
}

async function verifiedCapabilities(slugs: string[]) {
  if (!creativeCoreConfigured() || !slugs.length) return new Map<string, unknown>()
  const result = await creativeQuery<CapabilityRow>(
    `SELECT model_slug, capabilities
       FROM model_capabilities
      WHERE model_slug = ANY($1::text[]) AND verified_at IS NOT NULL`,
    [slugs]
  )
  return new Map(result.rows.map((row) => [row.model_slug, row.capabilities]))
}

export async function resolveModelCapabilities(slug: string, type: string, metadata?: { form_config?: unknown }) {
  const configured = (await verifiedCapabilities([slug])).get(slug)
  return validCapabilities(configured) ? configured : modelCapabilitiesForSlug(slug, type, metadata)
}

export async function resolveProviderImageCapabilities(slug: string, apiKey: string) {
  const catalog = await sub2apiFetch<unknown>('/v1/models', { apiKey, signal: AbortSignal.timeout(15_000) })
  const model = normalizeModels(catalog).find((candidate) => candidate.slug === slug && candidate.type === 'image')
  return resolveModelCapabilities(slug, 'image', model)
}

/** Pass the upstream /models entry as metadata when that model publishes constraints. */
export async function resolveVideoModelCapabilities(slug: string, metadata?: unknown) {
  const configured = parseVideoCapabilityOverrides(process.env[VIDEO_CAPABILITIES_ENV]).get(slug.trim().toLowerCase())
  if (configured) return resolveVideoCapabilities(slug, { configured })
  const verified = (await verifiedCapabilities([slug])).get(slug)
  return resolveVideoCapabilities(slug, {
    verified: verified === undefined ? undefined : videoCapabilitiesMetadata({ capabilities: verified }) ?? videoCapabilitiesMetadata(verified) ?? verified,
    metadata: videoCapabilitiesMetadata(metadata),
  })
}

export async function applyVerifiedCapabilities(models: Model[]) {
  const overrides = parseVideoCapabilityOverrides(process.env[VIDEO_CAPABILITIES_ENV])
  let configured = new Map<string, unknown>()
  try { configured = await verifiedCapabilities(models.map((model) => model.slug)) } catch (error) {
    console.error('[creative-core] model capability lookup failed', { message: error instanceof Error ? error.message : String(error) })
  }
  return models.map((model) => {
    const verified = configured.get(model.slug)
    if (model.type === 'video') {
      if (verified === undefined && !overrides.has(model.slug.toLowerCase())) return model
      const video = resolveVideoCapabilities(model.slug, {
        configured: overrides.get(model.slug.toLowerCase()),
        verified: verified === undefined ? undefined : videoCapabilitiesMetadata({ capabilities: verified }) ?? videoCapabilitiesMetadata(verified) ?? verified,
        metadata: model.video_capabilities?.source === 'metadata' || model.video_capabilities?.source === 'unknown' ? model.video_capabilities : undefined,
      })
      return { ...model, video_capabilities: video, form_config: videoFormConfig(video) }
    }
    if (!validCapabilities(verified)) return model
    const fields = model.form_config?.fields as Array<Record<string, unknown>> | undefined
    return { ...model, capabilities: verified, form_config: fields ? { ...model.form_config, fields: fields.map((field) => {
      if (field.type !== 'quality') return field
      return { ...field, options: verified.qualities, default: verified.qualities.includes(String(field.default)) ? field.default : verified.qualities.at(-1) }
    }) } : model.form_config }
  })
}
