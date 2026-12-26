export * from './types';
export * from './rng';
export * from './board';
export * from './engine';
export * from './ai';
export * from './gomoku';
export * from './reversi';

// 飞行棋客户端和电脑托管共用的 1× 节奏（毫秒）。
export const FLY_ROLL_MS = 720;
export const FLY_TURN_PAUSE_MS = 650;
