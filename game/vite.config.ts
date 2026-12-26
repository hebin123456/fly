import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// 用 board.svg 的内容哈希做版本号拼到请求地址上，避免浏览器 / CDN 缓存旧棋盘
const boardSvg = readFileSync(new URL('./public/board.svg', import.meta.url));
const boardVer = createHash('sha256').update(boardSvg).digest('hex').slice(0, 8);

export default defineConfig({
  base: './',
  define: { __BOARD_VER__: JSON.stringify(boardVer) },
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 4173, host: '127.0.0.1' },
  // 飞行棋挂在 /fly/ 子路径下，其余站点内容（导航页、五子棋、黑白棋）由 scripts/build-site.mjs 写入 dist/
  build: { target: 'es2020', outDir: 'dist/fly', emptyOutDir: true, sourcemap: false },
});
