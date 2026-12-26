/**
 * AI 对战模拟：验证难度梯度与对局节奏。
 *   npx tsx tests/simulate.ts [gamesPerMatchup]
 */
import {
  applyMove,
  chooseMove,
  createGame,
  finishedCount,
  mulberry32,
  rollDice,
} from '../src/core';
import type { AIDifficulty, ColorKey, RuleConfig, SeatConfig } from '../src/core';

const ORDER: ColorKey[] = ['blue', 'green', 'red', 'yellow'];

function playGame(levels: AIDifficulty[], rules: RuleConfig, seed: number) {
  const rng = mulberry32(seed);
  const seats: SeatConfig[] = ORDER.map((color, i) => ({ color, kind: 'ai' as const, difficulty: levels[i] }));
  let st = createGame(seats, rules, ORDER[seed % 4]);
  let guard = 0;
  let captures = 0;
  while (st.phase !== 'game-over' && guard++ < 50000) {
    if (st.phase === 'await-roll') {
      st = rollDice(st, rng).state;
    } else {
      const mv = chooseMove(st, rng);
      captures += mv.captured.length;
      st = applyMove(st, mv, rng).state;
    }
  }
  const winnerIdx = st.players.findIndex((p) => p.color === st.winner);
  const finishers = st.players.map((p) => finishedCount(p));
  return { rolls: st.rollCount, winner: st.players[winnerIdx], over: st.phase === 'game-over', captures, finishers };
}

function runMatchup(label: string, levels: AIDifficulty[], games: number, rules: RuleConfig) {
  const wins: Record<string, number> = {};
  const progressSum: Record<string, number> = {};
  const count: Record<string, number> = {};
  let rollsSum = 0;
  let rollsMax = 0;
  let unfinished = 0;
  let captures = 0;
  for (let g = 0; g < games; g++) {
    // 轮换座位以抵消先后手差异
    const shifted = [...levels.slice(g % 4), ...levels.slice(0, g % 4)];
    const res = playGame(shifted, rules, 1000 + g * 7919);
    if (!res.over) unfinished++;
    rollsSum += res.rolls;
    rollsMax = Math.max(rollsMax, res.rolls);
    captures += res.captures;
    res.finishers.forEach((f, i) => {
      const lv = shifted[i];
      count[lv] = (count[lv] ?? 0) + 1;
      progressSum[lv] = (progressSum[lv] ?? 0) + f;
    });
    if (res.winner) wins[res.winner.difficulty ?? '?'] = (wins[res.winner.difficulty ?? '?'] ?? 0) + 1;
  }
  console.log(`\n== ${label}（${games} 局，出子规则=${rules.launch}，叠子=${rules.stack ? '开' : '关'}，天气=${(rules.weathers ?? []).join('/') || '无'}）==`);
  for (const lv of ['easy', 'medium', 'hard'] as AIDifficulty[]) {
    if (!count[lv]) continue;
    const winRate = ((wins[lv] ?? 0) / count[lv]) * 100;
    const avgFin = progressSum[lv] / count[lv];
    console.log(`  ${lv.padEnd(6)} 胜率 ${winRate.toFixed(1).padStart(5)}%   平均归位 ${avgFin.toFixed(2)}/4`);
  }
  console.log(
    `  平均掷骰 ${(rollsSum / games).toFixed(1)} 次/局，最长 ${rollsMax} 次，未结束 ${unfinished} 局，场均撞机 ${(captures / games).toFixed(1)} 次`,
  );
  return wins;
}

const games = Number(process.argv[2] ?? 120);
const R6: RuleConfig = { launch: 'six-only' };
const R56: RuleConfig = { launch: 'five-or-six' };
runMatchup('高级 vs 2×中级 vs 低级', ['hard', 'medium', 'medium', 'easy'], games, R6);
runMatchup('高级 vs 2×中级 vs 低级（5/6 出子）', ['hard', 'medium', 'medium', 'easy'], games, R56);
runMatchup('1 高级 vs 3 中级', ['hard', 'medium', 'medium', 'medium'], games, R6);
runMatchup('1 中级 vs 3 低级', ['medium', 'easy', 'easy', 'easy'], games, R6);
runMatchup('纯随机水平时长（4 低级）', ['easy', 'easy', 'easy', 'easy'], Math.min(games, 40), R6);
runMatchup('进阶：叠子 + 三种天气全开', ['hard', 'medium', 'medium', 'easy'], Math.min(games, 30), { launch: 'six-only', stack: true, weathers: ['rain', 'typhoon', 'thunder'] });
