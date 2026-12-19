import { defineConfig } from '@playwright/test';
const port = process.env.WSI_TEST_PORT || '8012';
export default defineConfig({
  testDir: './tests/browser', timeout: 60_000, workers: 1,
  use: { baseURL: `http://localhost:${port}`, channel: process.env.WSI_TEST_BROWSER || 'chrome', headless: true, viewport: { width: 1440, height: 1100 } },
  webServer: { command: `node${process.env.WSI_CLOUD_TEST === '1' ? ' --env-file=.env' : ''} server/index.js${process.env.WSI_TEST_DEV === '1' ? ' --dev' : ''}`, url: `http://localhost:${port}/api/health`, reuseExistingServer: process.env.WSI_TEST_REUSE_SERVER === '1', env: { PORT: port, HOST: '127.0.0.1' } },
});
