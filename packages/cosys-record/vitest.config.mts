import { defineConfig } from 'vitest/config';

// The local-time rules and the tests that check them are written in Nepal time, as TApp's and
// `@tapp/record`'s are. Set before the workers start.
process.env.TZ = 'Asia/Kathmandu';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    globals: false,
  },
});
