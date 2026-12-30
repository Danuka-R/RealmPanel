import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// During development the Vite dev server proxies API + WebSocket traffic to the backend on port 3001.
// In production `npm run build` emits static files to web/dist and the Fastify backend serves them.
const backend = process.env.REALMPANEL_DEV_BACKEND || 'http://localhost:3001';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': {
        target: backend,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
});
