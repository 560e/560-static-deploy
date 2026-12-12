import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'tests/browser/**'],
    // The integration suites share one database, including global login settings.
    fileParallelism: !process.env.TEST_DATABASE_URL || !process.env.TEST_REDIS_URL,
  },
});
