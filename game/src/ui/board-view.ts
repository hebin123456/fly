/** 棋盘与飞机共享 450.5 × 450.5 的地面坐标。交互层随桌面一起变换。 */
import { aircraft, flightTable } from './flight-table';
import './flight-table.css';
import {
  BOARD_SIZE,
  DOOR_POS,
  FINISH_POS,
  RING_SPOTS,
  U,
  cellOfPos,
  isRingPos,
  moveLegs,
  posAngle,
  posToXY,
  yardSlotXY,
} from '../core';
import type { ColorKey, GameState, Move, PlayerState, WeatherKey, WeatherState } from '../core';

const NS = 'http://www.w3.org/2000/svg';
const COLOR_ORDER: ColorKey[] = ['yellow', 'blue', 'red', 'green'];

export interface PieceLayout {
  x: number;
  y: number;
  angle: number;
  scale: number;
  /** 已到达终点：棋子回到停机坪机位，右上角画五角星 */
  done?: boolean;
  altitude?: number;
}

/** 同一格叠放时的偏移（单位：棋盘坐标 px） */
const CLUSTER_OFFSETS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [[-5.5, 0], [5.5, 0]],
  3: [[0, -5.8], [5.5, 3.6], [-5.5, 3.6]],
  4: [[5, -5], [5, 5], [-5, 5], [-5, -5]],
};
const STACK_SCALE: Record<number, number> = { 1: 1, 2: 0.65, 3: 0.55, 4: 0.51 };
const SPOT_R = 9.4;
/** 天气图标用的云朵轮廓（局部坐标，中心大约在 (0,-7)） */
const CLOUD_PATH =
  'M-8.2,-2.2 C-10.8,-2.2 -12,-4.2 -12,-6.2 C-12,-8.7 -10.1,-10.3 -7.8,-10.3 C-7.1,-12.9 -4.8,-14.2 -2.4,-14.2 C0.1,-14.2 2.2,-12.7 2.9,-10.5 C3.6,-11.2 4.6,-11.6 5.7,-11.6 C8.3,-11.6 10.3,-9.6 10.3,-7.1 C12.1,-6.8 13.4,-5.2 13.4,-3.4 C13.4,-2.6 12.9,-2.2 12.2,-2.2 Z';
const DROP_PATH = 'M0,0 C1.8,2.2 1.8,4.6 0,4.6 C-1.8,4.6 -1.8,2.2 0,0 Z';

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function animEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** 三种天气的小动画图形（纯 SVG + SMIL，不依赖外部资源） */
function buildWeatherArt(kind: WeatherKey): SVGGElement {
  const art = svgEl('g', { class: 'wx-art' });
  if (kind === 'rain') {
    art.append(
      svgEl('path', { d: CLOUD_PATH, fill: '#eaf5ff', stroke: '#3b7fb8', 'stroke-width': 1.15, 'stroke-linejoin': 'round' }),
    );
    const drops: [number, string][] = [
      [-6.4, '0s'],
      [0, '0.3s'],
      [6.4, '0.6s'],
    ];
    for (const [x, begin] of drops) {
      const holder = svgEl('g', { transform: `translate(${x},0)` });
      const mover = svgEl('g');
      mover.append(
        animEl('animateTransform', {
          attributeName: 'transform',
          type: 'translate',
          values: '0,-1.5; 0,3.6; 0,-1.5',
          dur: '0.9s',
          begin,
          repeatCount: 'indefinite',
        }),
        animEl('animate', { attributeName: 'opacity', values: '0; 1; 1; 0', keyTimes: '0; 0.25; 0.72; 1', dur: '0.9s', begin, repeatCount: 'indefinite' }),
        svgEl('path', { d: DROP_PATH, fill: '#2b8fe0' }),
      );
      holder.append(mover);
      art.append(holder);
    }
    return art;
  }
  if (kind === 'thunder') {
    art.append(
      svgEl('path', { d: CLOUD_PATH, fill: '#dbe4ee', stroke: '#475569', 'stroke-width': 1.15, 'stroke-linejoin': 'round' }),
    );
    const boltWrap = svgEl('g');
    boltWrap.append(
      animEl('animate', { attributeName: 'opacity', values: '1; 0.2; 1; 0.3; 1', keyTimes: '0; 0.12; 0.24; 0.34; 1', dur: '1.8s', repeatCount: 'indefinite' }),
      svgEl('path', {
        d: 'M0.8,-2.2 L5.4,-2.2 L2,1.8 L5.2,1.8 L-1.8,9.8 L0.2,4 L-2.8,4 Z',
        fill: '#fbbf24',
        stroke: '#b45309',
        'stroke-width': 0.85,
        'stroke-linejoin': 'round',
      }),
    );
    art.append(boltWrap);
    return art;
  }
  // typhoon：三股旋转气流 + 台风眼
  const spin = svgEl('g');
  spin.append(
    animEl('animateTransform', {
      attributeName: 'transform',
      type: 'rotate',
      from: '0',
      to: '360',
      dur: '2.2s',
      repeatCount: 'indefinite',
    }),
  );
  const armColors = ['#0e7490', '#0ea5c9', '#38bdf8'];
  for (let i = 0; i < 3; i++) {
    const arm = svgEl('g', { transform: `rotate(${i * 120})` });
    arm.append(
      svgEl('path', {
        d: 'M2.4,-1.4 C3.6,-5.2 6.8,-7.5 10.2,-6.6',
        fill: 'none',
        stroke: armColors[i],
        'stroke-width': 2.6,
        'stroke-linecap': 'round',
      }),
    );
    spin.append(arm);
  }
  art.append(spin, svgEl('circle', { r: 1.9, fill: '#0f766e', stroke: '#ffffff', 'stroke-width': 0.9 }));
  return art;
}

/** 在途飞机所在「物理格」的键：门口门垫按颜色，外圈按格号，归位跑道按颜色+位置 */
export function cellKeyOf(color: ColorKey, pos: number): string {
  if (pos === DOOR_POS) return `d${color}`;
  return isRingPos(pos) ? `r${cellOfPos(color, pos)}` : `l${color}${pos}`;
}

/** 计算当前状态下每架飞机的绘制位置（含叠放偏移、朝向、缩放） */
export function layoutPieces(state: GameState): Map<string, PieceLayout> {
  const out = new Map<string, PieceLayout>();
  const groups = new Map<string, { color: ColorKey; planeId: number; pos: number }[]>();

  for (const player of state.players) {
    for (const plane of player.planes) {
      const key = `${player.color}-${plane.id}`;
      if (plane.status === 'hangar') {
        const [x, y] = yardSlotXY(player.color, plane.id);
        out.set(key, { x, y, angle: PARK_ANGLE[player.color], scale: PARK_SCALE });
      } else if (plane.status === 'finished') {
        // 到达的棋子回到停机坪自己的机位，右上角标记五角星
        const [x, y] = yardSlotXY(player.color, plane.id);
        out.set(key, { x, y, angle: PARK_ANGLE[player.color], scale: PARK_SCALE, done: true });
      } else {
        const gk = cellKeyOf(player.color, plane.pos);
        const arr = groups.get(gk) ?? [];
        arr.push({ color: player.color, planeId: plane.id, pos: plane.pos });
        groups.set(gk, arr);
      }
    }
  }

  for (const arr of groups.values()) {
    arr.sort((a, b) => COLOR_ORDER.indexOf(a.color) - COLOR_ORDER.indexOf(b.color) || a.planeId - b.planeId);
    const n = Math.min(arr.length, 4);
    arr.forEach((item, i) => {
      const [bx, by] = posToXY(item.color, item.pos);
      const [ox, oy] = CLUSTER_OFFSETS[n][Math.min(i, n - 1)];
      out.set(`${item.color}-${item.planeId}`, {
        x: bx + ox,
        y: by + oy,
        angle: posAngle(item.color, item.pos),
        scale: STACK_SCALE[n] * TRACK_SCALE,
      });
    });
  }
  return out;
}

// 停机坪中的飞机朝向各自的出口。
const PARK_ANGLE = { yellow: 135, blue: -135, red: 45, green: -45 };
const PARK_SCALE = 1.03;
const TRACK_SCALE = .78;

interface Mover {
  id: number;
  el: HTMLDivElement;
  cur: PieceLayout;
  ox: number;
  oy: number;
  destScale: number;
}

export class BoardView {
  private svg!: SVGSVGElement;
  private weatherLayer!: SVGGElement;
  private piecesLayer!: HTMLDivElement;
  private choicesLayer!: SVGGElement;
  private pieceEls = new Map<string, HTMLDivElement>();
  private weatherSig = '';
  private mounted = false;
  /** 动画速度倍率（1 = 正常；<1 更快，供 ?fast=1 或测试使用） */
  speed = 1;

  mount(container: HTMLElement): void {
    if (this.mounted) return;
    container.innerHTML = flightTable();
    const svg = container.querySelector<SVGSVGElement>('.board-svg')!;
    this.svg = svg;
    this.weatherLayer = svgEl('g', { id: 'fx-weather' });
    this.piecesLayer = container.querySelector<HTMLDivElement>('#fx-pieces')!;
    this.choicesLayer = svgEl('g', { id: 'fx-choices' });
    svg.append(this.weatherLayer, this.choicesLayer);
    this.mounted = true;
  }

  get boardSvg(): SVGSVGElement {
    return this.svg;
  }

  // ------------------------------------------------------------ 天气绘制
  private drawWeather(weathers: WeatherState[]): void {
    const sig = weathers
      .map((w) => `${w.kind}:${w.cell}:${w.turnsLeft}`)
      .sort()
      .join('|');
    if (sig === this.weatherSig) return;
    this.weatherSig = sig;
    this.weatherLayer.innerHTML = '';
    for (const w of weathers) {
      const xy = RING_SPOTS[w.cell];
      if (!xy) continue;
      const [x, y] = xy;
      const g = svgEl('g', {
        class: `weather weather-${w.kind}`,
        'data-kind': w.kind,
        'data-cell': w.cell,
        transform: `translate(${x} ${y})`,
      });
      const art = buildWeatherArt(w.kind);
      art.setAttribute('transform', 'scale(.8)');
      g.append(svgEl('circle', { r: 10, fill: '#ffffff', 'fill-opacity': 0.65 }), art);
      // 长方格的角标沿长边摆放，转角格则朝三角形的直角摆放。
      const dx = x - Math.round(x / U) * U, dy = y - Math.round(y / U) * U;
      const offset = Math.abs(dx) < 1 ? '16 0' : Math.abs(dy) < 1 ? '0 -16' : `${6 * Math.sign(dx)} ${6 * Math.sign(dy)}`;
      const badge = svgEl('g', { class: 'weather-turns', transform: `translate(${offset})` });
      const count = svgEl('text', { 'text-anchor': 'middle', y: 4.5, fill: 'white', 'font-size': 13, 'font-weight': 800 });
      count.textContent = String(w.turnsLeft);
      badge.append(svgEl('circle', { r: 8, fill: w.turnsLeft === 1 ? '#b6450b' : '#183956', stroke: 'white', 'stroke-width': 1.5 }), count);
      g.append(badge);
      this.weatherLayer.append(g);
    }
  }

  /** 踩中天气时的一次性爆点特效 */
  private showWeatherBurst(kind: WeatherKey, x: number, y: number): void {
    const g = svgEl('g', { class: `wx-burst wx-burst-${kind}`, transform: `translate(${x.toFixed(2)},${y.toFixed(2)})` });
    const inner = svgEl('g', { transform: 'scale(0.9)' });
    inner.append(
      animEl('animateTransform', { attributeName: 'transform', type: 'scale', values: '0.7; 1.35; 1.75', dur: '0.85s', fill: 'freeze' }),
      animEl('animate', { attributeName: 'opacity', values: '0.75; 1; 0', keyTimes: '0; 0.3; 1', dur: '0.85s', fill: 'freeze' }),
      buildWeatherArt(kind),
    );
    g.append(inner);
    this.choicesLayer.append(g);
    window.setTimeout(() => g.remove(), 950);
  }

  // ------------------------------------------------------------ 棋子绘制
  private applyTransform(g: HTMLDivElement, p: PieceLayout): void {
    // 位置用棋盘百分比，飞行高度使用与棋盘同比缩放的世界单位。
    g.style.left = `${100 * p.x / BOARD_SIZE}%`;
    g.style.top = `${100 * p.y / BOARD_SIZE}%`;
    g.style.transform = `translate(-50%, -50%) scale3d(${p.scale},${p.scale},${p.scale})`;
    g.style.setProperty('--yaw', `${p.angle}deg`);
    g.style.setProperty('--lift', String(p.altitude ?? 0));
  }

  private drawPieces(layout: Map<string, PieceLayout>): void {
    for (const [key, el] of this.pieceEls) {
      if (!layout.has(key)) {
        el.remove();
        this.pieceEls.delete(key);
      }
    }
    for (const player of this._playersInOrder(layout)) {
      const key = `${player.color}-${player.planeId}`;
      let g = this.pieceEls.get(key);
      if (!g) {
        g = document.createElement('div');
        g.className = 'piece';
        g.dataset.key = key;
        g.dataset.color = player.color;
        g.innerHTML = aircraft(player.color);
        this.piecesLayer.append(g);
        this.pieceEls.set(key, g);
      }
      g.classList.toggle('done', !!player.layout.done);
      this.applyTransform(g, player.layout);
    }
  }

  /** 仅为保持稳定的绘制顺序（黄→蓝→红→绿），不影响布局 */
  private _playersInOrder(layout: Map<string, PieceLayout>): { color: ColorKey; planeId: number; layout: PieceLayout }[] {
    const out: { color: ColorKey; planeId: number; layout: PieceLayout }[] = [];
    for (const color of COLOR_ORDER) {
      for (let id = 0; id < 4; id++) {
        const l = layout.get(`${color}-${id}`);
        if (l) out.push({ color, planeId: id, layout: l });
      }
    }
    return out;
  }

  /** 按引擎状态重绘全部棋子与天气 */
  render(state: GameState): void {
    this.drawWeather(state.weathers ?? []);
    this.drawPieces(layoutPieces(state));
  }

  /** 换桌时销毁旧飞机，阻止上一局的动画修改新对局。 */
  reset(): void {
    this.pieceEls.clear();
    this.piecesLayer.replaceChildren();
    this.clearChoices();
  }

  /** 大厅预览：只摆放已入座颜色的停机坪飞机 */
  renderYardPreview(colors: ColorKey[]): void {
    this.drawWeather([]);
    const layout = new Map<string, PieceLayout>();
    for (const color of colors) {
      for (let id = 0; id < 4; id++) {
        const [x, y] = yardSlotXY(color, id);
        layout.set(`${color}-${id}`, { x, y, angle: PARK_ANGLE[color], scale: PARK_SCALE });
      }
    }
    this.drawPieces(layout);
  }

  // ------------------------------------------------------------ 可走步高亮
  clearChoices(): void {
    this.choicesLayer.innerHTML = '';
  }

  /**
   * 为当前玩家的合法走法绘制高亮：来源飞机呼吸圈 + 落点虚线圈（都可点击）。
   * @param onPick 点击后的回调；起飞时第二个参数为被点击的停机位编号
   */
  showChoices(state: GameState, onPick: (move: Move, slot?: number) => void): void {
    this.clearChoices();
    const player = state.players[state.turn];
    const color = player.color;
    const layout = layoutPieces(state);
    const seenDst = new Set<string>();
    const dstEls: SVGElement[] = [];

    const makeChoice = (kind: 'src' | 'dst', x: number, y: number, onClick: () => void): SVGGElement => {
      const g = svgEl('g', { class: `choice choice-${kind}`, transform: `translate(${x.toFixed(2)},${y.toFixed(2)})` });
      if (kind === 'src') {
        g.append(svgEl('circle', { class: 'src-ring', r: 13.6 }), svgEl('circle', { class: 'hit', r: 15.5 }));
      } else {
        g.append(svgEl('circle', { class: 'dst-ring', r: 11.4 }), svgEl('circle', { class: 'dst-dot', r: 3.4 }), svgEl('circle', { class: 'hit', r: 14 }));
      }
      g.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onClick();
      });
      return g;
    };

    for (const move of state.legalMoves) {
      if (move.kind === 'launch') {
        for (const plane of player.planes) {
          if (plane.status !== 'hangar') continue;
          const [x, y] = yardSlotXY(color, plane.id);
          this.choicesLayer.append(makeChoice('src', x, y, () => onPick(move, plane.id)));
        }
      } else {
        const pos = layout.get(`${color}-${move.planeId}`);
        if (pos) {
          const src = makeChoice('src', pos.x, pos.y, () => onPick(move));
          if (pos.scale < TRACK_SCALE) {
            // 叠在同一格时缩小各自的点击半径，防止最后绘制的飞机覆盖其他飞机。
            src.querySelector('.src-ring')!.setAttribute('r', '6');
            src.querySelector('.hit')!.setAttribute('r', '6');
          }
          src.dataset.planeId = String(move.planeId);
          if (state.legalMoves.length > 1) {
            const [x, y] = posToXY(color, move.fromPos!);
            const dx = pos.x < x ? -7 : 7, dy = pos.y > y ? 7 : -7;
            const badge = svgEl('g', { transform: `translate(${dx} ${dy})`, 'pointer-events': 'none' });
            const text = svgEl('text', { 'text-anchor': 'middle', y: 3.3, fill: 'white', 'font-size': 9, 'font-weight': 800 });
            text.textContent = String(move.planeId + 1);
            badge.append(svgEl('circle', { r: 6.4, fill: '#163359', stroke: 'white', 'stroke-width': 1 }), text);
            src.append(badge);
          }
          this.choicesLayer.append(src);
        }
      }

      // 起飞口已有飞机时，点击该位置只表示移动原机，出子请点停机坪或独立按钮。
      if (move.kind === 'launch' && player.planes.some(p => p.status === 'track' && p.pos === DOOR_POS)) continue;

      // 落点标记（到达时标在直道最后一格）
      const dxy = posToXY(color, move.finalPos);
      const dk = `${Math.round(dxy[0])},${Math.round(dxy[1])}`;
      if (!seenDst.has(dk)) {
        seenDst.add(dk);
        const g = makeChoice('dst', dxy[0], dxy[1], () => onPick(move));
        if (move.runway) g.classList.add('is-runway');
        else if (move.jumped) g.classList.add('is-jump');
        if (move.finished) g.classList.add('is-finish');
        if (move.bounced) g.classList.add('is-bounce');
        if (move.weather) {
          g.classList.add('is-weather');
          g.dataset.weather = move.weather.kind;
        }
        dstEls.push(g);
      }
    }
    // 落点与另一架可选飞机重合时，优先响应飞机本身，避免误走前一架。
    this.choicesLayer.prepend(...dstEls);
  }

  // ------------------------------------------------------------ 飞行动画
  private tween(g: HTMLDivElement, from: PieceLayout, to: PieceLayout, ms: number, arc = 0): Promise<void> {
    return new Promise((resolve) => {
      if (ms <= 0) {
        this.applyTransform(g, to);
        resolve();
        return;
      }
      const t0 = performance.now();
      const dA = ((to.angle - from.angle + 540) % 360) - 180;
      const len = Math.hypot(to.x - from.x, to.y - from.y);
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / ms);
        const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        if (!g.isConnected) return resolve();
        const height = arc ? Math.min(48, 20 + len * .19) : 3.5;
        this.applyTransform(g, {
          x: from.x + (to.x - from.x) * e,
          y: from.y + (to.y - from.y) * e,
          angle: from.angle + dA * e,
          scale: from.scale + (to.scale - from.scale) * e,
          altitude: Math.sin(Math.PI * e) * height,
        });
        if (t < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  /**
   * 播放一步走法的动画（DOM 应当仍停留在 before 状态）。
   * 编队（多架叠子）会整组同时移动；天气效果（雨/台风/雷）在走到落点后播放。
   * @param fromSlot 起飞的停机位（玩家点击的那个停机位）
   */
  async animateMove(before: GameState, move: Move, fromSlot?: number): Promise<void> {
    const player: PlayerState = before.players[before.turn];
    const color = player.color;
    const layoutBefore = layoutPieces(before);
    const ids =
      move.kind === 'launch'
        ? [fromSlot ?? move.planeId]
        : move.planeIds && move.planeIds.length
          ? [...move.planeIds]
          : [move.planeId];

    const startBase: [number, number] =
      move.kind === 'launch' ? [0, 0] : posToXY(color, move.fromPos ?? 0);
    const destScale = TRACK_SCALE * STACK_SCALE[Math.min(ids.length, 4)];

    const movers: Mover[] = [];
    for (const id of ids) {
      const key = `${color}-${id}`;
      const el = this.pieceEls.get(key);
      if (!el) continue;
      this.piecesLayer.append(el); // 置顶
      let cur: PieceLayout;
      if (move.kind === 'launch') {
        const [x, y] = yardSlotXY(color, id);
        cur = { x, y, angle: PARK_ANGLE[color], scale: PARK_SCALE };
        this.applyTransform(el, cur);
      } else {
        const l = layoutBefore.get(key);
        cur = l ? { ...l } : { x: startBase[0], y: startBase[1], angle: 0, scale: 1 };
      }
      movers.push({
        id,
        el,
        cur,
        ox: move.kind === 'launch' ? 0 : cur.x - startBase[0],
        oy: move.kind === 'launch' ? 0 : cur.y - startBase[1],
        destScale,
      });
    }
    if (!movers.length) return;

    // 换桌或重新开局会重新创建棋子。旧动画不得操作新对局的 DOM。
    const stale = () => !movers[0].el.isConnected;
    const tweenAll = async (ms: number, arc: number, targetOf: (m: Mover) => PieceLayout): Promise<void> => {
      await Promise.all(
        movers.map(async (m) => {
          const target = targetOf(m);
          await this.tween(m.el, m.cur, target, ms, arc);
          m.cur = target;
        }),
      );
    };

    const legs = moveLegs(move);
    // 反弹时：先正向走到终点（forwardCount 步），之后的段是往回走
    const forwardCount = move.kind === 'advance' ? FINISH_POS - (move.fromPos ?? 0) : 1;
    for (let i = 0; i < legs.length; i++) {
      if (stale()) return;
      const { pos, kind } = legs[i];
      const isFinal = i === legs.length - 1;
      if (isFinal && move.finished) {
        // 到达：先走到直道最后一格（位置 56），再飞回停机坪自己的机位；随后 render 会画上五角星
        const [fx, fy] = posToXY(color, FINISH_POS);
        const arrive: PieceLayout = { x: fx, y: fy, angle: posAngle(color, FINISH_POS), scale: TRACK_SCALE };
        await tweenAll(200 * this.speed, 0, () => arrive);
        await tweenAll(560 * this.speed, 1, (m) => {
          const [hx, hy] = yardSlotXY(color, m.id);
          return { x: hx, y: hy, angle: PARK_ANGLE[color], scale: PARK_SCALE, done: true };
        });
        continue;
      }
      const [tx, ty] = posToXY(color, pos);
      const targetAngle = posAngle(color, pos);
      let ms = 105;
      if (move.kind === 'launch') ms = 460;
      else if (kind === 'runway') ms = 620;
      else if (kind === 'jump') ms = 430;
      else if (move.bounced && i >= forwardCount) ms = 80;
      const arc = kind === 'runway' || kind === 'jump' || move.kind === 'launch' ? 1 : 0;
      await tweenAll(ms * this.speed, arc, (m) => ({
        x: tx + m.ox,
        y: ty + m.oy,
        angle: targetAngle,
        scale: m.destScale,
      }));
    }

    if (stale()) return;
    // —— 天气效果动画 ——
    const wx = move.weather;
    if (wx) {
      const [wxX, wxY] = RING_SPOTS[wx.cell] ?? [0, 0];
      this.showWeatherBurst(wx.kind, wxX, wxY);
      if (wx.home) {
        // 打雷：劈回停机坪
        await tweenAll(520 * this.speed, 1, (m) => {
          const [hx, hy] = yardSlotXY(color, m.id);
          return { x: hx, y: hy, angle: PARK_ANGLE[color], scale: PARK_SCALE };
        });
      } else if (wx.typhoonPos != null) {
        // 台风：被吹到外圈另一格
        const [tx, ty] = posToXY(color, wx.typhoonPos);
        const targetAngle = posAngle(color, wx.typhoonPos);
        await tweenAll(560 * this.speed, 1, (m) => ({
          x: tx + m.ox,
          y: ty + m.oy,
          angle: targetAngle,
          scale: m.destScale,
        }));
      }
      // 下雨：飞机留在原地，只播放雨滴特效
    }

    if (stale()) return;
    // 攻方被撞回停机坪（同归于尽 / 撞不过）
    const jobs: Promise<void>[] = [];
    if (move.selfLost) {
      for (const m of movers) {
        const [x, y] = yardSlotXY(color, m.id);
        jobs.push(this.tween(m.el, { ...m.cur }, { x, y, angle: PARK_ANGLE[color], scale: PARK_SCALE }, 480 * this.speed, 1));
      }
    }

    // 被撞的飞机沿弧线飞回停机坪
    for (const cap of move.captured) {
      const vg = this.pieceEls.get(`${cap.color}-${cap.planeId}`);
      const from = layoutBefore.get(`${cap.color}-${cap.planeId}`);
      if (!vg || !from) continue;
      this.piecesLayer.append(vg);
      const [x, y] = yardSlotXY(cap.color, cap.planeId);
      jobs.push(this.tween(vg, { ...from }, { x, y, angle: PARK_ANGLE[cap.color], scale: PARK_SCALE }, 480 * this.speed, 1));
    }
    if (jobs.length) await Promise.all(jobs);
  }

  /** 高亮某一格（例如刚掷出的落点 / 提示） */
  pulseCell(x: number, y: number, className = 'fx-ping'): void {
    const g = svgEl('g', { class: className, transform: `translate(${x.toFixed(2)},${y.toFixed(2)})` });
    g.append(svgEl('circle', { r: 11, fill: 'none', stroke: '#ffffff', 'stroke-width': 2.4 }));
    this.choicesLayer.append(g);
    window.setTimeout(() => g.remove(), 900);
  }
}

export { SPOT_R, RING_SPOTS };
