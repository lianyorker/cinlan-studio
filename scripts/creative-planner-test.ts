import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'

async function main() {
  const calls: { path: string; authorization: string; body: Record<string, unknown> }[] = []
  let mode = 'valid'
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    calls.push({ path: request.url || '', authorization: String(request.headers.authorization), body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {} })
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/v1/models') {
      response.end(JSON.stringify({ data: [{ id: 'gpt-image-2-5-sunburst', form_config: { fields: [{ type: 'quality', options: ['standard', 'high'], default: 'high' }] } }] }))
      return
    }
    if (mode === 'failure') {
      response.writeHead(403)
      response.end(JSON.stringify({ error: { message: 'planner model unavailable' } }))
      return
    }
    const content = mode === 'invalid' ? '{}' : JSON.stringify({ intent: 'Preserve requested text', composition: 'Portrait poster', must_preserve: ['Literal title'], allowed_changes: ['Background only'], output_checks: ['Readable title'] })
    response.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    process.env.SUB2API_BASE_URL = 'http://127.0.0.1:' + address.port
    process.env.DATABASE_URL = ''
    process.env.CREATIVE_PLANNER_ENABLED = 'true'
    process.env.CREATIVE_PLANNER_MODEL = 'gpt-5.2'
    process.env.CREATIVE_PLANNER_EFFORT = 'xhigh'
    const { createCreativePlan, compileCreativePrompt } = await import('../lib/server/creative/planner')
    const { resolveProviderImageCapabilities, applyVerifiedCapabilities } = await import('../lib/server/creative/capabilities')
    const { normalizeModels } = await import('../lib/server/catalog')
    let credentialCalls = 0
    const input = { apiKey: 'image-test-key', prompt: 'Change only the background; keep the title "Cinlan"', references: [], analysisMode: 'deep' as const,
      plannerApiKey: async () => { credentialCalls += 1; return 'text-test-key' } }
    const standard = await createCreativePlan({ ...input, analysisMode: 'standard' })
    assert.equal(standard.planner, 'deterministic')
    assert.equal(standard.fallback_reason, 'standard')
    assert.equal(calls.length, 0)
    assert.equal(credentialCalls, 0)
    const deep = await createCreativePlan(input)
    assert.equal(deep.planner, 'model')
    assert.equal(deep.planner_model, 'gpt-5.2')
    assert.equal(deep.reasoning_effort, 'xhigh')
    assert.equal(calls[0].authorization, 'Bearer text-test-key', 'Planning must not use the image-only credential')
    assert.equal(calls[0].body.reasoning_effort, 'xhigh')
    assert.equal(calls[0].body.model, 'gpt-5.2')
    const compiled = compileCreativePrompt(input.prompt, deep, 0, '9:16')
    assert.ok(compiled.includes('User instruction: ' + input.prompt))
    assert.ok(compiled.includes('original user instruction takes priority'))
    mode = 'invalid'
    assert.equal((await createCreativePlan(input)).fallback_reason, 'invalid_response')
    mode = 'failure'
    assert.equal((await createCreativePlan(input)).fallback_reason, 'unavailable')
    const beforeMissingCredential = calls.length
    assert.equal((await createCreativePlan({ ...input, plannerApiKey: async () => { throw new Error('No text group') } })).fallback_reason, 'unavailable')
    assert.equal(calls.length, beforeMissingCredential, 'Missing text group must not cause an image-key planner request')
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(createCreativePlan({ ...input, signal: controller.signal }), (error: unknown) => error instanceof DOMException && error.name === 'AbortError')
    process.env.CREATIVE_PLANNER_ENABLED = 'false'
    assert.equal((await createCreativePlan(input)).fallback_reason, 'disabled')
    assert.equal(calls.length, beforeMissingCredential)

    const capability = await resolveProviderImageCapabilities('gpt-image-2-5-sunburst', 'image-test-key')
    assert.deepEqual(capability?.qualities, ['standard', 'high'])
    const [model] = await applyVerifiedCapabilities(normalizeModels([{ id: 'gpt-image-2-5-sunburst', form_config: { fields: [{ type: 'quality', options: ['standard', 'high'] }] } }]))
    assert.deepEqual(model.capabilities?.qualities, capability?.qualities, 'Catalog and persistent submission must agree')
    assert.equal(calls.at(-1)?.authorization, 'Bearer image-test-key')
    console.log('Creative planning tests passed: direct/deep modes, text credentials, reasoning payload, visible fallback metadata, cancellation, original prompt and provider quality contract')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
void main().catch((error) => { console.error(error); process.exitCode = 1 })
