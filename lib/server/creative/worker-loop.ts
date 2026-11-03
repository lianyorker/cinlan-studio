export type CreativeWorkerLoopOptions = {
  concurrency: number
  intervalMs: number
  workerId: string
  signal: AbortSignal
  once?: boolean
  runBatch: (limit: number, workerId: string) => Promise<number>
  onError?: (error: unknown, delayMs: number, workerId: string) => void
  wait?: (delayMs: number, signal: AbortSignal) => Promise<void>
}

function waitForNextClaim(delayMs: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, delayMs)
    signal.addEventListener('abort', finish, { once: true })
  })
}

/** Keep each slot busy independently, and finish active work before stopping. */
export async function runCreativeWorkerLoop(options: CreativeWorkerLoopOptions) {
  const { concurrency, intervalMs, workerId, signal, runBatch, onError } = options
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new RangeError('Creative worker concurrency must be an integer between 1 and 8')
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError('Creative worker interval must be positive and finite')
  }
  if (signal.aborted) return
  if (options.once) {
    await runBatch(concurrency, workerId)
    return
  }

  const wait = options.wait ?? waitForNextClaim
  async function runSlot(index: number) {
    const slotId = workerId + '_' + (index + 1)
    let failureCount = 0
    while (!signal.aborted) {
      let delayMs = 0
      try {
        // A slot owns at most one in-flight job; other slots can refill immediately.
        const claimed = await runBatch(1, slotId)
        failureCount = 0
        if (!claimed) delayMs = intervalMs
      } catch (error) {
        if (signal.aborted) return
        failureCount += 1
        delayMs = Math.min(30_000, intervalMs * 2 ** Math.min(5, failureCount - 1))
        onError?.(error, delayMs, slotId)
      }
      if (delayMs && !signal.aborted) await wait(delayMs, signal)
    }
  }

  await Promise.all(Array.from({ length: concurrency }, (_, index) => runSlot(index)))
}
