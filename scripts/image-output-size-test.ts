import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { Pool } from 'pg'
import type { StudioSession } from '../lib/server/session'

async function main() {
  Object.assign(globalThis, { AsyncLocalStorage })
  const root = await mkdtemp(join(tmpdir(), 'cinlan-output-size-'))
  Object.assign(process.env, { DATABASE_URL: '', CREATIVE_ASSET_STORAGE_DIR: root, CINLAN_SESSION_SECRET: 'image-output-size-test-only', CINLAN_ALLOW_API_KEY_LOGIN: 'true', CREATIVE_PLANNER_ENABLED: 'false' })
  // A centered blue square reveals nonuniform stretching; red edges must be cropped.
  const source = await sharp(Buffer.from('<svg width="1024" height="1024"><rect width="1024" height="1024" fill="red"/><rect y="340" width="1024" height="344" fill="white"/><rect x="462" y="462" width="100" height="100" fill="blue"/></svg>')).png().toBuffer()
  const sourceUrl = 'data:image/png;base64,' + source.toString('base64')
  const calls: { path: string; body: Record<string, unknown>; authorization: string }[] = []
  let mode = 'immediate'
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const raw = Buffer.concat(chunks)
    const contentType = String(request.headers['content-type'] || '')
    const body = raw.length ? contentType.includes('multipart/form-data')
      ? Object.fromEntries(await new Response(raw, { headers: { 'Content-Type': contentType } }).formData()) : JSON.parse(raw.toString()) : {}
    const path = request.url || ''
    calls.push({ path, body, authorization: String(request.headers.authorization) })
    const json = (value: unknown, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
    if (request.headers.authorization !== 'Bearer test-image-owner') return json({ error: { code: 'forbidden', message: 'Wrong owner' } }, 403)
    if (path.startsWith('/v1/images/tasks/')) return json({ id: 'native-task', status: 'completed', result_urls: [sourceUrl], thumbnail_url: 'https://example.invalid/square.png' })
    if (mode === 'async') return json({ task_id: 'native-task', status: 'running' })
    if ((mode === 'landscape-fallback' && body.size !== '1536x1024') || (mode === 'square-fallback' && body.size !== '1024x1024')) {
      return json({ error: { message: 'invalid image size' } }, 400)
    }
    return json({ data: [{ b64_json: source.toString('base64') }], thumbnail_url: 'https://example.invalid/square.png' })
  })
  let db: typeof import('../lib/server/creative/db') | undefined
  let admin: Pool | undefined
  let schema: string | undefined
  try {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    process.env.SUB2API_BASE_URL = 'http://127.0.0.1:' + address.port
    const output = await import('../lib/server/creative/image-output')
    const assets = await import('../lib/server/creative/assets')
    const { NextRequest } = await import('next/server')
    const { createRequestStoreForAPI } = require('next/dist/server/async-storage/request-store') as typeof import('next/dist/server/async-storage/request-store')
    const { workUnitAsyncStorage } = require('next/dist/server/app-render/work-unit-async-storage.external') as typeof import('next/dist/server/app-render/work-unit-async-storage.external')
    const { workAsyncStorage } = require('next/dist/server/app-render/work-async-storage.external') as typeof import('next/dist/server/app-render/work-async-storage.external')
    const sessions = await import('../lib/server/session')
    const route = await import('../app/api/v1/generate/image/route')
    const tasks = await import('../app/api/v1/tasks/[id]/route')
    const session: StudioSession = { authMode: 'api_key', apiKey: 'test-image-owner', user: {} }
    async function scoped<T>(request: InstanceType<typeof NextRequest>, run: () => Promise<T>, who = session) {
      const store = createRequestStoreForAPI(request, new URL(request.url), { tags: [], expirationsByCacheKind: new Map() }, undefined, undefined)
      const work = { isStaticGeneration: false, route: new URL(request.url).pathname } as Parameters<typeof workAsyncStorage.run>[0]
      return workAsyncStorage.run(work, () => workUnitAsyncStorage.run(store, async () => { await sessions.setStudioSession(who); return run() }))
    }
    async function submit(extra: Record<string, unknown> = {}, editing = false) {
      const input = { model: 'gpt-image-2', prompt: 'Create a banner 1920*600', ...extra }
      const form = new FormData()
      for (const [key, value] of Object.entries(input)) form.set(key, String(value))
      if (editing) form.set('image', new File([source], 'reference.png', { type: 'image/png' }))
      const request = new NextRequest('http://studio.test/api/v1/generate/image', { method: 'POST', ...(editing ? { body: form } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }) })
      const response = await scoped(request, () => route.POST(request))
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      return body
    }
    async function assertSize(value: string, width = 1920, height = 600) {
      const data = assets.parseDataImage(value)
      assert.ok(data)
      const info = await sharp(data.bytes).metadata()
      assert.equal(info.width, width)
      assert.equal(info.height, height)
      return Buffer.from(data.bytes)
    }
    for (const editing of [false, true]) {
      for (const variant of ['immediate', 'landscape-fallback', 'square-fallback']) {
        mode = variant
        calls.length = 0
        const result = await submit({}, editing)
        await assertSize(result.result_url)
        assert.equal(result.thumbnail_url, result.result_url)
        assert.equal(result.cover_url, result.result_url)
        assert.equal(result.image_output[0].cropped, true)
        assert.equal(result.image_output[0].upscaled, true)
        const sizes = variant === 'immediate' ? ['1536x512'] : variant === 'landscape-fallback' ? ['1536x512', '1536x1024'] : ['1536x512', '1536x1024', '1024x1024']
        assert.deepEqual(calls.map((call) => call.body.size), sizes, 'Successful square responses must never trigger another paid generation')
        for (const call of calls) {
          assert.match(String(call.body.prompt), /1920x600 pixels.*landscape/)
          assert.match(String(call.body.prompt), /center-cropped/)
          assert.equal(call.body.requested_width, undefined)
        }
        if (variant === 'square-fallback') assert.match(String(calls.at(-1)!.body.prompt), /31\.3% of canvas height/)
      }
    }
    mode = 'immediate'
    await assertSize((await submit({ prompt: 'Create square art 800x800', size: '1920x600' })).result_url)
    const resized = await assets.prepareCreativeImageResult(sourceUrl, { width: 1920, height: 600 })
    const raw = await sharp(resized.bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    let minX = raw.info.width, maxX = 0, minY = raw.info.height, maxY = 0
    for (let y = 0; y < raw.info.height; y++) for (let x = 0; x < raw.info.width; x++) {
      const index = (y * raw.info.width + x) * 3
      if (raw.data[index + 2] > 200 && raw.data[index] < 30 && raw.data[index + 1] < 30) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y) }
    }
    assert.ok(Math.abs((maxX - minX) - (maxY - minY)) <= 2, 'A square subject must stay square, not stretch into a banner')
    assert.ok(raw.data[0] > 240 && raw.data[1] > 240 && raw.data[2] > 240, 'Center crop removes the red top/bottom edges')
    const portrait = await output.renderImageOutput(source, 'image/png', { width: 600, height: 1920 })
    assert.equal((await sharp(portrait.bytes).metadata()).height, 1920)
    const exact = await output.renderImageOutput(resized.bytes, resized.mime, { width: 1920, height: 600 })
    assert.deepEqual(exact.bytes, resized.bytes, 'Exact output is not recompressed')
    for (const format of ['jpeg', 'webp'] as const) {
      const bytes = await sharp(source).toFormat(format).toBuffer()
      const result = await output.renderImageOutput(bytes, 'image/' + format, { width: 1920, height: 600 })
      const metadata = await sharp(result.bytes).metadata()
      assert.equal(metadata.format, format)
      assert.equal(metadata.width, 1920)
      assert.equal(metadata.height, 600)
    }
    const transparent = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()
    assert.equal((await sharp((await output.renderImageOutput(transparent, 'image/png', { width: 1920, height: 600 })).bytes).metadata()).hasAlpha, true)
    for (const [width, height] of [[0, 600], [1920.5, 600], [16385, 600], [10000, 10000]]) assert.throws(() => output.validateImageOutputDimensions(width, height))
    await assert.rejects(output.renderImageOutput(Buffer.from('invalid image'), 'image/png', { width: 1920, height: 600 }))
    await assert.rejects(output.renderImageOutput(Buffer.alloc(output.MAX_IMAGE_OUTPUT_BYTES + 1), 'image/png', { width: 1920, height: 600 }))
    assert.throws(() => output.imageOutputTaskId('字'.repeat(512), { width: 1920, height: 600 }))
    await assert.rejects(assets.deliverDirectImageResults(Array(5).fill(sourceUrl), { width: 1920, height: 600 }))
    assert.equal(output.requestedImageOutput({}, 'portrait 9:16'), undefined)

    mode = 'async'
    const pending = await submit()
    assert.match(pending.id, /^image-output-v1\./)
    assert.deepEqual(output.parseImageOutputTaskId(pending.id), { providerId: 'native-task', dimensions: { width: 1920, height: 600 } })
    for (let attempt = 0; attempt < 2; attempt++) {
      const request = new NextRequest('http://studio.test' + pending.poll_url)
      const response = await scoped(request, () => tasks.GET(request, { params: Promise.resolve({ id: pending.id }) }))
      assert.equal(response.status, 200)
      const result = await response.json()
      assert.equal(result.id, pending.id)
      await assertSize(result.result_url)
      assert.equal(result.thumbnail_url, result.result_url)
      assert.equal(calls.at(-1)!.path, '/v1/images/tasks/native-task')
    }
    const strangerRequest = new NextRequest('http://studio.test' + pending.poll_url)
    const forbidden = await scoped(strangerRequest, () => tasks.GET(strangerRequest, { params: Promise.resolve({ id: pending.id }) }), { ...session, apiKey: 'other-owner' })
    assert.equal(forbidden.status, 403, 'Wrapper must preserve provider ownership enforcement')
    for (const id of ['image-output-v2.abc', 'image-output-v1.@@', 'image-output-v1.' + 'a'.repeat(1024), 'image-output-v1.' + Buffer.from(JSON.stringify(['task', 10000, 10000])).toString('base64url')]) {
      const before = calls.length
      const request = new NextRequest('http://studio.test/api/v1/tasks/' + encodeURIComponent(id))
      const response = await scoped(request, () => tasks.GET(request, { params: Promise.resolve({ id }) }))
      assert.equal(response.status, 400)
      assert.equal(calls.length, before, 'Invalid wrappers must never reach the provider')
    }

    const id = 'asset_' + randomUUID()
    const path = 'result/' + id + '.png'
    await mkdir(join(root, 'result'), { recursive: true })
    await writeFile(join(root, path), resized.bytes)
    const fixture = { id, owner_id: 'size-test-owner', kind: 'result' as const, original_name: 'banner.png', mime_type: resized.mime, byte_size: resized.bytes.length, sha256: createHash('sha256').update(resized.bytes).digest('hex'), storage_path: path, external_url: null, width: 1920, height: 600, created_at: new Date() }
    const thumbnail = await assets.creativeAssetThumbnail(fixture, 480)
    const thumbnailMetadata = await sharp(await readFile(thumbnail.path)).metadata()
    assert.equal(thumbnailMetadata.width, 480)
    assert.equal(thumbnailMetadata.height, 150)

    const testUrl = process.env.CINLAN_TEST_DATABASE_URL
    if (testUrl) {
      const connection = new URL(testUrl)
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname) || !connection.pathname.includes('test')) throw new Error('Size integration tests require a dedicated localhost test database')
      schema = 'image_size_test_' + randomUUID().replace(/-/g, '')
      admin = new Pool({ connectionString: testUrl, max: 2 })
      await admin.query('CREATE SCHEMA ' + schema)
      connection.searchParams.set('options', '-c search_path=' + schema)
      process.env.DATABASE_URL = connection.toString()
      db = await import('../lib/server/creative/db')
      for (const name of (await readdir(resolve('db/migrations'))).filter((name) => /^\d+.*\.sql$/i.test(name)).sort()) await db.creativePool().query(await readFile(resolve('db/migrations', name), 'utf8'))
      const repository = await import('../lib/server/creative/repository')
      const identity = await import('../lib/server/creative/identity')
      const worker = await import('../lib/server/creative/worker')
      await repository.upsertCreativeOwner({ id: 'size-test-owner', kind: 'api_key', displayName: 'Size test' }, identity.sealCreativeCredential('test-image-owner'))
      for (const asynchronous of [false, true]) {
        mode = asynchronous ? 'async' : 'immediate'
        const job = await repository.createCreativeJob({ ownerId: 'size-test-owner', mode: 'GENERATE', model: 'gpt-image-2', prompt: 'Create a 1920*600 banner', parameters: { count: 1, requested_width: 1920, requested_height: 600, size: '3840x1280', resolution: '4K', analysis_mode: 'standard' }, idempotencyKey: randomUUID(), inputAssetIds: [] })
        await worker.processCreativeJob(job)
        if (asynchronous) await worker.processCreativeJob(await repository.getJobInternal(job.id))
        const final = await repository.getJobInternal(job.id)
        assert.equal(final.status, 'COMPLETED', final.error_message || JSON.stringify(final.parameters))
        const results = await repository.jobAssets(job.id, 'output')
        assert.equal(results.length, 1)
        assert.equal(results[0].width, 1920)
        assert.equal(results[0].height, 600)
        const metadata = await sharp(await assets.creativeAssetBytes(results[0])).metadata()
        assert.equal(metadata.width, 1920)
        assert.equal(metadata.height, 600)
        const thumb = await assets.creativeAssetThumbnail(results[0], 480)
        assert.equal((await sharp(await readFile(thumb.path)).metadata()).height, 150)
        assert.equal((final.parameters.image_output_adjustments as { upscaled: boolean }[])[0].upscaled, true)
      }
      console.log('Stored synchronous and asynchronous worker output bytes, metadata and thumbnails passed')
    } else console.log('Skipped PostgreSQL worker branch: CINLAN_TEST_DATABASE_URL is not configured')
    console.log('Image output size test passed: actual routes, 1920x600 bytes, wide fallback, crop geometry, alpha/formats, async ownership, bounds and thumbnails')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((done) => server.close(() => done()))
    if (db) await db.creativePool().end()
    if (admin) { if (schema) await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); await admin.end() }
    await rm(root, { recursive: true, force: true })
  }
}
void main().catch((error) => { console.error(error); process.exitCode = 1 })
