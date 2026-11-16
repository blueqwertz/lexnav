import { createReadStream, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { bundledPackages } from './scripts/bundled-packages'

const outDir = resolve('dist/web')
const notices = resolve(outDir, 'drittlizenzen')

export default defineConfig(({ command }) => ({
  root: resolve('src/renderer'),
  publicDir: false,
  resolve: {
    alias: {
      '@': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
      '@legal': resolve('../../docs/legal')
    }
  },
  css: { postcss: resolve('.') },
  build: { outDir, emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: ['.', '../../docs/legal'] },
    proxy: {
      '/account': process.env.LEXNAV_WEB_DEV_CORE ?? 'http://127.0.0.1:8080',
      '/rpc': {
        target: process.env.LEXNAV_WEB_DEV_CORE ?? 'http://127.0.0.1:8080',
        ws: true
      }
    }
  },
  plugins: [
    react(),
    bundledPackages('web', resolve('dist/web-bundled-packages.json')),
    {
      name: 'lexnav-web-html',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          // The React refresh preamble is inline in dev. Production uses only bundled scripts.
          return command === 'serve'
            ? html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
            : html.replace("connect-src 'self' ws:", "connect-src 'self'")
        }
      },
      configureServer(server) {
        server.middlewares.use('/drittlizenzen', (_req, res) => {
          if (!existsSync(notices)) {
            res.statusCode = 404
            res.end('Drittlizenzen erzeugen: pnpm build:web')
            return
          }
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          createReadStream(notices).on('error', () => res.destroy()).pipe(res)
        })
      }
    }
  ]
}))
