// Vercel entry point of the web app (Node, Fluid compute, fra1): the TypeScript web server from
// packages/server as one function for /rpc (WebSocket and HTTP stream), /health, /login,
// /logout and /account. Landing page and web build are static files on the CDN (vercel.json).
// Settings come from the environment: LEXNAV_SESSION_SECRET, DATABASE_URL (Neon), LEXNAV_ORIGIN.
import { serverFromEnv } from '../packages/server/src/index.ts'

export default serverFromEnv().server
