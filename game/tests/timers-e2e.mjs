/**
 * 中继游戏（井字棋 / 跳棋 / 斗兽棋 / 军棋 / 四国军棋 / 三国军棋）房主端计时与掉线接管的浏览器端到端测试：
 *   - 每步 1 分钟没操作 → 电脑替该座位自动走一步（含军棋/四国布阵超时自动布阵）
 *   - 玩家掉线 → 1 分钟后电脑接管；重新连上 → 控制权交还，人可以继续正常操作
 * 用短计时参数自起服务器：TURN_LIMIT_MS=900 / OFFLINE_TAKEOVER_MS=700。
 *
 * 用法：node tests/timers-e2e.mjs [截图目录]
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] ?? join(here, '../screenshots-lobby');
mkdirSync(OUT, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 6070 + Math.floor(Math.random() * 100);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CDP = 9420 + Math.floor(Math.random() * 50);
const TURN = 900;
const OFFLINE = 700;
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

const server = spawn(process.execPath, [join(here, '../../deploy/fly/server.mjs')], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    DIST_DIR: join(here, '../dist'),
    PORT: String(PORT),
    HOST: '127.0.0.1',
    TURN_LIMIT_MS: String(TURN),
    OFFLINE_TAKEOVER_MS: String(OFFLINE),
    DISCONNECT_GRACE_MS: '5000',
    REMATCH_MS: '2500',
  },
});
server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

const userData = mkdtempSync(join(tmpdir(), 'timers-edge-'));
const edge = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--remote-debugging-port=' + CDP,
    '--remote-allow-origins=*',
    '--user-data-dir=' + userData,
    '--window-size=1400,1000',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function waitServer() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(ORIGIN + '/healthz');
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await sleep(100);
  }
  throw new Error('服务器未就绪');
}
async function waitCdp() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP}/json/version`);
      if (r.ok) return;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error('浏览器未就绪');
}

const tabs = [];
async function newTab() {
  const r = await fetch(`http://127.0.0.1:${CDP}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' });
  const info = await r.json();
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let msgId = 0;
  const pending = new Map();
  const logs = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === 'Runtime.exceptionThrown') {
      logs.push('EXC ' + (m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text));
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      logs.push('ERR ' + (m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++msgId;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const tab = {
    id: info.id,
    ws,
    logs,
    send,
    async js(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.exception?.description };
      return r.result?.result?.value;
    },
    async waitFor(desc, expr, timeout = 8000, interval = 60) {
      const t0 = Date.now();
      let err = '';
      while (Date.now() - t0 < timeout) {
        const v = await tab.js(expr);
        if (v && typeof v === 'object' && v.__err) err = v.__err;
        else if (v) return v;
        await sleep(interval);
      }
      console.log('  ! timeout:', desc, err ? `(${err.split('\n')[0]})` : '');
      return false;
    },
    async nav(url) {
      await send('Page.navigate', { url });
      await sleep(110);
    },
    async click(sel) {
      return tab.js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
    },
    async shot(name) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
    },
    async close() {
      try {
        await fetch(`http://127.0.0.1:${CDP}/json/close/${info.id}`);
      } catch {
        /* ignore */
      }
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    },
  };
  await send('Page.enable');
  await send('Runtime.enable');
  tabs.push(tab);
  return tab;
}

const HOOKS = {
  tictactoe: '__ttt',
  checkers: '__checkers',
  jungle: '__jungle',
  army: '__army',
  siguo: '__siguo',
  sanguo: '__sanguo',
};

try {
  const hz = await waitServer();
  check('服务器启动（下发短计时配置）', hz.ok && hz.version === '3.2.4');
  await waitCdp();
  const page = await newTab();

  // ================================================================ 每个中继游戏：房主不操作 → 超时电脑自动走棋
  for (const [g, hook, readyExpr, doneExpr] of [
    [
      'tictactoe',
      '__ttt',
      `!!window.__ttt?.state() && window.__ttt.turnLimitMs() === ${TURN}`,
      `(() => { const s = window.__ttt.state(); return !!s && s.board.filter(Boolean).length >= 2; })()`,
    ],
    [
      'checkers',
      '__checkers',
      `!!window.__checkers?.state() && window.__checkers.state().turn === 'red' && window.__checkers.turnLimitMs() === ${TURN}`,
      `(() => { const s = window.__checkers.state(); return !!s && s.moveCount >= 2 && !window.__checkers.animating(); })()`,
    ],
    [
      'jungle',
      '__jungle',
      `!!window.__jungle?.state() && window.__jungle.state().turn === 'red' && window.__jungle.turnLimitMs() === ${TURN}`,
      `(() => { const s = window.__jungle.state(); return !!s && s.moveCount >= 2; })()`,
    ],
    [
      'army',
      '__army',
      `!!window.__army?.state() && window.__army.state().phase === 'play' && window.__army.turnLimitMs() === ${TURN}`,
      `(() => { const s = window.__army.state(); return !!s && s.phase === 'play' && s.moveCount >= 2; })()`,
    ],
    [
      'siguo',
      '__siguo',
      `!!window.__siguo?.state() && window.__siguo.state().phase === 'play' && window.__siguo.turnLimitMs() === ${TURN}`,
      `(() => { const s = window.__siguo.state(); return !!s && s.phase === 'play' && s.moveCount >= 2; })()`,
    ],
    [
      'sanguo',
      '__sanguo',
      `!!window.__sanguo?.state() && window.__sanguo.state().phase === 'play' && window.__sanguo.turnLimitMs() === ${TURN}`,
      `(() => { const s = window.__sanguo.state(); return !!s && s.phase === 'play' && s.moveCount >= 2; })()`,
    ],
  ]) {
    console.log(`${g} 超时自动走棋`);
    page.logs.length = 0;
    await page.nav(ORIGIN + `/${g}/?table=6`);
    await page.waitFor(`${g} 进桌`, `!!document.querySelector('#tbl-start')`);
    for (let k = 0; k < 4; k++) {
      const has = await page.js(`!!document.querySelector('[data-seat-addai]')`);
      if (!has) break;
      await page.click('[data-seat-addai]');
      await sleep(230);
    }
    await page.waitFor(`${g} 可开始`, `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled; })()`);
    await page.click('#tbl-start');
    const ready = await page.waitFor(`${g} 开局（含布阵超时自动布阵）`, readyExpr, 8000);
    check(`${g} 开局成功（布阵阶段超时 1 分钟/短测由电脑自动布阵）`, !!ready);
    const done = await page.waitFor(`${g} 超时后电脑自动走棋`, doneExpr, 8000);
    const detail = await page.js(`(() => { const h = window.${hook}; const s = h.state(); return { turn: s.turn ?? s.turnSeat, moveCount: s.moveCount, board: s.board ? s.board.filter(Boolean).length : undefined, phase: s.phase, deadline: h.turnDeadline?.() }; })()`);
    check(`${g} 玩家不操作超时后电脑自动走棋`, !!done, JSON.stringify(detail));
    check(`${g} 页面无脚本报错`, page.logs.length === 0, page.logs.slice(0, 2).join(' | '));
  }

  // ================================================================ 双人井字棋：掉线 1 分钟电脑接管 → 回来交还控制权
  console.log('双人井字棋：掉线接管与回来交还');
  const ttA = await newTab();
  const ttB = await newTab();
  ttA.logs.length = 0;
  ttB.logs.length = 0;
  await ttA.nav(ORIGIN + '/tictactoe/?table=2');
  await ttA.waitFor('A 进桌', `!!document.querySelector('#tbl-start')`);
  await ttB.nav(ORIGIN + '/tictactoe/?table=2');
  await ttB.waitFor('B 进桌', `window.__ttt.lobby().room?.mySeat === 'O'`);
  await ttA.waitFor('A 两席坐满', `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled && document.querySelectorAll('.tbl-seat.filled').length === 2; })()`);
  await ttA.click('#tbl-start');
  await ttA.waitFor('A 开局', `!!window.__ttt.state() && document.querySelector('#game-root').classList.contains('hidden') === false`);
  await ttB.waitFor('B 开局', `!!window.__ttt.state() && document.querySelector('#game-root').classList.contains('hidden') === false`);
  // 1) 房主 X 不操作：超时后电脑替 X 落子，轮到 O
  const autoX = await ttA.waitFor('房主 X 超时自动落子', `window.__ttt.state().board.filter(Boolean).length >= 1 && window.__ttt.state().turn === 'O'`, 7000, 40);
  const autoXb = await ttB.waitFor('客人看到 X 自动落子', `window.__ttt.state().board.filter(Boolean).length >= 1`, 6000, 40);
  check('井字棋 X 超时后电脑自动落子，轮到 O', !!autoX && !!autoXb);
  // 2) O（客人）断线：1 分钟后（短测 OFFLINE）电脑接管 O 并自动落子
  await ttB.js(`window.__ttt.lobby().es.close()`);
  const autoFlag = await ttA.waitFor('客人座位 auto 标记', `window.__ttt.lobby().room?.seats?.O?.auto === true`, 3000);
  const hostStatus = await ttA.waitFor(
    '房主端显示对方掉线/电脑代打状态',
    `(() => { const r = window.__ttt.lobby().room; const t = document.getElementById('status-text')?.textContent || ''; return r?.seats?.O?.auto === true && (t.includes('电脑代打') || t.includes('掉线')); })()`,
    2500,
    40,
  );
  const autoO = await ttA.waitFor('电脑接管 O 并自动落子', `window.__ttt.state().board.filter(Boolean).length >= 2 && window.__ttt.lobby().room?.seats?.O?.auto === true`, 5000);
  check('客人掉线 1 分钟后电脑接管其座位并代走一步', !!autoFlag && !!autoO, await ttA.js(`JSON.stringify(window.__ttt.lobby().room?.seats)`));
  check('房主端显示对方掉线/电脑代打状态', !!hostStatus, await ttA.js(`document.getElementById('status-text').textContent`));
  // 3) 客人回来（用原 token 重新连接 SSE）：auto 清除，控制权交还
  await ttB.js(`window.__ttt.lobby().connectEs()`);
  const back = await ttA.waitFor('重连后清除 auto', `window.__ttt.lobby().room?.seats?.O?.auto === false && window.__ttt.lobby().room?.seats?.O?.connected === true`, 3000);
  check('客人回来重连后 auto 清除、控制权交还', !!back);
  // 等轮到 O（若期间 X 超时自动走了一步则直接轮到 O），客人手动落子应成功
  const oTurn = await ttA.waitFor('轮到 O（已交还控制权）', `window.__ttt.state().turn === 'O' && !window.__ttt.lobby().room?.seats?.O?.auto`, 4000);
  await ttB.waitFor('B 端轮到 O', `window.__ttt.state().turn === 'O' && window.__ttt.lobby().room?.seats?.O?.auto === false`, 5000);
  const cell = await ttB.js(`(() => { const s = window.__ttt.state(); if (s.turn !== 'O') return -1; return s.board.findIndex((v) => !v); })()`);
  await ttB.js(`document.querySelectorAll('.tt-cell')[${cell}].click()`);
  const manual = await ttA.waitFor('客人手动落子生效', `window.__ttt.state().board[${cell}] === 'O'`, 3000);
  check('回来后客人可以自己落子（不再被电脑代打）', !!oTurn && cell >= 0 && !!manual, JSON.stringify({ cell, state: await ttA.js(`JSON.stringify(window.__ttt.state())`) }));
  check('双人井字棋页面无脚本报错', ttA.logs.length === 0 && ttB.logs.length === 0, [...ttA.logs, ...ttB.logs].slice(0, 2).join(' | '));
  await ttA.shot('tictactoe-auto.png');
  await ttA.close();
  await ttB.close();

  // 终局计时不依赖退出页面。桌子重新开放后，原标签页仍能查看本地棋谱。
  const end = await newTab();
  await end.nav(ORIGIN + '/gomoku/?table=8');
  await end.waitFor('五子棋入座', `!!document.querySelector('[data-seat-addai]')`);
  await end.click('[data-seat-addai]');
  await end.waitFor('五子棋可开局', `document.querySelector('#tbl-start')?.disabled === false`);
  await end.click('#tbl-start');
  await end.waitFor('棋谱已有落子', `window.__bg?.room()?.state?.moves.length >= 1`);
  await end.click('#btn-resign');
  await end.click('#btn-resign');
  check('终局显示自动释放倒计时', !!await end.waitFor('释放倒计时',
    `!!document.querySelector('.tbl-finish') && !!document.querySelector('#btn-replay')`, 2200));
  await end.click('#btn-replay');
  const released = await end.waitFor('终局释放', `document.body.classList.contains('tbl-released')`, 6000);
  const free = (await (await fetch(ORIGIN + '/api/tables?game=gomoku')).json()).tables[7];
  check('保留复盘期间服务器仍能按时清桌', !!released && !free.started && !free.occupied
    && await end.js(`window.__bg.replay().open && !sessionStorage.getItem('tbl_session_gomoku')`));
  await end.click('#bg-replay-next');
  check('释放后复盘仍可逐步回看', await end.js('window.__bg.replay().index') === 1);
  await end.click('#bg-replay-close');
  await end.click('button.tbl-pad-fab');
  check('结束复盘后可重新入座', !!await end.waitFor('重新选桌',
    `!!document.querySelector('[data-tbl-sit="8"]') && !document.body.classList.contains('tbl-released')`, 5000));
  await end.close();
} catch (err) {
  failed += 1;
  console.error('未捕获异常：', err);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
for (const t of tabs) {
  try {
    t.ws.close();
  } catch {
    /* ignore */
  }
}
try {
  edge.kill();
} catch {
  /* ignore */
}
try {
  server.kill();
} catch {
  /* ignore */
}
process.exit(failed ? 1 : 0);
