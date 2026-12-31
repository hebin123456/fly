/**
 * 浏览器端到端测试（无头 Edge + CDP）：
 *   - 主页 9 个游戏卡片 + 活跃桌子列表
 *   - 每个游戏：10 张桌子 → 坐下成为房主 → 加电脑 / 改规则 → 开局进入各自对局画面
 *   - 双人联机：井字棋（relay：intent / publish / 再来一局）、五子棋（auth：服务端权威 / SSE / 再来一局）
 *   - 密码桌 UI：设置密码 → 邀请链接进入弹密码框 → 错误提示 → 正确入座
 *   - 窄屏（390px）无横向溢出
 *
 * 用法：node tests/lobby-e2e.mjs [截图目录]
 * 自己拉起 deploy/fly/server.mjs（DIST_DIR=game/dist，随机端口）。
 */
import { boardPoint } from './board-point.mjs';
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
const PORT = 5960 + Math.floor(Math.random() * 120);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CDP = 9360 + Math.floor(Math.random() * 80);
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

// ---------------------------------------------------------------- 启动服务器 & 浏览器
const server = spawn(process.execPath, [serverPath], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, DIST_DIR: distDir, PORT: String(PORT), HOST: '127.0.0.1' },
});
server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

const userData = mkdtempSync(join(tmpdir(), 'lobby-edge-'));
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
async function newTab(url = 'about:blank') {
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
    ws,
    logs,
    send,
    async js(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.exception?.description };
      return r.result?.result?.value;
    },
    async waitFor(desc, expr, timeout = 12000, interval = 120) {
      const t0 = Date.now();
      let lastErr = '';
      while (Date.now() - t0 < timeout) {
        const v = await tab.js(expr);
        if (v && typeof v === 'object' && v.__err) lastErr = v.__err;
        else if (v) return v;
        await sleep(interval);
      }
      console.log('  ! timeout:', desc, lastErr ? `(${lastErr.split('\n')[0]})` : '');
      return false;
    },
    async nav(url) {
      await send('Page.navigate', { url });
      await sleep(120);
    },
    async shot(name) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
    },
    async click(sel) {
      return tab.js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
    },
    async mouse(x, y) {
      await send('Page.bringToFront').catch(() => {});
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await sleep(40);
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
  tabs.push(tab);
  return tab;
}

const GAME_PATHS = {
  fly: '/fly/',
  gomoku: '/gomoku/',
  reversi: '/reversi/',
  army: '/army/',
  siguo: '/siguo/',
  sanguo: '/sanguo/',
  checkers: '/checkers/',
  jungle: '/jungle/',
  tictactoe: '/tictactoe/',
};

try {
  const hz = await waitServer();
  check('服务器启动（3.2.4）', hz.ok && hz.version === '3.2.4', JSON.stringify(hz));
  await waitCdp();
  const page = await newTab();

  // ================================================================ 主页
  console.log('主页');
  await page.nav(ORIGIN + '/');
  await page.waitFor('主页卡片', `document.querySelectorAll('a.card').length >= 9`);
  const hub = await page.js(`(() => ({
    cards: [...document.querySelectorAll('a.card')].map(a => a.getAttribute('href')),
    rooms: document.getElementById('rooms-list')?.children.length,
    title: document.getElementById('rooms-title')?.textContent,
  }))()`);
  check(
    '主页有 9 个游戏入口',
    ['/fly/', '/gomoku/', '/reversi/', '/army/', '/siguo/', '/sanguo/', '/checkers/', '/jungle/', '/tictactoe/'].every((p) => hub.cards.includes(p)),
    JSON.stringify(hub.cards),
  );
  check('主页有「正在进行的桌子」区域', hub.title?.includes('正在进行的桌子'), hub.title);
  const visibleArt = await page.js(`[...document.querySelectorAll('.fly-plane,.jungle-animal,.army-chip')].filter(el => {
    const box = el.getBoundingClientRect(), art = el.closest('svg').getBoundingClientRect();
    return box.left >= art.left && box.right <= art.right && box.top >= art.top && box.bottom <= art.bottom;
  }).length`);
  check('首页飞机、军棋与斗兽棋插图动画保留原始位置', visibleArt === 5, visibleArt);
  await page.shot('hub.png');

  // ================================================================ 9 个游戏：10 桌 → 坐下 → 加电脑 → 开局
  for (const [g, path] of Object.entries(GAME_PATHS)) {
    console.log(`${g} 大厅与开局`);
    page.logs.length = 0;
    await page.nav(ORIGIN + path);
    const ok = await page.waitFor(`${g} 10 张桌子`, `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`);
    check(`${g} 显示 10 张桌子`, !!ok);
    const cardsInfo = await page.js(`(() => ({
      sit: document.querySelectorAll('[data-tbl-sit]').length,
      watch: document.querySelectorAll('[data-tbl-watch]').length,
      hero: document.querySelector('.tbl-hero')?.textContent || '',
    }))()`);
    check(`${g} 空桌都可坐下，说明首位坐下者为房主`, cardsInfo.sit === 10 && cardsInfo.hero.includes('房主'), JSON.stringify(cardsInfo).slice(0, 200));
    await page.js(`(() => { const i = document.getElementById('tbl-name'); if (i) { i.value = '测试员'; i.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
    const joining = await page.js(`(() => {
      const button = document.querySelector('[data-tbl-sit="1"]');
      button.click();
      return button.disabled && button.getAttribute('aria-busy') === 'true';
    })()`);
    if (g === 'gomoku') check('坐下立即显示等待状态并阻止重复点击', joining === true);
    const inRoom = await page.waitFor(`${g} 进入第 1 桌`, `!!document.querySelector('#tbl-start')`);
    check(`${g} 点坐后进入桌内面板`, !!inRoom);
    await page.waitFor(`${g} 按需载入邀请二维码`, `!!document.querySelector('#tbl-qr svg')`, 5000);
    const roomInfo = await page.js(`(() => ({
      role: document.querySelector('.tbl-role')?.textContent || '',
      link: document.getElementById('tbl-link')?.value || '',
      qr: !!document.querySelector('#tbl-qr svg'),
      rules: document.querySelectorAll('[data-rule-key]').length,
      name: window.__lobbyName || '',
    }))()`);
    check(`${g} 首位坐下者是房主且显示邀请链接/二维码`, roomInfo.role.includes('房主') && roomInfo.link.includes('table=1') && roomInfo.qr, JSON.stringify(roomInfo).slice(0, 200));

    // 给所有空位添加电脑
    for (let round = 0; round < 4; round++) {
      const has = await page.js(`!!document.querySelector('[data-seat-addai]')`);
      if (!has) break;
      await page.click('[data-seat-addai]');
      await sleep(260);
    }
    const startReady = await page.waitFor(`${g} 开始按钮可用`, `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled; })()`);
    check(`${g} 添加电脑后可以开始`, !!startReady);
    if (g === 'fly') {
      check('飞行棋桌内可修改规则（出子 / 天气 / 叠子）', (await page.js(`document.querySelectorAll('[data-rule-key]').length`)) >= 3);
      const before = await page.js(`document.getElementById('view-game').classList.contains('hidden')`);
      check('开局前处于大厅视图', before === true);
    }
    if (g === 'gomoku') {
      // 暂存推送，确保开局和落子都能单靠 HTTP 回执完成。之后按序放回，检查没有重复驱动棋盘。
      const starting = await page.js(`(() => {
        const lobby = window.__bg.lobby(), es = lobby.es;
        const apply = es.onmessage, receive = lobby.opts.onRoom, queue = [], frames = [];
        lobby.opts.onRoom = (room, events, ctrl) => {
          frames.push(room.version);
          receive(room, events, ctrl);
        };
        es.onmessage = e => queue.push(e);
        window.flushFrames = () => {
          es.onmessage = apply;
          queue.forEach(e => apply(e));
          lobby.opts.onRoom = receive;
          return queue.length >= 2 && frames.length === new Set(frames).size && frames.every((v,i) => !i || v > frames[i-1]);
        };
        const button = document.getElementById('tbl-start');
        button.click();
        return button.disabled && button.getAttribute('aria-busy') === 'true';
      })()`);
      check('开局等待期间不重复提交', starting === true);
    } else await page.click('#tbl-start');

    if (g !== 'fly') {
      const visible = await page.waitFor(g + ' 立体棋盘', "document.querySelector('.board-depth')?.offsetWidth > 0");
      const toggled = await page.js(`(() => {
        const board = document.querySelector('.board-depth');
        const btn = document.querySelector('.board-view-toggle');
        const tilted = () => getComputedStyle(board).transform.startsWith('matrix3d');
        if (!board || !btn || !tilted()) return false;
        btn.click();
        const flat = !tilted() && btn.getAttribute('aria-pressed') === 'false' && localStorage.getItem('board-view-${g}') === 'flat';
        btn.click();
        return flat && tilted() && btn.getAttribute('aria-pressed') === 'true' && board.isConnected;
      })()`);
      check(g + ' 可在原棋盘切换立体和俯视，记住本机选择', !!visible && toggled === true, JSON.stringify(toggled));
    }

    let ready = false;
    if (g === 'fly') {
      ready = await page.waitFor('飞行棋对局视图', `!document.getElementById('view-game').classList.contains('hidden') && !!window.__fxq.state()`, 15000);
      check('飞行棋开局显示棋盘（1 人 + 3 电脑）', !!ready && (await page.js(`window.__fxq.state().players.length`)) === 4);
      await page.click('#btn-roll');
      const rolled = await page.waitFor('掷骰', `window.__fxq.state().rollCount >= 1`, 8000);
      check('飞行棋点击掷骰子生效', !!rolled, await page.js(`JSON.stringify({ roll: window.__fxq.state().rollCount, phase: window.__fxq.state().phase, turn: window.__fxq.state().turn })`));
      await sleep(600);
      await page.shot('fly-game.png');
    } else if (g === 'gomoku' || g === 'reversi') {
      ready = await page.waitFor(`${g} 棋盘`, `!!document.querySelector('#board-box canvas') && !!window.__bg.room()?.state`, 15000);
      check(`${g} 开局显示棋盘`, !!ready);
      if (g === 'gomoku') {
        const pt = await boardPoint(page, 7, 7);
        const preview = await page.js(`(async () => {
          const lobby = window.__bg.lobby(), action = lobby.action;
          let fail, count = 0;
          lobby.action = () => { count++; return new Promise(resolve => { fail = resolve; }); };
          const canvas = document.querySelector('#board-box canvas');
          const fire = () => canvas.dispatchEvent(new MouseEvent('click', {clientX:${pt.x}, clientY:${pt.y}}));
          fire(); fire();
          const pending = canvas.getAttribute('aria-busy') === 'true' && !window.__bg.room().state.moves.length;
          lobby.action = action;
          fail(null);
          await Promise.resolve();
          return pending && count === 1 && !canvas.hasAttribute('aria-busy') && !window.__bg.room().state.moves.length;
        })()`);
        check('落子预览不提前记谱，连点只提交一次，失败后可重试', preview === true, JSON.stringify(preview));
        await page.mouse(pt.x, pt.y);
        const confirmed = await page.waitFor('回执直接确认落子', 'window.__bg.room()?.state?.board[7][7] === 1', 3000);
        check('推送延迟时回执直接确认落子，迟到的开局与落子不重复生效', !!confirmed && await page.js('window.flushFrames()') === true);
        const placed = await page.waitFor('五子棋落子+电脑应手', `window.__bg.room()?.state?.moves?.length >= 2 && window.__bg.room().state.board[7][7] === 1`, 10000);
        check('五子棋真实点击落子，电脑随后应手', !!placed, await page.js(`JSON.stringify(window.__bg.room()?.state?.moves?.length)`));
      } else {
        // 提示点画在格子中心 pad+(i+0.5)*cell，点击命中用 floor：点第 (2,3) 格中心必须落在 (2,3)，不能落到相邻格
        // 提示点/棋子画在格子中心 pad+(i+0.5)*cell，点击命中用 floor：点第 (2,3) 格中心必须落在 (2,3)，不能落到相邻格
        const pt = await boardPoint(page, 2, 3);
        await page.mouse(pt.x, pt.y);
        const placed = await page.waitFor('黑白棋落子+AI 应手', `window.__bg.room()?.state?.moves?.length >= 2`, 10000);
        const landed = await page.js(`window.__bg.room()?.state?.board?.[2]?.[3] === 1`);
        check('黑白棋真实点击落子（点哪落哪）+AI 白方随后应手', !!placed && !!landed, await page.js(`JSON.stringify({ moves: window.__bg.room()?.state?.moves?.length, at23: window.__bg.room()?.state?.board?.[2]?.[3] })`));
        const flipInfo = await page.waitFor('黑白棋翻转动效启动', `(() => { const f = window.__bg.flip?.(); return !!f && f.flips >= 1; })()`, 3000);
        check('黑白棋吃子翻面有翻转动效（被翻棋子逐枚翻转）', !!flipInfo, await page.js(`JSON.stringify(window.__bg.flip?.())`));
      }
      await sleep(300);
      await page.shot(`${g}-game.png`);

      // 悔棋（对电脑立即生效，撤回自己上一手及电脑应手）
      await page.js(`document.getElementById('btn-undo').click()`);
      const undoOk = await page.waitFor(`${g} 悔棋生效`, `(() => { const s = window.__bg.room()?.state; return !!s && s.moves.length === 0 && s.turn === 'black'; })()`, 5000);
      check(`${g} 对电脑悔棋：撤回自己上一手并轮到自己`, !!undoOk, await page.js(`JSON.stringify(window.__bg.room()?.state?.moves?.length)`));

      // 再落一手（电脑应手），随后认输并复盘
      const pt2 = g === 'gomoku' ? await boardPoint(page, 0, 14) : await boardPoint(page, 2, 3);
      // 服务器收到走法，但回执一直挂起且代理缓存了 SSE。只允许通过状态核对恢复。
      await page.js(`(() => {
        const es = window.__bg.lobby().es, receive = es.onmessage, original = window.fetch;
        const canvas = document.querySelector('#board-box canvas'), buffered = [];
        let count = 0, aborted = false;
        es.onmessage = ev => buffered.push(ev);
        window.fetch = async (url, options) => {
          if (!String(url).endsWith('/action') || JSON.parse(options.body).action !== 'move') return original(url, options);
          count++;
          await original(url, options);
          return new Promise((resolve, reject) => {
            const stop = () => { aborted = true; reject(new DOMException('confirmed', 'AbortError')); };
            if (options.signal.aborted) stop();
            else options.signal.addEventListener('abort', stop, { once: true });
          });
        };
        window.restoreMoves = () => {
          window.fetch = original;
          es.onmessage = receive;
          const before = window.__bg.room().version;
          buffered.forEach(e => receive(e));
          const room = window.__bg.room();
          return count === 1 && aborted && canvas.isConnected && !canvas.hasAttribute('aria-busy') &&
            room.version === before && room.state.moves.length === 2 && room.state.turn === 'black';
        };
      })()`);
      await page.mouse(pt2.x, pt2.y);
      const movedAgain = await page.waitFor(`${g} 再次落子并等电脑应手`, `window.__bg.room()?.state?.moves?.length >= 2`, 10000);
      const recovered = await page.js('window.restoreMoves()');
      check(`${g} 回执与推送同时延迟时自动解除落子等待、显示电脑应手，迟到帧不回退`, !!movedAgain && recovered);
      if (g === 'gomoku') check('五子棋透视远端角点准确命中', await page.js('window.__bg.room().state.board[0][14] === 1'));
      await page.js(`document.getElementById('btn-resign').click()`);
      const armedText = await page.js(`document.getElementById('btn-resign')?.textContent || ''`);
      await page.js(`document.getElementById('btn-resign').click()`);
      const resigned = await page.waitFor(`${g} 认输结束`, `(() => { const s = window.__bg.room()?.state; return !!s && s.finished === true && s.winner === 'white' && s.resignedBy === 'black'; })()`, 5000);
      check(`${g} 认输需二次确认，认输后判对方胜`, !!movedAgain && armedText.includes('确认') && !!resigned, JSON.stringify({ armedText, st: await page.js(`JSON.stringify({ f: window.__bg.room()?.state?.finished, w: window.__bg.room()?.state?.winner })`) }));

      const replayBtn = await page.waitFor(`${g} 结束后出现复盘按钮`, `!!document.getElementById('btn-replay')`, 3000);
      await page.js(`document.getElementById('btn-replay').click()`);
      const rpOpen = await page.waitFor(`${g} 复盘弹窗`, `(() => { const r = window.__bg.replay?.(); return !!r && r.open && r.index === 0 && r.frames >= 3 && !!document.querySelector('#bg-replay-canvas'); })()`, 3000);
      const rpInfo = await page.js(`(() => { const r = window.__bg.replay(); return { index: r.index, frames: r.frames, result: r.result, title: document.getElementById('bg-replay-title').textContent, boardW: document.getElementById('bg-replay-canvas')?.width || 0 }; })()`);
      await page.js(`document.getElementById('bg-replay-next').click()`);
      const rpStep = await page.js(`window.__bg.replay().index`);
      await page.js(`document.getElementById('bg-replay-last').click()`);
      const rpEnd = await page.js(`(() => { const r = window.__bg.replay(); return { index: r.index, frames: r.frames, info: document.getElementById('bg-replay-info').textContent }; })()`);
      await page.shot(`${g}-replay.png`);
      await page.js(`document.getElementById('bg-replay-close').click()`);
      const rpClosed = await page.js(`window.__bg.replay().open === false`);
      check(`${g} 结束后可复盘（开局/下一手/末手/关闭，含认输结果）`, !!replayBtn && !!rpOpen && rpInfo.boardW > 0 && rpStep === 1 && rpEnd.index === rpEnd.frames - 1 && rpEnd.info.includes('认输') && !!rpClosed, JSON.stringify({ rpInfo, rpStep, rpEnd }));
    } else if (g === 'army') {
      ready = await page.waitFor('军棋布阵', `!document.getElementById('game-root').classList.contains('hidden') && window.__army.state()?.phase === 'deploy'`, 15000);
      const info = await page.js(`(() => { const v = window.__army.state(); return { pieces: document.querySelectorAll('#army-board .piece').length, hidden: document.querySelectorAll('#army-board .piece.hidden').length, lines: document.querySelectorAll('#army-board .rail-svg line').length, campLinks: document.querySelectorAll('#army-board .rail-svg line[data-camp-link]').length, campText: getComputedStyle(document.querySelector('#army-board .cell.camp'), '::after').content, ready: v.ready }; })()`);
      check('军棋先进入布阵阶段，显示 50 子（25 枚背面）、铁道与行营斜角连通线', !!ready && info.pieces === 50 && info.hidden === 25 && info.campLinks > 0 && info.lines > 14 && info.campText.includes('行营'), JSON.stringify(info));
      await page.shot('army-deploy.png');
      await page.click('#btn-auto-deploy');
      await sleep(400);
      await page.click('#btn-ready');
      ready = await page.waitFor('军棋开战', `window.__army.state()?.phase === 'play'`, 12000);
      check('军棋随机布阵+确认后开战', !!ready);
      await sleep(400);
      const trayInit = await page.js(`window.__army.tray()`);
      check('军棋我方棋盒（记牌器）显示 25 枚己方棋子且开局全部存活', trayInit.visible && trayInit.total === 25 && trayInit.alive === 25 && trayInit.dead === 0 && trayInit.count.includes('25 / 25'), JSON.stringify(trayInit));
      // 标记敌方未知棋子（仅自己可见，可清除）
      const hidden = await page.js(`(() => { const v = window.__army.state(); const p = v.cells.find((x) => x && x.hidden && x.color !== v.myColor); return p || null; })()`);
      const markPos = await page.js(`(() => { const v = window.__army.state(); return v.cells.findIndex((x) => x && x.hidden && x.color !== v.myColor); })()`);
      await page.js(`document.querySelector('#army-board .cell[data-i="${markPos}"]').click()`);
      const popOpen = await page.waitFor('军棋标记弹窗', `!document.getElementById('mark-pop').classList.contains('hidden')`, 3000);
      await page.click('[data-mark-kind="司令"]');
      const marked = await page.waitFor(
        '军棋未知子出现标记徽章',
        `(() => { const b = document.querySelector('#army-board .cell[data-i="${markPos}"] .mark-badge'); return !!b && b.textContent === '司令' && Object.keys(window.__army.marks()).length === 1; })()`,
        3000,
      );
      check('军棋未知子可标记判断的兵种（仅自己可见）', !!hidden && !!popOpen && !!marked, await page.js(`JSON.stringify(window.__army.marks())`));
      await page.shot('army-marked.png');
      await page.js(`document.querySelector('#army-board .cell[data-i="${markPos}"]').click()`);
      await sleep(200);
      await page.js(`document.getElementById('mark-clear').click()`);
      const cleared = await page.waitFor('军棋清除标记', `!window.__army.marks?.() || Object.keys(window.__army.marks()).length === 0`, 3000);
      check('军棋标记可以清除', !!cleared);

      // 观战者看不到暗子兵种
      const specArmy = await newTab();
      specArmy.logs.length = 0;
      await specArmy.nav(ORIGIN + '/army/?table=1');
      const specArmyIn = await specArmy.waitFor('军棋观战进桌', `(() => { const r = window.__army?.lobby?.().room; const v = window.__army?.state?.(); return !!r && r.table === 1 && r.mySeat === null && !!v && r.started; })()`, 9000);
      const specArmyInfo = await specArmy.js(`(() => { const v = window.__army.state(); const hiddenLeak = v.cells.filter((p) => p && p.kind && !p.revealed && !p.flagShown && !p.faceUp).length; const logLeak = v.log.filter((t) => t.includes(' 攻 ') && /司令|军长|师长|旅长|团长|营长|连长|排长|工兵|炸弹|地雷|军旗/.test(t)).length; return { mySeat: v.mySeat, hiddenLeak, logLeak, badges: document.querySelectorAll('#army-board .mark-badge').length, shown: document.querySelectorAll('#army-board .piece:not(.hidden)').length, sub: document.getElementById('sub-text').textContent }; })()`);
      check('军棋观战看不到暗子兵种、战报不泄露兵种', !!specArmyIn && specArmyInfo.mySeat === null && specArmyInfo.hiddenLeak === 0 && specArmyInfo.logLeak === 0 && specArmyInfo.badges === 0 && specArmyInfo.sub.includes('观战'), JSON.stringify({ specArmyIn, specArmyInfo }));
      await specArmy.close();

      // 司令阵亡 → 双方军旗位置亮出（构造双方司令对撞的局面，通过房主 intent 正常走子）
      const setup = await page.js(`(() => {
        const f = window.__army.full();
        const mk = (color, kind, rank) => ({ id: 9000 + Math.floor(Math.random() * 1000), uid: 'e2e-' + Math.random().toString(36).slice(2, 8), color, kind, rank, revealed: true, faceUp: false });
        const idx = (r, c) => r * 5 + c;
        const redFlag = f.cells.find((p) => p && p.color === 'red' && p.kind === '军旗');
        const blackFlag = f.cells.find((p) => p && p.color === 'black' && p.kind === '军旗');
        f.cells.fill(null);
        f.cells[idx(11, 1)] = redFlag;
        f.cells[idx(0, 1)] = blackFlag;
        f.cells[idx(5, 2)] = mk('red', '司令', 9);
        f.cells[idx(6, 2)] = mk('black', '司令', 9);
        f.cells[idx(10, 0)] = mk('black', '工兵', 1);
        f.cells[idx(1, 0)] = mk('red', '排长', 2);
        f.phase = 'play'; f.over = false; f.winnerSeat = null; f.turn = 'red'; f.flagRevealed = { red: false, black: false };
        f.seatColor = { red: 'red', black: 'black' };
        return { from: idx(5, 2), to: idx(6, 2), blackFlagIdx: idx(0, 1) };
      })()`);
      await page.js(`window.__army.lobby().action('intent', { intent: { type: 'move', from: ${setup.from}, to: ${setup.to} } })`);
      const revealed = await page.waitFor(
        '军棋司令阵亡后亮出军旗',
        `(() => { const v = window.__army.state(); return !!v && v.flagRevealed?.red === true && v.flagRevealed?.black === true && document.querySelectorAll('#army-board .piece.flag-revealed').length >= 1; })()`,
        5000,
      );
      const flagInfo = await page.js(`(() => { const v = window.__army.state(); return { flagRevealed: v.flagRevealed, blackFlagShown: v.cells[${setup.blackFlagIdx}]?.flagShown === true && v.cells[${setup.blackFlagIdx}]?.kind === '军旗', flagEls: [...document.querySelectorAll('#army-board .piece.flag-revealed')].map((e) => e.textContent), log: v.log.slice(0, 3) }; })()`);
      check(
        '军棋司令阵亡后自动亮出该方军旗位置',
        !!revealed && flagInfo.blackFlagShown && flagInfo.flagEls.includes('军旗') && flagInfo.log.some((t) => t.includes('司令阵亡') && t.includes('军旗位置亮出')),
        JSON.stringify(flagInfo),
      );
      await page.shot('army-flag-reveal.png');
      await sleep(400);
      await page.shot('army-game.png');

      // 战斗后不自动亮明/标记敌方兵种（防泄露）：红方连长被黑方司令吃掉后，黑方司令仍为暗子且没有自动标记徽章
      const setup2 = await page.js(`(() => {
        const f = window.__army.full();
        const mk = (color, kind, rank, uid) => ({ id: 9100 + Math.floor(Math.random() * 1000), uid, color, kind, rank, revealed: false, faceUp: false });
        const idx = (r, c) => r * 5 + c;
        const redFlag = f.cells.find((p) => p && p.color === 'red' && p.kind === '军旗');
        const blackFlag = f.cells.find((p) => p && p.color === 'black' && p.kind === '军旗');
        f.cells.fill(null);
        f.cells[idx(11, 1)] = redFlag;
        f.cells[idx(0, 1)] = blackFlag;
        f.cells[idx(5, 2)] = mk('red', '连长', 3, 'e2e-red-co');
        f.cells[idx(6, 2)] = mk('black', '司令', 9, 'e2e-black-co');
        f.phase = 'play'; f.over = false; f.winnerSeat = null; f.turn = 'red'; f.flagRevealed = { red: false, black: false };
        f.seatColor = { red: 'red', black: 'black' };
        window.__army.syncView();
        return { from: idx(5, 2), to: idx(6, 2) };
      })()`);
      await page.js(`window.__army.lobby().action('intent', { intent: { type: 'move', from: ${setup2.from}, to: ${setup2.to} } })`);
      const leakWait = await page.waitFor('军棋战斗后不自动亮明', `(() => { const v = window.__army.state(); return !!v && v.log[0] && v.log[0].includes(' 攻 ') && v.cells[${setup2.to}] && v.cells[${setup2.to}].color === 'black'; })()`, 5000);
      const leakInfo = await page.js(`(() => { const f = window.__army.full(); if (f) f.turn = 'red'; const v = window.__army.state(); const p = v.cells[${setup2.to}]; const cell = document.querySelector('#army-board .cell[data-i="${setup2.to}"]'); const badge = cell?.querySelector('.mark-badge'); return { hidden: p?.hidden === true, kind: p?.kind ?? null, revealed: !!p?.revealed, badge: badge ? badge.textContent : '', domHidden: !!cell?.querySelector('.piece.hidden'), marks: window.__army.marks(), log0: v.log[0], flagRevealed: v.flagRevealed, trayDead: document.querySelectorAll('#tray-card .tray-piece.dead').length, deadCo: !!document.querySelector('#tray-card .tray-piece.dead[data-kind="连长"]') }; })()`);
      check('军棋战斗后被吃子不自动亮明/泄露具体兵种，而是保守自动标记为比阵亡子大一级（连长→营长），己方棋盒对应棋子置灰', !!leakWait && leakInfo.hidden && leakInfo.kind === null && !leakInfo.revealed && leakInfo.badge === '营长' && leakInfo.domHidden && Object.values(leakInfo.marks).includes('营长') && !/司令|军长|师长|旅长|团长|营长|连长|排长|工兵|炸弹|地雷|军旗/.test(leakInfo.log0) && leakInfo.trayDead >= 1 && leakInfo.deadCo, JSON.stringify(leakInfo));

      // 自动录制（仅浏览器会话 sessionStorage）+ 结束后复盘
      const setup3 = await page.js(`(() => {
        const f = window.__army.full();
        const idx = (r, c) => r * 5 + c;
        const redFlag = f.cells.find((p) => p && p.color === 'red' && p.kind === '军旗');
        f.cells.fill(null);
        f.cells[idx(11, 1)] = redFlag;
        f.cells[idx(5, 2)] = { id: 9201, uid: 'e2e-r-general', color: 'red', kind: '司令', rank: 9, revealed: false, faceUp: false };
        f.cells[idx(6, 2)] = { id: 9202, uid: 'e2e-b-flag', color: 'black', kind: '军旗', rank: 0, revealed: false, faceUp: false };
        f.phase = 'play'; f.over = false; f.winnerSeat = null; f.turn = 'red'; f.flagRevealed = { red: false, black: false };
        f.seatColor = { red: 'red', black: 'black' };
        return { from: idx(5, 2), to: idx(6, 2) };
      })()`);
      await page.js(`window.__army.lobby().action('intent', { intent: { type: 'move', from: ${setup3.from}, to: ${setup3.to} } })`);
      const overWait = await page.waitFor('军棋对局结束', `window.__army.state()?.over === true`, 5000);
      const recInfo = await page.waitFor('军棋自动录制并出现复盘按钮', `(() => { const r = window.__army.record?.(); const b = document.getElementById('btn-replay'); return !!r && r.frames >= 2 && r.over && r.stored >= 1 && !!b && !b.classList.contains('hidden'); })()`, 4000);
      await page.js(`document.getElementById('btn-replay').click()`);
      const replayOpen = await page.waitFor('军棋复盘弹窗打开', `(() => { const r = window.__army.replay?.(); return !!r && r.open && document.querySelectorAll('#replay-board .cell').length === 60 && document.querySelectorAll('#replay-board .piece').length > 0; })()`, 4000);
      const replayStart = await page.js(`(() => { const r = window.__army.replay(); return { index: r.index, frames: r.frames, title: document.getElementById('replay-title').textContent, pieces: document.querySelectorAll('#replay-board .piece').length, info: document.getElementById('replay-info').textContent }; })()`);
      await page.js(`document.getElementById('replay-next').click()`);
      const replayStep = await page.js(`(() => { const r = window.__army.replay(); return { index: r.index, title: document.getElementById('replay-title').textContent }; })()`);
      await page.js(`document.getElementById('replay-last').click()`);
      const replayEnd = await page.js(`(() => { const r = window.__army.replay(); return { index: r.index, frames: r.frames, title: document.getElementById('replay-title').textContent, info: document.getElementById('replay-info').textContent, lastTo: !!document.querySelector('#replay-board .cell.last-to .piece') }; })()`);
      check('军棋自动录制到浏览器会话（sessionStorage）且结束后可打开复盘逐步回看', !!overWait && !!recInfo && !!replayOpen && replayStart.index === 0 && replayStart.pieces === 50 && replayStep.index === 1 && replayEnd.index === replayEnd.frames - 1 && replayEnd.lastTo === true && replayEnd.info.includes('获胜'), JSON.stringify({ recInfo, replayStart, replayStep, replayEnd }));
      await page.shot('army-replay.png');
      await page.js(`document.getElementById('replay-close').click()`);
      const replayClosed = await page.js(`window.__army.replay().open === false`);
      check('军棋复盘弹窗可关闭', !!replayClosed, '');

      // 自动标记合并规则 / 司令撞死 / 后两排撞死不标
      const autoRes = await page.js(`(() => {
        const s = window.__army;
        const f = s.full();
        const idx = (r, c) => r * 5 + c;
        const mk = (color, kind, rank, uid) => ({ id: Math.floor(Math.random() * 1e6) + 1, uid, color, kind, rank, revealed: false, faceUp: false });
        const setup = (cells, turn) => {
          f.cells.fill(null);
          f.cells[idx(11, 1)] = mk('red', '军旗', 0, 'rf');
          f.cells[idx(0, 1)] = mk('black', '军旗', 0, 'bf');
          for (const [i, p] of cells) f.cells[i] = p;
          f.phase = 'play'; f.over = false; f.winnerSeat = null; f.turn = turn; f.flagRevealed = { red: false, black: false };
          f.seatColor = { red: 'red', black: 'black' };
          s.syncView();
        };
        const move = (seat, from, to) => { const ok = s.hostApply(seat, { type: 'move', from, to }); s.syncView(); return ok; };
        const out = {};
        // A：已标 排长（更小），连长被吃推断营长更大 → 覆盖为营长
        s.clearMarks();
        s.setMark('bA', '排长');
        setup([[idx(7, 2), mk('red', '连长', 3, 'rA')], [idx(6, 2), mk('black', '司令', 9, 'bA')]], 'black');
        out.aMove = move('black', idx(6, 2), idx(7, 2));
        out.aMark = s.marks()['bA'] || '';
        // B：已标 旅长（更大），黑司令吃掉红连长（推断营长更小）→ 保持旅长不动
        s.clearMarks();
        s.setMark('bB', '旅长');
        setup([[idx(7, 2), mk('red', '连长', 3, 'rB')], [idx(6, 2), mk('black', '司令', 9, 'bB')]], 'black');
        out.bMove = move('black', idx(6, 2), idx(7, 2));
        out.bMark = s.marks()['bB'] || '';
        // C：未标大小，黑司令吃掉红团长 → 自动标旅长
        s.clearMarks();
        setup([[idx(7, 2), mk('red', '团长', 5, 'rC')], [idx(6, 2), mk('black', '司令', 9, 'bC')]], 'black');
        out.cMove = move('black', idx(6, 2), idx(7, 2));
        out.cMark = s.marks()['bC'] || '';
        // D：司令撞死 → 对方必是地雷
        s.clearMarks();
        setup([[idx(5, 2), mk('red', '司令', 9, 'rD')], [idx(6, 2), mk('black', '地雷', 0, 'bD')]], 'red');
        out.dMove = move('red', idx(5, 2), idx(6, 2));
        out.dMark = s.marks()['bD'] || '';
        // E：撞死在对方倒数第二排（黑方 row=1）→ 可能踩雷，不自动标
        s.clearMarks();
        setup([[idx(2, 2), mk('red', '排长', 2, 'rE')], [idx(1, 2), mk('black', '司令', 9, 'bE')]], 'red');
        out.eMove = move('red', idx(2, 2), idx(1, 2));
        out.eMark = s.marks()['bE'] || '';
        return out;
      })()`);
      check(
        '军棋自动标记规则：未标按大一级标；旧标更大保留、更小覆盖；司令撞死标地雷；对方倒数第二排撞死不标',
        autoRes.aMove === true && autoRes.aMark === '营长' && autoRes.bMove === true && autoRes.bMark === '旅长' && autoRes.cMove === true && autoRes.cMark === '旅长' && autoRes.dMove === true && autoRes.dMark === '地雷' && autoRes.eMove === true && autoRes.eMark === '',
        JSON.stringify(autoRes),
      );
      await sleep(200);
      // AI 增强：军旗被敌子直接威胁时，优先吃掉/换掉威胁子（会回吃）
      const aiThreat = await page.js(`(() => {
        const f = window.__army.full();
        const mk = (color, kind, rank) => ({ id: 9500 + Math.floor(Math.random() * 1000), uid: 'ai-' + Math.random().toString(36).slice(2, 7), color, kind, rank, revealed: true, faceUp: false });
        const idx = (r, c) => r * 5 + c;
        f.cells.fill(null);
        f.cells[idx(11, 1)] = mk('red', '军旗', 0);
        f.cells[idx(0, 1)] = mk('black', '军旗', 0);
        f.cells[idx(10, 1)] = mk('black', '连长', 3);
        f.cells[idx(9, 1)] = mk('red', '营长', 4);
        f.cells[idx(8, 4)] = mk('red', '排长', 2);
        f.phase = 'play'; f.over = false; f.turn = 'red'; f.seatColor = { red: 'red', black: 'black' };
        const act = window.__army.aiChoose('red', 'hard');
        return act;
      })()`);
      check('军棋 AI 增强：军旗被威胁时会优先吃掉/换掉来犯敌子', !!aiThreat && aiThreat.to === 51 && aiThreat.from === 46, JSON.stringify(aiThreat));

      // 认输（二次确认）
      await page.js(`document.getElementById('btn-resign').click()`);
      const rArmyArmed = await page.js(`document.getElementById('btn-resign').textContent`);
      await page.js(`document.getElementById('btn-resign').click()`);
      const rArmy = await page.waitFor('军棋认输', `(() => { const v = window.__army.state(); return !!v && v.over === true && v.winnerSeat === 'black'; })()`, 4000);
      check('军棋可认输：二次确认后本局判对方胜', !!rArmy && rArmyArmed.includes('确认'), JSON.stringify(await page.js(`JSON.stringify(window.__army.state()?.winnerSeat)`)));
    } else if (g === 'siguo') {
      ready = await page.waitFor('四国布阵', `!document.getElementById('game-root').classList.contains('hidden') && window.__siguo.state()?.phase === 'deploy' && document.querySelectorAll('#sg-board .sg-rail-svg path').length >= 8`, 15000);
      const info = await page.js(`(() => ({ pieces: document.querySelectorAll('#sg-board .piece').length, hidden: document.querySelectorAll('#sg-board .piece.hidden').length, lines: document.querySelectorAll('#sg-board .sg-rail-svg line').length, paths: document.querySelectorAll('#sg-board .sg-rail-svg path').length, campLinks: document.querySelectorAll('#sg-board .sg-rail-svg line[data-camp-link]').length, campText: getComputedStyle(document.querySelector('#sg-board .cell.camp'), '::after').content, cells: document.querySelectorAll('#sg-board .cell').length, camps: document.querySelectorAll('#sg-board .cell.camp').length, nine: document.querySelectorAll('#sg-board .cell.nine').length, center: document.querySelectorAll('#sg-board .cell.center').length, cellCount: window.__siguo.cellCount(), campCount: window.__siguo.campCount(), rails: window.__siguo.railLines().length, curves: window.__siguo.curvePairs().length, hiddenSeats: [...new Set([...document.querySelectorAll('#sg-board .piece.hidden')].map((e) => [...e.classList].find((c) => c.startsWith('p-'))))].sort() }))()`);
      check('四国军棋标准棋盘：129 点（四方各 30 + 中央九宫 9，20 行营）、100 子（75 枚背面按玩家分三色）、14 条贯通直线铁道 + 4 条内收弧线', !!ready && info.pieces === 100 && info.hidden === 75 && info.cells === 129 && info.cellCount === 129 && info.camps === 20 && info.campCount === 20 && info.nine === 9 && info.center === 1 && info.rails === 14 && info.curves === 4 && info.lines > 100 && info.campLinks > 0 && info.campText.includes('行营') && info.paths >= 8 && JSON.stringify(info.hiddenSeats) === JSON.stringify(['p-east', 'p-north', 'p-west']), JSON.stringify(info));
      const seatColors = await page.js(`(() => { const st = window.__siguo.state(); const counts = {}; for (const s of ['south','west','north','east']) counts[s] = st.cells.filter((p) => p && p.seat === s).length; const backCls = {}; for (const s of ['west','north','east']) { const el = [...document.querySelectorAll('#sg-board .piece.hidden')].find((e) => e.classList.contains('p-' + s)); backCls[s] = el ? getComputedStyle(el).backgroundImage.slice(0, 48) : ''; } return { counts, backCls, ownCls: document.querySelector('#sg-board .piece.mine')?.className || '' }; })()`);
      check('四国军棋四家各用一种颜色（玩家可见子为红 p-south，三家背面分别为蓝/紫/绿且底色不同）', seatColors.counts.south === 25 && seatColors.ownCls.includes('p-south') && new Set(Object.values(seatColors.backCls)).size === 3 && Object.values(seatColors.backCls).every((v) => v.length > 0), JSON.stringify(seatColors));
      await page.shot('siguo-deploy.png');
      await page.click('#btn-auto-deploy');
      await sleep(400);
      await page.click('#btn-ready');
      ready = await page.waitFor('四国开战', `window.__siguo.state()?.phase === 'play'`, 15000);
      check('四国军棋四方布阵完成开战', !!ready);
      await sleep(900);
      const deployed = await page.js('JSON.stringify(window.__siguo.full().cells)');
      await page.send('Page.reload');
      await sleep(250);
      const restored = await page.waitFor('四国军棋房主续局', `window.__siguo?.state()?.phase === 'play'`, 5000);
      check('四国军棋房主刷新保留全部布阵和开战状态', !!restored && typeof deployed === 'string'
        && deployed === await page.js('JSON.stringify(window.__siguo.full().cells)'));
      const info2 = await page.js(`(() => ({ paths: document.querySelectorAll('#sg-board .sg-rail-svg path').length, lines: document.querySelectorAll('#sg-board .sg-rail-svg line').length, status: document.getElementById('status-text').textContent }))()`);
      check('四国对局中弧形铁道保持渲染', info2.paths >= 8 && info2.lines > 100, JSON.stringify(info2));
      await page.shot('siguo-game.png');

      // 标记敌方暗子（仅自己可见，可清除）
      const sgHiddenPos = await page.js(`(() => { const v = window.__siguo.state(); return v.cells.findIndex((x) => x && x.hidden && x.seat !== v.mySeat); })()`);
      await page.js(`document.querySelector('#sg-board .cell[data-i="${sgHiddenPos}"]').click()`);
      const sgPopOpen = await page.waitFor('四国军棋标记弹窗', `!document.getElementById('mark-pop').classList.contains('hidden') && document.querySelectorAll('#mark-grid [data-mark-kind]').length === 12`, 3000);
      await page.click('[data-mark-kind="军长"]');
      const sgMarked = await page.waitFor('四国军棋未知子出现标记徽章', `(() => { const b = document.querySelector('#sg-board .cell[data-i="${sgHiddenPos}"] .mark-badge'); return !!b && b.textContent === '军长' && Object.keys(window.__siguo.marks()).length === 1 && document.querySelectorAll('#sg-board .piece.hidden.marked').length >= 1; })()`, 3000);
      check('四国军棋敌方暗子可标记判断的兵种（仅自己可见）', sgHiddenPos >= 0 && !!sgPopOpen && !!sgMarked, await page.js(`JSON.stringify(window.__siguo.marks())`));
      await page.shot('siguo-marked.png');
      await page.js(`document.querySelector('#sg-board .cell[data-i="${sgHiddenPos}"]').click()`);
      await sleep(150);
      await page.js(`document.getElementById('mark-clear').click()`);
      const sgMarkCleared = await page.waitFor('四国军棋清除标记', `Object.keys(window.__siguo.marks()).length === 0 && document.querySelectorAll('#sg-board .mark-badge').length === 0`, 3000);
      check('四国军棋标记可以清除', !!sgMarkCleared);

      // 观战者看不到暗子兵种
      const specSiguo = await newTab();
      specSiguo.logs.length = 0;
      await specSiguo.nav(ORIGIN + '/siguo/?table=1');
      const specSiguoIn = await specSiguo.waitFor('四国观战进桌', `(() => { const r = window.__siguo?.lobby?.().room; const v = window.__siguo?.state?.(); return !!r && r.table === 1 && r.mySeat === null && !!v && r.started; })()`, 9000);
      const specSiguoInfo = await specSiguo.js(`(() => { const v = window.__siguo.state(); const hiddenLeak = v.cells.filter((p) => p && p.kind && !p.revealed && !p.flagShown).length; const logLeak = v.log.filter((t) => t.includes(' 攻 ') && /司令|军长|师长|旅长|团长|营长|连长|排长|工兵|炸弹|地雷|军旗/.test(t)).length; return { mySeat: v.mySeat, hiddenLeak, logLeak, status: document.getElementById('status-text').textContent, sub: document.getElementById('sub-text').textContent, badges: document.querySelectorAll('#sg-board .mark-badge').length }; })()`);
      await specSiguo.js(`(() => { for (const b of document.querySelectorAll('#sg-board .cell')) { const i = Number(b.dataset.i); const p = window.__siguo.state().cells[i]; if (p && p.hidden) { b.click(); break; } } })()`);
      const specSiguoPop = await specSiguo.js(`!document.getElementById('mark-pop').classList.contains('hidden')`);
      check('四国军棋观战看不到暗子兵种、战报不泄露、也不能标记', !!specSiguoIn && specSiguoInfo.mySeat === null && specSiguoInfo.hiddenLeak === 0 && specSiguoInfo.logLeak === 0 && specSiguoInfo.status.includes('观战') && specSiguoInfo.sub.includes('观战') && specSiguoInfo.badges === 0 && specSiguoPop === false, JSON.stringify({ specSiguoIn, specSiguoInfo, specSiguoPop }));
      await specSiguo.close();

      // 司令对撞阵亡 → 双方军旗位置亮出（构造局面后通过正常 intent 走子）
      const sgSetup = await page.js(`(() => {
        const f = window.__siguo.full();
        const idx = (r, c) => r * 17 + c;
        const mk = (seat, kind, rank) => ({ id: 8000 + Math.floor(Math.random() * 1000), seat, team: (seat === 'south' || seat === 'north') ? 'red' : 'blue', kind, rank, revealed: true });
        const westFlagIdx = f.cells.findIndex((p) => p && p.seat === 'west' && p.kind === '军旗');
        const a = idx(8, 8);
        const b = idx(8, 10);
        f.cells[a] = mk('south', '司令', 9);
        f.cells[b] = mk('west', '司令', 9);
        f.phase = 'play'; f.over = false; f.winnerTeam = null; f.turnSeat = 'south';
        f.out = { south: false, west: false, north: false, east: false };
        f.flagRevealed = { south: false, west: false, north: false, east: false };
        return { from: a, to: b, westFlagIdx };
      })()`);
      await page.js(`window.__siguo.lobby().action('intent', { intent: { type: 'move', from: ${sgSetup.from}, to: ${sgSetup.to} } })`);
      const sgRevealed = await page.waitFor(
        '四国司令阵亡后亮出军旗',
        `(() => { const v = window.__siguo.state(); return !!v && v.flagRevealed?.south === true && v.flagRevealed?.west === true && document.querySelectorAll('#sg-board .piece.flag-revealed').length >= 1; })()`,
        5000,
      );
      const sgFlagInfo = await page.js(`(() => { const v = window.__siguo.state(); return { flagRevealed: v.flagRevealed, westFlagShown: v.cells[${sgSetup.westFlagIdx}]?.flagShown === true && v.cells[${sgSetup.westFlagIdx}]?.kind === '军旗', flagEls: [...document.querySelectorAll('#sg-board .piece.flag-revealed')].map((e) => e.textContent), log: v.log.slice(0, 4) }; })()`);
      check(
        '四国军棋司令阵亡后自动亮出该方军旗位置（金色高亮 + 坐标日志）',
        !!sgRevealed && sgFlagInfo.westFlagShown && sgFlagInfo.flagEls.includes('军旗') && sgFlagInfo.log.some((t) => t.includes('南方司令阵亡') && t.includes('军旗位置亮出') && t.includes('行')) && sgFlagInfo.log.some((t) => t.includes('西方司令阵亡') && t.includes('军旗位置亮出')),
        JSON.stringify(sgFlagInfo),
      );
      await page.shot('siguo-flag-reveal.png');

      // 铁路走法：直线贯通九宫直达对家底线；内收弧线视为直道延续可转入相邻方位底线；阻挡与不能直角转弯
      const railRules = await page.js(`(() => {
        const f = window.__siguo.full();
        const idx = (r, c) => r * 17 + c;
        const mk = (seat, kind, rank) => ({ id: 8900 + Math.floor(Math.random() * 1000), uid: 't' + Math.random().toString(36).slice(2, 8), seat, team: (seat === 'south' || seat === 'north') ? 'red' : 'blue', kind, rank, revealed: true });
        const run = (startR, startC, kind, rank, blockers = []) => {
          f.cells.fill(null);
          f.cells[idx(startR, startC)] = mk('south', kind, rank);
          for (const [r, c] of blockers) f.cells[idx(r, c)] = mk('north', '连长', 3);
          return window.__siguo.legalFull(idx(startR, startC)).map(Number);
        };
        const straight = run(15, 6, '排长', 2);
        const straightSet = new Set(straight);
        const blocked = run(15, 6, '排长', 2, [[8, 6]]);
        const blockedSet = new Set(blocked);
        const rightCorner = run(15, 10, '排长', 2);
        const rightSet = new Set(rightCorner);
        const centerLine = run(5, 8, '排长', 2);
        const centerSet = new Set(centerLine);
        const eng = run(11, 6, '工兵', 1);
        const engSet = new Set(eng);
        const fromCorner = run(11, 6, '排长', 2);
        const cornerSet = new Set(fromCorner);
        return {
          straightCount: straight.length, hasNorthBack: straightSet.has(idx(1, 6)), hasWestBack: straightSet.has(idx(10, 1)),
          blockedHasNorthBack: blockedSet.has(idx(1, 6)), blockedHasWestBack: blockedSet.has(idx(10, 1)),
          rightHasNorth: rightSet.has(idx(1, 10)), rightHasEast: rightSet.has(idx(10, 15)),
          centerHasSouthFront: centerSet.has(idx(11, 8)), centerTurn: centerSet.has(idx(8, 11)),
          engHasCenter: engSet.has(idx(8, 8)),
          cornerHasCenter: cornerSet.has(idx(8, 8)), cornerHasNorthBack: cornerSet.has(idx(1, 6)), cornerHasWestBack: cornerSet.has(idx(10, 1)),
          arcs: window.__siguo.arcs().map((a) => [a.cr, a.cc]),
        };
      })()`);
      check(
        '四国军棋铁路直通：底线直行贯通九宫到对家底线；内收弧线视为直道可转入相邻方位底线；有子阻挡不能越过；除工兵外不能直角转弯',
        railRules.straightCount > 5 && railRules.hasNorthBack && railRules.hasWestBack &&
          railRules.blockedHasNorthBack === false && railRules.blockedHasWestBack === true &&
          railRules.rightHasNorth && railRules.rightHasEast &&
          railRules.centerHasSouthFront && railRules.centerTurn === false && railRules.engHasCenter &&
          railRules.cornerHasNorthBack && railRules.cornerHasWestBack && railRules.cornerHasCenter === false &&
          JSON.stringify(railRules.arcs) === JSON.stringify([[10, 10], [6, 10], [6, 6], [10, 6]]),
        JSON.stringify(railRules),
      );
      // 自动标记规则同步到四国军棋（本机标记，仅自己可见）
      const sgAuto = await page.js(`(() => {
        const s = window.__siguo;
        const f = s.full();
        const my = s.state().mySeat;
        const MAP = { south: (lr, lc) => [16 - lr, 6 + lc], north: (lr, lc) => [lr, 6 + lc], west: (lr, lc) => [6 + lc, lr], east: (lr, lc) => [6 + lc, 16 - lr] };
        const cell = (seat, lr, lc) => { const [r, c] = MAP[seat](lr, lc); return r * 17 + c; };
        const mk = (seat, kind, rank, uid) => ({ id: Math.floor(Math.random() * 1e6) + 1, uid, seat, team: (seat === 'south' || seat === 'north') ? 'red' : 'blue', kind, rank, revealed: false });
        const enemy = (my === 'south' || my === 'north') ? 'west' : 'south'; // 对家是同队友军，选相邻敌军座位
        const setup = (cells, turnSeat) => {
          f.cells.fill(null);
          for (const st of ['south', 'west', 'north', 'east']) if (st !== my) f.cells[cell(st, 5, 1)] = mk(st, '排长', 2, 'dec-' + st);
          for (const [i, p] of cells) f.cells[i] = p;
          f.phase = 'play'; f.over = false; f.winnerTeam = null; f.turnSeat = turnSeat;
          f.out = { south: false, west: false, north: false, east: false };
          f.flagRevealed = { south: false, west: false, north: false, east: false };
          s.syncView();
        };
        const move = (seat, from, to) => { const ok = s.hostApply(seat, { type: 'move', from, to }); s.syncView(); return ok; };
        const out = {};
        s.clearMarks();
        setup([[cell(my, 5, 2), mk(my, '连长', 3, 'rA')], [cell(my, 4, 2), mk(enemy, '司令', 9, 'bA')]], my);
        out.aMove = move(my, cell(my, 5, 2), cell(my, 4, 2));
        out.aMark = s.marks()['bA'] || '';
        s.clearMarks();
        setup([[cell(my, 5, 2), mk(my, '司令', 9, 'rB')], [cell(my, 4, 2), mk(enemy, '地雷', 0, 'bB')]], my);
        out.bMove = move(my, cell(my, 5, 2), cell(my, 4, 2));
        out.bMark = s.marks()['bB'] || '';
        s.clearMarks();
        setup([[cell(enemy, 1, 2), mk(my, '排长', 2, 'rC')], [cell(enemy, 0, 2), mk(enemy, '司令', 9, 'bC')]], my);
        out.cMove = move(my, cell(enemy, 1, 2), cell(enemy, 0, 2));
        out.cMark = s.marks()['bC'] || '';
        s.clearMarks();
        s.setMark('bD', '旅长');
        setup([[cell(my, 5, 2), mk(my, '连长', 3, 'rD')], [cell(my, 4, 2), mk(enemy, '司令', 9, 'bD')]], my);
        out.dMove = move(my, cell(my, 5, 2), cell(my, 4, 2));
        out.dMark = s.marks()['bD'] || '';
        return out;
      })()`);
      check(
        '四国军棋同步自动标记规则：未标按大一级标；司令撞死标地雷；对方倒数第二排撞死不标；已有更大标记保留',
        sgAuto.aMove === true && sgAuto.aMark === '营长' && sgAuto.bMove === true && sgAuto.bMark === '地雷' && sgAuto.cMove === true && sgAuto.cMark === '' && sgAuto.dMove === true && sgAuto.dMark === '旅长',
        JSON.stringify(sgAuto),
      );
      // 认输：本人出局
      await page.js(`document.getElementById('btn-resign').click()`);
      const rSiguoArmed = await page.js(`document.getElementById('btn-resign').textContent`);
      await page.js(`document.getElementById('btn-resign').click()`);
      const rSiguo = await page.waitFor('四国军棋认输', `(() => { const v = window.__siguo.state(); return !!v && v.out && v.out.south === true; })()`, 4000);
      check('四国军棋可认输：本人直接出局并记录战报', !!rSiguo && rSiguoArmed.includes('确认'), await page.js(`JSON.stringify(window.__siguo.state()?.out)`));
    } else if (g === 'sanguo') {
      ready = await page.waitFor(
        '三国军棋布阵',
        `!document.getElementById('game-root').classList.contains('hidden') && window.__sanguo.state()?.phase === 'deploy' && document.querySelectorAll('#sg-board .sg-rail-svg line').length >= 100`,
        15000,
      );
      const info = await page.js(`(() => {
        const s = window.__sanguo;
        const cells = [...document.querySelectorAll('#sg-board .cell')];
        const summitEl = document.querySelector('#sg-board .cell.summit');
        const rect = document.getElementById('sg-board').getBoundingClientRect();
        const corners = {
          weiBack: s.coords(s.localCell('wei', 0, 0)), weiFront: s.coords(s.localCell('wei', 5, 4)),
          shuBack: s.coords(s.localCell('shu', 0, 0)), shuFront: s.coords(s.localCell('shu', 5, 4)),
          wuBack: s.coords(s.localCell('wu', 0, 0)), wuFront: s.coords(s.localCell('wu', 5, 4)),
          summit: s.coords(s.summit()),
        };
        return {
          pieces: document.querySelectorAll('#sg-board .piece').length,
          hidden: document.querySelectorAll('#sg-board .piece.hidden').length,
          cells: cells.length, cellCount: s.cellCount(), camps: s.campCount(),
          zone: s.zoneCount(), summit: s.summit(), summitAt: s.cellAt(8, 8), hub: s.hubCount(), hubEls: document.querySelectorAll('#sg-board .cell.nine').length,
          railLines: s.railLines().length, railCells: s.railCellCount(),
          lines: document.querySelectorAll('#sg-board .sg-rail-svg line').length,
          paths: document.querySelectorAll('#sg-board .sg-rail-svg path').length,
          campLinks: document.querySelectorAll('#sg-board .sg-rail-svg line[data-camp-link]').length,
          campText: getComputedStyle(document.querySelector('#sg-board .cell.camp'), '::after').content,
          hasSummitLabel: summitEl ? getComputedStyle(summitEl, '::after').content : '',
          c3: s.c3Symmetry(), rots: s.seatRotations(), angles: s.seatAngles(), corners,
          blockCols: document.querySelectorAll('#sg-board .cell.wei-zone').length,
          boardRatio: Math.round((rect.width / rect.height) * 100) / 100,
          cursor: cells[0]?.style.left, row: cells[0]?.style.top, cellRot: cells[0]?.style.getPropertyValue('--rot'),
        };
      })()`);
      check(
        '三国军棋丫字形棋盘：100 格（三国各 30 格 6×5 长方形阵区 + 九宫门位 9 格 + 顶格 1 格）、15 行营、18 条直线铁路 + 3 条内收弧线、75 子（50 枚背面）、三臂 120° 旋转对称',
        !!ready && info.pieces === 75 && info.hidden === 50 && info.cells === 100 && info.cellCount === 100 &&
          info.zone.wei === 30 && info.zone.shu === 30 && info.zone.wu === 30 && info.camps === 15 && info.hub === 10 && info.hubEls === 10 &&
          info.railLines === 18 && info.railCells > 50 && info.lines >= 100 && info.paths >= 3 && info.campLinks > 0 && info.campText.includes('行营') && info.c3 === true &&
          info.summit === info.summitAt && info.hasSummitLabel.includes('顶') &&
          JSON.stringify(info.corners) === JSON.stringify({ weiBack: [16, 6], weiFront: [11, 10], shuBack: [6, 0], shuFront: [10, 5], wuBack: [6, 16], wuFront: [10, 11], summit: [8, 8] }) &&
          JSON.stringify(info.rots) === JSON.stringify({ wei: 0, shu: 120, wu: 240 }) &&
          info.angles.wei === 90 && info.angles.shu === 210 && info.angles.wu === 330 &&
          info.boardRatio > 1.0 && info.boardRatio < 1.35 && !!info.cursor && !!info.row && !!info.cellRot,
        JSON.stringify(info),
      );
      await page.shot('sanguo-deploy.png');
      await page.click('#btn-auto-deploy');
      await sleep(450);
      await page.click('#btn-ready');
      ready = await page.waitFor('三国军棋开战', `window.__sanguo.state()?.phase === 'play'`, 15000);
      const sgPlay = await page.js(`(() => { const v = window.__sanguo.state(); return { phase: v.phase, turn: v.turnSeat, out: v.out, summit: v.summit }; })()`);
      check('三国军棋三方布阵完成，魏国先行', !!ready && sgPlay.turn === 'wei' && Object.keys(sgPlay.out).join(',') === 'wei,shu,wu', JSON.stringify(sgPlay));
      await sleep(500);
      await page.shot('sanguo-game.png');

      // 标记敌方暗子（仅自己可见，可清除）
      const sgMarkPos = await page.js(`(() => { const v = window.__sanguo.state(); return v.cells.findIndex((x) => x && x.hidden && x.seat !== v.mySeat); })()`);
      await page.js(`document.querySelector('#sg-board .cell[data-i="${sgMarkPos}"]').click()`);
      const sgPopOpen = await page.waitFor('三国军棋标记弹窗', `!document.getElementById('mark-pop').classList.contains('hidden') && document.querySelectorAll('#mark-grid [data-mark-kind]').length === 12`, 3000);
      await page.click('[data-mark-kind="司令"]');
      const sgMarked = await page.waitFor('三国军棋未知子出现标记徽章', `(() => { const b = document.querySelector('#sg-board .cell[data-i="${sgMarkPos}"] .mark-badge'); return !!b && b.textContent === '司令' && Object.keys(window.__sanguo.marks()).length === 1 && document.querySelectorAll('#sg-board .piece.hidden.marked').length >= 1; })()`, 3000);
      const sgMarkStoreKey = await page.js(`Object.keys(localStorage).find((k) => k.startsWith('sanguo_marks_')) || ''`);
      check('三国军棋敌方暗子可标记判断的兵种（仅自己可见，写入本机存储）', sgMarkPos >= 0 && !!sgPopOpen && !!sgMarked && sgMarkStoreKey.includes('sanguo_marks_'), JSON.stringify({ sgMarkPos, sgMarkStoreKey }));
      await page.shot('sanguo-marked.png');
      await page.js(`document.querySelector('#sg-board .cell[data-i="${sgMarkPos}"]').click()`);
      await sleep(150);
      await page.js(`document.getElementById('mark-clear').click()`);
      const sgMarkCleared = await page.waitFor('三国军棋清除标记', `Object.keys(window.__sanguo.marks()).length === 0 && document.querySelectorAll('#sg-board .mark-badge').length === 0`, 3000);
      check('三国军棋标记可以清除', !!sgMarkCleared);

      // 走一步空位：公开战报不泄露暗子兵种；再用观战者视角检查暗子不可见、不可标记
      const sgMove = await page.js(`(() => { const f = window.__sanguo.full(); for (let i = 0; i < f.cells.length; i++) { const p = f.cells[i]; if (!p || p.seat !== 'wei' || p.kind === '地雷') continue; const l = window.__sanguo.legalFull(i) || []; for (const t of l) { if (!f.cells[t]) return { from: i, to: t }; } } return null; })()`);
      if (sgMove) await page.js(`window.__sanguo.lobby().action('intent', { intent: { type: 'move', from: ${sgMove.from}, to: ${sgMove.to} } })`);
      await page.waitFor('三国军棋走一步', `window.__sanguo.state().moveCount >= 1`, 4000);
      const sgMoveLog = await page.js(`(() => { const v = window.__sanguo.state(); return { moveCount: v.moveCount, log0: v.log[0], kindLeak: v.log.filter((t) => t.includes('走了一步') && /司令|军长|师长|旅长|团长|营长|连长|排长|工兵|炸弹|地雷|军旗/.test(t)).length }; })()`);
      const specSg = await newTab();
      specSg.logs.length = 0;
      await specSg.nav(ORIGIN + '/sanguo/?table=1');
      const specSgIn = await specSg.waitFor('三国观战进桌', `(() => { const r = window.__sanguo?.lobby?.().room; const v = window.__sanguo?.state?.(); return !!r && r.table === 1 && r.mySeat === null && !!v && r.started; })()`, 9000);
      const specSgInfo = await specSg.js(`(() => { const v = window.__sanguo.state(); const hiddenLeak = v.cells.filter((p) => p && p.kind && !p.revealed && !p.flagShown).length; const logLeak = v.log.filter((t) => t.includes(' 攻 ') && /司令|军长|师长|旅长|团长|营长|连长|排长|工兵|炸弹|地雷|军旗/.test(t)).length; return { mySeat: v.mySeat, hiddenLeak, logLeak, status: document.getElementById('status-text').textContent, sub: document.getElementById('sub-text').textContent, badges: document.querySelectorAll('#sg-board .mark-badge').length }; })()`);
      await specSg.js(`(() => { for (const b of document.querySelectorAll('#sg-board .cell')) { const i = Number(b.dataset.i); const p = window.__sanguo.state().cells[i]; if (p && p.hidden) { b.click(); break; } } })()`);
      const specSgPop = await specSg.js(`!document.getElementById('mark-pop').classList.contains('hidden')`);
      check(
        '三国军棋走子战报不泄露暗子兵种；观战者看不到任何暗子兵种、也不能标记',
        !!sgMove && sgMoveLog.moveCount >= 1 && sgMoveLog.log0.includes('走了一步') && sgMoveLog.kindLeak === 0 && !!specSgIn && specSgInfo.mySeat === null && specSgInfo.hiddenLeak === 0 && specSgInfo.logLeak === 0 && specSgInfo.status.includes('观战') && specSgInfo.sub.includes('观战') && specSgInfo.badges === 0 && specSgPop === false,
        JSON.stringify({ sgMove, sgMoveLog, specSgIn, specSgInfo, specSgPop }),
      );
      await specSg.shot('sanguo-spectator.png');
      await specSg.close();

      // 司令对撞阵亡 → 双方军旗亮出（三国版）
      const sgSetup2 = await page.js(`(() => {
        const f = window.__sanguo.full();
        const mk = (seat, kind, rank) => ({ id: 8100 + Math.floor(Math.random() * 1000), seat, kind, rank, revealed: true });
        const shuFlagIdx = f.cells.findIndex((p) => p && p.seat === 'shu' && p.kind === '军旗');
        const a = window.__sanguo.cellAt(8, 6), b = window.__sanguo.summit();
        f.cells[a] = mk('wei', '司令', 9);
        f.cells[b] = mk('shu', '司令', 9);
        f.phase = 'play'; f.over = false; f.winnerSeat = null; f.winReason = null; f.turnSeat = 'wei';
        f.out = { wei: false, shu: false, wu: false };
        f.flagRevealed = { wei: false, shu: false, wu: false };
        return { from: a, to: b, shuFlagIdx };
      })()`);
      await page.js(`window.__sanguo.lobby().action('intent', { intent: { type: 'move', from: ${sgSetup2.from}, to: ${sgSetup2.to} } })`);
      const sgReveal = await page.waitFor(
        '三国军棋司令阵亡亮军旗',
        `(() => { const v = window.__sanguo.state(); return !!v && v.flagRevealed?.wei === true && v.flagRevealed?.shu === true && document.querySelectorAll('#sg-board .piece.flag-revealed').length >= 1; })()`,
        5000,
      );
      const sgFlagInfo = await page.js(`(() => { const v = window.__sanguo.state(); return { flagRevealed: v.flagRevealed, shuFlagShown: v.cells[${sgSetup2.shuFlagIdx}]?.flagShown === true && v.cells[${sgSetup2.shuFlagIdx}]?.kind === '军旗', flagEls: [...document.querySelectorAll('#sg-board .piece.flag-revealed')].map((e) => e.textContent), log: v.log.slice(0, 4) }; })()`);
      check(
        '三国军棋司令阵亡后自动亮出该方军旗位置',
        !!sgReveal && sgFlagInfo.shuFlagShown && sgFlagInfo.flagEls.includes('军旗') && sgFlagInfo.log.some((t) => t.includes('蜀国司令阵亡') && t.includes('军旗位置亮出')) && sgFlagInfo.log.some((t) => t.includes('魏国司令阵亡')),
        JSON.stringify(sgFlagInfo),
      );
      await page.shot('sanguo-flag-reveal.png');

      // 军旗固定在大本营不可移动（大本营内所有棋子都不能移动）
      const sgFixed = await page.js(`(() => {
        const s = window.__sanguo;
        const f = s.full();
        f.cells.fill(null);
        const hq = s.localCell('wei', 0, 1); // 魏国底线大本营（军旗）
        const hq2 = s.localCell('wei', 0, 3); // 另一个大本营（司令）
        const summit = s.summit();
        f.cells[hq] = { id: 8201, seat: 'wei', kind: '军旗', rank: 0, revealed: true };
        f.cells[hq2] = { id: 8202, seat: 'wei', kind: '司令', rank: 9, revealed: true };
        f.phase = 'play'; f.over = false; f.winnerSeat = null; f.winReason = null; f.turnSeat = 'wei';
        f.out = { wei: false, shu: false, wu: false };
        f.flagRevealed = { wei: false, shu: false, wu: false };
        const flagMoves = s.legalFull(hq);
        const generalMoves = s.legalFull(hq2);
        const rejected = s.hostApply('wei', { type: 'move', from: hq, to: summit });
        s.syncView();
        return {
          hq, summit, flagMoves, generalMoves, rejected,
          flagAtHq: !!(f.cells[hq] && f.cells[hq].kind === '军旗'),
          summitEmpty: !f.cells[summit],
          log0: f.log[0],
        };
      })()`);
      check('三国军棋军旗固定在大本营不可移动（大本营内军旗与普通棋子均无合法着法，尝试走出被拒绝）', Array.isArray(sgFixed.flagMoves) && sgFixed.flagMoves.length === 0 && Array.isArray(sgFixed.generalMoves) && sgFixed.generalMoves.length === 0 && sgFixed.rejected === false && sgFixed.flagAtHq && sgFixed.summitEmpty, JSON.stringify(sgFixed));

      // 军旗固定在大本营；扛走最后对手的军旗后一统天下
      const sgLast = await page.js(`(() => {
        const f = window.__sanguo.full();
        f.cells.fill(null);
        const flag = { id: 8301, seat: 'wei', kind: '军旗', rank: 0, revealed: true };
        const hq = window.__sanguo.localCell('wei', 0, 1); // 魏国底线大本营
        const from = window.__sanguo.cellAt(8, 6);
        const to = window.__sanguo.summit();
        f.cells[hq] = flag;
        f.cells[from] = { id: 8302, seat: 'wei', kind: '司令', rank: 9, revealed: true };
        f.cells[to] = { id: 8303, seat: 'shu', kind: '军旗', rank: 0, revealed: true };
        f.phase = 'play'; f.over = false; f.winnerSeat = null; f.winReason = null; f.turnSeat = 'wei';
        f.out = { wei: false, shu: false, wu: true };
        f.flagRevealed = { wei: false, shu: false, wu: false };
        return { from, to, hq, flagMoves: window.__sanguo.legalFull(hq) };
      })()`);
      check('三国军棋军旗固定在大本营（大本营起点无合法落点）', Array.isArray(sgLast.flagMoves) && sgLast.flagMoves.length === 0, JSON.stringify(sgLast.flagMoves));
      await page.js(`window.__sanguo.lobby().action('intent', { intent: { type: 'move', from: ${sgLast.from}, to: ${sgLast.to} } })`);
      const sgLastWin = await page.waitFor('三国军棋一统天下', `(() => { const v = window.__sanguo.state(); return !!v && v.over === true && v.winnerSeat === 'wei' && v.winReason === 'last' && v.out?.shu === true; })()`, 5000);
      const sgLastInfo = await page.js(`(() => { const v = window.__sanguo.state(); return { winnerSeat: v.winnerSeat, winReason: v.winReason, out: v.out, log: v.log.slice(0, 3) }; })()`);
      check('三国军棋扛走最后一个对手军旗后一统天下', !!sgLastWin && sgLastInfo.log.some((t) => t.includes('一统天下')), JSON.stringify(sgLastInfo));
      // 自动标记规则同步到三国军棋（本机标记，仅自己可见）
      const sgAuto2 = await page.js(`(() => {
        const s = window.__sanguo;
        const f = s.full();
        const my = s.state().mySeat;
        const seats = ['wei', 'shu', 'wu'];
        const enemy = seats.find((x) => x !== my);
        const cell = (seat, lr, lc) => s.localCell(seat, lr, lc);
        const mk = (seat, kind, rank, uid) => ({ id: Math.floor(Math.random() * 1e6) + 1, uid, seat, kind, rank, revealed: false });
        const setup = (cells, turnSeat) => {
          f.cells.fill(null);
          for (const st of seats) if (st !== my) f.cells[cell(st, 5, 1)] = mk(st, '排长', 2, 'dec-' + st);
          for (const [i, p] of cells) f.cells[i] = p;
          f.phase = 'play'; f.over = false; f.winnerSeat = null; f.winReason = null; f.turnSeat = turnSeat;
          f.out = { wei: false, shu: false, wu: false };
          f.flagRevealed = { wei: false, shu: false, wu: false };
          s.syncView();
        };
        const move = (seat, from, to) => { const ok = s.hostApply(seat, { type: 'move', from, to }); s.syncView(); return ok; };
        const out = {};
        s.clearMarks();
        setup([[cell(my, 5, 2), mk(my, '连长', 3, 'rA')], [cell(my, 4, 2), mk(enemy, '司令', 9, 'bA')]], my);
        out.aMove = move(my, cell(my, 5, 2), cell(my, 4, 2));
        out.aMark = s.marks()['bA'] || '';
        s.clearMarks();
        setup([[cell(my, 5, 2), mk(my, '司令', 9, 'rB')], [cell(my, 4, 2), mk(enemy, '地雷', 0, 'bB')]], my);
        out.bMove = move(my, cell(my, 5, 2), cell(my, 4, 2));
        out.bMark = s.marks()['bB'] || '';
        s.clearMarks();
        setup([[cell(enemy, 1, 2), mk(my, '排长', 2, 'rC')], [cell(enemy, 0, 2), mk(enemy, '司令', 9, 'bC')]], my);
        out.cMove = move(my, cell(enemy, 1, 2), cell(enemy, 0, 2));
        out.cMark = s.marks()['bC'] || '';
        s.clearMarks();
        s.setMark('bD', '旅长');
        setup([[cell(my, 5, 2), mk(my, '连长', 3, 'rD')], [cell(my, 4, 2), mk(enemy, '司令', 9, 'bD')]], my);
        out.dMove = move(my, cell(my, 5, 2), cell(my, 4, 2));
        out.dMark = s.marks()['bD'] || '';
        return out;
      })()`);
      check(
        '三国军棋同步自动标记规则：未标按大一级标；司令撞死标地雷；对方倒数第二排撞死不标；已有更大标记保留',
        sgAuto2.aMove === true && sgAuto2.aMark === '营长' && sgAuto2.bMove === true && sgAuto2.bMark === '地雷' && sgAuto2.cMove === true && sgAuto2.cMark === '' && sgAuto2.dMove === true && sgAuto2.dMark === '旅长',
        JSON.stringify(sgAuto2),
      );

      // 铁路：倒数第二排任意格可直达邻国倒数第二排任意格；中间阻挡不能越过；跨弧不进入邻国门位
      const sgRail3 = await page.js(`(() => {
        const s = window.__sanguo;
        const f = s.full();
        const cell = (seat, lr, lc) => s.localCell(seat, lr, lc);
        const mk = (seat, kind, rank, uid) => ({ id: Math.floor(Math.random() * 1e6) + 1, uid, seat, kind, rank, revealed: false });
        const setup = (extra) => {
          f.cells.fill(null);
          for (const [i, p] of extra) f.cells[i] = p;
          f.phase = 'play'; f.over = false; f.winnerSeat = null; f.winReason = null; f.turnSeat = 'wei';
          f.out = { wei: false, shu: false, wu: false };
          f.flagRevealed = { wei: false, shu: false, wu: false };
        };
        const from = cell('wei', 1, 2); // 魏倒数第二排中间格
        setup([[from, mk('wei', '排长', 2, 'rail-start')]]);
        const free = new Set(s.legalFull(from).map(Number));
        const shuBack = [0, 1, 2, 3, 4].map((lc) => cell('shu', 1, lc));
        const wuBack = [0, 1, 2, 3, 4].map((lc) => cell('wu', 1, lc));
        // 阻挡 1：蜀翼轨 lr3 lc4 放敌子 → 不能到达蜀倒数第二排任何格，也到不了蜀门位；只能吃阻挡格本身
        setup([[from, mk('wei', '排长', 2, 'rail-start')], [cell('shu', 3, 4), mk('shu', '连长', 3, 'rail-block')]]);
        const blocked = new Set(s.legalFull(from).map(Number));
        // 阻挡 2：魏倒数第二排 lc1 放敌子 → 从 lc2 向西被挡（到不了蜀倒数第二排），仍可向东去吴倒数第二排
        setup([[from, mk('wei', '排长', 2, 'rail-start')], [cell('wei', 1, 1), mk('shu', '连长', 3, 'rail-block2')]]);
        const blockedWest = new Set(s.legalFull(from).map(Number));
        // 弧线穿过两个公共门位格：从魏倒数第二排到蜀倒数第二排会经过魏门位0和蜀门位2
        const weiGate0 = s.hubGate('wei', 0);
        const shuGate2 = s.hubGate('shu', 2);
        // 阻挡 3：蜀门位 2（公共区域、在弧线路线上）放敌子 → 到不了蜀倒数第二排，只能吃门位上的阻挡子
        setup([[from, mk('wei', '排长', 2, 'rail-start')], [shuGate2, mk('shu', '连长', 3, 'gate-block')]]);
        const gateBlocked = new Set(s.legalFull(from).map(Number));
        // 阻挡 4：魏门位 0（本国公共门位）放敌子 → 同样到不了蜀倒数第二排
        setup([[from, mk('wei', '排长', 2, 'rail-start')], [weiGate0, mk('shu', '连长', 3, 'gate-block2')]]);
        const gateBlocked2 = new Set(s.legalFull(from).map(Number));
        // 阻挡 5：工兵（可拐弯）遇到公共门位上的子也不能越过
        setup([[from, mk('wei', '工兵', 1, 'eng-start')], [shuGate2, mk('shu', '连长', 3, 'gate-block3')]]);
        const engGateBlocked = new Set(s.legalFull(from).map(Number));
        return {
          freeShu: shuBack.every((x) => free.has(x)),
          freeWu: wuBack.every((x) => free.has(x)),
          freeHasGates: free.has(weiGate0) && free.has(shuGate2),
          blockedReachesShu: shuBack.some((x) => blocked.has(x)),
          blockedCanTake: blocked.has(cell('shu', 3, 4)),
          blockedWestShu: shuBack.some((x) => blockedWest.has(x)),
          blockedWestWu: wuBack.every((x) => blockedWest.has(x)),
          gateBlockedShu: shuBack.some((x) => gateBlocked.has(x)),
          gateBlockedCanTake: gateBlocked.has(shuGate2),
          gateBlocked2Shu: shuBack.some((x) => gateBlocked2.has(x)),
          gateBlocked2CanTake: gateBlocked2.has(weiGate0),
          engGateBlockedShu: shuBack.some((x) => engGateBlocked.has(x)),
          engGateBlockedCanTake: engGateBlocked.has(shuGate2),
        };
      })()`);
      check(
        '三国军棋铁路：倒数第二排任意格可直达邻国倒数第二排任意格（经公共门位）；翼轨/倒二排/公共门位上有子阻挡普通棋子都不能越过，工兵可吃门位阻挡子',
        sgRail3.freeShu && sgRail3.freeWu && sgRail3.freeHasGates && sgRail3.blockedReachesShu === false && sgRail3.blockedCanTake && sgRail3.blockedWestShu === false && sgRail3.blockedWestWu &&
          sgRail3.gateBlockedShu === false && sgRail3.gateBlockedCanTake && sgRail3.gateBlocked2Shu === false && sgRail3.gateBlocked2CanTake && sgRail3.engGateBlockedCanTake,
        JSON.stringify(sgRail3),
      );

      // 军旗被炸弹攻击也必须直接扛旗判负；被淘汰方（蜀国/左边这家）所有棋子清空且不再轮到
      const sgFlagBomb = await page.js(`(() => {
        const s = window.__sanguo;
        const f = s.full();
        const cell = (seat, lr, lc) => s.localCell(seat, lr, lc);
        const mk = (seat, kind, rank, uid) => ({ id: Math.floor(Math.random() * 1e6) + 1, uid, seat, kind, rank, revealed: false });
        f.cells.fill(null);
        const shuFlag = cell('shu', 0, 1), shuHqPiece = cell('shu', 0, 3), shuMine = cell('shu', 1, 2);
        const weiBomb = cell('shu', 1, 1);
        f.cells[shuFlag] = mk('shu', '军旗', 0, 'flg');
        f.cells[shuHqPiece] = mk('shu', '司令', 9, 'hqc');
        f.cells[shuMine] = mk('shu', '地雷', 0, 'mine');
        f.cells[weiBomb] = mk('wei', '炸弹', 0, 'bomb');
        f.cells[cell('wei', 5, 2)] = mk('wei', '排长', 2, 'w1');
        f.cells[cell('wu', 5, 2)] = mk('wu', '排长', 2, 'u1');
        f.phase = 'play'; f.over = false; f.winnerSeat = null; f.winReason = null; f.turnSeat = 'wei';
        f.out = { wei: false, shu: false, wu: false };
        f.flagRevealed = { wei: false, shu: false, wu: false };
        const hqMoves = s.legalFull(shuHqPiece).length;
        const ok = s.hostApply('wei', { type: 'move', from: weiBomb, to: shuFlag });
        s.syncView();
        return {
          ok,
          outShu: f.out.shu,
          shuLeft: f.cells.filter((p) => p && p.seat === 'shu').length,
          hqMoves,
          nextTurn: f.turnSeat,
          log0: f.log[0],
        };
      })()`);
      check(
        '三国军棋：大本营内棋子（含军旗）不能移动；炸弹攻击军旗同样直接扛旗，被扛旗方（如蜀国）立即出局、棋子清空且不再轮到',
        sgFlagBomb.ok === true && sgFlagBomb.outShu === true && sgFlagBomb.shuLeft === 0 && sgFlagBomb.hqMoves === 0 && sgFlagBomb.nextTurn === 'wu',
        JSON.stringify(sgFlagBomb),
      );
      await page.js(`window.__sanguo.syncView()`);
      // 认输：本人出局
      await page.js(`document.getElementById('btn-resign').click()`);
      const rSanguoArmed = await page.js(`document.getElementById('btn-resign').textContent`);
      await page.js(`document.getElementById('btn-resign').click()`);
      const rSanguo = await page.waitFor('三国军棋认输', `(() => { const v = window.__sanguo.state(); return !!v && v.out && v.out.wei === true; })()`, 4000);
      check('三国军棋可认输：本人直接出局并记录战报', !!rSanguo && rSanguoArmed.includes('确认'), await page.js(`JSON.stringify(window.__sanguo.state()?.out)`));
    } else if (g === 'checkers') {
      ready = await page.waitFor('跳棋开局', `!document.getElementById('game-root').classList.contains('hidden') && !!window.__checkers.state() && window.__checkers.state().turn === 'red'`, 15000);
      const info = await page.js(`(() => ({ pieces: Object.keys(window.__checkers.state().board).length, status: document.getElementById('status-text').textContent }))()`);
      check('跳棋开局落子 20 枚并轮到红方', !!ready && info.pieces === 20 && info.status.includes('轮到你'), JSON.stringify(info));
      await sleep(300);
      await page.shot('checkers-game.png');
      // 走一个跳跃（开局红方角上就能跳过自己的棋子），验证跳跃动画启动、腾空并落定
      const picked = await page.js(`(() => {
        const s = window.__checkers.state();
        let first = null;
        for (const k of Object.keys(s.board)) {
          if (s.board[k] !== 'red') continue;
          for (const [to, type] of window.__checkers.legal(Number(k))) {
            const mv = { from: Number(k), to: Number(to), type };
            if (type === 'jump') return mv;
            if (!first) first = mv;
          }
        }
        return first;
      })()`);
      for (const k of [picked.from, picked.to]) {
        const pt = await page.js(`window.__checkers.pixelOf(${k})`);
        await page.mouse(pt.x, pt.y);
      }
      const animOn = await page.js(`window.__checkers.animating()`);
      check('跳棋跳跃动画启动（腾空越过棋子）', animOn === true && picked.type === 'jump', JSON.stringify(picked));
      await sleep(110);
      await page.shot('checkers-jump-mid.png');
      const settled = await page.waitFor('跳跃动画结束并轮到电脑', `!window.__checkers.animating() && window.__checkers.state().moveCount >= 2`, 8000);
      check('跳棋跳跃动画结束、电脑应手也带动画', !!settled, await page.js(`JSON.stringify(window.__checkers.state().moveCount)`));
      // 认输：本局判负，对方获胜
      await page.js(`document.getElementById('btn-resign').click()`);
      const rCkArmed = await page.js(`document.getElementById('btn-resign').textContent`);
      await page.js(`document.getElementById('btn-resign').click()`);
      const rCk = await page.waitFor('跳棋认输', `window.__checkers.state()?.winner === 'blue'`, 4000);
      check('跳棋可认输：二次确认后判对方获胜', !!rCk && rCkArmed.includes('确认'), await page.js(`JSON.stringify(window.__checkers.state()?.winner)`));
    } else if (g === 'jungle') {
      ready = await page.waitFor('斗兽棋开局', `!document.getElementById('game-root').classList.contains('hidden') && !!window.__jungle.state() && window.__jungle.state().turn === 'red'`, 15000);
      check('斗兽棋开局轮到红方', !!ready);
      await sleep(300);
      await page.shot('jungle-game.png');
      const animal = await page.js(`(() => {
        const j = window.__jungle;
        return j.state().cells.findLastIndex((p, i) => p?.color === 'red' && j.legal(i).length);
      })()`);
      const pt = await page.js(`window.__jungle.pixelOf(${animal})`);
      await page.mouse(pt.x, pt.y);
      check('斗兽棋透视点选近端动物', animal >= 0 && await page.js(`window.__jungle.state().selected === ${animal}`));
      // 认输
      await page.js(`document.getElementById('btn-resign').click()`);
      const rJgArmed = await page.js(`document.getElementById('btn-resign').textContent`);
      await page.js(`document.getElementById('btn-resign').click()`);
      const rJg = await page.waitFor('斗兽棋认输', `(() => { const s = window.__jungle.state(); return !!s && s.over === true && s.winner === 'blue'; })()`, 4000);
      check('斗兽棋可认输：二次确认后判对方获胜', !!rJg && rJgArmed.includes('确认'), await page.js(`JSON.stringify(window.__jungle.state())`));
    } else if (g === 'tictactoe') {
      ready = await page.waitFor('井字棋开局', `!document.getElementById('game-root').classList.contains('hidden') && !!window.__ttt.state()`, 15000);
      check('井字棋开局显示 9 格并轮到 X', !!ready && (await page.js(`document.querySelectorAll('.tt-cell').length`)) === 9);
      await page.js(`document.querySelectorAll('.tt-cell')[4].click()`);
      const placed = await page.waitFor('井字棋落子+电脑应手', `window.__ttt.state().board[4] === 'X' && window.__ttt.state().board.filter(Boolean).length >= 2`, 8000);
      check('井字棋落子后电脑应手', !!placed, await page.js(`JSON.stringify(window.__ttt.state())`));
      await sleep(300);
      await page.shot('tictactoe-game.png');
      // 认输
      await page.js(`document.getElementById('btn-resign').click()`);
      const rTtArmed = await page.js(`document.getElementById('btn-resign').textContent`);
      await page.js(`document.getElementById('btn-resign').click()`);
      const rTt = await page.waitFor('井字棋认输', `window.__ttt.state()?.winner === 'O'`, 4000);
      check('井字棋可认输：二次确认后判对方获胜', !!rTt && rTtArmed.includes('确认'), await page.js(`JSON.stringify(window.__ttt.state())`));
    }
    check(`${g} 页面无脚本报错`, page.logs.length === 0, page.logs.slice(0, 3).join(' | '));
  }

  // ================================================================ 跳棋 3 人 / 6 人
  console.log('跳棋 3 / 6 人');
  const ckPage = await newTab();
  ckPage.logs.length = 0;
  await ckPage.nav(ORIGIN + '/checkers/');
  await ckPage.waitFor('跳棋 3 人前 10 桌', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`);
  await ckPage.click('[data-tbl-sit="4"]');
  await ckPage.waitFor('跳棋 3 人房间', `!!document.querySelector('#tbl-start')`);
  await ckPage.js(`document.querySelector('[data-rule-key="players"][data-rule-val="3"]').click()`);
  const ck3Seats = await ckPage.waitFor('跳棋切到 3 座', `Object.keys(window.__checkers.lobby().room?.seats || {}).length === 3 && document.querySelectorAll('.tbl-seat').length === 3`);
  const ck3Keys = await ckPage.js(`Object.keys(window.__checkers.lobby().room.seats).join(',')`);
  check('跳棋房主把人数改为 3 人：座位按顺时针变为 红/黄/绿', !!ck3Seats && ck3Keys === 'red,yellow,green', ck3Keys);
  for (let i = 0; i < 4; i++) {
    if (i === 1) check('三人跳棋只有两席时不能开局', await ckPage.js(`document.querySelector('#tbl-start').disabled`) === true);
    if (!(await ckPage.js(`!!document.querySelector('[data-seat-addai]')`))) break;
    await ckPage.click('[data-seat-addai]');
    await sleep(200);
  }
  await ckPage.waitFor('跳棋 3 人可开始', `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled; })()`);
  await ckPage.click('#tbl-start');
  const ck3Ready = await ckPage.waitFor('跳棋 3 人开局', `!!window.__checkers.state() && window.__checkers.state().players?.length === 3`, 12000);
  const ck3Info = await ckPage.js(`(() => { const s = window.__checkers.state(); const board = s.board; const counts = {}; for (const c of s.players) counts[c] = Object.values(board).filter((v) => v === c).length; const homes = {}; for (const c of s.players) homes[c] = s.armHomes[c].filter((k) => board[k] === c).length; return { players: s.players, turn: s.turn, pieces: Object.keys(board).length, counts, homes, infoRows: document.querySelectorAll('#info-rows .info-row').length }; })()`);
  check('跳棋 3 人对局：30 枚棋子（红/黄/绿各 10）分别站在相隔 120° 的三个角，顺时针顺序 红→黄→绿（红先行）', !!ck3Ready && ck3Info.pieces === 30 && JSON.stringify(ck3Info.counts) === JSON.stringify({ red: 10, yellow: 10, green: 10 }) && JSON.stringify(ck3Info.homes) === JSON.stringify({ red: 10, yellow: 10, green: 10 }) && JSON.stringify(ck3Info.players) === JSON.stringify(['red', 'yellow', 'green']) && ck3Info.turn === 'red' && ck3Info.infoRows === 3, JSON.stringify(ck3Info));
  await ckPage.shot('checkers-3p.png');
  const ck3Mv = await ckPage.js(`(() => { const s = window.__checkers.state(); for (const k of Object.keys(s.board)) { if (s.board[k] !== s.turn) continue; const l = window.__checkers.legal(Number(k)); if (l.length) return { from: Number(k), to: Number(l[0][0]) }; } return null; })()`);
  await ckPage.js(`window.__checkers.clickKey(${ck3Mv.from}); window.__checkers.clickKey(${ck3Mv.to});`);
  const ck3Moved = await ckPage.waitFor('跳棋 3 人轮转', `window.__checkers.state().moveCount >= 3 && window.__checkers.state().turn === 'red' && !window.__checkers.animating()`, 15000);
  const ck3Turn = await ckPage.js(`window.__checkers.state().turn`);
  check('跳棋 3 人走子后按顺时针 红→黄→绿→红 轮转并触发两家电脑行动', !!ck3Moved && ck3Turn === 'red', JSON.stringify({ turn: ck3Turn, moveCount: await ckPage.js(`window.__checkers.state().moveCount`) }));
  await ckPage.js(`window.__checkers.lobby().action('close')`);
  await sleep(200);

  await ckPage.nav(ORIGIN + '/checkers/');
  await ckPage.waitFor('跳棋 6 人前 10 桌', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`);
  await ckPage.js(`(() => { const el = document.querySelector('#tbl-name'); if (el) { el.value = '六人房主'; el.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
  await ckPage.click('[data-tbl-sit="5"]');
  await ckPage.waitFor('跳棋 6 人房间', `!!document.querySelector('#tbl-start')`);
  await ckPage.js(`document.querySelector('[data-rule-key="players"][data-rule-val="6"]').click()`);
  const ck6Seats = await ckPage.waitFor('跳棋切到 6 座', `Object.keys(window.__checkers.lobby().room?.seats || {}).length === 6 && document.querySelectorAll('.tbl-seat').length === 6`);
  const ck6Keys = await ckPage.js(`Object.keys(window.__checkers.lobby().room.seats).join(',')`);
  check('跳棋房主把人数改为 6 人：六角六个座位按顺时针 红/橙/黄/蓝/绿/紫', !!ck6Seats && ck6Keys === 'red,orange,yellow,blue,green,purple', ck6Keys);
  for (let i = 0; i < 7; i++) {
    if (!(await ckPage.js(`!!document.querySelector('[data-seat-addai]')`))) break;
    await ckPage.click('[data-seat-addai]');
    await sleep(180);
  }
  await ckPage.waitFor('跳棋 6 人可开始', `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled; })()`);
  await ckPage.click('#tbl-start');
  const ck6Ready = await ckPage.waitFor('跳棋 6 人开局', `!!window.__checkers.state() && window.__checkers.state().players?.length === 6`, 12000);
  const ck6Info = await ckPage.js(`(() => { const s = window.__checkers.state(); const board = s.board; const counts = {}; for (const c of s.players) counts[c] = Object.values(board).filter((v) => v === c).length; return { players: s.players, turn: s.turn, pieces: Object.keys(board).length, counts, infoRows: document.querySelectorAll('#info-rows .info-row').length }; })()`);
  check('跳棋 6 人对局：60 枚棋子六方各 10 枚，顺时针顺序 红→橙→黄→蓝→绿→紫（红先行）', !!ck6Ready && ck6Info.pieces === 60 && Object.values(ck6Info.counts).every((n) => n === 10) && Object.keys(ck6Info.counts).length === 6 && JSON.stringify(ck6Info.players) === JSON.stringify(['red', 'orange', 'yellow', 'blue', 'green', 'purple']) && ck6Info.turn === 'red' && ck6Info.infoRows === 6, JSON.stringify(ck6Info));
  await ckPage.shot('checkers-6p.png');
  await ckPage.js(`window.__checkers.lobby().action('close')`);
  await sleep(200);
  check('跳棋 3 / 6 人页面无脚本报错', ckPage.logs.length === 0, ckPage.logs.slice(0, 3).join(' | '));
  await ckPage.close();

  // ================================================================ 先手顺序（与电脑对战时可选电脑先手）
  console.log('先手顺序（电脑先手）');
  {
    const fp = await newTab();
    fp.logs.length = 0;
    // 军棋：电脑黑方先手
    await fp.nav(ORIGIN + '/army/');
    await fp.waitFor('军棋先手测试前 10 桌', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`);
    await fp.click('[data-tbl-sit="7"]');
    await fp.waitFor('军棋先手测试房间', `!!document.querySelector('#tbl-start')`);
    await fp.click('[data-seat-addai]');
    await sleep(260);
    await fp.js(`document.querySelector('[data-rule-key="first"][data-rule-val="ai"]').click()`);
    const armyFirstRule = await fp.waitFor('军棋设置电脑先手', `window.__army?.lobby?.().room?.rules?.first === 'ai'`, 4000);
    await fp.click('#tbl-start');
    const armyDeploy = await fp.waitFor('军棋先手测试布阵', `window.__army.state()?.phase === 'deploy'`, 12000);
    await fp.click('#btn-auto-deploy');
    await sleep(350);
    await fp.click('#btn-ready');
    const armyPlay = await fp.waitFor('军棋电脑先手开局', `(() => { const v = window.__army.state(); return v?.phase === 'play'; })()`, 12000);
    const armyFirstTurn = await fp.waitFor('军棋电脑先手（黑方先行并自动走一步）', `(() => { const v = window.__army.state(); return !!v && v.phase === 'play' && v.moveCount >= 1 && v.turn === 'red'; })()`, 8000);
    const armyFirstInfo = await fp.js(`(() => { const v = window.__army.state(); return { moveCount: v.moveCount, turn: v.turn, log: v.log }; })()`);
    check('军棋与电脑玩可指定电脑先手：开局黑方（电脑）先行并自动先走一步', !!armyFirstRule && !!armyDeploy && !!armyPlay && !!armyFirstTurn && armyFirstInfo.log.some((t) => t.includes('黑方先行')), JSON.stringify(armyFirstInfo));

    // 斗兽棋：电脑蓝方先手
    await fp.nav(ORIGIN + '/jungle/');
    await fp.waitFor('斗兽棋先手测试前 10 桌', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`);
    await fp.click('[data-tbl-sit="7"]');
    await fp.waitFor('斗兽棋先手测试房间', `!!document.querySelector('#tbl-start')`);
    await fp.click('[data-seat-addai]');
    await sleep(260);
    await fp.js(`document.querySelector('[data-rule-key="first"][data-rule-val="ai"]').click()`);
    const jungleFirstRule = await fp.waitFor('斗兽棋设置电脑先手', `window.__jungle?.lobby?.().room?.rules?.first === 'ai'`, 4000);
    await fp.click('#tbl-start');
    const jungleFirstTurn = await fp.waitFor('斗兽棋电脑先手（蓝方先行并自动走一步）', `(() => { const v = window.__jungle.state(); return !!v && v.turn === 'blue' && v.moveCount === 0; })()`, 4000).catch(() => false);
    const jungleMoved = await fp.waitFor('斗兽棋电脑蓝方先走完轮到红方', `(() => { const v = window.__jungle.state(); return !!v && v.moveCount >= 1 && v.turn === 'red'; })()`, 8000);
    check('斗兽棋与电脑玩可指定电脑先手：开局蓝方（电脑）先走并自动走一步', !!jungleFirstRule && !!jungleMoved, JSON.stringify({ jungleFirstRule, jungleFirstTurn, jungleMoved, st: await fp.js(`(() => { const v = window.__jungle.state(); return v ? { turn: v.turn, moveCount: v.moveCount } : null; })()`) }));

    // 跳棋：电脑蓝方先手
    await fp.nav(ORIGIN + '/checkers/');
    await fp.waitFor('跳棋先手测试前 10 桌', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`);
    await fp.click('[data-tbl-sit="7"]');
    await fp.waitFor('跳棋先手测试房间', `!!document.querySelector('#tbl-start')`);
    await fp.click('[data-seat-addai]');
    await sleep(260);
    await fp.js(`document.querySelector('[data-rule-key="first"][data-rule-val="ai"]').click()`);
    const ckFirstRule = await fp.waitFor('跳棋设置电脑先手', `window.__checkers?.lobby?.().room?.rules?.first === 'ai'`, 4000);
    await fp.click('#tbl-start');
    const ckFirstMoved = await fp.waitFor('跳棋电脑先手（蓝方先走并轮到红方）', `(() => { const s = window.__checkers.state(); return !!s && s.players && s.players.join(',') === 'red,blue' && s.moveCount >= 1 && s.turn === 'red'; })()`, 8000);
    const ckFirstInfo = await fp.js(`(() => { const s = window.__checkers.state(); return s ? { players: s.players, turn: s.turn, moveCount: s.moveCount } : null; })()`);
    check('跳棋与电脑玩可指定电脑先手：开局蓝方（电脑）先走并自动走一步', !!ckFirstRule && !!ckFirstMoved && Array.isArray(ckFirstInfo.players) && ckFirstInfo.turn === 'red' && ckFirstInfo.moveCount >= 1, JSON.stringify(ckFirstInfo));

    check('先手顺序测试页面无脚本报错', fp.logs.length === 0, fp.logs.slice(0, 3).join(' | '));
    await fp.close();
  }

  // ================================================================ 主页活跃桌子列表
  console.log('主页活跃桌子');
  await page.nav(ORIGIN + '/');
  await page.waitFor('活跃桌子列表', `document.querySelectorAll('#rooms-list .rooms-row').length > 0`);
  const active = await page.js(`(() => ({ rows: document.querySelectorAll('#rooms-list .rooms-row').length, text: document.getElementById('rooms-list').textContent.slice(0, 400) }))()`);
  const live = await (await fetch(ORIGIN + '/api/tables')).json();
  check('主页只列出活跃桌子，不展示已结束的棋局',
    active.rows > 0 && active.rows === live.tables.length && live.tables.every(t => !t.releaseAt)
    && !live.tables.some(t => t.game === 'gomoku' && t.table === 1), JSON.stringify(active).slice(0, 200));
  await page.shot('hub-active.png');

  // ================================================================ 双人联机：井字棋（relay）
  console.log('双人联机 · 井字棋（relay）');
  const ttA = await newTab();
  const ttB = await newTab();
  ttA.logs.length = 0;
  ttB.logs.length = 0;
  await ttA.nav(ORIGIN + '/tictactoe/?table=2');
  await ttA.waitFor('A 进桌', `!!document.querySelector('#tbl-start')`);
  await ttB.nav(ORIGIN + '/tictactoe/?table=2');
  await ttB.waitFor('B 进桌', `window.__ttt.lobby().room?.table === 2 && window.__ttt.lobby().room?.mySeat === 'O'`);
  const ttRooms = await ttB.js(`(() => { const r = window.__ttt.lobby().room; return { mySeat: r.mySeat, isHost: r.isHost, table: r.table }; })()`);
  check('邀请链接直接坐进同一桌第 2 席', ttRooms.table === 2 && ttRooms.mySeat === 'O' && ttRooms.isHost === false, JSON.stringify(ttRooms));
  const ttFull = await ttA.waitFor('房主一侧看到两个座位已坐满', `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled && document.querySelectorAll('.tbl-seat.filled').length === 2; })()`);
  check('房主一侧实时看到第 2 人入座并可开始', !!ttFull);
  await ttA.click('#tbl-start');
  const ttReady = await ttA.waitFor('A 开局', `!!window.__ttt.state() && document.querySelector('#game-root').classList.contains('hidden') === false`, 10000);
  const ttReadyB = await ttB.waitFor('B 同步开局', `!!window.__ttt.state() && document.querySelector('#game-root').classList.contains('hidden') === false`, 10000);
  check('房主开局后双方都进入棋盘', !!ttReady && !!ttReadyB && (await ttB.js(`window.__ttt.state()?.board?.length`)) === 9);

  await ttA.js(`document.querySelectorAll('.tt-cell')[0].click()`);
  const t1 = await ttA.waitFor('A 自己落子', `window.__ttt.state().board[0] === 'X' && window.__ttt.state().turn === 'O'`, 8000);
  const t1b = await ttB.waitFor('B 收到房主落子', `window.__ttt.state().board[0] === 'X' && window.__ttt.state().turn === 'O'`, 8000);
  check('房主落子实时同步给客人', !!t1 && !!t1b);
  await ttA.js(`(() => {
    const es = window.__ttt.lobby().es, receive = es.onmessage, buffered = [];
    es.onmessage = e => buffered.push(e);
    window.flushIntents = () => {
      es.onmessage = receive;
      buffered.forEach(e => receive(e));
      return window.__ttt.state().board.join('') === 'XO';
    };
  })()`);
  await ttB.js(`document.querySelectorAll('.tt-cell')[4].click()`);
  const t2 = await ttA.waitFor('A 收到客人落子', `window.__ttt.state().board[4] === 'O' && window.__ttt.state().turn === 'X'`, 8000);
  const t2b = await ttB.waitFor('B 看到房主确认后的棋盘', `window.__ttt.state().board[4] === 'O' && window.__ttt.state().turn === 'X'`, 8000);
  const restored = await ttA.js('window.flushIntents()');
  check('房主漏收客人走法时可自动补取，迟到消息不重复走子', !!t2 && restored);
  check('客人落子 → 房主中继 → 双方状态一致', !!t2 && !!t2b, await ttA.js(`JSON.stringify(window.__ttt.state())`));
  await ttB.shot('ttt-guest.png');
  await ttA.shot('ttt-host.png');
  await sleep(20);
  await ttA.click('#btn-again');
  const t3 = await ttB.waitFor('B 收到再来一局', `window.__ttt.state().board.every(v => !v) && window.__ttt.state().turn === 'X'`, 8000);
  const t3a = await ttA.waitFor('A 重置棋盘', `window.__ttt.state().board.every(v => !v)`, 8000);
  check('井字棋房主再来一局，双方的棋盘都清空', !!t3 && !!t3a);
  check('井字棋双人无脚本报错', ttA.logs.length === 0 && ttB.logs.length === 0, [...ttA.logs, ...ttB.logs].slice(0, 3).join(' | '));
  await ttA.close();
  await ttB.close();

  // ================================================================ 双人联机：跳棋（relay：两端都播放跳跃动画）
  console.log('双人联机 · 跳棋（relay：两端动画同步）');
  const ckA = await newTab();
  const ckB = await newTab();
  ckA.logs.length = 0;
  ckB.logs.length = 0;
  await ckA.nav(ORIGIN + '/checkers/?table=4');
  await ckA.waitFor('跳棋 A 进桌', `!!document.querySelector('#tbl-start')`);
  await ckB.nav(ORIGIN + '/checkers/?table=4');
  await ckB.waitFor('跳棋 B 进桌', `window.__checkers.lobby().room?.table === 4 && window.__checkers.lobby().room?.mySeat === 'blue'`);
  const ckFull = await ckA.waitFor('跳棋房主看到两席坐满', `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled && document.querySelectorAll('.tbl-seat.filled').length === 2; })()`);
  check('跳棋双人联机可开始', !!ckFull);
  await ckA.click('#tbl-start');
  await ckA.waitFor('跳棋 A 开局', `!!window.__checkers.state() && window.__checkers.state().turn === 'red'`, 10000);
  await ckB.waitFor('跳棋 B 开局', `!!window.__checkers.state() && window.__checkers.state().turn === 'red'`, 10000);
  const ckJump = await ckA.js(`(() => {
    const s = window.__checkers.state();
    let first = null;
    for (const k of Object.keys(s.board)) {
      if (s.board[k] !== 'red') continue;
      for (const [to, type] of window.__checkers.legal(Number(k))) {
        const mv = { from: Number(k), to: Number(to), type };
        if (type === 'jump') return mv;
        if (!first) first = mv;
      }
    }
    return first;
  })()`);
  await ckA.js(`window.__checkers.clickKey(${ckJump.from}); window.__checkers.clickKey(${ckJump.to});`);
  const hostAnim = await ckA.js(`window.__checkers.animating()`);
  // 用累计播放次数判断，避免极短动画在轮询间隙已播完造成误判
  const guestAnim = await ckB.waitFor('跳棋客人端播放跳跃动画', `window.__checkers.animCount() >= 1`, 3000, 25);
  check('跳棋房主跳跃动画启动', hostAnim === true && ckJump.type === 'jump');
  check('跳棋客人端同步播放跳跃动画', !!guestAnim);
  const ckSettled1 = await ckB.waitFor('跳棋客人端动画落定', `window.__checkers.state().moveCount >= 1 && !window.__checkers.animating()`, 5000);
  await ckA.waitFor('跳棋房主动画落定', `window.__checkers.state().moveCount >= 1 && !window.__checkers.animating()`, 5000);
  // 现在轮到蓝方（客人）走，验证客人走子的意图回到房主端也会播放动画
  const blueMv = await ckB.js(`(() => {
    const s = window.__checkers.state();
    let first = null;
    for (const k of Object.keys(s.board)) {
      if (s.board[k] !== 'blue') continue;
      for (const [to, type] of window.__checkers.legal(Number(k))) {
        const mv = { from: Number(k), to: Number(to), type };
        if (type === 'jump') return mv;
        if (!first) first = mv;
      }
    }
    return first;
  })()`);
  const hostCountBefore = await ckA.js(`window.__checkers.animCount()`);
  await ckB.js(`window.__checkers.clickKey(${blueMv.from}); window.__checkers.clickKey(${blueMv.to});`);
  const hostAnim2 = await ckA.waitFor('跳棋房主端播放客人跳跃动画', `window.__checkers.animCount() > ${hostCountBefore}`, 3000, 25);
  const ckSettled2 = await ckA.waitFor('跳棋第二手落定', `window.__checkers.state().moveCount >= 2 && !window.__checkers.animating()`, 5000);
  check('跳棋客人走子后房主端也会播放动画并落定', !!ckSettled1 && !!hostAnim2 && !!ckSettled2);
  check('跳棋双人无脚本报错', ckA.logs.length === 0 && ckB.logs.length === 0, [...ckA.logs, ...ckB.logs].slice(0, 3).join(' | '));
  await ckA.close();
  await ckB.close();

  // ================================================================ 双人联机：五子棋（auth）
  console.log('双人联机 · 五子棋（auth）');
  const gmA = await newTab();
  const gmB = await newTab();
  gmA.logs.length = 0;
  gmB.logs.length = 0;
  await gmA.nav(ORIGIN + '/gomoku/?table=3');
  await gmA.waitFor('A 进桌', `!!document.querySelector('#tbl-start')`);
  await gmB.nav(ORIGIN + '/gomoku/?table=3');
  await gmB.waitFor('B 进桌', `!!document.querySelector('.tbl-seats')`);
  const gmBInfo = await gmB.js(`(() => { const r = window.__bg.lobby().room; return { mySeat: r.mySeat, isHost: r.isHost, table: r.table }; })()`);
  check('五子棋第二人坐到白方', gmBInfo.mySeat === 'white' && gmBInfo.isHost === false && gmBInfo.table === 3, JSON.stringify(gmBInfo));
  const gmFull = await gmA.waitFor('五子棋房主看到两席坐满', `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled && document.querySelectorAll('.tbl-seat.filled').length === 2; })()`);
  check('五子棋房主实时看到第 2 人入座并可开始', !!gmFull);
  await gmA.click('#tbl-start');
  await gmA.waitFor('五子棋 A 开局', `!!window.__bg.room()?.state && !!document.querySelector('#board-box canvas')`, 10000);
  await gmB.waitFor('五子棋 B 开局', `!!window.__bg.room()?.state && !!document.querySelector('#board-box canvas')`, 10000);
  const aPt = await boardPoint(gmA, 7, 7);
  await gmA.mouse(aPt.x, aPt.y);
  const gs1 = await gmB.waitFor('B 收到黑棋', `window.__bg.room()?.state?.board?.[7]?.[7] === 1 && window.__bg.room().state.turn === 'white'`, 8000);
  check('五子棋黑方落子通过 SSE 同步到白方', !!gs1);
  const bPt = await boardPoint(gmB, 7, 8);
  await gmB.mouse(bPt.x, bPt.y);
  let gs2 = null;
  for (let attempt = 0; attempt < 3 && !gs2; attempt++) {
    if (attempt > 0) {
      await sleep(400);
      await gmB.mouse(bPt.x, bPt.y);
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 3500) {
      const ok = await gmA.js(`!!(window.__bg.room()?.state?.board?.[7]?.[8] === 2 && window.__bg.room().state.turn === 'black')`);
      if (ok === true) {
        gs2 = true;
        break;
      }
      await sleep(120);
    }
  }
  if (!gs2) console.log('  ! timeout: A 收到白棋');
  check('五子棋白方落子同步回黑方', !!gs2);
  await gmB.shot('gomoku-guest.png');
  const oldStart = await gmA.js(`window.__bg.room().startedAt`);
  await sleep(20);
  await gmA.js(`document.querySelector('#btn-again').click()`);
  const gs3 = await gmB.waitFor('五子棋 B 收到新一局', `window.__bg.room().startedAt > ${oldStart} && window.__bg.room().state.moves.length === 0`, 8000);
  const gs4 = await gmA.waitFor('五子棋 A 新一局', `window.__bg.room().startedAt > ${oldStart} && window.__bg.room().state.moves.length === 0`, 8000);
  check('五子棋再来一局，双方进入新一局', !!gs3 && !!gs4);

  // 双人悔棋需对方同意；同意后撤回上一手及应手
  await gmA.mouse(aPt.x, aPt.y);
  await gmB.waitFor('白方收到黑棋（悔棋前）', `window.__bg.room()?.state?.board?.[7]?.[7] === 1 && window.__bg.room().state.turn === 'white'`, 8000);
  await gmB.mouse(bPt.x, bPt.y);
  await gmA.waitFor('黑方收到白棋（悔棋前）', `window.__bg.room()?.state?.board?.[7]?.[8] === 2`, 8000);
  await gmA.js(`document.getElementById('btn-undo').click()`);
  const undoReq = await gmB.waitFor('白方看到悔棋请求', `!!document.getElementById('btn-undo-accept') && document.getElementById('btn-undo-decline') !== null && window.__bg.room()?.pendingUndo?.seat === 'black'`, 4000);
  const undoRequester = await gmA.waitFor('黑方显示等待同意', `!!window.__bg.room()?.pendingUndo && document.getElementById('status-text')?.textContent.includes('已请求悔棋')`, 4000);
  check('五子棋双人悔棋需对方同意：请求方等待、对方看到同意/拒绝按钮', !!undoReq && !!undoRequester);
  await gmB.js(`document.getElementById('btn-undo-accept').click()`);
  const undoAccepted = await gmA.waitFor('黑方悔棋生效', `(() => { const r = window.__bg.room(); return !!r && r.state.moves.length === 0 && r.state.turn === 'black' && !r.pendingUndo && r.state.board[7][7] === 0; })()`, 5000);
  check('五子棋对方同意悔棋：撤回黑方上一手与白方应手', !!undoAccepted);

  // 重新落一子后黑方认输 → 白方获胜并出复盘
  await gmA.js("window.beforeMoveButton = document.getElementById('btn-resign'); true");
  await gmA.mouse(aPt.x, aPt.y);
  await gmB.waitFor('白方收到黑棋（认输前）', `window.__bg.room()?.state?.moves?.length === 1 && window.__bg.room().state.board[7][7] === 1`, 6000);
  await gmA.js(`document.getElementById('btn-resign').click()`);
  await sleep(80);
  const sameResign = await gmA.js("window.beforeMoveButton === document.getElementById('btn-resign') && window.beforeMoveButton.dataset.armed === '1'");
  await gmA.js(`document.getElementById('btn-resign').click()`);
  const resignA = await gmA.waitFor('黑方认输结束', `(() => { const s = window.__bg.room()?.state; return !!s && s.finished === true && s.winner === 'white' && s.resignedBy === 'black'; })()`, 4000);
  const resignB = await gmB.waitFor('白方收到认输结果', `(() => { const s = window.__bg.room()?.state; return !!s && s.finished === true && s.winner === 'white'; })()`, 4000);
  check('普通落子不重建认输按钮', sameResign);
  check('五子棋双人认输：白方收到结果并获胜', !!resignA && !!resignB);
  const gBReplayBtn = await gmB.waitFor('白方出现复盘按钮', `!!document.getElementById('btn-replay')`, 3000);
  await gmB.js(`document.getElementById('btn-replay').click()`);
  const gBReplay = await gmB.waitFor('白方打开复盘', `(() => { const r = window.__bg.replay?.(); return !!r && r.open && r.frames >= 2 && r.result.includes('认输'); })()`, 3000);
  check('五子棋结束后非房主也可打开复盘回看', !!gBReplayBtn && !!gBReplay, await gmB.js(`JSON.stringify(window.__bg.replay())`));
  await gmB.js(`document.getElementById('bg-replay-close').click()`);
  check('五子棋双人无脚本报错', gmA.logs.length === 0 && gmB.logs.length === 0, [...gmA.logs, ...gmB.logs].slice(0, 3).join(' | '));
  await gmA.close();
  await gmB.close();

  // 军棋的 HTTP 响应只代表请求已转发，必须等房主确认才可再次换位、走子。
  for (const game of ['army', 'siguo', 'sanguo']) {
    const host = await newTab();
    const guest = await newTab();
    const url = ORIGIN + `/${game}/?table=9`;
    const hook = `window.__${game}`;
    await host.nav(url);
    await host.waitFor('房主入座', '!!document.querySelector("#tbl-start")');
    await guest.nav(url);
    await host.waitFor('客人入座', 'document.querySelectorAll(".tbl-seat.filled").length === 2');
    for (let n = 0; n < 2 && await host.click('[data-seat-addai]'); n++) {
      await host.waitFor('电脑入座', `document.querySelectorAll('.tbl-seat.filled').length === ${n + 3}`);
    }
    await host.waitFor('可开局', '!!document.querySelector("#tbl-start:enabled")');
    await host.click('#tbl-start');
    await guest.waitFor('客人同步布阵', `${hook}.state()?.phase === 'deploy'`);
    const swapped = await guest.js(`(() => {
      const { cells } = ${hook}.state();
      const [a,b] = cells.flatMap((p,i) => p?.kind && !['军旗','地雷','炸弹'].includes(p.kind) ? [i] : []);
      const uid = cells[a].uid;
      const click = i => document.querySelector('#game-root .cell[data-i="' + i + '"]').click();
      click(a); click(b); click(a); click(b);
      return { a, b, uid, waiting: cells[a].uid === uid && document.getElementById('btn-ready').disabled };
    })()`);
    const confirmed = swapped?.waiting && await guest.waitFor('客人收到换位确认',
      `${hook}.state().cells[${swapped.b}]?.uid === '${swapped.uid}' && !document.getElementById('btn-ready').disabled`);
    check(`${game} 客端连续点击只换位一次，确认前保留原棋盘`, !!confirmed, JSON.stringify(swapped));
    await guest.click('#btn-ready');
    await host.click('#btn-ready');
    const move = `(() => {
      const api = ${hook};
      const { cells } = api.state();
      for (let i = 0; i < cells.length; i++) {
        if (!cells[i]?.kind) continue;
        const to = api.legal(i).find(j => !cells[j]);
        if (to == null) continue;
        for (const j of [i,to]) document.querySelector('#game-root .cell[data-i="' + j + '"]').click();
        return { i, to, uid: cells[i]?.uid };
      }
    })()`;
    await host.waitFor('同步开战', `${hook}.state()?.phase === 'play'`);
    await host.js(move);
    await guest.waitFor('客人收到第一手', `${hook}.state()?.moveCount === 1`);
    const action = await guest.js(move);
    const synced = action?.uid && await host.waitFor('房主收到第二手',
      `${hook}.state()?.moveCount >= 2 && ${hook}.record()?.frames >= 3`);
    check(`${game} 客人走子经房主确认，双方同步复盘`, !!synced && !!await guest.waitFor('客人同步复盘',
      `${hook}.record()?.frames >= 3`) && !host.logs.length && !guest.logs.length, JSON.stringify([action,host.logs,guest.logs]));
    await guest.close();
    await host.close();
  }

  // ================================================================ 四国 / 三国军棋自动录制与复盘
  console.log('四国 / 三国军棋复盘');
  for (const [g, hook] of [['siguo', '__siguo'], ['sanguo', '__sanguo']]) {
    const tab = await newTab();
    tab.logs.length = 0;
    await tab.nav(ORIGIN + `/${g}/?table=2`);
    await tab.waitFor(`${g} 复盘测试进桌`, `(() => { const r = window.${hook}?.lobby?.().room; return !!r && r.table === 2 && !!r.mySeat && r.isHost && !!document.querySelector('#tbl-start'); })()`, 9000);
    for (let round = 0; round < 5; round++) {
      const has = await tab.js(`!!document.querySelector('[data-seat-addai]')`);
      if (!has) break;
      await tab.click('[data-seat-addai]');
      await sleep(240);
    }
    await tab.waitFor(`${g} 复盘测试可开局`, `(() => { const b = document.querySelector('#tbl-start'); return !!b && !b.disabled; })()`, 5000);
    await tab.click('#tbl-start');
    const dep = await tab.waitFor(`${g} 复盘测试布阵`, `!!window.${hook}?.state?.() && window.${hook}.state().phase === 'deploy'`, 12000);
    if (dep) {
      await tab.click('#btn-auto-deploy');
      await sleep(350);
      await tab.click('#btn-ready');
    }
    const play = await tab.waitFor(`${g} 复盘测试进入对局`, `window.${hook}?.state?.()?.phase === 'play'`, 12000);
    const mv = await tab.js(`(() => {
      const f = window.${hook}.full();
      if (!f) return null;
      for (let i = 0; i < f.cells.length; i++) {
        const p = f.cells[i];
        if (!p || p.seat !== f.turnSeat || p.kind === '军旗' || p.kind === '地雷') continue;
        for (const t of (window.${hook}.legalFull(i) || [])) if (!f.cells[t]) return { from: i, to: t };
      }
      return null;
    })()`);
    if (mv) await tab.js(`window.${hook}.lobby().action('intent', { intent: { type: 'move', from: ${mv.from}, to: ${mv.to} } })`);
    const moved = await tab.waitFor(`${g} 复盘测试走一步`, `window.${hook}.state().moveCount >= 1`, 6000);
    const winLine = g === 'siguo' ? `f.winnerTeam = 'red';` : `f.winnerSeat = 'wei';`;
    await tab.js(`(() => { const f = window.${hook}.full(); f.over = true; ${winLine} f.log.unshift('复盘测试终局'); window.${hook}.syncView(); })()`);
    const overOk = await tab.waitFor(`${g} 复盘测试进入终局`, `window.${hook}.state().over === true`, 5000);
    const recInfo = await tab.waitFor(`${g} 自动录制并出现复盘按钮`, `(() => { const r = window.${hook}.record?.(); const b = document.getElementById('btn-replay'); return !!r && r.frames >= 2 && r.stored && !!b && !b.classList.contains('hidden'); })()`, 5000);
    await tab.js(`document.getElementById('btn-replay').click()`);
    const openInfo = await tab.waitFor(`${g} 复盘弹窗`, `(() => { const r = window.${hook}.replay?.(); return !!r && r.open && r.index === 0 && r.frames >= 2 && !document.getElementById('replay-pop').classList.contains('hidden') && document.querySelectorAll('#replay-board .cell').length > 50 && document.querySelectorAll('#replay-board .piece').length > 0; })()`, 5000);
    await tab.js(`document.getElementById('replay-next').click()`);
    const step = await tab.js(`window.${hook}.replay().index`);
    await tab.js(`document.getElementById('replay-last').click()`);
    const end = await tab.js(`(() => { const r = window.${hook}.replay(); return { index: r.index, frames: r.frames, info: document.getElementById('replay-info').textContent, title: document.getElementById('replay-title').textContent, cells: document.querySelectorAll('#replay-board .cell').length }; })()`);
    await tab.shot(`${g}-replay.png`);
    await tab.js(`document.getElementById('replay-close').click()`);
    const closed = await tab.js(`window.${hook}.replay().open === false`);
    check(
      `${g} 自动录制到浏览器会话，结束后可打开复盘逐步回看`,
      !!play && !!moved && !!overOk && !!recInfo && !!openInfo && step === 1 && end.index === end.frames - 1 && end.title.includes('终局') && end.info.includes('获胜') && !!closed,
      JSON.stringify({ recInfo, end, step }),
    );
    check(`${g} 复盘页面无脚本报错`, tab.logs.length === 0, tab.logs.slice(0, 3).join(' | '));
    await tab.close();
  }

  // ================================================================ 密码桌 UI
  console.log('密码桌 UI');
  const pwA = await newTab();
  const pwB = await newTab();
  pwA.logs.length = 0;
  pwB.logs.length = 0;
  await pwA.nav(ORIGIN + '/tictactoe/?table=7');
  await pwA.waitFor('密码桌房主进桌', `!!document.querySelector('#tbl-start')`);
  await pwA.js(`(() => { const el = document.querySelector('#tbl-pass-input'); el.value = '1357'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await pwA.click('[data-tbl-pass-save] button[type="submit"]');
  const hasPw = await pwA.waitFor('设置密码', `document.querySelector('.tbl-side-col')?.textContent.includes('已设置')`, 6000);
  check('房主在桌内设置密码', !!hasPw && (await pwA.js(`window.__ttt.lobby().room.hasPassword`)) === true);
  await pwB.nav(ORIGIN + '/tictactoe/?table=7');
  const askPw = await pwB.waitFor('弹出密码输入框', `!!document.querySelector('#tbl-pass-form')`, 6000);
  check('被密码保护的桌子弹窗询问密码', !!askPw);
  await pwB.js(`(() => { const el = document.querySelector('#tbl-pass-input'); el.value = '0000'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await pwB.click('#tbl-pass-form button[type="submit"]');
  const wrong = await pwB.waitFor('密码错误提示', `(document.querySelector('.tbl-pass-err')?.textContent || '').includes('密码')`, 6000);
  check('密码错误会提示', !!wrong);
  await pwB.js(`(() => { const el = document.querySelector('#tbl-pass-input'); el.value = '1357'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await pwB.click('#tbl-pass-form button[type="submit"]');
  const joined = await pwB.waitFor('输入正确密码入座', `window.__ttt.lobby().room?.table === 7 && window.__ttt.lobby().room?.mySeat === 'O'`, 6000);
  check('输入正确密码后坐到第 2 席', !!joined);
  const pwViewer = await newTab();
  await pwViewer.nav(ORIGIN + '/tictactoe/?table=7');
  await pwViewer.waitFor('满桌观战密码框', `!!document.querySelector('#tbl-pass-form')`);
  await pwViewer.js(`document.querySelector('#tbl-pass-input').value = '1357'`);
  await pwViewer.click('#tbl-pass-form button[type="submit"]');
  check('满桌邀请输入密码后自动观战', !!(await pwViewer.waitFor('密码桌观战',
    `window.__ttt.lobby().room?.table === 7 && window.__ttt.lobby().room.mySeat === null`, 5000)));
  await pwViewer.close();
  check('密码桌页面无脚本报错', pwA.logs.length === 0 && pwB.logs.length === 0, [...pwA.logs, ...pwB.logs].slice(0, 3).join(' | '));
  await pwA.close();
  await pwB.close();

  // 在独立标签页回放由正式引擎生成的固定骰点，检查真实点击提交的走法。
  const flight = await newTab();
  await flight.nav(ORIGIN + '/fly/');
  await flight.waitFor('飞行棋初始化', '!!window.__fxq?.lobby()');
  const core = await import('../dist/server/core.mjs');
  const six = () => .95;
  const initial = core.createGame(['yellow', 'blue', 'green', 'red'].map(color => ({ color, kind: 'human' })), { launch: 'six-only' });
  const first = core.rollDice(initial, six).state;
  const launched = core.applyMove(first, first.legalMoves[0], six).state;
  const rolled = core.rollDice(launched, six).state;
  const replay = async (state, startedAt = Date.now(), events = []) => {
    await flight.js(`(() => {
      const lobby = window.__fxq.lobby();
      window.picks = [];
      lobby.action = async (action, body) => { window.picks.push({action, ...body}); return {}; };
      const room = { started: true, startedAt: ${startedAt}, table: 1, mySeat: 'yellow', seats: {}, state: ${JSON.stringify(state)} };
      lobby.opts.onRoom(room, ${JSON.stringify(events)}, lobby);
    })()`);
  };
  // 红方无棋可走 → 黄方。检查点数停稳后才开放下一人的输入。
  await flight.send('Page.bringToFront');
  const beforePass = { ...initial, turn: 3 };
  const pass = core.rollDice(beforePass, () => .55);
  await replay(beforePass, 101);
  await replay(pass.state, 101, pass.events);
  const resting = await flight.waitFor('上一手点数停稳', `document.querySelector('#dice').dataset.face === '4' &&
    document.querySelector('#turn-name').textContent.includes('红方掷出 4 点')`, 4000, 25);
  check('立体骰停在服务端点数，换人时禁用掷骰', !!resting && await flight.js(`
    !!document.querySelector('#dice canvas') && document.querySelector('#btn-roll').disabled`));
  await flight.click('#btn-roll');
  await sleep(200);
  check('换人期间提前点击不会出手', await flight.js('!window.picks.length && document.querySelector("#btn-roll").disabled'));
  check('换人短暂停顿后允许下一位掷骰', !!await flight.waitFor('黄方可掷骰', '!document.querySelector("#btn-roll").disabled', 2500));
  await flight.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await replay(first, 102);
  const extra = core.applyMove(first, first.legalMoves[0], six);
  await replay(extra.state, 102, extra.events);
  check('掷出 6 点同一玩家连投不加换人暂停', await flight.js(`
    document.querySelector('#dice').dataset.face === '6' && !document.querySelector('#btn-roll').disabled`));
  await flight.send('Emulation.setEmulatedMedia', { features: [] });
  const pickPlane = async () => {
    const point = await flight.js(`(() => {
      const r = document.querySelector('[data-plane-id="0"] .hit').getBoundingClientRect();
      return { x: r.x + r.width/2, y: r.y + r.height/2 };
    })()`);
    if (point?.x) await flight.mouse(point.x, point.y);
    return flight.js('window.picks[0]?.move.kind');
  };
  await replay(rolled);
  await sleep(760);
  check('连续两个 6 不代选，起飞口只响应在途飞机', await flight.js(`
    window.picks.length === 0 && document.querySelectorAll('#move-options button').length === 2 &&
    document.querySelectorAll('.choice-dst').length === 1 && document.querySelectorAll('.airframe').length === 16`));
  await flight.shot('fly-3d.png');
  check('3D 视角点击起飞口选择前进', await pickPlane() === 'advance');
  await flight.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
  await replay(rolled);
  await flight.click('[data-camera="top"]');
  check('手机俯视时点击飞机仍能选择前进', await pickPlane() === 'advance');
  await replay(rolled);
  await flight.click('[data-camera="3d"]');
  await flight.click('[data-move="launch"]');
  check('手机点出新飞机只提交一次起飞', await flight.js('window.picks.length === 1 && window.picks[0].move.kind === "launch" && window.picks[0].rollCount === 2'));
  const moved = core.applyMove(rolled, rolled.legalMoves.find(m => m.kind === 'advance'), six).state;
  await replay(core.rollDice(moved, six).state);
  await flight.click('[data-move="advance"]');
  check('外圈掷 6 可明确选择移动原机', await flight.js('window.picks[0]?.move.kind === "advance" && window.picks[0].move.planeId === 0'));
  moved.players[0].planes[0].pausedSerial = moved.turnSerial;
  await replay(core.rollDice(moved, six).state);
  await sleep(760);
  check('场上飞机淋雨时提示暂停，出新飞机仍需本人确认', await flight.js(`!window.picks.length &&
    document.querySelector('#move-hint').textContent.includes('下雨') && !!document.querySelector('[data-move="launch"]')`));
  const weatherGame = core.createGame(initial.players, { launch: 'six-only', weathers: ['rain'] });
  const weatherStart = Date.now();
  let weatherState = weatherGame;
  const counts = [];
  for (let i = 0; i < 4; i++) {
    weatherState = core.rollDice(weatherState, () => i === 0 ? 0 : .5).state;
    await replay(weatherState, weatherStart);
    counts.push(await flight.js(`document.querySelector('#fx-weather .weather-turns')?.textContent ?? '-'`));
  }
  check('手机天气角标随换人从 3 递减至消失', counts.join() === '3,2,1,-', counts);
  check('手机棋盘无溢出或脚本错误', !flight.logs.length && await flight.js('document.documentElement.scrollWidth <= innerWidth'), flight.logs);
  await flight.close();

  // 多人排名和桌内设置
  const racers = [await newTab(), await newTab(), await newTab()];
  const [pilot, second, third] = racers;
  await pilot.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 660, deviceScaleFactor: 1, mobile: true });
  for (const racer of racers) {
    await racer.nav(ORIGIN + '/fly/?table=8');
    await racer.waitFor('飞行棋入座', '!!window.__fxq?.lobby().room?.mySeat');
  }
  check('默认只决出第一名', await pilot.js(`document.querySelector('[data-rule-val="first"]').ariaPressed === 'true'`));
  for (const value of ['all', 'five-or-six', 'rain', 'thunder']) {
    const selector = `[data-rule-val="${value}"]`;
    await pilot.click(selector);
    check(`房主选择 ${value} 后同步给客端`, !!await second.waitFor(value, `document.querySelector('${selector}:disabled')?.ariaPressed === 'true'`, 3000));
  }
  check('开局设置提示天气有效期', await pilot.js(`document.querySelector('[data-rule-group="weathers"] .tbl-rule-name').textContent.includes('3 回合无人踩中自动消失')`));
  check('手机规则卡图标加载且无横向溢出', await pilot.js(`[...document.querySelectorAll('.tbl-opt')].every(el =>
    el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth && el.querySelector('img').naturalWidth > 0)`));
  await pilot.js(`document.querySelector('.tbl-rules-box').scrollIntoView({block:'center'})`);
  await pilot.shot('fly-ranking-rules.png');
  await pilot.click('#tbl-start');
  for (const racer of [third, second]) {
    await racer.waitFor('全排名开局', 'window.__fxq.state()?.rules.ranking === "all"');
    await racer.click('#btn-resign');
    await racer.click('#btn-resign');
    if (racer === third) {
      check('已认输的玩家看到名次，不能重复认输，比赛继续', !!await racer.waitFor('第三名',
        `document.querySelector('.rank-badge')?.textContent.includes('第 3 名') &&
         document.querySelector('#btn-resign').classList.contains('hidden') && window.__fxq.state().phase !== 'game-over'`));
    }
  }
  check('房主看到三人排名及两位认输者', !!await pilot.waitFor('完整成绩',
    `document.querySelectorAll('.race-results li').length === 3 && document.querySelector('.race-results').textContent.split('认输').length === 3`));
  await sleep(420);
  await pilot.shot('fly-ranking-results.png');
  check('排名模式无脚本报错', racers.every(tab => !tab.logs.length), racers.flatMap(tab => tab.logs));
  for (const racer of racers) await racer.close();

  const demo = await newTab();
  await demo.nav(ORIGIN + '/fly/?auto=1&table=9&h=ai&ai=easy&stack=1&ranking=all');
  const auto = await demo.waitFor('飞行棋四电脑自动开局', `(() => {
    const room = window.__fxq?.lobby()?.room;
    return room?.table === 9 && room.isHost && !room.mySeat && room.state?.rules.stack && room.state.rules.ranking === 'all'
      && room.state.players.length === 4 && room.state.players.every(p => p.kind === 'ai')
      && room.state.rollCount > 0;
  })()`, 10000);
  check('飞行棋自动开局支持指定桌号、四电脑观战与规则', !!auto, demo.logs);
  await demo.close();

  // ================================================================ 窄屏布局
  console.log('窄屏（390×844）');
  const mob = await newTab();
  mob.logs.length = 0;
  await mob.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  for (const [name, url, waitExpr] of [
    ['hub', '/', `document.querySelectorAll('a.card').length >= 8`],
    ['fly-lobby', '/fly/', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`],
    ['checkers-lobby', '/checkers/', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`],
    ['siguo-lobby', '/siguo/', `document.querySelectorAll('#tbl-grid .tbl-card').length === 10`],
  ]) {
    await mob.nav(ORIGIN + url);
    const ok = await mob.waitFor(name + ' 加载', waitExpr, 12000);
    await sleep(250);
    const dims = await mob.js(`({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, bw: document.body.scrollWidth })`);
    check(`${name} 窄屏无横向溢出`, !!ok && dims.sw <= dims.iw + 2 && dims.bw <= dims.iw + 2, JSON.stringify(dims));
    await mob.shot(`mobile-${name}.png`);
  }
  check('窄屏页面无脚本报错', mob.logs.length === 0, mob.logs.slice(0, 3).join(' | '));
  await mob.close();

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
