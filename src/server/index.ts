import { createApp } from './app';
import type { Env } from './env';

const handle = createApp();

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handle(request, env);
    // Static assets are normally served before the Worker runs; this is a fallback.
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
