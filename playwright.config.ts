import { defineConfig } from '@playwright/test';

const database = process.env.TEST_DATABASE_URL;
const redis = process.env.TEST_REDIS_URL;
const api = 'http://127.0.0.1:45611';
const origin = 'http://127.0.0.1:45612';

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: origin,
    channel: process.env.PLAYWRIGHT_EDGE === '1' ? 'msedge' : undefined,
  },
  webServer: database && redis ? [
    {
      command: 'pnpm api',
      url: api + '/api/v1/system/health',
      env: {
        DATABASE_URL: database, REDIS_URL: redis, API_PORT: '45611', API_HOST: '127.0.0.1',
        APP_KEY: Buffer.alloc(32, 7).toString('base64'), PUBLIC_ORIGIN: origin,
        STORAGE_DRIVER: 'local', STORAGE_ROOT: '.storage/browser-test',
        BOOTSTRAP_EMAIL: 'integration-admin@deploy.test', BOOTSTRAP_PASSWORD: 'integration-only-strong-password',
      },
      timeout: 45000,
    },
    {
      command: 'pnpm --filter @560/web dev --hostname 127.0.0.1 --port 45612',
      url: origin,
      env: { API_ORIGIN: api, NEXT_TELEMETRY_DISABLED: '1' },
      timeout: 60000,
    },
  ] : [],
});
