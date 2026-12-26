/**
 * 手机手柄配对 / 控制 / 连接态 的服务端回归测试：
 *   node tests/controller.test.mjs
 * 自己拉起 deploy/fly/server.mjs（短参数：OFFLINE_TAKEOVER_MS / CONTROL_CODE_TTL_MS）。
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(here, '../../deploy/fly/server.mjs');
const distDir = path.resolve(here, '../dist');
const PORT = 6000 + Math.floor(Math.random() * 150);
const BASE = `http://127.0.0.1:${PORT}`;
const OFFLINE = 750;
const CODE_TTL = 1300;
const TURN = 20000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${name} ${extra ? String(extra).slice(0, 500) : ''}`);
  }
}

const child = spawn(process.execPath, [serverPath], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    DIST_DIR: distDir,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    TURN_LIMIT_MS: String(TURN),
    OFFLINE_TAKEOVER_MS: String(OFFLINE),
    DISCONNECT_GRACE_MS: '9000',
    CONTROL_CODE_TTL_MS: String(CODE_TTL),
  },
});
child.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

async function waitServer() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(BASE + '/healthz');
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await sleep(100);
  }
  throw new Error('服务器未就绪');
}
async function api(method, p, body) {
  const r = await fetch(BASE + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}
const sit = (game, table, extra = {}) => api('POST', `/api/tables/${game}/${table}/sit`, { name: '玩家', ...extra });
const act = (game, table, token, action, extra = {}) =>
  api('POST', `/api/tables/${game}/${table}/action`, { token, action, ...extra });
const pair = (game, table, token) => api('POST', `/api/tables/${game}/${table}/control/pair`, { token });
const claim = (game, table, code, name = '手机手柄') =>
  api('POST', `/api/tables/${game}/${table}/control/claim`, { code, name });
const stateOf = async (game, table, token) => {
  const r = await api('GET', `/api/tables/${game}/${table}/state?token=${encodeURIComponent(token)}`);
  return { status: r.status, room: r.body.room };
};

/** 打开 SSE 并收集消息（Node 原生 fetch 流） */
function openSse(game, table, token) {
  const ctrl = new AbortController();
  const messages = [];
  const waiters = [];
  const ready = (async () => {
    const res = await fetch(`${BASE}/api/tables/${game}/${table}/events?token=${encodeURIComponent(token)}`, {
      signal: ctrl.signal,
      headers: { Accept: 'text/event-stream' },
    });
    if (!res.ok || !res.body) throw new Error('SSE 连接失败 ' + res.status);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            for (const line of chunk.split('\n')) {
              if (!line.startsWith('data:')) continue;
              try {
                const msg = JSON.parse(line.slice(5).trim());
                messages.push(msg);
                for (const w of [...waiters]) {
                  if (w.pred(msg)) {
                    waiters.splice(waiters.indexOf(w), 1);
                    w.resolve(msg);
                  }
                }
              } catch {
                /* ignore */
              }
            }
          }
        }
      } catch {
        /* aborted */
      }
    })();
  })();
  return {
    ready,
    messages,
    waitFor(pred, timeout = 4000) {
      const found = messages.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) waiters.splice(i, 1);
          resolve(null);
        }, timeout);
      });
    },
    close() {
      ctrl.abort();
    },
  };
}

try {
  const hz = await waitServer();
  check('服务器启动', hz.ok && hz.roomReady === true);

  // ================================================================ 配对码生命周期
  console.log('配对码');
  let r = await sit('gomoku', 1, { name: '电脑端甲', mode: 'watch' });
  const watcher = r.body.token;
  r = await pair('gomoku', 1, watcher);
  check('观战 / 未入座不能配对手机手柄', r.status === 409, JSON.stringify(r.body));

  r = await sit('gomoku', 1, { name: '电脑端甲' });
  const host = r.body.token;
  check('房主坐到黑方', r.body.room.mySeat === 'black' && r.body.room.isHost === true);
  r = await pair('gomoku', 1, host);
  const p1 = r.body;
  check(
    '已入座玩家生成 6 位配对码与扫码路径',
    r.status === 200 && /^[A-Z2-9]{6}$/.test(p1.code) && p1.path === `/gomoku/?control=${p1.code}&table=1` && p1.ttlMs === CODE_TTL && p1.seat === 'black',
    JSON.stringify(p1),
  );
  r = await pair('gomoku', 1, host);
  const p2 = r.body;
  r = await claim('gomoku', 1, p1.code);
  check('重新生成后旧配对码失效', r.status === 410, JSON.stringify(r.body));

  r = await claim('gomoku', 1, 'ZZZZZZ');
  check('错误配对码被拒绝', r.status === 410);
  r = await claim('gomoku', 1, p2.code, '甲的手机');
  const ctrl = r.body.token;
  check(
    '正确配对码换取手柄 token，绑定同一座位且不占座',
    r.status === 200 && !!ctrl && r.body.room.isController === true && r.body.room.mySeat === 'black' && r.body.room.seats.black.mine === true && r.body.room.controllers.length === 1,
    JSON.stringify(r.body.room),
  );
  r = await claim('gomoku', 1, p2.code);
  check('配对码只能用一次', r.status === 410);

  // 配对码过期
  r = await sit('gomoku', 2, { name: '过期测试' });
  const host2 = r.body.token;
  const pOld = (await pair('gomoku', 2, host2)).body;
  await sleep(CODE_TTL + 150);
  r = await claim('gomoku', 2, pOld.code);
  check('配对码过期后不能领取', r.status === 410 && JSON.stringify(r.body).includes('过期'), JSON.stringify(r.body));
  const pNew = (await pair('gomoku', 2, host2)).body;
  r = await claim('gomoku', 2, pNew.code);
  check('过期后重新生成的配对码仍可使用', r.status === 200);
  const oldPad = r.body.token;
  const oldCode = (await pair('gomoku', 2, host2)).body.code;
  await act('gomoku', 2, host2, 'sit-seat', { seat: 'white' });
  check('换座后原手柄失效', (await stateOf('gomoku', 2, oldPad)).status === 401);
  check('换座后原二维码无效', (await claim('gomoku', 2, oldCode)).status === 410);
  await act('gomoku', 2, host2, 'close');

  // ================================================================ 手柄权限与 auth 走子
  console.log('手柄权限与走子');
  r = await act('gomoku', 1, ctrl, 'start');
  check('手柄不能代房主开始游戏', r.status === 403);
  r = await act('gomoku', 1, ctrl, 'set-rules', { rules: { renju: false } });
  check('手柄不能修改规则', r.status === 403);
  r = await act('gomoku', 1, ctrl, 'sit-seat', { seat: 'white' });
  check('手柄不能换座位', r.status === 403);
  r = await act('gomoku', 1, ctrl, 'close');
  check('手柄不能关闭桌子', r.status === 403);
  r = await act('gomoku', 1, host, 'set-ai', { seat: 'white', difficulty: 'easy' });
  check('房主给白方加电脑', r.status === 200);
  r = await act('gomoku', 1, host, 'start');
  check('房主开局', r.status === 200 && r.body.room.started === true);

  const hostSse = openSse('gomoku', 1, host);
  const ctrlSse = openSse('gomoku', 1, ctrl);
  await Promise.all([hostSse.ready, ctrlSse.ready]);
  await sleep(120);
  let st = await stateOf('gomoku', 1, host);
  check('PC 视图看到手柄在线且座位在线', st.room.controllers[0]?.connected === true && st.room.seats.black.connected === true, JSON.stringify(st.room.controllers));
  st = await stateOf('gomoku', 1, ctrl);
  check('手柄视图 isController=true 且共享服务端对局状态', st.status === 200 && st.room.isController === true && !!st.room.state && st.room.state.turn === 'black');

  r = await act('gomoku', 1, ctrl, 'move', { move: { r: 7, c: 7 } });
  check('手柄在五子棋直接落子（服务端权威）', r.status === 200 && r.body.room.state.moves.length === 1 && r.body.room.state.moves[0].color === 'black' && r.body.room.state.moves[0].r === 7 && r.body.room.state.moves[0].c === 7, JSON.stringify(r.body?.room?.state?.moves));
  const ctrlMoveEv = await hostSse.waitFor((m) => (m.events || []).some((e) => e.type === 'move' && e.r === 7 && e.c === 7));
  check('PC 端收到手柄落子的实时事件', !!ctrlMoveEv);
  await sleep(700);
  st = await stateOf('gomoku', 1, host);
  check('电脑白方随后应手', st.room.state.moves.length >= 2, JSON.stringify(st.room.state.moves));
  r = await act('gomoku', 1, ctrl, 'publish', { views: {} });
  check('手柄不能伪造 relay 发布状态', r.status === 400 || r.status === 403);

  // ================================================================ relay 游戏：手柄 intent
  console.log('手柄中继 intent');
  r = await sit('tictactoe', 1, { name: '井字棋房主' });
  const ttHost = r.body.token;
  const ttPair = (await pair('tictactoe', 1, ttHost)).body;
  const ttCtrl = (await claim('tictactoe', 1, ttPair.code)).body.token;
  await act('tictactoe', 1, ttHost, 'set-ai', { seat: 'O', difficulty: 'easy' });
  await act('tictactoe', 1, ttHost, 'start');
  const ttCtrlSse = openSse('tictactoe', 1, ttCtrl);
  await ttCtrlSse.ready;
  r = await act('tictactoe', 1, ttCtrl, 'intent', { intent: { type: 'move', i: 4 } });
  check('手柄在中继游戏发送 intent 成功', r.status === 200);
  const intentEv = await ttCtrlSse.waitFor((m) => (m.events || []).some((e) => e.type === 'intent' && e.seat === 'X' && e.intent?.i === 4));
  check('intent 事件以座位主人的座位号广播', !!intentEv);
  r = await act('tictactoe', 1, ttCtrl, 'publish', { views: {} });
  check('手柄在中继游戏不能 publish', r.status === 403);
  await act('tictactoe', 1, ttHost, 'close');
  ttCtrlSse.close();

  // ================================================================ 双端在线 / 手柄掉线接管 / 回来交还 / 踢出
  console.log('双端在线与掉线接管');
  r = await sit('gomoku', 3, { name: '双端玩家' });
  const gh = r.body.token;
  const gp = (await pair('gomoku', 3, gh)).body;
  const gc = (await claim('gomoku', 3, gp.code)).body.token;
  const gCtrlId = (await stateOf('gomoku', 3, gh)).room.controllers[0].id;
  await act('gomoku', 3, gh, 'set-ai', { seat: 'white', difficulty: 'medium' });
  await act('gomoku', 3, gh, 'start');
  const pcSse = openSse('gomoku', 3, gh);
  const phSse = openSse('gomoku', 3, gc);
  await Promise.all([pcSse.ready, phSse.ready]);
  await sleep(120);
  // 关闭 PC 端连接，手机手柄仍在线
  pcSse.close();
  await sleep(OFFLINE + 350);
  st = await stateOf('gomoku', 3, gc);
  check('PC 断开但手机手柄仍在线：超过掉线时限也不触发电脑接管', st.room?.seats?.black?.auto === false && st.room?.seats?.black?.connected === true, JSON.stringify(st.room?.seats?.black));
  // 关闭手机手柄连接：两端都不在线 → 超时后电脑接管
  phSse.close();
  await sleep(OFFLINE + 450);
  st = await stateOf('gomoku', 3, gc);
  check('PC 与手柄都断开后超时：电脑接管该座位（保留座位）', st.status === 200 && st.room.seats.black.auto === true && st.room.seats.black.autoReason === 'offline' && st.room.seats.black.kind === 'human', JSON.stringify(st.room.seats.black));
  // 手机手柄重新连上（刷新页面）→ 交还控制权
  const phSse2 = openSse('gomoku', 3, gc);
  await phSse2.ready;
  const handback = await phSse2.waitFor((m) => (m.events || []).some((e) => e.type === 'auto' && e.seat === 'black' && e.reason === null));
  st = await stateOf('gomoku', 3, gc);
  check('玩家通过手柄重新连上：自动交还控制权', !!handback && st.room.seats.black.auto === false && st.room.seats.black.connected === true, JSON.stringify(st.room.seats.black));

  // PC 端踢出手柄
  r = await act('gomoku', 3, gh, 'control-kick', { id: gCtrlId });
  check('PC 房主可以断开手柄', r.status === 200 && r.body.room.controllers.length === 0);
  await sleep(200);
  r = await stateOf('gomoku', 3, gc);
  check('被断开的手柄 token 立即失效', r.status === 401);
  const kickedEv = phSse2.messages.find((m) => (m.events || []).some((e) => e.type === 'room-closed'));
  check('被断开的手柄收到 room-closed 通知', !!kickedEv, JSON.stringify(phSse2.messages.slice(-2)));
  phSse2.close();
  st = await stateOf('gomoku', 3, gh);
  check('踢出手柄不影响 PC 座位', st.status === 200 && st.room.seats.black.kind === 'human' && st.room.seats.black.mine === true);

  // 手柄主动断开
  const gp2 = (await pair('gomoku', 3, gh)).body;
  const gc2 = (await claim('gomoku', 3, gp2.code)).body.token;
  r = await act('gomoku', 3, gc2, 'leave');
  check('手柄主动断开只解除手柄，不释放玩家座位', r.status === 200 && (await stateOf('gomoku', 3, gh)).room.seats.black.kind === 'human');
  r = await stateOf('gomoku', 3, gc2);
  check('主动断开的手柄 token 失效', r.status === 401);
  await act('gomoku', 3, gh, 'close');
  await act('gomoku', 1, host, 'close');

  // 主会话离开 → 手柄被通知断开
  r = await sit('gomoku', 4, { name: '离开测试' });
  const lh = r.body.token;
  const lp = (await pair('gomoku', 4, lh)).body;
  const lc = (await claim('gomoku', 4, lp.code)).body.token;
  const lcSse = openSse('gomoku', 4, lc);
  await lcSse.ready;
  await act('gomoku', 4, lh, 'leave');
  const seatGone = await lcSse.waitFor((m) => (m.events || []).some((e) => e.type === 'room-closed'));
  check('主会话离开后手柄收到断开通知且 token 失效', !!seatGone && (await stateOf('gomoku', 4, lc)).status === 401);
  lcSse.close();
  hostSse.close();
  ctrlSse.close();
} catch (err) {
  failed += 1;
  console.error('未捕获异常：', err);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
try {
  child.kill();
} catch {
  /* ignore */
}
process.exit(failed ? 1 : 0);
