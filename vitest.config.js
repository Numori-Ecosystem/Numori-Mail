import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

const __dirname = import.meta.dirname

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./test/setup.js'],
    include: ['**/__tests__/**/*.test.{js,ts}'],
    exclude: ['**/node_modules/**', '.nuxt/**', '.output/**'],
  },
  resolve: {
    alias: {
      // Nuxt 4 layout: `~` and `@` point at app/, `~~` at the project root.
      '~~': resolve(__dirname, '.'),
      '~': resolve(__dirname, 'app'),
      '@': resolve(__dirname, 'app'),
    },
  },
})
