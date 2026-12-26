/**
 * 手机手柄端到端测试（无头 Edge + CDP，手机视口 390×844）：
 *   - PC 已入座 → 生成一次性手柄二维码 → 手机扫码绑定同一座位（不占座）
 *   - 8 个游戏：手机进入各自对局视图且无横向溢出，并完成一次真实手机操作
 *     gomoku / reversi 画布落子、tictactoe / checkers / jungle 点击走子、
 *     army / siguo / sanguo 落子移动、fly 摇一摇掷骰
 *   - PC 端弹窗显示手柄在线并可主动断开
 *   - 模式 A：手机直接扫码入座（?table=N）并下棋
 *
 * 用法：node tests/pad-e2e.mjs [截图目录]
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, '../../deploy/fly/server.mjs');
const distDir = join(here, '../dist');
const OUT = process.argv[2] ?? join(here, '../screenshots-lobby');
mkdirSync(OUT, { recursive: true });

const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 5980 + Math.floor(Math.random() * 100);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CDP = 9460 + Math.floor(Math.random() * 60);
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

const server = spawn(process.execPath, [serverPath], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, DIST_DIR: distDir, PORT: String(PORT), HOST: '127.0.0.1' },
});
server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

const userData = mkdtempSync(join(tmpdir(), 'pad-edge-'));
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
    '--window-size=1440,1000',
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
async function newTab(url = 'about:blank', mobile = false) {
  const r = await fetch(`http://127.0.0.1:${CDP}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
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
    logs,
    send,
    async js(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.exception?.description };
      return r.result?.result?.value;
    },
    async waitFor(desc, expr, timeout = 12000, interval = 120) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = await tab.js(expr);
        if (v) return v;
        await sleep(interval);
      }
      console.log('  ! timeout:', desc);
      return false;
    },
    async nav(url) {
      await send('Page.navigate', { url });
      await sleep(150);
    },
    async shot(name) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
    },
    async click(sel) {
      return tab.js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
    },
    async mouse(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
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
  if (mobile) {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  }
  tabs.push(tab);
  return tab;
}

const GAMES = [
  { g: 'gomoku', path: '/gomoku/', lobby: 'window.__bg.lobby()' },
  { g: 'reversi', path: '/reversi/', lobby: 'window.__bg.lobby()' },
  { g: 'fly', path: '/fly/', lobby: 'window.__fxq.lobby()' },
  { g: 'tictactoe', path: '/tictactoe/', lobby: 'window.__ttt.lobby()' },
  { g: 'checkers', path: '/checkers/', lobby: 'window.__checkers.lobby()' },
  { g: 'jungle', path: '/jungle/', lobby: 'window.__jungle.lobby()' },
  { g: 'army', path: '/army/', lobby: 'window.__army.lobby()' },
  { g: 'siguo', path: '/siguo/', lobby: 'window.__siguo.lobby()' },
  { g: 'sanguo', path: '/sanguo/', lobby: 'window.__sanguo.lobby()' },
];

const PC_READY = {
  fly: `!document.getElementById('view-game').classList.contains('hidden') && !!window.__fxq.state()`,
  gomoku: `!document.getElementById('game-root').classList.contains('hidden') && !!document.querySelector('#board-box canvas') && !!window.__bg.room()?.state`,
  reversi: `!document.getElementById('game-root').classList.contains('hidden') && !!document.querySelector('#board-box canvas') && !!window.__bg.room()?.state`,
  tictactoe: `!document.getElementById('game-root').classList.contains('hidden') && !!window.__ttt.state()`,
  checkers: `!document.getElementById('game-root').classList.contains('hidden') && !!window.__checkers.state()`,
  jungle: `!document.getElementById('game-root').classList.contains('hidden') && !!window.__jungle.state()`,
  army: `!document.getElementById('game-root').classList.contains('hidden') && window.__army.state()?.phase === 'play'`,
  siguo: `!document.getElementById('game-root').classList.contains('hidden') && window.__siguo.state()?.phase === 'play'`,
  sanguo: `!document.getElementById('game-root').classList.contains('hidden') && window.__sanguo.state()?.phase === 'play'`,
};
const PHONE_READY = {
  fly: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('view-game').classList.contains('hidden') && !!window.__fxq.state()`,
  gomoku: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('game-root').classList.contains('hidden') && !!document.querySelector('#board-box canvas') && !!window.__bg.room()?.state`,
  reversi: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('game-root').classList.contains('hidden') && !!document.querySelector('#board-box canvas') && !!window.__bg.room()?.state`,
  tictactoe: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('game-root').classList.contains('hidden') && !!window.__ttt.state()`,
  checkers: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('game-root').classList.contains('hidden') && !!window.__checkers.state()`,
  jungle: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('game-root').classList.contains('hidden') && !!window.__jungle.state()`,
  army: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('game-root').classList.contains('hidden') && window.__army.state()?.phase === 'play'`,
  siguo: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('game-root').classList.contains('hidden') && window.__siguo.state()?.phase === 'play'`,
  sanguo: `document.body.classList.contains('tbl-pad-body') && !document.getElementById('game-root').classList.contains('hidden') && window.__sanguo.state()?.phase === 'play'`,
};

async function sitAndStart(pc, game, { beforeStart } = {}) {
  await pc.nav(ORIGIN + game.path);
  await pc.waitFor(`${game.g} 10 桌`, `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`);
  await pc.click('[data-tbl-sit="1"]');
  await pc.waitFor(`${game.g} 进桌`, `!!document.querySelector('#tbl-start')`);
  if (beforeStart) await beforeStart();
  for (let round = 0; round < 4; round++) {
    if (!(await pc.js(`!!document.querySelector('[data-seat-addai]')`))) break;
    await pc.click('[data-seat-addai]');
    await sleep(220);
  }
  await pc.waitFor(`${game.g} 可开始`, `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled; })()`);
  await pc.click('#tbl-start');
  if (game.g === 'army' || game.g === 'siguo' || game.g === 'sanguo') {
    const prefix = game.g === 'army' ? '__army' : game.g === 'siguo' ? '__siguo' : '__sanguo';
    await pc.waitFor(`${game.g} 布阵`, `window.${prefix}.state()?.phase === 'deploy'`);
    await sleep(300);
    await pc.click('#btn-auto-deploy');
    await sleep(450);
    await pc.click('#btn-ready');
  }
  const ready = await pc.waitFor(`${game.g} 开局`, PC_READY[game.g], 16000);
  return !!ready;
}

async function pairPhone(pc, phone, game) {
  await pc.js(`${game.lobby}.openPadModal()`);
  const link = await pc.waitFor(
    `${game.g} 手柄二维码`,
    `(() => { const m = document.getElementById('tbl-pad-modal'); if (!m) return ''; const u = m.querySelector('.tbl-pad-url'); return u && !m.querySelector('.tbl-pad-qrempty') ? u.textContent : ''; })()`,
    8000,
  );
  if (!link) return '';
  await phone.nav(link);
  await phone.waitFor(`${game.g} 手机进入对局`, PHONE_READY[game.g], 16000);
  return link;
}

try {
  await waitServer();
  await waitCdp();
  const pc = await newTab();

  // ================================================================ 五子棋：开局前配对 + 手机落子 + 在线状态 + 踢出手柄
  console.log('五子棋 · 手柄配对与落子');
  pc.logs.length = 0;
  let pairLink = '';
  const phoneGomoku = await newTab('about:blank', true);
  phoneGomoku.logs.length = 0;
  const startedGomoku = await sitAndStart(pc, GAMES[0], {
    beforeStart: async () => {
      await pc.js(`${GAMES[0].lobby}.openPadModal()`);
      pairLink = await pc.waitFor(
        '五子棋手柄二维码',
        `(() => { const m = document.getElementById('tbl-pad-modal'); const u = m?.querySelector('.tbl-pad-url'); return u && !m.querySelector('.tbl-pad-qrempty') ? u.textContent : ''; })()`,
        8000,
      );
      check('PC 生成一次性手柄二维码链接', !!pairLink && pairLink.includes('/gomoku/?control=') && pairLink.includes('table=1'), pairLink);
      await phoneGomoku.nav(pairLink);
      const waitGate = await phoneGomoku.waitFor(
        '手机等待开局',
        `document.body.classList.contains('tbl-pad-body') && (document.querySelector('.tbl-pad-gate')?.textContent || '').includes('手机手柄已连接')`,
        8000,
      );
      check('开局前手机扫码进入手柄等待页（占座但不另占座位）', !!waitGate && (await phoneGomoku.js(`!window.__bg || !window.__bg.room() || window.__bg.room().mySeat === 'black'`)));
      await phoneGomoku.shot('pad-gomoku-wait.png');
      const onlineModal = await pc.waitFor(
        'PC 弹窗显示手柄在线',
        `(() => { const m = document.getElementById('tbl-pad-modal'); return !!m && m.querySelector('.tbl-pad-item')?.textContent.includes('在线'); })()`,
        6000,
      );
      check('PC 配对弹窗实时显示手柄在线', !!onlineModal, await pc.js(`document.getElementById('tbl-pad-modal')?.textContent?.slice(0, 220)`));
      await pc.js(`document.querySelector('#tbl-pad-modal [data-pad-close]')?.click()`);
    },
  });
  check('五子棋 PC 开局（1 人 + 电脑）', startedGomoku);
  const phoneInGame = await phoneGomoku.waitFor('手机自动进入五子棋棋盘', PHONE_READY.gomoku, 14000);
  check('PC 开局后手机自动进入棋盘视图', !!phoneInGame);
  const gInfo = await phoneGomoku.js(`(() => ({ isCtrl: window.__bg.lobby().room?.isController, seat: window.__bg.lobby().room?.mySeat, sw: document.documentElement.scrollWidth, iw: innerWidth, fab: document.getElementById('tbl-pad-fab')?.textContent || '' }))()`);
  check('手机手柄模式：绑定黑方座位、无横向溢出、显示控制浮标', gInfo.isCtrl === true && gInfo.seat === 'black' && gInfo.sw <= gInfo.iw + 1 && gInfo.fab.includes('手柄控制中'), JSON.stringify(gInfo));
  const gTap = await phoneGomoku.js(`(() => { const box = document.querySelector('#board-box').getBoundingClientRect(); const side = box.width; const pad = side * 0.056; const cell = (side - pad * 2) / 14; return { x: box.left + pad + 7 * cell, y: box.top + pad + 7 * cell }; })()`);
  await phoneGomoku.mouse(gTap.x, gTap.y);
  const gMoved = await pc.waitFor('手机落子同步到 PC', `window.__bg.room()?.state?.moves?.length >= 2 && window.__bg.room().state.board[7][7] === 1`, 10000);
  check('手机点击棋盘落子，PC 大屏实时同步且电脑应手', !!gMoved, await pc.js(`JSON.stringify(window.__bg.room()?.state?.moves)`));
  await phoneGomoku.shot('pad-gomoku.png');
  // PC 弹窗断开手柄
  await pc.js(`document.querySelector('#tbl-pad-fab')?.click()`);
  await pc.waitFor('PC 弹窗打开', `!!document.querySelector('#tbl-pad-modal .tbl-pad-item')`, 4000);
  const modalPad = await pc.js(`document.querySelector('#tbl-pad-modal').textContent`);
  check('PC 端弹窗列出手柄并可断开', modalPad.includes('已连接的手柄 1 台') && modalPad.includes('在线') && (await pc.js(`!!document.querySelector('#tbl-pad-modal [data-pad-kick]')`)) === true);
  await pc.click('#tbl-pad-modal [data-pad-kick]');
  const kicked = await phoneGomoku.waitFor('手机显示手柄已断开', `(document.querySelector('#lobby-root')?.textContent || '').includes('手柄已断开')`, 6000);
  check('PC 断开手柄后手机收到提示且不释放 PC 座位', !!kicked && (await pc.js(`window.__bg.room()?.seats?.black?.kind === 'human'`)) === true);
  await pc.js(`window.__bg.lobby().action('close')`);
  await phoneGomoku.close();
  check('五子棋手柄流程无脚本报错', pc.logs.length === 0 && phoneGomoku.logs.length === 0, [...pc.logs, ...phoneGomoku.logs].slice(0, 3).join(' | '));

  // ================================================================ 其余 8 个游戏：手柄视图 + 手机真实操作
  const phone = await newTab('about:blank', true);
  const results = {};
  for (const game of GAMES.slice(1)) {
    console.log(`${game.g} · 手机手柄`);
    pc.logs.length = 0;
    phone.logs.length = 0;
    const ok = await sitAndStart(pc, game);
    const link = await pairPhone(pc, phone, game);
    const view = await phone.js(`(() => ({ ctrl: document.body.classList.contains('tbl-pad-body'), seat: (${game.lobby}.room?.mySeat) || (${game.lobby}.room?.mySeat === null ? '' : ${game.lobby}.room?.mySeat), sw: document.documentElement.scrollWidth, iw: innerWidth, fab: document.getElementById('tbl-pad-fab')?.textContent || '' }))()`);
    check(`${game.g} PC 开局 + 手机扫码绑定同一座位`, ok && !!link && view.ctrl && view.sw <= view.iw + 1 && view.fab.includes('手柄控制中'), JSON.stringify(view));
    let actionOk = false;
    let actionInfo = '';
    if (game.g === 'fly') {
      const shakeBtn = await phone.js(`(() => { const b = document.getElementById('btn-shake'); return b ? { hidden: b.classList.contains('hidden'), text: b.textContent, disabled: b.disabled } : null; })()`);
      check('飞行棋手柄界面显示「开启摇一摇」按钮', !!shakeBtn && shakeBtn.hidden === false && shakeBtn.text.includes('摇一摇'), JSON.stringify(shakeBtn));
      await phone.click('#btn-shake');
      await sleep(250);
      const armed = await phone.js(`(() => { const b = document.getElementById('btn-shake'); return { text: b?.textContent || '', disabled: !!b?.disabled, cls: b?.className || '' }; })()`);
      if (armed.text.includes('已开启')) {
        const shake = await phone.js(`(() => { const ev = new Event('devicemotion'); Object.defineProperty(ev, 'acceleration', { value: { x: 26, y: 5, z: 2 } }); window.dispatchEvent(ev); return true; })()`);
        actionOk = !!(await pc.waitFor('手机摇一摇触发掷骰', `window.__fxq.state().rollCount >= 1`, 8000));
        actionInfo = JSON.stringify({ armed, shake, rollCount: await pc.js(`window.__fxq.state().rollCount`) });
      } else {
        actionInfo = JSON.stringify(armed);
        // 无传感器环境：回退按钮仍可用，确认回退路径
        actionOk = armed.text.includes('请点掷骰子') && (await phone.js(`!document.getElementById('btn-roll').disabled || window.__fxq.state().phase !== 'await-roll'`));
      }
      check('飞行棋手机摇一摇触发掷骰（或设备无传感器时提示回退按钮）', actionOk, actionInfo);
      await sleep(300);
      await phone.shot('pad-fly.png');
    } else if (game.g === 'reversi') {
      const pt = await phone.js(`(() => { const box = document.querySelector('#board-box').getBoundingClientRect(); const side = box.width; const pad = side * 0.035; const cell = (side - pad * 2) / 8; return { x: box.left + pad + 3.5 * cell, y: box.top + pad + 2.5 * cell }; })()`);
      await phone.mouse(pt.x, pt.y);
      actionOk = !!(await pc.waitFor('黑白棋手机落子', `window.__bg.room()?.state?.moves?.length >= 2`, 10000));
      actionInfo = await pc.js(`JSON.stringify(window.__bg.room()?.state?.moves)`);
      check('黑白棋手机点击棋盘落子，PC 同步并轮到白方电脑', actionOk, actionInfo);
      await phone.shot('pad-reversi.png');
    } else if (game.g === 'tictactoe') {
      await phone.js(`window.__ttt.clickCell(0)`);
      actionOk = !!(await pc.waitFor('井字棋手机落子', `window.__ttt.state().board[0] === 'X' && window.__ttt.state().turn === 'O'`, 8000));
      actionInfo = await pc.js(`JSON.stringify(window.__ttt.state())`);
      check('井字棋手机落子经房主中继回 PC 大屏', actionOk, actionInfo);
      await phone.shot('pad-tictactoe.png');
    } else if (game.g === 'checkers') {
      const mv = await phone.js(`(() => { const s = window.__checkers.state(); for (const k of Object.keys(s.board)) { if (s.board[k] !== 'red') continue; const l = window.__checkers.legal(Number(k)); if (l.length) return { from: Number(k), to: Number(l[0][0]) }; } return null; })()`);
      if (mv) await phone.js(`window.__checkers.clickKey(${mv.from}); window.__checkers.clickKey(${mv.to});`);
      actionOk = !!(await pc.waitFor('跳棋手机走子', `window.__checkers.state().moveCount >= 1`, 8000));
      actionInfo = JSON.stringify({ mv, moveCount: await pc.js(`window.__checkers.state().moveCount`) });
      check('跳棋手机走棋，PC 同步', !!mv && actionOk, actionInfo);
      await sleep(500);
      await phone.shot('pad-checkers.png');
    } else if (game.g === 'jungle') {
      const mv = await phone.js(`(() => { const s = window.__jungle.state(); for (let i = 0; i < s.cells.length; i++) { const p = s.cells[i]; if (!p || p.color !== 'red') continue; const l = window.__jungle.legal(i); if (l && l.length) return { from: i, to: l[0] }; } return null; })()`);
      if (mv) await phone.js(`window.__jungle.clickCell(${mv.from}); window.__jungle.clickCell(${mv.to});`);
      actionOk = !!(await pc.waitFor('斗兽棋手机走子', `window.__jungle.state().moveCount >= 1`, 8000));
      actionInfo = JSON.stringify({ mv, moveCount: await pc.js(`window.__jungle.state().moveCount`) });
      check('斗兽棋手机走棋，PC 同步', !!mv && actionOk, actionInfo);
      await phone.shot('pad-jungle.png');
    } else if (game.g === 'army') {
      const mv = await phone.js(`(() => { const s = window.__army.state(); for (let i = 0; i < s.cells.length; i++) { const p = s.cells[i]; if (!p || p.color !== s.myColor) continue; const l = window.__army.legal(i); if (l && l.length) return { from: i, to: l[0] }; } return null; })()`);
      if (mv) await phone.js(`window.__army.clickCell(${mv.from}); window.__army.clickCell(${mv.to});`);
      actionOk = !!(await pc.waitFor('军棋手机走子', `window.__army.state().moveCount >= 1`, 8000));
      actionInfo = JSON.stringify({ mv, moveCount: await pc.js(`window.__army.state().moveCount`) });
      check('军棋手机走棋，PC 同步', !!mv && actionOk, actionInfo);
      await phone.shot('pad-army.png');
    } else if (game.g === 'sanguo') {
      const mv = await phone.js(`(() => { const s = window.__sanguo.state(); for (let i = 0; i < s.cells.length; i++) { const p = s.cells[i]; if (!p || p.seat !== s.mySeat || !p.kind) continue; const l = window.__sanguo.legal(i); if (l && l.length) return { from: i, to: l[0] }; } return null; })()`);
      if (mv) await phone.js(`window.__sanguo.click(${mv.from}); window.__sanguo.click(${mv.to});`);
      actionOk = !!(await pc.waitFor('三国手机走子', `window.__sanguo.state().moveCount >= 1`, 8000));
      actionInfo = JSON.stringify({ mv, moveCount: await pc.js(`window.__sanguo.state().moveCount`) });
      check('三国军棋手机走棋，PC 同步', !!mv && actionOk, actionInfo);
      await phone.shot('pad-sanguo.png');
    } else if (game.g === 'siguo') {
      const mv = await phone.js(`(() => { const s = window.__siguo.state(); for (let i = 0; i < s.cells.length; i++) { const p = s.cells[i]; if (!p || p.seat !== s.mySeat || !p.kind) continue; const l = window.__siguo.legal(i); if (l && l.length) return { from: i, to: l[0] }; } return null; })()`);
      if (mv) await phone.js(`window.__siguo.click(${mv.from}); window.__siguo.click(${mv.to});`);
      actionOk = !!(await pc.waitFor('四国手机走子', `window.__siguo.state().moveCount >= 1`, 8000));
      actionInfo = JSON.stringify({ mv, moveCount: await pc.js(`window.__siguo.state().moveCount`) });
      check('四国军棋手机走棋，PC 同步', !!mv && actionOk, actionInfo);
      await phone.shot('pad-siguo.png');
    }
    results[game.g] = ok && !!link && view.ctrl && view.sw <= view.iw + 1 && actionOk;
    check(`${game.g} 手柄流程无脚本报错`, pc.logs.length === 0 && phone.logs.length === 0, [...pc.logs, ...phone.logs].slice(0, 3).join(' | '));
    await pc.js(`${game.lobby}.action('close')`);
    await sleep(180);
  }
  await phone.close();

  // ================================================================ 模式 A：手机直接扫码入座（?table=N）
  console.log('模式 A · 手机直接扫码入座');
  pc.logs.length = 0;
  const mob = await newTab();
  mob.logs.length = 0;
  await pc.nav(ORIGIN + '/gomoku/');
  await pc.waitFor('模式A PC 10 桌', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`);
  await pc.click('[data-tbl-sit="1"]');
  await pc.waitFor('模式A PC 进桌', `!!document.querySelector('#tbl-start')`);
  const invite = await pc.js(`window.__bg.lobby().inviteLink()`);
  const mobPhone = await newTab('about:blank', true);
  await mobPhone.nav(invite);
  const seated = await mobPhone.waitFor('手机直接入座白方', `window.__bg.lobby().room?.mySeat === 'white' && !window.__bg.lobby().room?.isController`, 8000);
  check('手机扫邀请码直接坐进空位（模式 A，非手柄）', !!seated, await mobPhone.js(`JSON.stringify(window.__bg.lobby().room?.mySeat)`));
  const mobDims = await mobPhone.js(`({ sw: document.documentElement.scrollWidth, iw: innerWidth })`);
  check('模式 A 手机桌内面板无横向溢出', mobDims.sw <= mobDims.iw + 1, JSON.stringify(mobDims));
  await mobPhone.shot('mobile-direct-lobby.png');
  await pc.click('#tbl-start');
  const mobBoard = await mobPhone.waitFor('手机直接进入棋盘', `!!window.__bg.room()?.state && !!document.querySelector('#board-box canvas')`, 12000);
  const mobDims2 = await mobPhone.js(`({ sw: document.documentElement.scrollWidth, iw: innerWidth })`);
  check('模式 A 手机进入棋盘且无横向溢出', !!mobBoard && mobDims2.sw <= mobDims2.iw + 1, JSON.stringify(mobDims2));
  await mobPhone.shot('mobile-direct-gomoku.png');
  check('模式 A 页面无脚本报错', pc.logs.length === 0 && mobPhone.logs.length === 0 && mob.logs.length === 0, [...pc.logs, ...mobPhone.logs, ...mob.logs].slice(0, 3).join(' | '));
  await mobPhone.close();
  await pc.close();

  const passedGames = Object.entries(results).filter(([, v]) => v).map(([k]) => k);
  check('8 个游戏手柄流程全部通过', passedGames.length === 8, JSON.stringify(results));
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
