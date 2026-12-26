/**
 * 棋盘几何与路线定义（与 feixingqi-board.svg 的坐标系一致：viewBox 0 0 450.5 450.5，单格 26.5）。
 *
 * 路线模型（每种颜色一条独立的 0..57 步路线）：
 *   0      —— 停机坪门口的「三角门垫」（棋盘上的本色圆盘 port）：飞机起飞后停在这里，
 *             它不在外圈上，因此不会被撞、也不会撞人
 *   1..50  —— 外圈 50 格（按顺时针）：位置 1 是紧挨门口门垫的第一格（TAKEOFF_CELL，位于门垫方块里
 *             另一种颜色的三角中），位置 2 才是本色格（落到会跳 4 格），
 *             位置 18 是本色「航道入口格」（落到则沿飞机航道直飞到位置 30），
 *             位置 50 是「直道门口」（归位直道从这里接入外圈；落到门口不再跳子）
 *   51..55 —— 该颜色的归位直道第 1..5 格（第 3 格带条纹，是飞机航道交汇格；直道没有跳跃）
 *   56     —— 到达（归位直道第 6 格，最后一格）；必须刚好走到这里才算到达，点数多出则原路回退
 *
 * 外圈物理上共 52 格；每架飞机经过从自己门口第一格到归位跑道入口格之间的 50 格。
 */
import type { ColorKey } from './types';

export const U = 26.5;
export const BOARD_SIZE = 17 * U; // 450.5
export const BOARD_CENTER: [number, number] = [8.5 * U, 8.5 * U];

/** 外圈物理格数（格号 1..52） */
export const RING_LEN = 52;
/** 停机坪门口三角门垫（本色 port 圆盘）的位置：飞机起飞后停在这里 */
export const DOOR_POS = 0;
/** 外圈第一格（紧挨门口门垫的那格）在路线上的位置 */
export const RING_START_POS = 1;
/** 一名玩家路线上经过的外圈格数（位置 RING_START_POS..RING_LAST_POS） */
export const RING_STEPS = 50;
/** 外圈最后一格（归位跑道入口格）在路线上的位置 */
export const RING_LAST_POS = RING_START_POS + RING_STEPS - 1; // 50
export const LANE_LEN = 6;
/** 归位直道第 1 格在路线上的位置 */
export const LANE_START_POS = RING_LAST_POS + 1; // 51
/** 到达位置：归位直道第 6 格（最后一格）；必须刚好走到这里才算到达，多出则原路回退 */
export const FINISH_POS = LANE_START_POS + LANE_LEN - 1; // 56
export const LAST_TRACK_POS = FINISH_POS - 1; // 55
export const JUMP_STEP = 4;
/** 归位跑道第 3 格（带彩色条纹）：直道上没有跳跃效果；这格是飞机航道与归位直道的交汇点 */
export const LANE_JUMP_POS = LANE_START_POS + 2; // 53

/** 顺时针座位顺序：蓝 → 绿 → 红 → 黄 */
export const CLOCKWISE: ColorKey[] = ['blue', 'green', 'red', 'yellow'];
export const ALL_COLORS: ColorKey[] = ['yellow', 'blue', 'red', 'green'];

/**
 * 各颜色的「门口第一格」：紧挨停机坪门口门垫的那格外圈格（外圈格号 1..52），路线位置 1。
 * 每个停机坪门口都有一块「浅蓝三角 + 本色圆盘」的门垫方块（飞机起飞后先停在圆盘上，即 DOOR_POS），
 * 门垫方块里另一块彩色三角中的圆点就是门口第一格（颜色是本色之前的那个颜色）；
 * 从门垫出发走 1 步正好落到这里，再走 1 步（位置 2）才是本色格。
 */
export const TAKEOFF_CELL: Record<ColorKey, number> = {
  yellow: 43, // 黄色门垫方块里红色三角中的圆点（与门垫隔着对角线相邻）
  blue: 4, //   蓝色门垫方块里黄色三角中的圆点
  green: 17, // 绿色门垫方块里蓝色三角中的圆点
  red: 30, //   红色门垫方块里绿色三角中的圆点
};

/** 各颜色归位跑道在外圈上的接入格（外圈格号 1..52）；飞机经过此格后转入归位跑道 */
export const LANE_ATTACH_CELL: Record<ColorKey, number> = {
  blue: 1,
  green: 14,
  red: 27,
  yellow: 40,
};

/** 圆点在角落 2x2 双色方块内相对方块中心的对角偏移 */
const CORNER_D = 11.7;

/** 外圈矩形格：格号 → [起始列, 起始行, 列跨度, 行跨度]（单位=格） */
const RING_RECTS: Record<number, [number, number, number, number]> = {
  1: [8, 0, 1, 2], 2: [9, 0, 1, 2], 3: [10, 0, 1, 2],
  5: [11, 2, 2, 1], 6: [11, 3, 2, 1],
  9: [13, 4, 1, 2], 10: [14, 4, 1, 2],
  12: [15, 6, 2, 1], 13: [15, 7, 2, 1], 14: [15, 8, 2, 1], 15: [15, 9, 2, 1], 16: [15, 10, 2, 1],
  18: [14, 11, 1, 2], 19: [13, 11, 1, 2],
  22: [11, 13, 2, 1], 23: [11, 14, 2, 1],
  25: [10, 15, 1, 2], 26: [9, 15, 1, 2], 27: [8, 15, 1, 2], 28: [7, 15, 1, 2], 29: [6, 15, 1, 2],
  31: [4, 14, 2, 1], 32: [4, 13, 2, 1],
  35: [3, 11, 1, 2], 36: [2, 11, 1, 2],
  38: [0, 10, 2, 1], 39: [0, 9, 2, 1], 40: [0, 8, 2, 1], 41: [0, 7, 2, 1], 42: [0, 6, 2, 1],
  44: [2, 4, 1, 2], 45: [3, 4, 1, 2],
  48: [4, 3, 2, 1], 49: [4, 2, 2, 1],
  51: [6, 0, 1, 2], 52: [7, 0, 1, 2],
};

/** 位于角落双色方块中的 16 个外圈格：格号 → [方块中心列(格), 方块中心行(格), sx, sy] */
const BLOCK_SPOTS: Record<number, [number, number, number, number]> = {
  50: [5, 1, 1, 1],
  4: [12, 1, -1, 1],
  11: [16, 5, -1, 1],
  7: [12, 5, -1, -1],
  8: [12, 5, 1, 1],
  17: [16, 12, -1, -1],
  20: [12, 12, 1, -1],
  21: [12, 12, -1, 1],
  24: [12, 16, -1, -1],
  30: [5, 16, 1, -1],
  33: [5, 12, 1, 1],
  34: [5, 12, -1, -1],
  37: [1, 12, 1, -1],
  43: [1, 5, 1, 1],
  46: [5, 5, -1, 1],
  47: [5, 5, 1, -1],
};

/** 外圈 52 个白色圆点的圆心坐标：格号(1..52) → [x, y] */
export const RING_SPOTS: Record<number, [number, number]> = (() => {
  const spots: Record<number, [number, number]> = {};
  for (const key of Object.keys(RING_RECTS)) {
    const cell = Number(key);
    const [c0, r0, cw, rh] = RING_RECTS[cell];
    spots[cell] = [(c0 + cw / 2) * U, (r0 + rh / 2) * U];
  }
  for (const key of Object.keys(BLOCK_SPOTS)) {
    const cell = Number(key);
    const [cu, ru, sx, sy] = BLOCK_SPOTS[cell];
    spots[cell] = [cu * U + sx * CORNER_D, ru * U + sy * CORNER_D];
  }
  return spots;
})();

/** 归位直道的 6 个圆点：[颜色][0..5]（对应路线位置 51..56，其中 56 为到达格） */
export const LANE_SPOTS: Record<ColorKey, [number, number][]> = (() => {
  const mk = (fn: (k: number) => [number, number]) => [0, 1, 2, 3, 4, 5].map(fn) as [number, number][];
  return {
    blue: mk((k) => [(8 + 0.5) * U, (2 + k + 0.5) * U]),
    red: mk((k) => [(8 + 0.5) * U, (14 - k + 0.5) * U]),
    yellow: mk((k) => [(2 + k + 0.5) * U, (8 + 0.5) * U]),
    green: mk((k) => [(14 - k + 0.5) * U, (8 + 0.5) * U]),
  };
})();

/**
 * 各颜色「停机坪门口三角门垫」上的本色圆盘圆心（与 feixingqi-board.svg 的 #port-* 完全一致），
 * 也就是路线位置 0（DOOR_POS）的坐标：飞机起飞后停在三角区域里，而不是外圈跑道上。
 */
const DOOR_BLOCK: Record<ColorKey, [number, number, number, number]> = {
  // [方块中心列(格), 方块中心行(格), sx, sy]
  yellow: [1, 5, -1, -1],
  blue: [12, 1, 1, -1],
  red: [5, 16, -1, 1],
  green: [16, 12, 1, 1],
};
export const DOOR_SPOTS: Record<ColorKey, [number, number]> = (() => {
  const out = {} as Record<ColorKey, [number, number]>;
  for (const color of ALL_COLORS) {
    const [cu, ru, sx, sy] = DOOR_BLOCK[color];
    out[color] = [cu * U + sx * CORNER_D, ru * U + sy * CORNER_D];
  }
  return out;
})();

/** 外圈格颜色：蓝、绿、红、黄循环 */
export function ringColor(cell: number): ColorKey {
  return CLOCKWISE[(cell - 1) % 4];
}

/**
 * 飞机航道（a → b 近路）：棋盘上四条跨过天空的彩色虚线航道，每条连接两个同色外圈格，
 * 沿顺时针方向前进 12 格（跳过中间 11 格）。飞机落在航道入口格 a 时，沿航道直飞到 b，
 * 代替普通的「本色格跳 4 格」；只飞一次、不连锁。
 *
 * 四色航道（外圈格号 a → b，箭头为顺时针飞行方向）：
 *   黄 8 → 20、蓝 21 → 33、红 47 → 7、绿 34 → 46
 * 换算到各自路线位置后，四色统一都是：入口 18 → 出口 30。
 */
export const RUNWAY_FLY_STEPS = 12;
export const RUNWAY_START_POS = 18;
export const RUNWAY_END_POS = RUNWAY_START_POS + RUNWAY_FLY_STEPS; // 30
export const RUNWAY_CELLS: Record<ColorKey, { from: number; to: number }> = {
  yellow: { from: 8, to: 20 },
  blue: { from: 21, to: 33 },
  red: { from: 47, to: 7 },
  green: { from: 34, to: 46 },
};

/**
 * 每条飞机航道与哪条归位直道交汇（交汇格 = 该直道的第 3 格，即棋盘上带条纹的圆点）：
 *   黄航道（右）→ 绿方直道、绿航道（左）→ 黄方直道
 *   红航道（上）→ 蓝方直道、蓝航道（下）→ 红方直道
 * 飞机沿航道飞行时，只击落交汇格上的敌机。
 */
export const RUNWAY_CROSS_LANE: Record<ColorKey, ColorKey> = {
  yellow: 'green',
  green: 'yellow',
  red: 'blue',
  blue: 'red',
};

/** 路线位置是否处于外圈（1..50）：只有外圈上的飞机才会被撞 / 撞人 */
export function isRingPos(pos: number): boolean {
  return pos >= RING_START_POS && pos <= RING_LAST_POS;
}

/** 路线位置(1..50) → 外圈格号(1..52)；位置 0（门垫）不在外圈上 */
export function cellOfPos(color: ColorKey, pos: number): number {
  return ((TAKEOFF_CELL[color] - 1 + (pos - RING_START_POS)) % RING_LEN) + 1;
}

/** 外圈格号(1..52) → 该颜色路线上的外圈位置(1..52)；返回值 > RING_LAST_POS 表示该格不在本颜色的路线上 */
export function posOfCell(color: ColorKey, cell: number): number {
  return ((cell - TAKEOFF_CELL[color] + RING_LEN) % RING_LEN) + RING_START_POS;
}

/** 该位置是否是该颜色的「跳跃格」：只有外圈同色格会跳；到直道门口（RING_LAST_POS=50）不跳，归位直道也没有跳跃 */
export function isJumpPos(color: ColorKey, pos: number): boolean {
  return isRingPos(pos) && pos !== RING_LAST_POS && ringColor(cellOfPos(color, pos)) === color;
}

/** 该位置是否是该颜色「飞机航道的入口格 a」（落到此处沿航道飞到 b，位 30） */
export function isRunwayStart(color: ColorKey, pos: number): boolean {
  return isRingPos(pos) && cellOfPos(color, pos) === RUNWAY_CELLS[color].from;
}

/** 路线位置(0..FINISH_POS) → 棋盘坐标：0 = 门口三角门垫，1..50 = 外圈（50 为直道门口），51..56 = 归位直道（56 为到达格） */
export function posToXY(color: ColorKey, pos: number): [number, number] {
  if (pos <= DOOR_POS) return DOOR_SPOTS[color];
  if (pos < LANE_START_POS) return RING_SPOTS[cellOfPos(color, pos)];
  const laneIdx = Math.min(Math.max(pos - LANE_START_POS, 0), LANE_LEN - 1);
  return LANE_SPOTS[color][laneIdx];
}

/** 路线位置(0..LAST_TRACK_POS) 处的行进朝向（角度制，0 = 朝上，顺时针为正） */
export function posAngle(color: ColorKey, pos: number): number {
  const [x, y] = posToXY(color, pos);
  const next: [number, number] = pos < LAST_TRACK_POS ? posToXY(color, pos + 1) : BOARD_CENTER;
  return angleBetween(x, y, next[0], next[1]);
}

export function angleBetween(x0: number, y0: number, x1: number, y1: number): number {
  return (Math.atan2(x1 - x0, -(y1 - y0)) * 180) / Math.PI;
}

// ---------------------------------------------------------------- 停机坪
export const YARD_ORIGIN: Record<ColorKey, [number, number]> = {
  yellow: [0, 0],
  blue: [13, 0],
  red: [0, 13],
  green: [13, 13],
};
export const YARD_SLOT_OFFSETS: [number, number][] = [
  [26, 26],
  [80, 26],
  [26, 80],
  [80, 80],
];

/** 停机坪停机位坐标：[颜色][0..3] */
export function yardSlotXY(color: ColorKey, slot: number): [number, number] {
  const [c0, r0] = YARD_ORIGIN[color];
  const [ox, oy] = YARD_SLOT_OFFSETS[slot % 4];
  return [c0 * U + ox, r0 * U + oy];
}

// ---------------------------------------------------------------- 终点停机位（中央三角内的小飞机）
/** 蓝色（上方三角）的 4 个终点停机位相对棋盘中心的偏移；其他颜色按顺时针旋转得到 */
const FINISH_OFFSETS_BLUE: [number, number][] = [
  [-24.25, -30.25],
  [-17.75, -35.25],
  [17.75, -35.25],
  [24.25, -30.25],
];
const FINISH_ROT: Record<ColorKey, number> = { blue: 0, green: 1, red: 2, yellow: 3 };

/** 已到达终点的飞机停放坐标（每个颜色 4 个位置） */
export function finishSlotXY(color: ColorKey, slot: number): [number, number] {
  const [dx0, dy0] = FINISH_OFFSETS_BLUE[slot % 4];
  let dx = dx0;
  let dy = dy0;
  const rot = FINISH_ROT[color];
  for (let i = 0; i < rot; i++) {
    const nx = -dy;
    const ny = dx;
    dx = nx;
    dy = ny;
  }
  return [BOARD_CENTER[0] + dx, BOARD_CENTER[1] + dy];
}

/** 到达终点后的飞机朝向（表示飞入中央三角的方向） */
export const FINISH_ANGLE: Record<ColorKey, number> = {
  blue: 180,
  green: -90,
  red: 0,
  yellow: 90,
};

/** 该路线上所有「跳跃格」的位置（用于测试与提示） */
export function jumpPositions(color: ColorKey): number[] {
  const out: number[] = [];
  for (let p = 0; p <= LAST_TRACK_POS; p++) if (isJumpPos(color, p)) out.push(p);
  return out;
}
