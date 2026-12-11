import type { D1Migration } from 'cloudflare:test';

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
      ENVIRONMENT: string;
      ACCESS_TEAM_DOMAIN: string;
      ACCESS_AUD: string;
      ADMIN_EMAILS: string;
    }
  }
}
export {};
