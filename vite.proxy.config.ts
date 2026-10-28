import { defineConfig } from 'vite';
import path from 'node:path';

const empty = path.resolve(__dirname, 'server/proxy/empty.mjs');

/**
 * Сборка узла LineProxy: один файл без зависимостей, который кладётся на VPS.
 *   npm run build:proxy  →  dist-proxy/lineproxy.mjs
 */
export default defineConfig({
  publicDir: false,
  // Нативные ускорители ws в одном файле не нужны: заглушка + отключение через env (server/proxy/env.mjs)
  resolve: { alias: { bufferutil: empty, 'utf-8-validate': empty } },
  ssr: { noExternal: true },
  build: {
    ssr: 'server/proxy/cli.mjs',
    outDir: 'dist-proxy',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'lineproxy.mjs' } }
  }
});
