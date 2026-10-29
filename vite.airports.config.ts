import { defineConfig } from 'vite';

/**
 * Скрипт выкачивания аэропортов (scripts/airports/fetch.ts) использует те же TypeScript-модули, что и сайт.
 * Собирается в один модуль для Node и запускается: npm run airports:fetch
 */
export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'scripts/airports/fetch.ts',
    outDir: 'scripts/airports/build',
    emptyOutDir: true,
    target: 'node22',
    rollupOptions: { output: { entryFileNames: 'fetch.mjs' } }
  }
});
