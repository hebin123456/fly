import './style.css';
import './ui/table-lobby.css';
import {
  CLOCKWISE,
  FINISH_POS,
  FLY_ROLL_MS,
  FLY_TURN_PAUSE_MS,
  LANE_JUMP_POS,
  RUNWAY_CROSS_LANE,
  RUNWAY_END_POS,
  RUNWAY_START_POS,
  WEATHER_KEYS,
  cellOfPos,
  currentPlayer,
  finishedCount,
  isPlanePaused,
} from './core';
import type {
  AIDifficulty,
  ColorKey,
  GameEvent,
  GameState,
  LaunchRule,
  Move,
  PlayerState,
  RuleConfig,
} from './core';
import { BoardView } from './ui/board-view';
import { DiceView } from './ui/dice-view';
import {
  COLOR_META,
  DIFFS,
  DIFF_META,
  SEAT_ORDER,
  WEATHER_META,
  labelOfPlayer,
  planeSvg,
  sleep,
} from './ui/meta';
import { flightRules } from './ui/flight-rules';
import { mountTableLobby } from './ui/table-lobby';
import type { TableEvent, TableLobby, TableRoom } from './ui/table-lobby';

// ---------------------------------------------------------------- DOM
const $id = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const viewLobby = $id<HTMLElement>('view-lobby');
const viewGame = $id<HTMLElement>('view-game');
const lobbyRoot = $id<HTMLElement>('lobby-root');
const gameBoardEl = $id<HTMLElement>('game-board');
const btnLobby = $id<HTMLButtonElement>('btn-lobby');
const btnRestart = $id<HTMLButtonElement>('btn-restart');
const btnResign = $id<HTMLButtonElement>('btn-resign');
const ruleChip = $id<HTMLElement>('rule-chip');
const turnFloat = $id<HTMLElement>('turn-float');
const turnDot = $id<HTMLElement>('turn-dot');
const turnName = $id<HTMLElement>('turn-name');
const turnSub = $id<HTMLElement>('turn-sub');
const streakChip = $id<HTMLElement>('streak-chip');
const diceEl = $id<HTMLElement>('dice');
const btnRoll = $id<HTMLButtonElement>('btn-roll');
let btnShake: HTMLButtonElement | null = null;
const moveOptions = $id<HTMLElement>('move-options');
const moveHint = $id<HTMLElement>('move-hint');
const playerList = $id<HTMLElement>('player-list');
const logList = $id<HTMLElement>('log-list');
const overlay = $id<HTMLElement>('overlay');

// ---------------------------------------------------------------- 全局状态
type Tone = '' | 'big' | 'cap' | 'good';

let gameBoard: BoardView;
let dice: DiceView;
let lobby: TableLobby;

let game: GameState | null = null;
let roomInfo: TableRoom | null = null;
let lastRules: RuleConfig = { launch: 'six-only', weathers: [], stack: false };
let session = 0; // 每次进入对局 / 退出自增，用来作废仍在进行中的异步流程
let busy = false;
let handoff: ColorKey | null = null;
let gameStartTs = 0;
let enteredStartedAt = 0;

/** ?fast=1：加快动画与等待（分享/测试用） */
const FAST = new URLSearchParams(location.search).get('fast') === '1';
/** 动画速度档位（1 = 正常；数字越大越快） */
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.5, 2] as const;
let animSpeed: number = (() => {
  try {
    const saved = Number(localStorage.getItem('fxq_speed'));
    if ((SPEED_OPTIONS as readonly number[]).includes(saved)) return saved;
  } catch {
    /* ignore */
  }
  return 1;
})();
const speedFactor = (): number => (FAST ? 0.08 : 1 / animSpeed);
const scaled = (ms: number): number => Math.max(12, Math.round(ms * speedFactor()));

function applySpeed(): void {
  const sel = document.getElementById('speed-select') as HTMLSelectElement | null;
  if (sel) sel.value = String(animSpeed);
  if (gameBoard) gameBoard.speed = speedFactor();
}

function setAnimSpeed(v: number): void {
  if (!(SPEED_OPTIONS as readonly number[]).includes(v)) return;
  animSpeed = v;
  try {
    localStorage.setItem('fxq_speed', String(v));
  } catch {
    /* ignore */
  }
  applySpeed();
}

// ---------------------------------------------------------------- 工具
function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch);
}

function placeOf(state: GameState, seat?: string | null): number {
  return seat ? state.standings.indexOf(seat as ColorKey) + 1 : 0;
}

function nameOf(p: PlayerState): string {
  if (p.rankedName) return p.rankedName;
  if (roomInfo) {
    const s = roomInfo.seats[p.color];
    if (s?.kind === 'human') {
      const base = s.mine ? `${s.name}（你）` : (s.name ?? '玩家');
      if (s.auto) return `${base}（电脑代打）`;
      if (s.connected === false) return `${base}（掉线）`;
      return base;
    }
    if (s?.kind === 'ai') return `电脑·${DIFF_META[(s.difficulty as AIDifficulty) ?? 'medium'].name}`;
  }
  return labelOfPlayer(p);
}
function isMyActor(actor: PlayerState): boolean {
  if (roomInfo) return actor.kind === 'human' && actor.color === roomInfo.mySeat;
  return actor.kind === 'human';
}

/** 对局顶栏规则小标签文案 */
function ruleChipText(rules: RuleConfig): string {
  const parts = [rules.launch === 'six-only' ? '出子：仅 6 点' : '出子：5 或 6 点'];
  if (rules.ranking === 'all') parts.unshift('全部名次');
  const wx = WEATHER_KEYS.filter((k) => (rules.weathers ?? []).includes(k));
  if (wx.length) parts.push(`天气：${wx.map((k) => WEATHER_META[k].short).join('/')}`);
  if (rules.stack) parts.push('叠子：开');
  return parts.join(' · ');
}

// ---------------------------------------------------------------- 对局：日志
function addLog(color: ColorKey | null, html: string, tone: Tone = ''): void {
  const li = document.createElement('li');
  li.className = `log-item${tone ? ` ${tone}` : ''}`;
  const dotColor = color ? COLOR_META[color].css : '#94a3b8';
  li.innerHTML = `<span class="log-dot" style="background:${dotColor}"></span><span>${html}</span>`;
  logList.prepend(li);
  while (logList.children.length > 60) logList.lastElementChild?.remove();
}

function playerByColor(state: GameState, color: ColorKey) {
  return state.players.find((p) => p.color === color)!;
}

function handleEvents(events: GameEvent[], before: GameState, after: GameState): void {
  for (const ev of events) {
    if (ev.type === 'roll') {
      const pl = playerByColor(after, ev.color);
      addLog(ev.color, `${esc(nameOf(pl))} 掷出 <b>${ev.dice}</b> 点`);
    } else if (ev.type === 'no-moves') {
      const pl = playerByColor(after, ev.color);
      addLog(ev.color, `${esc(nameOf(pl))} 没有可走的棋`);
    } else if (ev.type === 'extra-roll') {
      const pl = playerByColor(after, ev.color);
      addLog(ev.color, ev.color === before.players[before.turn]?.color && before.dice === 6 && before.phase === 'await-move'
        ? '掷出 6 点，可以再掷一次！'
        : `${esc(nameOf(pl))} 掷出 6 点，再掷一次`);
    } else if (ev.type === 'move') {
      describeMove(after, ev.color, ev.move, before);
    } else if (ev.type === 'rank') {
      addLog(ev.color, `${esc(nameOf(playerByColor(after, ev.color)))} 完成比赛，获得第 ${ev.place} 名！`, 'big');
    } else if (ev.type === 'resign') {
      addLog(ev.seat, `${esc(nameOf(playerByColor(after, ev.seat)))} 认输`);
    } else if (ev.type === 'win' && after.rules.ranking !== 'all') {
      const pl = playerByColor(after, ev.color);
      addLog(ev.color, `${esc(nameOf(pl))} 让 4 架飞机全部到达终点，获胜！`, 'big');
    } else if (ev.type === 'weather-spawn') {
      const wm = WEATHER_META[ev.weather.kind];
      addLog(null, `外圈第 ${ev.weather.cell} 格出现「${wm.name}」，持续 ${ev.weather.turnsLeft} 回合`);
    } else if (ev.type === 'weather-expire') {
      addLog(null, `外圈第 ${ev.weather.cell} 格的「${WEATHER_META[ev.weather.kind].name}」无人踩中，已消失`);
    }
  }
}

function describeMove(after: GameState, color: ColorKey, move: Move, before: GameState): void {
  const pl = playerByColor(after, color);
  const name = esc(nameOf(pl));
  let tone: Tone = '';
  const parts: string[] = [];

  if (move.captured.length > 0) {
    const namesOf = (list: typeof move.captured) =>
      Array.from(new Set(list.map((c) => COLOR_META[c.color].name))).join('、');
    const cellsOf = (list: typeof move.captured) =>
      list.map((c) => `ring-${cellOfPos(c.color, c.pos)}`).join('、');
    let captureText: string;
    if (move.runwayBlocked) {
      captureText = `在航道入口 ring-${cellOfPos(color, RUNWAY_START_POS)} 撞落 ${namesOf(move.captured)} ${move.captured.length} 架飞机`;
    } else if (move.runway) {
      const crossColor = RUNWAY_CROSS_LANE[color];
      const along = move.captured.filter((c) => c.color === crossColor && c.pos === LANE_JUMP_POS);
      const atStop = move.captured.filter((c) => !(c.color === crossColor && c.pos === LANE_JUMP_POS));
      const seg: string[] = [];
      if (along.length) seg.push(`在航道与直道交汇格 home-${crossColor}-3 击落 ${namesOf(along)} ${along.length} 架飞机`);
      if (atStop.length) seg.push(`撞机！${namesOf(atStop)} ${atStop.length} 架飞机在 ${cellsOf(atStop)} 被撞回停机坪`);
      captureText = seg.join('，');
    } else {
      captureText = `撞机！${namesOf(move.captured)} ${move.captured.length} 架飞机在 ${cellsOf(move.captured)} 被撞回停机坪`;
    }
    parts.push(captureText);
    tone = 'cap';
  }

  if (move.kind === 'launch') {
    parts.unshift('起飞一架飞机，停在门口三角门垫');
  } else {
    const stackN = move.planeIds?.length ?? 1;
    if (stackN > 1) parts.push(`${stackN} 架叠子编队一起走`);
    const diceBefore = before.dice ?? 0;
    const over = (move.fromPos ?? 0) + diceBefore - FINISH_POS;
    if (move.bounced) parts.unshift(`点数超出终点 ${over} 步，原路反弹`);
    if (move.runwayBlocked) {
      parts.push(`走到航道入口 ring-${cellOfPos(color, RUNWAY_START_POS)}，被撞机打断，不能飞航道`);
      if (tone === '') tone = 'good';
    } else if (move.runway) {
      const a = RUNWAY_START_POS;
      const b = RUNWAY_END_POS;
      const jumpedIn = move.landingPos !== RUNWAY_START_POS;
      if (jumpedIn) {
        parts.push(`跳到航道入口 ring-${cellOfPos(color, a)}，沿飞机航道直飞到 ring-${cellOfPos(color, b)}（跳过 11 格，不再跳）`);
      } else if (move.runwayJump) {
        parts.push(`走到航道入口 ring-${cellOfPos(color, a)}，沿飞机航道直飞到 ring-${cellOfPos(color, b)}（跳过 11 格），再跳 4 格到 ring-${cellOfPos(color, move.finalPos)}`);
      } else {
        parts.push(`走到航道入口 ring-${cellOfPos(color, a)}，沿飞机航道直飞到 ring-${cellOfPos(color, b)}（跳过 11 格）；撞机打断，不再跳`);
      }
      if (tone === '') tone = 'good';
    } else if (move.jumped) {
      parts.push('落到本色格，跳跃 4 格');
    }
    if (move.selfLost) {
      if (move.captured.length > 0) parts.push('同归于尽！攻方飞机也一起回到停机坪');
      else parts.push('撞不过对方叠子，攻方飞机被撞回停机坪');
      tone = 'cap';
    }
    if (move.finished) {
      parts.push(`${stackN > 1 ? `${stackN} 架飞机` : '一架飞机'}到达终点（${finishedCount(pl)}/4），棋子回到停机坪并标上五角星`);
      if (tone === '') tone = 'good';
    }
    if (parts.length === 0) parts.push(`前进 ${diceBefore} 格`);
    const w = move.weather;
    if (w) {
      const wm = WEATHER_META[w.kind];
      if (w.home) {
        parts.push(`踩到「${wm.name}」天气（ring-${w.cell}），被雷劈回停机坪`);
        tone = 'cap';
      } else if (w.typhoonCell != null) {
        parts.push(`踩到「${wm.name}」天气（ring-${w.cell}），被吹到 ring-${w.typhoonCell}`);
        if (tone === '') tone = 'good';
      } else {
        parts.push(`踩到「${wm.name}」天气（ring-${w.cell}），该格上的己方飞机暂停一回合`);
        if (tone === '') tone = 'good';
      }
    }
  }

  addLog(color, `${name} ${parts.join('，')}`, tone);
}

// ---------------------------------------------------------------- 对局：面板刷新
function setHint(text: string, tone: '' | 'good' | 'warn' = ''): void {
  moveHint.textContent = text;
  moveHint.className = `move-hint${tone ? ` ${tone}` : ''}`;
}

function refreshPlayers(): void {
  if (!game) return;
  playerList.innerHTML = game.players
    .map((p, idx) => {
      const m = COLOR_META[p.color];
      const cur = idx === game!.turn && game!.phase !== 'game-over';
      const place = placeOf(game!, p.color);
      const fins = finishedCount(p);
      const dots = [0, 1, 2, 3]
        .map((i) => `<span class="p-fin${i < fins ? ' on' : ''}"${i < fins ? ` style="background:${m.css}"` : ''}></span>`)
        .join('');
      return `
        <li class="p-row${cur ? ' current' : ''}">
          <span class="p-dot" style="background:${m.css}">${planeSvg('#fff', 16)}</span>
          <div class="p-main"><b>${esc(nameOf(p))}</b><small>${m.name} · ${m.seat}</small></div>
          ${place
            ? `<span class="rank-badge">${game!.resigned.includes(p.color) ? '认输 · ' : ''}第 ${place} 名</span>`
            : `<div class="p-prog">${dots}</div><span class="p-count">${fins}/4</span>`}
        </li>`;
    })
    .join('');
}

function refresh(): void {
  if (!game) return;
  const actor = currentPlayer(game);
  const meta = COLOR_META[actor.color];
  const human = isMyActor(actor);
  const name = nameOf(actor);
  const over = game.phase === 'game-over';
  btnRestart.disabled = !roomInfo?.isHost || !over;
  const myPlace = placeOf(game, roomInfo?.mySeat);
  btnResign?.classList.toggle('hidden', !roomInfo?.started || !roomInfo?.mySeat || over || !!myPlace);

  // 回合标题
  turnName.textContent = over ? '本局结束' : human ? '你的回合' : `${name} 的回合`;
  const turnColor = handoff ? COLOR_META[handoff].css : meta.css;
  turnDot.style.background = turnColor;
  turnDot.style.boxShadow = `0 0 0 4px ${hexToRgba(turnColor, 0.24)}`;

  let sub = '';
  if (game.phase === 'await-roll') sub = human ? (busy || roomPending ? '掷骰中…' : '点击「掷骰子」') : '正在思考…';
  else if (game.phase === 'await-move') sub = human ? (busy || roomPending ? '移动中…' : '选择要移动的飞机') : '正在选择走法…';
  else sub = game.winner ? `${COLOR_META[game.winner].name}获胜` : '对局结束';
  if (handoff) {
    turnName.textContent = `${COLOR_META[handoff].name}掷出 ${game.dice} 点`;
    sub = human ? '接下来轮到你' : `接下来轮到${name}`;
  }
  turnSub.textContent = sub;

  if (game.sixStreak >= 2 && !over) {
    streakChip.textContent = `连掷 ${game.sixStreak} 个 6`;
    streakChip.classList.remove('hidden');
  } else {
    streakChip.classList.add('hidden');
  }

  // 掷骰按钮
  const canRoll = human && game.phase === 'await-roll' && !busy && !roomPending;
  btnRoll.disabled = !canRoll;
  const actorSeat = roomInfo?.seats[actor.color];
  const actorAuto = !!actorSeat && actorSeat.kind === 'human' && actorSeat.auto === true;
  const actorOffline = !!actorSeat && actorSeat.kind === 'human' && !actorAuto && actorSeat.connected === false;
  const waitLabel = actorAuto ? '电脑代打中…' : actorOffline ? '对方掉线，等待重连…' : '等待其他玩家';
  if (handoff) btnRoll.textContent = '换人中…';
  else if (over) btnRoll.textContent = '对局结束';
  else if (game.phase === 'await-roll') btnRoll.textContent = human ? (busy || roomPending ? '掷骰中…' : '掷骰子') : waitLabel;
  else btnRoll.textContent = human ? `掷出 ${game.dice} 点` : waitLabel;
  dice.setEnabledLook(canRoll);
  updateShakeButton();

  // 棋盘上的回合提示
  turnFloat.className = `turn-float${human ? ' yours' : ''}`;
  if (over && game.winner) {
    const w = COLOR_META[game.winner];
    turnFloat.innerHTML = `<span class="dot" style="background:${w.css}"></span>本局结束`;
  } else {
    const label = handoff ? sub : human ? '轮到你' : `${name}${game.phase === 'await-move' ? ' 走子中' : ' 思考中'}…`;
    turnFloat.innerHTML = `<span class="dot${human ? ' mine' : ''}" style="background:${meta.css}"></span>${esc(label)}`;
  }

  if (busy || roomPending || !human || game.phase !== 'await-move') moveOptions.replaceChildren();

  // 提示
  if (over) setHint('');
  else if (myPlace) setHint(`你的名次已确定为第 ${myPlace} 名，其他玩家继续比赛。`);
  else if (game.phase === 'await-move' && human) {
    const state = game;
    const paused = actor.planes.filter(p => p.status === 'track' && isPlanePaused(state, p));
    if (paused.length) setHint(`${paused.map(p => p.id + 1).join('、')} 号机因下雨暂停本回合。`, 'warn');
    else setHint('');
  } else if (game.phase === 'await-roll' && human) setHint(game.sixStreak > 0 ? '掷出 6 点，再掷一次！' : '', game.sixStreak > 0 ? 'good' : '');
  else setHint('');

  refreshPlayers();
}

function renderGame(): void {
  if (!game) return;
  gameBoard.render(game);
  refresh();
}

// ---------------------------------------------------------------- 对局操作（统一走服务端）
function onPickChoice(move: Move, slot?: number): void {
  if (!game || !roomInfo || roomPending || busy) return;
  if (game.phase !== 'await-move' || !game.legalMoves.includes(move)) return;
  const actor = currentPlayer(game);
  if (actor.kind !== 'human' || actor.color !== roomInfo.mySeat) return;
  let mv = move;
  if (move.kind === 'launch' && slot != null && slot !== move.planeId) mv = { ...move, planeId: slot, planeIds: [slot] };
  window.clearTimeout(autoMoveTimer);
  gameBoard.clearChoices();
  sendRoomMove(mv);
}

btnRoll.addEventListener('click', () => {
  if (!game || !roomInfo || roomPending || busy) return;
  if (game.phase !== 'await-roll') return;
  const actor = currentPlayer(game);
  if (actor.kind !== 'human' || actor.color !== roomInfo.mySeat) return;
  roomPending = true;
  gameBoard.clearChoices();
  refresh();
  const mySession = session;
  void lobby.action('roll').then((room) => {
    if (session === mySession && !room) {
      roomPending = false;
      refresh();
    }
  });
});

// ---------------------------------------------------------------- 手机摇一摇掷骰子（手柄 / 手机直接入座）
type ShakePerm = 'unknown' | 'granted' | 'denied' | 'unsupported';
let shakePerm: ShakePerm = 'unknown';
let shakeListening = false;
let shakeLastAt = -1e9;
let shakePrev = { x: 0, y: 0, z: 0, has: false };

function isTouchDevice(): boolean {
  try {
    return (navigator.maxTouchPoints || 0) > 0 || window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}
function shakeSupported(): boolean {
  return typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
}
function onDeviceMotion(ev: DeviceMotionEvent): void {
  if (shakePerm !== 'granted') return;
  const acc = ev.acceleration;
  let mag = 0;
  if (acc && acc.x != null && acc.y != null && acc.z != null) {
    mag = Math.hypot(acc.x, acc.y, acc.z);
  } else {
    const g = ev.accelerationIncludingGravity;
    if (!g || g.x == null || g.y == null || g.z == null) return;
    if (!shakePrev.has) {
      shakePrev = { x: g.x, y: g.y, z: g.z, has: true };
      return;
    }
    const dx = g.x - shakePrev.x;
    const dy = g.y - shakePrev.y;
    const dz = g.z - shakePrev.z;
    shakePrev = { x: g.x, y: g.y, z: g.z, has: true };
    mag = Math.hypot(dx, dy, dz) * 2.4; // 用相邻采样差近似抖动强度
  }
  const now = performance.now();
  if (busy || roomPending || mag < 13 || now - shakeLastAt < 1100) return;
  shakeLastAt = now;
  try {
    navigator.vibrate?.(25);
  } catch {
    /* ignore */
  }
  if (!game || game.phase !== 'await-roll' || !roomInfo) return;
  if (!btnRoll.disabled) btnRoll.click();
  else if (game.phase === 'await-roll') setHint('还没轮到你掷骰子，摇一摇会在你的回合生效。');
}

async function enableShake(): Promise<void> {
  if (!shakeSupported()) {
    shakePerm = 'unsupported';
    updateShakeButton();
    return;
  }
  const DME = (window as unknown as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } }).DeviceMotionEvent;
  if (DME && typeof DME.requestPermission === 'function') {
    try {
      const res = await DME.requestPermission();
      if (res !== 'granted') {
        shakePerm = 'denied';
        updateShakeButton();
        return;
      }
    } catch {
      shakePerm = 'denied';
      updateShakeButton();
      return;
    }
  }
  if (!shakeListening) {
    window.addEventListener('devicemotion', onDeviceMotion);
    shakeListening = true;
  }
  shakePerm = 'granted';
  updateShakeButton();
  setHint('摇一摇已开启：轮到你时晃动手机即可掷骰子（也可以直接点「掷骰子」）。', 'good');
}

function updateShakeButton(): void {
  if (!btnShake) return;
  const over = !game || game.phase === 'game-over';
  const show =
    !!roomInfo && roomInfo.started && !!roomInfo.mySeat && game && !over && game.phase !== 'await-move' && !placeOf(game, roomInfo.mySeat) && (roomInfo.isController || isTouchDevice());
  btnShake.classList.toggle('hidden', !show);
  if (!show) return;
  btnShake.classList.remove('on');
  if (shakePerm === 'granted') {
    btnShake.textContent = '📳 摇一摇已开启';
    btnShake.disabled = true;
    btnShake.classList.add('on');
  } else if (shakePerm === 'denied' || shakePerm === 'unsupported') {
    btnShake.textContent = shakePerm === 'denied' ? '摇一摇未授权，请点掷骰子' : '此设备不支持摇一摇';
    btnShake.disabled = true;
  } else {
    btnShake.textContent = '📳 开启摇一摇';
    btnShake.disabled = false;
  }
}

window.addEventListener('keydown', (ev) => {
  if (viewGame.classList.contains('hidden')) return;
  if ((ev.code === 'Space' || ev.code === 'Enter') && document.activeElement?.tagName !== 'BUTTON') {
    if (!btnRoll.disabled) {
      ev.preventDefault();
      btnRoll.click();
    }
  }
});

btnLobby.addEventListener('click', () => {
  if (game && game.phase !== 'game-over' && !confirm('对局还在进行，确定离开这张桌子吗？')) return;
  void lobby.leave();
});

btnRestart.addEventListener('click', () => {
  if (roomInfo?.isHost) void lobby.action('again');
});

let resignArmed = false;
let resignTimer: number | null = null;
btnResign?.addEventListener('click', () => {
  if (!roomInfo?.started || !roomInfo.mySeat || !game || game.phase === 'game-over') return;
  if (placeOf(game, roomInfo.mySeat)) return;
  if (!resignArmed) {
    resignArmed = true;
    btnResign.textContent = '再点确认认输';
    if (resignTimer) window.clearTimeout(resignTimer);
    resignTimer = window.setTimeout(() => {
      resignArmed = false;
      btnResign.textContent = '认输';
    }, 3000);
    return;
  }
  resignArmed = false;
  if (resignTimer) window.clearTimeout(resignTimer);
  btnResign.textContent = '认输';
  // 只处理有序 SSE 帧，避免旧局网络响应覆盖再来一局的状态。
  void lobby.action('resign');
});

// ---------------------------------------------------------------- 房间（服务端权威）同步
let roomQueue: { room: TableRoom; events: GameEvent[] }[] = [];
let autoMoveTimer: number | undefined;
let roomPending = false;

function resetSession(): void {
  gameBoard.reset();
  session += 1;
  busy = false;
  handoff = null;
  dice.setFace(null);
  roomPending = false;
  window.clearTimeout(autoMoveTimer);
  moveOptions.replaceChildren();
  roomQueue = [];
  resignArmed = false;
  if (resignTimer) window.clearTimeout(resignTimer);
  if (btnResign) btnResign.textContent = '认输';
}

function exitGame(): void {
  resetSession();
  game = null;
  gameBoard.clearChoices();
  overlay.classList.add('hidden');
  overlay.innerHTML = '';
  viewGame.classList.add('hidden');
  viewLobby.classList.remove('hidden');
  window.scrollTo({ top: 0 });
}

function enterRoomGame(room: TableRoom): void {
  if (!room.state) return;
  lastRules = (room.state as GameState).rules;
  resetSession();
  enteredStartedAt = room.startedAt;
  game = room.state as GameState;
  gameStartTs = room.startedAt || Date.now();
  overlay.classList.add('hidden');
  overlay.innerHTML = '';
  logList.innerHTML = '';
  viewLobby.classList.add('hidden');
  viewGame.classList.remove('hidden');
  ruleChip.textContent = ruleChipText(lastRules);
  dice.setFace(game.dice, COLOR_META[game.diceColor ?? currentPlayer(game).color].css);
  const roomWx = WEATHER_KEYS.filter((k) => (lastRules.weathers ?? []).includes(k));
  addLog(null, `桌子 ${room.table} 对局开始！落在本色格跳 4 格（直道门口不跳），航道只击落与直道交汇格，直道须刚好到达；1 撞 2、2 撞 3 同归于尽，1 撞 3 撞不过。`);
  addLog(null, `叠子编队：${lastRules.stack ? '开启' : '关闭'}${roomWx.length ? `；天气：${roomWx.map((k) => WEATHER_META[k].name).join('、')}` : '；天气未开启'}。`);
  if (room.mySeat) addLog(room.mySeat as ColorKey, `你执${COLOR_META[room.mySeat as ColorKey].name}，祝你好运！`);
  else addLog(null, '你在旁观本局，下一局可以让房主安排入座。');
  gameBoard.clearChoices();
  renderGame();
  window.scrollTo({ top: 0 });
  syncRoomTurn();
  if (game.phase === 'game-over') showRoomResult();
}

function onLobbyRoom(room: TableRoom, events: TableEvent[]): void {
  roomPending = false;
  roomInfo = room;
  if (!room.started || !room.state) {
    if (!viewGame.classList.contains('hidden')) exitGame();
    return;
  }
  if (!game || enteredStartedAt !== room.startedAt) {
    enterRoomGame(room);
    return;
  }
  // 连接状态和重连快照也按到达顺序排队，不能在动画中途覆盖正在播放的棋盘。
  roomQueue.push({ room, events: events as GameEvent[] });
  void drainRoomQueue();
}

async function drainRoomQueue(): Promise<void> {
  if (busy) return;
  const mySession = session;
  busy = true;
  try {
    while (roomQueue.length) {
      const msg = roomQueue.shift()!;
      const cur = game;
      const next = msg.room.state as GameState | null;
      if (!cur || !next) continue;
      const evs = msg.events;
      const catchingUp = roomQueue.length > 3 || document.hidden;
      const fast = catchingUp || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const move = evs.find(e => e.type === 'move');
      const roll = evs.find(e => e.type === 'roll');
      if (roll) {
        if (fast) dice.setFace(roll.dice, COLOR_META[roll.color].css);
        else {
          refresh();
          await dice.roll(roll.dice, COLOR_META[roll.color].css, scaled(FLY_ROLL_MS));
          if (session !== mySession) return;
        }
      } else if (move && !fast) {
        gameBoard.clearChoices();
        await gameBoard.animateMove(cur, move.move);
        if (session !== mySession) return;
      } else if (!evs.length && (next.dice !== cur.dice || next.diceColor !== cur.diceColor)) {
        dice.setFace(next.dice, COLOR_META[next.diceColor ?? currentPlayer(next).color].css);
      }
      handleEvents(evs, cur, next);
      game = next;
      // 先把上一手的点数和棋盘落点展示完整。只暂停真实换人，连投和重连快照直接继续。
      const previous = roll ?? move;
      const changed = previous && next.phase === 'await-roll' && previous.color !== currentPlayer(next).color;
      handoff = changed && !catchingUp && !document.hidden && roomQueue.length <= 3 ? previous.color : null;
      renderGame();
      if (handoff) {
        await sleep(scaled(FLY_TURN_PAUSE_MS));
        if (session !== mySession) return;
        handoff = null;
      }
      if (next.phase === 'game-over') {
        gameBoard.clearChoices();
        roomQueue = [];
        showRoomResult();
        break;
      }
    }
  } finally {
    if (session === mySession) {
      busy = false;
      if (game && game.phase !== 'game-over') syncRoomTurn();
    }
  }
}

function syncRoomTurn(allowAuto = true): void {
  window.clearTimeout(autoMoveTimer);
  moveOptions.replaceChildren();
  if (!roomInfo || !game) return;
  const state = game;
  const actor = currentPlayer(state);
  if (state.phase === 'await-move' && isMyActor(actor) && !busy && !roomPending) {
    gameBoard.showChoices(state, onPickChoice);
    const [only] = state.legalMoves;
    // 即使场上的飞机因雨停飞，也应让本人确认出子。旧帧的定时器不能替下一次掷骰操作。
    const confirmLaunch = only?.kind === 'launch' && actor.planes.some(p => p.status === 'track');
    if (allowAuto && state.legalMoves.length === 1 && !confirmLaunch) {
      autoMoveTimer = window.setTimeout(() => {
        if (game === state) onPickChoice(only);
      }, scaled(420));
    } else {
      for (const move of state.legalMoves) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.move = move.kind;
        button.className = 'move-option';
        if (move.kind === 'launch') {
          button.textContent = '出新飞机';
        } else {
          const id = move.planeIds.map(i => i + 1).join('、');
          button.textContent = `移动 ${id} 号机`;
        }
        button.addEventListener('click', () => onPickChoice(move));
        moveOptions.append(button);
      }
    }
  } else {
    gameBoard.clearChoices();
  }
  refresh();
}

function sendRoomMove(mv: Move): void {
  if (!roomInfo || !game || roomPending) return;
  roomPending = true;
  refresh();
  const mySession = session;
  void lobby.action('move', { move: mv, rollCount: game.rollCount }).then((room) => {
    if (session === mySession && !room) {
      roomPending = false;
      syncRoomTurn(false);
    }
  });
}

function showRoomResult(): void {
  if (!game || game.phase !== 'game-over' || !game.winner || !roomInfo) return;
  const win = playerByColor(game, game.winner);
  const m = COLOR_META[win.color];
  const mineWon = roomInfo.mySeat === win.color;
  const sec = Math.max(1, Math.round((Date.now() - gameStartTs) / 1000));
  const timeText = sec >= 60 ? `${Math.floor(sec / 60)} 分 ${sec % 60} 秒` : `${sec} 秒`;
  const title = mineWon ? '你赢了！' : `${nameOf(win)} 获胜`;
  const resigner = game.resignedBy;
  const state = game;
  const all = state.rules.ranking === 'all';
  const myPlace = placeOf(state, roomInfo.mySeat);
  const results = all ? `<ol class="race-results" aria-label="本局排名">${state.standings.map((color, i) => {
    if (!color) return '';
    const meta = COLOR_META[color];
    const player = playerByColor(state, color);
    const status = state.resigned.includes(color) ? '认输' : finishedCount(player) === 4 ? '完赛' : '自动定名次';
    return `<li><b>第 ${i + 1} 名</b><span style="color:${meta.css}">${meta.name}</span>
      <strong>${esc(nameOf(player))}</strong><small>${status}</small></li>`;
  }).join('')}</ol>` : '';
  const sub = all ? (myPlace ? `你获得了第 ${myPlace} 名` : '所有名次已确定') : resigner
    ? `${COLOR_META[resigner].name}认输，${nameOf(win)} 获胜。`
    : mineWon
      ? `你执${m.name}率先让 4 架飞机全部到达终点，太棒了！`
      : `${m.name}的「${nameOf(win)}」率先把 4 架飞机全部送回了终点。`;
  const hostActions = roomInfo.isHost
    ? '<button type="button" class="btn btn-primary" data-act="again">再来一局</button>'
    : '<button type="button" class="btn btn-primary" disabled>等待房主再来一局…</button>';
  overlay.innerHTML = `
    <div class="result-card" role="dialog" aria-modal="true">
      <div class="result-badge" style="background:${m.css};box-shadow:0 16px 32px ${hexToRgba(m.css, 0.45)}">${planeSvg('#fff', 42)}</div>
      <h2 class="result-title">${mineWon ? '🎉 ' : ''}${esc(title)}</h2>
      <p class="result-sub">${esc(sub)}</p>
      ${results}
      <div class="result-stats">
        <div class="rs"><b>${game.rollCount}</b><small>总掷骰次数</small></div>
        <div class="rs"><b>${timeText}</b><small>本局用时</small></div>
        <div class="rs"><b>${game.players.length}</b><small>参战人数</small></div>
      </div>
      <div class="result-actions">
        ${hostActions}
        <button type="button" class="btn btn-ghost" data-act="leave">离开桌子</button>
      </div>
    </div>`;
  overlay.classList.remove('hidden');
  overlay.querySelector('[data-act="again"]')?.addEventListener('click', () => {
    overlay.classList.add('hidden');
    overlay.innerHTML = '';
    void lobby.action('again');
  });
  overlay.querySelector('[data-act="leave"]')?.addEventListener('click', () => void lobby.leave());
}

// ---------------------------------------------------------------- 启动
const RULES_HTML = `<b>规则摘要</b>：每人 4 架飞机，先让 4 架全部刚好到达直道最后一格（带五角星回停机坪）者胜。默认只决出第一名。选择「决出所有名次」时，完赛者按顺序排名，认输者排在剩余名次的最后，剩一人时自动确定其名次。掷 6 可选出新飞机或移动场上飞机，走完可再投一次。开局前也可开启 5 点起飞。落到本色格跳 4 格（直道门口不再跳）；走到航道入口若撞机则停下，否则直飞 12 格，飞过归位直道的条纹格时也会撞机；直道必须刚好到达，多出原路回退；撞机时守方不多于攻方，守方回停机坪；守方多 1 架，双方都回停机坪；守方多 2 架及以上，只有攻方回停机坪。`;

async function boot(): Promise<void> {
  gameBoard = new BoardView();
  gameBoard.speed = speedFactor();
  dice = new DiceView(diceEl);
  gameBoard.mount(gameBoardEl);
  const cameras = document.querySelectorAll<HTMLButtonElement>('[data-camera]');
  const setCamera = (mode: string) => {
    gameBoardEl.classList.toggle('overhead', mode === 'top');
    cameras.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.camera === mode)));
  };
  try { if (localStorage.getItem('fxq_camera') === 'top') setCamera('top'); } catch { /* 隐私模式 */ }
  cameras.forEach(button => button.addEventListener('click', () => {
    const mode = button.dataset.camera!;
    setCamera(mode);
    try { localStorage.setItem('fxq_camera', mode); } catch { /* 隐私模式 */ }
  }));
  applySpeed();

  const speedSel = document.getElementById('speed-select') as HTMLSelectElement | null;
  speedSel?.addEventListener('change', () => setAnimSpeed(Number(speedSel.value)));

  // 手机摇一摇按钮：仅在手柄模式 / 触屏设备 + 对局中显示（桌面端隐藏）
  btnShake = document.createElement('button');
  btnShake.type = 'button';
  btnShake.id = 'btn-shake';
  btnShake.className = 'btn btn-ghost btn-shake hidden';
  btnShake.textContent = '📳 开启摇一摇';
  btnShake.addEventListener('click', () => void enableShake());
  btnRoll.parentElement?.appendChild(btnShake);

  lobby = mountTableLobby({
    root: lobbyRoot,
    game: 'fly',
    title: '飞行棋 · 多人联机',
    subtitle: '四色飞机 · 掷骰起飞 · 跳子撞机 · 航道近路 · 可选天气 · 先让 4 架飞机全部到达终点者获胜',
    accent: '#1f8ed6',
    seats: SEAT_ORDER.map((c) => ({ key: c, label: COLOR_META[c].name, color: COLOR_META[c].css })),
    minPlayers: 2,
    rules: flightRules,
    rulesHtml: RULES_HTML,
    onRoom: onLobbyRoom,
    onLeave: () => {
      if (!viewGame.classList.contains('hidden')) exitGame();
    },
  });

  (window as unknown as { __fxq?: unknown }).__fxq = {
    state: () => game,
    room: () => (roomInfo ? String(roomInfo.table) : null),
    lobby: () => lobby,
  };

  const params = new URLSearchParams(location.search);
  const auto = params.get('auto') === '1' && !params.has('control');
  await lobby.init({ joinInvite: !auto });
  if (auto && !lobby.room) await handleAutoStart();
}

/** 开发 / 分享 / 测试用：通过地址栏参数自动坐下、配电脑、开局，例如 ?auto=1&h=yellow&ai=hard,medium,easy&launch=six-only */
async function handleAutoStart(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const hRaw = q.get('h') ?? 'yellow';
  const allAi = hRaw === 'ai' || hRaw === 'all' || hRaw === 'none';
  const h = hRaw as ColorKey;
  if (!allAi && !SEAT_ORDER.includes(h)) return;
  const rawAi = (q.get('ai') ?? 'medium,medium,medium,medium').split(',').filter(Boolean);
  const levels = rawAi.map((x) => (DIFFS.includes(x as AIDifficulty) ? (x as AIDifficulty) : 'medium'));
  const rule: LaunchRule = q.get('launch') === 'five-or-six' ? 'five-or-six' : 'six-only';
  const wxParam = (q.get('weather') ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const weathers = WEATHER_KEYS.filter((k) => wxParam.includes(k));
  const stack = q.get('stack') === '1' || q.get('stack') === 'true';

  try {
    let tableId = Number(q.get('table'));
    if (!Number.isInteger(tableId) || tableId < 1 || tableId > 10) {
      const r = await fetch(new URL('/api/tables?game=fly', location.origin));
      const j = (await r.json().catch(() => ({}))) as { tables?: { table: number; occupied: number }[] };
      const empty = (j.tables ?? []).find((t) => t.occupied === 0);
      if (!empty) {
        lobby.setMsg('暂时没有空桌，请选择一桌加入或观战。');
        return;
      }
      tableId = empty.table;
    }
    // 先入座取得房主资格，单纯观战不能添加电脑。
    await lobby.sit(tableId, false);
    if (!lobby.room?.isHost) return;
    if (allAi) {
      if (!(await lobby.action('stand'))) return;
      let k = 0;
      for (const c of CLOCKWISE) {
        await lobby.action('set-ai', { seat: c, difficulty: levels[k % levels.length] ?? 'medium' });
        k++;
      }
    } else {
      await lobby.action('sit-seat', { seat: h });
      const idx = CLOCKWISE.indexOf(h);
      let k = 0;
      for (let step = 1; step <= 3 && k < levels.length; step++) {
        await lobby.action('set-ai', { seat: CLOCKWISE[(idx + step) % 4], difficulty: levels[k++] });
      }
    }
    const ranking = q.get('ranking') === 'all' ? 'all' : 'first';
    await lobby.action('set-rules', { rules: { launch: rule, weathers, stack, ranking } });
    await lobby.action('start');
  } catch (err) {
    console.error('[auto]', err);
  }
}

void boot();
