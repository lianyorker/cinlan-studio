import { NextResponse } from 'next/server'
import { requireGenerationSession } from '@/lib/server/generation'
import { safeIdempotencyKey, Sub2ApiError } from '@/lib/server/sub2api'
import { CreativeCoreError } from '@/lib/server/creative/errors'
import { creativeErrorResponse } from '@/lib/server/creative/http'
import { withStudioCredential } from '@/lib/server/creative/provider-credentials'
import { creativeCoreConfigured } from '@/lib/server/creative/config'
import { creativeTaskContract } from '@/lib/server/creative/contracts'
import { prepareStudioVideoInput, submitCreativeVideoJob } from '@/lib/server/creative/submission'
import { requestProviderVideo } from '@/lib/server/creative/video-provider'
import { VideoCapabilityError, VideoCapabilityConfigurationError } from '@/lib/video-capabilities'

export async function POST(request: Request) {
  try {
    const session = await requireGenerationSession()
    if (creativeCoreConfigured()) {
      const job = await submitCreativeVideoJob(request, session)
      return NextResponse.json({ ...creativeTaskContract(job), persistent: true, estimated_cost: null })
    }
    const input = await request.json() as Record<string, unknown>
    const { prepared } = await prepareStudioVideoInput(session, input)
    const requestId = safeIdempotencyKey(input.idempotency_key, 'video')
    const result = await withStudioCredential(session, 'video', prepared.model, (credential) => requestProviderVideo({
      ...prepared, apiKey: credential.apiKey, idempotencyKey: requestId,
    }))
    const id = result.id || requestId
    return NextResponse.json({ ...result, id, task_id: id, result_url: result.result_urls[0], persistent: false, estimated_cost: null })
  } catch (error) {
    if (error instanceof VideoCapabilityError || error instanceof VideoCapabilityConfigurationError) return NextResponse.json({ message: error.message, code: error.code }, { status: error.status })
    if (error instanceof Sub2ApiError && /videos api is not supported for this platform/i.test(error.message)) {
      return NextResponse.json({ message: '当前分组不支持该视频模型，请切换模型或分组后重试。', code: 'VIDEO_PLATFORM_UNSUPPORTED' }, { status: 409 })
    }
    if (error instanceof CreativeCoreError || error instanceof Sub2ApiError) return creativeErrorResponse(error)
    return NextResponse.json({ message: error instanceof Error ? error.message : '视频生成失败' }, { status: 502 })
  }
}
