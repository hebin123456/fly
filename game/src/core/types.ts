/** 颜色标识（与棋盘四色一致：黄=左上、蓝=右上、红=左下、绿=右下） */
export type ColorKey = 'yellow' | 'blue' | 'red' | 'green';

export type SeatKind = 'human' | 'ai';

export type AIDifficulty = 'easy' | 'medium' | 'hard';

/** 出子条件：仅 6 点 / 5 或 6 点 */
export type LaunchRule = 'six-only' | 'five-or-six';

/** 天气类型：下雨 / 台风 / 打雷 */
export type WeatherKey = 'rain' | 'typhoon' | 'thunder';

export const WEATHER_KEYS: WeatherKey[] = ['rain', 'typhoon', 'thunder'];

export interface RuleConfig {
  launch: LaunchRule;
  /** first 为首位完成即结束，all 为决出所有名次 */
  ranking?: 'first' | 'all';
  /** 启用哪些天气（默认全关） */
  weathers?: WeatherKey[];
  /** 多架同色飞机在外圈或归位直道同格可叠子编队一起走（默认关） */
  stack?: boolean;
}

/** 盘面上的一处天气：只出现在外圈某格（格号 1..52），每种天气同时最多一个 */
export interface WeatherState {
  kind: WeatherKey;
  /** 外圈格号 1..52 */
  cell: number;
  /** 含当前回合，连投不扣减 */
  turnsLeft: number;
}

export interface SeatConfig {
  color: ColorKey;
  kind: SeatKind;
  /** kind === 'ai' 时必填 */
  difficulty?: AIDifficulty;
}

export type PlaneStatus = 'hangar' | 'track' | 'finished';

export interface PlaneState {
  /** 0..3 */
  id: number;
  color: ColorKey;
  status: PlaneStatus;
  /**
   * 'track' 时：0 表示停机坪门口的三角门垫（DOOR_POS，起飞后的停放处），1..50 表示外圈路线位置，
   * 51..55 表示归位直道第 1..5 格；'finished' 时等于 56（FINISH_POS，直道第 6 格 = 到达格）；'hangar' 时为 -1（无意义）。
   */
  pos: number;
  /**
   * 被「下雨」淋到后：在 turnSerial 等于该值的自己的那个回合不能移动（暂停一回合）。
   * 未暂停 / 已恢复时无意义。
   */
  pausedSerial?: number;
}

export interface PlayerState {
  /** 已取得名次后离桌，保留本局成绩归属 */
  rankedName?: string;
  color: ColorKey;
  kind: SeatKind;
  difficulty?: AIDifficulty;
  planes: PlaneState[];
}

export interface CaptureInfo {
  color: ColorKey;
  planeId: number;
  /** 被撞时所在的外圈路线位置（1..50）或归位直道交汇格（53） */
  pos: number;
}

export interface Move {
  /** 本次一起移动的第一架飞机（编队时等于 planeIds[0]） */
  planeId: number;
  /**
   * 本次一起移动的全部飞机：叠子开启时，同色飞机在外圈或归位直道同一格上编队，掷一次骰子整队一起走；
   * 门垫（起飞）仍是单架移动，planeIds 只有 1 项。
   */
  planeIds: number[];
  kind: 'launch' | 'advance';
  /** 移动前位置；起飞为 null */
  fromPos: number | null;
  /** 骰子步进后的落点（含终点反弹，跳跃之前） */
  landingPos: number;
  /** 跳跃/飞跃后的最终位置（56 表示到达终点） */
  finalPos: number;
  jumped: boolean;
  /**
   * 是否走了飞机航道近路（a → b）：落到（或跳到）航道入口格时沿航道直飞 12 格（跳过 11 格）。
   * 为 true 时 jumped 也为 true。
   */
  runway: boolean;
  /**
   * 走到 a 后飞到 b，且飞到 b 时没有撞掉敌机，因此又完成了一次本色格 +4 跳。
   * 若飞到 b 时撞掉了敌机，或本来就是「跳到 a」，则为 false。
   */
  runwayJump: boolean;
  /** 走到 a 时撞掉了 a 上的敌机：停在 a，不飞航道 */
  runwayBlocked: boolean;
  bounced: boolean;
  /** 被击落回停机坪的敌机（攻方胜或同归于尽时才有） */
  captured: CaptureInfo[];
  /** 攻方飞机被撞回停机坪（同归于尽或撞不过时整队回停机坪） */
  selfLost: boolean;
  finished: boolean;
  /** 本次走法最终停在天气格上时触发的天气效果；没有触发为 null */
  weather: MoveWeather | null;
}

/** 一次走法踩中天气后的效果描述 */
export interface MoveWeather {
  kind: WeatherKey;
  /** 触发天气的外圈格号（1..52） */
  cell: number;
  /** 受影响的己方飞机：下雨为停留在该格的全部己方飞机；台风/打雷为本次移动的飞机 */
  planeIds: number[];
  /** 下雨：这些飞机下一回合不能移动 */
  paused: boolean;
  /** 打雷：这些飞机被劈回停机坪 */
  home: boolean;
  /** 台风：被随机吹到的外圈格号与对应路线位置 */
  typhoonCell: number | null;
  typhoonPos: number | null;
}

export type GamePhase = 'await-roll' | 'await-move' | 'game-over';

export interface GameState {
  rules: RuleConfig;
  /** 行动顺序（按顺时针排列，人类玩家在前） */
  players: PlayerState[];
  /** 当前行动玩家下标 */
  turn: number;
  phase: GamePhase;
  dice: number | null;
  /** 上一颗骰子属于谁，换人或重连时仍显示原玩家的点数颜色 */
  diceColor: ColorKey | null;
  /** 当前玩家连续掷出 6 的次数（用于提示） */
  sixStreak: number;
  /** 已经掷骰的总次数 */
  rollCount: number;
  legalMoves: Move[];
  winner: ColorKey | null;
  /** 按名次固定槽位，尚未确定的名次为 null。完成者从前排，认输者从后排。 */
  standings: (ColorKey | null)[];
  resigned: ColorKey[];
  /** 认输的座位（服务端判定认输结束时写入） */
  resignedBy?: ColorKey | null;
  /** 盘面上现有的天气（只在外圈，每种天气最多一个） */
  weathers: WeatherState[];
  /**
   * 回合序号：每经过一个座位 +1（包括跳过已定名次的座位）（掷出 6 连投不增加）。
   * 用于判断「下雨暂停一回合」：被淋到的飞机在 turnSerial === pausedSerial 的那个自己的回合不能移动。
   */
  turnSerial: number;
}

export type GameEvent =
  | { type: 'roll'; color: ColorKey; dice: number }
  | { type: 'no-moves'; color: ColorKey }
  | { type: 'extra-roll'; color: ColorKey }
  | { type: 'turn'; color: ColorKey }
  | { type: 'move'; color: ColorKey; move: Move }
  | { type: 'rank'; color: ColorKey; place: number }
  | { type: 'resign'; seat: ColorKey; winner: ColorKey | null }
  | { type: 'win'; color: ColorKey }
  | { type: 'weather-spawn'; weather: WeatherState }
  | { type: 'weather-expire'; weather: WeatherState }
  | { type: 'weather-rain'; weather: MoveWeather; color: ColorKey }
  | { type: 'weather-typhoon'; weather: MoveWeather; color: ColorKey }
  | { type: 'weather-thunder'; weather: MoveWeather; color: ColorKey };

export interface EngineResult {
  state: GameState;
  events: GameEvent[];
}
