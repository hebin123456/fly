/**
 * 电脑玩家 AI：
 *  - easy   低级：在合法走法中纯随机
 *  - medium 中级：贪心启发式（撞机 > 到终点 > 跳跃 > 起飞 > 推进），无风险意识
 *  - hard   高级：在贪心基础上加入「被撞风险评估」与更合理的收益权重
 */
import {
  DOOR_POS,
  FINISH_POS,
  LANE_START_POS,
  RING_LAST_POS,
  cellOfPos,
  isJumpPos,
  isRingPos,
  posOfCell,
} from './board';
import { finishedCount } from './engine';
import type { Rng } from './rng';
import type { ColorKey, GameState, Move, PlayerState } from './types';

interface SimPlane {
  color: ColorKey;
  id: number;
  status: 'hangar' | 'track' | 'finished';
  pos: number;
}

/** 模拟走完这一步之后，全部飞机的状态（用于高级 AI 的风险评估） */
function simulate(state: GameState, move: Move): SimPlane[] {
  const mover = state.players[state.turn];
  const planes: SimPlane[] = [];
  for (const p of state.players) {
    for (const pl of p.planes) planes.push({ color: p.color, id: pl.id, status: pl.status, pos: pl.pos });
  }
  for (const id of move.planeIds?.length ? move.planeIds : [move.planeId]) {
    const mine = planes.find((p) => p.color === mover.color && p.id === id)!;
    if (move.kind === 'launch') {
      mine.status = 'track';
      mine.pos = DOOR_POS;
    } else if (move.selfLost || move.weather?.home) {
      mine.status = 'hangar';
      mine.pos = -1;
    } else if (move.finished) {
      mine.status = 'finished';
      mine.pos = FINISH_POS;
    } else if (move.weather?.typhoonPos != null) {
      mine.pos = move.weather.typhoonPos;
    } else {
      mine.pos = move.finalPos;
    }
  }
  for (const cap of move.captured) {
    const v = planes.find((p) => p.color === cap.color && p.id === cap.planeId);
    if (v) {
      v.status = 'hangar';
      v.pos = -1;
    }
  }
  return planes;
}

/**
 * 对手下一次掷骰时，撞掉「我的这架外圈飞机」的概率（0~1）。
 * 考虑：对手某架在途飞机（含停在门口门垫上的）直接走到该格、或走到某跳跃格后 +4 刚好到该格。
 * 门垫（位置 0）与归位跑道上的飞机绝对安全，返回 0。
 */
function captureProbability(planes: SimPlane[], me: { color: ColorKey; pos: number }): number {
  if (!isRingPos(me.pos)) return 0; // 门垫 / 归位跑道不会被撞
  const myCell = cellOfPos(me.color, me.pos);
  let prob = 0;
  const colors = new Set(planes.map((p) => p.color));
  for (const oppColor of colors) {
    if (oppColor === me.color) continue;
    const oppPlanes = planes.filter((p) => p.color === oppColor);
    const target = posOfCell(oppColor, myCell); // 我在对手路线上的外圈位置
    if (target > RING_LAST_POS) continue; // 该格不在对手的路线上，对手永远走不到
    for (const op of oppPlanes) {
      if (op.status !== 'track' || op.pos >= LANE_START_POS) continue;
      for (let d = 1; d <= 6; d++) {
        const landing = op.pos + d;
        if (!isRingPos(landing)) continue;
        if (landing === target) {
          prob += 1 / 6;
        } else if (landing === target - 4 && isJumpPos(oppColor, landing)) {
          prob += 1 / 6; // 落在同色格/飞跃格后跳 4 格正好撞到
        }
      }
    }
  }
  return Math.min(prob, 1);
}

function pickBest(moves: Move[], score: (m: Move) => number): Move {
  let best = moves[0];
  let bestScore = -Infinity;
  for (const m of moves) {
    const s = score(m);
    if (s > bestScore) {
      bestScore = s;
      best = m;
    }
  }
  return best;
}

/** 走法实际落点（台风会把飞机吹到 random 格，用吹到的位置评估） */
function effectivePos(m: Move): number {
  return m.weather?.typhoonPos ?? m.finalPos;
}

/** 踩中天气带来的额外分（打雷最亏、下雨略亏、台风看运气） */
function weatherPenalty(m: Move): number {
  const w = m.weather;
  if (!w) return 0;
  if (w.home) return -170;
  if (w.paused) return -14;
  if (w.typhoonPos != null) return -8;
  return 0;
}

function scoreMedium(player: PlayerState, m: Move): number {
  let s = 0;
  const dest = effectivePos(m);
  const gain = m.kind === 'launch' ? 0 : dest - (m.fromPos ?? 0);
  s += gain * 0.8 + dest * 0.5;
  if (m.kind === 'launch') s += 24;
  if (m.runway) s += 44; // 走航道 a → b：跳过 11 格，价值很高
  else if (m.jumped) s += 18;
  if (m.captured.length > 0) {
    s += 70 * m.captured.length;
    for (const c of m.captured) s += 1.4 * c.pos;
  }
  if (m.selfLost) s -= 180; // 同归于尽 / 撞不过：整队回停机坪
  if (m.finished) s += 55 + 14 * finishedCount(player);
  s += weatherPenalty(m);
  return s;
}

function scoreHard(state: GameState, player: PlayerState, m: Move): number {
  let s = 0;
  const dest = effectivePos(m);
  const gain = m.kind === 'launch' ? 0 : dest - (m.fromPos ?? 0);
  s += gain * 1.0 + dest * 0.35;
  if (m.kind === 'launch') s += 40;
  if (m.runway) s += 46 + 1.0 * (dest - m.landingPos);
  else if (m.jumped) s += 26 + 1.0 * (dest - m.landingPos);
  if (m.captured.length > 0) {
    s += 105 * m.captured.length;
    for (const c of m.captured) s += 2.4 * c.pos;
  }
  if (m.selfLost) s -= 260; // 同归于尽 / 撞不过：整队回停机坪
  if (m.finished) s += 165 + 22 * finishedCount(player);
  s += weatherPenalty(m) * 1.2;

  // —— 走完之后的局面风险评估 ——
  const planes = simulate(state, m);
  let threatCost = 0;
  for (const p of planes) {
    if (p.color !== player.color || p.status !== 'track') continue;
    if (!isRingPos(p.pos)) {
      if (p.pos >= LANE_START_POS) s += 6; // 已在归位跑道：安全且接近终点
      continue; // 停在门口三角门垫上同样绝对安全
    }
    const prob = captureProbability(planes, { color: player.color, pos: p.pos });
    threatCost += prob * (38 + 1.5 * p.pos);
  }
  s -= threatCost;
  return s;
}

/** 为当前玩家（state.phase 必须为 'await-move'）选择一步走法 */
export function chooseMove(state: GameState, rng: Rng): Move {
  const moves = state.legalMoves;
  if (moves.length === 0) throw new Error('AI 没有可走的步');
  if (moves.length === 1) return moves[0];
  const player = state.players[state.turn];
  const level = player.difficulty ?? 'medium';

  if (level === 'easy') {
    return moves[Math.min(moves.length - 1, Math.floor(rng() * moves.length))];
  }
  if (level === 'medium') {
    return pickBest(moves, (m) => scoreMedium(player, m) + rng() * 9);
  }
  return pickBest(moves, (m) => scoreHard(state, player, m) + rng() * 3);
}
