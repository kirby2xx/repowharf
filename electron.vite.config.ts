import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: { build: { externalizeDeps: { exclude: ['yauzl', 'pend', 'buffer-crc32'] }, rollupOptions: { external: ['node:sqlite'] } } },
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } } },
  renderer: { plugins: [react()], build: { chunkSizeWarningLimit: 2000 } }
})
