// Production entry used when static files are bundled into the Worker itself
// (scripts/embed-assets.mjs). Same API; files are served from memory with the same
// headers as public/_headers. Unknown non-API paths get index.html (single-page app).
import { createApp } from './app';
import type { Env } from './env';

export interface EmbeddedFile {
  type: string;
  body: string;
}

export function embeddedWorker(files: Record<string, EmbeddedFile>, headers: Record<string, string>) {
  const handle = createApp();
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/api/')) return handle(request, env);
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers });
      const exact = files[url.pathname];
      const file = exact ?? files['/index.html']!;
      const hashed = !!exact && url.pathname.startsWith('/assets/');
      return new Response(request.method === 'HEAD' ? null : file.body, {
        status: 200,
        headers: {
          ...headers,
          'Content-Type': file.type,
          'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
        },
      });
    },
  };
}
