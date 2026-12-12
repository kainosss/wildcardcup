import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: { name: 'engine', include: ['tests/engine/**/*.test.ts', 'tests/web/**/*.test.ts'], environment: 'node' },
      },
      {
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: './wrangler.jsonc' },
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations('./migrations'),
                ENVIRONMENT: 'test',
                ACCESS_TEAM_DOMAIN: 'https://wildcard-test.cloudflareaccess.com',
                ACCESS_AUD: 'test-aud',
                ADMIN_EMAILS: 'organiser@example.com',
              },
            },
          })),
        ],
        test: { name: 'api', include: ['tests/api/**/*.test.ts'], setupFiles: ['tests/api/setup.ts'] },
      },
    ],
  },
});
