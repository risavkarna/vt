import { defineConfig } from 'vitest/config';

// Local time in these tests is Nepal time, as in TApp's (apps/tapp/vitest.config.mts).
process.env.TZ = 'Asia/Kathmandu';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    globals: false,
  },
});
