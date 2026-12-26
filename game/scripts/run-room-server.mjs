/** 本机起带房间 API 的完整服务器：DIST_DIR=game/dist，PORT 默认 5123 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.resolve(here, '../../deploy/fly/server.mjs');
const dist = path.resolve(here, '../dist');
const child = spawn(process.execPath, [server], {
  stdio: 'inherit',
  env: { ...process.env, DIST_DIR: dist, PORT: process.env.PORT || '5123', HOST: process.env.HOST || '127.0.0.1' },
});
child.on('exit', (code) => process.exit(code ?? 0));
