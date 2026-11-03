import { NextResponse } from 'next/server'
import { imageSizeIntentFromPrompt } from '@/lib/image-aspect-ratio'
import { IMAGE_PROMPT_MAX_LENGTH } from '@/lib/prompt-limits'
import { requireGenerationSession, canonicalBody, mediaTaskDetails, providerTaskId, resultError, resultUrls } from '@/lib/server/generation'
import { safeIdempotencyKey, Sub2ApiError } from '@/lib/server/sub2api'
import { creativeCoreConfigured } from '@/lib/server/creative/config'
import { creativeTaskContract } from '@/lib/server/creative/contracts'
import { creativeErrorResponse } from '@/lib/server/creative/http'
import { submitCreativeImageJob } from '@/lib/server/creative/submission'
import { normalizeGptImageSize, requestProviderImage } from '@/lib/server/creative/provider'
import { imageOutputTaskId, requestedImageOutput } from '@/lib/server/creative/image-output'
import { deliverDirectImageResults } from '@/lib/server/creative/assets'
import { CreativeCoreError } from '@/lib/server/creative/errors'
import { withStudioCredential } from '@/lib/server/creative/provider-credentials'

const MAX_REFERENCE_IMAGE_BYTES = 20 * 1024 * 1024
interface ReferenceImage {
  bytes: Uint8Array
  mime: string
  filename: string
}

function referenceImage(input: unknown) {
  const match = /^data:(image\/(?:png|jpe?g|webp));base64,([a-z0-9+/=]+)$/i.exec(String(input ?? ''))
  if (!match) throw new Sub2ApiError(400, '参考图格式无效，请重新粘贴或上传 PNG、JPEG、WebP 图片', 'INVALID_REFERENCE_IMAGE')
  const bytes = Uint8Array.from(Buffer.from(match[2], 'base64'))
  if (!bytes.length || bytes.length > MAX_REFERENCE_IMAGE_BYTES) {
    throw new Sub2ApiError(400, '参考图大小必须在 20 MB 以内', 'INVALID_REFERENCE_IMAGE_SIZE')
  }
  const mime = match[1].toLowerCase().replace('image/jpg', 'image/jpeg')
  const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length)
  return { bytes, mime, filename: `reference.${extension}` }
}

async function fileReferenceImage(file: File): Promise<ReferenceImage> {
  if (!file.type.startsWith('image/')) throw new Sub2ApiError(400, '参考图必须是图片文件', 'INVALID_REFERENCE_IMAGE')
  if (file.size <= 0 || file.size > MAX_REFERENCE_IMAGE_BYTES) throw new Sub2ApiError(400, '参考图大小必须在 20 MB 以内', 'INVALID_REFERENCE_IMAGE_SIZE')
  const mime = file.type.toLowerCase().replace('image/jpg', 'image/jpeg')
  return { bytes: new Uint8Array(await file.arrayBuffer()), mime, filename: file.name || 'reference.png' }
}

async function parseInput(request: Request): Promise<{ input: Record<string, unknown>; references: ReferenceImage[] }> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    const input = await request.json() as Record<string, unknown>
    const raw = Array.isArray(input.imageUrls) ? input.imageUrls : input.imageUrl ? [input.imageUrl] : []
    return { input, references: raw.filter(Boolean).map(referenceImage) }
  }
  const form = await request.formData()
  const input: Record<string, unknown> = {}
  for (const [key, value] of form.entries()) {
    if (key === 'image' || key === 'image[]' || value instanceof File) continue
    input[key] = value
  }
  const files = [...form.getAll('image'), ...form.getAll('image[]')].filter((value): value is File => value instanceof File)
  return { input, references: await Promise.all(files.map(fileReferenceImage)) }
}

export async function POST(request: Request) {
  if (creativeCoreConfigured()) {
    try {
      return NextResponse.json(creativeTaskContract(await submitCreativeImageJob(request)))
    } catch (error) {
      return creativeErrorResponse(error)
    }
  }
  try {
    const session = await requireGenerationSession()
    const parsed = await parseInput(request)
    const input = parsed.input
    const references = parsed.references
    const body = canonicalBody(input)
    const count = Math.min(4, Math.max(1, Number(input.count ?? input.n ?? 1)))
    if (count > 1) body.n = count
    else delete body.n
    const model = String(input.model ?? '')
    const prompt = String(input.prompt ?? '')
    body.model = model
    body.prompt = prompt
    delete body.imageUrl
    delete body.imageUrls
    delete body.image
    if (input.quality !== undefined) body.quality = input.quality
    if (input.size !== undefined) body.size = input.size
    const promptSize = imageSizeIntentFromPrompt(prompt)
    const requestedSize = requestedImageOutput({ size: input.size }, prompt)
    body.requested_width = requestedSize?.width
    body.requested_height = requestedSize?.height
    const aspectRatio = String(input.aspect_ratio ?? input.aspectRatio ?? (/^gpt-image-/i.test(model) ? promptSize?.aspectRatio : '') ?? '')
    const resolution = String(input.resolution ?? '')
    if (/^gpt-image-/i.test(model)) {
      body.size = normalizeGptImageSize(body.size, aspectRatio, resolution || '1K', requestedSize)
      const outputFormat = String(body.output_format || '').toLowerCase()
      const background = String(body.background || '').toLowerCase()
      if (!outputFormat && background === 'transparent') body.output_format = 'png'
      delete body.aspect_ratio
    } else if (aspectRatio) {
      body.aspect_ratio = aspectRatio
    }
    delete body.aspectRatio
    if (!model || !prompt.trim()) return NextResponse.json({ message: '模型和 Prompt 不能为空' }, { status: 400 })
    if (prompt.trim().length > IMAGE_PROMPT_MAX_LENGTH) return NextResponse.json({ message: `提示词不能超过 ${IMAGE_PROMPT_MAX_LENGTH} 个字符`, code: 'CREATIVE_REQUEST_TOO_LARGE' }, { status: 400 })
    const requestId = safeIdempotencyKey(input.idempotency_key, 'image')
    const result = await withStudioCredential(session, 'image', model, (credential) => requestProviderImage({
      apiKey: credential.apiKey, model, prompt, count, parameters: body,
      references: references.map((reference) => ({ ...reference, role: 'input' as const })),
      idempotencyKey: requestId, signal: request.signal,
    }))

    const id = providerTaskId(result)
    const urls = resultUrls(result)
    if (urls.length) {
      const resultId = id || requestId
      return NextResponse.json({ ...mediaTaskDetails(result, resultId, 'image'), status: 'COMPLETED', ...await deliverDirectImageResults(urls, requestedSize), estimated_cost: null })
    }
    if (id) {
      const taskId = imageOutputTaskId(id, requestedSize)
      return NextResponse.json({ ...mediaTaskDetails(result, taskId, 'image'), poll_url: `/api/v1/tasks/${encodeURIComponent(taskId)}?type=image&model=${encodeURIComponent(model)}`, status: 'IN_PROGRESS', estimated_cost: null })
    }
    const upstreamError = resultError(result)
    if (upstreamError) throw new Error(upstreamError)
    throw new Error('Sub2API 未返回图片任务 ID 或图片结果')
  } catch (error) {
    if (error instanceof Sub2ApiError || error instanceof CreativeCoreError) return creativeErrorResponse(error)
    return NextResponse.json({ message: error instanceof Error ? error.message : '图片生成失败' }, { status: 502 })
  }
}
