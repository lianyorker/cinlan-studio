import { creativeWorkerConfig } from '../lib/server/creative/config'
import { creativePool } from '../lib/server/creative/db'
import { runCreativeWorkerBatch } from '../lib/server/creative/worker'
import { runCreativeWorkerLoop } from '../lib/server/creative/worker-loop'

const shutdown = new AbortController()
process.on('SIGINT', () => shutdown.abort())
process.on('SIGTERM', () => shutdown.abort())

async function main() {
  const config = creativeWorkerConfig()
  const workerId = `creative_${process.pid}`
  const once = process.argv.includes('--once')
  try {
    await runCreativeWorkerLoop({
      ...config,
      workerId,
      once,
      signal: shutdown.signal,
      runBatch: runCreativeWorkerBatch,
      onError: (error, delay, slotId) => {
        process.stderr.write(`[creative-worker] ${slotId} failed; retrying in ${delay}ms: ${error instanceof Error ? error.message : String(error)}\n`)
      },
    })
  } finally {
    await creativePool().end()
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
