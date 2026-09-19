import { validateVideoGenerationInput, VideoCapabilityError, type VideoModelCapabilities } from '@/lib/video-capabilities'
import { CreativeCoreError } from './errors'

type ReferenceAsset = { id: string; role: string; mime_type: string }

export function validateStoredVideoInput(parameters: Record<string, unknown>, assets: ReferenceAsset[]) {
  const references = assets.filter((asset) => asset.role === 'input')
  const images = references.filter((asset) => asset.mime_type.startsWith('image/'))
  const videos = references.filter((asset) => asset.mime_type.startsWith('video/'))
  if (!Number.isInteger(parameters.reference_image_count) || typeof parameters.has_reference_video !== 'boolean'
    || images.length !== parameters.reference_image_count || videos.length !== (parameters.has_reference_video ? 1 : 0)
    || images.length + videos.length !== references.length) {
    throw new CreativeCoreError(409, 'CREATIVE_REFERENCE_MISSING', 'A video reference is missing or was deleted; restore the reference and submit a new task')
  }
  const snapshot = parameters.video_capabilities as VideoModelCapabilities | undefined
  if (!snapshot || !Array.isArray(snapshot.durations) || !Array.isArray(snapshot.aspect_ratios) || !Array.isArray(snapshot.required_inputs)) {
    throw new CreativeCoreError(409, 'VIDEO_CAPABILITY_SNAPSHOT_MISSING', 'The saved video model capabilities are missing')
  }
  try {
    return validateVideoGenerationInput({
      duration: parameters.duration, aspect_ratio: parameters.aspect_ratio,
      imageUrls: images.map((asset) => '/api/v1/creative/assets/' + asset.id),
      ...(videos.length ? { videoUrl: '/api/v1/creative/assets/' + videos[0].id } : {}),
    }, snapshot)
  } catch (error) {
    if (error instanceof VideoCapabilityError) throw new CreativeCoreError(error.status, error.code, error.message)
    throw error
  }
}
