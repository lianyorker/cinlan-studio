import assert from 'node:assert/strict'
import { getTask, mediaTaskDetails, providerTaskId, resultUrls } from '../lib/server/generation'
import { parseEventStream, Sub2ApiError, upstreamResponseFailure } from '../lib/server/sub2api'
import { checkedImageProviderPayload } from '../lib/server/creative/image-response'
import { GPT_IMAGE_PROVIDER_SAFE_SIZE, isGptImageSizeValidationError, shouldFallbackToSynchronousImageEndpoint } from '../lib/server/creative/provider'

const png = 'iVBORw0KGgo' + 'A'.repeat(40)

for (const envelope of [
  { code: 0, message: 'ok', data: { task_id: 'accepted', status: 'queued' } },
  { code: 200, message: 'success', data: [{ b64_json: png }] },
  { status: 'running', message: 'generation in progress', id: 'accepted' },
]) {
  assert.equal(upstreamResponseFailure(envelope), undefined, 'Success messages must not become errors')
  assert.deepEqual(checkedImageProviderPayload(envelope), envelope)
}

assert.equal(providerTaskId({ data: { taskId: 'nested-task' } }), 'nested-task')
assert.equal(providerTaskId({ id: 'top-level-task' }), 'top-level-task')
assert.deepEqual(resultUrls({ output: { images: [{ url: 'https://media.example/image.png' }] } }), ['https://media.example/image.png'])
assert.deepEqual(resultUrls({ result: { artifacts: [{ content_type: 'image/jpeg', b64_json: png }] } }), [`data:image/jpeg;base64,${png}`])
assert.deepEqual(resultUrls({ output: { id: 'A'.repeat(80), status: 'processing' } }), [])
assert.deepEqual(resultUrls({ output: [{ type: 'image_generation_call', result: png }] }), [`data:image/png;base64,${png}`])
assert.deepEqual(resultUrls({ image: { url: { value: 'https://media.example/object-url.png' } } }), ['https://media.example/object-url.png'])

const queuedVideo = {
  task_id: 'video-queued',
  data: {
    status: 'queued',
    thumbnail_url: 'https://media.example/thumbnail.png',
    cover: { url: 'https://media.example/cover.png' },
    posterUrl: 'https://media.example/poster.png',
    poll_url: 'https://api.example/video-queued',
    input: { image_url: 'https://media.example/input.png' },
    reference_images: [{ url: 'https://media.example/reference.png' }],
    parameters: { image_url: 'https://media.example/echoed-input.png' },
  },
}
assert.deepEqual(resultUrls(queuedVideo), [], 'A queued video must not complete with its poster or reference image')
assert.equal(mediaTaskDetails(queuedVideo, 'video-queued', 'video').status, 'IN_QUEUE')
assert.equal(mediaTaskDetails(queuedVideo, 'video-queued', 'video').thumbnail_url, queuedVideo.data.thumbnail_url)
const completedVideo = {
  ...queuedVideo,
  data: { ...queuedVideo.data, status: 'completed', result: { video: { url: { value: 'https://media.example/final.mp4' } } } },
}
assert.deepEqual(resultUrls(completedVideo), ['https://media.example/final.mp4'], 'Metadata filtering must retain a nested final video result')
assert.equal(mediaTaskDetails(completedVideo, 'video-queued', 'video').status, 'COMPLETED')
assert.deepEqual(resultUrls({ data: { input_image_url: 'https://media.example/input.png', video_url: 'https://media.example/video.mp4' } }), ['https://media.example/video.mp4'])

const merged = parseEventStream(`event: image.created\ndata: ${JSON.stringify({ task_id: 'sse-task' })}\n\nevent: image.completed\ndata: ${JSON.stringify({ images: [{ url: 'https://media.example/sse.png' }] })}\n\n`)
assert.equal(providerTaskId(merged), 'sse-task')
assert.deepEqual(resultUrls(merged), ['https://media.example/sse.png'])
assert.equal(providerTaskId({ message: 'provider failed' }), '')
assert.deepEqual(resultUrls({ status: 'completed', data: [] }), [])
assert.equal(isGptImageSizeValidationError(new Sub2ApiError(400, 'size must be a WIDTHxHEIGHT string')), true)
assert.equal(isGptImageSizeValidationError(new Sub2ApiError(400, '$width must be one of: 768, 832, 1024')), true)
assert.equal(isGptImageSizeValidationError(new Sub2ApiError(400, 'invalid prompt')), false)
assert.equal(GPT_IMAGE_PROVIDER_SAFE_SIZE, '1024x1024')
assert.equal(shouldFallbackToSynchronousImageEndpoint(new Sub2ApiError(400, 'async image tasks are not enabled', 'not_found_error')), true)
assert.equal(shouldFallbackToSynchronousImageEndpoint(new Sub2ApiError(400, 'async image tasks are disabled', 'not_found_error')), true)
assert.equal(shouldFallbackToSynchronousImageEndpoint(new Sub2ApiError(502, 'insufficient tokens', 'UPSTREAM_HTTP_502')), false)

async function verifyTaskModelValidation() {
  for (const model of ['', '   ', 'x'.repeat(257), 'video\nmodel', 42, ['video-model']]) {
    await assert.rejects(getTask('video-task', 'unused-test-key', undefined, 'video', model as string), (error: unknown) => {
      return error instanceof Sub2ApiError && error.status === 400 && error.code === 'INVALID_MODEL'
    })
  }
  console.log('Provider response test passed')
}
void verifyTaskModelValidation().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
