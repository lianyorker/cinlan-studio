import assert from 'node:assert/strict'
import { appendTextDelta, errorMessageFromPayload, parseJsonData, readTextStream, takeSseFrames, textDeltaFromPayload, TextStreamError } from '../lib/text-stream'
import { textStreamResponse } from '../lib/server/text-response'

const first = takeSseFrames('data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\npartial')
assert.equal(first.frames.length, 1)
assert.equal(first.remainder, 'partial')
assert.equal(textDeltaFromPayload(parseJsonData(first.frames[0].data)), '你好')

const final = takeSseFrames('data: {\"choices\":[{\"message\":{\"content\":\"你好，世界\"}}]}\n\ndata: [DONE]\n\n', true)
assert.equal(final.frames.length, 2)
assert.equal(textDeltaFromPayload(parseJsonData(final.frames[0].data)), '你好，世界')

let text = ''
for (const chunk of ['你', '好，', '世界']) text = appendTextDelta(text, chunk)
assert.equal(text, '你好，世界')
assert.equal(appendTextDelta('哈', '哈'), '哈哈')
assert.equal(appendTextDelta('a', 'ab'), 'aab')
assert.equal(appendTextDelta('ab', 'a'), 'aba')
assert.equal(appendTextDelta('hello', 'lo'), 'hellolo')
const splitCr = takeSseFrames('data: {\"text\":\"a\"}\r')
assert.equal(splitCr.frames.length, 0)
assert.equal(splitCr.remainder.endsWith('\r'), true)
const crlf = takeSseFrames(splitCr.remainder + '\n\n', false)
assert.equal(crlf.frames.length, 1)
assert.equal(crlf.frames[0].data.includes('a'), true)
assert.equal(takeSseFrames('data:  leading\n\n', true).frames[0].data, ' leading')
assert.equal(textDeltaFromPayload({ data: { choices: [{ message: { content: 'nested answer' } }] } }), 'nested answer')
assert.equal(errorMessageFromPayload({ data: { error: 'nested failure' } }), 'nested failure')
assert.equal(errorMessageFromPayload({ error: { message: 'upstream failed' } }), 'upstream failed')

function sse(payload: unknown, event?: string) {
  return (event ? 'event: ' + event + '\n' : '') + 'data: ' + JSON.stringify(payload) + '\n\n'
}

function byteStream(parts: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  })
}

function responseBody(text: string) {
  return byteStream([new TextEncoder().encode(text)])
}

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Text stream did not settle')), 1_000)
    })])
  } finally { clearTimeout(timer) }
}

async function runStreamTests() {
  const delta = (content: string) => ({ choices: [{ delta: { content } }] })
  const finish = 'data: [DONE]\n\n'
  const updates: string[] = []
  const repeating = ['哈', '哈', '哈'].map((content) => sse(delta(content))).join('')
  assert.equal(await readTextStream(responseBody(repeating + finish), (next) => updates.push(next)), '哈哈哈')
  assert.deepEqual(updates, ['哈', '哈哈', '哈哈哈'])
  assert.equal(await readTextStream(responseBody(sse({ data: delta('a') }) + sse({ data: delta('ab') }) + finish), () => {}), 'aab')
  const snapshot = sse({ choices: [{ message: { content: '哈哈哈！' } }] })
  assert.equal(await readTextStream(responseBody(repeating + snapshot + finish), () => {}), '哈哈哈！')
  assert.equal(await readTextStream(responseBody(sse(delta('draft answer')) + sse({ choices: [{ message: { content: 'final answer' } }] }) + finish), () => {}), 'final answer')

  for (const payload of ['plain answer', { data: 'plain answer' }, { output: 'plain answer' }, { code: 0, message: 'ok', data: { choices: [{ message: { content: 'plain answer' } }] } }]) {
    assert.equal(errorMessageFromPayload(payload), undefined)
    assert.equal(await readTextStream(responseBody(sse(payload) + finish), () => {}), 'plain answer')
  }
  assert.equal(await readTextStream(responseBody(sse({ text: 'hello ' }) + sse({ text: 'world' }) + finish), () => {}), 'hello world')
  assert.equal(await readTextStream(responseBody(sse({ text: 'hello' }) + sse({ text: 'hello world' }) + finish), () => {}), 'hello world')
  for (const event of ['response.completed', 'message_stop', 'done']) {
    const terminal = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(sse(delta('terminal answer')) + sse({}, event))) },
    })
    assert.equal(await bounded(readTextStream(terminal, () => {})), 'terminal answer', event + ' must end an open stream')
    assert.equal(terminal.locked, false)
  }
  let cancelled = false
  const openAfterDone = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(sse(delta('done')) + finish)) },
    cancel() { cancelled = true },
  })
  assert.equal(await bounded(readTextStream(openAfterDone, () => {})), 'done')
  assert.equal(cancelled, true, 'DONE must cancel an open provider stream')
  assert.equal(openAfterDone.locked, false)

  const openAfterFinish = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(sse({ choices: [{ delta: { content: 'finished' }, finish_reason: 'stop' }] }))) },
  })
  assert.equal(await bounded(readTextStream(openAfterFinish, () => {})), 'finished')
  cancelled = false
  const errorStream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(sse({ message: 'provider failed' }, 'error'))) },
    cancel() { cancelled = true },
  })
  await assert.rejects(bounded(readTextStream(errorStream, () => {})), (error) => error instanceof TextStreamError && error.code === 'UPSTREAM_ERROR' && error.message === 'provider failed')
  assert.equal(cancelled, true, 'Error frames must terminate the reader')
  await assert.rejects(readTextStream(responseBody(sse({ error: { message: 'nested failure' } }) + finish), () => {}), /nested failure/)
  await assert.rejects(readTextStream(responseBody(sse(delta('partial'))), () => {}), (error) => error instanceof TextStreamError && error.code === 'INCOMPLETE_STREAM')
  await assert.rejects(readTextStream(responseBody(finish), () => {}), (error) => error instanceof TextStreamError && error.code === 'EMPTY_RESULT')

  const abort = new AbortController()
  const stalled = new ReadableStream<Uint8Array>({ cancel() { cancelled = true } })
  cancelled = false
  const pending = readTextStream(stalled, () => { throw new Error('Aborted stream updated the result') }, abort.signal)
  abort.abort()
  await assert.rejects(bounded(pending), { name: 'AbortError' })
  assert.equal(cancelled, true, 'Abort must cancel a pending read')
  assert.equal(stalled.locked, false)

  // A byte boundary can land anywhere inside an SSE header, CRLF, Chinese character, or emoji.
  const unicodeText = '你好 👋'
  const wire = (sse(delta(unicodeText)) + finish).replace(/\n/g, '\r\n')
  const bytes = new TextEncoder().encode(wire)
  for (let boundary = 1; boundary < bytes.length; boundary++) {
    const normalized = await textStreamResponse(new Response(byteStream([bytes.slice(0, boundary), bytes.slice(boundary)])))
    assert.equal(await readTextStream(normalized.body!, () => {}), unicodeText, 'Unicode SSE boundary ' + boundary)
  }
  for (const payload of [unicodeText, { choices: [{ message: { content: unicodeText } }] }]) {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const bytes = new TextEncoder().encode(body)
    const boundary = bytes.indexOf(0xe4) + 1
    const normalized = await textStreamResponse(new Response(byteStream([bytes.slice(0, boundary), bytes.slice(boundary)])))
    assert.equal(await readTextStream(normalized.body!, () => {}), unicodeText)
  }
  cancelled = false
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(sse(delta('upstream')) + finish)) },
    cancel() { cancelled = true },
  })
  const proxied = await textStreamResponse(new Response(upstream))
  assert.equal(await bounded(readTextStream(proxied.body!, () => {})), 'upstream')
  assert.equal(cancelled, true, 'Client completion must cancel the upstream reader')
  console.log('Text stream tests passed (parser, lifecycle, and server normalization)')
}

void runStreamTests().catch((error) => { console.error(error); process.exitCode = 1 })
