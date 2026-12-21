import { resolve } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'

const rendererHost = process.env.LEXNAV_TEST_HOST

export default defineConfig({
  resolve: {
    alias: { '@': resolve(__dirname, 'src/renderer/src'), '@shared': resolve(__dirname, 'src/shared'), '@legal': resolve(__dirname, '../../docs/legal') }
  },
  server: { fs: { allow: ['.', '../../docs/legal', '../../packages/core/src/runtime/lawcatalog.json'] } },
  test: {
    include: ['test/**/*.test.ts'],
    exclude: rendererHost
      ? configDefaults.exclude
      : configDefaults.exclude,
    environment: rendererHost ? 'jsdom' : 'node',
    setupFiles: rendererHost ? ['test/setup-host.ts'] : [],
    testTimeout: 20000
  }
})
