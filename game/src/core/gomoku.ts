/**
 * 五子棋规则引擎（纯函数，前端与 Node 房间服务端共用）。
 *
 * 规则：
 *  - 15×15 棋盘，黑先白后，轮流落子；任意方向（横、竖、斜）连成 5 子获胜。
 *  - 禁手（renju，默认开启；只限制黑方）：
 *      长连：黑棋落子后同方向出现 6 子及以上连成一串 → 禁手（不算赢）；
 *      四四：黑棋一子同时形成两个及以上的「四」（下一步可成五的威胁）→ 禁手；
 *      三三：黑棋一子同时形成两个及以上的「活三」（下一步可成活四的三）→ 禁手。
 *    黑棋一手恰好成五则直接获胜（五连优先于禁手）；白棋无禁手，连成 5 子及以上均算赢。
 *  - 棋盘下满无人获胜为和棋。
 */
import type { AIDifficulty } from './types';

export const GOMOKU_SIZE = 15;
export type GomokuColor = 'black' | 'white';
export const GOMOKU_COLORS: GomokuColor[] = ['black', 'white'];
export const GOMOKU_STONE: Record<GomokuColor, number> = { black: 1, white: 2 };
export type GomokuWinner = GomokuColor | 'draw' | null;
export type ForbiddenKind = 'overline' | 'double-four' | 'double-three';

export interface GomokuMoveRecord {
  r: number;
  c: number;
  color: GomokuColor;
}

export interface GomokuState {
  size: number;
  /** 0 空、1 黑、2 白 */
  board: number[][];
  turn: GomokuColor;
  moves: GomokuMoveRecord[];
  winner: GomokuWinner;
  winLine: [number, number][] | null;
  lastMove: [number, number] | null;
  /** 是否启用禁手（黑方三三 / 四四 / 长连） */
  renju: boolean;
  finished: boolean;
}

const DIRS: [number, number][] = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

const FORBIDDEN_TEXT: Record<ForbiddenKind, string> = {
  overline: '长连禁手',
  'double-four': '四四禁手',
  'double-three': '三三禁手',
};

export function forbiddenName(kind: ForbiddenKind): string {
  return FORBIDDEN_TEXT[kind];
}

export function otherGomokuColor(color: GomokuColor): GomokuColor {
  return color === 'black' ? 'white' : 'black';
}

export function createGomoku(renju = true): GomokuState {
  return {
    size: GOMOKU_SIZE,
    board: Array.from({ length: GOMOKU_SIZE }, () => new Array<number>(GOMOKU_SIZE).fill(0)),
    turn: 'black',
    moves: [],
    winner: null,
    winLine: null,
    lastMove: null,
    renju: !!renju,
    finished: false,
  };
}

export function gomokuInBounds(r: number, c: number, size = GOMOKU_SIZE): boolean {
  return Number.isInteger(r) && Number.isInteger(c) && r >= 0 && c >= 0 && r < size && c < size;
}

function cloneBoard(board: number[][]): number[][] {
  return board.map((row) => row.slice());
}

interface RunInfo {
  count: number;
  openEnds: number;
}

/** 以 (r,c) 为中心、沿 (dr,dc) 方向的连续同色棋子数与两端空位 */
function runThrough(board: number[][], r: number, c: number, color: number, dr: number, dc: number): RunInfo {
  const size = board.length;
  let count = 1;
  let openEnds = 0;
  let x = r + dr;
  let y = c + dc;
  while (x >= 0 && x < size && y >= 0 && y < size && board[x][y] === color) {
    count++;
    x += dr;
    y += dc;
  }
  if (x >= 0 && x < size && y >= 0 && y < size && board[x][y] === 0) openEnds++;
  x = r - dr;
  y = c - dc;
  while (x >= 0 && x < size && y >= 0 && y < size && board[x][y] === color) {
    count++;
    x -= dr;
    y -= dc;
  }
  if (x >= 0 && x < size && y >= 0 && y < size && board[x][y] === 0) openEnds++;
  return { count, openEnds };
}

/** 某方向上，以 (r,c) 为起点的完整连子线段（用于绘制胜利连线） */
function winLineThrough(board: number[][], r: number, c: number, color: number, dr: number, dc: number): [number, number][] {
  const size = board.length;
  const cells: [number, number][] = [[r, c]];
  let x = r + dr;
  let y = c + dc;
  while (x >= 0 && x < size && y >= 0 && y < size && board[x][y] === color) {
    cells.push([x, y]);
    x += dr;
    y += dc;
  }
  x = r - dr;
  y = c - dc;
  while (x >= 0 && x < size && y >= 0 && y < size && board[x][y] === color) {
    cells.unshift([x, y]);
    x -= dr;
    y -= dc;
  }
  return cells;
}

/**
 * 检查刚落在 (r,c) 的棋子是否获胜。
 * 黑方开禁手时：恰好 5 连才算赢（6 连及以上是长连禁手）；白方 5 连及以上都算赢。
 */
export function checkGomokuWin(
  board: number[][],
  r: number,
  c: number,
  color: GomokuColor,
  renju: boolean,
): [number, number][] | null {
  const stone = GOMOKU_STONE[color];
  for (const [dr, dc] of DIRS) {
    const { count } = runThrough(board, r, c, stone, dr, dc);
    const need = color === 'black' && renju ? count === 5 : count >= 5;
    if (need) return winLineThrough(board, r, c, stone, dr, dc);
  }
  return null;
}

/** 黑棋能否在 (r,c) 合法落子。递归试延伸时使用同一个副本，逐层撤回。 */
export function gomokuForbiddenAt(board: number[][], r: number, c: number): ForbiddenKind | null {
  if (!gomokuInBounds(r, c, board.length) || board[r][c] !== 0) return null;
  return forbiddenAfterPlacement(cloneBoard(board), r, c);
}

function forbiddenAfterPlacement(board: number[][], r: number, c: number): ForbiddenKind | null {
  board[r][c] = 1;
  try {
    const runs = DIRS.map(([dr, dc]) => runThrough(board, r, c, 1, dr, dc).count);
    if (runs.includes(5)) return null; // 五连优先
    if (runs.some(n => n > 5)) return 'overline';

    let fours = 0;
    const threes: [number, number][][] = [];
    for (const [dr, dc] of DIRS) {
      const at = (i: number) => board[r + i * dr]?.[c + i * dc];
      // 只检查包含新子的连续窗口。活四两端是同一组四子，同线的两个冲四则分别计数。
      const groups = new Set<number>();
      const extensions: [number, number][] = [];
      for (const length of [5, 4]) {
        for (let start = 1 - length; start <= 0; start++) {
          const end = start + length;
          let gap = 0;
          let mask = 0;
          for (let i = start; i < end; i++) {
            const stone = at(i);
            if (stone === 1) mask |= 1 << (i + 4);
            else if (stone === 0 && gap === 0) gap = i;
            else { gap = 0; break; } // 遇白子、出界或多个空格
          }
          if (!gap) continue; // 偏移 0 一定是刚放入的黑子
          if (length === 5) {
            if (at(start - 1) !== 1 && at(end) !== 1) groups.add(mask);
          } else if (at(start - 1) === 0 && at(end) === 0 && at(start - 2) !== 1 && at(end + 1) !== 1) {
            // 补成直四后，两端均须能恰好成五，单端长连不能算活三。
            extensions.push([r + gap * dr, c + gap * dc]);
          }
        }
      }
      fours += groups.size;
      if (fours >= 2) return 'double-four';
      if (extensions.length) threes.push(extensions);
    }

    // 延伸本身若成五或为禁手，原来的三就是假活三。只有多方向同时成三时才需递归。
    if (threes.length >= 2) {
      let legalThrees = 0;
      for (const extensions of threes) {
        if (extensions.some(([x, y]) =>
          !DIRS.some(([dr, dc]) => runThrough(board, x, y, 1, dr, dc).count === 5)
          && !forbiddenAfterPlacement(board, x, y)
        )) legalThrees++;
        if (legalThrees >= 2) return 'double-three';
      }
    }
    return null;
  } finally {
    board[r][c] = 0;
  }
}

/** 当前局面下黑方所有禁手点（用于界面标记，只会检查棋子附近的空点） */
export function gomokuForbiddenPoints(board: number[][], renju: boolean): [number, number][] {
  if (!renju) return [];
  const size = board.length;
  if (!board.some((row) => row.some((v) => v !== 0))) return [];
  const out: [number, number][] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (board[r][c] !== 0) continue;
      if (!hasNeighbor(board, r, c, 2)) continue;
      if (gomokuForbiddenAt(board, r, c)) out.push([r, c]);
    }
  }
  return out;
}

function hasNeighbor(board: number[][], r: number, c: number, radius: number): boolean {
  const size = board.length;
  for (let dr = -radius; dr <= radius; dr++) {
    for (let dc = -radius; dc <= radius; dc++) {
      if (!dr && !dc) continue;
      const x = r + dr;
      const y = c + dc;
      if (x >= 0 && x < size && y >= 0 && y < size && board[x][y] !== 0) return true;
    }
  }
  return false;
}

/** 落子：合法则返回新状态；非法/禁手抛出 Error（message 可直接展示给玩家） */
export function gomokuPlace(state: GomokuState, r: number, c: number): GomokuState {
  if (state.finished) throw new Error('对局已经结束');
  if (!gomokuInBounds(r, c, state.size)) throw new Error('落点超出棋盘');
  if (state.board[r][c] !== 0) throw new Error('这个位置已经有棋子了');
  const color = state.turn;
  if (state.renju && color === 'black') {
    const forbidden = gomokuForbiddenAt(state.board, r, c);
    if (forbidden) throw new Error(`${forbiddenName(forbidden)}，黑方不能下这里`);
  }
  const board = cloneBoard(state.board);
  board[r][c] = GOMOKU_STONE[color];
  const moves = [...state.moves, { r, c, color }];
  const line = checkGomokuWin(board, r, c, color, state.renju);
  const next: GomokuState = {
    ...state,
    board,
    moves,
    lastMove: [r, c],
    winLine: line,
    winner: null,
    finished: false,
  };
  if (line) {
    next.winner = color;
    next.finished = true;
  } else if (moves.length >= state.size * state.size) {
    next.winner = 'draw';
    next.finished = true;
  } else {
    next.turn = otherGomokuColor(color);
  }
  return next;
}

// ---------------------------------------------------------------- 电脑 AI

function patternScore(count: number, openEnds: number): number {
  if (count >= 5) return 1_000_000;
  if (count === 4) return openEnds === 2 ? 60_000 : openEnds === 1 ? 7_000 : 0;
  if (count === 3) return openEnds === 2 ? 4_200 : openEnds === 1 ? 480 : 0;
  if (count === 2) return openEnds === 2 ? 260 : openEnds === 1 ? 36 : 0;
  if (count === 1) return openEnds === 2 ? 12 : openEnds === 1 ? 3 : 0;
  return 0;
}

/** 在空点 (r,c) 落 color 子的启发式分值（不修改原棋盘） */
function pointScore(board: number[][], r: number, c: number, color: GomokuColor): number {
  const stone = GOMOKU_STONE[color];
  board[r][c] = stone;
  let total = 0;
  for (const [dr, dc] of DIRS) {
    const { count, openEnds } = runThrough(board, r, c, stone, dr, dc);
    total += patternScore(count, openEnds);
  }
  board[r][c] = 0;
  return total;
}

function candidateCells(board: number[][], radius: number): [number, number][] {
  const size = board.length;
  const hasStone = board.some((row) => row.some((v) => v !== 0));
  if (!hasStone) {
    const mid = Math.floor(size / 2);
    return [[mid, mid]];
  }
  const out: [number, number][] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (board[r][c] === 0 && hasNeighbor(board, r, c, radius)) out.push([r, c]);
    }
  }
  return out;
}

/** 五子棋电脑落子；返回 [r,c]，无处可下时返回 null */
export function chooseGomokuAiMove(state: GomokuState, difficulty: AIDifficulty = 'medium'): [number, number] | null {
  if (state.finished) return null;
  const ai = state.turn;
  const foe = otherGomokuColor(ai);
  const board = cloneBoard(state.board);
  const blocked = (r: number, c: number): boolean =>
    state.renju && ai === 'black' && gomokuForbiddenAt(state.board, r, c) !== null;

  let cands = candidateCells(board, 2).filter(([r, c]) => !blocked(r, c));
  if (!cands.length) {
    // 极端情况：附近全是禁手点，退而求其次从全盘空点里找合法的
    for (let r = 0; r < state.size; r++) {
      for (let c = 0; c < state.size; c++) {
        if (board[r][c] === 0 && !blocked(r, c)) cands.push([r, c]);
      }
    }
    if (!cands.length) return null;
  }

  // 自己能一手成五 → 直接下
  for (const [r, c] of cands) {
    if (pointScore(board, r, c, ai) >= 1_000_000) {
      if (!(state.renju && ai === 'black' && gomokuForbiddenAt(state.board, r, c))) return [r, c];
    }
  }
  // 对手的禁手不会构成有效威胁，尤其不能为堵长连漏掉真正的五连。
  const foeScore = (r: number, c: number): number => {
    const score = pointScore(board, r, c, foe);
    return state.renju && foe === 'black' && gomokuForbiddenAt(board, r, c) ? 0 : score;
  };
  const blocks = cands.filter(([r, c]) => foeScore(r, c) >= 1_000_000);
  if (blocks.length) return blocks[0];

  if (difficulty === 'easy') {
    if (Math.random() < 0.72) return cands[Math.floor(Math.random() * cands.length)];
    const scored = cands
      .map(([r, c]) => ({ r, c, s: pointScore(board, r, c, ai) + foeScore(r, c) * 0.6 }))
      .sort((a, b) => b.s - a.s);
    const top = scored.slice(0, Math.max(1, Math.ceil(scored.length * 0.35)));
    const pick = top[Math.floor(Math.random() * top.length)];
    return [pick.r, pick.c];
  }

  const mid = (state.size - 1) / 2;
  let best = -Infinity;
  let bestMoves: [number, number][] = [];
  for (const [r, c] of cands) {
    const atk = pointScore(board, r, c, ai);
    const def = foeScore(r, c);
    let s = atk + def * 0.82;
    s += (state.size - (Math.abs(r - mid) + Math.abs(c - mid))) * 1.5;
    if (difficulty === 'hard') {
      board[r][c] = GOMOKU_STONE[ai];
      let foeBest = 0;
      for (const [r2, c2] of candidateCells(board, 1)) {
        const fs = pointScore(board, r2, c2, foe);
        if (fs > foeBest && !(state.renju && foe === 'black' && gomokuForbiddenAt(board, r2, c2))) foeBest = fs;
      }
      board[r][c] = 0;
      s -= foeBest * 0.62;
      board[r][c] = GOMOKU_STONE[ai];
      let threats = 0;
      for (const [dr, dc] of DIRS) {
        const { count, openEnds } = runThrough(board, r, c, GOMOKU_STONE[ai], dr, dc);
        if ((count === 3 && openEnds === 2) || (count === 4 && openEnds >= 1)) threats++;
      }
      board[r][c] = 0;
      if (threats >= 2) s += 9000;
    }
    if (s > best + 1e-9) {
      best = s;
      bestMoves = [[r, c]];
    } else if (Math.abs(s - best) < 1e-9) {
      bestMoves.push([r, c]);
    }
  }
  return bestMoves[Math.floor(Math.random() * bestMoves.length)] ?? null;
}
