/**
 * 五子棋（含禁手）与黑白棋规则引擎单元测试：npx tsx tests/boardgames.test.ts
 */
import assert from 'node:assert/strict';
import {
  GOMOKU_SIZE,
  REVERSI_SIZE,
  checkGomokuWin,
  chooseGomokuAiMove,
  chooseReversiAiMove,
  createGomoku,
  createReversi,
  gomokuForbiddenAt,
  gomokuForbiddenPoints,
  gomokuPlace,
  reversiCounts,
  reversiFlips,
  reversiLegalMoves,
  reversiPlace,
} from '../src/core';
import type { GomokuState, ReversiState } from '../src/core';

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

/** 手动摆放棋子（直接把颜色写进棋盘），返回轮到的颜色 */
function gomokuWith(stones: [number, number, 1 | 2][], turn: 'black' | 'white' = 'black', renju = true): GomokuState {
  const st = createGomoku(renju);
  for (const [r, c, v] of stones) st.board[r][c] = v;
  st.turn = turn;
  return st;
}

console.log('gomoku');

test('开局：15×15 空棋盘、黑先、默认开启禁手', () => {
  const st = createGomoku();
  assert.equal(st.size, GOMOKU_SIZE);
  assert.equal(st.board.flat().filter((v) => v !== 0).length, 0);
  assert.equal(st.turn, 'black');
  assert.equal(st.renju, true);
});

test('基础落子：黑白交替，不能下在已有棋子上', () => {
  let st = createGomoku(false);
  st = gomokuPlace(st, 7, 7);
  assert.equal(st.board[7][7], 1);
  assert.equal(st.turn, 'white');
  st = gomokuPlace(st, 7, 8);
  assert.equal(st.board[7][8], 2);
  assert.equal(st.turn, 'black');
  assert.throws(() => gomokuPlace(st, 7, 7), /已经有棋子/);
});

test('恰好五连获胜（黑/白）；开启禁手时黑棋长连不算赢', () => {
  // 白棋五连获胜（白无禁手）
  let st = gomokuWith(
    [
      [7, 3, 1], [7, 4, 1], [7, 5, 1], [7, 6, 1],
      [8, 3, 2], [8, 4, 2], [8, 5, 2], [8, 6, 2],
    ],
    'white',
  );
  st = gomokuPlace(st, 8, 7);
  assert.equal(st.winner, 'white');
  assert.equal(st.finished, true);
  assert.equal(st.winLine?.length, 5);

  // 黑棋恰好成五：合法且获胜
  st = gomokuWith([
    [7, 3, 1], [7, 4, 1], [7, 5, 1], [7, 6, 1],
    [9, 3, 2], [9, 5, 2], [9, 7, 2], [9, 9, 2],
  ]);
  st = gomokuPlace(st, 7, 7);
  assert.equal(st.winner, 'black');

  // 黑棋下成六连（长连禁手）：不允许
  st = gomokuWith([
    [7, 3, 1], [7, 4, 1], [7, 5, 1], [7, 6, 1], [7, 8, 1],
    [9, 3, 2], [9, 5, 2], [9, 7, 2], [9, 9, 2],
  ]);
  assert.equal(gomokuForbiddenAt(st.board, 7, 7), 'overline');
  assert.throws(() => gomokuPlace(st, 7, 7), /长连禁手/);
  // 关闭禁手后，六连对黑棋也算赢
  const free = gomokuWith(
    [
      [7, 3, 1], [7, 4, 1], [7, 5, 1], [7, 6, 1], [7, 8, 1],
      [9, 3, 2], [9, 5, 2], [9, 7, 2], [9, 9, 2],
    ],
    'black',
    false,
  );
  assert.equal(checkGomokuWin((() => { const b = free.board.map((r) => r.slice()); b[7][7] = 1; return b; })(), 7, 7, 'black', false)?.length, 6);
});

test('三三禁手：黑棋一手同时形成两个活三 → 不允许', () => {
  // 横 (7,5)(7,6) + 竖 (5,7)(6,7)，黑落 (7,7) 同时形成两个活三
  const st = gomokuWith([
    [7, 5, 1], [7, 6, 1], [5, 7, 1], [6, 7, 1],
    [10, 10, 2],
  ]);
  assert.equal(gomokuForbiddenAt(st.board, 7, 7), 'double-three');
  assert.throws(() => gomokuPlace(st, 7, 7), /三三禁手/);
  // 白棋没有禁手
  const whiteTurn = { ...st, turn: 'white' as const };
  whiteTurn.board = st.board.map((r) => r.slice());
  whiteTurn.board[7][5] = 2;
  whiteTurn.board[7][6] = 2;
  whiteTurn.board[5][7] = 2;
  whiteTurn.board[6][7] = 2;
  assert.equal(gomokuForbiddenAt(whiteTurn.board, 7, 7), null);
});

test('四四禁手：黑棋一手同时形成两个四 → 不允许；四三合法', () => {
  // 横 (7,5)(7,6)(7,8) + 竖 (5,7)(6,7)(8,7)，黑落 (7,7) 形成两个冲四
  const st = gomokuWith([
    [7, 5, 1], [7, 6, 1], [7, 8, 1],
    [5, 7, 1], [6, 7, 1], [8, 7, 1],
    [11, 11, 2],
  ]);
  assert.equal(gomokuForbiddenAt(st.board, 7, 7), 'double-four');
  assert.throws(() => gomokuPlace(st, 7, 7), /四四禁手/);

  // 四三：横 (7,5)(7,6)(7,8) 成四 + 竖 (5,7)(6,7) 成活三 → 合法
  const ok = gomokuWith([
    [7, 5, 1], [7, 6, 1], [7, 8, 1],
    [5, 7, 1], [6, 7, 1],
  ]);
  assert.equal(gomokuForbiddenAt(ok.board, 7, 7), null);
  const next = gomokuPlace(ok, 7, 7);
  assert.equal(next.board[7][7], 1);
});

test('禁手点列表：只标出黑棋附近真正禁手的空点', () => {
  const st = gomokuWith([
    [7, 5, 1], [7, 6, 1], [5, 7, 1], [6, 7, 1],
  ]);
  const pts = gomokuForbiddenPoints(st.board, true);
  assert.ok(pts.some(([r, c]) => r === 7 && c === 7), '天元附近的活三交点应为禁手点');
  assert.equal(gomokuForbiddenPoints(st.board, false).length, 0, '关闭禁手后没有禁手点');
});

test('五子棋 AI：三档都能给出合法落点，且会堵对手的活四/抢自己的胜点', () => {
  for (const diff of ['easy', 'medium', 'hard'] as const) {
    const st = gomokuWith([[7, 7, 1], [7, 8, 2]], 'black');
    const mv = chooseGomokuAiMove(st, diff);
    assert.ok(mv, diff + ' 应有落点');
    const [r, c] = mv!;
    assert.equal(st.board[r][c], 0);
    const placed = gomokuPlace({ ...st, board: st.board.map((x) => x.slice()) }, r, c);
    assert.equal(placed.turn, 'white');
  }
  // 黑方有「四连」时（轮到白），AI 必须堵在成五点
  const threat = gomokuWith(
    [
      [7, 4, 1], [7, 5, 1], [7, 6, 1], [7, 7, 1],
      [9, 9, 2],
    ],
    'white',
  );
  for (const diff of ['medium', 'hard'] as const) {
    const mv = chooseGomokuAiMove(threat, diff)!;
    const end1 = mv[0] === 7 && (mv[1] === 3 || mv[1] === 8);
    // 若两端都空，堵任意一端即可
    assert.ok(end1, `${diff} 应堵在 (7,3) 或 (7,8)，实际 ${JSON.stringify(mv)}`);
  }
});

test('同一条线上两个不同的冲四是禁手，单一活四的两个胜点只计一次', () => {
  const st = gomokuWith([[7, 3, 1], [7, 5, 1], [7, 6, 1], [7, 9, 1]]);
  // 3 · 5 6 [7] · 9 里，补 4 可成 3~7，补 8 可成 5~9。
  assert.equal(gomokuForbiddenAt(st.board, 7, 7), 'double-four');
  assert.equal(gomokuForbiddenAt(gomokuWith([[7, 4, 1], [7, 5, 1], [7, 6, 1]]).board, 7, 7), null);
});

test('四三三仍是三三禁手，只有恰好成五才优先获胜', () => {
  const st = gomokuWith([
    [7, 5, 1], [7, 6, 1], [5, 7, 1], [6, 7, 1], [4, 4, 1], [5, 5, 1], [6, 6, 1],
  ]);
  assert.equal(gomokuForbiddenAt(st.board, 7, 7), 'double-three');
  st.board[3][3] = 1;
  assert.equal(gomokuPlace(st, 7, 7).winner, 'black');
});

test('假活三：唯一延伸点形成四四，或者活四的一端只能长连', () => {
  const st = gomokuWith([
    [7, 4, 1], [7, 5, 1], [5, 7, 1], [6, 7, 1],
    [4, 6, 1], [5, 6, 1], [6, 6, 1],
  ]);
  const copy = structuredClone(st.board);
  assert.equal(gomokuForbiddenAt(st.board, 7, 7), null);
  assert.deepEqual(st.board, copy);
  st.board[4][6] = 0;
  assert.equal(gomokuForbiddenAt(st.board, 7, 7), 'double-three');
  st.board[7][2] = 1;
  assert.equal(gomokuForbiddenAt(st.board, 7, 7), null);
});

test('白棋电脑应堵实际成五点，不能被黑棋长连禁手误导', () => {
  const st = gomokuWith([
    [2, 1, 1], [2, 2, 1], [2, 3, 1], [2, 5, 1], [2, 6, 1],
    [9, 1, 2], [9, 2, 1], [9, 3, 1], [9, 4, 1], [9, 5, 1],
  ], 'white');
  for (const level of ['easy', 'medium', 'hard'] as const) {
    assert.deepEqual(chooseGomokuAiMove(st, level), [9, 6]);
  }
});

console.log('reversi');

test('黑白棋开局：中央 2 黑 2 白、黑先、4 个合法落点', () => {
  const st = createReversi();
  assert.equal(st.size, REVERSI_SIZE);
  assert.deepEqual(reversiCounts(st.board), { black: 2, white: 2 });
  assert.equal(st.turn, 'black');
  const legal = reversiLegalMoves(st.board, 'black');
  assert.equal(legal.length, 4);
  for (const [r, c] of legal) assert.ok(reversiFlips(st.board, r, c, 'black').length >= 1);
});

test('落子夹子翻转；非法落点报错', () => {
  let st = createReversi();
  const flips = reversiFlips(st.board, 2, 3, 'black');
  assert.deepEqual(flips, [[3, 3]]);
  st = reversiPlace(st, 2, 3);
  assert.equal(st.board[2][3], 1);
  assert.equal(st.board[3][3], 1, '被夹住的白子应翻转成黑');
  assert.deepEqual(reversiCounts(st.board), { black: 4, white: 1 });
  assert.equal(st.turn, 'white');
  assert.throws(() => reversiPlace(st, 0, 0), /不能落子/);
  assert.throws(() => reversiPlace(st, 2, 3), /已经有棋子/);
});

test('一方无处可下时自动跳过：仍轮到原来一方，并记录 skipped', () => {
  // 白子 (3,1)(6,1)，黑子 (3,0)(3,3)(6,0)(6,3)：黑可下 (3,2)/(6,2) 夹白，白方任何位置都夹不到黑子
  const st = createReversi();
  st.board = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  st.board[3][1] = 2;
  st.board[6][1] = 2;
  st.board[3][0] = 1;
  st.board[3][3] = 1;
  st.board[6][0] = 1;
  st.board[6][3] = 1;
  st.turn = 'black';
  assert.equal(reversiLegalMoves(st.board, 'white').length, 0, '白方应无处可下');
  assert.ok(reversiLegalMoves(st.board, 'black').some(([r, c]) => r === 3 && c === 2));
  const after = reversiPlace(st, 3, 2);
  assert.equal(after.board[3][1], 1, '白子被翻成黑');
  assert.ok(reversiLegalMoves(after.board, 'black').some(([r, c]) => r === 6 && c === 2), '黑方还有下一手');
  assert.equal(after.turn, 'black', '白方无子可下 → 仍由黑方继续');
  assert.equal(after.skipped, 'white');
  assert.equal(after.finished, false);
});

test('黑白棋 AI：三档都能给出合法落点', () => {
  for (const diff of ['easy', 'medium', 'hard'] as const) {
    for (let i = 0; i < 3; i++) {
      let st: ReversiState = createReversi();
      for (let k = 0; k < 6 && !st.finished; k++) {
        const mv = chooseReversiAiMove(st, k % 2 ? 'medium' : diff);
        if (!mv) break;
        assert.ok(reversiLegalMoves(st.board, st.turn).some(([r, c]) => r === mv[0] && c === mv[1]));
        st = reversiPlace(st, mv[0], mv[1]);
      }
    }
  }
});

test('高级电脑残局不将剪枝上界误当并列胜着', () => {
  // 四个合法落点。穷举至终局，(3,0)、(3,7) 净胜 4 子，(4,0)、(7,5) 净负 2 子。
  const st = createReversi();
  st.board = [
    '11112222', '11121212', '11222111', '02211110',
    '02221122', '22121122', '12111222', '22111021',
  ].map(row => Array.from(row, Number));
  const random = Math.random;
  try {
    Math.random = () => 0.9999;
    const [r, c] = chooseReversiAiMove(st, 'hard')!;
    assert.ok(r === 3 && (c === 0 || c === 7));
  } finally {
    Math.random = random;
  }
});

console.log(`\n全部通过：${passed} 项`);
