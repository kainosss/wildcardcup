import { defineConfig, devices } from '@playwright/test';

// Browser tests run the real Worker + local D1 (fresh database each run) via wrangler dev.
// Nothing here talks to Cloudflare. Build first: `npm run build`.
const PORT = Number(process.env.E2E_PORT ?? 8788);

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1, // one shared local database; each test starts by archiving the previous tournament
  timeout: 60_000,
  reporter: [['list']],
  use: {
    ...devices['Pixel 7'],
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
  },
  webServer: {
    command: 'scripts/e2e-server.sh',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 90_000,
    env: { E2E_PORT: String(PORT) },
  },
});
