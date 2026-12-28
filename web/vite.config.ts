import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', sourcemap: false },
  // `npm run dev:web` proxies the API to `wrangler dev` (npm run dev:api).
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
});
