/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';

/** Версия сборки: в Docker приходит аргументом (CI), локально — хеш коммита */
function appVersion(): string {
  if (process.env.LINEOPS_VERSION) return process.env.LINEOPS_VERSION;
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'dev';
  }
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion())
  },
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: process.env.LINEOPS_OFFLINE ? {} : {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/@noble/curves') || id.includes('node_modules/@noble/hashes') || id.includes('node_modules/@noble/ciphers')) {
            return 'vendor-noble';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'vendor-lucide';
          }
          if (id.includes('node_modules/qrcode-generator') || id.includes('node_modules/jsqr')) {
            return 'vendor-qr';
          }
        }
      }
    }
  },
  // Сервер LineOps (npm run server): вход, журнал, вызовы на телефоны инженеров.
  // Без него сайт работает как раньше — приложение само проверяет, отвечает ли сервер.
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true }
    }
  },
  preview: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true }
    }
  },
  // Тесты только из этого репозитория: вспомогательные worktree (.claude/) не подхватываются
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**'],
    // Часть сценариев форматирует время через toLocaleTimeString и зависит от пояса машины.
    // Фиксируем пояс разработчика (МСК), чтобы golden-фикстуры совпадали и в UTC-раннерах CI.
    env: { TZ: 'Europe/Moscow' }
  }
});
