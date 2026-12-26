/**
 * 规则引擎单元测试：npx tsx tests/engine.test.ts
 */
import assert from 'node:assert/strict';
import {
  ALL_COLORS,
  DOOR_POS,
  DOOR_SPOTS,
  FINISH_POS,
  LANE_ATTACH_CELL,
  LANE_JUMP_POS,
  LANE_START_POS,
  LAST_TRACK_POS,
  RING_LAST_POS,
  RING_LEN,
  RING_SPOTS,
  RING_START_POS,
  RING_STEPS,
  RUNWAY_CELLS,
  RUNWAY_CROSS_LANE,
  RUNWAY_END_POS,
  RUNWAY_FLY_STEPS,
  RUNWAY_START_POS,
  TAKEOFF_CELL,
  WEATHER_SPAWN_CHANCE,
  weatherAt,
  isPlanePaused,
  U,
  applyMove,
  battleOutcome,
  cellOfPos,
  chooseMove,
  createGame,
  finishSlotXY,
  finishedCount,
  isJumpPos,
  isRingPos,
  isRunwayStart,
  launchThreshold,
  movePath,
  mulberry32,
  posAngle,
  posOfCell,
  posToXY,
  ringColor,
  resignRace,
  rollDice,
  yardSlotXY,
} from '../src/core';
import type { ColorKey, GameState, RuleConfig, SeatConfig } from '../src/core';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

/** 返回一个必定掷出 d 点的 rng（rollDice 用 1+floor(rng*6)） */
const fixed = (d: number) => () => (d - 1 + 0.5) / 6;

const RULES_6: RuleConfig = { launch: 'six-only' };
const RULES_56: RuleConfig = { launch: 'five-or-six' };
const RULES_STACK: RuleConfig = { launch: 'six-only', stack: true };

function twoPlayers(rules: RuleConfig = RULES_6, start: ColorKey = 'blue'): GameState {
  const seats: SeatConfig[] = [
    { color: 'blue', kind: 'human' },
    { color: 'red', kind: 'ai', difficulty: 'medium' },
  ];
  return createGame(seats, rules, start);
}

/** 把某颜色第 idx 架飞机直接摆到外圈/跑道位置（测试夹具） */
function place(state: GameState, color: ColorKey, idx: number, pos: number): void {
  const p = state.players.find((pl) => pl.color === color)!;
  const plane = p.planes[idx];
  plane.status = 'track';
  plane.pos = pos;
}

console.log('board geometry');
test('外圈 52 格；每种颜色的路线经过 50 个外圈格；门口门垫（位置 0）不在外圈上', () => {
  assert.equal(Object.keys(RING_SPOTS).length, 52);
  assert.equal(RING_LEN, 52);
  assert.equal(DOOR_POS, 0);
  assert.equal(RING_START_POS, 1);
  assert.equal(RING_STEPS, 50);
  assert.equal(RING_LAST_POS, 50);
  assert.equal(LANE_START_POS, 51);
  assert.equal(FINISH_POS, 56);
  assert.equal(LAST_TRACK_POS, 55);
  assert.equal(LANE_JUMP_POS, 53);
  assert.equal(isRingPos(DOOR_POS), false);
  assert.equal(isRingPos(LANE_START_POS), false);
  const prevColor: Record<ColorKey, ColorKey> = { blue: 'yellow', green: 'blue', red: 'green', yellow: 'red' };
  for (const color of ALL_COLORS) {
    const cells = new Set<number>();
    for (let pos = RING_START_POS; pos <= RING_LAST_POS; pos++) cells.add(cellOfPos(color, pos));
    assert.equal(cells.size, RING_STEPS);
    // 门口第一格（位置 1）：紧挨门垫的三角格，颜色是本色之前的那个颜色（例如黄方出门第一步是红格）
    assert.equal(TAKEOFF_CELL[color], cellOfPos(color, RING_START_POS));
    assert.equal(ringColor(TAKEOFF_CELL[color]), prevColor[color]);
    // 再走 1 步（位置 2）才是本色格
    assert.equal(ringColor(cellOfPos(color, 2)), color);
    // 路线最后一个外圈格就是归位跑道入口格
    assert.equal(cellOfPos(color, RING_LAST_POS), LANE_ATTACH_CELL[color]);
    // 本色格在偶数位置 2、6、10 … 50，但直道门口（50）不跳；归位直道也没有跳跃
    for (let pos: number = RING_START_POS; pos <= RING_LAST_POS; pos++) {
      assert.equal(isJumpPos(color, pos), pos !== RING_LAST_POS && ringColor(cellOfPos(color, pos)) === color);
      assert.equal(isJumpPos(color, pos), pos >= 2 && (pos - RING_START_POS) % 4 === 1 && pos !== RING_LAST_POS);
      assert.equal(posOfCell(color, cellOfPos(color, pos)), pos);
    }
    assert.equal(isJumpPos(color, RING_LAST_POS), false, '直道门口不跳');
    assert.equal(isJumpPos(color, 46), true, '最后一个可跳的本色格 46 起跳到门口 50');
    for (let pos: number = LANE_START_POS; pos <= LAST_TRACK_POS; pos++) {
      assert.equal(isJumpPos(color, pos), false, '归位直道没有跳子');
    }
  }
  // 各色门口第一格（外圈格号）：黄=43（红格）、蓝=4（黄格）、绿=17（蓝格）、红=30（绿格）
  assert.deepEqual(TAKEOFF_CELL, { yellow: 43, blue: 4, green: 17, red: 30 });
  assert.deepEqual(LANE_ATTACH_CELL, { blue: 1, green: 14, red: 27, yellow: 40 });
});

test('门口门垫坐标与棋盘 SVG 的 port 圆盘一致（三角区域圆心）', () => {
  const expect: Record<ColorKey, [number, number]> = {
    yellow: [14.8, 120.8],
    blue: [329.7, 14.8],
    red: [120.8, 435.7],
    green: [435.7, 329.7],
  };
  for (const color of ALL_COLORS) {
    const [x, y] = DOOR_SPOTS[color];
    assert.ok(Math.abs(x - expect[color][0]) < 0.05 && Math.abs(y - expect[color][1]) < 0.05, `${color} 门垫坐标偏差: ${x},${y}`);
    assert.deepEqual(posToXY(color, DOOR_POS), DOOR_SPOTS[color]);
  }
});

test('坐标：所有路线位置与停机位、终点位都在棋盘内且互不重叠', () => {
  const seen = new Map<string, string>();
  const put = (x: number, y: number, tag: string) => {
    const key = `${Math.round(x)},${Math.round(y)}`;
    assert.ok(seen.get(key) === undefined || seen.get(key) === tag, `重叠: ${tag} vs ${seen.get(key)} at ${key}`);
    seen.set(key, tag);
    assert.ok(x >= 0 && x <= 450.5 && y >= 0 && y <= 450.5, `越界: ${tag} ${x},${y}`);
  };
  for (const color of ALL_COLORS) {
    for (let pos = 0; pos <= LAST_TRACK_POS; pos++) {
      const [x, y] = posToXY(color, pos);
      // 外圈格是四种颜色共用的，按物理格去重；门垫和归位跑道是各颜色独有的
      const tag =
        pos === DOOR_POS ? `door-${color}` : isRingPos(pos) ? `ring-cell-${cellOfPos(color, pos)}` : `lane-${color}-${pos}`;
      put(x, y, tag);
      assert.ok(Number.isFinite(posAngle(color, pos)));
    }
    for (let s = 0; s < 4; s++) put(...finishSlotXY(color, s), `finish-${color}-${s}`);
  }
  for (const color of ALL_COLORS) for (let s = 0; s < 4; s++) put(...yardSlotXY(color, s), `yard-${color}-${s}`);
});

console.log('setup');
test('createGame：按顺时针排序且人类先手；颜色重复/无难度会报错', () => {
  const s = createGame(
    [
      { color: 'green', kind: 'ai', difficulty: 'easy' },
      { color: 'yellow', kind: 'human' },
      { color: 'red', kind: 'ai', difficulty: 'hard' },
    ],
    RULES_6,
  );
  assert.deepEqual(s.players.map((p) => p.color), ['yellow', 'green', 'red']);
  assert.equal(s.players[0].kind, 'human');
  assert.equal(s.phase, 'await-roll');
  assert.throws(() => createGame([{ color: 'blue', kind: 'human' }, { color: 'blue', kind: 'ai', difficulty: 'easy' }], RULES_6));
  assert.throws(() => createGame([{ color: 'blue', kind: 'human' }, { color: 'red', kind: 'ai' }], RULES_6));
  assert.equal(launchThreshold(RULES_6), 6);
  assert.equal(launchThreshold(RULES_56), 5);
});

console.log('launch rule');
test('仅 6 点出子：掷 5 无棋可走直接轮转；掷 6 可起飞到门口门垫并可再掷', () => {
  let st = twoPlayers(RULES_6);
  let r = rollDice(st, fixed(5));
  st = r.state;
  assert.equal(st.legalMoves.length, 0);
  assert.equal(st.turn, 1, '5 点不能出子 → 轮到红方');
  assert.equal(st.phase, 'await-roll');
  assert.ok(r.events.some((e) => e.type === 'no-moves'));

  st = twoPlayers(RULES_6);
  r = rollDice(st, fixed(6));
  st = r.state;
  assert.equal(st.phase, 'await-move');
  assert.equal(st.legalMoves.length, 1);
  assert.equal(st.legalMoves[0].kind, 'launch');
  const after = applyMove(st, st.legalMoves[0]).state;
  assert.equal(after.players[0].planes[0].status, 'track');
  assert.equal(after.players[0].planes[0].pos, DOOR_POS);
  assert.equal(after.turn, 0, '掷出 6 点走完后仍是蓝方');
  assert.equal(after.phase, 'await-roll');
});

test('掷出出子点数时，起飞口、外圈和直道上的飞机与新机都能选', () => {
  for (const pos of [DOOR_POS, 3, 52]) {
    for (const dice of [5, 6]) {
      const st = twoPlayers(dice === 5 ? RULES_56 : RULES_6);
      place(st, 'blue', 2, pos);
      const next = rollDice(st, fixed(dice)).state;
      const launch = next.legalMoves.find(m => m.kind === 'launch')!;
      const advance = next.legalMoves.find(m => m.kind === 'advance')!;
      assert.equal(advance.planeId, 2);
      const launched = applyMove(next, launch).state.players[0].planes;
      assert.equal(launched[2].pos, pos);
      assert.equal(launched[0].pos, DOOR_POS);
      const advanced = applyMove(next, advance).state.players[0].planes;
      assert.equal(advanced[0].status, 'hangar');
      assert.equal(advanced[2].pos, advance.finalPos);
    }
  }
});

test('5 或 6 点出子：掷 5 可起飞', () => {
  let st = twoPlayers(RULES_56);
  const r = rollDice(st, fixed(5));
  st = r.state;
  assert.equal(st.phase, 'await-move');
  assert.equal(st.legalMoves.length, 1);
  assert.equal(st.legalMoves[0].kind, 'launch');
  const after = applyMove(st, st.legalMoves[0]).state;
  assert.equal(after.players[0].planes[0].pos, DOOR_POS);
  assert.equal(after.turn, 1, '只有 6 点才连投');
});

console.log('movement / jump / finish');
test('同色格跳 4 格（单次，不连锁）；非本色格正常停', () => {
  const st = twoPlayers();
  place(st, 'blue', 0, 3);
  const mv = rollDice(st, fixed(3)).state.legalMoves[0];
  assert.equal(mv.landingPos, 6);
  assert.equal(mv.finalPos, 10, '落在本色格 → 跳 4 格到 10');
  assert.equal(mv.jumped, true);
  assert.deepEqual(movePath(mv), [4, 5, 6, 10]);

  // 落点不是本色：pos 3 + 2 = 5（外圈第 8 格 = 黄色）不跳
  const st2 = twoPlayers();
  place(st2, 'blue', 0, 3);
  const r2 = rollDice({ ...st2, phase: 'await-roll', dice: null }, fixed(2));
  const mv2 = r2.state.legalMoves[0];
  assert.equal(mv2.landingPos, 5);
  assert.equal(mv2.finalPos, 5);
  assert.equal(mv2.jumped, false);
});

test('从门口门垫出发：掷 1 落到门口第一格（他色，不跳）；掷 2 落到本色格跳 4 格', () => {
  let st = twoPlayers();
  place(st, 'blue', 0, DOOR_POS);
  let r = rollDice(st, fixed(1));
  let mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, RING_START_POS);
  assert.equal(mv.finalPos, 1, '门口第一格不是本色格 → 不跳、正常停在这一格');
  assert.equal(mv.jumped, false);
  assert.equal(cellOfPos('blue', 1), TAKEOFF_CELL.blue);
  assert.notEqual(ringColor(TAKEOFF_CELL.blue), 'blue');
  assert.deepEqual(movePath(mv), [1]);

  st = twoPlayers();
  place(st, 'blue', 0, DOOR_POS);
  r = rollDice(st, fixed(2));
  mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, 2);
  assert.equal(mv.finalPos, 6);
  assert.equal(mv.jumped, true);
  assert.deepEqual(movePath(mv), [1, 2, 6]);
});

test('到直道门口（pos 50）不能再跳：直接落到门口或跳子落到门口都停在门口', () => {
  // ① 直接落到门口：蓝 pos 48 + 2 = 50（本色格，但直道门口不跳）
  let st = twoPlayers();
  place(st, 'blue', 0, 48);
  let r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(2));
  let mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, RING_LAST_POS);
  assert.equal(mv.finalPos, RING_LAST_POS);
  assert.equal(mv.jumped, false);
  assert.equal(mv.finished, false);
  assert.deepEqual(movePath(mv), [49, 50]);

  // ② 跳子落到门口：蓝 pos 43 + 3 = 46（本色）→ 跳 4 格到 50，停在门口不再跳
  st = twoPlayers();
  place(st, 'blue', 0, 43);
  r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, 46);
  assert.equal(mv.finalPos, RING_LAST_POS);
  assert.equal(mv.jumped, true);
  assert.equal(mv.finished, false);
  assert.deepEqual(movePath(mv), [44, 45, 46, 50]);
});

test('飞机航道（a → b 近路）：四色航道都是前进 12 格、跳过 11 格，两端均为本色格', () => {
  assert.deepEqual(RUNWAY_CELLS, {
    yellow: { from: 8, to: 20 },
    blue: { from: 21, to: 33 },
    red: { from: 47, to: 7 },
    green: { from: 34, to: 46 },
  });
  assert.equal(RUNWAY_START_POS, 18);
  assert.equal(RUNWAY_END_POS, 30);
  assert.equal(RUNWAY_FLY_STEPS, 12);
  for (const color of ALL_COLORS) {
    const { from, to } = RUNWAY_CELLS[color];
    // 航道两端圆点都是本色格，从入口沿顺时针飞 12 格正好到出口（跳过中间 11 格）
    assert.equal(ringColor(from), color);
    assert.equal(ringColor(to), color);
    assert.equal((to - from + RING_LEN) % RING_LEN, RUNWAY_FLY_STEPS);
    // 换算到各自路线位置：入口统一是 18、出口统一是 30
    assert.equal(posOfCell(color, from), RUNWAY_START_POS);
    assert.equal(posOfCell(color, to), RUNWAY_END_POS);
    assert.equal(cellOfPos(color, RUNWAY_START_POS), from);
    assert.equal(cellOfPos(color, RUNWAY_END_POS), to);
    assert.equal(isRunwayStart(color, RUNWAY_START_POS), true);
    assert.equal(isRunwayStart(color, RUNWAY_END_POS), false);
    // 航道两端点坐标就是这两个外圈圆点的坐标（落在 SVG 虚线航道两端）
    assert.deepEqual(posToXY(color, RUNWAY_START_POS), RING_SPOTS[from]);
    assert.deepEqual(posToXY(color, RUNWAY_END_POS), RING_SPOTS[to]);
  }
});

test('落到航道入口 a：沿飞机航道直飞到 b（+12 格），代替普通跳子，并撞走 b 上的敌机', () => {
  // 蓝方航道 21 → 33（路线位置 18 → 30）：从位置 15 掷 3 落到 18
  const st = twoPlayers();
  place(st, 'blue', 0, 15);
  const redPos = posOfCell('red', cellOfPos('blue', RUNWAY_END_POS));
  place(st, 'red', 0, redPos);
  const r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  const mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, RUNWAY_START_POS);
  assert.equal(mv.finalPos, RUNWAY_END_POS);
  assert.equal(mv.finalPos - mv.landingPos, 12);
  assert.equal(mv.jumped, true);
  assert.equal(mv.runway, true);
  assert.equal(mv.runwayJump, false, '飞到 b 时撞掉敌机 → 不能再跳');
  assert.deepEqual(movePath(mv), [16, 17, 18, 30]);
  assert.equal(mv.captured.length, 1);
  assert.deepEqual(mv.captured[0], { color: 'red', planeId: 0, pos: redPos });
  const after = applyMove(r.state, mv).state;
  assert.equal(after.players[0].planes[0].pos, RUNWAY_END_POS);
  assert.equal(after.players.find((p) => p.color === 'red')!.planes[0].status, 'hangar');
});

test('走到 a：飞到 b 后未撞机则再跳一次 +4；跳后落点上的敌机照常被撞', () => {
  let st = twoPlayers();
  place(st, 'blue', 0, 15);
  let r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  let mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, RUNWAY_START_POS);
  assert.equal(mv.finalPos, RUNWAY_END_POS + 4);
  assert.equal(mv.runway, true);
  assert.equal(mv.runwayJump, true);
  assert.equal(mv.captured.length, 0);
  assert.deepEqual(movePath(mv), [16, 17, 18, 30, 34]);

  // 跳后落点（b+4）有敌机 → 照常撞掉，但不再继续跳
  st = twoPlayers();
  place(st, 'blue', 0, 15);
  const victimPos = posOfCell('red', cellOfPos('blue', RUNWAY_END_POS + 4));
  place(st, 'red', 0, victimPos);
  r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  mv = r.state.legalMoves[0];
  assert.equal(mv.finalPos, RUNWAY_END_POS + 4);
  assert.equal(mv.runwayJump, true);
  assert.equal(mv.captured.length, 1);
  assert.equal(mv.captured[0].color, 'red');
});

test('非入口的本色格仍跳 4 格；出口格只普通跳；跳到入口 a 则只飞到 b（不再跳）', () => {
  // 1) 蓝 pos 19 + 3 = 22（本色、非航道入口）→ 普通跳 4 格到 26
  let st = twoPlayers();
  place(st, 'blue', 0, 19);
  let r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  let mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, 22);
  assert.equal(mv.finalPos, 26);
  assert.equal(mv.jumped, true);
  assert.equal(mv.runway, false);

  // 2) 蓝 pos 27 + 3 = 30（航道出口格，也是本色格）→ 普通跳 4 格到 34
  st = twoPlayers();
  place(st, 'blue', 0, 27);
  r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, 30);
  assert.equal(mv.finalPos, 34);
  assert.equal(mv.jumped, true);
  assert.equal(mv.runway, false);

  // 3) 蓝 pos 11 + 3 = 14（本色格）→ 跳 4 格正好落到航道入口 18 → 沿航道飞到 b（30），但不再跳
  st = twoPlayers();
  place(st, 'blue', 0, 11);
  r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, 14);
  assert.equal(mv.finalPos, RUNWAY_END_POS);
  assert.equal(mv.jumped, true);
  assert.equal(mv.runway, true);
  assert.equal(mv.runwayJump, false);
  assert.deepEqual(movePath(mv), [12, 13, 14, 18, 30]);

  // 跳到 a 再飞到 b，b 上的敌机照常被撞，但仍停在 b
  st = twoPlayers();
  place(st, 'blue', 0, 11);
  place(st, 'red', 0, posOfCell('red', cellOfPos('blue', RUNWAY_END_POS)));
  r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  mv = r.state.legalMoves[0];
  assert.equal(mv.finalPos, RUNWAY_END_POS);
  assert.equal(mv.runwayJump, false);
  assert.equal(mv.captured.length, 1);
  assert.equal(mv.captured[0].color, 'red');
});

test('走到 a 时击落入口处敌机 → 停在 a，不飞航道', () => {
  const st = twoPlayers();
  place(st, 'blue', 0, 15);
  place(st, 'red', 0, posOfCell('red', cellOfPos('blue', RUNWAY_START_POS)));
  const r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  const mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, RUNWAY_START_POS);
  assert.equal(mv.finalPos, RUNWAY_START_POS);
  assert.equal(mv.runway, false);
  assert.equal(mv.runwayBlocked, true);
  assert.equal(mv.jumped, false);
  assert.equal(mv.captured.length, 1);
  assert.equal(mv.captured[0].color, 'red');
  assert.deepEqual(movePath(mv), [16, 17, 18]);
  const after = applyMove(r.state, mv).state;
  assert.equal(after.players[0].planes[0].pos, RUNWAY_START_POS);
  assert.equal(after.players.find((p) => p.color === 'red')!.planes[0].status, 'hangar');
});

test('只有航道与归位直道交汇格（对方直道第 3 格）上的敌机会被击落', () => {
  // 几何：蓝方航道（棋盘下方横线 y=12.5U）与红方归位直道（x=8.5U）交汇于 home-red-3
  assert.deepEqual(RUNWAY_CROSS_LANE, { yellow: 'green', green: 'yellow', red: 'blue', blue: 'red' });
  assert.equal(RUNWAY_CROSS_LANE.blue, 'red');
  assert.deepEqual(posToXY('red', LANE_JUMP_POS), [8.5 * U, 12.5 * U]);

  // ① 蓝机走航道：红机停在交汇格 home-red-3（红方路线位置 53）→ 被击落，之后仍可再跳
  let st = twoPlayers();
  place(st, 'blue', 0, 15);
  place(st, 'red', 0, LANE_JUMP_POS);
  const r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  const mv = r.state.legalMoves[0];
  assert.equal(mv.runway, true);
  assert.equal(mv.finalPos, RUNWAY_END_POS + 4);
  assert.equal(mv.runwayJump, true, '交汇格撞机不打断飞到 b 之后再跳');
  assert.equal(mv.captured.length, 1);
  assert.equal(mv.captured[0].color, 'red');
  assert.equal(mv.captured[0].pos, LANE_JUMP_POS);

  // ② 跳到 a 的走法也会击落交汇格敌机，但只停在 b
  st = twoPlayers();
  place(st, 'blue', 0, 11);
  place(st, 'red', 0, LANE_JUMP_POS);
  const r2 = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  const mv2 = r2.state.legalMoves[0];
  assert.equal(mv2.runway, true);
  assert.equal(mv2.finalPos, RUNWAY_END_POS);
  assert.equal(mv2.runwayJump, false);
  assert.equal(mv2.captured.length, 1);

  // ③ 被跳过的外圈格上停着红机 → 不会被击落
  st = twoPlayers();
  place(st, 'blue', 0, 15);
  place(st, 'red', 0, posOfCell('red', cellOfPos('blue', RUNWAY_START_POS + 2)));
  const r3 = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  const mv3 = r3.state.legalMoves[0];
  assert.equal(mv3.runway, true);
  assert.equal(mv3.captured.length, 0, '航道跳过的 11 个外圈格不会撞机');
});

test('归位直道没有跳跃：落在带条纹的第 3 格 53 就停在 53', () => {
  assert.equal(LANE_JUMP_POS, 53);
  assert.equal(LANE_START_POS, 51);
  const st = twoPlayers();
  place(st, 'blue', 0, 51);
  const r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(2));
  const mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, 53);
  assert.equal(mv.finalPos, 53);
  assert.equal(mv.jumped, false);
  assert.equal(mv.finished, false);
  const after = applyMove(r.state, mv).state;
  assert.equal(after.players[0].planes[0].status, 'track');
  assert.equal(after.players[0].planes[0].pos, 53);
  assert.equal(finishedCount(after.players[0]), 0);
});

test('直道门口：掷 6 刚好到达（50+6=56）；2 后再 5 多出 1 格 → 退回一格到 55', () => {
  // ① 直道门口掷 6：50 + 6 = 56 刚好到达
  let st = twoPlayers();
  place(st, 'blue', 0, RING_LAST_POS);
  let r = rollDice(st, fixed(6));
  let mv = r.state.legalMoves.find((m) => m.kind === 'advance')!; // 6 点还有「起飞」走法，这里选在途那架前进
  assert.equal(mv.landingPos, FINISH_POS);
  assert.equal(mv.finalPos, FINISH_POS);
  assert.equal(mv.finished, true);
  assert.equal(mv.jumped, false);
  const after = applyMove(r.state, mv).state;
  assert.equal(after.players[0].planes[0].status, 'finished');
  assert.equal(after.players[0].planes[0].pos, FINISH_POS);
  assert.equal(finishedCount(after.players[0]), 1);

  // ② 门口先掷 2 走到 52，再掷 5：52 + 5 = 57，超出终点 1 格 → 退回 1 格停在 55
  st = twoPlayers();
  place(st, 'blue', 0, RING_LAST_POS);
  r = rollDice(st, fixed(2));
  const after2 = applyMove(r.state, r.state.legalMoves[0]).state;
  assert.equal(after2.players[0].planes[0].pos, 52);
  st = twoPlayers();
  place(st, 'blue', 0, 52);
  r = rollDice(st, fixed(5));
  mv = r.state.legalMoves[0];
  assert.equal(mv.bounced, true);
  assert.equal(mv.landingPos, 55);
  assert.equal(mv.finalPos, 55);
  assert.equal(mv.finished, false);
  assert.deepEqual(movePath(mv), [53, 54, 55, 56, 55]);
});

test('直道里必须刚好到达，点数多出则原路回退（回退后也不跳）', () => {
  // 55 + 2 = 57 → 回退到 55
  let st = twoPlayers();
  place(st, 'blue', 0, 55);
  let r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(2));
  let mv = r.state.legalMoves[0];
  assert.equal(mv.bounced, true);
  assert.equal(mv.landingPos, 55);
  assert.equal(mv.finalPos, 55);
  assert.equal(mv.finished, false);
  assert.deepEqual(movePath(mv), [56, 55]);

  // 55 + 3 = 58 → 回退到 54
  st = twoPlayers();
  place(st, 'blue', 0, 55);
  r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(3));
  mv = r.state.legalMoves[0];
  assert.equal(mv.finalPos, 54);
  assert.equal(mv.bounced, true);
  assert.equal(mv.jumped, false);
  assert.deepEqual(movePath(mv), [56, 55, 54]);

  // 55 + 5 = 60 → 回退到 52（直道第 2 格；直道不跳）
  st = twoPlayers();
  place(st, 'blue', 0, 55);
  r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(5));
  mv = r.state.legalMoves[0];
  assert.equal(mv.landingPos, 52);
  assert.equal(mv.bounced, true);
  assert.equal(mv.jumped, false);
  assert.equal(mv.finalPos, 52);
  assert.equal(mv.finished, false);
  assert.deepEqual(movePath(mv), [56, 55, 54, 53, 52]);
});

test('55 + 1 = 56 到达终点；4 架全部到达即获胜', () => {
  const st = twoPlayers();
  const players = st.players;
  // 先让 3 架已到达终点
  players[0].planes[0].status = 'finished';
  players[0].planes[0].pos = FINISH_POS;
  players[0].planes[1].status = 'finished';
  players[0].planes[1].pos = FINISH_POS;
  players[0].planes[2].status = 'finished';
  players[0].planes[2].pos = FINISH_POS;
  place(st, 'blue', 3, 55);
  const r = rollDice(st, fixed(1));
  assert.equal(r.state.legalMoves.length, 1);
  const res = applyMove(r.state, r.state.legalMoves[0]);
  assert.equal(res.state.phase, 'game-over');
  assert.equal(res.state.winner, 'blue');
  assert.ok(res.events.some((e) => e.type === 'win' && e.color === 'blue'));
});

console.log('ranking');
function race(count = 4): GameState {
  return createGame(
    ALL_COLORS.slice(0, count).map(color => ({ color, kind: 'ai', difficulty: 'medium' })),
    { ...RULES_6, ranking: 'all' }, 'blue',
  );
}

function finishWithSix(st: GameState) {
  const actor = st.players[st.turn];
  for (const p of actor.planes.slice(0, 3)) {
    p.status = 'finished';
    p.pos = FINISH_POS;
  }
  place(st, actor.color, 3, FINISH_POS - 6);
  const rolled = rollDice(st, fixed(6)).state;
  return applyMove(rolled, rolled.legalMoves[0], fixed(6));
}

test('不指定排名方式时第一位完赛即结束', () => {
  const st = createGame(race().players, RULES_6);
  assert.equal(st.rules.ranking, 'first');
  const { state } = finishWithSix(st);
  assert.equal(state.phase, 'game-over');
  assert.deepEqual(state.standings, ['blue', null, null, null]);
});

test('四人全排名：完赛不连投，跳过已完赛的座位，最后一人自动定名次', () => {
  const first = finishWithSix(race());
  assert.deepEqual(first.state.standings, ['blue', null, null, null]);
  assert.equal(first.state.turn, 1);
  assert.equal(first.state.phase, 'await-roll');
  assert.equal(first.state.winner, null);
  assert.ok(first.events.some(e => e.type === 'rank' && e.place === 1));
  assert.ok(!first.events.some(e => e.type === 'win' || e.type === 'extra-roll'));
  const second = finishWithSix(first.state);
  let st = second.state;
  assert.equal(st.turn, 2);
  // 模拟红方淋雨。即使跨过蓝、绿两席，仍应在下一个红方回合暂停。
  st.players[2].planes[0].pausedSerial = st.turnSerial + 4;
  st = rollDice(st, fixed(1)).state;
  st = rollDice(st, fixed(1)).state;
  assert.equal(st.turn, 2);
  assert.ok(isPlanePaused(st, st.players[2].planes[0]));
  const final = finishWithSix(st);
  assert.deepEqual(final.state.standings, ['blue', 'green', 'red', 'yellow']);
  assert.equal(final.state.phase, 'game-over');
  assert.equal(final.state.winner, 'blue');
  assert.equal(final.events.filter(e => e.type === 'win').length, 1);
});

test('认输清理在途飞机及撞机选项，保留当前玩家掷骰，名次从后往前排', () => {
  let st = race();
  place(st, 'blue', 0, 3);
  place(st, 'red', 0, posOfCell('red', cellOfPos('blue', 5)));
  st = rollDice(st, fixed(2)).state;
  assert.equal(st.legalMoves[0].captured.length, 1);
  const next = resignRace(st, 'red').state;
  assert.equal(next.legalMoves[0].captured.length, 0);
  assert.equal(next.dice, 2);
  assert.deepEqual(next.standings, [null, null, null, 'red']);
  assert.throws(() => resignRace(next, 'red'));
  const after = resignRace(next, 'blue').state;
  assert.equal(after.turn, 1);
  assert.equal(after.legalMoves.length, 0);
  assert.equal(after.phase, 'await-roll');
  const final = finishWithSix(after).state;
  assert.deepEqual(final.standings, ['green', 'yellow', 'blue', 'red']);
  assert.equal(final.winner, 'green');
});

test('首位完赛后其他人认输不改变冠军', () => {
  const st = finishWithSix(race()).state;
  assert.throws(() => resignRace(st, 'blue'));
  const next = resignRace(st, 'yellow').state;
  const end = resignRace(next, 'green').state;
  assert.deepEqual(end.standings, ['blue', 'red', 'green', 'yellow']);
  assert.equal(end.winner, 'blue');
});

test('两到四名电脑在天气与叠子开启时都能决出完整名次', () => {
  for (const count of [2, 3, 4]) {
    let st = race(count);
    st.rules.weathers = ['rain', 'typhoon', 'thunder'];
    st.rules.stack = true;
    const rng = mulberry32(902 + count);
    for (let i = 0; i < 10000 && st.phase !== 'game-over'; i++) {
      assert.ok(!st.standings.includes(st.players[st.turn].color));
      st = st.phase === 'await-roll' ? rollDice(st, rng).state : applyMove(st, chooseMove(st, rng), rng).state;
    }
    assert.equal(st.phase, 'game-over');
    assert.equal(st.winner, st.standings[0]);
    assert.deepEqual(new Set(st.standings), new Set(st.players.map(p => p.color)));
    assert.equal(st.players.filter(p => finishedCount(p) === 4).length, count - 1);
  }
});

console.log('capture');
test('撞子：落在敌机所在格 → 敌机回停机坪；跳跃后的落点同样生效', () => {
  // 蓝 pos 3 + 2 = 5（外圈第 8 格 = 黄色，不跳）；红放在同一格
  let st = twoPlayers();
  place(st, 'blue', 0, 3);
  const redPos = posOfCell('red', cellOfPos('blue', 5));
  place(st, 'red', 0, redPos);
  const r = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(2));
  const mv = r.state.legalMoves[0];
  assert.equal(mv.finalPos, 5);
  assert.equal(mv.captured.length, 1);
  assert.deepEqual(mv.captured[0], { color: 'red', planeId: 0, pos: redPos });
  const after = applyMove(r.state, mv).state;
  const red = after.players.find((p) => p.color === 'red')!;
  assert.equal(red.planes[0].status, 'hangar');
  assert.equal(red.planes[0].pos, -1);

  // 跳子后撞人：蓝 pos 4 + 2 → 落 6（本色）→ 跳 10（外圈第 13 格）；红放在那里
  st = twoPlayers();
  place(st, 'blue', 0, 4);
  place(st, 'red', 0, posOfCell('red', cellOfPos('blue', 10)));
  const r2 = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(2));
  const mv2 = r2.state.legalMoves[0];
  assert.equal(mv2.finalPos, 10);
  assert.equal(mv2.captured.length, 1);
  assert.equal(mv2.captured[0].color, 'red');
});

test('起飞走法可以指定任意一架停机坪上的己方飞机', () => {
  const st = twoPlayers();
  const r = rollDice(st, fixed(6));
  const launch = r.state.legalMoves.find((m) => m.kind === 'launch')!;
  assert.equal(launch.planeId, 0);
  const custom = { ...launch, planeId: 2, planeIds: [2] };
  const after = applyMove(r.state, custom).state;
  assert.equal(after.players[0].planes[2].status, 'track');
  assert.equal(after.players[0].planes[0].status, 'hangar');
});

test('起飞停在门口三角门垫（不在外圈）：起飞不撞人、停在门垫上的飞机也不会被撞', () => {
  // 红机停在外圈「蓝方起飞格」上，蓝方起飞后停在门垫：红机不受影响
  let st = twoPlayers();
  place(st, 'red', 0, posOfCell('red', TAKEOFF_CELL.blue));
  const r = rollDice(st, fixed(6));
  const launch = r.state.legalMoves.find((m) => m.kind === 'launch')!;
  assert.ok(launch);
  assert.equal(launch.jumped, false);
  assert.equal(launch.landingPos, DOOR_POS);
  assert.equal(launch.finalPos, DOOR_POS);
  assert.equal(launch.captured.length, 0, '门垫不在外圈，起飞不撞人');
  const after = applyMove(r.state, launch).state;
  assert.equal(after.players[0].planes[0].pos, DOOR_POS);
  assert.deepEqual(posToXY('blue', after.players[0].planes[0].pos), DOOR_SPOTS.blue);
  assert.equal(after.players.find((p) => p.color === 'red')!.planes[0].status, 'track', '外圈起飞格上的红机不受影响');

  // 蓝机停在门垫上：红机走到外圈「蓝方起飞格」也撞不到它
  st = twoPlayers();
  place(st, 'blue', 0, DOOR_POS);
  place(st, 'red', 0, 25);
  st.turn = 1; // 轮到红方
  const r2 = rollDice(st, fixed(2));
  const mv = r2.state.legalMoves[0];
  assert.equal(mv.finalPos, 27);
  assert.equal(cellOfPos('red', 27), TAKEOFF_CELL.blue);
  assert.equal(mv.captured.length, 0, '门垫上的蓝机不在外圈，不会被撞');
  const after2 = applyMove(r2.state, mv).state;
  assert.equal(after2.players[0].planes[0].status, 'track');
  assert.equal(after2.players[0].planes[0].pos, DOOR_POS);

  // 蓝机从门垫走 1 步：落到门口第一格（外圈第 4 格，黄色三角格，非本色不跳），撞走停在那里的红机
  st = twoPlayers();
  place(st, 'blue', 0, DOOR_POS);
  place(st, 'red', 0, posOfCell('red', TAKEOFF_CELL.blue));
  const r3 = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(1));
  const mv3 = r3.state.legalMoves[0];
  assert.equal(mv3.landingPos, RING_START_POS);
  assert.equal(cellOfPos('blue', RING_START_POS), TAKEOFF_CELL.blue);
  assert.equal(mv3.finalPos, 1);
  assert.equal(mv3.jumped, false);
  assert.equal(mv3.captured.length, 1);
  assert.equal(mv3.captured[0].color, 'red');

  // 从门垫走 2 步落到本色格 → 跳 4 格到 6，撞走跳后落点上的红机
  st = twoPlayers();
  place(st, 'blue', 0, DOOR_POS);
  place(st, 'red', 0, posOfCell('red', cellOfPos('blue', 6)));
  const r4 = rollDice({ ...st, phase: 'await-roll', dice: null }, fixed(2));
  const mv4 = r4.state.legalMoves[0];
  assert.equal(mv4.landingPos, 2);
  assert.equal(mv4.finalPos, 6);
  assert.equal(mv4.jumped, true);
  assert.equal(mv4.captured.length, 1);
  assert.equal(mv4.captured[0].color, 'red');
});

test('同色叠子（开启叠子规则）在外圈同格编队：掷一次骰子整叠一起走；门垫不编队', () => {
  // 蓝方两架叠在 pos 3，另一架在 pos 1；掷 2：叠子(0,1) 整队 3→5，plane 2 单独 1→3
  let st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, 3);
  place(st, 'blue', 1, 3);
  place(st, 'blue', 2, 1);
  let r = rollDice(st, fixed(2));
  assert.equal(r.state.legalMoves.length, 2, '叠子只生成一个走法');
  const stackMove = r.state.legalMoves.find((m) => m.planeIds.join() === '0,1')!;
  assert.ok(stackMove);
  assert.equal(stackMove.planeId, 0);
  assert.equal(stackMove.finalPos, 5);
  const after = applyMove(r.state, stackMove).state;
  const blue = after.players[0];
  assert.equal(blue.planes[0].pos, 5);
  assert.equal(blue.planes[1].pos, 5);
  assert.equal(blue.planes[2].pos, 1);
  const singleMove = r.state.legalMoves.find((m) => m.planeIds.join() === '2')!;
  assert.equal(applyMove(r.state, singleMove).state.players[0].planes[2].pos, 3);

  // 两架都停在门口门垫（pos 0）时各自单走，不编队
  st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, DOOR_POS);
  place(st, 'blue', 1, DOOR_POS);
  r = rollDice(st, fixed(2));
  assert.equal(r.state.legalMoves.length, 2);
  assert.ok(r.state.legalMoves.every((m) => m.planeIds.length === 1));
});

test('撞机人数规则：1 撞 1 胜；1 撞 2 同归于尽；1 撞 3 撞不过；多打少同理', () => {
  // 直接验证判定表
  assert.equal(battleOutcome(1, 1), 'win');
  assert.equal(battleOutcome(1, 2), 'trade');
  assert.equal(battleOutcome(1, 3), 'lose');
  assert.equal(battleOutcome(2, 1), 'win');
  assert.equal(battleOutcome(2, 3), 'trade');
  assert.equal(battleOutcome(2, 4), 'lose');
  assert.equal(battleOutcome(3, 4), 'trade');
  assert.equal(battleOutcome(3, 2), 'win');
  assert.equal(battleOutcome(1, 0), null);

  const targetCellOf = () => posOfCell('red', cellOfPos('blue', 5)); // 蓝 3 + 2 = 5 落点

  // 1 vs 2：同归于尽，蓝机与两架红机都回停机坪
  let st = twoPlayers();
  place(st, 'blue', 0, 3);
  place(st, 'red', 0, targetCellOf());
  place(st, 'red', 1, targetCellOf());
  let r = rollDice(st, fixed(2));
  assert.equal(r.state.legalMoves.length, 1);
  let mv = r.state.legalMoves[0];
  assert.equal(mv.finalPos, 5);
  assert.equal(mv.captured.length, 2);
  assert.equal(mv.selfLost, true);
  let after = applyMove(r.state, mv).state;
  assert.equal(after.players[0].planes[0].status, 'hangar');
  assert.equal(after.players.find((p) => p.color === 'red')!.planes[0].status, 'hangar');
  assert.equal(after.players.find((p) => p.color === 'red')!.planes[1].status, 'hangar');

  // 1 vs 3：撞不过，蓝机回停机坪，三架红机原地不动
  st = twoPlayers();
  place(st, 'blue', 0, 3);
  place(st, 'red', 0, targetCellOf());
  place(st, 'red', 1, targetCellOf());
  place(st, 'red', 2, targetCellOf());
  r = rollDice(st, fixed(2));
  mv = r.state.legalMoves[0];
  assert.equal(mv.captured.length, 0);
  assert.equal(mv.selfLost, true);
  after = applyMove(r.state, mv).state;
  assert.equal(after.players[0].planes[0].status, 'hangar');
  const red = after.players.find((p) => p.color === 'red')!;
  assert.equal(red.planes.filter((p) => p.status === 'track' && p.pos === targetCellOf()).length, 3, '守方三架原地不动');

  // 2 vs 1：两架蓝机编队撞 1 架红机 → 攻方胜，红机回停机坪，两架蓝机都留在落点
  st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, 3);
  place(st, 'blue', 1, 3);
  place(st, 'red', 0, targetCellOf());
  r = rollDice(st, fixed(2));
  assert.equal(r.state.legalMoves.length, 1);
  mv = r.state.legalMoves[0];
  assert.equal(mv.captured.length, 1);
  assert.equal(mv.selfLost, false);
  after = applyMove(r.state, mv).state;
  assert.equal(after.players[0].planes[0].pos, 5);
  assert.equal(after.players[0].planes[1].pos, 5);
  assert.equal(after.players.find((p) => p.color === 'red')!.planes[0].status, 'hangar');
});

console.log('turn flow');
test('非 6 点走完后轮到下一位；掷 6 连投', () => {
  const st = createGame(
    [
      { color: 'blue', kind: 'human' },
      { color: 'green', kind: 'ai', difficulty: 'easy' },
      { color: 'red', kind: 'ai', difficulty: 'easy' },
    ],
    RULES_56,
  );
  // 蓝方掷 5 只能起飞
  let r = rollDice(st, fixed(5));
  let after = applyMove(r.state, r.state.legalMoves[0]).state;
  assert.equal(after.turn, 1);
  assert.equal(after.players[1].color, 'green');
  // 绿方掷 6 起飞后可再掷
  r = rollDice(after, fixed(6));
  after = applyMove(r.state, r.state.legalMoves[0]).state;
  assert.equal(after.turn, 1, '6 点连投');
  r = rollDice(after, fixed(2)); // 绿方继续：只有 1 架在门垫上，只能前进
  assert.equal(r.state.legalMoves.length, 1);
  after = applyMove(r.state, r.state.legalMoves[0]).state;
  assert.equal(after.turn, 2);
});

test('非法调用会抛错（阶段不对/走法不在合法列表）', () => {
  const st = twoPlayers();
  assert.throws(() => applyMove(st, { planeId: 0, planeIds: [0], kind: 'launch', fromPos: null, landingPos: 0, finalPos: 0, jumped: false, runway: false, runwayJump: false, runwayBlocked: false, bounced: false, captured: [], selfLost: false, finished: false, weather: null }));
  const r = rollDice(st, fixed(6));
  assert.throws(() => rollDice(r.state, fixed(6)));
  assert.throws(() => applyMove(r.state, { planeId: 3, planeIds: [3], kind: 'advance', fromPos: 0, landingPos: 1, finalPos: 1, jumped: false, runway: false, runwayJump: false, runwayBlocked: false, bounced: false, captured: [], selfLost: false, finished: false, weather: null }));
});

console.log('AI + full game');
test('三档 AI 都能在随机对局中完成整局（各自为战，无死循环）', () => {
  const levels = ['easy', 'medium', 'hard'] as const;
  for (const level of levels) {
    const rng = mulberry32(12345 + levels.indexOf(level));
    let st = createGame(
      [
        { color: 'blue', kind: 'ai', difficulty: level },
        { color: 'green', kind: 'ai', difficulty: level },
        { color: 'red', kind: 'ai', difficulty: level },
        { color: 'yellow', kind: 'ai', difficulty: level },
      ],
      RULES_6,
    );
    let guard = 0;
    while (st.phase !== 'game-over' && guard++ < 20000) {
      if (st.phase === 'await-roll') st = rollDice(st, rng).state;
      else st = applyMove(st, chooseMove(st, rng)).state;
    }
    assert.equal(st.phase, 'game-over', `${level} 对局未能结束`);
    assert.ok(st.winner);
    assert.equal(finishedCount(st.players.find((p) => p.color === st.winner)!), 4);
  }
});


console.log('weather + stack rules');
test('叠子编队默认关闭：同格同色飞机各自单走；开启规则后才叠子编队一起走', () => {
  const st = twoPlayers(); // 默认 RULES_6：stack 未开启
  place(st, 'blue', 0, 3);
  place(st, 'blue', 1, 3);
  const r = rollDice(st, fixed(2));
  assert.equal(r.state.legalMoves.length, 2, '默认关闭叠子时两架各自生成走法');
  assert.ok(r.state.legalMoves.every((m) => m.planeIds.length === 1));

  const st2 = twoPlayers(RULES_STACK);
  place(st2, 'blue', 0, 3);
  place(st2, 'blue', 1, 3);
  const r2 = rollDice(st2, fixed(2));
  assert.equal(r2.state.legalMoves.length, 1, '开启叠子后只生成一个编队走法');
  assert.deepEqual(r2.state.legalMoves[0].planeIds, [0, 1]);
});

test('撞机：2 架撞 3 架同归于尽；3 架撞 2 架把守方撞回停机坪', () => {
  const targetPos = 5;
  const redCell = cellOfPos('blue', targetPos);
  const redPos = posOfCell('red', redCell);

  // 2 撞 3：双方全部回停机坪
  let st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, 3);
  place(st, 'blue', 1, 3);
  place(st, 'red', 0, redPos);
  place(st, 'red', 1, redPos);
  place(st, 'red', 2, redPos);
  let r = rollDice(st, fixed(2));
  assert.equal(r.state.legalMoves.length, 1);
  let mv = r.state.legalMoves[0];
  assert.equal(mv.selfLost, true);
  assert.equal(mv.captured.length, 3);
  let after = applyMove(r.state, mv, fixed(2)).state;
  assert.ok(after.players[0].planes.slice(0, 2).every((p) => p.status === 'hangar'), '攻方 2 架回停机坪');
  let red = after.players.find((p) => p.color === 'red')!;
  assert.ok(red.planes.slice(0, 3).every((p) => p.status === 'hangar'), '守方 3 架回停机坪');

  // 3 撞 2：守方 2 架回停机坪，攻方 3 架留在落点
  st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, 3);
  place(st, 'blue', 1, 3);
  place(st, 'blue', 2, 3);
  place(st, 'red', 0, redPos);
  place(st, 'red', 1, redPos);
  r = rollDice(st, fixed(2));
  mv = r.state.legalMoves[0];
  assert.equal(mv.selfLost, false);
  assert.equal(mv.captured.length, 2);
  after = applyMove(r.state, mv, fixed(2)).state;
  assert.ok(after.players[0].planes.slice(0, 3).every((p) => p.status === 'track' && p.pos === targetPos), '攻方 3 架留在落点');
  red = after.players.find((p) => p.color === 'red')!;
  assert.ok(red.planes.slice(0, 2).every((p) => p.status === 'hangar'), '守方 2 架回停机坪');
});

test('天气刷新：只在轮到下一位时按小概率生成、只在外圈、每种最多一个、直道不生成', () => {
  const rules: RuleConfig = { launch: 'six-only', weathers: ['rain', 'typhoon', 'thunder'] };
  assert.ok(WEATHER_SPAWN_CHANCE > 0 && WEATHER_SPAWN_CHANCE < 0.3, '刷新概率不能太频繁');
  // rng 恒为 0：必过概率，且总是选第一个候选
  let st = twoPlayers(rules, 'blue');
  let r = rollDice(st, () => 0);
  assert.equal(r.events.filter((e) => e.type === 'weather-spawn').length, 1);
  assert.equal(r.state.weathers.length, 1);
  assert.deepEqual(r.state.weathers[0], { kind: 'rain', cell: 1, turnsLeft: 3 });
  st = r.state;
  r = rollDice(st, () => 0);
  assert.equal(r.state.weathers.length, 2);
  st = r.state;
  r = rollDice(st, () => 0);
  assert.equal(r.state.weathers.length, 3);
  assert.equal(new Set(r.state.weathers.map((w) => w.kind)).size, 3, '三种天气各出现一个');
  st = r.state;
  // 三处天气独立计时，最先出现的雨在第三回合结束后消失，不能原地重生。
  assert.deepEqual(st.weathers.map(w => w.turnsLeft), [1, 2, 3]);
  r = rollDice(st, () => 0);
  assert.deepEqual(r.state.weathers.map(w => [w.kind, w.turnsLeft]), [['typhoon', 1], ['thunder', 2]]);
  assert.deepEqual(st.weathers.map(w => w.turnsLeft), [1, 2, 3], '不改变上一帧');
  assert.ok(r.events.some(e => e.type === 'weather-expire' && e.weather.kind === 'rain'));
  assert.equal(r.events.filter((e) => e.type === 'weather-spawn').length, 0);

  // rng 恒为 0.5：不会触发刷新（不频繁）
  const quiet = twoPlayers(rules, 'blue');
  const q = rollDice(quiet, () => 0.5);
  assert.equal(q.state.weathers.length, 0);

  // 所有天气格都在外圈 1..52，且不与任何归位直道 / 终点 / 门垫的坐标重合
  const lanePoints = new Set<string>();
  for (const color of ALL_COLORS) {
    const [dx, dy] = posToXY(color, DOOR_POS);
    lanePoints.add(`${dx},${dy}`);
    for (let p = LANE_START_POS; p <= FINISH_POS; p++) {
      const [x, y] = posToXY(color, p);
      lanePoints.add(`${x},${y}`);
    }
  }
  for (const w of r.state.weathers) {
    assert.ok(w.cell >= 1 && w.cell <= RING_LEN);
    assert.ok(!lanePoints.has(RING_SPOTS[w.cell].join(',')), '天气不能出现在直道/终点/门垫');
  }
});

test('三种天气均持续三个实际回合，连投不扣，无棋可走换人时扣一次', () => {
  for (const kind of ['rain', 'typhoon', 'thunder'] as const) {
    const start = twoPlayers({ ...RULES_6, weathers: [kind] });
    let st = rollDice(start, () => 0).state;
    assert.equal(st.weathers[0].turnsLeft, 3);
    const rolled = rollDice(st, fixed(6)).state;
    st = applyMove(rolled, rolled.legalMoves[0], fixed(6)).state;
    assert.equal(st.weathers[0].turnsLeft, 3);
    const move = rollDice(st, fixed(3)).state;
    st = applyMove(move, move.legalMoves[0], fixed(3)).state;
    assert.equal(st.weathers[0].turnsLeft, 2);
    st = rollDice(st, fixed(3)).state;
    assert.equal(st.weathers[0].turnsLeft, 1);
    const last = rollDice(st, fixed(3)).state;
    const expired = applyMove(last, last.legalMoves[0], fixed(3));
    assert.equal(expired.state.weathers.length, 0);
    assert.equal(expired.events.filter(e => e.type === 'weather-expire').length, 1);
    assert.equal(rollDice(expired.state, () => 0).state.weathers[0].turnsLeft, 3);
  }
});

test('跳过已定名次的座位不会多扣天气回合', () => {
  const st = resignRace(race(), 'green').state;
  st.rules.weathers = ['rain'];
  st.weathers = [{ kind: 'rain', cell: 1, turnsLeft: 3 }];
  const next = rollDice(st, fixed(3)).state;
  assert.equal(next.turnSerial, 2);
  assert.equal(next.weathers[0].turnsLeft, 2);
});

test('下雨：停在该格的飞机下一回合暂停，仍可操作其它飞机；天气踩中即消失', () => {
  const rules: RuleConfig = { launch: 'six-only', weathers: ['rain'] };
  const st = twoPlayers(rules, 'blue');
  place(st, 'blue', 0, 3);
  place(st, 'blue', 1, 1); // 另一架飞机，用来验证暂停时还能动它
  place(st, 'red', 0, 1);
  const cell = cellOfPos('blue', 5); // 蓝 3 + 2 = 5
  st.weathers = [{ kind: 'rain', cell, turnsLeft: 1 }];

  const r = rollDice(st, fixed(2));
  const mv = r.state.legalMoves.find((m) => m.planeIds.join() === '0')!;
  assert.equal(mv.finalPos, 5);
  assert.equal(mv.weather?.kind, 'rain');
  assert.equal(mv.weather?.paused, true);
  assert.ok(mv.weather?.planeIds.includes(0));

  const hit = applyMove(r.state, mv, fixed(2));
  assert.ok(!hit.events.some(e => e.type === 'weather-expire'), '最后一回合踩中只触发效果');
  let after = hit.state;
  assert.equal(after.weathers.length, 0, '被踩中的天气消失');
  const blue = after.players[0];
  assert.equal(blue.planes[0].pos, 5);
  assert.equal(blue.planes[0].pausedSerial, 2, '两个玩家：下一个自己的回合在 turnSerial=2');
  assert.equal(after.turnSerial, 1);

  // 轮到红方：放一架红机前进，回合转回蓝方
  let rr = rollDice(after, fixed(2));
  after = applyMove(rr.state, rr.state.legalMoves[0], fixed(2)).state;
  assert.equal(after.turn, 0);
  assert.equal(after.turnSerial, 2);
  assert.ok(isPlanePaused(after, after.players[0].planes[0]));

  // 蓝方回合：被暂停的 plane 0 不能动，但 plane 1 可动
  const br = rollDice(after, fixed(2));
  assert.equal(br.state.legalMoves.length, 1);
  assert.equal(br.state.legalMoves[0].planeIds.join(), '1');

  // 若只剩被暂停的那架可动：掷骰后无合法走法，直接轮转
  const onlyPaused = twoPlayers(rules, 'blue');
  place(onlyPaused, 'blue', 0, 5);
  onlyPaused.players[0].planes[0].pausedSerial = 2;
  onlyPaused.turnSerial = 2;
  const nr = rollDice(onlyPaused, fixed(2));
  assert.equal(nr.state.legalMoves.length, 0);
  assert.ok(nr.events.some((e) => e.type === 'no-moves'));

  // 过了一回合（turnSerial 不再等于 pausedSerial）恢复可动
  const recovered = twoPlayers(rules, 'blue');
  place(recovered, 'blue', 0, 5);
  recovered.players[0].planes[0].pausedSerial = 2;
  recovered.turnSerial = 4;
  const cr = rollDice(recovered, fixed(2));
  assert.equal(cr.state.legalMoves.length, 1);
});

test('打雷：走到该格的飞机被直接劈回停机坪，天气消失', () => {
  const rules: RuleConfig = { launch: 'six-only', weathers: ['thunder'] };
  const st = twoPlayers(rules, 'blue');
  place(st, 'blue', 0, 3);
  st.weathers = [{ kind: 'thunder', cell: cellOfPos('blue', 5), turnsLeft: 3 }];
  const r = rollDice(st, fixed(2));
  const mv = r.state.legalMoves[0];
  assert.equal(mv.weather?.kind, 'thunder');
  assert.equal(mv.weather?.home, true);
  const res = applyMove(r.state, mv, fixed(2));
  const blue = res.state.players[0];
  assert.equal(blue.planes[0].status, 'hangar');
  assert.equal(blue.planes[0].pos, -1);
  assert.equal(res.state.weathers.length, 0);
  assert.equal(weatherAt(res.state, cellOfPos('blue', 5)), undefined);
  assert.ok(res.events.some((e) => e.type === 'weather-thunder'));
});

test('台风：走到该格的飞机被随机吹到外圈其它格（不会进直道），天气消失', () => {
  const rules: RuleConfig = { launch: 'six-only', weathers: ['typhoon'] };
  const st = twoPlayers(rules, 'blue');
  place(st, 'blue', 0, 3);
  const hitCell = cellOfPos('blue', 5);
  st.weathers = [{ kind: 'typhoon', cell: hitCell, turnsLeft: 2 }];
  // 第一次 rng 决定骰子为 2；第二次 rng 决定台风目标（0 → 候选列表第一个）
  let calls = 0;
  const seq = () => {
    calls += 1;
    return calls === 1 ? (2 - 0.5) / 6 : 0;
  };
  const r = rollDice(st, seq);
  const mv = r.state.legalMoves[0];
  assert.equal(mv.weather?.kind, 'typhoon');
  assert.equal(mv.weather?.cell, hitCell);
  const toPos = mv.weather!.typhoonPos!;
  const toCell = mv.weather!.typhoonCell!;
  assert.ok(toPos >= 1 && toPos <= RING_LAST_POS, '台风落点必须是外圈路线位置，不能进直道');
  assert.ok(isRingPos(toPos));
  assert.notEqual(toCell, hitCell, '不能吹回原地');
  assert.equal(toCell, cellOfPos('blue', toPos));
  const res = applyMove(r.state, mv, fixed(2));
  const blue = res.state.players[0];
  assert.equal(blue.planes[0].status, 'track');
  assert.equal(blue.planes[0].pos, toPos, '飞机被吹到新位置');
  assert.equal(res.state.weathers.length, 0);
  assert.ok(res.events.some((e) => e.type === 'weather-typhoon'));
});

test('开启叠子后：归位直道同一格也能叠子编队一起走，并一起刚好到达；关闭时直道仍各走各的', () => {
  // 直道第 1 格上叠两架，掷 2 → 整队一起走到 53
  let st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, LANE_START_POS);
  place(st, 'blue', 1, LANE_START_POS);
  let r = rollDice(st, fixed(2));
  assert.equal(r.state.legalMoves.length, 1, '直道叠子只生成一个编队走法');
  const mv = r.state.legalMoves[0];
  assert.deepEqual(mv.planeIds, [0, 1]);
  assert.equal(mv.finalPos, LANE_START_POS + 2);
  let after = applyMove(r.state, mv).state;
  assert.equal(after.players[0].planes[0].pos, LANE_START_POS + 2);
  assert.equal(after.players[0].planes[1].pos, LANE_START_POS + 2);

  // 直道里叠子在终点前一格，掷 1 一起刚好到达
  st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, FINISH_POS - 1);
  place(st, 'blue', 1, FINISH_POS - 1);
  r = rollDice(st, fixed(1));
  const mv2 = r.state.legalMoves[0];
  assert.deepEqual(mv2.planeIds, [0, 1]);
  assert.equal(mv2.finished, true);
  after = applyMove(r.state, mv2).state;
  assert.equal(after.players[0].planes[0].status, 'finished');
  assert.equal(after.players[0].planes[1].status, 'finished');

  // 直道叠子超出终点：整队一起按多余点数回退
  st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, FINISH_POS - 2);
  place(st, 'blue', 1, FINISH_POS - 2);
  r = rollDice(st, fixed(3)); // 54+3=57 → 回退到 55
  const mv3 = r.state.legalMoves[0];
  assert.equal(mv3.finalPos, FINISH_POS - 1);
  assert.equal(mv3.bounced, true);
  after = applyMove(r.state, mv3).state;
  assert.equal(after.players[0].planes[0].pos, FINISH_POS - 1);
  assert.equal(after.players[0].planes[1].pos, FINISH_POS - 1);

  // 关闭叠子时直道内仍各走各的
  st = twoPlayers();
  place(st, 'blue', 0, LANE_START_POS);
  place(st, 'blue', 1, LANE_START_POS);
  r = rollDice(st, fixed(2));
  assert.equal(r.state.legalMoves.length, 2);
});

test('走法必须与掷骰时的完整结算一致，包括终点、撞机和起飞', () => {
  const st = twoPlayers();
  place(st, 'blue', 0, 3);
  place(st, 'red', 0, 12);
  const next = rollDice(st, fixed(6)).state;
  const advance = next.legalMoves.find(m => m.kind === 'advance')!;
  const launch = next.legalMoves.find(m => m.kind === 'launch')!;
  assert.throws(() => applyMove(next, { ...advance, finished: true }), /非法/);
  for (const mv of [launch, advance]) {
    assert.throws(() => applyMove(next, { ...mv, captured: [{ color: 'red', planeId: 0, pos: 12 }] }), /非法/);
    assert.throws(() => applyMove(next, { ...mv, planeId: 3 }), /非法/);
    const after = applyMove(next, JSON.parse(JSON.stringify(mv))).state;
    assert.equal(after.players[1].planes[0].pos, 12);
  }
});

test('跳到航道入口时撞不过守方，止于入口，不再飞到出口', () => {
  const st = twoPlayers(RULES_STACK);
  place(st, 'blue', 0, 11);
  const entrance = posOfCell('red', cellOfPos('blue', RUNWAY_START_POS));
  for (const id of [0, 1, 2]) place(st, 'red', id, entrance);
  const next = rollDice(st, fixed(3)).state;
  const mv = next.legalMoves[0];
  assert.equal(mv.selfLost, true);
  assert.equal(mv.runway, false);
  assert.equal(mv.finalPos, RUNWAY_START_POS);
  assert.deepEqual(movePath(mv), [12, 13, 14, RUNWAY_START_POS]);
  assert.equal(applyMove(next, mv).state.players[0].planes[0].status, 'hangar');
});

test('高级电脑能预判对手走航道，在直道上避开交汇格', () => {
  const st = twoPlayers();
  st.players[0].kind = 'ai';
  st.players[0].difficulty = 'hard';
  place(st, 'blue', 0, LANE_JUMP_POS - 1);
  place(st, 'blue', 1, LANE_JUMP_POS - 2);
  place(st, 'red', 0, RUNWAY_START_POS - 1);
  const next = rollDice(st, fixed(1)).state;
  const copy = structuredClone(next);
  assert.equal(chooseMove(next, fixed(1)).planeId, 1);
  assert.deepEqual(next, copy);
});

console.log(`\n全部通过：${passed} 项`);
