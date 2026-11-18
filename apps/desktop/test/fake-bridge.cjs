// A fake ris_core.bridge for tests: line-delimited JSON-RPC over stdio (like fake_test.go).
// ops: hello · echo (events then result) · fail (error) · slow (never answers until cancel) ·
// die (writes to stderr and exits) · garbage (invalid line, then a result)
const rl = require('node:readline').createInterface({ input: process.stdin })
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const slow = new Set()
rl.on('line', (line) => {
  let req
  try {
    req = JSON.parse(line)
  } catch {
    out({ id: null, error: 'ungültiges JSON', error_type: 'ProtocolError' })
    return
  }
  if (req.cancel) {
    slow.delete(req.cancel)
    out({ id: 'log', event: { cancelled: req.cancel } })
    return
  }
  const { id, op, data } = req
  switch (op) {
    case 'hello':
      return out({ id, result: { protocol: 1, version: 'fake', units: data.units, ops: ['hello', 'echo'], ai: { available: false }, settings: {} } })
    case 'echo':
      for (let i = 0; i < (data.n || 0); i++) out({ id, event: { i } })
      return out({ id, result: { echo: data.text, umlaut: 'Ä§ü' } })
    case 'fail':
      return out({ id, error: 'kaputt', error_type: 'RisError' })
    case 'slow':
      slow.add(id)
      return
    case 'garbage':
      process.stdout.write('kein json\n')
      process.stdout.write(JSON.stringify({ event: 'ohne id' }) + '\n')
      return out({ id, result: true })
    case 'die':
      process.stderr.write('Traceback …\nModuleNotFoundError: No module named ris_core\n')
      setTimeout(() => process.exit(3), 10)
      return
    default:
      return out({ id, error: `Unbekannter Befehl: ${op}`, error_type: 'ValueError' })
  }
})
rl.on('close', () => process.exit(0))
