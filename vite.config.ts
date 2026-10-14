/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false
  },
  // Сервер LineOps (npm run server): вход, журнал, вызовы на телефоны инженеров.
  // Без него сайт работает как раньше — приложение само проверяет, отвечает ли сервер.
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true }
    }
  },
  // Тесты только из этого репозитория: вспомогательные worktree (.claude/) не подхватываются
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**']
  }
});
