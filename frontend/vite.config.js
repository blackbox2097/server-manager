import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'fs';

// SM_VERSION_V1: verzija se cita iz backend/app/version.py (jedini izvor)
const APP_VERSION = (readFileSync(new URL('../backend/app/version.py', import.meta.url), 'utf8')
  .match(/__version__\s*=\s*"([^"]+)"/) || [])[1] || 'dev';

// I18N_V1: katalog tekstova stanja/upozorenja -- isti fajl koristi backend (app/services/i18n.py)
const STATUS_MESSAGES = readFileSync(new URL('../backend/app/status_messages.json', import.meta.url), 'utf8');

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION), __STATUS_MESSAGES__: STATUS_MESSAGES },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/ws':  { target: 'ws://localhost:3000', ws: true },
    },
  },
  build: {
    outDir:    'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor:   ['react', 'react-dom', 'react-router-dom'],
          charts:   ['recharts'],
          ui:       ['lucide-react'],
        },
      },
    },
  },
});
