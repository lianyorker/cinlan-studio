import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'

const widths = '768, 832, 848, 864, 896, 928, 1024, 1088, 1136, 1152, 1184, 1200, 1248, 1264, 1344, 1376, 1536, 1584, 1648, 1696, 1792, 1856, 2016, 2048, 2336, 2448, 2560, 2880, 3200, 3264, 3504, 3584, 3808'
const widthError = { error: { code: 'bad_response_status_code', message: '***.width must be one of: ' + widths, param: '', type: 'bad_response_status_code' } }
const asyncError = { error: { code: 'not_found_error', message: 'async image tasks are not enabled' } }
const opaqueTerminalError = { error: { code: 'bad_response_status_code', message: '生成失败（status=failed，无明确可重试依据）: {"id":"failed-task","status":"failed"}', type: 'bad_response_status_code' } }
const opaqueSafetyError = { error: { code: 'bad_response_status_code', message: '生成失败（status=failed，无明确可重试依据）: {"status":"failed","error":{"code":"moderation_blocked"}}', type: 'bad_response_status_code' } }
const opaqueNsfwError = { error: { code: 'bad_response_status_code', message: '生成失败（status=failed，无明确可重试依据）: {"status":"failed","error":{"code":"nsfw_blocked"}}', type: 'bad_response_status_code' } }
const opaqueLocalizedSafetyError = { error: { code: 'bad_response_status_code', message: '生成失败（status=failed，无明确可重试依据）：内容安全审核拒绝，疑似违规图片请求', type: 'bad_response_status_code' } }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const referenceBytes = new Uint8Array(Buffer.from(png, 'base64'))
const references = [
  { bytes: referenceBytes, mime: 'image/png', filename: 'reference.png', role: 'input' as const },
  { bytes: new Uint8Array([...referenceBytes, 0]), mime: 'image/png', filename: 'supporting.png', role: 'input' as const },
  { bytes: new Uint8Array([...referenceBytes, 0, 1]), mime: 'image/png', filename: 'mask.png', role: 'mask' as const },
]

type Call = { path: string; size: unknown; key: string; accept: string; method?: string; form?: FormData; body: Record<string, unknown> }
async function main() {
  let mode = 'plaintext'
  const calls: Call[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const bytes = Buffer.concat(chunks)
    const contentType = String(request.headers['content-type'] || '')
    const form = contentType.includes('multipart/form-data') ? await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData() : undefined
    const body = form ? Object.fromEntries(form) : JSON.parse(bytes.toString())
    const path = request.url || ''
    calls.push({ path, size: body.size, key: String(request.headers['idempotency-key']), accept: String(request.headers.accept), method: request.method, form, body })
    const json = (payload: unknown, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(payload)) }
    const frame = (event: string, payload: unknown) => ['event: ' + event, 'data: ' + JSON.stringify(payload), '', ''].join(String.fromCharCode(10))
    const sse = (payload: unknown, prefix = '', status = 200) => { response.writeHead(status, { 'Content-Type': 'text/event-stream' }); response.end(prefix + frame('error', payload)) }
    const rejection = (payload: typeof asyncError | typeof widthError) => {
      if (mode === 'json-string-400') return json(payload.error.message, 400)
      if (mode === 'failed-envelope-null') return json({ code: 400, message: payload.error.message, data: null })
      if (mode === 'nested-data-error') return json({ data: payload })
      if (mode === 'failed-envelope-nested') return json({ code: 400, message: 'Gateway rejected the upstream request', data: payload })
      if (mode === 'nested-400') return json({ data: payload }, 400)
      if (mode === 'request-id-correlation') return json({ request_id: 'correlation-only', ...payload })
      return json(payload, 400)
    }
    if (mode === 'network') { request.socket.destroy(); return }
    if (mode === 'auth') return json({ error: { code: 'invalid_api_key', message: 'invalid API key' } }, 401)
    if (mode === 'timeout') return json({ error: { code: 'timeout', message: 'upstream timed out' } }, 504)
    if (path.endsWith('/async')) {
      if (mode === 'async-accepted') return json({ task_id: String(request.headers['idempotency-key']), status: 'running' })
      if (mode === 'opaque-async-terminal') return json(opaqueTerminalError, 502)
      if (mode === 'plaintext') { response.writeHead(400, { 'Content-Type': 'text/plain' }); response.end(asyncError.error.message); return }
      if (mode === 'async-json-200') return json(asyncError)
      if (mode === 'async-sse-200') return sse(asyncError)
      return rejection(asyncError)
    }
    const synchronousCalls = calls.filter((call) => !call.path.endsWith('/async')).length
    if (mode === 'opaque-terminal-once' && synchronousCalls === 1) return json(opaqueTerminalError, 502)
    if (mode === 'opaque-terminal-always') return json(opaqueTerminalError, 502)
    if (mode === 'opaque-terminal-safety') return json(opaqueSafetyError, 502)
    if (mode === 'opaque-terminal-nsfw') return json(opaqueNsfwError, 502)
    if (mode === 'opaque-terminal-localized-safety') return json(opaqueLocalizedSafetyError, 502)
    const partial = frame('image_edit.partial_image', { b64_json: png, partial_image_index: 0 })
    const acceptedTask = frame('image.created', { task_id: 'accepted-task', status: 'running' })
    if (mode === 'sse-after-output') return sse(widthError, partial)
    if (mode === 'sse-after-output-502') return sse(widthError, partial, 502)
    if (mode === 'accepted-task-error') return sse(widthError, acceptedTask)
    if (mode === 'accepted-task-error-502') return sse(widthError, acceptedTask, 502)
    if (mode === 'partial-only-eof') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(partial)
      return
    }
    if (mode === 'always-invalid' || mode === 'always-invalid-502' || body.size !== '1024x1024') {
      if (mode === 'always-invalid-502') return json(widthError, 502)
      if (mode === 'size-sse-200') return sse(widthError)
      if (mode === 'size-json-200') return json(widthError)
      return rejection(widthError)
    }
    if (mode === 'group-after-safe' && synchronousCalls === 1) {
      return json({ error: { message: 'Image generation is not enabled for this group' } }, 400)
    }
    if (form) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(frame('image_edit.partial_image', { b64_json: 'preview-only', partial_image_index: 0 }) + frame('image_edit.completed', { b64_json: png }))
      return
    }
    return json({ data: [{ b64_json: png }] })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    process.env.SUB2API_BASE_URL = 'http://127.0.0.1:' + address.port
    process.env.DATABASE_URL = ''
    const { requestProviderImage } = await import('../lib/server/creative/provider')
    const { Sub2ApiError } = await import('../lib/server/sub2api')
    const { shouldRetryCreativeError } = await import('../lib/server/creative/worker')
    const options = { quality: 'high', background: 'transparent', output_format: 'webp', output_compression: 73, input_fidelity: 'high' }
    const input = { apiKey: 'test-only-key', model: 'gpt-image-2', prompt: 'portrait', count: 2, parameters: { ...options, aspect_ratio: '9:16', resolution: '1K' }, references: [], idempotencyKey: 'same-job', compiled: true }
    const originalParameters = { ...input.parameters }
    const originalReferences = references.map((reference) => ({ ...reference, bytes: reference.bytes.slice() }))
    const failures: string[] = []
    let caseCount = 0
    let correctedKey: string | undefined
    async function check(name: string, run: () => Promise<void>) {
      caseCount += 1
      calls.length = 0
      input.apiKey = 'test-only-key-' + caseCount
      process.env.SUB2API_IMAGE_ENDPOINT_MODE = 'auto'
      try { await run() } catch (error) { failures.push(name + ': ' + (error instanceof Error ? error.message : String(error))) }
    }
    async function assertOriginalRequest(edit: boolean, model = input.model) {
      for (const call of calls) {
        assert.equal(call.method, 'POST')
        assert.equal(call.body.model, model)
        assert.equal(call.body.prompt, input.prompt, 'Fallback changed the compiled prompt')
        assert.equal(call.body.n, edit ? String(input.count) : input.count, 'Fallback changed the output count')
        for (const [key, value] of Object.entries(options)) {
          assert.equal(call.body[key], edit ? String(value) : value, 'Fallback changed ' + key)
        }
        const synchronousEdit = edit && !call.path.endsWith('/async')
        assert.equal(call.accept, synchronousEdit ? 'text/event-stream' : 'application/json')
        assert.equal(call.body.stream, synchronousEdit ? 'true' : undefined)
        assert.equal(call.body.partial_images, synchronousEdit ? '1' : undefined)
        if (edit) {
          assert.ok(call.form)
          const attached = [...call.form.getAll('image[]'), ...call.form.getAll('mask')]
          assert.equal(attached.length, originalReferences.length, 'Fallback dropped an input image or mask')
          for (const [index, expected] of originalReferences.entries()) {
            const file = attached[index]
            assert.ok(file instanceof File)
            assert.equal(file.name, expected.filename)
            assert.equal(file.type, expected.mime)
            assert.deepEqual(new Uint8Array(await file.arrayBuffer()), expected.bytes, 'Fallback changed reference/mask bytes')
          }
        }
      }
      assert.deepEqual(input.parameters, originalParameters, 'Compatibility mutated caller parameters')
      assert.deepEqual(references, originalReferences, 'Compatibility mutated caller references')
    }
    for (const variant of ['plaintext', 'json-string-400', 'async-json-200', 'async-sse-200', 'size-json-200', 'size-sse-200', 'nested-400', 'failed-envelope-null', 'nested-data-error', 'failed-envelope-nested', 'request-id-correlation']) {
      for (const edit of [false, true]) {
        await check(variant + (edit ? ' edits' : ' generations'), async () => {
          mode = variant
          const result = await requestProviderImage({ ...input, references: edit ? references : [] })
          assert.equal(result.status, 'COMPLETED', variant)
          assert.deepEqual(result.result_urls, ['data:image/png;base64,' + png], 'Only final images may become output')
          const endpoint = '/v1/images/' + (edit ? 'edits' : 'generations')
          const paths = [endpoint + '/async', endpoint, endpoint]
          const sizes = ['720x1280', '720x1280', '1024x1024']
          assert.deepEqual(calls.map((call) => call.path), paths, 'Retry re-probed an endpoint already known to be disabled')
          assert.deepEqual(calls.map((call) => call.size), sizes, 'Retry discarded the corrected size')
          assert.deepEqual(calls.slice(0, 2).map((call) => call.key), [input.idempotencyKey, input.idempotencyKey])
          assert.match(calls[2].key, /^image-size-[0-9a-f]{64}$/, 'A changed payload needs a deterministic distinct idempotency key')
          assert.notEqual(calls[2].key, input.idempotencyKey)
          correctedKey ??= calls[2].key
          assert.equal(calls[2].key, correctedKey, 'Identical size corrections must use the same deterministic key')
          assert.equal(calls.slice(2).every((call) => call.key === correctedKey), true, 'Group retry changed the corrected body key')
          await assertOriginalRequest(edit)
        })
      }
    }
    for (const edit of [false, true]) {
      await check('opaque async terminal stays terminal' + (edit ? ' edits' : ' generations'), async () => {
        mode = 'opaque-async-terminal'
        const retryInput = { ...input, parameters: { ...input.parameters, aspect_ratio: '1:1' }, references: edit ? references : [] }
        let caught: unknown
        await assert.rejects(requestProviderImage(retryInput), (error: unknown) => {
          caught = error
          return error instanceof Sub2ApiError
        })
        assert.deepEqual(calls.map((call) => call.path), ['/v1/images/' + (edit ? 'edits' : 'generations') + '/async'])
        assert.equal(shouldRetryCreativeError(caught), false, 'Async terminal failure must not be retried by the Worker')
        assert.ok(caught instanceof Sub2ApiError)
        assert.equal(caught.retryable, false)
        await assertOriginalRequest(edit)
      })
      await check('opaque terminal never resubmits' + (edit ? ' edits' : ' generations'), async () => {
        mode = 'opaque-terminal-once'
        const retryInput = { ...input, parameters: { ...input.parameters, aspect_ratio: '1:1' }, references: edit ? references : [] }
        await assert.rejects(requestProviderImage(retryInput), (error: unknown) => {
          assert.ok(error instanceof Sub2ApiError)
          assert.equal(shouldRetryCreativeError(error), false)
          return true
        })
        assert.deepEqual(calls.map((call) => call.path), [
          '/v1/images/' + (edit ? 'edits' : 'generations') + '/async',
          '/v1/images/' + (edit ? 'edits' : 'generations'),
        ])
        assert.deepEqual(calls.map((call) => call.size), ['1024x1024', '1024x1024'])
        assert.deepEqual(calls.map((call) => call.key), [input.idempotencyKey, input.idempotencyKey])
        await assertOriginalRequest(edit)
      })
      await check('opaque terminal exhausted' + (edit ? ' edits' : ' generations'), async () => {
        mode = 'opaque-terminal-always'
        let caught: unknown
        const retryInput = { ...input, parameters: { ...input.parameters, aspect_ratio: '1:1' }, references: edit ? references : [] }
        await assert.rejects(requestProviderImage(retryInput), (error: unknown) => {
          assert.ok(error instanceof Sub2ApiError)
          caught = error
          return true
        })
        assert.equal(calls.length, 2, 'Opaque terminal failure must not be resubmitted')
        assert.equal(shouldRetryCreativeError(caught), false, 'Worker must not repeat an exhausted local retry')
        assert.ok(caught instanceof Sub2ApiError)
        assert.equal(caught.retryable, false)
        await assertOriginalRequest(edit)
      })
      for (const safetyMode of ['opaque-terminal-safety', 'opaque-terminal-nsfw', 'opaque-terminal-localized-safety']) {
        await check(safetyMode + (edit ? ' edits' : ' generations'), async () => {
          mode = safetyMode
          const retryInput = { ...input, parameters: { ...input.parameters, aspect_ratio: '1:1' }, references: edit ? references : [] }
          let caught: unknown
          await assert.rejects(requestProviderImage(retryInput), (error: unknown) => {
            caught = error
            return error instanceof Sub2ApiError
          })
          assert.equal(calls.length, 2, 'Safety failures must not be retried')
          assert.equal(shouldRetryCreativeError(caught), false, 'Safety failures must not be retried by the Worker')
          assert.ok(caught instanceof Sub2ApiError)
          assert.equal(caught.retryable, false)
          await assertOriginalRequest(edit)
        })
      }
    }
    const acceptedFailures = ['sse-after-output', 'partial-only-eof', 'accepted-task-error', 'sse-after-output-502', 'accepted-task-error-502']
    for (const variant of ['auth', 'timeout', 'network', ...acceptedFailures, 'always-invalid', 'always-invalid-502']) {
      for (const edit of [false, true]) {
        await check(variant + (edit ? ' edits' : ' generations'), async () => {
          mode = variant
          let caught: unknown
          await assert.rejects(requestProviderImage({ ...input, references: edit ? references : [] }), (error: unknown) => {
            assert.ok(error instanceof Sub2ApiError)
            caught = error
            return true
          }, variant)
          const accepted = acceptedFailures.includes(variant)
          assert.equal(calls.length, variant.startsWith('always-invalid') ? 3 : accepted ? 2 : 1, 'Unsafe or unbounded retry')
          if (variant === 'always-invalid-502') {
            assert.equal(shouldRetryCreativeError(caught), false, 'Worker must not resubmit a rejected safe size wrapped in HTTP 502')
            assert.ok(caught instanceof Sub2ApiError)
            assert.equal(caught.retryable, false)
            assert.equal(caught.code, widthError.error.code)
            assert.equal(caught.message, widthError.error.message)
          }
          if (accepted) {
            assert.equal(shouldRetryCreativeError(caught), false, 'Worker must not automatically resubmit a failed accepted image')
            assert.ok(caught instanceof Sub2ApiError)
            assert.equal(caught.retryable, false, 'Accepted work must carry a non-retryable error')
            assert.equal(caught.code, variant === 'partial-only-eof' ? 'INCOMPLETE_IMAGE_STREAM' : widthError.error.code)
          }
          await assertOriginalRequest(edit)
        })
      }
    }
    for (const edit of [false, true]) {
      await check('non-GPT' + (edit ? ' edits' : ' generations'), async () => {
        mode = 'nested-400'
        const model = 'other-image-model'
        await assert.rejects(requestProviderImage({ ...input, model, parameters: { ...input.parameters, size: '720x1280' }, references: edit ? references : [] }), (error: unknown) => {
          assert.ok(error instanceof Sub2ApiError)
          assert.equal(error.code, widthError.error.code)
          assert.equal(error.message, widthError.error.message)
          return true
        })
        assert.deepEqual(calls.map((call) => call.size), ['720x1280', '720x1280'], 'Non-GPT models must not receive GPT size fallback')
        assert.equal(calls.every((call) => call.key === input.idempotencyKey), true)
        await assertOriginalRequest(edit, model)
      })
    }
    for (const edit of [false, true]) {
      const endpoint = '/v1/images/' + (edit ? 'edits' : 'generations')
      await check('default sync and parameter isolation ' + endpoint, async () => {
        delete process.env.SUB2API_IMAGE_ENDPOINT_MODE
        mode = 'plaintext'
        const parameters = { ...input.parameters, aspect_ratio: '1:1', provider_credential_id: 'internal-id', provider_group_id: 7,
          provider_credential_rotation: 3, provider_credential_retry_count: 1, provider_credential_rejected_rotation: 2, retry_of_job_id: 'internal-job', parent_job_id: 'parent', analysis_mode: 'deep' }
        await requestProviderImage({ ...input, parameters, references: edit ? references : [] })
        assert.deepEqual(calls.map((call) => call.path), [endpoint])
        assert.equal(calls[0].body.quality, 'high')
        assert.equal(calls[0].body.reasoning_effort, undefined, 'Image quality is not reasoning effort')
        for (const key of Object.keys(calls[0].body)) assert.ok(!key.startsWith('provider_') && !['retry_of_job_id', 'parent_job_id', 'analysis_mode'].includes(key))
        assert.equal(parameters.provider_credential_id, 'internal-id')
      })
      await check('auto caches across jobs ' + endpoint, async () => {
        mode = 'plaintext'
        const next = { ...input, parameters: { ...input.parameters, aspect_ratio: '1:1' }, references: edit ? references : [] }
        await requestProviderImage(next)
        await requestProviderImage({ ...next, idempotencyKey: 'another-job' })
        assert.deepEqual(calls.map((call) => call.path), [endpoint + '/async', endpoint, endpoint])
        assert.equal(calls[2].key, 'another-job')
        await requestProviderImage({ ...next, apiKey: 'isolated-credential-' + caseCount })
        assert.equal(calls[3].path, endpoint + '/async', 'Different credentials must not share endpoint assumptions')
      })
      await check('async mode has no silent fallback ' + endpoint, async () => {
        process.env.SUB2API_IMAGE_ENDPOINT_MODE = 'async'
        mode = 'plaintext'
        await assert.rejects(requestProviderImage({ ...input, references: edit ? references : [] }), Sub2ApiError)
        assert.deepEqual(calls.map((call) => call.path), [endpoint + '/async'])
      })
      await check('auto coalesces concurrent endpoint probes ' + endpoint, async () => {
        mode = 'plaintext'
        const next = { ...input, parameters: { ...input.parameters, aspect_ratio: '1:1' }, references: edit ? references : [] }
        const results = await Promise.all(Array.from({ length: 4 }, (_, index) => requestProviderImage({ ...next, idempotencyKey: 'parallel-job-' + index })))
        assert.equal(results.every((result) => result.status === 'COMPLETED'), true)
        assert.equal(calls.filter((call) => call.path.endsWith('/async')).length, 1)
        assert.equal(calls.filter((call) => call.path === endpoint).length, 4)
        assert.equal(new Set(calls.filter((call) => call.path === endpoint).map((call) => call.key)).size, 4, 'Discovery must not reuse another job submission')
      })
      await check('auto accepted concurrent jobs remain distinct ' + endpoint, async () => {
        mode = 'async-accepted'
        const results = await Promise.all(Array.from({ length: 4 }, (_, index) => requestProviderImage({ ...input, references: edit ? references : [], idempotencyKey: 'accepted-job-' + index })))
        assert.deepEqual(results.map((result) => result.id), ['accepted-job-0', 'accepted-job-1', 'accepted-job-2', 'accepted-job-3'])
        assert.equal(results.every((result) => result.status === 'IN_PROGRESS'), true)
        assert.equal(calls.length, 4)
        assert.equal(calls.every((call) => call.path === endpoint + '/async'), true)
      })
      await check('invalid mode is a terminal configuration error ' + endpoint, async () => {
        process.env.SUB2API_IMAGE_ENDPOINT_MODE = 'invalid'
        await assert.rejects(requestProviderImage({ ...input, references: edit ? references : [] }), (error: unknown) => {
          assert.ok(error instanceof Sub2ApiError)
          assert.equal(error.code, 'INVALID_IMAGE_ENDPOINT_MODE')
          assert.equal(shouldRetryCreativeError(error), false)
          return true
        })
        assert.equal(calls.length, 0)
      })
      await check('group rejection is terminal ' + endpoint, async () => {
        mode = 'group-after-safe'
        let caught: unknown
        await assert.rejects(requestProviderImage({ ...input, parameters: { ...input.parameters, aspect_ratio: '1:1' }, references: edit ? references : [] }), (error: unknown) => {
          caught = error
          return error instanceof Sub2ApiError
        })
        assert.equal(calls.length, 2)
        assert.equal(shouldRetryCreativeError(caught), false)
      })
    }
    assert.equal(failures.length, 0, failures.join('\n'))
    console.log('Image provider compatibility test passed: ' + caseCount + ' cases covering endpoint modes/cache, parameter isolation, bounded size fallback, terminal failures and accepted-work protection')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()))
  }
}
void main().catch((error) => { console.error(error); process.exitCode = 1 })
