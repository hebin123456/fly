/**
 * 对局计时 / 掉线电脑接管 / 回来交还控制权 的服务端回归测试：
 *   node tests/timers.test.mjs
 * 自己拉起 deploy/fly/server.mjs（短计时参数：TURN_LIMIT_MS / OFFLINE_TAKEOVER_MS）。
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(here, '../../deploy/fly/server.mjs');
const distDir = path.resolve(here, '../dist');
const PORT = 5990 + Math.floor(Math.random() * 160);
const BASE = `http://127.0.0.1:${PORT}`;
const TURN = 2000;
const OFFLINE = 650;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${name} ${extra ? String(extra).slice(0, 400) : ''}`);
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
    DISCONNECT_GRACE_MS: '5000',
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
const stateOf = async (game, table, token) => {
  const r = await api('GET', `/api/tables/${game}/${table}/state?token=${encodeURIComponent(token)}`);
  return { status: r.status, room: r.body.room };
};
/** 从五子棋盘找一个空位（避免和电脑自动落子撞格） */
function firstEmpty(st) {
  for (let r = 0; r < st.board.length; r++) {
    for (let c = 0; c < st.board.length; c++) {
      if (st.board[r][c] === 0) return { r, c };
    }
  }
  return null;
}
async function waitUntil(fn, timeout = 8000, interval = 80) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await fn();
    if (v) return v;
    await sleep(interval);
  }
  return null;
}

async function openSse(game, table, token) {
  const ac = new AbortController();
  const r = await fetch(`${BASE}/api/tables/${game}/${table}/events?token=${encodeURIComponent(token)}`, { signal: ac.signal });
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  const msgs = [];
  const waiters = [];
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!dataLine) continue;
          try {
            const m = JSON.parse(dataLine.slice(6));
            msgs.push(m);
            for (const w of [...waiters]) {
              if (w.pred(m)) {
                waiters.splice(waiters.indexOf(w), 1);
                w.resolve(m);
              }
            }
          } catch {
            /* ignore */
          }
        }
      }
    } catch {
      /* aborted */
    }
  })();
  return {
    msgs,
    wait(pred, timeout = 5000) {
      const found = [...msgs].reverse().find(pred);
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
      ac.abort();
    },
  };
}

try {
  const hz = await waitServer();
  check('服务器启动并下发计时配置', hz.ok && hz.version === '3.2.4');

  // ---------------------------------------------------------------- 每步 1 分钟超时：五子棋人类回合自动走一步
  console.log('思考超时自动走棋（五子棋）');
  let r = await sit('gomoku', 1, { name: '甲' });
  const ga = r.body.token;
  check('房间下发 turnLimitMs / offlineTakeoverMs', r.body.room?.turnLimitMs === TURN && r.body.room?.offlineTakeoverMs === OFFLINE);
  r = await sit('gomoku', 1, { name: '乙' });
  const gb = r.body.token;
  r = await act('gomoku', 1, ga, 'start');
  check('五子棋双人开局', r.status === 200 && r.body.room.state.moves.length === 0 && r.body.room.state.turn === 'black');
  const auto1 = await waitUntil(async () => {
    const st = (await stateOf('gomoku', 1, gb)).room?.state;
    return st && st.moves.length >= 1 ? st : null;
  }, 5000);
  check(
    '黑方超时不落子 → 电脑自动替黑方走一步',
    !!auto1 && auto1.moves.length === 1 && auto1.moves[0].color === 'black' && auto1.turn === 'white',
    JSON.stringify(auto1?.moves),
  );
  // 白方及时落子
  const em1 = firstEmpty((await stateOf('gomoku', 1, gb)).room.state);
  r = await act('gomoku', 1, gb, 'move', { move: em1 });
  check('白方在限时内正常落子', r.status === 200 && r.body.room.state.moves.length === 2 && r.body.room.state.turn === 'black', `${JSON.stringify(em1)} ${JSON.stringify(r.body).slice(0, 160)}`);
  const undo = await act('gomoku', 1, gb, 'undo');
  check('对手行动前可申请悔棋', undo.body.room?.pendingUndo?.seat === 'white');
  const auto2 = await waitUntil(async () => {
    const st = (await stateOf('gomoku', 1, ga)).room?.state;
    return st && st.moves.length >= 3 ? st : null;
  }, 5000);
  check('轮到黑方再次超时 → 电脑再自动走一步', !!auto2 && auto2.moves[2].color === 'black' && auto2.turn === 'white', JSON.stringify(auto2?.moves));

  check('超时落子后过期悔棋请求自动取消', (await stateOf('gomoku', 1, gb)).room?.pendingUndo === null);

  // ---------------------------------------------------------------- 掉线 1 分钟电脑接管 + 回来交还控制权
  console.log('掉线接管与回来交还（五子棋）');
  r = await sit('gomoku', 2, { name: '甲' });
  const ha = r.body.token;
  r = await sit('gomoku', 2, { name: '乙' });
  const hb = r.body.token;
  const sseA = await openSse('gomoku', 2, ha);
  const sseB = await openSse('gomoku', 2, hb);
  await sseA.wait((m) => m.room);
  await sseB.wait((m) => m.room);
  await act('gomoku', 2, ha, 'start');
  r = await act('gomoku', 2, ha, 'move', { move: { r: 7, c: 7 } }); // 轮到白方（乙）
  check('黑方落子后轮到白方', r.status === 200 && r.body.room.state.turn === 'white');
  sseB.close(); // 乙掉线
  const autoB = await waitUntil(async () => {
    const room = (await stateOf('gomoku', 2, ha)).room;
    return room?.seats?.white?.auto === true ? room : null;
  }, 3000, 60);
  check('白方掉线后由电脑接管（座位保留，标记 auto）', !!autoB && autoB.seats.white.kind === 'human' && autoB.seats.white.connected === false);
  const autoMove = await waitUntil(async () => {
    const st = (await stateOf('gomoku', 2, ha)).room?.state;
    return st && st.moves.length >= 2 ? st : null;
  }, 5000);
  check('电脑接管后自动替白方走棋', !!autoMove && autoMove.moves[1].color === 'white', JSON.stringify(autoMove?.moves));
  const evAuto = await sseA.wait((m) => m.events?.some((e) => e.type === 'auto' && e.seat === 'white'));
  check('掉线接管事件通过 SSE 广播给同桌', !!evAuto);
  // 乙回来（同一 token 重新连上 SSE）
  const sseB2 = await openSse('gomoku', 2, hb);
  const back = await sseB2.wait((m) => m.room?.seats?.white?.auto === false && m.room?.seats?.white?.connected === true, 3000);
  check('玩家回来（重连 SSE）后控制权交还、auto 清除', !!back && back.room.seats.white.kind === 'human');
  // 甲走一步交给乙，乙应在限时内手动落子（而不是被电脑代打）
  const stNow = (await stateOf('gomoku', 2, ha)).room.state;
  const em2 = firstEmpty(stNow);
  r = await act('gomoku', 2, ha, 'move', { move: em2 });
  check('黑方落子后再次轮到白方', r.status === 200 && r.body.room.state.turn === 'white', JSON.stringify(r.body).slice(0, 160));
  const em3 = firstEmpty((await stateOf('gomoku', 2, hb)).room.state);
  r = await act('gomoku', 2, hb, 'move', { move: em3 });
  check('回来后的白方可以自己落子', r.status === 200 && r.body.room.state.moves.some((m) => m.r === em3.r && m.c === em3.c && m.color === 'white'));
  sseA.close();
  sseB2.close();

  // ---------------------------------------------------------------- 掉线接管后若回到自己回合前连上，不影响正常控制
  // ---------------------------------------------------------------- 飞行棋超时自动掷骰
  console.log('思考超时自动走棋（飞行棋）');
  r = await sit('fly', 1, { name: '飞甲' });
  const fa = r.body.token;
  r = await sit('fly', 1, { name: '飞乙', seat: 'red' });
  const fb = r.body.token;
  check('飞行棋双人分别坐黄/红', r.status === 200 && r.body.room?.mySeat === 'red');
  r = await act('fly', 1, fa, 'start');
  check(
    '飞行棋双人开局轮到黄方',
    r.status === 200 && r.body.room.state.players?.[r.body.room.state.turn]?.color === 'yellow' && r.body.room.state.rollCount === 0,
    JSON.stringify({ turn: r.body.room?.state?.turn, players: r.body.room?.state?.players?.map((p) => p.color) }),
  );
  const flyAuto = await waitUntil(async () => {
    const st = (await stateOf('fly', 1, fa)).room?.state;
    return st && st.rollCount >= 1 ? st : null;
  }, 7000, 100);
  check('黄方超时不操作 → 电脑自动帮忙掷骰/走子', !!flyAuto && flyAuto.rollCount >= 1, JSON.stringify({ roll: flyAuto?.rollCount, phase: flyAuto?.phase, turn: flyAuto?.turn }));

  // 电脑接手下一回合时，上一颗骰子须有足够时间停稳并显示点数。
  const demoHost = (await sit('fly', 2, { name: '观战员' })).body.token;
  await act('fly', 2, demoHost, 'stand');
  for (const seat of ['yellow', 'blue']) await act('fly', 2, demoHost, 'set-ai', { seat, difficulty: 'easy' });
  const demoStream = await openSse('fly', 2, demoHost);
  await act('fly', 2, demoHost, 'start');
  const switched = await demoStream.wait(m => m.events?.some(e => e.type === 'turn'), 10000);
  const since = Date.now();
  const nextRoll = await demoStream.wait(m => m.seq > switched?.seq && m.events?.some(e => e.type === 'roll'));
  const gap = Date.now() - since;
  check('飞行棋电脑换人后等待动画和读点再掷骰', !!nextRoll && gap >= 1100, gap);
  demoStream.close();
  await act('fly', 2, demoHost, 'close');

  // ---------------------------------------------------------------- 中继游戏：掉线 auto 标记广播 / 重连清除
  console.log('掉线标记（中继游戏）');
  r = await sit('tictactoe', 5, { name: 'X主' });
  const ta = r.body.token;
  r = await sit('tictactoe', 5, { name: 'O客' });
  const tb = r.body.token;
  const sseTa = await openSse('tictactoe', 5, ta);
  const sseTb = await openSse('tictactoe', 5, tb);
  await sseTa.wait((m) => m.room);
  await sseTb.wait((m) => m.room);
  await act('tictactoe', 5, ta, 'start');
  sseTb.close();
  const relayAuto = await sseTa.wait((m) => m.room?.seats?.O?.auto === true, 4000);
  check('中继游戏玩家掉线后广播座位 auto=true 供房主端电脑接管', !!relayAuto && relayAuto.room.seats.O.kind === 'human' && relayAuto.room.seats.O.connected === false);
  const sseTb2 = await openSse('tictactoe', 5, tb);
  const relayBack = await sseTb2.wait((m) => m.room?.seats?.O?.auto === false && m.room?.seats?.O?.connected === true, 3000);
  check('中继游戏玩家重连后广播 auto=false 交还控制权', !!relayBack);
  sseTa.close();
  sseTb2.close();
} catch (err) {
  failed += 1;
  console.error('未捕获异常：', err);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
child.kill();
process.exit(failed ? 1 : 0);
