/**
 * 飞行棋规则引擎（纯函数式：输入旧 state，返回新 state + 事件）。
 * 不依赖 DOM，可直接在 Node 服务端复用；状态可 JSON 序列化。
 *
 * 规则摘要：
 *  1. 每人 4 架飞机停在停机坪；先把 4 架全部送到终点（位置 56，直道第 6 格）者获胜。
 *  2. 出子：掷出 6 点（或按规则 5、6 点）可让一架飞机起飞到停机坪门口的「三角门垫」（位置 0，
 *     即棋盘上的本色圆盘 port）。门垫不在外圈上，所以起飞既不会撞走敌机、也不会被撞，且不触发跳跃。
 *  3. 掷出 6 点并走完后可再掷一次（可连续）。
 *  4. 从门垫出发走 1 步落到门口第一格（上一种颜色的三角格），走 2 步落到本色格；
 *     前进 d 格后若落点是自己颜色的外圈格 → 再前进 4 格（跳子，单次，不再连锁）。
 *     到达「直道门口」（外圈最后一格，位置 50）后停在门口、不再跳子。
 *  5. 飞机航道（a → b 近路）：落点是自己颜色的「航道入口格」（路线位置 18，如黄方 ring-8、蓝方 ring-21、
 *     红方 ring-47、绿方 ring-34）：
 *     - 走到 a 且 a 上有敌机：击落后就停在 a，不飞航道；
 *     - 走到 a 且 a 上无敌机：沿航道飞到 b（路线位置 30），飞过时只击落「航道与归位直道交汇格」（对方直道第 3 格）上的敌机；
 *       若飞到 b 时又撞掉敌机，则停在 b、不再跳；否则可以再跳一次本色格 +4；
 *     - 跳到 a：只飞到 b（交汇格同样撞机），不再跳；
 *     每一步的撞子都生效（同一架敌机只撞一次）。
 *  6. 归位直道没有跳子：带条纹的第 3 格只是普通停位（也是航道交汇格）。
 *  7. 直道里必须刚好走到最后一格（位置 56）才算到达；点数多出则按多余点数原路回退（反弹后也不跳）。
 *  8. 叠子与编队：同色飞机停在**外圈同一格或归位直道同一格**上会叠在一起，之后掷一次骰子整叠一起走
 *     （只有停机坪门口的门垫不编队，起飞必须一架一架来）。
 *  9. 撞机（外圈同一格、航道交汇格与入口）：攻方 n 架撞守方 m 架：
 *     - m ≤ n：攻方胜，守方全部回停机坪；
 *     - m = n + 1：同归于尽，攻守双方全部回停机坪（如 1 架撞 2 架、2 架撞 3 架）；
 *     - m ≥ n + 2：攻方撞不过，攻方全部回停机坪、守方不动（如 1 架撞 3 架）。
 * 10. 到达终点的棋子回到停机坪自己的机位并标上五角星（界面显示）。
 * 11. 叠子编队是可选规则（rules.stack，默认关闭）：开启后同色飞机在外圈同格或归位直道同格会叠在一起，
 *     掷一次骰子整叠一起走（门垫起飞仍是单架）；关闭时每架飞机各自单独走。
 * 12. 天气（可选规则 rules.weathers，默认全关）：只在「外圈 52 格」上随机出现，归位直道内不会生成；
 *     每种天气同时最多一个；每次轮到下一位玩家时有一定概率刷新（不频繁）；踩中或连续 3 回合无人踩中后消失：
 *     - 下雨 rain：停在该格上的己方飞机下一回合不能移动（暂停一回合；你仍可操作其它飞机）；
 *     - 台风 typhoon：走到该格的飞机被随机吹到外圈其它格（不会吹进直道）；
 *     - 打雷 thunder：走到该格的飞机被直接劈回停机坪。
 */
import {
  DOOR_POS,
  FINISH_POS,
  JUMP_STEP,
  LAST_TRACK_POS,
  LANE_JUMP_POS,
  RING_LAST_POS,
  RING_LEN,
  RUNWAY_CROSS_LANE,
  RUNWAY_END_POS,
  RUNWAY_START_POS,
  cellOfPos,
  isJumpPos,
  isRingPos,
  isRunwayStart,
  posToXY,
} from './board';
import type { Rng } from './rng';
import { WEATHER_KEYS } from './types';
import type {
  CaptureInfo,
  ColorKey,
  EngineResult,
  GameEvent,
  GameState,
  Move,
  MoveWeather,
  PlayerState,
  RuleConfig,
  SeatConfig,
  WeatherKey,
  WeatherState,
} from './types';

/** 出子所需的最小点数 */
export function launchThreshold(rules: RuleConfig): number {
  return rules.launch === 'five-or-six' ? 5 : 6;
}

/** 每次轮到下一位玩家时刷新天气的概率（不要特别频繁） */
export const WEATHER_SPAWN_CHANCE = 0.16;
export const WEATHER_DURATION_TURNS = 3;

/** 把规则里的可选字段规范成确定值（天气去重、非法值忽略） */
export function normalizeRules(rules: RuleConfig): Required<RuleConfig> {
  const weathers = Array.isArray(rules.weathers)
    ? WEATHER_KEYS.filter((k) => rules.weathers!.includes(k))
    : [];
  return {
    launch: rules.launch === 'five-or-six' ? 'five-or-six' : 'six-only',
    ranking: rules.ranking === 'all' ? 'all' : 'first',
    weathers,
    stack: !!rules.stack,
  };
}

function cloneState(state: GameState): GameState {
  return structuredClone(state);
}

function sortClockwiseFrom(seats: SeatConfig[], first: ColorKey): SeatConfig[] {
  const order: ColorKey[] = ['blue', 'green', 'red', 'yellow'];
  const start = order.indexOf(first);
  const rank = (c: ColorKey) => (order.indexOf(c) - start + 4) % 4;
  return [...seats].sort((a, b) => rank(a.color) - rank(b.color));
}

/**
 * 创建新对局。
 * @param seats      入座玩家（1~4 个，颜色不可重复）
 * @param rules      规则配置
 * @param firstColor 先手颜色；缺省为人类玩家，其次蓝色
 */
export function createGame(seats: SeatConfig[], rules: RuleConfig, firstColor?: ColorKey): GameState {
  if (seats.length < 2) throw new Error('至少需要 2 位玩家');
  const seen = new Set<ColorKey>();
  for (const s of seats) {
    if (seen.has(s.color)) throw new Error(`颜色重复入座: ${s.color}`);
    seen.add(s.color);
    if (s.kind === 'ai' && !s.difficulty) throw new Error('电脑玩家必须指定难度');
  }
  const human = seats.find((s) => s.kind === 'human');
  const ordered = sortClockwiseFrom(seats, firstColor ?? human?.color ?? 'blue');
  const players: PlayerState[] = ordered.map((s) => ({
    color: s.color,
    kind: s.kind,
    difficulty: s.difficulty,
    planes: [0, 1, 2, 3].map((id) => ({ id, color: s.color, status: 'hangar' as const, pos: -1 })),
  }));
  return {
    rules: normalizeRules(rules),
    players,
    turn: 0,
    phase: 'await-roll',
    dice: null,
    diceColor: null,
    sixStreak: 0,
    rollCount: 0,
    legalMoves: [],
    winner: null,
    standings: players.map(() => null),
    resigned: [],
    weathers: [],
    turnSerial: 0,
  };
}

/** 某外圈格上当前是否有天气（归位直道 / 门垫永远没有天气） */
export function weatherAt(state: GameState, cell: number): WeatherState | undefined {
  return state.weathers.find((w) => w.cell === cell);
}

/** 飞机当前是否因为下雨被暂停（本回合不能移动） */
export function isPlanePaused(state: GameState, plane: { pausedSerial?: number }): boolean {
  return plane.pausedSerial != null && plane.pausedSerial === state.turnSerial;
}

export function currentPlayer(state: GameState): PlayerState {
  return state.players[state.turn];
}

export function humanPlayer(state: GameState): PlayerState | undefined {
  return state.players.find((p) => p.kind === 'human');
}

/** 某颜色已到达终点的飞机数 */
export function finishedCount(player: PlayerState): number {
  return player.planes.filter((p) => p.status === 'finished').length;
}

/** 某颜色当前在外圈上的所有飞机（飞行中 + 叠子） */
function ringPlanesAt(state: GameState, excludeColor: ColorKey | null, cell: number) {
  const out: { color: ColorKey; planeId: number; pos: number }[] = [];
  for (const pl of state.players) {
    if (pl.color === excludeColor) continue;
    for (const plane of pl.planes) {
      if (plane.status !== 'track' || !isRingPos(plane.pos)) continue;
      if (cellOfPos(pl.color, plane.pos) === cell) {
        out.push({ color: pl.color, planeId: plane.id, pos: plane.pos });
      }
    }
  }
  return out;
}

/** 计算出在 landingPos 落地后能撞回停机坪的敌方飞机 */
function capturesAt(state: GameState, color: ColorKey, landingPos: number): CaptureInfo[] {
  // 只有外圈格可能撞子：门垫（位置 0）不在外圈上，归位跑道与终点是各颜色的专属格子
  if (!isRingPos(landingPos)) return [];
  const cell = cellOfPos(color, landingPos);
  return ringPlanesAt(state, color, cell).map((v) => ({ color: v.color, planeId: v.planeId, pos: v.pos }));
}

/** 找出停在某棋盘坐标上的敌机（飞机航道与归位直道的交汇格） */
function captureAtXY(state: GameState, excludeColor: ColorKey, x: number, y: number): CaptureInfo[] {
  const out: CaptureInfo[] = [];
  for (const pl of state.players) {
    if (pl.color === excludeColor) continue;
    for (const plane of pl.planes) {
      if (plane.status !== 'track') continue;
      const [px, py] = posToXY(pl.color, plane.pos);
      if (Math.abs(px - x) < 0.01 && Math.abs(py - y) < 0.01) {
        out.push({ color: pl.color, planeId: plane.id, pos: plane.pos });
      }
    }
  }
  return out;
}

/**
 * 撞机结果：攻方 attackers 架 撞 守方 defenders 架（defenders ≥ 1）：
 *  - 守方 ≤ 攻方：攻方胜，守方回停机坪（'win'）
 *  - 守方 = 攻方 + 1：同归于尽，攻守全部回停机坪（'trade'）
 *  - 守方 ≥ 攻方 + 2：攻方撞不过，攻方全部回停机坪、守方不动（'lose'）
 */
export type BattleOutcome = 'win' | 'trade' | 'lose';

export function battleOutcome(attackers: number, defenders: number): BattleOutcome | null {
  if (defenders <= 0) return null;
  if (defenders <= attackers) return 'win';
  if (defenders === attackers + 1) return 'trade';
  return 'lose';
}

function buildLaunchMove(planeId: number): Move {
  return {
    planeId,
    planeIds: [planeId],
    kind: 'launch',
    fromPos: null,
    landingPos: DOOR_POS,
    finalPos: DOOR_POS,
    jumped: false,
    runway: false,
    runwayJump: false,
    runwayBlocked: false,
    bounced: false,
    captured: [], // 起飞停在门口三角门垫上，不在外圈，不会撞人
    selfLost: false,
    finished: false,
    weather: null,
  };
}

/** 为台风吹飞挑选目标：只能落在该颜色外圈路线上的其它格（不会进直道），尽量避开敌机与其它天气格 */
function pickTyphoonTarget(
  state: GameState,
  color: ColorKey,
  excludeCell: number,
  rng: Rng,
): { cell: number; pos: number } | null {
  const enemyCells = new Set<number>();
  const weatherCells = new Set<number>(state.weathers.map((w) => w.cell));
  for (const pl of state.players) {
    if (pl.color === color) continue;
    for (const plane of pl.planes) {
      if (plane.status === 'track' && isRingPos(plane.pos)) enemyCells.add(cellOfPos(pl.color, plane.pos));
    }
  }
  const safe: { cell: number; pos: number }[] = [];
  const all: { cell: number; pos: number }[] = [];
  for (let pos = 1; pos <= RING_LAST_POS; pos++) {
    const cell = cellOfPos(color, pos);
    if (cell === excludeCell) continue;
    const item = { cell, pos };
    all.push(item);
    if (!enemyCells.has(cell) && !weatherCells.has(cell)) safe.push(item);
  }
  const pool = safe.length ? safe : all;
  if (!pool.length) return null;
  const idx = Math.max(0, Math.min(pool.length - 1, Math.floor(rng() * pool.length)));
  return pool[idx];
}

/** 本次走法最终停在天气格上时，计算触发的天气效果（不改动 state，移除天气在 applyMove 里做） */
function triggerWeather(
  state: GameState,
  color: ColorKey,
  movingIds: number[],
  finalPos: number,
  rng: Rng,
): MoveWeather | null {
  if (!isRingPos(finalPos)) return null; // 门垫、归位直道、终点不会有天气
  const cell = cellOfPos(color, finalPos);
  const w = weatherAt(state, cell);
  if (!w) return null;
  if (w.kind === 'rain') {
    // 停在该格上的全部己方飞机（本次走来的 + 原本就在的）下一回合暂停
    const player = state.players.find((p) => p.color === color);
    const ids = new Set<number>(movingIds);
    for (const p of player?.planes ?? []) {
      if (p.status === 'track' && p.pos === finalPos) ids.add(p.id);
    }
    return { kind: 'rain', cell, planeIds: [...ids], paused: true, home: false, typhoonCell: null, typhoonPos: null };
  }
  if (w.kind === 'thunder') {
    return { kind: 'thunder', cell, planeIds: [...movingIds], paused: false, home: true, typhoonCell: null, typhoonPos: null };
  }
  const target = pickTyphoonTarget(state, color, cell, rng);
  return {
    kind: 'typhoon',
    cell,
    planeIds: [...movingIds],
    paused: false,
    home: false,
    typhoonCell: target?.cell ?? null,
    typhoonPos: target?.pos ?? null,
  };
}

function buildAdvanceMove(
  state: GameState,
  player: PlayerState,
  planeIds: number[],
  fromPos: number,
  dice: number,
  rng: Rng,
): Move {
  const raw = fromPos + dice;
  const bounced = raw > FINISH_POS;
  const landingPos = bounced ? FINISH_POS - (raw - FINISH_POS) : raw;
  let finalPos = landingPos;
  let jumped = false;
  let runway = false;
  let runwayJump = false;
  let runwayBlocked = false;
  let selfLost = false;

  // 同一架敌机只撞一次
  const captured: CaptureInfo[] = [];
  const seen = new Set<string>();
  const addDefenders = (list: CaptureInfo[]) => {
    for (const c of list) {
      const key = `${c.color}-${c.planeId}`;
      if (!seen.has(key)) {
        seen.add(key);
        captured.push(c);
      }
    }
  };
  const n = planeIds.length;
  const color = player.color;

  /** 在外圈位置 p 撞机：返回结果（'none' 表示没敌机），并按结果记录被击落的敌机 */
  const fightRing = (p: number): 'none' | BattleOutcome => {
    if (!isRingPos(p)) return 'none';
    const def = capturesAt(state, color, p);
    const res = battleOutcome(n, def.length);
    if (!res) return 'none';
    if (res !== 'lose') addDefenders(def);
    return res;
  };
  /** 航道 × 对面归位直道交汇格撞机 */
  const fightCross = (): 'none' | BattleOutcome => {
    const crossColor = RUNWAY_CROSS_LANE[color];
    const [cx, cy] = posToXY(crossColor, LANE_JUMP_POS);
    const def = captureAtXY(state, color, cx, cy);
    const res = battleOutcome(n, def.length);
    if (!res) return 'none';
    if (res !== 'lose') addDefenders(def);
    return res;
  };

  if (isRunwayStart(color, landingPos)) {
    // ① 走到航道入口 a
    const atA = fightRing(landingPos);
    if (atA === 'win') {
      runwayBlocked = true; // 击落入口敌机 → 停在 a，不能飞航道
    } else if (atA === 'trade' || atA === 'lose') {
      selfLost = true; // 同归于尽 / 撞不过：整队回停机坪
    } else {
      // ② a 无敌机：沿航道飞到 b（前进 12 格，跳过 11 格）
      finalPos = RUNWAY_END_POS;
      jumped = true;
      runway = true;
      const atCross = fightCross();
      if (atCross === 'trade' || atCross === 'lose') {
        selfLost = true;
      } else {
        const atB = fightRing(RUNWAY_END_POS);
        if (atB !== 'none') {
          finalPos = RUNWAY_END_POS;
          if (atB === 'trade' || atB === 'lose') selfLost = true;
        } else {
          // b 无敌机：再跳一次本色格 +4
          finalPos = Math.min(RUNWAY_END_POS + JUMP_STEP, FINISH_POS);
          runwayJump = finalPos !== RUNWAY_END_POS;
          const atJump = fightRing(finalPos);
          if (atJump === 'trade' || atJump === 'lose') selfLost = true;
        }
      }
    }
  } else if (isJumpPos(color, landingPos)) {
    const jumpTo = Math.min(landingPos + JUMP_STEP, FINISH_POS);
    jumped = jumpTo !== landingPos;
    finalPos = jumpTo;
    if (isRunwayStart(color, jumpTo)) {
      // ③ 跳到 a：若入口撞机失败，动画和结算都止于入口。
      const atA = fightRing(RUNWAY_START_POS);
      if (atA === 'trade' || atA === 'lose') {
        selfLost = true;
      } else {
        runway = true;
        finalPos = RUNWAY_END_POS;
        const atCross = fightCross();
        if (atCross === 'trade' || atCross === 'lose') {
          selfLost = true;
        } else {
          const atB = fightRing(RUNWAY_END_POS);
          if (atB === 'trade' || atB === 'lose') selfLost = true;
        }
      }
    } else {
      const atJump = fightRing(finalPos);
      if (atJump === 'trade' || atJump === 'lose') selfLost = true;
    }
  } else {
    // 普通前进（含直道内回退）
    const atLanding = fightRing(finalPos);
    if (atLanding === 'trade' || atLanding === 'lose') selfLost = true;
  }

  const weather = selfLost ? null : triggerWeather(state, color, planeIds, finalPos, rng);
  return {
    planeId: planeIds[0],
    planeIds,
    kind: 'advance',
    fromPos,
    landingPos,
    finalPos,
    jumped,
    runway,
    runwayJump,
    runwayBlocked,
    bounced,
    captured,
    selfLost,
    finished: !selfLost && finalPos === FINISH_POS,
    weather,
  };
}

/** 根据 state.dice 计算当前玩家的全部合法走法 */
export function computeLegalMoves(state: GameState, rng: Rng = Math.random): Move[] {
  const player = state.players[state.turn];
  const dice = state.dice;
  if (dice == null || state.phase === 'game-over' || state.standings.includes(player.color)) return [];
  const moves: Move[] = [];
  if (dice >= launchThreshold(state.rules)) {
    const hangarPlane = player.planes.find((p) => p.status === 'hangar');
    if (hangarPlane) moves.push(buildLaunchMove(hangarPlane.id));
  }
  const stackEnabled = !!state.rules.stack;
  for (const plane of player.planes) {
    if (plane.status !== 'track') continue;
    if (isPlanePaused(state, plane)) continue; // 下雨暂停一回合：这架飞机本回合不能动
    // 叠子编队：规则开启时，停在外圈或归位直道同一格的同色飞机可以叠在一起整队走
    // （只有停机坪门口的三角门垫不编队，起飞必须一架一架来）；被雨淋停的飞机不参与编队
    let group = [plane.id];
    if (stackEnabled && plane.pos !== DOOR_POS) {
      group = player.planes
        .filter((p) => p.status === 'track' && p.pos === plane.pos && !isPlanePaused(state, p))
        .map((p) => p.id);
    }
    if (group.some((id) => id < plane.id)) continue; // 这一叠（或这架）在前面已经生成过走法
    moves.push(buildAdvanceMove(state, player, group, plane.pos, dice, rng));
  }
  return moves;
}

/**
 * 每次轮到下一位玩家时尝试刷新一处天气：
 * - 只会在外圈 1..52 格上生成，绝不在归位直道 / 门垫 / 终点；
 * - 每种天气同时最多一个；
 * - 避开有飞机停留的格与已有天气的格；
 * - 概率 WEATHER_SPAWN_CHANCE，保证不会特别频繁。
 */
function maybeSpawnWeather(state: GameState, rng: Rng, events: GameEvent[]): void {
  const kinds = state.rules.weathers ?? [];
  if (!kinds.length) return;
  if (rng() >= WEATHER_SPAWN_CHANCE) return;
  const active = new Set<WeatherKey>(state.weathers.map((w) => w.kind));
  const candidates = kinds.filter((k) => !active.has(k));
  if (!candidates.length) return;
  const blocked = new Set<number>(state.weathers.map((w) => w.cell));
  for (const pl of state.players) {
    for (const plane of pl.planes) {
      if (plane.status === 'track' && isRingPos(plane.pos)) blocked.add(cellOfPos(pl.color, plane.pos));
    }
  }
  const cells: number[] = [];
  for (let cell = 1; cell <= RING_LEN; cell++) if (!blocked.has(cell)) cells.push(cell);
  if (!cells.length) return;
  const kind = candidates[Math.min(candidates.length - 1, Math.floor(rng() * candidates.length))];
  const cell = cells[Math.min(cells.length - 1, Math.floor(rng() * cells.length))];
  const weather: WeatherState = { kind, cell, turnsLeft: WEATHER_DURATION_TURNS };
  state.weathers.push(weather);
  events.push({ type: 'weather-spawn', weather });
}

/** 每跨过一个座位都推进序号，保证即使有人完赛，雨停仍对应下一次自己的回合。 */
function nextPlayer(state: GameState, events: GameEvent[], rng: Rng): void {
  state.sixStreak = 0;
  do {
    state.turn = (state.turn + 1) % state.players.length;
    state.turnSerial += 1;
  } while (state.standings.includes(currentPlayer(state).color));
  state.phase = 'await-roll';
  events.push({ type: 'turn', color: state.players[state.turn].color });
  // 一次换人只结算一个实际回合。先为旧天气计时，再刷新，避免新天气少算一回合。
  for (const weather of state.weathers) {
    weather.turnsLeft -= 1;
    if (weather.turnsLeft === 0) events.push({ type: 'weather-expire', weather });
  }
  // 刷新时暂时保留刚到期的种类和位置，避免同一次换人时原地重生。
  maybeSpawnWeather(state, rng, events);
  state.weathers = state.weathers.filter(w => w.turnsLeft > 0);
}

function endRace(state: GameState, events: GameEvent[]): void {
  state.phase = 'game-over';
  state.legalMoves = [];
  state.sixStreak = 0;
  state.winner = state.standings[0]!;
  events.push({ type: 'win', color: state.winner });
}

/** 只剩一位未定名次时直接结算，不让最后一人独自掷骰。 */
function settleLast(state: GameState, events: GameEvent[]): boolean {
  const remaining = state.players.filter(p => !state.standings.includes(p.color));
  if (remaining.length !== 1) return false;
  state.standings[state.standings.indexOf(null)] = remaining[0].color;
  endRace(state, events);
  return true;
}

/** 全排名模式的认输只退出本人的比赛，不改变其他玩家已经取得的名次。 */
export function resignRace(state: GameState, seat: ColorKey, rng: Rng = Math.random): EngineResult {
  if (state.phase === 'game-over' || state.rules.ranking !== 'all' || state.standings.includes(seat)) {
    throw new Error('无法认输');
  }
  const next = cloneState(state);
  const player = next.players.find(p => p.color === seat);
  if (!player) throw new Error('座位无效');
  next.resigned.push(seat);
  next.standings[next.standings.lastIndexOf(null)] = seat;
  const hadPlanes = player.planes.some(p => p.status === 'track');
  for (const plane of player.planes) {
    if (plane.status !== 'track') continue;
    plane.status = 'hangar';
    plane.pos = -1;
    delete plane.pausedSerial;
  }
  const events: GameEvent[] = [];
  if (!settleLast(next, events)) {
    if (currentPlayer(next).color === seat) {
      next.legalMoves = [];
      nextPlayer(next, events, rng);
    } else if (hadPlanes && next.phase === 'await-move') {
      // 对手掷骰后有人认输，原先可能撞机的走法必须按清场后的棋盘重算。
      next.legalMoves = computeLegalMoves(next, rng);
    }
  }
  events.unshift({ type: 'resign', seat, winner: next.winner });
  return { state: next, events };
}

/** 不能移动时：6 点保留掷骰权（再掷），否则轮到下一位 */
function passTurn(state: GameState, events: GameEvent[], rng: Rng): void {
  const player = state.players[state.turn];
  if (state.dice === 6) {
    state.sixStreak += 1;
    state.phase = 'await-roll';
    events.push({ type: 'extra-roll', color: player.color });
  } else {
    nextPlayer(state, events, rng);
  }
}

/** 掷骰子（仅 phase === 'await-roll' 时合法） */
export function rollDice(state: GameState, rng: Rng): EngineResult {
  if (state.phase !== 'await-roll') throw new Error(`当前阶段不能掷骰子: ${state.phase}`);
  const next = cloneState(state);
  const player = next.players[next.turn];
  const dice = Math.min(6, Math.max(1, 1 + Math.floor(rng() * 6)));
  const events: GameEvent[] = [{ type: 'roll', color: player.color, dice }];

  next.dice = dice;
  next.diceColor = player.color;
  next.rollCount += 1;
  next.legalMoves = computeLegalMoves(next, rng);

  if (next.legalMoves.length > 0) {
    next.phase = 'await-move';
  } else {
    events.push({ type: 'no-moves', color: player.color });
    passTurn(next, events, rng);
  }
  return { state: next, events };
}

/** 比较走法的 JSON 数据，允许字段顺序不同，不接受额外字段或隐式类型转换。 */
function sameMoveData(expected: unknown, actual: unknown): boolean {
  if (actual === expected) return true;
  if (!expected || !actual || typeof expected !== 'object' || typeof actual !== 'object') return false;
  if (Array.isArray(expected) !== Array.isArray(actual)) return false;
  const keys = Object.keys(expected);
  return keys.length === Object.keys(actual).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(actual, key)
    && sameMoveData((expected as Record<string, unknown>)[key], (actual as Record<string, unknown>)[key])
  );
}

/** 起飞可自选仍在停机坪的飞机；撞机、终点、天气等结果只取自引擎。 */
function resolveMove(state: GameState, submitted: Move): Move | undefined {
  if (!submitted || !Number.isInteger(submitted.planeId)) return;
  const id = submitted.planeId;
  if (submitted.kind === 'launch') {
    if (state.players[state.turn].planes[id]?.status !== 'hangar') return;
    if (!state.legalMoves.some(m => m.kind === 'launch')) return;
    const launch = buildLaunchMove(id);
    return sameMoveData(launch, submitted) ? launch : undefined;
  }
  return state.legalMoves.find(m => m.planeId === id && sameMoveData(m, submitted));
}

/** 执行一步合法走法 */
export function applyMove(state: GameState, submitted: Move, rng: Rng = Math.random): EngineResult {
  if (state.phase !== 'await-move') throw new Error(`当前阶段不能走子: ${state.phase}`);
  const move = resolveMove(state, submitted);
  if (!move) throw new Error('非法的走法');

  const next = cloneState(state);
  const player = next.players[next.turn];
  const events: GameEvent[] = [];
  const planeIds = move.planeIds;

  if (move.kind === 'launch') {
    for (const id of planeIds) {
      const p = player.planes[id];
      p.status = 'track';
      p.pos = DOOR_POS;
      delete p.pausedSerial;
    }
  } else if (move.selfLost) {
    // 同归于尽 / 撞不过：攻方整队回停机坪
    for (const id of planeIds) {
      const p = player.planes[id];
      if (p) {
        p.status = 'hangar';
        p.pos = -1;
      }
    }
  } else if (move.finished) {
    for (const id of planeIds) {
      const p = player.planes[id];
      p.status = 'finished';
      p.pos = FINISH_POS;
    }
  } else {
    for (const id of planeIds) player.planes[id].pos = move.finalPos;
  }

  for (const cap of move.captured) {
    const victimPlayer = next.players.find((p) => p.color === cap.color);
    const victim = victimPlayer?.planes[cap.planeId];
    if (victim && victim.status === 'track') {
      victim.status = 'hangar';
      victim.pos = -1;
    }
  }

  // 天气结算：踩中后天气消失；再应用对应效果
  const hit = move.weather;
  if (hit && !move.selfLost) {
    next.weathers = next.weathers.filter((w) => !(w.kind === hit.kind && w.cell === hit.cell));
    if (hit.home) {
      // 打雷：直接劈回停机坪
      for (const id of hit.planeIds) {
        const p = player.planes[id];
        if (p) {
          p.status = 'hangar';
          p.pos = -1;
        }
      }
      events.push({ type: 'weather-thunder', weather: hit, color: player.color });
    } else if (hit.typhoonPos != null) {
      // 台风：随机吹到外圈另一格
      for (const id of hit.planeIds) {
        const p = player.planes[id];
        if (p && p.status === 'track') p.pos = hit.typhoonPos;
      }
      events.push({ type: 'weather-typhoon', weather: hit, color: player.color });
    } else if (hit.paused) {
      // 下雨：停在该格的己方飞机下一回合（下一个自己的回合）暂停
      const serial = next.turnSerial + next.players.length;
      for (const id of hit.planeIds) {
        const p = player.planes[id];
        if (p && p.status === 'track') p.pausedSerial = serial;
      }
      events.push({ type: 'weather-rain', weather: hit, color: player.color });
    }
  }

  events.push({ type: 'move', color: player.color, move });
  next.legalMoves = [];

  const finished = finishedCount(player);
  if (finished === player.planes.length) {
    const index = next.standings.indexOf(null);
    next.standings[index] = player.color;
    if (next.rules.ranking === 'all') {
      events.push({ type: 'rank', color: player.color, place: index + 1 });
      if (!settleLast(next, events)) nextPlayer(next, events, rng);
    } else {
      endRace(next, events);
    }
  } else if (next.dice === 6) {
    next.sixStreak += 1;
    next.phase = 'await-roll';
    events.push({ type: 'extra-roll', color: player.color });
  } else {
    nextPlayer(next, events, rng);
  }
  return { state: next, events };
}

/** 动画段落：walk = 逐格走，jump = 本色格 +4 / 飞跃，runway = 沿飞机航道直飞 a → b */
export interface MoveLeg {
  pos: number;
  kind: 'walk' | 'jump' | 'runway';
}

/**
 * 走法对应的动画段落（不含起点，含最终落点）。
 * 航道走法可能产生两段额外动作：跳到 a → 飞到 b，或飞到 b → 再跳一次。
 */
export function moveLegs(move: Move): MoveLeg[] {
  if (move.kind === 'launch') return [{ pos: DOOR_POS, kind: 'walk' }];
  const from = move.fromPos ?? 0;
  const legs: MoveLeg[] = [];
  if (move.bounced) {
    // 先走到终点（FINISH_POS），再按多余点数原路反弹到 landingPos
    for (let p = from + 1; p <= FINISH_POS; p++) legs.push({ pos: p, kind: 'walk' });
    for (let p = FINISH_POS - 1; p >= move.landingPos; p--) legs.push({ pos: p, kind: 'walk' });
  } else {
    for (let p = from + 1; p <= move.landingPos; p++) legs.push({ pos: p, kind: 'walk' });
  }
  if (move.runway) {
    if (move.landingPos === RUNWAY_START_POS) {
      // 走到 a → 飞到 b →（未被撞机打断时）再跳一次 +4
      legs.push({ pos: RUNWAY_END_POS, kind: 'runway' });
      if (move.runwayJump) legs.push({ pos: move.finalPos, kind: 'jump' });
    } else {
      // 跳到 a → 飞到 b，到此为止
      legs.push({ pos: RUNWAY_START_POS, kind: 'jump' });
      legs.push({ pos: RUNWAY_END_POS, kind: 'runway' });
    }
  } else if (move.jumped) {
    legs.push({ pos: move.finalPos, kind: 'jump' });
  }
  return legs;
}

/** 走法对应的路线位置序列（供测试与落点提示使用，不含起点，含最终落点） */
export function movePath(move: Move): number[] {
  return moveLegs(move).map((leg) => leg.pos);
}

/** 便捷方法：当前玩家是否是人类 */
export function isHumanTurn(state: GameState): boolean {
  return currentPlayer(state).kind === 'human';
}

/** 当前玩家持有的、处于指定状态的飞机列表 */
export function planesWithStatus(player: PlayerState, status: 'hangar' | 'track' | 'finished') {
  return player.planes.filter((p) => p.status === status);
}

export { FINISH_POS, LAST_TRACK_POS };
