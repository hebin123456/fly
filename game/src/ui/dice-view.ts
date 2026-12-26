import { PLANE_D } from './meta';
import { FLY_ROLL_MS } from '../core';

type Vec = [number, number, number];
type Face = { normal: Vec; right: Vec; down: Vec; pitch: number; yaw: number; pips: number[] };
const X: Vec = [1, 0, 0], Y: Vec = [0, 1, 0], Z: Vec = [0, 0, 1];
const neg = ([x, y, z]: Vec): Vec => [-x, -y, -z];
const Q = Math.PI / 2;

// 各面的局部坐标轴及朝向正面所需的旋转。相对两面点数之和为 7，点位按九宫格编号。
const faces: Face[] = [
  { normal: Z,      right: X,      down: Y,      pitch: 0,     yaw: 0,  pips: [4] },
  { normal: X,      right: neg(Z), down: Y,      pitch: 0,     yaw: -Q, pips: [0, 8] },
  { normal: neg(Y), right: X,      down: Z,      pitch: -Q,    yaw: 0,  pips: [0, 4, 8] },
  { normal: Y,      right: X,      down: neg(Z), pitch: Q,     yaw: 0,  pips: [0, 2, 6, 8] },
  { normal: neg(X), right: Z,      down: Y,      pitch: 0,     yaw: Q,  pips: [0, 2, 4, 6, 8] },
  { normal: neg(Z), right: neg(X), down: Y,      pitch: 0,     yaw: 2*Q, pips: [0, 2, 3, 5, 6, 8] },
];

function rotate([x, y, z]: Vec, pitch: number, yaw: number): Vec {
  const a = y * Math.sin(pitch) + z * Math.cos(pitch);
  return [x * Math.cos(yaw) + a * Math.sin(yaw),
          y * Math.cos(pitch) - z * Math.sin(pitch),
          a * Math.cos(yaw) - x * Math.sin(yaw)];
}

/** 正交投影六面骰。画布只在掷骰和状态同步时重绘。 */
export class DiceView {
  private ctx: CanvasRenderingContext2D;
  private face: number | null = null;
  private finishRoll?: () => void;
  private plane = new Path2D(PLANE_D);

  constructor(private root: HTMLElement) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    root.replaceChildren(canvas);
    root.setAttribute('role', 'img');
    this.ctx = canvas.getContext('2d')!;
    this.setFace(null);
  }

  private draw(pitch: number, yaw: number, lift: number, color: string, idle = false): void {
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, 256, 256);
    c.setTransform(70, 0, 0, 70, 128, 142);

    c.save();
    c.translate(.04, 1.13);
    c.scale(1.34, .46);
    const shadow = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    shadow.addColorStop(0, `rgba(20,60,116,${.44 - .28 * lift})`);
    shadow.addColorStop(1, 'rgba(20,60,116,0)');
    c.fillStyle = shadow;
    c.fillRect(-1, -1, 2, 2);
    c.restore();

    c.translate(.13 * lift, -.4 * lift);
    // 固定镜头略微俯视，正面显示本次点数，另外两面用浅色区分。
    const project = (v: Vec) => rotate(rotate(v, pitch, yaw), -.29, -.36);
    const visible = faces.map(f => ({
      n: project(f.normal), u: project(f.right), v: project(f.down), pips: f.pips,
    })).filter(f => f.n[2] > .001).sort((a, b) => a.n[2] - b.n[2]);

    // 先画带圆角的实体轮廓，覆盖相邻面之间的倒角区域。
    const edge = c.createLinearGradient(0, -1.2, .35, 1.2);
    edge.addColorStop(0, '#ffffff');
    edge.addColorStop(.53, '#dce8f9');
    edge.addColorStop(1, '#91aaca');
    c.lineJoin = 'round';
    c.lineWidth = .36;
    c.fillStyle = c.strokeStyle = edge;
    for (const {n, u, v} of visible) {
      c.beginPath();
      for (const [a, b] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
        c.lineTo(.82 * (n[0] + a*u[0] + b*v[0]), .82 * (n[1] + a*u[1] + b*v[1]));
      }
      c.closePath();
      c.fill();
      c.stroke();
    }

    for (const {n, u, v, pips} of visible) {
      c.save();
      const front = n[2] > .8;
      const light = c.createLinearGradient(-.8, -1.1, .5, 1.25);
      light.addColorStop(0, '#fff');
      light.addColorStop(1, front ? '#f4f8ff' : '#92aed1');
      c.transform(u[0], u[1], v[0], v[1], n[0], n[1]);
      c.beginPath();
      c.roundRect(-.86, -.86, 1.72, 1.72, .18);
      c.fillStyle = light;
      c.fill();
      if (idle && front) {
        c.scale(.057, .057);
        c.rotate(.42);
        c.fillStyle = '#327bd5';
        c.fill(this.plane);
      } else {
        const r = pips.length === 1 ? .24 : .157;
        for (const i of pips) {
          const x = (i % 3 - 1) * .53, y = (Math.floor(i / 3) - 1) * .53;
          c.beginPath();
          c.arc(x, y, r, 0, Math.PI * 2);
          c.fillStyle = front ? color : '#758eaf';
          c.fill();
          const inset = c.createLinearGradient(x, y-r, x, y+r);
          inset.addColorStop(0, '#10295577');
          inset.addColorStop(.44, '#10295511');
          inset.addColorStop(1, '#ffffff38');
          c.fillStyle = inset;
          c.fill();
        }
      }
      c.restore();
    }
  }

  setFace(face: number | null, color = '#1f2937'): void {
    this.finishRoll?.();
    this.face = face;
    const f = faces[(face ?? 1) - 1];
    this.draw(f.pitch, f.yaw, 0, color, face === null);
    this.root.dataset.face = face == null ? '' : String(face);
    this.root.setAttribute('aria-label', face == null ? '等待掷骰' : `掷出 ${face} 点`);
  }

  /** 沿两个轴翻滚、落地回弹。旋转终点完全由服务端结果决定。 */
  roll(finalFace: number, color: string, duration = FLY_ROLL_MS): Promise<void> {
    this.finishRoll?.();
    const from = faces[(this.face ?? 1) - 1], to = faces[finalFace - 1];
    const start = performance.now();
    this.root.setAttribute('aria-label', '掷骰中');
    this.root.dataset.face = '';
    return new Promise(resolve => {
      let frame: number;
      const finish = () => {
        cancelAnimationFrame(frame);
        document.removeEventListener('visibilitychange', finish);
        this.finishRoll = undefined;
        this.setFace(finalFace, color);
        resolve();
      };
      const tick = (now: number) => {
        const t = Math.max(0, (now - start) / duration);
        if (t >= 1) return finish();
        const ease = 1 - (1 - t) ** 2.4;
        const hop = t < .68 ? t / .68 : (t - .68) / .32;
        const lift = 4 * hop * (1 - hop) * (t < .68 ? 1 : .2);
        this.draw(from.pitch + (to.pitch - from.pitch + 4*Q) * ease,
                  from.yaw + (to.yaw - from.yaw + 4*Q) * ease, lift, color);
        frame = requestAnimationFrame(tick);
      };
      this.finishRoll = finish;
      document.addEventListener('visibilitychange', finish);
      frame = requestAnimationFrame(tick);
    });
  }

  setEnabledLook(on: boolean): void {
    this.root.classList.toggle('is-idle', !on);
  }
}
