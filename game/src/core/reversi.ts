/**
 * 黑白棋（翻转棋）规则引擎（纯函数，前端与 Node 房间服务端共用）。
 *
 * 规则：
 *  - 8×8 棋盘，中央摆 2 黑 2 白（白在左上-右下、黑在右上-左下），黑先。
 *  - 落子必须至少夹住一条线（横、竖、斜）上连续的一串对方棋子，被夹住的棋子立刻翻成己方颜色。
 *  - 一方无子可下自动跳过一手；双方都无子可下时对局结束，棋子多者胜，相同为平局。
 */
import type { AIDifficulty } from './types';

export const REVERSI_SIZE = 8;
export type ReversiColor = 'black' | 'white';
export const REVERSI_COLORS: ReversiColor[] = ['black', 'white'];
export const REVERSI_STONE: Record<ReversiColor, number> = { black: 1, white: 2 };
export type ReversiWinner = ReversiColor | 'draw' | null;

export interface ReversiMoveRecord {
  r: number;
  c: number;
  color: ReversiColor;
  flips: [number, number][];
}

export interface ReversiState {
  size: number;
  /** 0 空、1 黑、2 白 */
  board: number[][];
  turn: ReversiColor;
  moves: ReversiMoveRecord[];
  winner: ReversiWinner;
  lastMove: [number, number] | null;
  lastFlips: [number, number][];
  /** 上一手因为对方无处可下而跳过（界面提示用） */
  skipped: ReversiColor | null;
  finished: boolean;
}

const DIRS: [number, number][] = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];

const WEIGHTS = [
  [120, -20, 20, 5, 5, 20, -20, 120],
  [-20, -40, -5, -5, -5, -5, -40, -20],
  [20, -5, 15, 3, 3, 15, -5, 20],
  [5, -5, 3, 3, 3, 3, -5, 5],
  [5, -5, 3, 3, 3, 3, -5, 5],
  [20, -5, 15, 3, 3, 15, -5, 20],
  [-20, -40, -5, -5, -5, -5, -40, -20],
  [120, -20, 20, 5, 5, 20, -20, 120],
];

export function otherReversiColor(color: ReversiColor): ReversiColor {
  return color === 'black' ? 'white' : 'black';
}

export function reversiInBounds(r: number, c: number, size = REVERSI_SIZE): boolean {
  return Number.isInteger(r) && Number.isInteger(c) && r >= 0 && c >= 0 && r < size && c < size;
}

function cloneBoard(board: number[][]): number[][] {
  return board.map((row) => row.slice());
}

export function createReversi(): ReversiState {
  const board = Array.from({ length: REVERSI_SIZE }, () => new Array<number>(REVERSI_SIZE).fill(0));
  board[3][3] = 2;
  board[4][4] = 2;
  board[3][4] = 1;
  board[4][3] = 1;
  return {
    size: REVERSI_SIZE,
    board,
    turn: 'black',
    moves: [],
    winner: null,
    lastMove: null,
    lastFlips: [],
    skipped: null,
    finished: false,
  };
}

/** (r,c) 落 color 子后被夹住翻转的棋子列表（不修改棋盘） */
export function reversiFlips(board: number[][], r: number, c: number, color: ReversiColor): [number, number][] {
  const size = board.length;
  const me = REVERSI_STONE[color];
  const foe = REVERSI_STONE[otherReversiColor(color)];
  if (!reversiInBounds(r, c, size) || board[r][c] !== 0) return [];
  const out: [number, number][] = [];
  for (const [dr, dc] of DIRS) {
    const line: [number, number][] = [];
    let x = r + dr;
    let y = c + dc;
    while (x >= 0 && x < size && y >= 0 && y < size && board[x][y] === foe) {
      line.push([x, y]);
      x += dr;
      y += dc;
    }
    if (line.length && x >= 0 && x < size && y >= 0 && y < size && board[x][y] === me) out.push(...line);
  }
  return out;
}

export function reversiLegalMoves(board: number[][], color: ReversiColor): [number, number][] {
  const size = board.length;
  const out: [number, number][] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (board[r][c] === 0 && reversiFlips(board, r, c, color).length) out.push([r, c]);
    }
  }
  return out;
}

export function reversiCounts(board: number[][]): { black: number; white: number } {
  let black = 0;
  let white = 0;
  for (const row of board) {
    for (const v of row) {
      if (v === 1) black++;
      else if (v === 2) white++;
    }
  }
  return { black, white };
}

/** 落子：合法则返回新状态；非法抛出 Error */
export function reversiPlace(state: ReversiState, r: number, c: number): ReversiState {
  if (state.finished) throw new Error('对局已经结束');
  if (!reversiInBounds(r, c, state.size)) throw new Error('落点超出棋盘');
  if (state.board[r][c] !== 0) throw new Error('这个位置已经有棋子了');
  const color = state.turn;
  const flips = reversiFlips(state.board, r, c, color);
  if (!flips.length) throw new Error('这里不能落子：必须夹住对方棋子');

  const board = cloneBoard(state.board);
  const me = REVERSI_STONE[color];
  board[r][c] = me;
  for (const [fr, fc] of flips) board[fr][fc] = me;

  const moves: ReversiMoveRecord[] = [...state.moves, { r, c, color, flips }];
  const next: ReversiState = {
    ...state,
    board,
    moves,
    lastMove: [r, c],
    lastFlips: flips,
    skipped: null,
    winner: null,
    finished: false,
  };

  const foe = otherReversiColor(color);
  if (reversiLegalMoves(board, foe).length) {
    next.turn = foe;
  } else if (reversiLegalMoves(board, color).length) {
    next.turn = color;
    next.skipped = foe;
  } else {
    const { black, white } = reversiCounts(board);
    next.winner = black > white ? 'black' : white > black ? 'white' : 'draw';
    next.finished = true;
  }
  return next;
}

// ---------------------------------------------------------------- 电脑 AI

function evaluateReversi(board: number[][], color: ReversiColor): number {
  let score = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const v = board[r][c];
      if (!v) continue;
      const mine = v === REVERSI_STONE[color] ? 1 : -1;
      score += mine * WEIGHTS[r][c];
    }
  }
  const mineMoves = reversiLegalMoves(board, color).length;
  const foeMoves = reversiLegalMoves(board, otherReversiColor(color)).length;
  score += (mineMoves - foeMoves) * 12;
  return score;
}

function negamax(board: number[][], color: ReversiColor, depth: number, alpha: number, beta: number): number {
  const moves = reversiLegalMoves(board, color);
  if (!moves.length) {
    if (!reversiLegalMoves(board, otherReversiColor(color)).length) {
      const { black, white } = reversiCounts(board);
      const diff = color === 'black' ? black - white : white - black;
      return diff > 0 ? 10_000 + diff : diff < 0 ? -10_000 + diff : 0;
    }
    return -negamax(board, otherReversiColor(color), depth, -beta, -alpha);
  }
  if (depth === 0) return evaluateReversi(board, color);
  moves.sort((a, b) => WEIGHTS[b[0]][b[1]] - WEIGHTS[a[0]][a[1]]);
  let best = -Infinity;
  for (const [r, c] of moves) {
    const flips = reversiFlips(board, r, c, color);
    const copy = cloneBoard(board);
    const me = REVERSI_STONE[color];
    copy[r][c] = me;
    for (const [fr, fc] of flips) copy[fr][fc] = me;
    const val = -negamax(copy, otherReversiColor(color), depth - 1, -beta, -alpha);
    if (val > best) best = val;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

/** 黑白棋电脑落子；返回 [r,c]，无处可下时返回 null */
export function chooseReversiAiMove(state: ReversiState, difficulty: AIDifficulty = 'medium'): [number, number] | null {
  if (state.finished) return null;
  const color = state.turn;
  const moves = reversiLegalMoves(state.board, color);
  if (!moves.length) return null;

  if (difficulty === 'easy') {
    const corner = moves.find(([r, c]) => (r === 0 || r === 7) && (c === 0 || c === 7));
    if (corner && Math.random() < 0.55) return corner;
    return moves[Math.floor(Math.random() * moves.length)];
  }
  if (difficulty === 'medium') {
    let best = -Infinity;
    let pool: [number, number][] = [];
    for (const [r, c] of moves) {
      const flips = reversiFlips(state.board, r, c, color);
      const s = flips.length * 2 + WEIGHTS[r][c] * 0.5;
      if (s > best + 1e-9) {
        best = s;
        pool = [[r, c]];
      } else if (Math.abs(s - best) < 1e-9) pool.push([r, c]);
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }

  const depth = moves.length > 10 ? 3 : 4;
  const me = REVERSI_STONE[color];
  let best = -Infinity;
  let pool: [number, number][] = [];
  const ordered = moves.slice().sort((a, b) => WEIGHTS[b[0]][b[1]] - WEIGHTS[a[0]][a[1]]);
  for (const [r, c] of ordered) {
    const flips = reversiFlips(state.board, r, c, color);
    const copy = cloneBoard(state.board);
    copy[r][c] = me;
    for (const [fr, fc] of flips) copy[fr][fc] = me;
    // 分数均为整数。并列候选必须精确求值，只有严格劣于当前最佳才能剪枝。
    const beta = 1 - best;
    const val = -negamax(copy, otherReversiColor(color), depth - 1, -Infinity, beta);
    if (val > best + 1e-9) {
      best = val;
      pool = [[r, c]];
    } else if (Math.abs(val - best) < 1e-9) pool.push([r, c]);
  }
  return pool[Math.floor(Math.random() * pool.length)] ?? null;
}
