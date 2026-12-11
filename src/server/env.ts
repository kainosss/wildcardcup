export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  /** "production" | "development" | "test". Anything other than "development" disables the local login bypass. */
  ENVIRONMENT: string;
  /** e.g. https://<team>.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN: string;
  /** Application Audience (AUD) tag of the Access application. */
  ACCESS_AUD: string;
  /** Comma-separated organiser email allow-list. */
  ADMIN_EMAILS: string;
  /** Local development only (from .dev.vars). */
  DEV_ADMIN_EMAIL?: string;
}
