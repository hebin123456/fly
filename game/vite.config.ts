import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// 生产版本预加载带内容哈希的棋盘，保证预加载与 BoardView 使用相同地址。
const boardSvg = readFileSync(new URL('./public/board.svg', import.meta.url));
const boardVer = createHash('sha256').update(boardSvg).digest('hex').slice(0, 16);
const boardFile = `assets/board-${boardVer}.svg`;

export default defineConfig({
  base: './',
  define: { __BOARD_FILE__: JSON.stringify(boardFile) },
  plugins: [{
    name: 'preload-board',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: boardFile, source: boardSvg });
    },
    transformIndexHtml() {
      return [{ tag: 'link', attrs: { rel: 'preload', as: 'fetch', href: './' + boardFile, crossorigin: 'anonymous' } }];
    },
  }],
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 4173, host: '127.0.0.1' },
  // 飞行棋挂在 /fly/ 子路径下，其余站点内容（导航页、五子棋、黑白棋）由 scripts/build-site.mjs 写入 dist/
  build: { target: 'es2020', outDir: 'dist/fly', emptyOutDir: true, sourcemap: false },
});
