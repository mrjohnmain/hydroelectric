import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.ts'],
    // The dev-API plugin loads server code through tsx, which confuses merged coverage: run it on its own (npm run test:devapi).
    exclude: process.env.DEVAPI ? [] : ['**/node_modules/**', 'test/devapi.test.ts'],
    // test/server/setup.ts loads test/setup.ts only when a DOM exists (server tests run in node).
    setupFiles: ['test/server/setup.ts'],
    environmentMatchGlobs: [['test/server/**', 'node']],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'server/**/*.ts', 'build-tools/**/*.ts'],
      exclude: ['src/vite-env.d.ts', 'server/main.ts', 'build-tools/devapi.ts'],
      reporter: ['text', 'text-summary', 'html'],
      thresholds: { statements: 99, lines: 99, functions: 99, branches: 95 },
    },
  },
});
