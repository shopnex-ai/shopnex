// Starts the polling loop of the engine. Runs in the app process (started from apps/admin-ui/src/server.ts), like the webhook
// delivery worker.
import type { Conn } from '@shopnex/db'
import { BATCH_SIZE, processDue, pruneFinished, type Deps } from './engine'
import { log } from './log'

const POLL_MS = 3_000

const globalForWorker = globalThis as unknown as { automationsWorker?: { stop: () => void } }

/** Starts the loop once per process (dev hot reloads reuse it). Returns a stop function. */
export function startAutomationsWorker(deps: Deps, conn: Conn) {
  if (globalForWorker.automationsWorker) return globalForWorker.automationsWorker.stop
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  let lastPrune = 0

  const loop = async () => {
    let handled = 0
    try {
      handled = await processDue(deps, conn)
      if (Date.now() - lastPrune > 3600_000) {
        lastPrune = Date.now()
        await pruneFinished(conn)
      }
    } catch (error) {
      log.error({ err: error }, 'automations worker failed')
    }
    // A full batch means more may be due: go again right away
    if (!stopped) timer = setTimeout(() => void loop(), handled === BATCH_SIZE ? 0 : POLL_MS)
  }
  timer = setTimeout(() => void loop(), POLL_MS)

  const stop = () => {
    stopped = true
    clearTimeout(timer)
    globalForWorker.automationsWorker = undefined
  }
  globalForWorker.automationsWorker = { stop }
  return stop
}
