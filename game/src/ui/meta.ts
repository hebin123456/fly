import type { AIDifficulty, ColorKey, PlayerState, WeatherKey } from '../core';

export interface ColorMeta {
  key: ColorKey;
  name: string;
  seat: string;
  /** 棋盘上的主色 */
  css: string;
  /** 深一点的文字色 */
  ink: string;
  /** 浅色底 */
  soft: string;
  /** 浅色描边 */
  line: string;
}

export const COLOR_META: Record<ColorKey, ColorMeta> = {
  yellow: { key: 'yellow', name: '黄方', seat: '左上停机坪', css: '#F5A61E', ink: '#8A5300', soft: '#FFF3DC', line: '#F2D8A2' },
  blue: { key: 'blue', name: '蓝方', seat: '右上停机坪', css: '#3955B0', ink: '#22357A', soft: '#E5EAF9', line: '#B7C2EA' },
  red: { key: 'red', name: '红方', seat: '左下停机坪', css: '#A8190F', ink: '#7C120B', soft: '#FBE6E3', line: '#ECB5AF' },
  green: { key: 'green', name: '绿方', seat: '右下停机坪', css: '#307545', ink: '#1E5230', soft: '#E2F0E7', line: '#B5D8C3' },
};

/** 大厅座位卡片的排列顺序（与棋盘四个角落对应：上排黄/蓝，下排红/绿） */
export const SEAT_ORDER: ColorKey[] = ['yellow', 'blue', 'red', 'green'];
/** 顺时针行动顺序 */
export const CLOCKWISE_ORDER: ColorKey[] = ['blue', 'green', 'red', 'yellow'];

export const DIFFS: AIDifficulty[] = ['easy', 'medium', 'hard'];
export const DIFF_META: Record<AIDifficulty, { name: string; desc: string }> = {
  easy: { name: '低级', desc: '随机走子' },
  medium: { name: '中级', desc: '贪心走位' },
  hard: { name: '高级', desc: '会算风险' },
};

/** 三种可选天气的展示信息 */
export const WEATHER_META: Record<WeatherKey, { name: string; short: string; desc: string }> = {
  rain: { name: '下雨', short: '雨', desc: '踩到雨格：停在该格的己方飞机下一回合暂停一回合（仍可操作其它飞机）' },
  typhoon: { name: '台风', short: '台', desc: '踩到风格：飞机被随机吹到外圈其它格子（不会吹进直道）' },
  thunder: { name: '打雷', short: '雷', desc: '踩到雷格：飞机被直接劈回停机坪' },
};

export function playerName(kind: 'human' | 'ai', difficulty?: AIDifficulty): string {
  if (kind === 'human') return '你';
  return `电脑·${DIFF_META[difficulty ?? 'medium'].name}`;
}

export function labelOfPlayer(p: PlayerState): string {
  return playerName(p.kind, p.difficulty);
}

/** 与棋盘 SVG 中一致的飞机图形路径（机头朝上，中心在原点） */
export const PLANE_D =
  'M0-9.4C1.1-9.4 1.7-8.5 1.7-7.3L1.7-2.5L10.3 1.2C11.1 1.5 11 2.7 10 2.7L1.7 2.7L1.7 7.6L3.8 8.1C4.3 8.3 4.2 9 3.6 9.1L-3.6 9.1C-4.2 9-4.3 8.3-3.8 8.1L-1.7 7.6L-1.7 2.7L-10 2.7C-11 2.7-11.1 1.5-10.3 1.2L-1.7-2.5L-1.7-7.3C-1.7-8.5-1.1-9.4 0-9.4Z';

export function planeSvg(fill: string, size = 18): string {
  return `<svg class="plane-glyph" width="${size}" height="${size}" viewBox="-12 -12 24 24" aria-hidden="true"><path d="${PLANE_D}" fill="${fill}"/></svg>`;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
