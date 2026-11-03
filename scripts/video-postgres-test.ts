import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Pool } from 'pg'
import type { StudioSession } from '../lib/server/session'

async function main() {
  const testUrl = process.env.CINLAN_TEST_DATABASE_URL
  if (!testUrl) throw new Error('CINLAN_TEST_DATABASE_URL must point to a dedicated local test database')
  const connection = new URL(testUrl)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname) || !connection.pathname.includes('test')) throw new Error('Video integration tests require a dedicated localhost test database')
  const schema = 'video_test_' + randomUUID().replace(/-/g, '')
  const assetRoot = await mkdtemp(join(tmpdir(), 'cinlan-video-assets-'))
  const admin = new Pool({ connectionString: testUrl, max: 2 })
  connection.searchParams.set('options', '-c search_path=' + schema)
  Object.assign(process.env, {
    DATABASE_URL: connection.toString(), CREATIVE_ASSET_STORAGE_DIR: assetRoot,
    CINLAN_SESSION_SECRET: 'video-postgres-integration-only', NODE_ENV: 'production',
    CREATIVE_IN_PROCESS_WORKER: 'false', CREATIVE_WORKER_CONCURRENCY: '1',
    SUB2API_STUDIO_VIDEO_GROUP_ID: '7', SUB2API_STUDIO_IMAGE_GROUP_ID: '7',
    CINLAN_ALLOW_API_KEY_LOGIN: 'true', SUB2API_STUDIO_MODEL_GROUP_MAP: '{}',
    SUB2API_STUDIO_VIDEO_CAPABILITIES_MAP: '{}',
  })
  Object.assign(globalThis, { AsyncLocalStorage })
  const videoBytes = (tag: string) => Buffer.concat([Buffer.from('000000186674797069736f6d0000020069736f6d6d703432', 'hex'), Buffer.from(tag)])
  const videoData = (tag: string) => 'data:video/mp4;base64,' + videoBytes(tag).toString('base64')
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const videoCaps = { durations: [4, 8], aspect_ratios: ['16:9', '9:16'], image_input: true, video_input: true, max_reference_images: 1, required_inputs: [] }
  const tasks = new Map<string, { polls: number; fail: boolean }>()
  const requests: Array<{ body: Record<string, unknown>; key: string; authorization?: string }> = []
  const directoryKeys: string[] = []
  let failNext = true
  let db: typeof import('../lib/server/creative/db') | undefined
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    const json = (value: unknown, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
    if (url.pathname === '/api/v1/groups/available') return json({ data: [{ id: 7, name: 'Video Test', status: 'active' }] })
    if (url.pathname === '/api/v1/keys' && request.method === 'POST') return json({ id: 100, key: 'sk-video-managed-test-only', name: body.name, status: 'active', group_id: 7 })
    if (url.pathname === '/v1/models') {
      directoryKeys.push(request.headers.authorization || '')
      return json({ data: ['mock-video-metadata', 'mock-video-other', 'mock-video-required-image', 'mock-video-required-video'].map((id) => ({ id, type: 'video', video_capabilities: { ...videoCaps, required_inputs: id.endsWith('required-image') ? ['image'] : id.endsWith('required-video') ? ['video'] : [] } })) })
    }
    if (url.pathname === '/v1/videos/generations' && request.method === 'POST') {
      const key = String(request.headers['idempotency-key'] || '')
      const prior = requests.findIndex((item) => item.key === key)
      if (prior >= 0) return json({ id: 'provider-video-' + (prior + 1), status: 'queued' })
      requests.push({ body, key, authorization: request.headers.authorization })
      const id = 'provider-video-' + requests.length
      if (body.prompt === 'sync') return json({ id, status: 'completed', data: { thumbnail_url: png, video_url: videoData(id) } })
      const fail = body.prompt === 'fail once' && failNext
      if (fail) failNext = false
      tasks.set(id, { polls: 0, fail })
      return json({ id, data: { status: 'queued', thumbnail_url: png, input: { image_url: png } } })
    }
    if (url.pathname.startsWith('/v1/videos/')) {
      const id = decodeURIComponent(url.pathname.split('/').pop() || '')
      const task = tasks.get(id)
      if (!task) return json({ message: 'Task not found' }, 404)
      task.polls += 1
      if (task.fail) return json({ id, status: 'failed', error: { message: 'Intentional failed video' } })
      if (task.polls === 1) return json({ id, status: 'processing', data: { poster_url: png } })
      return json({ id, status: 'completed', data: { video: { url: videoData(id) }, thumbnail_url: png } })
    }
    return json({ message: 'Unknown mock route: ' + url.pathname }, 404)
  })
  try {
    await admin.query('CREATE SCHEMA ' + schema)
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    process.env.SUB2API_BASE_URL = 'http://127.0.0.1:' + address.port
    db = await import('../lib/server/creative/db')
    for (const name of (await readdir(resolve('db/migrations'))).filter((name) => /^\d+.*\.sql$/i.test(name)).sort()) {
      await db.creativePool().query(await readFile(resolve('db/migrations', name), 'utf8'))
    }
    const repository = await import('../lib/server/creative/repository')
    const assets = await import('../lib/server/creative/assets')
    const identity = await import('../lib/server/creative/identity')
    const { NextRequest } = await import('next/server')
    const { createRequestStoreForAPI } = require('next/dist/server/async-storage/request-store') as typeof import('next/dist/server/async-storage/request-store')
    const { workUnitAsyncStorage } = require('next/dist/server/app-render/work-unit-async-storage.external') as typeof import('next/dist/server/app-render/work-unit-async-storage.external')
    const { workAsyncStorage } = require('next/dist/server/app-render/work-async-storage.external') as typeof import('next/dist/server/app-render/work-async-storage.external')
    const sessions = await import('../lib/server/session')
    const videoRoute = await import('../app/api/v1/generate/video/route')
    const jobRoute = await import('../app/api/v1/creative/jobs/[id]/route')
    const jobsRoute = await import('../app/api/v1/creative/jobs/route')
    const historyRoute = await import('../app/api/v1/generations/route')
    const taskRoute = await import('../app/api/v1/tasks/[id]/route')
    const assetRoute = await import('../app/api/v1/creative/assets/[id]/route')
    const session: StudioSession = { authMode: 'login', accessToken: 'video-test-access-only', accessExpiresAt: Date.now() + 3600_000, user: { id: 'video-owner' } }
    const stranger: StudioSession = { authMode: 'login', accessToken: 'other-test-access-only', accessExpiresAt: Date.now() + 3600_000, user: { id: 'other-owner' } }
    async function scoped<T>(who: StudioSession, request: InstanceType<typeof NextRequest>, run: () => Promise<T>) {
      const store = createRequestStoreForAPI(request, new URL(request.url), { tags: [], expirationsByCacheKind: new Map() }, undefined, undefined)
      const work = { isStaticGeneration: false, route: new URL(request.url).pathname } as Parameters<typeof workAsyncStorage.run>[0]
      return workAsyncStorage.run(work, () => workUnitAsyncStorage.run(store, async () => { await sessions.setStudioSession(who); return run() }))
    }
    async function submit(prompt: string, extra: Record<string, unknown> = {}) {
      const input = { model: 'mock-video-metadata', prompt, duration: 4, aspectRatio: '16:9', ...extra }
      const request = new NextRequest('http://studio.test/api/v1/generate/video', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
      const response = await scoped(session, request, () => videoRoute.POST(request))
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      assert.equal(body.type, 'video')
      return body as { id: string; persistent: boolean; status: string }
    }
    const owner = identity.creativeOwnerIdentity(session).id
    async function runWorker(id: string) {
      await db!.creativeQuery("UPDATE creative_jobs SET next_run_at = now() - interval '1 second', lease_expires_at = CASE WHEN lease_expires_at IS NULL THEN NULL ELSE now() - interval '1 second' END WHERE id = $1", [id])
      await new Promise<void>((resolveExit, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/creative-worker.ts', '--once'], { cwd: process.cwd(), env: process.env, stdio: 'inherit' })
        const timeout = setTimeout(() => { child.kill(); reject(new Error('Isolated worker timed out')) }, 30_000)
        child.once('error', (error) => { clearTimeout(timeout); reject(error) })
        child.once('exit', (code) => { clearTimeout(timeout); code === 0 ? resolveExit() : reject(new Error('Isolated worker failed: ' + code)) })
      })
    }
    const submitted = await submit('asynchronous', { idempotency_key: 'video-idempotency', size: 'untrusted', parameters: { duration: 99 }, capabilities: { durations: [99] } })
    assert.equal(submitted.persistent, true)
    assert.ok(submitted.id.startsWith('job_'))
    assert.equal((await submit('asynchronous', { idempotency_key: 'video-idempotency' })).id, submitted.id)
    let stored = await repository.getJobForOwner(owner, submitted.id)
    assert.equal((stored.parameters.video_capabilities as { source: string }).source, 'metadata')
    assert.ok(stored.parameters.provider_credential_id, 'Video job did not snapshot its managed credential')
    assert.equal(requests.length, 0, 'Submission bypassed the durable worker')
    await runWorker(submitted.id)
    stored = await repository.getJobForOwner(owner, submitted.id)
    assert.equal(stored.status, 'RUNNING')
    assert.ok(stored.provider_task_id)
    assert.equal(requests[0].body.duration, 4)
    assert.equal(requests[0].body.aspect_ratio, '16:9')
    assert.equal(requests[0].body.size, undefined)
    assert.equal(requests[0].body.parameters, undefined)
    assert.ok(directoryKeys.includes(requests[0].authorization || ''), 'Catalog validation used a different credential than provider submission')
    await runWorker(submitted.id)
    assert.equal((await repository.getJobForOwner(owner, submitted.id)).status, 'RUNNING')
    await runWorker(submitted.id)
    stored = await repository.getJobForOwner(owner, submitted.id)
    assert.equal(stored.status, 'COMPLETED')
    assert.equal(requests.length, 1, 'Restarted workers submitted the same asynchronous video twice')
    const output = (await repository.jobAssets(submitted.id, 'output'))[0]
    assert.equal(output.mime_type, 'video/mp4')
    assert.equal(output.external_url, null)
    assert.deepEqual(Buffer.from(await assets.creativeAssetBytes(output)), videoBytes(stored.provider_task_id!))
    const dto = await repository.creativeJobDto(stored)
    assert.equal(dto.type, 'video')
    assert.match(dto.result_url!, /^\/api\/v1\/creative\/assets\//)
    const taskRequest = new NextRequest('http://studio.test/api/v1/tasks/' + submitted.id + '?type=video')
    const taskResponse = await scoped(session, taskRequest, () => taskRoute.GET(taskRequest, { params: Promise.resolve({ id: submitted.id }) }))
    assert.equal(taskResponse.status, 200)
    const taskBody = await taskResponse.json()
    assert.equal(taskBody.status, 'COMPLETED')
    assert.equal(taskBody.type, 'video')
    assert.equal(taskBody.result_url, dto.result_url)
    const request = new NextRequest('http://studio.test' + dto.result_url, { headers: { Range: 'bytes=4-11' } })
    const ranged = await scoped(session, request, () => assetRoute.GET(request, { params: Promise.resolve({ id: output.id }) }))
    assert.equal(ranged.status, 206)
    assert.equal(ranged.headers.get('content-range'), 'bytes 4-11/' + output.byte_size)
    assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), videoBytes(stored.provider_task_id!).subarray(4, 12))
    const badRangeRequest = new NextRequest('http://studio.test' + dto.result_url, { headers: { Range: 'bytes=99999-' } })
    assert.equal((await scoped(session, badRangeRequest, () => assetRoute.GET(badRangeRequest, { params: Promise.resolve({ id: output.id }) }))).status, 416)
    assert.deepEqual(assets.creativeAssetByteRange('bytes=-4', 100), { start: 96, end: 99 })
    for (const [route, path, id] of [[jobRoute, '/api/v1/creative/jobs/', submitted.id], [taskRoute, '/api/v1/tasks/', submitted.id], [assetRoute, '/api/v1/creative/assets/', output.id]] as const) {
      const deniedRequest = new NextRequest('http://studio.test' + path + id + '?type=video')
      const denied = await scoped(stranger, deniedRequest, () => route.GET(deniedRequest, { params: Promise.resolve({ id }) }))
      assert.equal(denied.status, 404, 'Cross-owner resource was exposed: ' + path)
    }
    const activeA = await submit('active A')
    const activeB = await submit('active B', { model: 'mock-video-other' })
    const image = await repository.createCreativeJob({ ownerId: owner, mode: 'GENERATE', model: 'mock-image', prompt: 'legacy image', parameters: { count: 1 }, idempotencyKey: 'legacy-image', inputAssetIds: [] })
    await repository.requestCreativeCancellation(owner, image.id)
    const listRequest = new NextRequest('http://studio.test/api/v1/creative/jobs?type=video&model=mock-video-metadata&active=1&pageSize=1')
    const list = await (await scoped(session, listRequest, () => jobsRoute.GET(listRequest))).json()
    assert.equal(list.pagination.totalCount, 1)
    assert.equal(list.jobs[0].id, activeA.id)
    const paged = await repository.listCreativeJobs(owner, { type: 'video', pageSize: 1, page: 2 })
    assert.equal(paged.total, 3)
    assert.equal(paged.rows.length, 1)
    assert.equal(paged.workCount, 1)
    assert.equal((await repository.listCreativeJobs(owner, { type: 'image' })).total, 1)
    const historyRequest = new NextRequest('http://studio.test/api/v1/generations?type=video&model=mock-video-metadata')
    const history = await (await scoped(session, historyRequest, () => historyRoute.GET(historyRequest))).json()
    assert.equal(history.pagination.totalCount, 2)
    assert.equal(history.pagination.workCount, 1)
    assert.ok(history.generations.every((item: { type: string }) => item.type === 'video'))
    async function action(id: string, action: string) {
      const request = new NextRequest('http://studio.test/api/v1/creative/jobs/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })
      const response = await scoped(session, request, () => jobRoute.PATCH(request, { params: Promise.resolve({ id }) }))
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      return body
    }
    assert.equal((await action(activeA.id, 'cancel')).status, 'CANCELLED')
    assert.equal((await action(activeB.id, 'cancel')).status, 'CANCELLED')
    const cancelRunning = await submit('cancel while running')
    await runWorker(cancelRunning.id)
    assert.equal((await repository.getJobForOwner(owner, cancelRunning.id)).status, 'RUNNING')
    assert.equal((await action(cancelRunning.id, 'cancel')).status, 'CANCELLED')
    const beforeCancelledWorker: number = requests.length
    await runWorker(cancelRunning.id)
    assert.equal((await repository.getJobForOwner(owner, cancelRunning.id)).status, 'CANCELLED')
    assert.equal(requests.length, beforeCancelledWorker, 'A cancelled video was re-submitted by the worker')
    const failing = await submit('fail once')
    await runWorker(failing.id)
    await runWorker(failing.id)
    assert.equal((await repository.getJobForOwner(owner, failing.id)).status, 'FAILED')
    const retryResponses = await Promise.all(Array.from({ length: 4 }, () => action(failing.id, 'retry')))
    assert.equal(new Set(retryResponses.map((job) => job.id)).size, 1, 'Concurrent retry endpoints created multiple jobs')
    const retried = retryResponses[0]
    const deniedRetry = new NextRequest('http://studio.test/api/v1/creative/jobs/' + failing.id, { method: 'PATCH', body: JSON.stringify({ action: 'retry' }) })
    assert.equal((await scoped(stranger, deniedRetry, () => jobRoute.PATCH(deniedRetry, { params: Promise.resolve({ id: failing.id }) }))).status, 404)
    const retryHistory = await (await scoped(session, historyRequest, () => historyRoute.GET(historyRequest))).json()
    assert.equal(retryHistory.generations.some((job: { id: string }) => job.id === failing.id), false)
    assert.equal(retryHistory.generations.filter((job: { id: string }) => job.id === retried.id).length, 1)
    assert.equal(retried.mode, 'VIDEO')
    assert.notEqual(retried.id, failing.id)
    assert.equal(retried.parameters.provider_result_urls, undefined)
    await runWorker(retried.id)
    await runWorker(retried.id)
    await runWorker(retried.id)
    assert.equal((await repository.getJobForOwner(owner, retried.id)).status, 'COMPLETED')
    const multi = await submit('sync', { count: 2 })
    await runWorker(multi.id)
    assert.equal((await repository.getJobForOwner(owner, multi.id)).provider_task_id, null)
    await runWorker(multi.id)
    assert.equal((await repository.getJobForOwner(owner, multi.id)).status, 'COMPLETED')
    assert.equal((await repository.jobAssets(multi.id, 'output')).length, 2)
    const partialRetrySource = await submit('sync', { count: 2 })
    await runWorker(partialRetrySource.id)
    const preservedOutput = (await repository.jobAssets(partialRetrySource.id, 'output'))[0]
    await repository.transitionCreativeJob(partialRetrySource.id, { status: 'EXPIRED', completed: true })
    const beforePartialRetry: number = requests.length
    const partialRetry = await action(partialRetrySource.id, 'retry')
    assert.deepEqual(partialRetry.result_urls, ['/api/v1/creative/assets/' + preservedOutput.id])
    await runWorker(partialRetry.id)
    const partialRetryOutputs = await repository.jobAssets(partialRetry.id, 'output')
    assert.equal((await repository.getJobForOwner(owner, partialRetry.id)).status, 'COMPLETED')
    assert.equal(partialRetryOutputs.length, 2)
    assert.equal(partialRetryOutputs[0].id, preservedOutput.id, 'Retry overwrote its completed output')
    assert.equal(requests.length, beforePartialRetry + 1, 'Retry regenerated completed outputs')
    assert.notEqual(requests.at(-1)!.key, requests[beforePartialRetry - 1].key, 'Retry reused an old provider idempotency key')
    assert.equal((await action(partialRetrySource.id, 'retry')).id, partialRetry.id, 'Endpoint replay did not return the completed replacement')
    const snapshot = await submit('snapshot')
    await repository.transitionCreativeJob(snapshot.id, { status: 'VALIDATING', parameters: { provider_result_urls: [videoData('snapshot')], provider_result_offset: 0 } })
    const beforeRecovery: number = requests.length
    await repository.claimCreativeJobs('abandoned-worker', 1)
    await runWorker(snapshot.id)
    assert.equal((await repository.getJobForOwner(owner, snapshot.id)).status, 'COMPLETED')
    assert.equal(requests.length, beforeRecovery, 'Validation lease recovery re-submitted the video')
    const imageAsset = await assets.storeCreativeResult(owner, png, 0, 'reference')
    const withImage = await submit('sync', { imageUrls: ['/api/v1/creative/assets/' + imageAsset.id] })
    await runWorker(withImage.id)
    assert.equal(requests.at(-1)?.body.image_url, png)
    assert.equal((await repository.getJobForOwner(owner, withImage.id)).status, 'COMPLETED')
    const withVideo = await submit('sync', { videoUrl: dto.result_url })
    await runWorker(withVideo.id)
    assert.equal(requests.at(-1)?.body.video_url, videoData(stored.provider_task_id!))
    await assert.rejects(assets.storeCreativeVideoResult(owner, png, 0))
    const deleteRequest = new NextRequest('http://studio.test/api/v1/creative/jobs/' + submitted.id, { method: 'DELETE' })
    assert.equal((await scoped(session, deleteRequest, () => jobRoute.DELETE(deleteRequest, { params: Promise.resolve({ id: submitted.id }) }))).status, 204)
    assert.equal(await repository.findJobForOwner(owner, submitted.id), null)
    const invalidRequest = new NextRequest('http://studio.test/api/v1/generate/video', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'mock-video-metadata', prompt: 'invalid duration', duration: 99, capabilities: { durations: [99] } }) })
    assert.equal((await scoped(session, invalidRequest, () => videoRoute.POST(invalidRequest))).status, 400)
    for (const referenceCase of [
      { kind: 'image', model: 'mock-video-metadata' }, { kind: 'image', model: 'mock-video-required-image' },
      { kind: 'video', model: 'mock-video-metadata' }, { kind: 'video', model: 'mock-video-required-video' },
    ]) {
      const asset = referenceCase.kind === 'image' ? await assets.storeCreativeResult(owner, png, 0, 'reference')
        : await assets.storeCreativeVideoResult(owner, videoData('deleted-' + referenceCase.model), 0, undefined, 'reference')
      const referenceUrl = '/api/v1/creative/assets/' + asset.id
      const queued = await submit('reference integrity', { model: referenceCase.model,
        ...(referenceCase.kind === 'image' ? { imageUrls: [referenceUrl] } : { videoUrl: referenceUrl }),
        reference_image_count: 0, has_reference_video: false,
      })
      const saved = await repository.getJobForOwner(owner, queued.id)
      assert.equal(saved.parameters.reference_image_count, referenceCase.kind === 'image' ? 1 : 0)
      assert.equal(saved.parameters.has_reference_video, referenceCase.kind === 'video')
      await db!.creativeQuery('UPDATE creative_assets SET deleted_at = now() WHERE id = $1', [asset.id])
      const beforeMissingReference: number = requests.length
      await runWorker(queued.id)
      const failed = await repository.getJobForOwner(owner, queued.id)
      assert.equal(failed.status, 'FAILED')
      assert.equal(failed.error_code, 'CREATIVE_REFERENCE_MISSING')
      assert.equal(requests.length, beforeMissingReference, 'A missing reference silently became a text-only provider request')
      const retryRequest = new NextRequest('http://studio.test/api/v1/creative/jobs/' + queued.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'retry' }) })
      const retryResponse = await scoped(session, retryRequest, () => jobRoute.PATCH(retryRequest, { params: Promise.resolve({ id: queued.id }) }))
      assert.equal(retryResponse.status, 409)
      assert.equal((await retryResponse.json()).code, 'CREATIVE_REFERENCE_MISSING')
    }
    const durableUrl = process.env.DATABASE_URL
    delete process.env.DATABASE_URL
    const manualSession: StudioSession = { authMode: 'api_key', apiKey: 'sk-direct-video-test-only', user: { id: 'manual' } }
    const directRequest = new NextRequest('http://studio.test/api/v1/generate/video', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'mock-video-metadata', prompt: 'sync', duration: 4 }) })
    const direct = await (await scoped(manualSession, directRequest, () => videoRoute.POST(directRequest))).json()
    process.env.DATABASE_URL = durableUrl
    assert.equal(direct.persistent, false)
    assert.equal(direct.status, 'COMPLETED')
    console.log('Video PostgreSQL integration passed: durable worker restart, metadata, owner isolation, filters, retries, references, range, direct fallback')
  } finally {
    await db?.creativePool().end()
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
    await admin.end()
    await rm(assetRoot, { recursive: true, force: true })
  }
}
void main().catch((error) => { console.error(error); process.exitCode = 1 })
