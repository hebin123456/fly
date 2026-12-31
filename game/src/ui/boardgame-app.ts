/**
 * 棋类（五子棋 / 黑白棋）页面：通用 10 桌大厅（table-lobby）→ 对局视图。
 * 规则判定在服务端（src/core 打包成 dist/server/core.mjs），前端只做渲染与交互提示。
 */
import './boardgames.css';
import './table-lobby.css';
import './board-depth.css';
import { mountBoardDepth } from './board-depth';
import {
  GOMOKU_SIZE,
  REVERSI_SIZE,
  createGomoku,
  createReversi,
  forbiddenName,
  gomokuForbiddenAt,
  gomokuForbiddenPoints,
  gomokuInBounds,
  gomokuPlace,
  reversiCounts,
  reversiLegalMoves,
  reversiPlace,
} from '../core';
import type { GomokuState, ReversiState } from '../core';
import { mountTableLobby } from './table-lobby';
import type { RuleDef, SeatDef, TableLobby, TableRoom } from './table-lobby';

type GameKind = 'gomoku' | 'reversi';
type SeatKey = 'black' | 'white';

const DIFF_NAME: Record<string, string> = { easy: '低级', medium: '中级', hard: '高级' };

const esc = (s: unknown): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function colorName(c: string): string {
  return c === 'black' ? '黑' : c === 'white' ? '白' : c;
}

/** 根据页面路径判断当前是哪种棋（/gomoku/ 或 /reversi/） */
export function detectKind(): GameKind {
  return location.pathname.includes('reversi') ? 'reversi' : 'gomoku';
}

interface GameMeta {
  kind: GameKind;
  title: string;
  subtitle: string;
  accent: string;
  rules: RuleDef[];
  rulesNote: string;
  rulesHtml: string;
}

const META: Record<GameKind, GameMeta> = {
  gomoku: {
    kind: 'gomoku',
    title: '五子棋 · 禁手对弈',
    subtitle: '15 路棋盘，黑先白后，先连成五子者胜；黑方受禁手限制（三三、四四、长连）。',
    accent: '#b9762a',
    rules: [
      {
        key: 'renju',
        label: '禁手规则（仅限制黑方）',
        desc: '开启后黑方不能下禁手点（三三 / 四四 / 长连），棋盘上红叉处不能落子；黑棋恰好成五直接获胜，白棋无禁手。',
        type: 'toggle',
      },
    ],
    rulesNote: '执黑先行：坐到「黑方」座位即先手；与电脑对战时把黑方座位留给电脑，电脑就会先下。修改规则后自动同步给同桌所有人。',
    rulesHtml: `<b>规则</b>：黑先白后轮流在交叉点落子；横、竖、斜任意方向先连成 5 子者胜，棋盘下满为和棋。
      <br /><b>禁手（仅限制黑方）</b>：一手同时形成两个活三（<b>三三</b>）、两个四（<b>四四</b>）或连成 6 子及以上（<b>长连</b>）均为禁手，不能落子；黑棋恰好成五直接获胜（五连优先），白棋无禁手。`,
  },
  reversi: {
    kind: 'reversi',
    title: '黑白棋 · 翻转棋',
    subtitle: '8×8 翻转棋，黑先；每次落子必须夹住至少一串对方棋子并将其翻面，终局子多者胜。',
    accent: '#1f8a62',
    rules: [],
    rulesNote: '执黑先行：坐到「黑方」座位即先手；与电脑对战时把黑方座位留给电脑，电脑就会先下。修改规则后自动同步给同桌所有人。',
    rulesHtml: `<b>规则</b>：开局中央交叉摆 2 黑 2 白，黑先。每次落子必须至少夹住一条线（横、竖、斜）上连续的一串对方棋子，被夹住的棋子立刻翻成己方颜色。
      <br /><b>轮流</b>：一方无处可下自动跳过由对方继续；双方都无处可下时对局结束，棋盘上棋子多者胜；相同为平局。`,
  },
};

// ---------------------------------------------------------------- 页面状态
let kind: GameKind = detectKind();
let meta: GameMeta = META[kind];
let lobbyRootEl!: HTMLElement;
let gameRootEl!: HTMLElement;
let lobby: TableLobby;
let currentRoom: TableRoom | null = null;
let moveMsg = '';
let enteredStartedAt = 0;
const SEATS: SeatDef[] = [
  { key: 'black', label: '黑方', color: '#1f2937' },
  { key: 'white', label: '白方', color: '#cbd5e1' },
];

const canvas = document.createElement('canvas');
canvas.className = 'bg-canvas';
const ctx = canvas.getContext('2d')!;
// 绘制目标上下文：主棋盘绘制指向 ctx；复盘弹窗临时指向复盘画布，绘制函数内部统一用 paintCtx
let paintCtx: CanvasRenderingContext2D = ctx;
let replayMode = false;
// 黑白棋翻转动效：记录最近一手被翻棋子的「旧颜色」，在翻转途中切换可见面
const FLIP_MS = 340;
let flipAnim: { key: string; start: number; cells: Map<string, number> } | null = null;
let flipRaf = 0;
let flipKey = '';
let flipCount = 0;
let lastFlipMoveCount = -1;
let pendingMove: { room: TableRoom; r: number; c: number; controller: AbortController } | null = null;

function clearPendingMove(): void {
  pendingMove?.controller.abort();
  pendingMove = null;
  canvas.removeAttribute('aria-busy');
}
const forbiddenCache = new WeakMap<number[][], [number, number][]>();
let hoverCell: [number, number] | null = null;
let resizeObs: ResizeObserver | null = null;

function setMoveMsg(text: string): void {
  moveMsg = text;
  const el = document.getElementById('move-msg');
  if (el) {
    el.textContent = text;
    el.classList.toggle('hidden', !text);
  }
}

// ---------------------------------------------------------------- 自动录制（仅浏览器会话）与复盘
interface BgRecord {
  kind: GameKind;
  table: number;
  startedAt: number;
  renju?: boolean;
  moves: { r: number; c: number; color: string }[];
  winner: string | null;
  resignedBy?: string | null;
  finished: boolean;
  savedAt: number;
  seats: Record<string, { name?: string; kind?: string } | null>;
}
let bgRecord: BgRecord | null = null;
let replayOverlay: HTMLDivElement | null = null;
const replayState = {
  open: false,
  index: 0,
  frames: [] as (GomokuState | ReversiState)[],
  record: null as BgRecord | null,
};

function recordKey(): string {
  return `bg_record_${kind}_v1`;
}

function recordFromRoom(room: TableRoom): BgRecord | null {
  const g = room.state;
  if (!room.started || !g) return null;
  const seats: BgRecord['seats'] = {};
  for (const [k, st] of Object.entries(room.seats ?? {})) {
    seats[k] = st ? { name: st.name, kind: st.kind } : null;
  }
  return {
    kind,
    table: room.table,
    startedAt: room.startedAt,
    renju: kind === 'gomoku' ? g.renju !== false : undefined,
    moves: (g.moves ?? []).map((m: { r: number; c: number; color: string }) => ({ r: m.r, c: m.c, color: m.color })),
    winner: g.winner ?? null,
    resignedBy: g.resignedBy ?? null,
    finished: !!g.finished || !!g.winner,
    savedAt: Date.now(),
    seats,
  };
}

function saveRecord(room: TableRoom): void {
  const rec = recordFromRoom(room);
  if (!rec) return;
  bgRecord = rec;
  try {
    sessionStorage.setItem(recordKey(), JSON.stringify(rec));
  } catch {
    /* ignore quota / privacy mode */
  }
}

function loadRecord(): BgRecord | null {
  try {
    const raw = sessionStorage.getItem(recordKey());
    if (!raw) return null;
    const rec = JSON.parse(raw) as BgRecord;
    if (!rec || rec.kind !== kind || !Array.isArray(rec.moves)) return null;
    return rec;
  } catch {
    return null;
  }
}

function buildReplayFrames(rec: BgRecord): (GomokuState | ReversiState)[] {
  const frames: (GomokuState | ReversiState)[] = [];
  if (kind === 'gomoku') {
    let st = createGomoku(rec.renju !== false);
    frames.push(st);
    for (const mv of rec.moves) {
      st = gomokuPlace(st, mv.r, mv.c);
      frames.push(st);
    }
  } else {
    let st = createReversi();
    frames.push(st);
    for (const mv of rec.moves) {
      st = reversiPlace(st, mv.r, mv.c);
      frames.push(st);
    }
  }
  return frames;
}

function recordResultText(rec: BgRecord): string {
  const w = rec.winner;
  if (!w) return '对局结束';
  if (w === 'draw') return '和棋';
  if (rec.resignedBy) return `${colorName(w)}方获胜（${colorName(rec.resignedBy)}方认输）`;
  return `${colorName(w)}方获胜`;
}

function ensureReplayOverlay(): HTMLDivElement {
  if (replayOverlay) return replayOverlay;
  const el = document.createElement('div');
  el.className = 'bg-replay-mask hidden';
  el.id = 'bg-replay-pop';
  el.innerHTML = `
    <div class="bg-replay-card" role="dialog" aria-label="复盘">
      <div class="bg-replay-head">
        <b id="bg-replay-title">复盘</b>
        <button type="button" class="bg-btn ghost small" id="bg-replay-close">关闭</button>
      </div>
      <div class="bg-replay-stage"><canvas id="bg-replay-canvas" class="bg-canvas"></canvas></div>
      <div class="bg-replay-controls">
        <button type="button" class="bg-btn ghost small" id="bg-replay-first">⏮ 开局</button>
        <button type="button" class="bg-btn ghost small" id="bg-replay-prev">◀ 上一步</button>
        <input type="range" id="bg-replay-slider" min="0" max="1" step="1" value="0" aria-label="复盘进度" />
        <button type="button" class="bg-btn ghost small" id="bg-replay-next">下一步 ▶</button>
        <button type="button" class="bg-btn ghost small" id="bg-replay-last">末手 ⏭</button>
      </div>
      <p class="bg-replay-info" id="bg-replay-info"></p>
    </div>`;
  document.body.appendChild(el);
  el.addEventListener('click', (ev) => {
    if (ev.target === el) closeReplay();
  });
  el.querySelector('#bg-replay-close')?.addEventListener('click', () => closeReplay());
  el.querySelector('#bg-replay-first')?.addEventListener('click', () => showReplayFrame(0));
  el.querySelector('#bg-replay-prev')?.addEventListener('click', () => showReplayFrame(replayState.index - 1));
  el.querySelector('#bg-replay-next')?.addEventListener('click', () => showReplayFrame(replayState.index + 1));
  el.querySelector('#bg-replay-last')?.addEventListener('click', () => showReplayFrame(replayState.frames.length - 1));
  el.querySelector('#bg-replay-slider')?.addEventListener('input', (ev) => {
    showReplayFrame(Number((ev.target as HTMLInputElement).value));
  });
  replayOverlay = el;
  return el;
}

function showReplayFrame(index: number): void {
  const frames = replayState.frames;
  if (!frames.length) return;
  const i = Math.max(0, Math.min(frames.length - 1, index));
  replayState.index = i;
  const overlay = ensureReplayOverlay();
  const canvasEl = overlay.querySelector('#bg-replay-canvas') as HTMLCanvasElement | null;
  const stage = canvasEl?.parentElement;
  if (!canvasEl || !stage) return;
  const side = Math.max(240, Math.floor(stage.clientWidth || 460));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(side * dpr);
  if (canvasEl.width !== w || canvasEl.height !== w) {
    canvasEl.width = w;
    canvasEl.height = w;
    canvasEl.style.width = `${side}px`;
    canvasEl.style.height = `${side}px`;
  }
  const rctx = canvasEl.getContext('2d');
  if (!rctx) return;
  rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  rctx.clearRect(0, 0, side, side);
  const frame = frames[i];
  const pseudoRoom = { ...(currentRoom as TableRoom), mySeat: null, state: frame };
  paintCtx = rctx;
  replayMode = true;
  if (kind === 'gomoku') drawGomoku(side, pseudoRoom, frame as GomokuState);
  else drawReversi(side, pseudoRoom, frame as ReversiState);
  paintCtx = ctx;
  replayMode = false;
  const title = overlay.querySelector('#bg-replay-title');
  if (title) title.textContent = `复盘 · 第 ${i} / ${frames.length - 1} 手`;
  const slider = overlay.querySelector('#bg-replay-slider') as HTMLInputElement | null;
  if (slider) {
    slider.max = String(frames.length - 1);
    slider.value = String(i);
  }
  const info = overlay.querySelector('#bg-replay-info');
  if (info && replayState.record) {
    info.textContent = `${recordResultText(replayState.record)}${i === frames.length - 1 ? '（终局）' : ''}`;
  }
}

function openReplay(): void {
  const rec = bgRecord ?? loadRecord() ?? (currentRoom ? recordFromRoom(currentRoom) : null);
  if (!rec || !rec.moves.length) {
    setMoveMsg('暂无可复盘的棋局');
    return;
  }
  let frames: (GomokuState | ReversiState)[];
  try {
    frames = buildReplayFrames(rec);
  } catch {
    setMoveMsg('复盘数据异常，无法回放');
    return;
  }
  replayState.record = rec;
  replayState.frames = frames;
  replayState.open = true;
  const overlay = ensureReplayOverlay();
  overlay.classList.remove('hidden');
  showReplayFrame(0);
}

function closeReplay(): void {
  replayState.open = false;
  replayOverlay?.classList.add('hidden');
}

function maybeStartFlipAnim(room: TableRoom): void {
  if (kind !== 'reversi' || replayMode) return;
  const g = room.state as ReversiState | undefined;
  const moves = g?.moves ?? [];
  // 悔棋不能重播上一手，也要允许撤回后在原位再次翻转。
  if (!g || !moves.length || moves.length < lastFlipMoveCount) {
    if (flipRaf) cancelAnimationFrame(flipRaf);
    flipRaf = 0;
    flipAnim = null;
    const previous = moves[moves.length - 1];
    flipKey = previous ? `${room.startedAt}:${moves.length}:${previous.r},${previous.c}:${previous.color}` : '';
    lastFlipMoveCount = moves.length;
    return;
  }
  lastFlipMoveCount = moves.length;
  const last = moves[moves.length - 1];
  const key = `${room.startedAt}:${moves.length}:${last.r},${last.c}:${last.color}`;
  if (key === flipKey) return;
  flipKey = key;
  if (!last.flips || !last.flips.length) return;
  const cells = new Map<string, number>();
  for (const [r, c] of last.flips) {
    const cur = g.board?.[r]?.[c] ?? 0;
    if (cur) cells.set(`${r},${c}`, cur === 1 ? 2 : 1);
  }
  if (!cells.size) return;
  flipAnim = { key, start: performance.now(), cells };
  flipCount += 1;
  if (flipRaf) cancelAnimationFrame(flipRaf);
  const tick = (): void => {
    if (!flipAnim) {
      flipRaf = 0;
      return;
    }
    if ((performance.now() - flipAnim.start) / FLIP_MS >= 1) {
      flipAnim = null;
      flipRaf = 0;
      redraw();
      return;
    }
    redraw();
    flipRaf = requestAnimationFrame(tick);
  };
  flipRaf = requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- 画布绘制
function fitCanvas(): { side: number; pad: number; cell: number } {
  const box = canvas.parentElement;
  const side = Math.max(200, Math.floor(box?.clientWidth || 480));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(side * dpr);
  if (canvas.width !== w || canvas.height !== w) {
    canvas.width = w;
    canvas.height = w;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { side, pad: 0, cell: 0 };
}

function redraw(): void {
  const room = currentRoom;
  if (!room || !room.state) return;
  const { side } = fitCanvas();
  ctx.clearRect(0, 0, side, side);
  paintCtx = ctx;
  replayMode = false;
  if (kind === 'gomoku') drawGomoku(side, room, room.state as GomokuState);
  else drawReversi(side, room, room.state as ReversiState);

  // 只在主棋盘上预览已校验的落点，等待服务器确认后再翻子、计分或写入复盘。
  if (pendingMove) {
    const gomoku = kind === 'gomoku';
    const { pad, cell } = gomoku ? gomokuGeom(side) : reversiGeom(side);
    const pos = (i: number) => pad + (i + (gomoku ? 0 : .5)) * cell;
    const x = pos(pendingMove.c), y = pos(pendingMove.r);
    drawStone(x, y, room.mySeat === 'black' ? 1 : 2, cell * .4, .8);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, cell * .43, 0, 2 * Math.PI);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.restore();
  }
}

function hasDepth(): boolean {
  return !replayMode && !!canvas.parentElement?.classList.contains('board-depth');
}

function drawStone(x: number, y: number, color: number, radius: number, alpha = 1): void {
  const ctx = paintCtx;
  ctx.save();
  ctx.globalAlpha = alpha;
  const depth = hasDepth();
  ctx.beginPath();
  ctx.arc(x + radius * 0.12, y + radius * 0.18, radius, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(40, 26, 8, 0.24)';
  ctx.fill();
  if (depth) {
    ctx.beginPath();
    ctx.arc(x, y + radius * .05, radius, 0, Math.PI * 2);
    ctx.fillStyle = color === 1 ? '#080e16' : '#8f98a4';
    ctx.fill();
    ctx.translate(0, -radius * .11);
  }
  const g = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius * 1.05);
  if (color === 1) {
    g.addColorStop(0, '#6b7480');
    g.addColorStop(0.55, '#232b35');
    g.addColorStop(1, '#0b1016');
  } else {
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.6, '#f2f5f8');
    g.addColorStop(1, '#c9d1d9');
  }
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  if (color === 2) {
    ctx.strokeStyle = 'rgba(120, 130, 140, 0.45)';
    ctx.lineWidth = Math.max(1, radius * 0.06);
    ctx.stroke();
  }
  if (depth) {
    ctx.beginPath();
    ctx.ellipse(x - radius * .32, y - radius * .48, radius * .3, radius * .12, -.45, 0, Math.PI * 2);
    ctx.fillStyle = color === 1 ? '#ffffff42' : '#fff';
    ctx.fill();
  }
  ctx.restore();
}

function gomokuGeom(side: number): { pad: number; cell: number } {
  const pad = side * 0.056;
  return { pad, cell: (side - pad * 2) / (GOMOKU_SIZE - 1) };
}

function drawGomoku(side: number, room: TableRoom, g: GomokuState): void {
  const ctx = paintCtx;
  const { pad, cell } = gomokuGeom(side);
  const xy = (r: number, c: number): [number, number] => [pad + c * cell, pad + r * cell];
  const size = GOMOKU_SIZE;

  // 木纹底
  const wood = ctx.createLinearGradient(0, 0, side, side);
  wood.addColorStop(0, '#f3dcb0');
  wood.addColorStop(0.5, '#eccb95');
  wood.addColorStop(1, '#e3bd82');
  ctx.fillStyle = wood;
  ctx.fillRect(0, 0, side, side);
  ctx.save();
  ctx.globalAlpha = 0.06;
  ctx.strokeStyle = '#8a5a20';
  ctx.lineWidth = 1;
  for (let i = 0; i < 24; i++) {
    const y = (i / 24) * side + ((i * 37) % 9);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(side * 0.3, y + 5, side * 0.65, y - 5, side, y + 2);
    ctx.stroke();
  }
  ctx.restore();

  // 网格
  ctx.strokeStyle = 'rgba(74, 48, 16, 0.72)';
  ctx.lineWidth = Math.max(1, side / 620);
  for (let i = 0; i < size; i++) {
    const [x0, y0] = xy(i, 0);
    const [x1, y1] = xy(i, size - 1);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    const [a0, b0] = xy(0, i);
    const [a1, b1] = xy(size - 1, i);
    ctx.beginPath();
    ctx.moveTo(a0, b0);
    ctx.lineTo(a1, b1);
    ctx.stroke();
  }
  // 星位
  ctx.fillStyle = 'rgba(74, 48, 16, 0.85)';
  for (const [r, c] of [
    [3, 3],
    [3, 11],
    [11, 3],
    [11, 11],
    [7, 7],
  ]) {
    const [x, y] = xy(r, c);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(2, cell * 0.1), 0, Math.PI * 2);
    ctx.fill();
  }

  // 禁手点（黑方回合且开启禁手时）：红叉
  const myTurn = isMyTurn(room);
  if (!replayMode && g.renju && g.turn === 'black' && !g.finished) {
    // 同一帧棋局中悬停预览会频繁重绘，不必反复计算全盘禁手。
    let marks = forbiddenCache.get(g.board);
    if (!marks) {
      marks = gomokuForbiddenPoints(g.board, true);
      forbiddenCache.set(g.board, marks);
    }
    ctx.save();
    ctx.strokeStyle = 'rgba(220, 38, 38, 0.82)';
    ctx.lineWidth = Math.max(2, cell * 0.1);
    ctx.lineCap = 'round';
    const arm = cell * 0.24;
    for (const [r, c] of marks) {
      if (g.board[r][c] !== 0) continue;
      const [x, y] = xy(r, c);
      ctx.beginPath();
      ctx.moveTo(x - arm, y - arm);
      ctx.lineTo(x + arm, y + arm);
      ctx.moveTo(x + arm, y - arm);
      ctx.lineTo(x - arm, y + arm);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 棋子
  const radius = cell * 0.44;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const v = g.board[r][c];
      if (!v) continue;
      const [x, y] = xy(r, c);
      drawStone(x, y, v, radius, 1);
    }
  }

  // 悬停预览
  if (hoverCell && myTurn && !g.finished) {
    const [hr, hc] = hoverCell;
    if (gomokuInBounds(hr, hc, size) && g.board[hr][hc] === 0) {
      const forbidden = room.mySeat === 'black' && g.renju && gomokuForbiddenAt(g.board, hr, hc) !== null;
      if (!forbidden) {
        const [x, y] = xy(hr, hc);
        drawStone(x, y, g.turn === 'black' ? 1 : 2, radius, 0.36);
      }
    }
  }

  // 最后一手标记
  if (g.lastMove) {
    const [x, y] = xy(g.lastMove[0], g.lastMove[1]);
    const v = g.board[g.lastMove[0]][g.lastMove[1]];
    ctx.beginPath();
    ctx.fillStyle = v === 1 ? '#ffd166' : '#b9762a';
    ctx.arc(x, y, Math.max(2, cell * 0.11), 0, Math.PI * 2);
    ctx.fill();
  }

  // 胜利连线
  if (g.winLine && g.winLine.length >= 2) {
    const first = g.winLine[0];
    const last = g.winLine[g.winLine.length - 1];
    const [x1, y1] = xy(first[0], first[1]);
    const [x2, y2] = xy(last[0], last[1]);
    ctx.save();
    ctx.strokeStyle = 'rgba(220, 38, 38, 0.85)';
    ctx.lineWidth = Math.max(3, cell * 0.12);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }
}

function reversiGeom(side: number): { pad: number; cell: number } {
  const pad = side * 0.035;
  return { pad, cell: (side - pad * 2) / REVERSI_SIZE };
}

// 绕水平轴翻转一个有厚度的圆柱。先画侧壁，再按法向选择朝向玩家的黑面或白面。
// 画布会随棋盘再倾斜 24°，因此这里把投影后的高度换回画布坐标。
function drawDisc(x: number, y: number, r: number, from: number, to: number, t: number): void {
  const ctx = paintCtx;
  const tilt = 24 * Math.PI / 180;
  const angle = Math.PI * t;
  const normal = Math.cos(tilt + angle);
  const ry = Math.max(.01, r * Math.abs(normal) / Math.cos(tilt));
  const half = r * .16;
  const offset = half * Math.sin(tilt + angle) / Math.cos(tilt);
  const lift = Math.sin(angle);
  const cy = y - (half + lift * r) * Math.tan(tilt);
  const face = cy - Math.sign(normal) * offset;
  const black = (normal > 0 ? from : to) === 1;
  ctx.save();
  ctx.fillStyle = `rgba(0,20,15,${.36 - lift * .22})`;
  ctx.beginPath();
  ctx.ellipse(x + r * .09, y + r * .12, r, r * (1 - .62 * lift), 0, 0, 2 * Math.PI);
  ctx.fill();
  const edge = ctx.createLinearGradient(x - r, cy, x + r, cy);
  edge.addColorStop(0, '#25303a');
  edge.addColorStop(.32, '#89959e');
  edge.addColorStop(.95, '#1a252e');
  ctx.fillStyle = edge;
  ctx.beginPath();
  ctx.ellipse(x, cy + Math.abs(offset), r, ry, 0, 0, Math.PI);
  ctx.ellipse(x, cy - Math.abs(offset), r, ry, 0, Math.PI, 2 * Math.PI);
  ctx.closePath();
  ctx.fill();
  const lacquer = ctx.createLinearGradient(x - r * .45, face - ry, x + r * .45, face + ry);
  lacquer.addColorStop(0, black ? '#53606b' : '#fff');
  lacquer.addColorStop(.48, black ? '#222b36' : '#f5f8fa');
  lacquer.addColorStop(1, black ? '#080c12' : '#ced8e1');
  ctx.fillStyle = lacquer;
  ctx.beginPath();
  ctx.ellipse(x, face, r, ry, 0, 0, 2 * Math.PI);
  ctx.fill();
  ctx.strokeStyle = black ? '#ffffff42' : '#fff';
  ctx.lineWidth = Math.max(.7, r * .04);
  ctx.stroke();
  ctx.restore();
}

function drawReversi(side: number, room: TableRoom, g: ReversiState): void {
  const ctx = paintCtx;
  const { pad, cell } = reversiGeom(side);
  // 黑白棋是 8×8「格子」，棋子/提示点必须画在格子中心（pad + (i+0.5)*cell），
  // 与 hitCell 的 Math.floor 命中保持一致；否则会与格线交叉点差半格，点提示点落到相邻格。
  const xy = (r: number, c: number): [number, number] => [pad + (c + 0.5) * cell, pad + (r + 0.5) * cell];
  const size = REVERSI_SIZE;

  // 绿色棋盘底
  const felt = ctx.createLinearGradient(0, 0, side, side);
  felt.addColorStop(0, '#2a9c71');
  felt.addColorStop(1, '#1b7857');
  ctx.fillStyle = '#14684a';
  ctx.beginPath();
  roundRect(0, 0, side, side, side * 0.03);
  ctx.fill();
  ctx.fillStyle = felt;
  ctx.beginPath();
  roundRect(pad * 0.25, pad * 0.25, side - pad * 0.5, side - pad * 0.5, side * 0.02);
  ctx.fill();

  // 格子线
  ctx.strokeStyle = 'rgba(10, 60, 40, 0.4)';
  ctx.lineWidth = Math.max(1, side / 640);
  for (let i = 0; i <= size; i++) {
    const x = pad + i * cell;
    ctx.beginPath();
    ctx.moveTo(x, pad);
    ctx.lineTo(x, side - pad);
    ctx.stroke();
    const y = pad + i * cell;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(side - pad, y);
    ctx.stroke();
  }

  // 合法落点提示
  const myTurn = isMyTurn(room);
  if (myTurn && !g.finished) {
    const legal = reversiLegalMoves(g.board, g.turn);
    ctx.save();
    ctx.fillStyle = g.turn === 'black' ? 'rgba(15, 20, 26, 0.42)' : 'rgba(255, 255, 255, 0.78)';
    for (const [r, c] of legal) {
      const [x, y] = xy(r, c);
      ctx.beginPath();
      ctx.arc(x, y, cell * 0.12, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 立体视角绘制圆柱，俯视保留原有翻转。
  const depth = hasDepth();
  const radius = cell * 0.4;
  const anim = replayMode ? null : flipAnim;
  const flipT = anim ? Math.min(1, (performance.now() - anim.start) / FLIP_MS) : 1;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const v = g.board[r][c];
      if (!v) continue;
      const [x, y] = xy(r, c);
      const oldColor = anim && flipT < 1 ? anim.cells.get(`${r},${c}`) : undefined;
      if (depth) {
        drawDisc(x, y, radius, oldColor ?? v, v, oldColor == null ? 1 : flipT);
        continue;
      }
      let shown = v;
      ctx.save();
      if (oldColor != null) {
        const angle = flipT * Math.PI;
        const sx = Math.max(0.06, Math.abs(Math.cos(angle)));
        const sy = 1 + 0.08 * Math.sin(angle);
        shown = flipT < 0.5 ? oldColor : v;
        ctx.translate(x, y);
        ctx.scale(sx, sy);
        ctx.translate(-x, -y);
      }
      ctx.beginPath();
      ctx.arc(x + radius * 0.1, y + radius * 0.14, radius, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      ctx.fill();
      const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius * 1.05);
      if (shown === 1) {
        grad.addColorStop(0, '#5a6572');
        grad.addColorStop(0.55, '#1b232c');
        grad.addColorStop(1, '#05090d');
      } else {
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.55, '#f2f5f7');
        grad.addColorStop(1, '#c6d0d8');
      }
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      if (shown === 2) {
        ctx.strokeStyle = 'rgba(140, 152, 162, 0.5)';
        ctx.lineWidth = Math.max(1, radius * 0.06);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 最后一手标记
  if (g.lastMove) {
    const [x, y] = xy(g.lastMove[0], g.lastMove[1]);
    ctx.beginPath();
    ctx.fillStyle = '#f59e0b';
    ctx.arc(x, y, Math.max(2.5, cell * 0.1), 0, Math.PI * 2);
    ctx.fill();
  }
}

function roundRect(x: number, y: number, w: number, h: number, r: number): void {
  const ctx = paintCtx;
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function hitCell(ev: MouseEvent): [number, number] | null {
  const room = currentRoom;
  if (!room || !room.state) return null;
  // 浏览器已经将 offset 坐标逆投影至画布平面，不能用透视外框推算格子。
  const side = canvas.clientWidth;
  if (!side) return null;
  const x = ev.offsetX, y = ev.offsetY;
  if (kind === 'gomoku') {
    const { pad, cell } = gomokuGeom(side);
    const c = Math.round((x - pad) / cell);
    const r = Math.round((y - pad) / cell);
    if (!gomokuInBounds(r, c, GOMOKU_SIZE)) return null;
    if (Math.hypot(x - (pad + c * cell), y - (pad + r * cell)) > cell * 0.52) return null;
    return [r, c];
  }
  const { pad, cell } = reversiGeom(side);
  const c = Math.floor((x - pad) / cell);
  const r = Math.floor((y - pad) / cell);
  if (r < 0 || c < 0 || r >= REVERSI_SIZE || c >= REVERSI_SIZE) return null;
  return [r, c];
}

function isMyTurn(room: TableRoom | null): boolean {
  if (!room?.state || room.state.finished) return false;
  if (room.pendingUndo) return false;
  return !!room.mySeat && room.mySeat === room.state.turn;
}

// ---------------------------------------------------------------- 对局点击
canvas.addEventListener('click', (ev) => {
  void onBoardClick(ev);
});
canvas.addEventListener('mousemove', (ev) => {
  if (pendingMove || kind !== 'gomoku' || !isMyTurn(currentRoom)) {
    if (hoverCell) {
      hoverCell = null;
      redraw();
    }
    return;
  }
  const cell = hitCell(ev);
  const prev = hoverCell;
  if ((cell && !prev) || (!cell && prev) || (cell && prev && (cell[0] !== prev[0] || cell[1] !== prev[1]))) {
    hoverCell = cell;
    redraw();
  }
});
canvas.addEventListener('mouseleave', () => {
  if (hoverCell) {
    hoverCell = null;
    redraw();
  }
});

async function onBoardClick(ev: MouseEvent): Promise<void> {
  const room = currentRoom;
  if (!room || !isMyTurn(room) || pendingMove) return;
  const cell = hitCell(ev);
  if (!cell) return;
  const [r, col] = cell;
  const g = room.state;
  if (kind === 'gomoku') {
    const state = g as GomokuState;
    if (state.board[r][col] !== 0) return;
    if (state.renju && state.turn === 'black') {
      const f = gomokuForbiddenAt(state.board, r, col);
      if (f) {
        setMoveMsg(`${forbiddenName(f)}，黑方不能下这里`);
        return;
      }
    }
  } else {
    const state = g as ReversiState;
    if (state.board[r][col] !== 0) return;
    const legal = reversiLegalMoves(state.board, state.turn);
    if (!legal.some(([lr, lc]) => lr === r && lc === col)) return;
  }
  hoverCell = null;
  setMoveMsg('');
  const request = { room, r, c: col, controller: new AbortController() };
  pendingMove = request;
  canvas.setAttribute('aria-busy', 'true');
  const sub = document.getElementById('sub-text');
  if (sub) sub.textContent = '正在确认落子…';
  redraw();
  const res = await lobby.action('move', { move: { r, c: col }, moveCount: g.moves.length }, request.controller);
  if (pendingMove !== request) return;
  clearPendingMove();
  if (currentRoom?.startedAt !== room.startedAt) return;
  if (sub) sub.textContent = gameStatus(currentRoom).sub;
  if (!res) setMoveMsg('落子未确认，请检查棋盘后重试');
  redraw();
}

// ---------------------------------------------------------------- 对局视图
function seatSummary(room: TableRoom): string {
  return SEATS.map((sd) => {
    const s = room.seats[sd.key];
    if (!s) return `${colorName(sd.key)}方 空`;
    return s.kind === 'ai'
      ? `${colorName(sd.key)}方 电脑·${DIFF_NAME[s.difficulty ?? 'medium'] ?? '中'}`
      : `${colorName(sd.key)}方 ${s.mine ? '你' : (s.name ?? '玩家')}${s.isHost ? '👑' : ''}`;
  }).join(' / ');
}

function gomokuSideInfo(room: TableRoom, g: GomokuState): string {
  const moves = g.moves?.length ?? 0;
  const last = g.lastMove ? `（${g.lastMove[0] + 1}, ${g.lastMove[1] + 1}）` : '—';
  const renju = g.renju ? '开启（黑方三三 / 四四 / 长连禁手，棋盘上红叉处不能下）' : '关闭（黑方无禁手，长连也算赢）';
  const turnSeat = room.seats[g.turn];
  const turnLabel = !turnSeat
    ? '—'
    : turnSeat.kind === 'ai'
      ? `电脑（${DIFF_NAME[turnSeat.difficulty ?? 'medium']}）`
      : room.mySeat === g.turn
        ? '你'
        : esc(turnSeat.name ?? '玩家');
  return `<div class="bg-info-row"><span>已下</span><b>${moves} 手</b></div>
    <div class="bg-info-row"><span>最后一手</span><b>${last}</b></div>
    <div class="bg-info-row"><span>轮到</span><b>${colorName(g.turn)}方 · ${turnLabel}</b></div>
    <p class="bg-hint">禁手规则：${renju}</p>`;
}

function reversiSideInfo(_room: TableRoom, g: ReversiState): string {
  const { black, white } = reversiCounts(g.board);
  const total = Math.max(1, black + white);
  const last = g.lastMove ? `（${g.lastMove[0] + 1}, ${g.lastMove[1] + 1}）` : '—';
  const flips = g.lastFlips?.length ?? 0;
  const skipped = g.skipped ? `<p class="bg-hint warn">${colorName(g.skipped)}方无处可下，跳过一手。</p>` : '';
  return `
    <div class="bg-score">
      <div class="bg-score-side"><span class="bg-disc black"></span><b id="count-black">${black}</b></div>
      <div class="bg-score-side right"><b id="count-white">${white}</b><span class="bg-disc white"></span></div>
    </div>
    <div class="bg-score-bar"><div class="b" style="width:${(black / total) * 100}%"></div><div class="w" style="width:${(white / total) * 100}%"></div></div>
    ${skipped}
    <div class="bg-info-row"><span>最后一手</span><b>${last}</b></div>
    <div class="bg-info-row"><span>翻转棋子</span><b>${flips} 枚</b></div>
    <div class="bg-info-row"><span>已下</span><b>${g.moves?.length ?? 0} 手</b></div>`;
}

interface StatusInfo {
  text: string;
  sub: string;
  tone: string;
}

function gameStatus(room: TableRoom): StatusInfo {
  const g = room.state as GomokuState & ReversiState;
  const mine = room.mySeat;
  const turnSeat = g.turn ? room.seats[g.turn as SeatKey] : null;
  const turnAuto = turnSeat?.auto === true;
  const turnOffline = !!turnSeat && turnSeat.kind === 'human' && !turnAuto && turnSeat.connected === false;
  const turnIsAi = turnSeat?.kind === 'ai' || turnAuto;
  if (room.pendingUndo && !g.finished && !g.winner) {
    if (room.pendingUndo.seat === mine) {
      return { text: '已请求悔棋', sub: '等待对方同意悔棋；对方同意后会撤回你上一手。', tone: '' };
    }
    if (mine) {
      return { text: '对方请求悔棋', sub: '同意则撤回对方上一手；拒绝则继续对局。', tone: 'my' };
    }
  }
  if (g.finished || g.winner) {
    const w = g.winner as string | null;
    if (!w || w === 'draw') return { text: '和棋', sub: '势均力敌，再来一局分个高下。', tone: 'draw' };
    const cn = colorName(w);
    const iWin = !!mine && w === mine;
    const byResign = (g as { resignedBy?: string | null }).resignedBy;
    const reason = byResign ? `（${colorName(byResign)}方认输）` : '';
    if (mine) {
      return {
        text: `${iWin ? `你赢了！（${cn}方）` : `对方赢了（${cn}方）`}${reason}`,
        sub: '点「再来一局」或等房主重新开始；也可点「复盘」回看整局。',
        tone: iWin ? 'win' : 'lose',
      };
    }
    return { text: `${cn}方获胜${reason}`, sub: '你正在旁观这局对局。', tone: 'win' };
  }
  const cn = colorName(g.turn);
  if (!mine) return { text: `等待${cn}方落子`, sub: '你正在旁观这局对局。', tone: '' };
  if (g.turn === mine) {
    const sub =
      kind === 'gomoku'
        ? g.renju && g.turn === 'black'
          ? '点棋盘交叉点落子；红叉处是禁手点（黑方三三 / 四四 / 长连），不能下。'
          : '点棋盘交叉点落子。'
        : '点棋盘上的圆点落子，被夹住的对方棋子会翻面。';
    return { text: `轮到你落子（${cn}）`, sub, tone: 'my' };
  }
  return {
    text: turnAuto
      ? `对方掉线，电脑代打中（${cn}）…`
      : turnIsAi
        ? `电脑思考中（${cn}）…`
        : turnOffline
          ? `对方已掉线，等待重连（${cn}）…`
          : `等待对方落子（${cn}）`,
    sub: turnAuto
      ? '玩家回来后会自动交还控制权。'
      : turnIsAi
        ? '电脑会很快落子。'
        : turnOffline
          ? '超过 1 分钟未重连将由电脑代打。'
          : '对方下完会自动同步。',
    tone: '',
  };
}

function actionsHtml(room: TableRoom): string {
  const g = room.state;
  const finished = !!g.finished || !!g.winner;
  const mine = !!room.mySeat;
  const parts: string[] = [];
  if (!finished && room.pendingUndo) {
    if (room.pendingUndo.seat === room.mySeat) {
      parts.push(`<p class="bg-undo-note">已请求悔棋，等待对方同意…</p>`);
    } else if (mine) {
      parts.push(`<p class="bg-undo-note">对方请求悔棋，是否同意？</p>
        <div class="bg-action-row"><button class="bg-btn primary" type="button" id="btn-undo-accept">同意悔棋</button><button class="bg-btn ghost" type="button" id="btn-undo-decline">拒绝</button></div>`);
    }
  } else if (!finished && mine) {
    parts.push(`<div class="bg-action-row"><button class="bg-btn ghost" type="button" id="btn-undo">悔棋</button><button class="bg-btn ghost danger" type="button" id="btn-resign">认输</button></div>`);
  }
  if (finished) {
    parts.push(`<div class="bg-action-row"><button class="bg-btn ghost" type="button" id="btn-replay">复盘</button>${
      room.isHost ? `<button class="bg-btn primary" type="button" id="btn-again">再来一局</button>` : ''
    }</div>`);
    if (!room.isHost) parts.push(`<p class="bg-wait">等待房主开始下一局…</p>`);
  } else if (room.isHost) {
    parts.push(`<button class="bg-btn ghost" type="button" id="btn-again">重新开始本局</button>`);
  }
  return parts.join('');
}

function gameHtml(room: TableRoom): string {
  const g = room.state;
  const status = gameStatus(room);
  const side = kind === 'gomoku' ? gomokuSideInfo(room, g as GomokuState) : reversiSideInfo(room, g as ReversiState);
  const tag = room.isHost ? ' · 👑 房主' : '';
  return `
    <div class="bg-room-head">
      <div class="bg-room-id">
        <span class="bg-code">第 ${room.table} 桌</span>
        <span class="bg-role">${esc(seatSummary(room))}${tag}</span>
      </div>
      <button class="bg-btn ghost small" type="button" id="btn-leave-game">离开桌子</button>
    </div>
    <div class="bg-game-grid">
      <div class="bg-board-wrap">
        <div class="bg-board-head">
          <span class="bg-board-title">${meta.title.split(' ')[0]}</span>
          <span class="bg-board-sub">${esc(seatSummary(room))}${tag}</span>
        </div>
        <div class="bg-board-box" id="board-box"></div>
      </div>
      <aside class="bg-game-side">
        <div class="bg-card">
          <div class="bg-status ${status.tone}" id="status-text">${status.text}</div>
          <p class="bg-sub" id="sub-text">${status.sub}</p>
          <p class="bg-move-msg${moveMsg ? '' : ' hidden'}" id="move-msg">${esc(moveMsg)}</p>
        </div>
        <div class="bg-card" id="side-info">${side}</div>
        <div class="bg-card bg-actions">${actionsHtml(room)}</div>
        ${meta.rulesHtml ? `<div class="bg-card bg-rules">${meta.rulesHtml}</div>` : ''}
      </aside>
    </div>`;
}

function mountCanvas(): void {
  const box = document.getElementById('board-box');
  if (!box) return;
  canvas.style.cursor = isMyTurn(currentRoom) ? 'pointer' : 'default';
  if (canvas.parentElement !== box) box.appendChild(canvas);
  mountBoardDepth(kind, box, gameRootEl.querySelector<HTMLElement>('.bg-board-title')!, redraw);
  resizeObs?.disconnect();
  resizeObs = new ResizeObserver(() => redraw());
  resizeObs.observe(box);
  requestAnimationFrame(() => redraw());
}

function bindActions(): void {
  document.getElementById('btn-again')?.addEventListener('click', async () => {
    setMoveMsg('');
    await lobby.action('again');
  });
  document.getElementById('btn-undo')?.addEventListener('click', () => {
    setMoveMsg('');
    void lobby.action('undo').then((res) => {
      if (!res) setMoveMsg('悔棋请求没有成功');
    });
  });
  document.getElementById('btn-resign')?.addEventListener('click', (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.textContent = '再点一次确认认输';
      window.setTimeout(() => {
        if (btn.isConnected && btn.dataset.armed === '1') {
          btn.dataset.armed = '';
          btn.textContent = '认输';
        }
      }, 3000);
      return;
    }
    setMoveMsg('');
    void lobby.action('resign').then((res) => {
      if (!res) setMoveMsg('认输没有成功');
    });
  });
  document.getElementById('btn-undo-accept')?.addEventListener('click', () => {
    setMoveMsg('');
    void lobby.action('undo-respond', { accept: true }).then((res) => {
      if (!res) setMoveMsg('回应悔棋失败');
    });
  });
  document.getElementById('btn-undo-decline')?.addEventListener('click', () => {
    setMoveMsg('');
    void lobby.action('undo-respond', { accept: false }).then((res) => {
      if (!res) setMoveMsg('回应悔棋失败');
      else setMoveMsg('已拒绝对方的悔棋请求');
    });
  });
  document.getElementById('btn-replay')?.addEventListener('click', () => openReplay());
}

function updateGame(room: TableRoom, previous: TableRoom | null): void {
  if (!room.state) return;
  saveRecord(room);
  maybeStartFlipAnim(room);
  const status = gameStatus(room);
  const st = document.getElementById('status-text');
  if (st) {
    st.textContent = status.text;
    st.className = `bg-status ${status.tone}`;
  }
  const sub = document.getElementById('sub-text');
  if (sub) sub.textContent = status.sub;
  const sideEl = document.getElementById('side-info');
  if (sideEl) {
    sideEl.innerHTML =
      kind === 'gomoku' ? gomokuSideInfo(room, room.state as GomokuState) : reversiSideInfo(room, room.state as ReversiState);
  }
  const actions = document.querySelector('.bg-actions');
  // 普通落子不重建操作栏，否则迟到的推送会中断已经点过一次的认输确认。
  const nextActions = actionsHtml(room);
  if (actions && (!previous || actionsHtml(previous) !== nextActions)) {
    actions.innerHTML = nextActions;
    bindActions();
  }
  canvas.style.cursor = isMyTurn(room) ? 'pointer' : 'default';
  redraw();
}

function leaveGameView(): void {
  closeReplay();
  clearPendingMove();
  gameRootEl.innerHTML = '';
  lobbyRootEl.classList.remove('hidden');
  currentRoom = null;
  moveMsg = '';
  hoverCell = null;
  if (flipRaf) cancelAnimationFrame(flipRaf);
  flipRaf = 0;
  flipAnim = null;
  flipKey = '';
  lastFlipMoveCount = -1;
  resizeObs?.disconnect();
  resizeObs = null;
}

function enterGame(room: TableRoom): void {
  if (!room.state) return;
  closeReplay();
  clearPendingMove();
  lastFlipMoveCount = -1;
  saveRecord(room);
  maybeStartFlipAnim(room);
  lobbyRootEl.classList.add('hidden');
  gameRootEl.innerHTML = `<div class="bg-game-shell"><section class="bg-room">${gameHtml(room)}</section></div>`;
  document.getElementById('btn-leave-game')?.addEventListener('click', () => {
    if (currentRoom?.state && !currentRoom.state.finished && currentRoom.state.winner == null && !confirm('对局还在进行，确定离开这张桌子吗？')) return;
    void lobby.leave();
  });
  bindActions();
  mountCanvas();
  redraw();
}

// ---------------------------------------------------------------- 大厅回调
function onLobbyRoom(room: TableRoom): void {
  const showingGame = !!document.getElementById('board-box');
  if (!room.started || !room.state) {
    if (showingGame) leaveGameView();
    return;
  }
  if (pendingMove && (pendingMove.room.startedAt !== room.startedAt || room.state.finished ||
      pendingMove.room.state.moves.length !== room.state.moves.length)) {
    clearPendingMove();
  }
  const prevStartedAt = enteredStartedAt;
  const previous = currentRoom;
  currentRoom = room;
  if (!showingGame || prevStartedAt !== room.startedAt) {
    enteredStartedAt = room.startedAt;
    moveMsg = '';
    hoverCell = null;
    enterGame(room);
    return;
  }
  updateGame(room, previous);
}

// ---------------------------------------------------------------- 启动
export function startBoardGame(): void {
  kind = detectKind();
  meta = META[kind];
  document.title = `${meta.title.split(' ')[0]} · 棋类游戏大厅`;
  const app = document.getElementById('app');
  if (!app) throw new Error('缺少 #app 容器');
  app.className = `bg-page bg-${kind}`;
  app.innerHTML = `
    <main id="bg-main">
      <div id="lobby-root"></div>
      <div id="game-root"></div>
    </main>`;
  lobbyRootEl = document.getElementById('lobby-root') as HTMLElement;
  gameRootEl = document.getElementById('game-root') as HTMLElement;
  lobby = mountTableLobby({
    root: lobbyRootEl,
    game: kind,
    title: meta.title,
    subtitle: meta.subtitle,
    accent: meta.accent,
    seats: SEATS,
    minPlayers: 2,
    rules: meta.rules,
    rulesNote: meta.rulesNote,
    rulesHtml: meta.rulesHtml,
    onRoom: onLobbyRoom,
    onLeave: leaveGameView,
  });
  (window as unknown as { __bg?: unknown }).__bg = {
    kind: () => kind,
    room: () => currentRoom,
    lobby: () => lobby,
    record: () => (bgRecord ? { kind: bgRecord.kind, moves: bgRecord.moves.length, finished: bgRecord.finished, stored: (() => { try { return !!sessionStorage.getItem(recordKey()); } catch { return false; } })() } : null),
    replay: () => ({
      open: replayState.open,
      index: replayState.index,
      frames: replayState.frames.length,
      result: replayState.record ? recordResultText(replayState.record) : '',
    }),
    openReplay: () => openReplay(),
    closeReplay: () => closeReplay(),
    flip: () => ({
      active: !!flipAnim,
      cells: flipAnim ? flipAnim.cells.size : 0,
      progress: flipAnim ? Math.min(1, (performance.now() - flipAnim.start) / FLIP_MS) : 1,
      flips: flipCount,
    }),
  };
  void lobby.init();
}

window.addEventListener('resize', () => {
  if (replayState.open) showReplayFrame(replayState.index);
});

export function startFromUrlEvents(): void {
  // 预留：如需监听 history 变化可在此扩展
}
