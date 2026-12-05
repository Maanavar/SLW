import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Every suite shares one database and the backup suite wipes all of it, so files must not
    // overlap. Run in parallel they pass or fail depending on timing.
    fileParallelism: false,
    // First import of the app compiles every route; under parallel suites that exceeds 10 s.
    hookTimeout: 30_000,
    include: ['src/**/*.test.ts'],
    setupFiles: ['./src/test-setup.ts'],
  },
});

