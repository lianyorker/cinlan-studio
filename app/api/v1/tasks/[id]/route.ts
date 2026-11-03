import { NextResponse } from 'next/server'
import { parseImageOutputTaskId } from '@/lib/server/creative/image-output'
import { deliverDirectImageResults } from '@/lib/server/creative/assets'
import { getTask, requireGenerationSession } from '@/lib/server/generation'
import { Sub2ApiError } from '@/lib/server/sub2api'
import { creativeCoreConfigured } from '@/lib/server/creative/config'
import { creativeTaskContract } from '@/lib/server/creative/contracts'
import { CreativeCoreError } from '@/lib/server/creative/errors'
import { creativeErrorResponse } from '@/lib/server/creative/http'
import { creativeOwnerIdentity } from '@/lib/server/creative/identity'
import { creativeJobDto, findJobForOwner } from '@/lib/server/creative/repository'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    const session = await requireGenerationSession()
    const url = new URL(request.url)
    const requestedType = url.searchParams.get('type')
    const models = url.searchParams.getAll('model')
    if (models.length > 1) throw new CreativeCoreError(400, 'INVALID_MODEL', 'Specify only one model')
    const model = models[0]
    if (model !== undefined && (model.length > 256 || !model.trim() || /[\u0000-\u001f\u007f]/.test(model))) {
      throw new CreativeCoreError(400, 'INVALID_MODEL', 'Model must be a non-empty string of at most 256 characters')
    }
    const type = requestedType === 'image' || requestedType === 'video' ? requestedType : undefined
    if (creativeCoreConfigured()) {
      const job = await findJobForOwner(creativeOwnerIdentity(session).id, id)
      if (job) {
        if (type && type !== (job.mode === 'VIDEO' ? 'video' : 'image')) throw new CreativeCoreError(404, 'CREATIVE_JOB_NOT_FOUND', 'Creative job was not found')
        return NextResponse.json(creativeTaskContract(await creativeJobDto(job)))
      }
    }
    if (id.startsWith('job_')) throw new CreativeCoreError(404, 'CREATIVE_JOB_NOT_FOUND', 'Creative job was not found')
    const outputTask = parseImageOutputTaskId(id)
    if (outputTask.dimensions && type === 'video') throw new CreativeCoreError(400, 'INVALID_IMAGE_OUTPUT_TASK', 'Image output task cannot be queried as video')
    const task = await getTask(outputTask.providerId, session, undefined, outputTask.dimensions ? 'image' : type, model)
    if (!outputTask.dimensions) return NextResponse.json(task)
    const outputs = task.result_urls?.length ? await deliverDirectImageResults(task.result_urls, outputTask.dimensions) : {}
    return NextResponse.json({ ...task, ...outputs, id, task_id: id, poll_url: `/api/v1/tasks/${encodeURIComponent(id)}?type=image${model ? '&model=' + encodeURIComponent(model) : ''}` })
  } catch (error) {
    if (error instanceof CreativeCoreError || error instanceof Sub2ApiError) return creativeErrorResponse(error)
    return NextResponse.json({ message: error instanceof Error ? error.message : '任务查询失败' }, { status: 502 })
  }
}
