/**
 * 组装整站构建产物 game/dist：
 *   dist/index.html        游戏导航（棋类大厅）
 *   dist/fly/              飞行棋（Vite 已输出到 dist/fly）
 *   dist/gomoku/           五子棋（vite.games.config.ts 打包，入口 gomoku/index.html）
 *   dist/reversi/          黑白棋（vite.games.config.ts 打包，入口 reversi/index.html）
 *   dist/army/             军棋（纯静态 site/army/index.html）
 *   dist/checkers/         跳棋（纯静态 site/checkers/index.html）
 *   dist/jungle/           斗兽棋（纯静态 site/jungle/index.html）
 *   dist/sanguo/           三国军棋（纯静态 site/sanguo/index.html）
 *   dist/siguo/            四国军棋（纯静态 site/siguo/index.html）
 *   dist/tictactoe/        井字棋（纯静态 site/tictactoe/index.html）
 *   dist/shared/           各游戏共用的桌子大厅：tables.js（table-lobby.ts 打包）+ tables.css
 *   dist/server/core.mjs   规则引擎 Node 版打包（房间模式用）
 */
import { cp, rm, mkdir, stat, copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const site = path.join(root, 'site');
const dist = path.join(root, 'dist');

// 导航页与各静态游戏来自 site/；五子棋 / 黑白棋已改由 vite.games.config.ts 打包到 dist/gomoku、dist/reversi
const STATIC_GAMES = ['army', 'checkers', 'jungle', 'siguo', 'sanguo', 'tictactoe'];
const PAGES = ['index.html', ...STATIC_GAMES, 'favicon.svg', 'favicon.ico', 'apple-touch-icon.png'];
// 旧版本飞行棋直接放在 dist 根目录，换到 /fly/ 后遗留的 board.svg 要清掉
const LEGACY = ['board.svg', 'shared'];

for (const name of [...PAGES, ...LEGACY]) {
  await rm(path.join(dist, name), { recursive: true, force: true });
}
await mkdir(dist, { recursive: true });
await mkdir(path.join(dist, 'shared'), { recursive: true });

for (const name of PAGES) {
  const from = path.join(site, name);
  const info = await stat(from).catch(() => null);
  if (!info) {
    throw new Error(`[build-site] 缺少 ${path.relative(root, from)}`);
  }
  await cp(from, path.join(dist, name), { recursive: true });
}

// Vite 入口与静态游戏共享同一组站点图标。重复组装 dist 时避免重复插入。
const icons = `<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />`;
for (const dir of ['', 'fly', 'gomoku', 'reversi', ...STATIC_GAMES]) {
  const file = path.join(dist, dir, 'index.html');
  const html = await readFile(file, 'utf8');
  if (!html.includes(icons)) await writeFile(file, html.replace('</head>', icons + '\n</head>'));
}

// 通用桌子大厅：源码在 src/ui/table-lobby.ts (+ .css)，打成静态模块给 6 个纯静态游戏页面用
await build({
  entryPoints: [path.join(root, 'src/ui/table-lobby.ts')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  outfile: path.join(dist, 'shared/tables.js'),
  logLevel: 'warning',
});
await copyFile(path.join(site, 'shared/military.js'), path.join(dist, 'shared/military.js'));
await copyFile(path.join(root, 'src/ui/table-lobby.css'), path.join(dist, 'shared/tables.css'));

await build({
  entryPoints: [path.join(root, 'src/core/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2020',
  outfile: path.join(dist, 'server/core.mjs'),
  logLevel: 'warning',
});

console.log('[build-site] dist/{index.html, fly, gomoku, reversi, army, checkers, jungle, siguo, sanguo, tictactoe, shared, server/core.mjs} 就绪');
