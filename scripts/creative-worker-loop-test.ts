import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { creativeWorkerConfig } from '../lib/server/creative/config'
import { runCreativeWorkerLoop } from '../lib/server/creative/worker-loop'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function manualWaits() {
  const waits: { delayMs: number; finish: () => void }[] = []
  return {
    waits,
    wait: (delayMs: number, signal: AbortSignal) => new Promise<void>((resolve) => {
      const finish = () => {
        signal.removeEventListener('abort', finish)
        resolve()
      }
      waits.push({ delayMs, finish })
      if (signal.aborted) finish()
      else signal.addEventListener('abort', finish, { once: true })
    }),
  }
}

const defaults = { concurrency: 2, intervalMs: 1000, workerId: 'test' }

test('a later job starts while A is held, capacity stays bounded, and stop drains active work', { timeout: 2000 }, async () => {
  const shutdown = new AbortController()
  const clock = manualWaits()
  const a = deferred()
  const b = deferred()
  const c = deferred()
  const pending = [{ name: 'A', gate: a }]
  const started: string[] = []
  let active = 0
  let peak = 0
  let finished = false
  const running = runCreativeWorkerLoop({
    ...defaults,
    signal: shutdown.signal,
    wait: clock.wait,
    runBatch: async (limit) => {
      assert.equal(limit, 1)
      const job = pending.shift()
      if (!job) return 0
      started.push(job.name)
      active += 1
      peak = Math.max(peak, active)
      await job.gate.promise
      active -= 1
      return 1
    },
  }).then(() => { finished = true })
  await setImmediate()
  assert.deepEqual(started, ['A'])
  assert.equal(clock.waits.length, 1)
  pending.push({ name: 'B', gate: b }, { name: 'C', gate: c })
  clock.waits[0].finish()
  await setImmediate()
  assert.deepEqual(started, ['A', 'B'], 'B must start without releasing A')
  assert.equal(active, 2)
  b.resolve()
  await setImmediate()
  assert.deepEqual(started, ['A', 'B', 'C'], 'a freed slot must refill while A remains held')
  assert.equal(peak, 2)
  pending.push({ name: 'D', gate: deferred() })
  shutdown.abort()
  await setImmediate()
  assert.equal(finished, false)
  c.resolve()
  await setImmediate()
  assert.equal(finished, false, 'stop must still wait for A')
  a.resolve()
  await running
  assert.equal(active, 0)
  assert.equal(pending.length, 1, 'stop must prevent new claims')
})

test('all configured slots can run, without exceeding the cap', { timeout: 2000 }, async () => {
  for (const concurrency of [1, 2, 8]) {
    const shutdown = new AbortController()
    const gate = deferred()
    let claims = 0
    const running = runCreativeWorkerLoop({
      ...defaults,
      concurrency,
      signal: shutdown.signal,
      runBatch: async (limit) => {
        assert.equal(limit, 1)
        claims += 1
        await gate.promise
        return 1
      },
    })
    await setImmediate()
    assert.equal(claims, concurrency)
    shutdown.abort()
    gate.resolve()
    await running
    assert.equal(claims, concurrency)
  }
})

test('error backoff belongs to each slot, is capped, and resets after success', { timeout: 2000 }, async () => {
  const shutdown = new AbortController()
  const clock = manualWaits()
  const errors: { delayMs: number; workerId: string }[] = []
  const attempts = new Map<string, number>()
  const running = runCreativeWorkerLoop({
    ...defaults,
    signal: shutdown.signal,
    wait: clock.wait,
    onError: (_error, delayMs, workerId) => { errors.push({ delayMs, workerId }) },
    runBatch: async (_limit, workerId) => {
      const attempt = (attempts.get(workerId) ?? 0) + 1
      attempts.set(workerId, attempt)
      if (workerId === 'test_1' && attempt === 8) return 1
      throw new Error('database temporarily unavailable')
    },
  })
  await setImmediate()
  assert.deepEqual(errors, [{ delayMs: 1000, workerId: 'test_1' }, { delayMs: 1000, workerId: 'test_2' }])
  let firstSlotWait = clock.waits[0]
  for (let retry = 0; retry < 7; retry += 1) {
    firstSlotWait.finish()
    await setImmediate()
    firstSlotWait = clock.waits.at(-1)!
  }
  assert.deepEqual(errors.filter((error) => error.workerId === 'test_1').map((error) => error.delayMs),
    [1000, 2000, 4000, 8000, 16000, 30000, 30000, 1000])
  assert.equal(attempts.get('test_2'), 1, 'another slot must remain in its own backoff')
  clock.waits[1].finish()
  await setImmediate()
  assert.deepEqual(errors.at(-1), { delayMs: 2000, workerId: 'test_2' })
  shutdown.abort()
  await running
})

test('shutdown interrupts real idle and error timers without another claim', { timeout: 2000 }, async () => {
  for (const fail of [false, true]) {
    const shutdown = new AbortController()
    let calls = 0
    const running = runCreativeWorkerLoop({
      ...defaults,
      intervalMs: 30000,
      signal: shutdown.signal,
      runBatch: async () => {
        calls += 1
        if (fail) throw new Error('offline')
        return 0
      },
    })
    await setImmediate()
    shutdown.abort()
    await running
    assert.equal(calls, defaults.concurrency)
  }
})

test('--once makes one full batch and propagates failure without retry', async () => {
  const calls: { limit: number; workerId: string }[] = []
  const options = {
    ...defaults,
    once: true,
    signal: new AbortController().signal,
    wait: async () => { assert.fail('--once must never sleep') },
    runBatch: async (limit: number, workerId: string) => {
      calls.push({ limit, workerId })
      return limit
    },
  }
  await runCreativeWorkerLoop(options)
  assert.deepEqual(calls, [{ limit: 2, workerId: 'test' }])
  let failures = 0
  await assert.rejects(runCreativeWorkerLoop({
    ...options,
    runBatch: async () => { failures += 1; throw new Error('claim failed') },
  }), /claim failed/)
  assert.equal(failures, 1)
})

test('already stopped workers never claim; invalid concurrency is rejected', async () => {
  const shutdown = new AbortController()
  shutdown.abort()
  const options = { ...defaults, signal: shutdown.signal, runBatch: async () => { assert.fail('must not claim') } }
  await runCreativeWorkerLoop(options)
  await runCreativeWorkerLoop({ ...options, once: true })
  for (const concurrency of [0, 1.5, 9, NaN, Infinity]) {
    await assert.rejects(runCreativeWorkerLoop({ ...options, concurrency }), /integer between 1 and 8/)
  }
})

test('worker config normalizes concurrency to an integer within existing bounds', () => {
  const previous = process.env.CREATIVE_WORKER_CONCURRENCY
  try {
    for (const [value, expected] of [['', 2], ['2.9', 2], ['0', 1], ['-1', 1], ['99', 8], ['bad', 2], ['Infinity', 2]] as const) {
      process.env.CREATIVE_WORKER_CONCURRENCY = value
      assert.equal(creativeWorkerConfig().concurrency, expected)
    }
  } finally {
    if (previous === undefined) delete process.env.CREATIVE_WORKER_CONCURRENCY
    else process.env.CREATIVE_WORKER_CONCURRENCY = previous
  }
})
