/**
 * 把 TypeScript 规则引擎（src/core）打成单文件 ESM，供 Node 服务器做房间模式的权威校验：
 *   dist/server/core.mjs
 */
import { build } from 'esbuild';

await build({
  entryPoints: ['src/core/index.ts'],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2020',
  outfile: 'dist/server/core.mjs',
  logLevel: 'warning',
});
console.log('[build-core] dist/server/core.mjs');
