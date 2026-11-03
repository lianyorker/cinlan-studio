import sharp from 'sharp'
import { imageSizeIntentFromPrompt } from '@/lib/image-aspect-ratio'
import { CreativeCoreError } from './errors'

export interface ImageOutputDimensions { width: number; height: number }
export const MAX_IMAGE_OUTPUT_PIXELS = 33_554_432
export const MAX_IMAGE_OUTPUT_EDGE = 16_384
export const MAX_IMAGE_OUTPUT_BYTES = 20 * 1024 * 1024

/** Delivery limits are independent of the provider's native canvas catalogue. */
export function validateImageOutputDimensions(width: unknown, height: unknown): ImageOutputDimensions {
  const dimensions = { width: Number(width), height: Number(height) }
  if (!Number.isSafeInteger(dimensions.width) || !Number.isSafeInteger(dimensions.height)
    || dimensions.width < 64 || dimensions.height < 64
    || dimensions.width > MAX_IMAGE_OUTPUT_EDGE || dimensions.height > MAX_IMAGE_OUTPUT_EDGE
    || dimensions.width * dimensions.height > MAX_IMAGE_OUTPUT_PIXELS) {
    throw new CreativeCoreError(400, 'INVALID_IMAGE_OUTPUT_SIZE', 'Requested image dimensions must be integers from 64 to 16384 pixels per edge, with at most 33554432 total pixels')
  }
  return dimensions
}

/** Explicit size wins over prompt dimensions; named ratios never imply exact pixels. */
export function requestedImageOutput(input: Record<string, unknown>, prompt = ''): ImageOutputDimensions | undefined {
  if (input.requested_width !== undefined || input.requested_height !== undefined) {
    return validateImageOutputDimensions(input.requested_width, input.requested_height)
  }
  const size = String(input.size ?? '').trim()
  if (size && size.toLowerCase() !== 'auto') {
    const match = /^(\d{1,6})\s*[xX×*＊]\s*(\d{1,6})$/.exec(size)
    if (!match) throw new CreativeCoreError(400, 'INVALID_IMAGE_OUTPUT_SIZE', 'Image size must be width x height or auto')
    return validateImageOutputDimensions(match[1], match[2])
  }
  const intent = imageSizeIntentFromPrompt(prompt)
  return intent?.source === 'dimensions' ? validateImageOutputDimensions(intent.width, intent.height) : undefined
}

export interface ImageOutputAdjustment {
  requested_width: number
  requested_height: number
  source_width: number
  source_height: number
  resized: boolean
  cropped: boolean
  upscaled: boolean
  fit: 'cover'
  position: 'centre'
}

/**
 * Auto-orient, scale proportionally, then center-crop to the requested canvas.
 * Never stretch or add bars. Upscaling cannot restore native detail, and cropping
 * can remove edge content: the provider prompt must compose for this crop first.
 * PNG alpha is retained; JPEG/WebP stay in their original format.
 */
export async function renderImageOutput(bytes: Uint8Array, mime: string, requested?: ImageOutputDimensions) {
  if (!bytes.length || bytes.length > MAX_IMAGE_OUTPUT_BYTES) throw new CreativeCoreError(502, 'PROVIDER_RESULT_TOO_LARGE', 'Image result must be between 1 byte and 20 MB')
  if (!requested) return { bytes, mime, adjustment: undefined }
  validateImageOutputDimensions(requested.width, requested.height)
  try {
    const image = sharp(bytes, { failOn: 'error', limitInputPixels: MAX_IMAGE_OUTPUT_PIXELS })
    const metadata = await image.metadata()
    if (!metadata.width || !metadata.height || !['png', 'jpeg', 'webp'].includes(metadata.format || '')) throw new Error('Unsupported image')
    const rotated = [5, 6, 7, 8].includes(metadata.orientation || 0)
    const sourceWidth = rotated ? metadata.height : metadata.width
    const sourceHeight = rotated ? metadata.width : metadata.height
    const adjustment: ImageOutputAdjustment = {
      requested_width: requested.width, requested_height: requested.height,
      source_width: sourceWidth, source_height: sourceHeight,
      resized: sourceWidth !== requested.width || sourceHeight !== requested.height,
      cropped: sourceWidth * requested.height !== sourceHeight * requested.width,
      upscaled: requested.width > sourceWidth || requested.height > sourceHeight,
      fit: 'cover', position: 'centre',
    }
    const actualMime = 'image/' + metadata.format
    if (!adjustment.resized && (!metadata.orientation || metadata.orientation === 1)) return { bytes, mime: actualMime, adjustment }
    const pipeline = image.rotate().resize({ ...requested, fit: 'cover', position: 'centre' })
    const output = metadata.format === 'jpeg' ? pipeline.jpeg({ quality: 95 })
      : metadata.format === 'webp' ? pipeline.webp({ quality: 95 }) : pipeline.png()
    const rendered = await output.toBuffer()
    if (rendered.length > MAX_IMAGE_OUTPUT_BYTES) throw new CreativeCoreError(502, 'PROVIDER_RESULT_TOO_LARGE', 'Sized image result exceeded 20 MB')
    return { bytes: rendered, mime: actualMime, adjustment }
  } catch (error) {
    if (error instanceof CreativeCoreError) throw error
    throw new CreativeCoreError(502, 'INVALID_PROVIDER_IMAGE', 'Image provider returned an unsupported or corrupt image')
  }
}

export function imageOutputComposition(prompt: string, requested: ImageOutputDimensions | undefined, canvas: unknown) {
  if (!requested) return prompt
  const native = /^(\d+)x(\d+)$/.exec(String(canvas ?? ''))
  const ratio = requested.width / requested.height
  const canvasRatio = native ? Number(native[1]) / Number(native[2]) : ratio
  const retainedWidth = Math.min(1, ratio / canvasRatio)
  const retainedHeight = Math.min(1, canvasRatio / ratio)
  const crop = retainedWidth < 1 || retainedHeight < 1
    ? 'The final image will be center-cropped: keep all text, logos, faces, and essential subjects inside the central '
      + (retainedWidth * 100).toFixed(1) + '% of canvas width and ' + (retainedHeight * 100).toFixed(1)
      + '% of canvas height. Extend only nonessential background outside this safe area.'
    : 'Keep all essential content within the finished canvas.'
  return prompt + '\n\nFinal delivery canvas: ' + requested.width + 'x' + requested.height + ' pixels. Compose a coherent '
    + (ratio > 1 ? 'landscape' : ratio < 1 ? 'portrait' : 'square') + ' image for this aspect ratio. '
    + crop + ' Do not draw crop guides, borders, padding, or dimension labels.'
}

const TASK_PREFIX = 'image-output-v1.'
/** Stateless delivery metadata only; provider authentication/ownership stays in getTask. */
export function imageOutputTaskId(id: string, dimensions: ImageOutputDimensions | undefined) {
  if (!dimensions) return id
  validateImageOutputDimensions(dimensions.width, dimensions.height)
  if (!id || id.length > 512 || /[\u0000-\u001f\u007f]/.test(id)) throw new CreativeCoreError(502, 'INVALID_PROVIDER_TASK_ID', 'Provider task ID is invalid')
  const wrapped = TASK_PREFIX + Buffer.from(JSON.stringify([id, dimensions.width, dimensions.height])).toString('base64url')
  if (wrapped.length > 1024) throw new CreativeCoreError(502, 'INVALID_PROVIDER_TASK_ID', 'Provider task ID is too long')
  return wrapped
}

export function parseImageOutputTaskId(id: string): { providerId: string; dimensions?: ImageOutputDimensions } {
  if (!id.startsWith('image-output-')) return { providerId: id }
  try {
    if (!id.startsWith(TASK_PREFIX) || id.length > 1024) throw new Error('Invalid version or length')
    const encoded = id.slice(TASK_PREFIX.length)
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Invalid encoding')
    const value: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (!Array.isArray(value) || value.length !== 3 || typeof value[0] !== 'string'
      || typeof value[1] !== 'number' || typeof value[2] !== 'number') throw new Error('Invalid payload')
    const dimensions = validateImageOutputDimensions(value[1], value[2])
    if (imageOutputTaskId(value[0], dimensions) !== id) throw new Error('Invalid task ID')
    return { providerId: value[0], dimensions }
  } catch {
    throw new CreativeCoreError(400, 'INVALID_IMAGE_OUTPUT_TASK', 'Invalid image output task ID')
  }
}
