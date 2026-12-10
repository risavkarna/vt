import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    globals: false,
    // The differential runner starts daemons as child processes.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
