/**
 * 棋类游戏站点服务器（零依赖，Node >= 18）：静态站点 + 10 桌制房间系统。
 *
 * 站点结构（dist/）：
 *   /                棋类游戏大厅（导航页）
 *   /fly/            飞行棋（/fly/ 子路径，联机 / 打电脑 / 观战）
 *   /gomoku/         五子棋（含禁手）
 *   /reversi/        黑白棋
 *   /army/           军棋（暗棋 / 翻翻棋）
 *   /checkers/       跳棋
 *   /jungle/         斗兽棋
 *   /sanguo/         三国军棋
 *   /siguo/          四国军棋
 *   /tictactoe/      井字棋
 *   /shared/         tables.js / tables.css（各游戏共用的桌子大厅前端）
 *   /server/core.mjs 规则引擎的 Node 版打包（房间模式用）
 *
 * 桌子模型：每个游戏固定 10 张桌子（1..10 号），第一个坐下的人自动成为房主；
 * 房主可以添加/移除电脑（低/中/高级）、修改规则、设密码、开始游戏、再来一局。
 * 飞行棋 / 五子棋 / 黑白棋由服务端跑权威规则（auth）；其余 6 个游戏采用房主权威中继
 * （relay）：房主客户端每次状态变化调用 publish 上传各座位视图，其他人操作时发 intent 给房主。
 *
 * 接口：
 *   GET  /healthz
 *   GET  /api/tables                      所有游戏有人的桌子概要 {tables: [...]}
 *   GET  /api/tables?game=fly             某游戏 10 张桌子的概要 {game, capacity, tables: [10]}
 *   POST /api/tables/:game/:id/sit        坐下 / 观战 {name?, password?, mode?: 'sit'|'watch', seat?} → {token, room}
 *   GET  /api/tables/:game/:id/state?token=
 *   GET  /api/tables/:game/:id/events?token=  SSE 事件流（{seq, events, room}）
 *   POST /api/tables/:game/:id/action     {token, action, ...}
 *        sit-seat / stand / set-ai / set-rules / set-password / start / again / leave / close
 *        auth: roll / move
 *        relay: publish（房主）/ intent（入座玩家）
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.DIST_DIR ? path.resolve(process.env.DIST_DIR) : path.join(__dirname, 'dist');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const APP = { name: 'flygames', version: '3.2.4' };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};
const COMPRESS_MIN = 1024;
const isCompressible = (mime) => /^(text\/|application\/(json|javascript)|image\/svg)/.test(mime);

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const brotli = promisify(zlib.brotliCompress);

// 优先选择客户端权重最高的编码。显式禁用的编码不受通配符影响。
function chooseEncoding(req) {
  const weights = new Map();
  for (const part of (req.headers['accept-encoding'] || '').toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(/\s*;\s*/);
    const q = params.find((p) => p.startsWith('q='));
    const weight = q ? Number(q.slice(2)) : 1;
    weights.set(name, weight >= 0 && weight <= 1 ? weight : 0);
  }
  const quality = (name) => weights.get(name) ?? weights.get('*') ?? 0;
  const br = quality('br'), gz = quality('gzip');
  if ((weights.get('identity') ?? 0) > Math.max(br, gz)) return null;
  if (br > 0 && br >= gz) return 'br';
  return gz > 0 ? 'gzip' : null;
}

function compress(body, encoding, quality) {
  if (encoding === 'br') {
    return brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality } });
  }
  return gzip(body, { level: quality });
}

// 只压缩公开的桌子列表。座位私有数据、操作回包和 SSE 事件流沿用原传输方式。
async function sendTableList(req, res, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.setHeader('Vary', 'Accept-Encoding');
  const encoding = body.length >= COMPRESS_MIN && chooseEncoding(req);
  const packed = encoding ? await compress(body, encoding, 4) : body;
  if (encoding) res.setHeader('Content-Encoding', encoding);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': packed.length,
  });
  res.end(packed);
}

/** 规则引擎（dist/server/core.mjs）：auth 游戏在服务端跑权威逻辑 */
let core = null;
try {
  core = await import(pathToFileURL(path.join(ROOT, 'server', 'core.mjs')).href);
} catch (err) {
  console.warn('[flygames] 未找到 dist/server/core.mjs，联机房间不可用：', err.message);
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, code, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function readJson(req, limit = 800000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', async () => {
      if (!chunks.length) return resolve({});
      try {
        let raw = Buffer.concat(chunks);
        if (req.headers['content-encoding'] === 'gzip') {
          // 压缩体与解压后的 JSON 分别限长，解压不占用主线程。
          raw = await gunzip(raw, { maxOutputLength: limit });
        }
        const body = JSON.parse(raw.toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(httpError(400, '请求格式错误'));
        resolve(body);
      } catch {
        reject(httpError(400, 'JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------- 游戏定义与桌子
const GAME_DEFS = {
  fly: {
    seats: ['yellow', 'blue', 'red', 'green'],
    min: 2,
    allSeats: false,
    auth: true,
    rules: () => ({ launch: 'six-only', ranking: 'first', weathers: [], stack: false }),
  },
  gomoku: { seats: ['black', 'white'], min: 2, allSeats: true, auth: true, rules: () => ({ renju: true }) },
  reversi: { seats: ['black', 'white'], min: 2, allSeats: true, auth: true, rules: () => ({}) },
  army: { seats: ['red', 'black'], min: 2, allSeats: true, auth: false, rules: () => ({ mode: 'dark', first: 'me' }) },
  siguo: { seats: ['south', 'west', 'north', 'east'], min: 4, allSeats: true, auth: false, rules: () => ({}) },
  sanguo: { seats: ['wei', 'shu', 'wu'], min: 3, allSeats: true, auth: false, rules: () => ({}) },
  // 跳棋座位按从正下方红方起「顺时针」排列：2 人红/蓝；3 人红(下)/黄(左上)/绿(右上)；6 人红→橙→黄→蓝→绿→紫
  checkers: { seats: ['red', 'blue'], min: 2, allSeats: true, auth: false, rules: () => ({ players: 2, first: 'me' }) },
  jungle: { seats: ['red', 'blue'], min: 2, allSeats: true, auth: false, rules: () => ({ first: 'me' }) },
  tictactoe: { seats: ['X', 'O'], min: 2, allSeats: true, auth: false, rules: () => ({}) },
};
const GAME_KEYS = Object.keys(GAME_DEFS);
// 跳棋支持 2 / 3 / 6 人：按桌子 rules.players 动态决定有效座位
const CHECKERS_ALL_SEATS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange'];
// 顺时针方向（从正下方红方起）：下红 → 左下橙 → 左上黄 → 上蓝 → 右上绿 → 右下紫
const CHECKERS_SEATS_BY_PLAYERS = {
  2: ['red', 'blue'],
  3: ['red', 'yellow', 'green'],
  6: ['red', 'orange', 'yellow', 'blue', 'green', 'purple'],
};
function seatsOf(t) {
  if (t?.game === 'checkers') {
    return CHECKERS_SEATS_BY_PLAYERS[Number(t.rules?.players) || 2] || CHECKERS_SEATS_BY_PLAYERS[2];
  }
  return GAME_DEFS[t.game].seats;
}
const TABLES_PER_GAME = 10;
const WEATHER_KEYS = ['rain', 'typhoon', 'thunder'];
const AI_DIFFS = ['easy', 'medium', 'hard'];
const tables = new Map(); // `${game}:${id}` → table
// 终局保留一段再战时间。无人对局的宽限期独立于走棋计时，电脑走棋不会延长它。
const REMATCH_MS = Number(process.env.REMATCH_MS) > 0 ? Number(process.env.REMATCH_MS) : 60_000;
const ABANDONED_TABLE_MS = Number(process.env.ABANDONED_TABLE_MS) > 0 ? Number(process.env.ABANDONED_TABLE_MS) : 120_000;
// 未开局时页面关闭 / 断网后保留座位的宽限时间（期间刷新页面仍可凭 token 续座），超时按离开处理
const DISCONNECT_GRACE_MS = Number(process.env.DISCONNECT_GRACE_MS) > 0 ? Number(process.env.DISCONNECT_GRACE_MS) : 120 * 1000;
// 对局中每人每步思考限时：超时由电脑自动走一步（房主端 / 服务端各自执行）
const TURN_LIMIT_MS = Number(process.env.TURN_LIMIT_MS) > 0 ? Number(process.env.TURN_LIMIT_MS) : 60 * 1000;
// 对局中玩家掉线后多久由电脑接管座位（座位保留，玩家回来即交还控制权）
const OFFLINE_TAKEOVER_MS =
  Number(process.env.OFFLINE_TAKEOVER_MS) > 0 ? Number(process.env.OFFLINE_TAKEOVER_MS) : 60 * 1000;
const AI_DELAY_MS = 420;
// 手机手柄：一次性配对码有效期（扫码后绑定到已坐下的玩家座位，不另占座位）
const CONTROL_CODE_TTL_MS =
  Number(process.env.CONTROL_CODE_TTL_MS) > 0 ? Number(process.env.CONTROL_CODE_TTL_MS) : 2 * 60 * 1000;
const CONTROL_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// 站点对外安全地址（可选，例如 https://fly.hebin.me）；未配置时前端按当前访问地址推导
const PUBLIC_ORIGIN = String(process.env.PUBLIC_ORIGIN || '').replace(/\/+$/, '');

function newToken() {
  return crypto.randomBytes(24).toString('base64url');
}
function newControlCode(t) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) code += CONTROL_CODE_CHARS[bytes[i] % CONTROL_CODE_CHARS.length];
    if (!t.controlCodes.has(code)) return code;
  }
  return crypto.randomBytes(8).toString('hex').toUpperCase();
}
/** 令牌解析：主会话 token 或绑定到它的手机手柄 token → { member, parentToken, controller } */
function resolveSession(t, token) {
  if (!t || !token) return null;
  const member = t.members.get(token);
  if (member) return { member, parentToken: token, controller: null };
  const controller = t.controllers?.get(token);
  if (controller) {
    const parent = t.members.get(controller.parentToken);
    if (parent) return { member: parent, parentToken: controller.parentToken, controller };
  }
  return null;
}
/** 一个座位的主人是否在线：主设备或任意一台手机手柄连着都算在场 */
function isParentOnline(t, parentToken) {
  if (t.clients.has(parentToken)) return true;
  for (const [tok, c] of t.controllers || []) {
    if (c.parentToken === parentToken && t.clients.has(tok)) return true;
  }
  return false;
}
function removeController(t, ctrlToken, reason = '') {
  const c = t.controllers?.get(ctrlToken);
  if (!c) return null;
  t.controllers.delete(ctrlToken);
  const res = t.clients.get(ctrlToken);
  if (res) {
    t.clients.delete(ctrlToken);
    try {
      res.write(
        `data: ${JSON.stringify({ seq: t.version, events: [{ type: 'room-closed', reason: reason || '手柄已断开' }], room: null })}\n\n`,
      );
      res.end();
    } catch {
      /* ignore */
    }
  }
  return c;
}
function clearControlArtifacts(t, parentToken) {
  if (!t.controllers) return;
  for (const [ctok, c] of [...t.controllers]) {
    if (c.parentToken === parentToken) removeController(t, ctok, '座位主人已离开，手柄已断开');
  }
  for (const [code, info] of [...(t.controlCodes || [])]) {
    if (info.parentToken === parentToken) t.controlCodes.delete(code);
  }
}
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
function cleanPassword(raw) {
  return String(raw ?? '').trim().slice(0, 20);
}
function cleanName(raw, fallbackIdx) {
  const s = String(raw ?? '').trim().slice(0, 12);
  return s || `玩家${fallbackIdx}`;
}
function clearTimers(t) {
  for (const timer of t.timers) clearTimeout(timer);
  t.timers = [];
}
function tableKey(game, id) {
  return `${game}:${id}`;
}

function emptyTable(game, id) {
  const def = GAME_DEFS[game];
  return {
    key: tableKey(game, id),
    game,
    id,
    version: 0,
    lastEvents: [],
    recentIntents: [],
    hostToken: null,
    password: '',
    createdAt: 0,
    members: new Map(), // token → { name, joinedAt, seat: string|null }
    seats: Object.fromEntries((game === 'checkers' ? CHECKERS_ALL_SEATS : def.seats).map((s) => [s, null])), // null | {kind:'human',token,name} | {kind:'ai',difficulty}
    rules: def.rules(),
    started: false,
    startedAt: 0,
    releaseAt: 0,
    releaseTimer: null,
    abandonedTimer: null,
    state: null,
    views: null,
    rng: null,
    hostState: null,
    publishSeq: 0,
    timers: [],
    clients: new Map(), // token → res（含手柄 token）
    controllers: new Map(), // 手柄 token → { id, parentToken, name, createdAt }
    controlCodes: new Map(), // 配对码 → { parentToken, seat, expiresAt }
    disconnects: new Map(), // 主会话 token → 断线定时器（宽限释放 / 对局中电脑接管）
    autoSeats: new Map(), // 对局中被电脑接管的座位：seat → { reason: 'offline' | 'timeout', since }
    turnTimer: null, // auth 游戏：当前人类回合的 1 分钟思考计时器
    turnDeadline: 0, // auth 游戏：当前回合截止时间戳
    lastActorSeat: null, // auth 游戏：上一回合行动座位（用于清理“超时一步”的临时电脑接管）
  };
}

function getTable(game, id) {
  const key = tableKey(game, id);
  let t = tables.get(key);
  if (!t) {
    t = emptyTable(game, id);
    tables.set(key, t);
  }
  return t;
}

function clearTurnTimer(t) {
  if (t.turnTimer) {
    clearTimeout(t.turnTimer);
    t.turnTimer = null;
  }
  t.turnDeadline = 0;
}

function gameFinished(t) {
  if (!t.started) return false;
  if (t.game === 'fly') return t.state?.phase === 'game-over';
  if (GAME_DEFS[t.game].auth) return !!t.state?.finished;
  const view = t.views?._spec ?? t.views?.default;
  // 井字棋含和棋，跳棋仅有 winner。军棋的单方出局不能等同于整局结束。
  return t.game === 'tictactoe' || t.game === 'checkers' ? !!view?.winner : !!view?.over;
}

function resetReleaseTimers(t) {
  clearTimeout(t.releaseTimer);
  clearTimeout(t.abandonedTimer);
  t.releaseTimer = t.abandonedTimer = null;
  t.releaseAt = 0;
}

function abandoned(t) {
  // 中继棋局由房主主页面推进，客人和手柄不能代替它发布局面。
  if (!GAME_DEFS[t.game].auth) return !t.clients.has(t.hostToken);
  for (const [token, member] of t.members) {
    if ((member.seat || token === t.hostToken) && isParentOnline(t, token)) return false;
  }
  return true;
}

function updateReleaseTimers(t) {
  if (!t.started || t.releaseAt || tables.get(t.key) !== t) return;
  if (gameFinished(t)) {
    clearTimeout(t.abandonedTimer);
    t.abandonedTimer = null;
    t.releaseAt = Date.now() + REMATCH_MS;
    t.releaseTimer = setTimeout(() => {
      if (tables.get(t.key) === t) closeTable(t, '本局已结束，桌子已释放');
    }, REMATCH_MS);
    t.releaseTimer.unref();
  } else if (!abandoned(t)) {
    clearTimeout(t.abandonedTimer);
    t.abandonedTimer = null;
  } else if (!t.abandonedTimer) {
    t.abandonedTimer = setTimeout(() => {
      t.abandonedTimer = null;
      if (tables.get(t.key) === t && abandoned(t)) closeTable(t, '对局长时间无人连接，桌子已释放');
    }, ABANDONED_TABLE_MS);
    t.abandonedTimer.unref();
  }
}

function closeTable(t, reason = '') {
  if (tables.get(t.key) !== t) return;
  resetReleaseTimers(t);
  clearTimers(t);
  clearTurnTimer(t);
  for (const timer of t.disconnects?.values?.() ?? []) clearTimeout(timer);
  t.disconnects?.clear?.();
  t.autoSeats?.clear?.();
  t.controllers?.clear?.();
  t.controlCodes?.clear?.();
  const payload = JSON.stringify({ seq: t.version + 1, events: [{ type: 'room-closed', reason }], room: null });
  for (const [, res] of t.clients) {
    try {
      res.write(`data: ${payload}\n\n`);
      res.end();
    } catch {
      /* ignore */
    }
  }
  t.clients.clear();
  t.members.clear();
  tables.delete(t.key);
}

function occupiedCount(t) {
  return seatsOf(t).reduce((n, s) => n + (t.seats[s] ? 1 : 0), 0);
}

function publicTable(t, token) {
  const def = GAME_DEFS[t.game];
  const seats = {};
  let mySeat = null;
  const sess = resolveSession(t, token);
  const parentToken = sess ? sess.parentToken : token;
  const me = sess?.member ?? null;
  if (me?.seat) mySeat = me.seat;
  for (const s of seatsOf(t)) {
    const cur = t.seats[s];
    if (!cur) {
      seats[s] = null;
    } else if (cur.kind === 'ai') {
      seats[s] = { kind: 'ai', difficulty: cur.difficulty };
    } else {
      const autoInfo = t.autoSeats?.get(s);
      seats[s] = {
        kind: 'human',
        name: cur.name,
        isHost: cur.token === t.hostToken,
        mine: cur.token === parentToken,
        connected: isParentOnline(t, cur.token),
        auto: autoInfo?.reason === 'offline',
        autoReason: autoInfo?.reason ?? null,
      };
      if (cur.token === parentToken) mySeat = s;
    }
  }
  const controllers = [...(t.controllers || new Map()).entries()].map(([tok, c]) => ({
    id: c.id,
    name: c.name,
    seat: t.members.get(c.parentToken)?.seat ?? null,
    connected: t.clients.has(tok),
  }));
  let state = null;
  if (t.started) {
    if (def.auth) state = t.state;
    else if (t.views) state = t.views[mySeat] ?? t.views._spec ?? t.views.default ?? null;
  }
  return {
    game: t.game,
    table: t.id,
    version: t.version,
    isHost: token === t.hostToken,
    gzipPublish: !def.auth && token === t.hostToken,
    isController: !!sess?.controller,
    controllerSeat: sess?.controller ? me?.seat ?? null : null,
    mySeat,
    seats,
    controllers,
    rules: t.rules,
    started: t.started,
    releaseAt: t.releaseAt,
    startedAt: t.startedAt,
    pendingUndo: t.pendingUndo || null,
    state,
    online: t.clients.size,
    hasPassword: !!t.password,
    hostName: t.members.get(t.hostToken)?.name ?? '',
    turnLimitMs: TURN_LIMIT_MS,
    offlineTakeoverMs: OFFLINE_TAKEOVER_MS,
    turnDeadline: def.auth ? t.turnDeadline || 0 : 0,
  };
}

function tableSummary(t) {
  const seatList = seatsOf(t);
  const seats = {};
  let occupied = 0;
  let humans = 0;
  let ai = 0;
  let hostSeat = null;
  for (const s of seatList) {
    const cur = t.seats[s];
    if (!cur) {
      seats[s] = null;
      continue;
    }
    occupied += 1;
    if (cur.kind === 'ai') {
      ai += 1;
      seats[s] = { kind: 'ai', difficulty: cur.difficulty };
    } else {
      humans += 1;
      const isHost = cur.token === t.hostToken;
      seats[s] = { kind: 'human', name: cur.name, isHost };
      if (isHost) hostSeat = s;
    }
  }
  return {
    game: t.game,
    table: t.id,
    seats,
    occupied,
    capacity: seatList.length,
    humans,
    ai,
    started: t.started,
    releaseAt: t.releaseAt,
    hasPassword: !!t.password,
    online: t.clients.size,
    hostName: t.members.get(t.hostToken)?.name ?? '',
    hostSeat,
  };
}

function emptySummary(game, id) {
  const def = GAME_DEFS[game];
  return {
    game,
    table: id,
    seats: Object.fromEntries(def.seats.map((s) => [s, null])),
    occupied: 0,
    capacity: def.seats.length,
    humans: 0,
    ai: 0,
    started: false,
    releaseAt: 0,
    hasPassword: false,
    online: 0,
    hostName: '',
    hostSeat: null,
  };
}

function listTables(game) {
  const out = [];
  for (let i = 1; i <= TABLES_PER_GAME; i++) {
    const t = tables.get(tableKey(game, i));
    out.push(t ? tableSummary(t) : emptySummary(game, i));
  }
  return out;
}

function listActiveTables() {
  const out = [];
  for (const t of tables.values()) {
    if (t.members.size === 0 && t.clients.size === 0) continue;
    if (t.releaseAt) continue;
    const sum = tableSummary(t);
    if (sum.occupied === 0 && !sum.started && sum.online === 0) continue;
    out.push(sum);
  }
  out.sort((a, b) => {
    if (a.started !== b.started) return a.started ? -1 : 1;
    if (b.occupied !== a.occupied) return b.occupied - a.occupied;
    return GAME_KEYS.indexOf(a.game) - GAME_KEYS.indexOf(b.game) || a.table - b.table;
  });
  return out;
}

// 只补发紧邻当前版本的公开动作，跨过多步时直接使用最新棋盘。
// 中继操作并不保存在棋盘上，只有房主主会话能补取本局尚未收到的私有请求。
function catchupEvents(t, token, after) {
  if (!Number.isSafeInteger(after) || after < 0 || after >= t.version) return [];
  if (token === t.hostToken && t.recentIntents.length) {
    const missed = t.recentIntents.filter(item => item.seq > after && item.expires > Date.now()
      && t.seats[item.event.seat]?.token === item.owner);
    if (missed.length) return missed.map(item => ({ ...item.event, relaySeq: item.seq }));
  }
  return after === t.version - 1 ? t.lastEvents : [];
}

function broadcast(t, events = [], privateSender = null) {
  updateReleaseTimers(t);
  t.version += 1;
  t.lastEvents = privateSender ? [] : events;
  for (const [tok, res] of t.clients) {
    if (privateSender && tok !== privateSender && tok !== t.hostToken) continue;
    try {
      res.write(`data: ${JSON.stringify({ seq: t.version, events, room: publicTable(t, tok) })}\n\n`);
    } catch {
      t.clients.delete(tok);
    }
  }
  return events;
}

// ---------------------------------------------------------------- 规则合并
function applyRules(t, raw) {
  const body = raw && typeof raw === 'object' ? raw : {};
  const r = t.rules;
  if (t.game === 'fly') {
    if (body.launch === 'six-only' || body.launch === 'five-or-six') r.launch = body.launch;
    if (body.ranking === 'all' || body.ranking === 'first') r.ranking = body.ranking;
    if (Array.isArray(body.weathers)) r.weathers = WEATHER_KEYS.filter((k) => body.weathers.includes(k));
    if (typeof body.stack === 'boolean') r.stack = body.stack;
  } else if (t.game === 'gomoku') {
    if (typeof body.renju === 'boolean') r.renju = body.renju;
  } else if (t.game === 'army') {
    if (body.mode === 'dark' || body.mode === 'flip') r.mode = body.mode;
  } else if (t.game === 'checkers') {
    if (body.players != null) {
      const n = Number(body.players);
      if (!CHECKERS_SEATS_BY_PLAYERS[n]) throw httpError(400, '跳棋人数只能是 2 / 3 / 6');
      r.players = n;
    }
  }
  // 先手顺序：me=玩家先手 / ai=电脑先手（军棋、跳棋、斗兽棋；五子棋/黑白棋固定执黑先行，按座位决定先后）
  if (['army', 'checkers', 'jungle'].includes(t.game)) {
    if (body.first === 'me' || body.first === 'ai') r.first = body.first;
  }
}

// ---------------------------------------------------------------- 电脑自动行动 / 思考限时（auth 游戏）
/** auth 游戏当前行动座位（gomoku/reversi 的 turn 就是座位名，fly 的 player.color 就是座位名） */
function authActorSeat(t) {
  if (!t.state) return null;
  if (t.game === 'fly') {
    const p = t.state.players[t.state.turn];
    return p ? p.color : null;
  }
  return t.state.turn || null;
}

function seatControlledByAi(t, seat) {
  const s = t.seats[seat];
  if (!s) return false;
  return s.kind === 'ai' || !!t.autoSeats?.has(seat);
}

function seatAiDifficulty(t, seat) {
  const s = t.seats[seat];
  return (s && s.difficulty) || 'medium';
}

/** 回合切换时清掉上一回合“超时一步”的临时电脑接管；掉线接管（offline）继续保留 */
function pruneTimeoutAutoSeats(t, actorSeat) {
  if (!t.autoSeats) return;
  for (const [seat, info] of [...t.autoSeats]) {
    if (info.reason === 'timeout' && seat !== actorSeat) t.autoSeats.delete(seat);
  }
}

/** 清除某座位的电脑接管标记（玩家回来 / 本人操作时调用）；返回是否清掉了掉线接管 */
function clearAutoSeat(t, seat) {
  if (!t.autoSeats || !t.autoSeats.has(seat)) return false;
  const info = t.autoSeats.get(seat);
  t.autoSeats.delete(seat);
  return info.reason === 'offline';
}

function scheduleAi(t) {
  clearTimers(t);
  clearTurnTimer(t);
  if (!core || !t.started) return;
  const def = GAME_DEFS[t.game];
  if (!def.auth) return; // relay 游戏由房主客户端驱动电脑
  if (!t.state) return;

  const actorSeat = authActorSeat(t);
  if (!actorSeat) return;
  const flyHandoff = t.game === 'fly' && t.lastActorSeat != null && t.lastActorSeat !== actorSeat;
  if (t.lastActorSeat !== actorSeat) {
    pruneTimeoutAutoSeats(t, actorSeat);
    t.lastActorSeat = actorSeat;
  }
  const finished = t.game === 'fly' ? t.state.phase === 'game-over' : !!t.state.finished;
  if (finished) return;
  const cur = t.seats[actorSeat];
  if (!cur) return;

  const aiControlled = seatControlledByAi(t, actorSeat);
  if (aiControlled) {
    // 换人时留出上一手的动画和读点时间，避免连续电脑回合在客户端堆积。
    const delay = flyHandoff ? core.FLY_ROLL_MS + core.FLY_TURN_PAUSE_MS : AI_DELAY_MS;
    const timer = setTimeout(() => {
      try {
        if (!t.started || !t.state || authActorSeat(t) !== actorSeat) return;
        if (!seatControlledByAi(t, actorSeat)) return;
        if (t.game === 'gomoku' || t.game === 'reversi') {
          if (t.state.finished) return;
          const diff = seatAiDifficulty(t, actorSeat);
          const mv =
            t.game === 'gomoku' ? core.chooseGomokuAiMove(t.state, diff) : core.chooseReversiAiMove(t.state, diff);
          if (!mv) return;
          t.state = t.game === 'gomoku' ? core.gomokuPlace(t.state, mv[0], mv[1]) : core.reversiPlace(t.state, mv[0], mv[1]);
          t.pendingUndo = null;
          if (t.autoSeats.get(actorSeat)?.reason === 'timeout') clearAutoSeat(t, actorSeat);
          const last = t.state.moves[t.state.moves.length - 1];
          scheduleAi(t);
          broadcast(t, [{ type: 'move', color: last.color, r: mv[0], c: mv[1], ai: true }]);
        } else if (t.game === 'fly') {
          if (t.state.phase === 'game-over') return;
          if (t.state.phase === 'await-roll') {
            const res = core.rollDice(t.state, t.rng);
            t.state = res.state;
            scheduleAi(t);
            broadcast(t, res.events);
          } else if (t.state.phase === 'await-move') {
            const mv = core.chooseMove(t.state, t.rng);
            const res = core.applyMove(t.state, mv, t.rng);
            t.state = res.state;
            scheduleAi(t);
            broadcast(t, res.events);
          }
        }
      } catch (err) {
        console.error('[table-ai]', err);
      }
    }, delay);
    t.timers.push(timer);
    return;
  }

  // 人类座位：每人每步限时 1 分钟，超时由电脑自动走一步（fly 会连续完成这一回合直到换人）
  t.turnDeadline = Date.now() + TURN_LIMIT_MS;
  t.turnTimer = setTimeout(() => {
    t.turnTimer = null;
    t.turnDeadline = 0;
    try {
      if (!t.started || !t.state || !core) return;
      if (authActorSeat(t) !== actorSeat) return;
      if (seatControlledByAi(t, actorSeat)) return;
      const done = t.game === 'fly' ? t.state.phase === 'game-over' : !!t.state.finished;
      if (done) return;
      if (!t.autoSeats) t.autoSeats = new Map();
      t.autoSeats.set(actorSeat, { reason: 'timeout', since: Date.now() });
      scheduleAi(t);
    } catch (err) {
      console.error('[table-timeout]', err);
    }
  }, TURN_LIMIT_MS);
}

// ---------------------------------------------------------------- 开局 / 再来一局
function startGame(t) {
  const def = GAME_DEFS[t.game];
  if (def.auth && !core) throw httpError(503, '房间服务未就绪');
  clearTimers(t);
  clearTurnTimer(t);
  resetReleaseTimers(t);
  t.autoSeats = new Map();
  t.lastActorSeat = null;
  t.pendingUndo = null;
  t.started = true;
  t.startedAt = Math.max(Date.now(), t.startedAt + 1);
  t.views = null;
  t.state = null;
  t.rng = null;
  t.hostState = null;
  t.publishSeq = 0;
  t.recentIntents = [];
  if (!def.auth) return;
  if (t.game === 'gomoku') {
    // 执黑先行：首手固定为黑方座位（与谁坐无关，坐到黑方座位即先手）
    t.state = core.createGomoku(t.rules.renju !== false);
    t.state.turn = 'black';
  } else if (t.game === 'reversi') {
    // 执黑先行：首手固定为黑方座位
    t.state = core.createReversi();
    t.state.turn = 'black';
  } else if (t.game === 'fly') {
    const cfg = def.seats
      .filter((s) => t.seats[s])
      .map((s) => (t.seats[s].kind === 'human' ? { color: s, kind: 'human' } : { color: s, kind: 'ai', difficulty: t.seats[s].difficulty }));
    const firstHuman = cfg.find((x) => x.kind === 'human')?.color;
    t.state = core.createGame(
      cfg,
      t.rules,
      firstHuman,
    );
    t.rng = core.mulberry32((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  }
}

// ---------------------------------------------------------------- 入座 / 观战
async function handleSit(req, res, game, id) {
  const def = GAME_DEFS[game];
  if (!def) return sendJson(res, 404, { error: '没有这个游戏' });
  const body = await readJson(req);
  let t = tables.get(tableKey(game, id));
  // 同一会话重连：直接复用 token（主会话或手机手柄）
  if (body.token && resolveSession(t, String(body.token))) {
    const token = String(body.token);
    return sendJson(res, 200, { token, room: publicTable(t, token) });
  }
  if (t && t.password && String(body.password ?? '').trim() !== t.password) {
    return sendJson(res, 403, { error: '这张桌子设置了密码', needPassword: true });
  }
  if (t?.releaseAt) return sendJson(res, 409, { error: '本局已结束，请等桌子释放后再入座' });
  // 邀请链接允许满桌或已开局时直接观战，保留普通坐下请求的冲突提示。
  const autoWatch = body.autoWatch === true && t && (t.started || occupiedCount(t) >= seatsOf(t).length);
  const mode = body.mode === 'watch' || autoWatch ? 'watch' : 'sit';
  if (mode === 'sit' && t?.started) {
    return sendJson(res, 409, { error: '这桌已经开局了，可以观战', started: true });
  }
  const seatsNow = t ? seatsOf(t) : def.seats;
  let pendingSeat = null;
  if (mode === 'sit') {
    const want = body.seat;
    if (want != null && !seatsNow.includes(want)) return sendJson(res, 400, { error: '座位不对' });
    const free = want != null ? (t?.seats[want] ? null : want) : seatsNow.find((s) => !t?.seats[s]);
    if (!free) return sendJson(res, 409, { error: '这桌已经坐满了，可以观战', full: true });
    pendingSeat = want != null ? want : free;
  }
  if (!t) t = getTable(game, id);
  let seat = null;
  if (mode === 'sit') {
    const want = body.seat;
    seat = want != null ? want : seatsOf(t).find((s) => !t.seats[s]) || pendingSeat;
  }
  const token = newToken();
  const name = cleanName(body.name, t.members.size + 1);
  t.members.set(token, { name, joinedAt: Date.now(), seat });
  if (seat) {
    t.seats[seat] = { kind: 'human', token, name };
    if (!t.hostToken || !t.members.has(t.hostToken)) t.hostToken = token;
  }
  if (!t.createdAt) t.createdAt = Date.now();
  // 入座后若页面在建立 SSE 前关闭，也要回收这次入座。
  scheduleDisconnectTimer(t, token, true);
  sendJson(res, 200, { token, room: publicTable(t, token) });
  broadcast(t);
}

/** 主会话与它所有手柄都不在线时，才启动宽限释放 / 对局掉线接管计时 */
function scheduleDisconnectTimer(t, parentToken, initial = false) {
  if (!t.disconnects) t.disconnects = new Map();
  if (t.disconnects.has(parentToken)) return;
  const member = t.members.get(parentToken);
  if (!member) return;
  const seat = member.seat;
  const cur = seat ? t.seats[seat] : null;
  const ownsSeat = !!(seat && cur?.kind === 'human' && cur.token === parentToken);
  const graceMs = initial ? ABANDONED_TABLE_MS :
    t.started && ownsSeat ? OFFLINE_TAKEOVER_MS : DISCONNECT_GRACE_MS;
  const timer = setTimeout(() => {
    t.disconnects.delete(parentToken);
    if (tables.get(t.key) !== t || !t.members.has(parentToken)) return;
    if (isParentOnline(t, parentToken)) return;
    const mm = t.members.get(parentToken);
    const ss = mm?.seat;
    const cc = ss ? t.seats[ss] : null;
    if (t.started && ss && cc?.kind === 'human' && cc.token === parentToken) {
      // 对局中掉线：超过接管时间后由电脑代打，座位保留；玩家重新连上（主设备或手柄）即交还控制权
      if (!t.autoSeats) t.autoSeats = new Map();
      if (t.autoSeats.get(ss)?.reason !== 'offline') {
        t.autoSeats.set(ss, { reason: 'offline', since: Date.now() });
        if (GAME_DEFS[t.game].auth && authActorSeat(t) === ss) scheduleAi(t);
        broadcast(t, [{ type: 'auto', seat: ss, reason: 'offline' }]);
      }
      return;
    }
    releaseMember(t, parentToken);
  }, graceMs);
  timer.unref?.();
  t.disconnects.set(parentToken, timer);
}

/** 释放一个会话：座位/房主移交、关桌或广播（主动离开与断线超时共用） */
function releaseMember(t, token) {
  const def = GAME_DEFS[t.game];
  const member = t.members.get(token);
  const seat = member?.seat;
  if (seat) {
    const cur = t.seats[seat];
    if (cur?.kind === 'human' && cur.token === token) {
      if (t.game === 'fly' && t.state?.standings.includes(seat)) {
        t.state.players.find(p => p.color === seat).rankedName = member.name;
      }
      // 对局中离开：座位交给电脑，游戏继续（relay 的房主离开则整桌关闭）
      t.seats[seat] = t.started ? { kind: 'ai', difficulty: 'medium' } : null;
    }
    t.autoSeats?.delete?.(seat);
    t.pendingUndo = null;
  }
  clearControlArtifacts(t, token);
  t.members.delete(token);
  const oldRes = t.clients.get(token);
  if (oldRes) {
    try {
      oldRes.end();
    } catch {
      /* ignore */
    }
    t.clients.delete(token);
  }
  const oldTimer = t.disconnects?.get(token);
  if (oldTimer) {
    clearTimeout(oldTimer);
    t.disconnects.delete(token);
  }
  if (token === t.hostToken) {
    if (t.releaseAt || (t.started && !def.auth)) {
      closeTable(t, '房主离开了，本局结束');
      return;
    }
    const next =
      [...t.members.entries()].find(([, m]) => m.seat) ??
      [...t.members.entries()][0] ??
      null;
    if (!next) {
      closeTable(t);
      return;
    }
    t.hostToken = next[0];
  }
  if (t.members.size === 0) {
    closeTable(t);
    return;
  }
  if (t.started && def.auth && seat && authActorSeat(t) === seat) scheduleAi(t);
  broadcast(t);
}

// ---------------------------------------------------------------- 悔棋 / 认输（五子棋、黑白棋、飞行棋等 auth 游戏）
function undoOtherSeat(seat) {
  return seat === 'black' ? 'white' : 'black';
}

/** 回退到 requester 自己上一手之前（连同对手其后的应手一并撤回），返回是否成功 */
function applyBoardGameUndo(t, seat) {
  const st = t.state;
  const moves = st?.moves || [];
  let keep = -1;
  for (let i = moves.length - 1; i >= 0; i--) {
    if (moves[i].color === seat) {
      keep = i;
      break;
    }
  }
  if (keep < 0) throw httpError(400, '你还没有走过棋，不能悔棋');
  let next;
  if (t.game === 'gomoku') {
    next = core.createGomoku(t.rules.renju !== false);
    for (let i = 0; i < keep; i++) next = core.gomokuPlace(next, moves[i].r, moves[i].c);
  } else {
    next = core.createReversi();
    for (let i = 0; i < keep; i++) next = core.reversiPlace(next, moves[i].r, moves[i].c);
  }
  t.state = next;
  t.pendingUndo = null;
  scheduleAi(t);
  return broadcast(t, [{ type: 'undo', seat }]);
}

// ---------------------------------------------------------------- 房间动作
function handleAction(t, body) {
  const def = GAME_DEFS[t.game];
  const token = String(body.token || '');
  const sess = resolveSession(t, token);
  if (!sess) throw httpError(401, '会话已失效，请重新入座');
  const member = sess.member;
  const isController = !!sess.controller;
  const parentToken = sess.parentToken;
  const action = String(body.action || '');
  const isHost = token === t.hostToken;
  const inLobby = !t.started;
  if (body.startedAt != null && body.startedAt !== t.startedAt) {
    throw httpError(409, '对局已更新，请在当前对局操作');
  }
  const seatKeys = seatsOf(t);
  const needHost = () => {
    if (!isHost) throw httpError(403, '只有房主可以这样操作');
  };
  const needPrimary = () => {
    if (isController) throw httpError(403, '手机手柄不能执行这个操作，请在电脑上操作');
  };

  if (action === 'control-kick') {
    const id = String(body.id || '');
    let targetTok = null;
    for (const [ctok, c] of t.controllers || []) {
      if (c.id === id) {
        targetTok = ctok;
        break;
      }
    }
    if (!targetTok) throw httpError(404, '这台手柄已经断开了');
    const ctrl = t.controllers.get(targetTok);
    if (ctrl.parentToken !== parentToken && !isHost) throw httpError(403, '只能断开自己座位的手柄');
    removeController(t, targetTok, '座位主人断开了手柄');
    broadcast(t, [{ type: 'control', action: 'kick', id }]);
    return;
  }
  if (action === 'sit-seat') {
    needPrimary();
    if (!inLobby) throw httpError(409, '对局已开始，不能再换座位');
    const seat = body.seat;
    if (!seatKeys.includes(seat)) throw httpError(400, '座位不对');
    const cur = t.seats[seat];
    if (cur && !(cur.kind === 'human' && cur.token === token)) throw httpError(409, '这个位置已经有人了');
    if (member.seat && member.seat !== seat) {
      const old = t.seats[member.seat];
      if (old?.kind === 'human' && old.token === token) t.seats[member.seat] = null;
      clearControlArtifacts(t, token);
    }
    t.seats[seat] = { kind: 'human', token, name: member.name };
    member.seat = seat;
    if (!t.hostToken || !t.members.has(t.hostToken)) t.hostToken = token;
    broadcast(t);
    return;
  }
  if (action === 'stand') {
    needPrimary();
    if (!inLobby) throw httpError(409, '对局已开始，不能起身');
    if (member.seat) {
      const cur = t.seats[member.seat];
      if (cur?.kind === 'human' && cur.token === token) t.seats[member.seat] = null;
      clearControlArtifacts(t, token);
      member.seat = null;
      broadcast(t);
    }
    return;
  }
  if (action === 'set-ai') {
    needHost();
    if (!inLobby) throw httpError(409, '对局已开始，不能修改座位');
    const seat = body.seat;
    if (!seatKeys.includes(seat)) throw httpError(400, '座位不对');
    const cur = t.seats[seat];
    if (cur?.kind === 'human') throw httpError(409, '该位置已有玩家');
    if (body.difficulty == null) {
      t.seats[seat] = null;
    } else {
      if (!AI_DIFFS.includes(body.difficulty)) throw httpError(400, '难度不对');
      t.seats[seat] = { kind: 'ai', difficulty: body.difficulty };
    }
    broadcast(t);
    return;
  }
  if (action === 'set-rules') {
    needHost();
    if (!inLobby) throw httpError(409, '对局已开始，不能修改规则');
    const rulesIn = body.rules ?? body;
    if (t.game === 'checkers' && rulesIn && rulesIn.players != null) {
      const n = Number(rulesIn.players);
      if (!CHECKERS_SEATS_BY_PLAYERS[n]) throw httpError(400, '跳棋人数只能是 2 / 3 / 6');
      const allowed = CHECKERS_SEATS_BY_PLAYERS[n];
      for (const s of CHECKERS_ALL_SEATS) {
        if (t.seats[s] && !allowed.includes(s)) {
          throw httpError(409, `请先把多出来的座位腾空或移除电脑，再改成 ${n} 人`);
        }
      }
    }
    applyRules(t, rulesIn);
    broadcast(t);
    return;
  }
  if (action === 'set-password') {
    needHost();
    t.password = cleanPassword(body.password);
    broadcast(t);
    return;
  }
  if (action === 'start') {
    needHost();
    if (t.started) throw httpError(409, '对局已经开始');
    const occupied = occupiedCount(t);
    if (occupied < def.min) throw httpError(400, `至少需要 ${def.min} 个座位（可以给空位添加电脑）`);
    if (def.allSeats && occupied < seatKeys.length) throw httpError(400, '所有座位都要坐满（空位可以添加电脑）');
    startGame(t);
    scheduleAi(t);
    return broadcast(t, [{ type: 'start' }]);
  }
  if (action === 'again') {
    needHost();
    if (!t.started) throw httpError(409, '对局还没有开始');
    const occupied = occupiedCount(t);
    if (occupied < def.min) throw httpError(400, '座位不足，无法再来一局');
    startGame(t);
    scheduleAi(t);
    return broadcast(t, [{ type: 'again' }]);
  }
  if (t.releaseAt && action === 'intent') throw httpError(409, '本局已经结束');
  if (action === 'publish') {
    needHost();
    if (!t.started) throw httpError(409, '对局还没有开始');
    if (def.auth) throw httpError(400, '该游戏由服务端判定，不需要上传状态');
    if (t.releaseAt) return; // 刷新重发或迟到快照不能重置终局或延长保留时间。
    // 只接受更新的整局快照，避免并发请求乱序回滚棋盘。
    const seq = body.publishSeq ?? t.publishSeq + 1;
    if (!Number.isSafeInteger(seq) || seq <= t.publishSeq) return;
    t.publishSeq = seq;
    t.views = body.views && typeof body.views === 'object' ? body.views : {};
    t.hostState = body.hostState ?? null;
    broadcast(t, [{ type: 'state' }]);
    return;
  }
  if (action === 'intent') {
    if (!t.started) throw httpError(409, '对局还没有开始');
    if (def.auth) throw httpError(400, '该游戏请直接发送走法');
    if (!member.seat) throw httpError(403, '只有入座的玩家才能操作');
    // 布阵交换位置等意图仅发给房主和发起端，其余玩家等房主发布各自的视图。
    const event = { type: 'intent', seat: member.seat, intent: body.intent };
    if (Buffer.byteLength(JSON.stringify(event)) > 4096) throw httpError(400, '操作内容太长');
    t.recentIntents.push({ event, owner: parentToken, seq: t.version + 1, expires: Date.now() + 15000 });
    if (t.recentIntents.length > 32) t.recentIntents.shift();
    broadcast(t, [event], token);
    return;
  }
  if (action === 'close') {
    needHost();
    closeTable(t, '房主关闭了桌子');
    return;
  }
  if (action === 'leave') {
    if (isController) {
      const ctrl = removeController(t, token, '已断开手机手柄');
      if (ctrl) broadcast(t, [{ type: 'control', action: 'leave', id: ctrl.id }]);
      else broadcast(t);
      return;
    }
    releaseMember(t, token);
    return;
  }

  // —— 悔棋（五子棋 / 黑白棋）：对电脑立即生效；对真人需对方同意 ——
  if (action === 'undo') {
    if (def.auth && t.game !== 'gomoku' && t.game !== 'reversi') throw httpError(400, '该游戏暂不支持悔棋');
    if (!def.auth) throw httpError(400, '该游戏暂不支持悔棋');
    if (!t.started || !t.state) throw httpError(409, '对局还没有开始');
    if (!member.seat) throw httpError(403, '只有入座的玩家才能悔棋');
    if (t.state.finished) throw httpError(409, '对局已经结束，不能悔棋');
    if (t.pendingUndo) {
      throw httpError(409, t.pendingUndo.seat === member.seat ? '已经发过悔棋请求，等待对方回应' : '对方正在请求悔棋，请先回应');
    }
    if (!t.state.moves?.some((m) => m.color === member.seat)) throw httpError(400, '你还没有走过棋，不能悔棋');
    const foe = undoOtherSeat(member.seat);
    const foeSeat = t.seats[foe];
    if (foeSeat && (foeSeat.kind === 'ai' || t.autoSeats?.has(foe))) {
      return applyBoardGameUndo(t, member.seat);
    }
    t.pendingUndo = { seat: member.seat, name: member.name, at: Date.now() };
    return broadcast(t, [{ type: 'undo-request', seat: member.seat }]);
  }
  if (action === 'undo-respond') {
    if (!def.auth || (t.game !== 'gomoku' && t.game !== 'reversi')) throw httpError(400, '未知操作');
    if (!t.pendingUndo) throw httpError(409, '没有待处理的悔棋请求');
    const reqSeat = t.pendingUndo.seat;
    if (!member.seat || member.seat === reqSeat) throw httpError(403, '只能由对方回应悔棋请求');
    if (body.accept === true) return applyBoardGameUndo(t, reqSeat);
    t.pendingUndo = null;
    return broadcast(t, [{ type: 'undo-declined', seat: reqSeat }]);
  }
  // —— 认输（所有由服务端判定的游戏；其它游戏由房主端在中继状态里处理） ——
  if (action === 'resign') {
    if (!def.auth) throw httpError(400, '该游戏请通过座位操作认输');
    if (!t.started || !t.state) throw httpError(409, '对局还没有开始');
    if (!member.seat) throw httpError(403, '只有入座的玩家才能认输');
    if (t.game === 'gomoku' || t.game === 'reversi') {
      if (t.state.finished) throw httpError(409, '对局已经结束');
      const seat = member.seat;
      if (seat !== 'black' && seat !== 'white') throw httpError(403, '座位无效');
      const winner = undoOtherSeat(seat);
      t.state = { ...t.state, finished: true, winner, resignedBy: seat };
      t.pendingUndo = null;
      clearTimers(t);
      clearTurnTimer(t);
      return broadcast(t, [{ type: 'resign', seat, winner }]);
    }
    if (t.game === 'fly') {
      if (t.state.phase === 'game-over') throw httpError(409, '对局已经结束');
      const seat = member.seat;
      const players = t.state.players || [];
      if (!players.some((pl) => pl.color === seat)) throw httpError(403, '座位无效');
      if (t.state.rules.ranking === 'all') {
        if (t.state.standings.includes(seat)) throw httpError(409, '已确定名次，不能再认输');
        const wasActor = authActorSeat(t) === seat;
        const res = core.resignRace(t.state, seat, t.rng);
        t.state = res.state;
        clearAutoSeat(t, seat);
        if (wasActor || t.state.phase === 'game-over') scheduleAi(t);
        return broadcast(t, res.events);
      }
      const scoreOf = (pl) =>
        pl.planes.reduce((a, q) => a + (q.status === 'finished' ? 100 : q.status === 'track' ? Math.max(1, q.pos) : 0), 0);
      const others = players.filter((pl) => pl.color !== seat).sort((a, b) => scoreOf(b) - scoreOf(a));
      const winner = others[0]?.color || null;
      t.state = { ...t.state, phase: 'game-over', winner, resignedBy: seat, resigned: [seat],
        standings: players.map((_, i) => i === 0 ? winner : null), legalMoves: [], sixStreak: 0 };
      clearTimers(t);
      clearTurnTimer(t);
      return broadcast(t, [{ type: 'resign', seat, winner }]);
    }
    throw httpError(400, '该游戏暂不支持认输');
  }

  // —— auth 游戏：走子 / 掷骰 ——
  if (action === 'roll') {
    if (!def.auth || t.game !== 'fly') throw httpError(400, '未知操作');
    if (!t.state) throw httpError(409, '对局还没有开始');
    const actor = t.state.players[t.state.turn];
    if (!actor || actor.kind !== 'human' || actor.color !== member.seat) throw httpError(403, '还没轮到你');
    if (t.state.phase !== 'await-roll') throw httpError(409, '现在不能掷骰子');
    clearAutoSeat(t, member.seat); // 本人操作即视为回到游戏中，收回电脑代打
    const res = core.rollDice(t.state, t.rng);
    t.state = res.state;
    scheduleAi(t);
    return broadcast(t, res.events);
  }
  if (action === 'move') {
    if (!def.auth) throw httpError(400, '未知操作');
    if (!t.state) throw httpError(409, '对局还没有开始');
    if (t.game === 'gomoku' || t.game === 'reversi') {
      if (t.state.finished) throw httpError(409, '对局已经结束');
      if (member.seat !== t.state.turn) throw httpError(403, '还没轮到你');
      if (body.moveCount != null && body.moveCount !== t.state.moves.length) throw httpError(409, '棋局已更新，请重新选择落点');
      const mv = body.move || {};
      const { r, c } = mv;
      if (!Number.isInteger(r) || !Number.isInteger(c)) throw httpError(400, '坐标必须是整数');
      let next;
      try {
        next = t.game === 'gomoku' ? core.gomokuPlace(t.state, r, c) : core.reversiPlace(t.state, r, c);
      } catch (err) {
        throw httpError(409, `非法的走法：${err.message}`);
      }
      clearAutoSeat(t, member.seat);
      t.pendingUndo = null;
      t.state = next;
      const last = t.state.moves[t.state.moves.length - 1];
      scheduleAi(t);
      return broadcast(t, [{ type: 'move', color: last.color, r, c }]);
    }
    if (t.game === 'fly') {
      const actor = t.state.players[t.state.turn];
      if (!actor || actor.kind !== 'human' || actor.color !== member.seat) throw httpError(403, '还没轮到你');
      if (t.state.phase !== 'await-move') throw httpError(409, '现在不能走子');
      if (body.rollCount != null && body.rollCount !== t.state.rollCount) throw httpError(409, '请按当前骰子点数重新选择');
      let res;
      try {
        res = core.applyMove(t.state, body.move, t.rng);
      } catch (err) {
        throw httpError(409, `非法的走法：${err.message}`);
      }
      clearAutoSeat(t, member.seat);
      t.state = res.state;
      scheduleAi(t);
      return broadcast(t, res.events);
    }
  }
  throw httpError(400, '未知操作');
}

// ---------------------------------------------------------------- HTTP API
async function handleApi(req, res, pathname, url) {
  const parts = pathname.split('/').filter(Boolean); // ['api', 'tables', game?, id?, tail?]
  if (parts[1] !== 'tables') return sendJson(res, 404, { error: '接口不存在' });
  try {
    // GET /api/tables           所有游戏活跃桌子
    // GET /api/tables?game=fly  某游戏固定 10 张桌子
    if (parts.length === 2 && req.method === 'GET') {
      const gameParam = url.searchParams.get('game');
      if (gameParam) {
        if (!GAME_KEYS.includes(gameParam)) return sendJson(res, 404, { error: '没有这个游戏' });
        return await sendTableList(req, res, {
          game: gameParam,
          capacity: GAME_DEFS[gameParam].seats.length,
          tables: listTables(gameParam),
        });
      }
      return await sendTableList(req, res, { tables: listActiveTables() });
    }
    const game = parts[2];
    if (!GAME_KEYS.includes(game)) return sendJson(res, 404, { error: '没有这个游戏' });
    // /api/tables/:game/:id/sit
    if (parts.length === 5 && parts[4] === 'sit' && req.method === 'POST') {
      const id = Number(parts[3]);
      if (!Number.isInteger(id) || id < 1 || id > TABLES_PER_GAME) return sendJson(res, 404, { error: '桌号不存在' });
      return await handleSit(req, res, game, id);
    }
    // 以下都需要 :id
    const id = Number(parts[3]);
    if (parts.length < 4 || !Number.isInteger(id) || id < 1 || id > TABLES_PER_GAME) {
      return sendJson(res, 404, { error: '接口不存在' });
    }
    const t = tables.get(tableKey(game, id));
    const tail = parts[4];
    if (!tail) return sendJson(res, 404, { error: '接口不存在' });
    // 手机手柄配对：已入座的玩家生成一次性配对码（供二维码扫码绑定到自己的座位）
    if (tail === 'control' && parts[5] === 'pair' && req.method === 'POST') {
      if (!t) return sendJson(res, 404, { error: '这张桌子还没人坐下' });
      const body = await readJson(req);
      const token = String(body.token || '');
      const sess = resolveSession(t, token);
      if (!sess) return sendJson(res, 401, { error: '会话已失效，请重新入座' });
      if (sess.controller) return sendJson(res, 403, { error: '请在电脑上生成手柄二维码' });
      const member = sess.member;
      if (!member.seat) return sendJson(res, 409, { error: '先在电脑上坐下，才能配对手机手柄' });
      const cur = t.seats[member.seat];
      if (cur?.kind !== 'human' || cur.token !== token) return sendJson(res, 409, { error: '这个座位已经不属于你了' });
      for (const [code, info] of [...(t.controlCodes || [])]) {
        if (info.parentToken === token) t.controlCodes.delete(code);
      }
      const code = newControlCode(t);
      const expiresAt = Date.now() + CONTROL_CODE_TTL_MS;
      t.controlCodes.set(code, { parentToken: token, seat: member.seat, expiresAt });
      return sendJson(res, 200, {
        code,
        game: t.game,
        table: t.id,
        seat: member.seat,
        expiresAt,
        ttlMs: CONTROL_CODE_TTL_MS,
        origin: PUBLIC_ORIGIN,
        path: `/${t.game}/?control=${code}&table=${t.id}`,
      });
    }
    // 手机手柄领取配对码：换取绑定到同一座位的控制器 token
    if (tail === 'control' && parts[5] === 'claim' && req.method === 'POST') {
      if (!t) return sendJson(res, 404, { error: '桌子不存在或已关闭' });
      const body = await readJson(req);
      const code = String(body.code || '').trim().toUpperCase();
      if (!code) return sendJson(res, 400, { error: '缺少配对码' });
      const info = t.controlCodes?.get(code);
      if (!info) return sendJson(res, 410, { error: '配对码无效或已经用过了，请在电脑上刷新二维码' });
      if (Date.now() > info.expiresAt) {
        t.controlCodes.delete(code);
        return sendJson(res, 410, { error: '配对码已过期（2 分钟内有效），请在电脑上刷新二维码' });
      }
      const parent = t.members.get(info.parentToken);
      const seat = parent?.seat;
      const cur = seat ? t.seats[seat] : null;
      if (!parent || seat !== info.seat || cur?.kind !== 'human' || cur.token !== info.parentToken) {
        t.controlCodes.delete(code);
        return sendJson(res, 410, { error: '座位主人已经离开了' });
      }
      t.controlCodes.delete(code);
      const ctrlToken = newToken();
      const id = `c${crypto.randomBytes(3).toString('hex')}`;
      t.controllers.set(ctrlToken, {
        id,
        parentToken: info.parentToken,
        name: cleanName(body.name || '手机手柄', 1),
        createdAt: Date.now(),
      });
      broadcast(t, [{ type: 'control', action: 'join', id, seat }]);
      return sendJson(res, 200, {
        token: ctrlToken,
        controllerId: id,
        seat,
        table: t.id,
        game: t.game,
        room: publicTable(t, ctrlToken),
      });
    }
    if (tail === 'action' && req.method === 'POST') {
      if (!t) return sendJson(res, 404, { error: '这张桌子还没人坐下' });
      const body = await readJson(req);
      const events = handleAction(t, body);
      // 中继方只需知道是否送达；房主确认后的视图另由 SSE 按各自座位推送。
      if (body.ackOnly === true && (body.action === 'publish' || body.action === 'intent')) {
        return sendJson(res, 200, { ok: true, seq: t.version });
      }
      const token = String(body.token || '');
      return sendJson(res, 200, { ok: true, seq: t.version, events, room: publicTable(t, token) });
    }
    if (tail === 'state' && req.method === 'GET') {
      const token = String(url.searchParams.get('token') || '');
      if (!t || !resolveSession(t, token)) return sendJson(res, 401, { error: '会话已失效' });
      if (url.searchParams.has('after')) {
        const after = Number(url.searchParams.get('after'));
        if (after === t.version) {
          res.writeHead(204, { 'Cache-Control': 'private, no-store' });
          return res.end();
        }
        return sendJson(res, 200, { seq: t.version, events: catchupEvents(t, token, after), room: publicTable(t, token) });
      }
      const room = publicTable(t, token);
      // 暗棋完整局面仅在房主主设备刷新时恢复，不混入任何座位视图、广播或手柄响应。
      if (room.isHost && !GAME_DEFS[game].auth) {
        room.publishSeq = t.publishSeq;
        if (t.hostState) room.hostState = t.hostState;
      }
      return sendJson(res, 200, { seq: t.version, events: [], room });
    }
    if (tail === 'events' && req.method === 'GET') {
      const token = String(url.searchParams.get('token') || '');
      if (!t || !resolveSession(t, token)) return sendJson(res, 401, { error: '会话已失效' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'private, no-cache, no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      res.write('retry: 1500\n\n');
      t.clients.set(token, res);
      updateReleaseTimers(t);
      const sess0 = resolveSession(t, token);
      const parentToken = sess0 ? sess0.parentToken : token;
      // 重连 / 刷新（主设备或手柄）：取消该座位待执行的断线计时
      const pendingTimer = t.disconnects?.get(parentToken);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        t.disconnects.delete(parentToken);
      }
      // 掉线后由电脑接管的玩家回来了：交还控制权（主设备或手柄连上都算本人回来）
      let handedBackSeat = null;
      const member = sess0?.member;
      if (t.started && member?.seat) {
        const seat = member.seat;
        const cur = t.seats[seat];
        if (cur?.kind === 'human' && cur.token === parentToken && t.autoSeats?.has(seat)) {
          clearAutoSeat(t, seat);
          handedBackSeat = seat;
        }
      }
      const send = () => {
        try {
          const after = Number(url.searchParams.get('after') ?? -1);
          res.write(`data: ${JSON.stringify({ seq: t.version, events: catchupEvents(t, token, after), room: publicTable(t, token) })}\n\n`);
        } catch {
          /* ignore */
        }
      };
      send();
      if (handedBackSeat) {
        if (GAME_DEFS[t.game].auth && authActorSeat(t) === handedBackSeat) scheduleAi(t);
        broadcast(t, [{ type: 'auto', seat: handedBackSeat, reason: null }]);
      }
      if (sess0?.controller) {
        broadcast(t, [{ type: 'control', action: 'presence', id: sess0.controller.id, connected: true }]);
      }
      const hb = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          /* ignore */
        }
      }, 20000);
      req.on('close', () => {
        clearInterval(hb);
        if (t.clients.get(token) !== res) return;
        t.clients.delete(token);
        if (tables.get(t.key) !== t) return;
        updateReleaseTimers(t);
        const s = resolveSession(t, token);
        if (!s) return; // 主会话已离开 / 手柄已被踢出
        if (s.controller) {
          broadcast(t, [{ type: 'control', action: 'presence', id: s.controller.id, connected: false }]);
        }
        if (!isParentOnline(t, s.parentToken)) scheduleDisconnectTimer(t, s.parentToken);
      });
      return;
    }
    return sendJson(res, 404, { error: '接口不存在' });
  } catch (err) {
    if (err.status) return sendJson(res, err.status, { error: err.message });
    console.error('[api]', err);
    return sendJson(res, 500, { error: '服务器内部错误' });
  }
}

// 定期清理长时间没人用的空桌
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const t of tables.values()) {
    for (const [code, info] of [...(t.controlCodes || [])]) {
      if (now > info.expiresAt) t.controlCodes.delete(code);
    }
    for (const [ctok, c] of [...(t.controllers || [])]) {
      if (!t.members.has(c.parentToken)) removeController(t, ctok, '座位主人已离开，手柄已断开');
    }
    if (t.members.size === 0 && t.clients.size === 0) {
      closeTable(t);
    }
  }
}, 10 * 60 * 1000);
cleanupTimer.unref?.();

// ---------------------------------------------------------------- 静态文件
// 同一资源的并发请求复用读盘和异步压缩任务。按文件版本失效，限制条目数及单文件大小。
const variants = new Map();
function staticBody(file, encoding) {
  const read = async () => {
    const body = await fsp.readFile(file.abs);
    return encoding ? compress(body, encoding, 6) : body;
  };
  if (file.stat.size > 256 * 1024) return read();
  const key = [file.abs, file.stat.mtimeMs, file.stat.ctimeMs, file.stat.size, encoding].join(':');
  if (variants.has(key)) return variants.get(key);
  if (variants.size >= 96) variants.delete(variants.keys().next().value);
  const pending = read().catch((err) => {
    if (variants.get(key) === pending) variants.delete(key);
    throw err;
  });
  variants.set(key, pending);
  return pending;
}

async function resolveFile(pathname) {
  const tryPaths = [pathname];
  if (pathname.endsWith('/')) tryPaths.push(path.join(pathname, 'index.html'));
  for (const p of tryPaths) {
    const abs = path.normalize(path.join(ROOT, p));
    if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) continue; // 防路径穿越
    try {
      const st = await fsp.stat(abs);
      if (st.isFile()) return { abs, stat: st };
      if (st.isDirectory()) {
        const idx = path.join(abs, 'index.html');
        try {
          const st2 = await fsp.stat(idx);
          if (st2.isFile()) return { abs: idx, stat: st2 };
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* 继续尝试下一个候选 */
    }
  }
  return null;
}

const GAME_DIRS = GAME_KEYS.map((g) => `/${g}`);

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
      res.writeHead(405, { Allow: 'GET, HEAD, POST' });
      return res.end('Method Not Allowed');
    }
    let url;
    let pathname;
    try {
      url = new URL(req.url, 'http://localhost');
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendText(res, 400, 'Bad Request');
    }
    if (pathname.includes('\0')) return sendText(res, 400, 'Bad Request');

    if (pathname === '/healthz') {
      return sendJson(res, 200, {
        ok: true,
        app: APP.name,
        version: APP.version,
        uptimeSec: Math.round(process.uptime()),
        tables: tables.size,
        rooms: tables.size,
        roomReady: !!core,
        games: GAME_KEYS,
      });
    }
    if (pathname.startsWith('/api/')) return handleApi(req, res, pathname, url);

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      return res.end('Method Not Allowed');
    }

    // 游戏目录统一带斜杠，保证页面里的相对资源路径（./assets 等）正确解析
    if (GAME_DIRS.includes(pathname)) {
      res.writeHead(301, { Location: pathname + '/' + url.search });
      return res.end();
    }

    let found = await resolveFile(pathname);
    // 飞行棋是单页应用：/fly/* 下没有扩展名的路径回落到 /fly/index.html
    if (!found && pathname.startsWith('/fly/') && !path.posix.extname(pathname)) {
      found = await resolveFile('/fly/index.html');
    }
    if (!found) return sendText(res, 404, 'Not Found');

    const ext = path.extname(found.abs).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    const etag = `W/"${found.stat.size.toString(16)}-${Math.round(found.stat.mtimeMs).toString(16)}"`;
    const cacheControl = found.abs.includes(`${path.sep}assets${path.sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

    const headers = {
      'Content-Type': mime,
      'Cache-Control': cacheControl,
      ETag: etag,
      'Last-Modified': found.stat.mtime.toUTCString(),
      'X-Content-Type-Options': 'nosniff',
    };

    const compressible = isCompressible(mime) && found.stat.size >= COMPRESS_MIN;
    if (compressible) headers['Vary'] = 'Accept-Encoding';
    const encoding = compressible ? chooseEncoding(req) : null;
    if (encoding) headers['Content-Encoding'] = encoding;

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }

    const body = await staticBody(found, encoding);
    headers['Content-Length'] = body.length;

    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
    else res.end();
  }
});

// 保留空闲 HTTP 连接跨过玩家思考时间，减少下一手重新建连。
server.keepAliveTimeout = 65000;
server.listen(PORT, HOST, () => {
  console.log(`[flygames] serving ${ROOT} at http://${HOST}:${PORT} (tables: ${core ? 'on' : 'off'})`);
});
