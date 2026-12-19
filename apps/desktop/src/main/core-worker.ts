// Run networking, parsing and SQLite off the Electron main thread.
import { parentPort } from 'node:worker_threads'
import { createCore, createEndpoint } from '../../../../packages/core/src/index.ts'

const port = parentPort!
const core = createCore({ fetch, clock: { now: () => performance.timeOrigin + performance.now() }, env: { RIS_NAVIGATOR_SHRINKWRAP: '1', ...process.env } })
const endpoint = createEndpoint(core.dispatch, (reply) => port.postMessage(reply))
let closing = false

port.on('message', async (message) => {
  if (closing) return
  if (message?.close === true) {
    closing = true
    await endpoint.close()
    core.close?.()
    port.close()
    return
  }
  endpoint.receiveMessage(message)
})
