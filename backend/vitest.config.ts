import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // First import of the app compiles every route; under parallel suites that exceeds 10 s.
    hookTimeout: 30_000,
    include: ['src/**/*.test.ts'],
    setupFiles: ['./src/test-setup.ts'],
  },
});

