import assert from 'node:assert/strict'
import { api, ApiError, uploadFile } from '../lib/api'

async function main() {
  const originalFetch = globalThis.fetch
  const file = new File(['image bytes'], 'reference.png', { type: 'image/png' })
  const controller = new AbortController()
  try {
    globalThis.fetch = async (_url, init) => {
      assert.equal(init?.signal, controller.signal)
      assert.ok(init?.body instanceof FormData)
      assert.equal(init.body.get('file') instanceof File, true)
      return Response.json({ publicUrl: '/api/v1/creative/assets/test' })
    }
    assert.equal(await uploadFile(file, controller.signal), '/api/v1/creative/assets/test')
    globalThis.fetch = async () => Response.json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in again' } }, { status: 401 })
    await assert.rejects(uploadFile(file), (error: unknown) => error instanceof ApiError && error.status === 401 && error.code === 'AUTH_REQUIRED' && error.message === 'Sign in again')
    globalThis.fetch = async () => Response.json({})
    await assert.rejects(uploadFile(file), (error: unknown) => error instanceof ApiError && error.code === 'INVALID_UPLOAD_RESPONSE')
    globalThis.fetch = async (url) => {
      const target = new URL(String(url), 'http://studio.test')
      assert.equal(target.searchParams.get('type'), 'video')
      assert.equal(target.searchParams.get('model'), 'video/model+special')
      return Response.json({ id: 'task', status: 'COMPLETED' })
    }
    await api.task('task', 'video', 'video/model+special')
    const timeout = AbortSignal.timeout(10)
    globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })
    // Keep the process alive because AbortSignal.timeout uses an unref'ed timer in Node.
    const keepAlive = setTimeout(() => {}, 1000)
    try {
      await assert.rejects(api.task('task', 'video', 'model', timeout), (error: unknown) => error instanceof DOMException && error.name === 'TimeoutError')
      globalThis.fetch = async (_url, init) => new Response(new ReadableStream({
        start(stream) { init?.signal?.addEventListener('abort', () => stream.error(init.signal?.reason), { once: true }) },
      }), { headers: { 'Content-Type': 'application/json' } })
      await assert.rejects(api.task('task', 'video', 'model', AbortSignal.timeout(10)), (error: unknown) => error instanceof DOMException && error.name === 'TimeoutError')
      globalThis.fetch = async () => new Response('malformed json', { status: 200 })
      await assert.rejects(api.task('task'), (error: unknown) => error instanceof ApiError && error.code === 'INVALID_API_RESPONSE')
    } finally {
      clearTimeout(keepAlive)
    }
  } finally {
    globalThis.fetch = originalFetch
  }
  console.log('Reference upload and task routing test passed')
}
void main()
