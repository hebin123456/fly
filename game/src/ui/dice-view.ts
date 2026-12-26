import { sleep } from './meta';

const NS = 'http://www.w3.org/2000/svg';

/** 3x3 点阵中各点面数的点位（列, 行） */
const PIPS: Record<number, [number, number][]> = {
  1: [[1, 1]],
  2: [[0, 0], [2, 2]],
  3: [[0, 0], [1, 1], [2, 2]],
  4: [[0, 0], [2, 0], [0, 2], [2, 2]],
  5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]],
  6: [[0, 0], [1, 0], [2, 0], [0, 2], [1, 2], [2, 2]],
};
const GRID = [22, 36, 50];

export class DiceView {
  private svg: SVGSVGElement;
  private pips: SVGGElement;
  private die: SVGRectElement;
  private face: number | null = null;

  constructor(private root: HTMLElement) {
    this.root.innerHTML =
      `<svg viewBox="0 0 72 72" class="dice-svg" aria-hidden="true">` +
      `<rect class="dice-body" x="4" y="4" width="64" height="64" rx="15" fill="#ffffff" stroke="#dbe3ee" stroke-width="2"/>` +
      `<g class="dice-pips"></g></svg>`;
    this.svg = this.root.querySelector('svg')!;
    this.pips = this.svg.querySelector('.dice-pips')!;
    this.die = this.svg.querySelector('.dice-body')!;
    this.setFace(null);
  }

  /** 静态展示某个点数（null = 空面） */
  setFace(face: number | null, color = '#1f2937'): void {
    this.face = face;
    this.pips.innerHTML = '';
    this.svg.classList.toggle('empty', face == null);
    if (face == null || !PIPS[face]) {
      // 空面：显示一个虚点占位
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', '36');
      c.setAttribute('cy', '36');
      c.setAttribute('r', '5');
      c.setAttribute('fill', '#cbd5e1');
      this.pips.append(c);
      return;
    }
    for (const [col, row] of PIPS[face]) {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', String(GRID[col]));
      c.setAttribute('cy', String(GRID[row]));
      c.setAttribute('r', face === 1 ? '6.4' : '5.2');
      c.setAttribute('fill', color);
      this.pips.append(c);
    }
  }

  /** 掷骰动画：快速跳动后停在 finalFace */
  async roll(finalFace: number, color: string, duration = 600): Promise<void> {
    this.svg.classList.add('rolling');
    const start = performance.now();
    let f = ((this.face ?? 0) % 6) + 1;
    while (performance.now() - start < duration) {
      f = (f % 6) + 1;
      this.setFace(f, color);
      await sleep(70);
    }
    this.svg.classList.remove('rolling');
    this.setFace(finalFace, color);
  }

  /** 直接显示（不带动画），用于人类玩家等待时 */
  peek(face: number | null, color = '#1f2937'): void {
    if (this.face !== face) this.setFace(face, color);
  }

  setEnabledLook(on: boolean): void {
    this.root.classList.toggle('is-idle', !on);
    this.die.setAttribute('stroke', on ? '#dbe3ee' : '#e7ecf3');
  }
}
