import { defineConfig } from 'vitest/config'

// Config aparte de vite.config.ts para que los tests no carguen el plugin de la PWA.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
