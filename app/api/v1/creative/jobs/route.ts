import { NextResponse } from 'next/server'
import { creativeCoreConfigured } from '@/lib/server/creative/config'
import { creativeOwnerContext } from '@/lib/server/creative/context'
import { CreativeCoreError } from '@/lib/server/creative/errors'
import { creativeErrorResponse } from '@/lib/server/creative/http'
import { creativeJobDto, listCreativeJobs } from '@/lib/server/creative/repository'
import { submitCreativeImageJob, submitCreativeVideoJob } from '@/lib/server/creative/submission'
import { creativeListQuery } from '@/lib/server/creative/list-query'

export async function POST(request: Request) {
  try {
    if (!creativeCoreConfigured()) throw new CreativeCoreError(503, 'CREATIVE_CORE_DISABLED', 'Creative Core database is not configured')
    const input = request.headers.get('content-type')?.includes('application/json') ? await request.clone().json().catch(() => null) : null
    return NextResponse.json(input?.type === 'video' || input?.mode === 'VIDEO' ? await submitCreativeVideoJob(request) : await submitCreativeImageJob(request))
  } catch (error) {
    return creativeErrorResponse(error)
  }
}

export async function GET(request: Request) {
  try {
    if (!creativeCoreConfigured()) return NextResponse.json({ jobs: [], pagination: { page: 1, pageSize: 24, totalCount: 0, totalPages: 0, hasMore: false } })
    const { owner } = await creativeOwnerContext()
    const url = new URL(request.url)
    const query = creativeListQuery(url)
    const { page, pageSize } = query
    const result = await listCreativeJobs(owner.id, query)
    const jobs = await Promise.all(result.rows.map(creativeJobDto))
    return NextResponse.json({ jobs, pagination: { page, pageSize, totalCount: result.total, workCount: result.workCount, totalPages: Math.ceil(result.total / pageSize), hasMore: page * pageSize < result.total } })
  } catch (error) {
    return creativeErrorResponse(error)
  }
}
