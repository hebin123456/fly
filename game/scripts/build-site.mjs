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
import { createHash } from 'node:crypto';
import { build, transform } from 'esbuild';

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

// 通用桌子大厅：源码在 src/ui/table-lobby.ts (+ .css)，打成静态模块给 6 个纯静态游戏页面用
await build({
  entryPoints: { tables: path.join(root, 'src/ui/table-lobby.ts') },
  splitting: true,
  chunkNames: '../assets/[name]-[hash]',
  bundle: true,
  minify: true,
  charset: 'utf8',
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  outdir: path.join(dist, 'shared'),
  logLevel: 'warning',
});
// 保留旧的 /shared/ 地址，页面使用内容哈希地址，跨游戏切换时可直接复用浏览器缓存。
const options = { minify: true, charset: 'utf8', target: 'es2020' };
async function sharedAsset(name, ...sources) {
  const file = path.join(dist, 'shared', name);
  if (sources.length) {
    const loader = path.extname(name).slice(1);
    const chunks = await Promise.all(sources.map(file => readFile(file, 'utf8')));
    const { code } = await transform(chunks.join('\n'), { ...options, loader });
    await writeFile(file, code);
  }
  const hash = createHash('sha256').update(await readFile(file)).digest('hex').slice(0, 16);
  const { name: stem, ext } = path.parse(name);
  const asset = `assets/${stem}-${hash}${ext}`;
  await copyFile(file, path.join(dist, asset));
  return '../' + asset;
}
await mkdir(path.join(dist, 'assets'), { recursive: true });
const lobbyJS = await sharedAsset('tables.js');
const lobbyCSS = await sharedAsset('tables.css', path.join(root, 'src/ui/table-lobby.css'), path.join(root, 'src/ui/board-depth.css'));
const militaryJS = await sharedAsset('military.js', path.join(site, 'shared/military.js'));

async function optimizePage(html, game) {
  const style = html.match(/<style>([\s\S]*?)<\/style>/);
  const scripts = [...html.matchAll(/<script( type="module")?>([\s\S]*?)<\/script>/g)];
  if (!style || !scripts.length) throw new Error(`无法处理 ${game || '首页'} 的内联样式或脚本`);
  const css = await transform(style[1], { ...options, loader: 'css' });
  // 用回调替换，避免代码里的 $& 等字符串被当作 replace 模式。
  html = html.replace(style[0], () => `<style>${css.code}</style>`);
  const dependencies = [];
  for (const [tag, module, source] of scripts) {
    let code = source;
    for (const [name, url] of [['tables', lobbyJS], ['military', militaryJS]]) {
      const original = `../shared/${name}.js`;
      if (!code.includes(original)) continue;
      dependencies.push(url);
      code = code.replaceAll(original, url);
    }
    const js = await transform(code, { ...options, format: module ? 'esm' : 'iife' });
    html = html.replace(tag, () => `<script${module || ''}>${js.code}</script>`);
  }
  if (!game) return html;
  const preload = dependencies.map(url => `<link rel="modulepreload" href="${url}" />`).join('\n');
  return html.replace('<link rel="stylesheet" href="../shared/tables.css" />',
    `${preload}\n<link rel="stylesheet" href="${lobbyCSS}" />`);
}

// Vite 入口与静态游戏共享同一组站点图标。重复组装 dist 时避免重复插入。
const icons = `<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />`;
for (const dir of ['', 'fly', 'gomoku', 'reversi', ...STATIC_GAMES]) {
  const file = path.join(dist, dir, 'index.html');
  let html = await readFile(file, 'utf8');
  if (!dir || STATIC_GAMES.includes(dir)) html = await optimizePage(html, dir);
  if (!html.includes(icons)) html = html.replace('</head>', icons + '\n</head>');
  // 普通进大厅时，公开桌况和脚本一起加载。邀请、续座与手柄有独立的入座流程。
  if (dir && !html.includes('window.__firstTables')) {
    const early = `<script>try{if(!location.search&&!sessionStorage.getItem('tbl_session_${dir}'))window.__firstTables=fetch('/api/tables?game=${dir}',{signal:AbortSignal.timeout?.(10000)}).catch(()=>null)}catch{}</script>`;
    html = html.replace('</title>', '</title>\n' + early);
  }
  await writeFile(file, html);
}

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
