import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach } from 'vitest';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Each test starts with no active tournament (history is append-only, so archive rather than delete).
beforeEach(async () => {
  await env.DB.prepare("UPDATE tournaments SET archived_at = '2000-01-01T00:00:00Z' WHERE archived_at IS NULL").run();
});
