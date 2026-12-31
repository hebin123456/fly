/**
 * 10 张桌子 / 全部 9 个游戏的服务端 API 回归测试：
 *   node tests/tables.test.mjs
 * 自动拉起 deploy/fly/server.mjs（DIST_DIR=game/dist，随机端口）。
 */
import { gzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(here, '../../deploy/fly/server.mjs');
const distDir = path.resolve(here, '../dist');
const PORT = 5800 + Math.floor(Math.random() * 180);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${name} ${extra}`);
  }
}

const child = spawn(process.execPath, [serverPath], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, DIST_DIR: distDir, PORT: String(PORT), HOST: '127.0.0.1', DISCONNECT_GRACE_MS: '700' },
});
child.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

async function waitServer() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(BASE + '/healthz');
      if (r.ok) {
        const j = await r.json();
        if (j.ok) return j;
      }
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

const syncSince = (game, table, token, after) =>
  api('GET', `/api/tables/${game}/${table}/state?token=${encodeURIComponent(token)}&after=${after}`);

/** 打开一条 SSE，收集后续 data 事件，支持按条件等待 */
async function openSse(game, table, token) {
  const ac = new AbortController();
  const r = await fetch(`${BASE}/api/tables/${game}/${table}/events?token=${encodeURIComponent(token)}`, {
    signal: ac.signal,
  });
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  const msgs = [];
  const waiters = [];
  let buf = '';
  const pump = (async () => {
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
    wait(pred, timeout = 4000) {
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
      void pump;
    },
  };
}

try {
  const hz = await waitServer();
  check('healthz 版本 3.2.4', hz.version === '3.2.4', String(hz.version));
  const games = ['fly', 'gomoku', 'reversi', 'army', 'siguo', 'sanguo', 'checkers', 'jungle', 'tictactoe'];
  check('healthz 列出全部 9 个游戏', games.every((g) => hz.games?.includes(g)), JSON.stringify(hz.games));

  const icons = ['/favicon.svg', '/favicon.ico', '/apple-touch-icon.png'];
  for (const icon of icons) {
    const response = await fetch(BASE + icon);
    check(`图标 ${icon} 可用`, response.ok && response.headers.get('content-type')?.startsWith('image/') && (await response.arrayBuffer()).byteLength > 0);
  }
  for (const page of ['/', ...games.map(g => '/' + g + '/')]) {
    const html = await (await fetch(BASE + page)).text();
    check(`${page} 包含全站图标`, icons.every(icon => html.includes(`href="${icon}"`)));
  }

  // 大厅 HTML 每次验证版本，带内容哈希的静态文件跨游戏复用，公开桌况不落缓存。
  const pageURL = BASE + '/siguo/';
  const plain = await fetch(pageURL, { headers: { 'Accept-Encoding': 'identity' } });
  const source = await plain.text();
  const etag = plain.headers.get('etag');
  check('入口保持可更新，原文响应也声明编码协商', plain.headers.get('cache-control') === 'no-cache'
    && plain.headers.get('vary') === 'Accept-Encoding' && etag && !plain.headers.has('content-encoding'));
  const variants = [
    ['gzip, br', 'br'], ['gzip', 'gzip'], ['br;q=0, gzip', 'gzip'],
    ['br;q=0.3, gzip;q=0.8', 'gzip'], ['br;q=0, gzip;q=0', null],
  ];
  await Promise.all(variants.map(async ([accept, expected]) => {
    const response = await fetch(pageURL, { headers: { 'Accept-Encoding': accept } });
    check(`协商 ${accept} 后正文与原文一致`, response.headers.get('content-encoding') === expected
      && await response.text() === source
      && (!expected || Number(response.headers.get('content-length')) < Buffer.byteLength(source)));
  }));
  const head = await fetch(pageURL, { method: 'HEAD', headers: { 'Accept-Encoding': 'br' } });
  const cached = await fetch(pageURL, { headers: { 'If-None-Match': etag, 'Accept-Encoding': 'br' } });
  check('压缩资源支持 HEAD 和 304，无重复正文', head.headers.get('content-encoding') === 'br'
    && Number(head.headers.get('content-length')) > 0 && !(await head.text())
    && cached.status === 304 && cached.headers.get('vary') === 'Accept-Encoding' && !(await cached.text()));
  const files = [...source.matchAll(/href="(\.\.\/assets\/(?:tables|military)-[a-f0-9]+\.(?:js|css))"/g)];
  check('军棋首屏预加载带版本的共享模块及样式', files.length === 3 && source.includes('rel="modulepreload"'));
  for (const [, file] of files) {
    const asset = await fetch(new URL(file, pageURL), { method: 'HEAD' });
    check(`${file} 在浏览器长期缓存`, asset.ok && asset.headers.get('cache-control')?.includes('immutable'));
  }
  const summaries = await fetch(BASE + '/api/tables?game=siguo', { headers: { 'Accept-Encoding': 'br' } });
  check('公开桌况压缩传输且禁用缓存', summaries.headers.get('content-encoding') === 'br'
    && summaries.headers.get('cache-control') === 'no-store' && (await summaries.json()).tables.length === 10);

  // ---------------------------------------------------------------- 10 张固定桌子
  console.log('桌子列表');
  const caps = { fly: 4, gomoku: 2, reversi: 2, army: 2, siguo: 4, sanguo: 3, checkers: 2, jungle: 2, tictactoe: 2 };
  for (const g of games) {
    const r = await api('GET', `/api/tables?game=${g}`);
    check(
      `${g} 有 10 张空桌（${caps[g]} 座）`,
      r.status === 200 &&
        r.body.tables?.length === 10 &&
        r.body.capacity === caps[g] &&
        r.body.tables.every((t) => t.table >= 1 && t.occupied === 0 && !t.started),
      `status=${r.status} n=${r.body.tables?.length} cap=${r.body.capacity}`,
    );
  }
  const active0 = await api('GET', '/api/tables');
  check('活跃桌子列表初始为空', Array.isArray(active0.body.tables) && active0.body.tables.length === 0);

  // ---------------------------------------------------------------- 五子棋：坐下 / 房主 / 满座 / 开始 / 走子 / SSE
  console.log('五子棋（auth：服务端权威）');
  let r = await sit('gomoku', 1, { name: '甲' });
  const h1 = r.body.token;
  check('第一个坐下的人成为房主', r.status === 200 && r.body.room?.isHost === true && r.body.room?.mySeat === 'black');
  check('五子棋默认开启禁手', r.body.room?.rules?.renju === true);
  r = await api('POST', '/api/tables/gomoku/1/action', { token: h1, action: 'start' });
  check('单人不能开始（需坐满两席）', r.status === 400, JSON.stringify(r.body));
  r = await sit('gomoku', 1, { name: '乙' });
  const g1 = r.body.token;
  check('第二个人坐白方且不是房主', r.status === 200 && r.body.room?.mySeat === 'white' && r.body.room?.isHost === false);
  r = await act('gomoku', 1, g1, 'set-rules', { rules: { renju: false } });
  check('非房主不能修改规则', r.status === 403);
  r = await act('gomoku', 1, h1, 'set-rules', { rules: { renju: false } });
  check('房主修改规则生效', r.status === 200 && r.body.room?.rules?.renju === false);
  r = await act('gomoku', 1, h1, 'set-rules', { rules: { renju: true } });
  check('房主可改回禁手开启', r.status === 200 && r.body.room?.rules?.renju === true);

  const sseG = await openSse('gomoku', 1, g1);
  const firstG = await sseG.wait((m) => m.room);
  check('SSE 连接后立刻收到房间快照', !!firstG && firstG.room.table === 1);
  r = await act('gomoku', 1, h1, 'start');
  check('两席坐满后房主可以开始', r.status === 200 && r.body.room?.started === true);
  check(
    '开局后服务端生成五子棋状态',
    r.body.room?.state?.size === 15 && Array.isArray(r.body.room.state.board) && r.body.room.state.turn === 'black',
  );
  const evStart = await sseG.wait((m) => m.events?.some((e) => e.type === 'start'));
  check('开局回执携带与推送一致的事件和版本', r.body.seq === evStart?.seq && r.body.events?.[0]?.type === 'start');
  check('SSE 广播 start 事件', !!evStart && evStart.room.started === true);
  r = await act('gomoku', 1, h1, 'set-rules', { rules: { renju: false } });
  check('开局后不能改规则', r.status === 409);

  r = await act('gomoku', 1, g1, 'move', { move: { r: 7, c: 7 } });
  check('没轮到白方不能落子', r.status === 403);
  r = await act('gomoku', 1, h1, 'move', { move: { r: 7, c: 7 } });
  check('黑方落子成功', r.status === 200 && r.body.room?.state?.turn === 'white' && r.body.room?.state?.board?.[7]?.[7] === 1);
  const evMove = await sseG.wait((m) => m.events?.some((e) => e.type === 'move' && e.r === 7 && e.c === 7));
  check('落子回执与推送匹配', r.body.seq === evMove?.seq && JSON.stringify(r.body.events) === JSON.stringify(evMove?.events));
  check('SSE 把落子广播给同桌', !!evMove && evMove.room.state.turn === 'white');
  const recovered = await syncSince('gomoku', 1, g1, evStart.seq);
  check('漏收一步可补取棋盘和动作', recovered.body.room?.state?.board[7][7] === 1 && recovered.body.events?.[0]?.type === 'move');
  check('同版本核对不传棋盘', (await syncSince('gomoku', 1, g1, evMove.seq)).status === 204);
  check('同版本仍需有效会话', (await syncSince('gomoku', 1, 'expired', evMove.seq)).status === 401);
  const stG = await stateOf('gomoku', 1, g1);
  check('白方读取到最新棋盘', stG.room?.state?.board?.[7]?.[7] === 1 && stG.room.state.turn === 'white');
  r = await act('gomoku', 1, g1, 'move', { move: { r: 7, c: 8 } });
  check('迟到的旧走法不能落在下一回合', (await act('gomoku', 1, h1, 'move', { move: { r: 0, c: 0 }, moveCount: 0 })).status === 409);
  check('白方落子成功', r.status === 200 && r.body.room?.state?.turn === 'black' && r.body.room?.state?.board?.[7]?.[8] === 2);
  r = await act('gomoku', 1, h1, 'move', { move: { r: 7, c: 7 } });
  check('不能落在已有棋子的位置', r.status === 409);
  r = await act('gomoku', 1, g1, 'move', { move: { r: 0, c: 0 } });
  check('没轮到黑方时白方不能落子', r.status === 403);

  const startedAt1 = (await stateOf('gomoku', 1, h1)).room.startedAt;
  await sleep(5);
  r = await act('gomoku', 1, g1, 'again');
  check('非房主不能再来一局', r.status === 403);
  r = await act('gomoku', 1, h1, 'again');
  check(
    '房主再来一局重置对局',
    r.status === 200 && r.body.room?.state?.moves?.length === 0 && r.body.room?.startedAt > startedAt1,
  );
  const evAgain = await sseG.wait((m) => m.events?.some((e) => e.type === 'again'));
  check('SSE 广播 again 事件并带上新一局状态', !!evAgain && evAgain.room.state.moves.length === 0);
  const stG2 = await stateOf('gomoku', 1, g1);
  check('白方看到新一局棋盘与新的 startedAt', stG2.room?.startedAt === r.body.room?.startedAt && stG2.room?.state?.moves?.length === 0);
  sseG.close();

  // ---------------------------------------------------------------- 座位操作 / 密码 / 观战
  console.log('座位 / 密码 / 观战');
  r = await sit('gomoku', 2, { name: '房主' });
  const h2 = r.body.token;
  r = await act('gomoku', 2, h2, 'stand');
  check('入座后可以起身', r.status === 200 && r.body.room?.mySeat === null && r.body.room?.isHost === true);
  r = await act('gomoku', 2, h2, 'sit-seat', { seat: 'white' });
  check('可以换到指定空位', r.status === 200 && r.body.room?.mySeat === 'white' && r.body.room?.seats?.white?.mine === true);
  r = await act('gomoku', 2, h2, 'set-password', { password: '2468' });
  check('房主可以设置桌子密码', r.status === 200 && r.body.room?.hasPassword === true);
  r = await sit('gomoku', 2, { name: '路人' });
  check('没带密码进不去', r.status === 403 && r.body.needPassword === true);
  r = await sit('gomoku', 2, { name: '路人', password: '0000' });
  check('密码错误进不去', r.status === 403 && r.body.needPassword === true);
  r = await sit('gomoku', 2, { name: '路人', password: '2468' });
  check('密码正确可以坐下', r.status === 200 && r.body.room?.mySeat === 'black');
  const g2 = r.body.token;
  r = await sit('gomoku', 2, { name: '观众', mode: 'watch' });
  check('观战需要密码', r.status === 403 && r.body.needPassword === true);
  r = await sit('gomoku', 2, { name: '观众', mode: 'watch', password: '2468' });
  const w2 = r.body.token;
  check('观众入座 mySeat 为空', r.status === 200 && r.body.room?.mySeat === null && r.body.room?.isHost === false);
  r = await sit('gomoku', 2, { autoWatch: true });
  check('自动转观战仍检查密码', r.status === 403 && r.body.needPassword);
  r = await sit('gomoku', 2, { autoWatch: true, password: '2468' });
  check('满桌邀请一次请求即可观战', r.status === 200 && r.body.room.mySeat === null && !r.body.room.isHost);
  await act('gomoku', 2, h2, 'set-password', { password: '12345678901234567890' });
  r = await sit('gomoku', 2, { mode: 'watch', password: '12345678901234567890x' });
  check('超长输入不能截断后匹配桌子密码', r.status === 403);
  r = await act('gomoku', 2, h2, 'set-password', { password: '' });
  check('房主可以清除密码', r.status === 200 && r.body.room?.hasPassword === false);
  r = await sit('gomoku', 2, { name: '迟到', password: '' });
  check('坐满后第四人只能观战', r.status === 409 && r.body.full === true);
  r = await act('gomoku', 2, w2, 'move', { move: { r: 0, c: 0 } });
  check('观战者不能走子（未开局返回 409/403）', r.status === 409 || r.status === 403);

  // ---------------------------------------------------------------- 飞行棋（auth）
  console.log('飞行棋（auth）');
  r = await sit('fly', 1, { name: '飞主' });
  const hf = r.body.token;
  check('飞行棋第一个坐下者默认坐黄方', r.body.room?.mySeat === 'yellow' && r.body.room?.isHost === true);
  r = await act('fly', 1, hf, 'set-ai', { seat: 'blue', difficulty: 'easy' });
  check('房主可以给空位添加电脑', r.status === 200 && r.body.room?.seats?.blue?.kind === 'ai' && r.body.room?.seats?.blue?.difficulty === 'easy');
  r = await act('fly', 1, hf, 'set-ai', { seat: 'blue', difficulty: null });
  check('房主可以移除电脑', r.status === 200 && r.body.room?.seats?.blue === null);
  r = await act('fly', 1, hf, 'set-rules', { rules: { launch: 'five-or-six', weathers: ['rain', 'thunder'], stack: true } });
  check(
    '飞行棋规则可改（出子/天气/叠子）',
    r.body.room?.rules?.launch === 'five-or-six' &&
      JSON.stringify(r.body.room?.rules?.weathers) === JSON.stringify(['rain', 'thunder']) &&
      r.body.room?.rules?.stack === true,
  );
  await act('fly', 1, hf, 'set-ai', { seat: 'blue', difficulty: 'medium' });
  const sseF = await openSse('fly', 1, hf);
  await sseF.wait((m) => m.room);
  r = await act('fly', 1, hf, 'start');
  check(
    '飞行棋 1 人 + 1 电脑可开局',
    r.status === 200 &&
      r.body.room?.started === true &&
      r.body.room.state?.players?.length === 2 &&
      r.body.room.state?.rules?.launch === 'five-or-six' &&
      r.body.room.state?.rules?.stack === true,
  );
  r = await act('fly', 1, hf, 'set-ai', { seat: 'blue', difficulty: 'hard' });
  check('开局后不能改座位', r.status === 409);
  const sseF2 = await openSse('fly', 1, hf);
  await sseF2.wait((m) => m.room);
  const roomNow = (await stateOf('fly', 1, hf)).room;
  const turnActor = roomNow.state.players[roomNow.state.turn];
  if (turnActor.kind === 'human') {
    r = await act('fly', 1, hf, 'roll');
    check('轮到自己时可以掷骰', r.status === 200 && (r.body.room.state.phase === 'await-move' || r.body.room.state.phase === 'await-roll'));
    const evRoll = await sseF2.wait((m) => m.events?.some((e) => e.type === 'roll'));
    check('掷骰事件通过 SSE 广播', !!evRoll);
  } else {
    check('初始回合应由房主（黄方）先手', false, JSON.stringify({ turn: roomNow.state.turn }));
  }
  sseF.close();
  sseF2.close();

  // ---------------------------------------------------------------- 黑白棋（auth）
  console.log('黑白棋（auth）');
  r = await sit('reversi', 1, { name: '黑' });
  const hr = r.body.token;
  r = await sit('reversi', 1, { name: '白' });
  const gr = r.body.token;
  r = await act('reversi', 1, hr, 'start');
  check('黑白棋开局有 8×8 状态且黑先', r.body.room?.started === true && r.body.room.state?.turn === 'black' && r.body.room.state?.board?.length === 8);
  r = await act('reversi', 1, hr, 'move', { move: { r: 2, c: 3 } });
  check('黑方合法落子并翻子', r.status === 200 && r.body.room?.state?.turn === 'white' && r.body.room.state.board[3][3] === 1);
  r = await act('reversi', 1, gr, 'move', { move: { r: 2, c: 3 } });
  check('占用格不能落子', r.status === 409);

  // ---------------------------------------------------------------- 井字棋（relay：房主权威中继）
  console.log('井字棋（relay：publish / intent）');
  r = await sit('tictactoe', 1, { name: 'X主' });
  const ht = r.body.token;
  r = await sit('tictactoe', 1, { name: 'O客' });
  const gt = r.body.token;
  r = await sit('tictactoe', 1, { name: '观众', mode: 'watch' });
  const wt = r.body.token;
  check('井字棋支持观战', r.status === 200 && r.body.room?.mySeat === null);
  const sseT = await openSse('tictactoe', 1, gt);
  const sseH = await openSse('tictactoe', 1, ht);
  await sseT.wait((m) => m.room);
  await sseH.wait((m) => m.room);
  r = await act('tictactoe', 1, ht, 'start');
  check('relay 游戏 2 人坐满可开局（等待房主发布状态）', r.status === 200 && r.body.room?.started === true && r.body.room.state === null);
  const st0 = { board: [0, 0, 0, 0, 0, 0, 0, 0, 0], turn: 'X', winner: null };
  r = await act('tictactoe', 1, ht, 'publish', { views: { _spec: st0, X: st0, O: st0 } });
  check('房主发布各座位视图', r.status === 200 && JSON.stringify(r.body.room?.state) === JSON.stringify(st0));
  r = await act('tictactoe', 1, gt, 'publish', { views: { _spec: st0, X: st0, O: st0 } });
  check('非房主不能发布状态', r.status === 403);
  const evState = await sseT.wait((m) => m.events?.some((e) => e.type === 'state'));
  check('SSE 广播 state 让同桌看到新视图', !!evState && evState.room.state.turn === 'X');
  r = await act('tictactoe', 1, wt, 'intent', { intent: { type: 'move', i: 4 } });
  check('观战者不能发送走子意图', r.status === 403);
  r = await act('tictactoe', 1, gt, 'intent', { intent: { type: 'move', i: 4 } });
  check('客人可以发送 intent', r.status === 200);
  const evIntent = await sseH.wait((m) => m.events?.some((e) => e.type === 'intent'));
  check(
    'SSE 把 intent 连同座位广播给房主',
    !!evIntent && evIntent.events.find((e) => e.type === 'intent')?.seat === 'O' && evIntent.events.find((e) => e.type === 'intent')?.intent?.i === 4,
  );
  const st1 = { board: [0, 0, 0, 0, 1, 0, 0, 0, 0], turn: 'O', winner: null };
  await act('tictactoe', 1, ht, 'publish', { views: { _spec: st1, X: st1, O: st1 } });
  const stT = await stateOf('tictactoe', 1, gt);
  const stW = await stateOf('tictactoe', 1, wt);
  check('客人/观战者读到房主发布后的状态', stT.room?.state?.board?.[4] === 1 && stW.room?.state?.board?.[4] === 1);
  r = await act('tictactoe', 1, ht, 'again');
  check('relay 游戏可以再来一局（清空视图）', r.status === 200 && r.body.room?.state === null);
  sseT.close();
  sseH.close();

  // ---------------------------------------------------------------- 中继视图按座位隔离（watcher 用 _spec）
  console.log('中继视图隔离');
  r = await sit('army', 1, { name: '红' });
  const ha = r.body.token;
  r = await sit('army', 1, { name: '黑' });
  const ga = r.body.token;
  r = await sit('army', 1, { name: '观众', mode: 'watch' });
  const wa = r.body.token;
  await act('army', 1, ha, 'set-rules', { rules: { mode: 'flip' } });
  r = await act('army', 1, ha, 'start');
  check('军棋翻翻棋规则传递到桌上', r.status === 200 && r.body.room?.rules?.mode === 'flip');
  r = await act('army', 1, ha, 'publish', {
    hostState: { secret: '完整棋盘' }, publishSeq: 2,
    views: { _spec: { tag: 'spec' }, red: { tag: 'red' }, black: { tag: 'black' } },
  });
  check('房主发布分座位视图', r.status === 200);
  check('房主发布响应不附加暗棋底牌', !r.body.room.hostState);
  const postCompressed = data => fetch(BASE + '/api/tables/army/1/action', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
    body: gzipSync(JSON.stringify(data)),
  });
  const publication = {
    token: ha, action: 'publish', ackOnly: true, publishSeq: 3, hostState: { secret: '完整棋盘' },
    views: { _spec: { tag: 'spec' }, red: { tag: 'red' }, black: { tag: 'black' } },
  };
  const ack = await (await postCompressed(publication)).json();
  check('压缩发布只返回确认，不重复下发棋盘', ack.ok && !ack.room && Object.keys(ack).length === 2);
  check('压缩发布仍校验房主身份', (await postCompressed({ ...publication, token: ga, publishSeq: 4 })).status === 403);
  check('解压后的快照仍受请求大小限制', (await postCompressed({ ...publication, hostState: 'a'.repeat(800001) })).status === 400);
  const watchStream = await openSse('army', 1, wa);
  const hostStream = await openSse('army', 1, ha);
  const beforeSwap = (await stateOf('army', 1, ha)).room.version;
  await act('army', 1, ga, 'intent', { intent: { type: 'swap', a: 11, b: 13 } });
  check('房主收到布阵请求', !!(await hostStream.wait(m => m.events.some(e => e.intent?.type === 'swap'))));
  const missedSwap = (await syncSince('army', 1, ha, beforeSwap)).body;
  check('仅房主补取漏掉的交换操作，响应不含完整底牌', missedSwap.events?.[0]?.intent?.type === 'swap' &&
    missedSwap.events[0].relaySeq === missedSwap.seq && !missedSwap.room.hostState);
  check('观战者不能补取私有操作', (await syncSince('army', 1, wa, beforeSwap)).body.events?.length === 0);
  check('同版本不会重复补发交换操作', (await syncSince('army', 1, ha, missedSwap.seq)).status === 204);
  await act('army', 1, ha, 'publish', { publishSeq: 1, views: { red: { tag: 'old' } } });
  const vh = await stateOf('army', 1, ha);
  const vg = await stateOf('army', 1, ga);
  const vw = await stateOf('army', 1, wa);
  check('红方只看到 red 视图', vh.room?.state?.tag === 'red');
  check('黑方只看到 black 视图', vg.room?.state?.tag === 'black');
  check('观战者看到 _spec 视图', vw.room?.state?.tag === 'spec');
  check('乱序发布不覆盖新局面，完整布阵只有房主能恢复',
    vh.room.hostState?.secret === '完整棋盘' && vh.room.publishSeq === 3 && !vg.room.hostState && !vw.room.hostState);
  const pair = await api('POST', '/api/tables/army/1/control/pair', { token: ha });
  const pad = await api('POST', '/api/tables/army/1/control/claim', { code: pair.body.code });
  const padRoom = (await stateOf('army', 1, pad.body.token)).room;
  check('房主手机手柄仅持有座位视图', padRoom.isController && padRoom.state.tag === 'red' && !padRoom.hostState);
  await act('army', 1, ha, 'again');
  const nextGame = await watchStream.wait(m => m.events.some(e => e.type === 'again'));
  check('观众未收到布阵交换位置和完整局面', nextGame && watchStream.msgs.every(m => !m.room.hostState && !m.events.some(e => e.type === 'intent')));
  r = await act('army', 1, ha, 'publish', { startedAt: vh.room.startedAt, views: { red: { tag: 'late' } } });
  const fresh = (await stateOf('army', 1, ha)).room;
  check('再来一局清空快照并拒绝上一局迟到的发布', r.status === 409 && !fresh.state && !fresh.hostState);
  watchStream.close();
  hostStream.close();

  // ---------------------------------------------------------------- 离开：auth 移交房主 / relay 关桌
  console.log('离开桌子');
  r = await sit('gomoku', 3, { name: '旧主' });
  const oldH = r.body.token;
  r = await sit('gomoku', 3, { name: '新主' });
  const newG = r.body.token;
  await act('gomoku', 3, oldH, 'start');
  r = await act('gomoku', 3, oldH, 'leave');
  check('auth 游戏房主离开后对局继续', r.status === 200);
  const afterLeave = await stateOf('gomoku', 3, newG);
  check('auth 游戏房主移交给下一位入座玩家', afterLeave.status === 200 && afterLeave.room?.isHost === true && afterLeave.room?.started === true);
  check('离开者的座位自动转为电脑', afterLeave.room?.seats?.black?.kind === 'ai');
  r = await sit('gomoku', 3, { name: '想进来' });
  check('已开局的桌子不能再坐下', r.status === 409 && r.body.started === true);
  r = await sit('gomoku', 3, { name: '想观战', mode: 'watch' });
  check('已开局的桌子可以观战', r.status === 200 && r.body.room?.mySeat === null && r.body.room?.state?.board?.length === 15);

  r = await sit('army', 2, { name: '军主' });
  const ah = r.body.token;
  r = await sit('army', 2, { name: '军客' });
  const ag = r.body.token;
  const sseA = await openSse('army', 2, ag);
  await sseA.wait((m) => m.room);
  await act('army', 2, ah, 'start');
  r = await act('army', 2, ah, 'leave');
  check('relay 游戏房主离开返回成功', r.status === 200);
  const evClosed = await sseA.wait((m) => m.events?.some((e) => e.type === 'room-closed'));
  check('relay 对局中房主离开 → 同桌收到 room-closed', !!evClosed && evClosed.room === null);
  const emp = await api('GET', '/api/tables?game=army');
  check('关闭后的桌子回到空桌状态', emp.body.tables?.find((t) => t.table === 2)?.occupied === 0);
  sseA.close();

  // ---------------------------------------------------------------- 观战者离开 & 正常离桌
  r = await sit('jungle', 1, { name: '兽主' });
  const hj = r.body.token;
  r = await sit('jungle', 1, { name: '兽客' });
  const gj = r.body.token;
  r = await act('jungle', 1, gj, 'leave');
  check('未开局时客人离开清空座位，桌子保留', r.status === 200);
  const jlist = await api('GET', '/api/tables?game=jungle');
  const jt = jlist.body.tables.find((t) => t.table === 1);
  check('离开后座位恢复空', jt?.seats?.red?.kind === 'human' && jt?.seats?.blue === null && jt?.humans === 1);
  r = await act('jungle', 1, hj, 'close');
  check('房主可以关闭桌子', r.status === 200);
  const jlist2 = await api('GET', '/api/tables?game=jungle');
  check('关闭后桌子消失为空桌', jlist2.body.tables.find((t) => t.table === 1)?.occupied === 0);

  // ---------------------------------------------------------------- 断线宽限：误关页面后座位自动释放，期间刷新可续座
  console.log('断线清理');
  r = await sit('tictactoe', 3, { name: '房主' });
  const dh = r.body.token;
  r = await sit('tictactoe', 3, { name: '客人' });
  const dg = r.body.token;
  const sseDg = await openSse('tictactoe', 3, dg);
  await sseDg.wait((m) => m.room);
  sseDg.close();
  await sleep(1100);
  const afterDrop = await stateOf('tictactoe', 3, dh);
  check(
    '客人断线超过宽限期后座位自动释放',
    afterDrop.status === 200 && afterDrop.room?.seats?.O === null && afterDrop.room?.seats?.X?.kind === 'human',
    JSON.stringify(afterDrop.room?.seats),
  );
  const sseHost = await openSse('tictactoe', 3, dh);
  await sseHost.wait((m) => m.room);
  sseHost.close();
  await sleep(200);
  const sseHost2 = await openSse('tictactoe', 3, dh);
  const back = await sseHost2.wait((m) => m.room);
  await sleep(1000);
  const stillThere = await stateOf('tictactoe', 3, dh);
  check('宽限期内重连会取消释放（刷新页面保座）', !!back && stillThere.status === 200 && stillThere.room?.seats?.X?.mine === true);
  sseHost2.close();
  await sleep(1200);
  const closedByDrop = await api('GET', '/api/tables?game=tictactoe');
  check(
    '房主断线超时后桌子自动回收为空桌',
    closedByDrop.body.tables?.find((t) => t.table === 3)?.occupied === 0,
    JSON.stringify(closedByDrop.body.tables?.find((t) => t.table === 3)),
  );

  // 其余 relay 游戏的最低开局校验：四国 4 座必须坐满
  r = await sit('siguo', 1, { name: '南' });
  const hs = r.body.token;
  r = await act('siguo', 1, hs, 'start');
  check('四国军棋 4 座未满不能开局', r.status === 400);
  for (const s of ['west', 'north', 'east']) await act('siguo', 1, hs, 'set-ai', { seat: s, difficulty: 'easy' });
  r = await act('siguo', 1, hs, 'start');
  check('四国军棋 1 人 + 3 电脑可以开局', r.status === 200 && r.body.room?.started === true);
  await act('siguo', 1, hs, 'close');

  // ---------------------------------------------------------------- 三国军棋：3 座满员才能开局
  r = await sit('sanguo', 1, { name: '魏主' });
  const hsg = r.body.token;
  check('三国军棋默认坐在魏国（3 座）', r.body.room?.mySeat === 'wei' && Object.keys(r.body.room.seats).join(',') === 'wei,shu,wu');
  r = await act('sanguo', 1, hsg, 'start');
  check('三国军棋 3 座未满不能开局', r.status === 400);
  for (const s of ['shu', 'wu']) await act('sanguo', 1, hsg, 'set-ai', { seat: s, difficulty: 'easy' });
  r = await act('sanguo', 1, hsg, 'start');
  check('三国军棋 1 人 + 2 电脑可以开局', r.status === 200 && r.body.room?.started === true);
  await act('sanguo', 1, hsg, 'close');

  // ---------------------------------------------------------------- 跳棋：2 / 3 / 6 人动态座位
  console.log('跳棋 2 / 3 / 6 人');
  r = await sit('checkers', 1, { name: '跳棋房主' });
  const hck = r.body.token;
  check(
    '跳棋默认 2 人（红/蓝，红方先坐）',
    r.body.room?.rules?.players === 2 && Object.keys(r.body.room.seats).join(',') === 'red,blue' && r.body.room.mySeat === 'red',
  );
  r = await act('checkers', 1, hck, 'set-rules', { rules: { players: 5 } });
  check('跳棋人数只能选 2 / 3 / 6', r.status === 400);
  r = await act('checkers', 1, hck, 'set-rules', { rules: { players: 3 } });
  check(
    '跳棋可改为 3 人（顺时针座位：红/黄/绿）',
    r.status === 200 && r.body.room?.rules?.players === 3 && Object.keys(r.body.room.seats).join(',') === 'red,yellow,green',
    JSON.stringify(r.body.room?.seats),
  );
  r = await act('checkers', 1, hck, 'set-ai', { seat: 'green', difficulty: 'easy' });
  r = await act('checkers', 1, hck, 'start');
  check('跳棋 3 人未坐满不能开局', r.status === 400);
  await act('checkers', 1, hck, 'set-ai', { seat: 'yellow', difficulty: 'easy' });
  r = await act('checkers', 1, hck, 'start');
  check('跳棋 3 人（1 人 + 2 电脑）开局', r.status === 200 && r.body.room?.started === true);
  await act('checkers', 1, hck, 'close');

  r = await sit('checkers', 2, { name: '六人房主' });
  const hck6 = r.body.token;
  r = await act('checkers', 2, hck6, 'set-rules', { rules: { players: 6 } });
  check(
    '跳棋可改为 6 人（六角六方，顺时针座位：红/橙/黄/蓝/绿/紫）',
    r.status === 200 && Object.keys(r.body.room.seats).join(',') === 'red,orange,yellow,blue,green,purple',
    JSON.stringify(Object.keys(r.body.room?.seats || {})),
  );
  for (const s of ['orange', 'yellow', 'blue', 'green', 'purple']) await act('checkers', 2, hck6, 'set-ai', { seat: s, difficulty: 'easy' });
  r = await act('checkers', 2, hck6, 'start');
  check('跳棋 6 人（1 人 + 5 电脑）开局', r.status === 200 && r.body.room?.started === true);
  await act('checkers', 2, hck6, 'close');
  // 减少人数前必须先腾空多余座位
  r = await sit('checkers', 3, { name: '减员测试' });
  const hck3 = r.body.token;
  await act('checkers', 3, hck3, 'set-rules', { rules: { players: 6 } });
  await act('checkers', 3, hck3, 'set-ai', { seat: 'purple', difficulty: 'easy' });
  r = await act('checkers', 3, hck3, 'set-rules', { rules: { players: 2 } });
  check('跳棋把 6 人改回 2 人时，若多余座位有人/电脑会拒绝', r.status === 409, JSON.stringify(r.body));
  await act('checkers', 3, hck3, 'set-ai', { seat: 'purple', difficulty: null });
  r = await act('checkers', 3, hck3, 'set-rules', { rules: { players: 2 } });
  check('腾空多余座位后可以改回 2 人', r.status === 200 && Object.keys(r.body.room.seats).join(',') === 'red,blue');
  await act('checkers', 3, hck3, 'close');

  // ---------------------------------------------------------------- 执黑先行（五子棋/黑白棋按座位决定先后）+ 军棋/跳棋/斗兽棋先手规则
  console.log('执黑先行与先手顺序规则');
  // 五子棋：玩家坐黑方 → 玩家（黑）先手；不再有 first 规则
  r = await sit('gomoku', 9, { name: '五子黑方', seat: 'black' });
  const hgBlack = r.body.token;
  check('五子棋不再下发先手顺序规则（执黑先行）', r.body.room?.rules?.first === undefined && r.body.room?.rules?.renju !== undefined, JSON.stringify(r.body.room?.rules));
  await act('gomoku', 9, hgBlack, 'set-ai', { seat: 'white', difficulty: 'easy' });
  r = await act('gomoku', 9, hgBlack, 'set-rules', { rules: { first: 'ai' } });
  check('五子棋忽略 first 规则（仍执黑先行）', r.status === 200 && r.body.room?.rules?.first === undefined);
  r = await act('gomoku', 9, hgBlack, 'start');
  check('五子棋坐黑方：开局轮到黑方（玩家）', r.status === 200 && r.body.room?.started === true && r.body.room?.state?.turn === 'black', JSON.stringify(r.body.room?.state?.turn));
  await sleep(350);
  let gBlackMoved = false;
  for (let i = 0; i < 30; i++) {
    const st = await stateOf('gomoku', 9, hgBlack);
    if (st.room?.state?.moves?.length >= 1 && st.room.state.moves[0].color === 'black') { gBlackMoved = true; break; }
    await sleep(100);
  }
  check('五子棋玩家坐黑方时不走电脑先手：电脑执白不落子', !gBlackMoved);
  await act('gomoku', 9, hgBlack, 'close');

  // 五子棋：玩家坐白方、电脑坐黑方 → 执黑先行的电脑自动先落一子
  r = await sit('gomoku', 9, { name: '五子白方', seat: 'white' });
  const hgWhite = r.body.token;
  await act('gomoku', 9, hgWhite, 'set-ai', { seat: 'black', difficulty: 'easy' });
  r = await act('gomoku', 9, hgWhite, 'start');
  check('五子棋坐白方：开局仍轮到黑方座位（电脑）', r.status === 200 && r.body.room?.started === true && r.body.room?.state?.turn === 'black', JSON.stringify(r.body.room?.state?.turn));
  let gFirstMoved = false;
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    const st = await stateOf('gomoku', 9, hgWhite);
    if (st.room?.state?.moves?.length >= 1 && st.room.state.moves[0].color === 'black') { gFirstMoved = true; break; }
  }
  check('五子棋把黑方留给电脑：电脑执黑自动先落一子', gFirstMoved);
  await act('gomoku', 9, hgWhite, 'close');

  // 黑白棋：同样执黑先行、按座位决定先后
  r = await sit('reversi', 2, { name: '黑白黑方', seat: 'black' });
  const hrBlack = r.body.token;
  check('黑白棋不再下发先手顺序规则（执黑先行）', r.body.room?.rules?.first === undefined, JSON.stringify(r.body.room?.rules));
  await act('reversi', 2, hrBlack, 'set-ai', { seat: 'white', difficulty: 'easy' });
  r = await act('reversi', 2, hrBlack, 'start');
  check('黑白棋坐黑方：开局轮到黑方（玩家）', r.status === 200 && r.body.room?.started === true && r.body.room?.state?.turn === 'black', JSON.stringify(r.body.room?.state?.turn));
  await act('reversi', 2, hrBlack, 'close');

  r = await sit('reversi', 2, { name: '黑白白方', seat: 'white' });
  const hrWhite = r.body.token;
  await act('reversi', 2, hrWhite, 'set-ai', { seat: 'black', difficulty: 'easy' });
  r = await act('reversi', 2, hrWhite, 'start');
  check('黑白棋坐白方：开局仍轮到黑方座位（电脑）', r.status === 200 && r.body.room?.started === true && r.body.room?.state?.turn === 'black', JSON.stringify(r.body.room?.state?.turn));
  let rFirstMoved = false;
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    const st = await stateOf('reversi', 2, hrWhite);
    if (st.room?.state?.moves?.length >= 1 && st.room.state.moves[0].color === 'black') { rFirstMoved = true; break; }
  }
  check('黑白棋把黑方留给电脑：电脑执黑自动先落一子', rFirstMoved);
  await act('reversi', 2, hrWhite, 'close');

  // ---------------------------------------------------------------- 悔棋 / 认输（五子棋、黑白棋、飞行棋）
  console.log('悔棋与认输');
  // 五子棋对电脑：悔棋立即生效，撤回自己上一手
  r = await sit('gomoku', 9, { name: '五子悔棋', seat: 'black' });
  const hgU = r.body.token;
  await act('gomoku', 9, hgU, 'set-ai', { seat: 'white', difficulty: 'easy' });
  await act('gomoku', 9, hgU, 'start');
  r = await act('gomoku', 9, hgU, 'move', { move: { r: 7, c: 7 } });
  check('五子棋落子成功', r.status === 200 && r.body.room?.state?.moves?.length === 1);
  r = await act('gomoku', 9, hgU, 'undo');
  check('五子棋对电脑悔棋立即生效：回到自己落子前并轮到自己', r.status === 200 && r.body.room?.state?.moves?.length === 0 && r.body.room?.state?.turn === 'black' && !r.body.room?.pendingUndo, JSON.stringify({ st: r.body.room?.state?.moves?.length, turn: r.body.room?.state?.turn, pending: r.body.room?.pendingUndo }));
  // 认输：结束并判对方胜
  r = await act('gomoku', 9, hgU, 'resign');
  check('五子棋认输：对局结束且对方获胜', r.status === 200 && r.body.room?.state?.finished === true && r.body.room?.state?.winner === 'white' && r.body.room?.state?.resignedBy === 'black', JSON.stringify({ fin: r.body.room?.state?.finished, w: r.body.room?.state?.winner, by: r.body.room?.state?.resignedBy }));
  await act('gomoku', 9, hgU, 'close');

  // 五子棋真人 vs 真人：悔棋需对方同意；同意后撤回自己上一手及对方应手
  r = await sit('gomoku', 10, { name: '黑方', seat: 'black' });
  const hu1 = r.body.token;
  r = await sit('gomoku', 10, { name: '白方', seat: 'white' });
  const hu2 = r.body.token;
  await act('gomoku', 10, hu1, 'start');
  await act('gomoku', 10, hu1, 'move', { move: { r: 7, c: 7 } });
  r = await act('gomoku', 10, hu1, 'undo');
  check('五子棋对真人悔棋：进入待对方同意状态，棋盘暂不回退', r.status === 200 && r.body.room?.pendingUndo?.seat === 'black' && r.body.room?.state?.moves?.length === 1, JSON.stringify(r.body.room?.pendingUndo));
  r = await act('gomoku', 10, hu2, 'undo-respond', { accept: false });
  check('五子棋对方拒绝悔棋：清除请求，棋盘保持', r.status === 200 && !r.body.room?.pendingUndo && r.body.room?.state?.moves?.length === 1, JSON.stringify({ p: r.body.room?.pendingUndo }));
  await act('gomoku', 10, hu2, 'move', { move: { r: 7, c: 8 } });
  await act('gomoku', 10, hu1, 'undo');
  r = await act('gomoku', 10, hu2, 'undo-respond', { accept: true });
  const deadline = r.body.room?.turnDeadline;
  check('悔棋重新启动回合计时', deadline > Date.now());
  const observer = (await sit('gomoku', 10, {mode: 'watch'})).body.token;
  await sleep(20);
  await act('gomoku', 10, observer, 'leave');
  check('观众离开不重置玩家的计时', (await stateOf('gomoku', 10, hu1)).room.turnDeadline === deadline);
  const invalid = await act('gomoku', 10, hu1, 'move', { move: { r: null, c: 3 } });
  check('无效坐标不会被转成第零行', invalid.status === 400);
  check('五子棋对方同意悔棋：撤回请求方上一手及应手，轮到请求方', r.status === 200 && !r.body.room?.pendingUndo && r.body.room?.state?.moves?.length === 0 && r.body.room?.state?.turn === 'black', JSON.stringify({ n: r.body.room?.state?.moves?.length, t: r.body.room?.state?.turn, p: r.body.room?.pendingUndo }));
  await act('gomoku', 10, hu1, 'move', { move: { r: 7, c: 7 } });
  r = await act('gomoku', 10, hu2, 'resign');
  check('五子棋白方认输：黑方获胜', r.status === 200 && r.body.room?.state?.finished === true && r.body.room?.state?.winner === 'black' && r.body.room?.state?.resignedBy === 'white');
  await act('gomoku', 10, hu1, 'close');

  // 黑白棋：落子后认输；对电脑悔棋
  r = await sit('reversi', 2, { name: '黑白悔棋', seat: 'black' });
  const hrU = r.body.token;
  await act('reversi', 2, hrU, 'set-ai', { seat: 'white', difficulty: 'easy' });
  await act('reversi', 2, hrU, 'start');
  r = await act('reversi', 2, hrU, 'move', { move: { r: 2, c: 3 } });
  check('黑白棋落子成功', r.status === 200 && r.body.room?.state?.moves?.length === 1);
  r = await act('reversi', 2, hrU, 'undo');
  check('黑白棋对电脑悔棋立即生效：回到自己落子前', r.status === 200 && r.body.room?.state?.moves?.length === 0 && r.body.room?.state?.turn === 'black', JSON.stringify({ n: r.body.room?.state?.moves?.length, t: r.body.room?.state?.turn }));
  await act('reversi', 2, hrU, 'move', { move: { r: 2, c: 3 } });
  r = await act('reversi', 2, hrU, 'resign');
  check('黑白棋认输：对局结束且对方获胜', r.status === 200 && r.body.room?.state?.finished === true && r.body.room?.state?.winner === 'white' && r.body.room?.state?.resignedBy === 'black');
  await act('reversi', 2, hrU, 'close');

  // 飞行棋认输
  r = await sit('fly', 10, { name: '飞认输' });
  const hflyU = r.body.token;
  const flySeat = r.body.room?.mySeat;
  const flyFoe = flySeat === 'yellow' ? 'blue' : 'yellow';
  await act('fly', 10, hflyU, 'set-ai', { seat: flyFoe, difficulty: 'easy' });
  await act('fly', 10, hflyU, 'start');
  r = await act('fly', 10, hflyU, 'resign');
  check('飞行棋认输：对局结束并判对手获胜', r.status === 200 && r.body.room?.state?.phase === 'game-over' && r.body.room?.state?.winner === flyFoe && r.body.room?.state?.resignedBy === flySeat, JSON.stringify({ phase: r.body.room?.state?.phase, w: r.body.room?.state?.winner, by: r.body.room?.state?.resignedBy }));
  await act('fly', 10, hflyU, 'close');

  // 全排名只在所有名次确定后才进入保留期，再来一局不继承上局成绩。
  const pilots = [];
  for (const seat of ['yellow', 'blue', 'green', 'red']) {
    r = await sit('fly', 10, { seat, name: '飞行员' + seat });
    pilots.push(r.body.token);
  }
  const pilotAct = (idx, action, extra) => act('fly', 10, pilots[idx], action, extra);
  check('新桌默认仅决出第一名', r.body.room?.rules.ranking === 'first');
  const rankAll = { rules: { ranking: 'all' } };
  r = await pilotAct(1, 'set-rules', rankAll);
  check('只有房主能开启全排名', r.status === 403);
  await pilotAct(0, 'set-rules', rankAll);
  r = await pilotAct(0, 'start');
  check('服务端以全排名模式开局', r.body.room?.state.rules.ranking === 'all');
  r = await pilotAct(0, 'set-rules', { rules: { ranking: 'first' } });
  check('开局后不可改变排名方式', r.status === 409);
  r = await pilotAct(0, 'resign');
  check('当前玩家认输后其他人继续，不释放桌子', !r.body.room?.releaseAt &&
    r.body.room?.state.players[r.body.room.state.turn].color === 'blue' && r.body.room.state.standings[3] === 'yellow');
  r = await pilotAct(0, 'resign');
  check('同一玩家不可重复认输', r.status === 409);
  await pilotAct(3, 'resign');
  await pilotAct(3, 'leave');
  r = await pilotAct(2, 'resign');
  check('全部确定名次后进入桌子保留期', r.body.room?.releaseAt > 0 &&
    r.body.room.state.phase === 'game-over' && r.body.room.state.winner === 'blue' &&
    r.body.room.state.standings.join() === 'blue,green,red,yellow');
  check('已确定名次后离开仍保留原名', r.body.room?.state.players.find(p => p.color === 'red').rankedName === '飞行员red');
  r = await pilotAct(0, 'again');
  check('再来一局保留排名规则、清空成绩和释放计时', r.body.room?.state.rules.ranking === 'all' &&
    r.body.room.state.standings.every(c => c === null) && !r.body.room.state.resigned.length &&
    !r.body.room.releaseAt && r.body.room.state.players.every(p => !p.rankedName));
  await pilotAct(0, 'close');

  for (const [game, aiSeat, tb] of [['army', 'black', 4], ['checkers', 'blue', 4], ['jungle', 'blue', 4]]) {
    r = await sit(game, tb, { name: '先手规则' });
    const tok = r.body.token;
    await act(game, tb, tok, 'set-ai', { seat: aiSeat, difficulty: 'easy' });
    check(`${game} 默认玩家先手规则`, r.body.room?.rules?.first === 'me');
    r = await act(game, tb, tok, 'set-rules', { rules: { first: 'ai' } });
    check(`${game} 可设置电脑先手规则并下发`, r.status === 200 && r.body.room?.rules?.first === 'ai');
    await act(game, tb, tok, 'close');
  }
} catch (err) {
  failed += 1;
  console.error('未捕获异常：', err);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
child.kill();
process.exit(failed ? 1 : 0);
