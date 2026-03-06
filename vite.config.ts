import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const devProxyTarget = (process.env.VITE_DEV_PROXY_TARGET || process.env.HUB_BASE_URL || 'http://127.0.0.1:3001').trim();

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': {
        target: devProxyTarget,
        changeOrigin: true,
        secure: true,
      },
    },
  },
});
