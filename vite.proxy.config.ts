import { defineConfig } from 'vite';

/**
 * Сборка узла LineProxy: один файл без зависимостей, который кладётся на VPS.
 *   npm run build:proxy  →  dist-proxy/lineproxy.mjs
 */
export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true, external: ['bufferutil', 'utf-8-validate'] },
  build: {
    ssr: 'server/proxy/cli.mjs',
    outDir: 'dist-proxy',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'lineproxy.mjs' } }
  }
});
