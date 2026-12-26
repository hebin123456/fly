/**
 * 电脑玩家 AI：
 *  - easy   低级：在合法走法中纯随机
 *  - medium 中级：贪心启发式（撞机 > 到终点 > 跳跃 > 起飞 > 推进），无风险意识
 *  - hard   高级：在贪心基础上加入「被撞风险评估」与更合理的收益权重
 */
import { LANE_START_POS } from './board';
import { applyMove, computeLegalMoves, finishedCount } from './engine';
import type { Rng } from './rng';
import type { GameState, Move, PlayerState } from './types';

/**
 * 估计走完后每架飞机在下一圈存活的概率。按对手、点数各算一次，
 * 直接采用引擎的撞机结果，包含叠子、入口拦截和航道交汇格。
 * 各对手独立评估，不模拟中途棋盘变化，也不消耗真实对局的随机数。
 */
function threatCost(state: GameState, move: Move): number {
  const noSpawn = () => 0.99;
  const after = applyMove(state, move, noSpawn).state;
  const me = after.players[state.turn];
  const survival = me.planes.map(() => 1);
  for (let offset = 1; offset < after.players.length; offset++) {
    const turn = (state.turn + offset) % after.players.length;
    const turnSerial = state.turnSerial + offset;
    const risk = me.planes.map(() => 0);
    for (let dice = 1; dice <= 6; dice++) {
      const replies = computeLegalMoves({ ...after, turn, turnSerial, dice }, noSpawn);
      const threatened = new Set<number>();
      for (const reply of replies) {
        for (const hit of reply.captured) {
          if (hit.color === me.color) threatened.add(hit.planeId);
        }
      }
      for (const id of threatened) risk[id]++;
    }
    for (const p of me.planes) survival[p.id] *= 1 - risk[p.id] / 6;
  }
  return me.planes.reduce((cost, p) => {
    if (p.status !== 'track') return cost;
    const laneBonus = p.pos >= LANE_START_POS ? 6 : 0;
    return cost + (1 - survival[p.id]) * (38 + 1.5 * p.pos) - laneBonus;
  }, 0);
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

  return s - threatCost(state, m);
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
