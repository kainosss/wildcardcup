import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The SPA is built as static assets into dist/client; the Worker (wrangler.jsonc) serves
// them alongside /api. In development, Vite proxies /api to `wrangler dev` on port 8787.
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/client', emptyOutDir: true, sourcemap: false },
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
});
