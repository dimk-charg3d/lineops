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
  // Тесты только из этого репозитория: вспомогательные worktree (.claude/) не подхватываются
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**']
  }
});
