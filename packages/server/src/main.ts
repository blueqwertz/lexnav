// Local run and self-hosting: `node packages/server/src/main.ts`.
// Without LEXNAV_ORIGIN the server assumes http://localhost:<port> (passkeys work on localhost).
import { serverFromEnv } from './index.ts'

const port = Number(process.env.LEXNAV_PORT || 8080)
const env = { ...process.env }
if (!env.LEXNAV_ORIGIN) {
  env.LEXNAV_ORIGIN = `http://localhost:${port}`
  env.LEXNAV_INSECURE_COOKIE ??= '1'
}
const { server, close } = serverFromEnv(env)
server.listen(port, env.LEXNAV_HOST || '127.0.0.1', () => {
  console.log(`LexNav server on ${env.LEXNAV_ORIGIN} (listening on ${env.LEXNAV_HOST || '127.0.0.1'}:${port})`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void close().then(() => process.exit(0)))
}
