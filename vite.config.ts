import { defineConfig } from 'vite'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectDirectory = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  root: resolve(projectDirectory, 'src'),
  base: './',
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    outDir: resolve(projectDirectory, 'dist'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  test: {
    root: projectDirectory,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
})
