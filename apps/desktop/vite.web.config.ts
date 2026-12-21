import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { bundledPackages } from './scripts/bundled-packages'

const outDir = resolve('dist/web')
const notices = resolve(outDir, 'drittlizenzen')

// Stable vendor chunks: React and Radix change rarely, so browsers keep them cached across app releases.
function vendorChunk(id: string): string | undefined {
  const path = id.replace(/\\/g, '/')
  if (!path.includes('/node_modules/')) return undefined
  if (/\/node_modules\/(react|react-dom|scheduler)\//.test(path)) return 'react'
  // vaul and cmdk build on Radix; keeping them in 'vendor' would make the two chunks import each other.
  if (/\/node_modules\/(@radix-ui|vaul|cmdk)\//.test(path)) return 'radix'
  return 'vendor'
}

const branding = resolve('../../docs/marketing/assets/web')
const icons = ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']

function pwa(): Plugin {
  let base = '/'
  return {
    name: 'lexnav-pwa',
    apply: 'build',
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml() {
      return [
        { tag: 'link', attrs: { rel: 'manifest', href: base + 'site.webmanifest' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: base + 'apple-touch-icon.png' } },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#1C1C1E' } }
      ]
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        for (const fileName of icons) {
          this.emitFile({ type: 'asset', fileName, source: readFileSync(resolve(branding, fileName)) })
        }
        const manifest = JSON.parse(readFileSync(resolve(branding, 'site.webmanifest'), 'utf8'))
        this.emitFile({
          type: 'asset',
          fileName: 'site.webmanifest',
          source: JSON.stringify({ ...manifest, id: base, start_url: base, scope: base, lang: 'de',
            icons: manifest.icons.map((icon: { src: string }) => ({ ...icon, src: base + icon.src.replace(/^\//, '') }))
          })
        })
        const worker = readFileSync(resolve('web/service-worker.cjs'), 'utf8')
        const hash = createHash('sha256').update(worker).update(base)
        const shell = Object.keys(bundle).sort().map((name) => {
          const file = bundle[name]
          hash.update(name).update(file.type === 'chunk' ? file.code : file.source)
          return name === 'index.html' ? base : base + name
        })
        this.emitFile({
          type: 'asset',
          fileName: 'service-worker.js',
          source: worker.replace('__BUILD__', hash.digest('hex').slice(0, 16))
            .replace('__SHELL__', JSON.stringify(shell))
        })
      }
    }
  }
}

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
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { output: { manualChunks: vendorChunk } }
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: ['.', '../../docs/legal', '../../packages/core/src/runtime/lawcatalog.json'] },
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
    pwa(),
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
