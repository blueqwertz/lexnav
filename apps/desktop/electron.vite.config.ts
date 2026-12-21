import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { bundledPackages } from './scripts/bundled-packages'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), bundledPackages('main')],
    resolve: { alias: { '@shared': resolve('src/shared') } },
    // the core runs in a worker thread: its own entry next to index.js
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts'), 'core-worker': resolve('src/main/core-worker.ts') } } }
  },
  preload: {
    plugins: [externalizeDepsPlugin(), bundledPackages('preload')],
    resolve: { alias: { '@shared': resolve('src/shared') } },
    // sandboxed preload: one CommonJS file
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].js' } } }
  },
  renderer: {
    resolve: {
      alias: { '@': resolve('src/renderer/src'), '@shared': resolve('src/shared'), '@legal': resolve('../../docs/legal') }
    },
    // The renderer imports licence text and the shared law catalogue.
    server: { fs: { allow: ['.', '../../docs/legal', '../../packages/core/src/runtime/lawcatalog.json'] } },
    plugins: [react(), bundledPackages('renderer')]
  }
})
