import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/live.test.ts'],
    testTimeout: 120000,
    hookTimeout: 60000,
    pool: 'forks',
  },
});
