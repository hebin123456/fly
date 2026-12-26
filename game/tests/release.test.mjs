// 使用短时间窗口验证真实房间 API、SSE 和桌号复用，不依赖浏览器关闭回调。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const port = 18000 + Math.floor(Math.random() * 5000);
const base = `http://127.0.0.1:${port}`;
const rematch = 750;
const abandoned = 1500;
const server = spawn(process.execPath, [fileURLToPath(new URL('../../deploy/fly/server.mjs', import.meta.url))], {
  env: {
    ...process.env, DIST_DIR: fileURLToPath(new URL('../dist', import.meta.url)),
    PORT: String(port), HOST: '127.0.0.1', REMATCH_MS: String(rematch),
    ABANDONED_TABLE_MS: String(abandoned), OFFLINE_TAKEOVER_MS: '250',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
});
before(async () => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await fetch(base + '/healthz').catch(() => null))?.ok) return;
    await sleep(50);
  }
  throw new Error('服务器未就绪');
});
after(() => server.kill());

async function api(path, body) {
  const res = await fetch(base + '/api/tables' + path, body && {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  });
  const result = await res.json();
  assert.equal(res.status, 200, JSON.stringify(result.error));
  return result;
}
async function start(game, id) {
  const path = `/${game}/${id}`;
  const {token, room} = await api(path + '/sit', {});
  const act = (action, params = {}) => api(path + '/action', {token, action, ...params});
  const connect = async () => {
    const ac = new AbortController();
    const res = await fetch(base + '/api/tables' + path + '/events?token=' + token, {signal: ac.signal});
    assert.equal(res.status, 200);
    return () => ac.abort();
  };
  const disconnect = await connect();
  for (const seat of Object.keys(room.seats)) {
    if (seat !== room.mySeat) await act('set-ai', {seat, difficulty: 'easy'});
  }
  await act('start');
  return {path, token, act, connect, disconnect};
}
const table = async (game, id) => (await api('?game=' + game)).tables[id - 1];
const endings = {
  fly: null, gomoku: null, reversi: null, army: {over: true}, siguo: {over: true},
  sanguo: {over: true}, jungle: {over: true, winner: null}, checkers: {winner: 'red'},
  tictactoe: {winner: 'draw'},
};

for (const [game, ending] of Object.entries(endings)) {
  test(game + ' 终局自动释放在线桌并清空密码、座位和会话', async () => {
    const {path, token, act, disconnect} = await start(game, 1);
    await act('set-password', {password: '1234'});
    if (game === 'siguo') {
      const partial = await act('publish', {views: {_spec: {out: {south: true}, over: false}}});
      assert.equal(partial.room.releaseAt, 0);
    }
    const {room} = ending ? await act('publish', {views: {_spec: ending}}) : await act('resign');
    assert.ok(room.releaseAt > Date.now());
    assert.equal((await table(game, 1)).releaseAt, room.releaseAt);
    assert.ok(!(await api('')).tables.some(t => t.game === game && t.table === 1));
    if (ending) {
      const late = await act('publish', {views: {_spec: {over: false}}});
      assert.equal(late.room.releaseAt, room.releaseAt);
      assert.deepEqual(late.room.state, ending);
    }
    await sleep(rematch + 100);
    const empty = await table(game, 1);
    assert.equal(empty.occupied, 0);
    assert.ok(!empty.hasPassword && !empty.started);
    const fresh = await api(path + '/sit', {});
    assert.ok(fresh.room.isHost && !fresh.room.state);
    assert.equal((await fetch(base + '/api/tables' + path + '/state?token=' + token)).status, 401);
    disconnect();
  });
}

test('再来一局取消旧局的回收任务，结束后房主离开立即清桌', async () => {
  const {act, path, disconnect} = await start('gomoku', 2);
  await api(path + '/sit', {mode: 'watch'});
  await act('resign');
  const {room} = await act('again');
  assert.equal(room.releaseAt, 0);
  await sleep(rematch + 100);
  assert.ok((await table('gomoku', 2)).started);
  await act('resign');
  await act('leave');
  assert.equal((await table('gomoku', 2)).occupied, 0);
  disconnect();
});

test('离线时电脑代走、旁观者在线或入座后从未连接，均不会无限占桌', async () => {
  const host = await start('gomoku', 3);
  const viewer = await api(host.path + '/sit', {mode: 'watch'});
  const stream = await fetch(base + '/api/tables' + host.path + '/events?token=' + viewer.token);
  host.disconnect();
  await api('/army/3/sit', {});
  const relay = await start('siguo', 3);
  relay.disconnect();
  const back = await start('reversi', 3);
  back.disconnect();
  await sleep(450);
  const disconnect = await back.connect();
  await sleep(abandoned);
  for (const g of ['army', 'siguo', 'gomoku']) assert.equal((await table(g, 3)).occupied, 0);
  assert.ok((await table('reversi', 3)).started);
  assert.match(await stream.text(), /room-closed/);
  disconnect();
});
