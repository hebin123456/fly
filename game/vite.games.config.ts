import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

/**
 * 五子棋 / 黑白棋页面构建：两个多页入口都输出到 dist/（dist/gomoku/index.html、dist/reversi/index.html），
 * 与飞行棋（vite.config.ts → dist/fly）分开构建，互不覆盖。
 */
export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: false,
    rollupOptions: {
      input: {
        gomoku: fileURLToPath(new URL('./gomoku/index.html', import.meta.url)),
        reversi: fileURLToPath(new URL('./reversi/index.html', import.meta.url)),
      },
    },
  },
});
