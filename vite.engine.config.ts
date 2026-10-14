import { defineConfig } from 'vite';

/**
 * Сборка ядра смены для сервера: один ESM-модуль без React и DOM.
 *   npm run build:engine  →  server/build/engine.mjs
 */
export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'src/engine/index.ts',
    outDir: 'server/build',
    emptyOutDir: true,
    target: 'node22',
    rollupOptions: { output: { entryFileNames: 'engine.mjs' } }
  }
});
