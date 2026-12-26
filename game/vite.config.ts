import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 4173, host: '127.0.0.1' },
  // 飞行棋挂在 /fly/ 子路径下，其余站点内容（导航页、五子棋、黑白棋）由 scripts/build-site.mjs 写入 dist/
  build: { target: 'es2020', outDir: 'dist/fly', emptyOutDir: true, sourcemap: false },
});
