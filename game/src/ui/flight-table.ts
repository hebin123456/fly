import {
  ALL_COLORS, BOARD_SIZE, CLOCKWISE, DOOR_SPOTS, LANE_SPOTS, RING_SPOTS,
  RUNWAY_CELLS, RUNWAY_CROSS_LANE, U, YARD_ORIGIN, ringColor, yardSlotXY,
} from '../core';
import type { ColorKey } from '../core';

// 上表面、高光和侧壁共用同一组色板。
export const PAINT = {
  blue:   ['#65c8ff', '#297bf1', '#1543ab'],
  red:    ['#ff9281', '#f54454', '#af1e40'],
  green:  ['#5be6be', '#08b98b', '#00776c'],
  yellow: ['#ffdf69', '#ffae19', '#c36905'],
};

function materials() {
  return ALL_COLORS.map(c => {
    const [light, main, dark] = PAINT[c];
    return `<linearGradient id="tile-${c}" x2=".3" y2="1">
      <stop stop-color="${light}"/><stop offset=".55" stop-color="${main}"/><stop offset="1" stop-color="${main}"/>
    </linearGradient>
    <linearGradient id="body-${c}" x2="1" y2=".18">
      <stop stop-color="${main}"/><stop offset=".29" stop-color="${light}"/>
      <stop offset=".56" stop-color="${main}"/><stop offset="1" stop-color="${dark}"/>
    </linearGradient>`;
  }).join('');
}

function sky() {
  // 云层只在四条近路之间出现，避免遮挡交汇格。
  const clouds = [[90,85,1],[274,98,.66],[290,150,.55],[81,292,.73],[155,289,.44],[350,357,.96],[357,177,.55]];
  return `<defs>
    ${materials()}
    <linearGradient id="sky-glass" x2=".18" y2="1">
      <stop stop-color="#72c6fa"/><stop offset="1" stop-color="#b7ecff"/>
    </linearGradient>
    <linearGradient id="socket" x2="0" y2="1">
      <stop stop-color="#bad6e7"/><stop offset=".23" stop-color="#f2faff"/><stop offset="1" stop-color="white"/>
    </linearGradient>
    <linearGradient id="canopy" x2=".4" y2="1">
      <stop stop-color="#81f4ff"/><stop offset=".35" stop-color="#237da6"/><stop offset=".66" stop-color="#17345a"/>
    </linearGradient>
    <path id="fl-cloud" d="M-34 10a10 10 0 0 1 6-19a16 16 0 0 1 26-8a23 23 0 0 1 40 10a10 10 0 0 1 2 20h-69Z"/>
  </defs>
  <rect width="${BOARD_SIZE}" height="${BOARD_SIZE}" rx="19" fill="url(#sky-glass)"/>
  ${clouds.map(([x,y,k]) => `<g transform="translate(${x} ${y}) scale(${k})" opacity=".85">
    <use href="#fl-cloud" fill="#62bbef" y="3"/><use href="#fl-cloud" fill="white"/>
  </g>`).join('')}
  ${[[66,188],[172,66],[178,342],[146,373],[362,252],[301,78],[97,277],[280,323],[165,164],[263,279]].map(([x,y]) =>
    `<path transform="translate(${x} ${y})" d="M0-6Q1-1 5 0Q1 1 0 6Q-1 1-5 0Q-1-1 0-6" fill="white"/>`).join('')}`;
}

function airport(color: ColorKey) {
  const [col, row] = YARD_ORIGIN[color];
  const pads = [0,1,2,3].map(id => {
    const [x, y] = yardSlotXY(color, id);
    return `<g transform="translate(${x} ${y})">
      <circle r="21.6" cy="1" fill="white" opacity=".56"/>
      <circle r="21.6" fill="${PAINT[color][2]}" opacity=".69"/>
      <circle r="20.3" cy=".8" fill="url(#socket)"/>
      <circle r="17.5" cy=".8" fill="none" stroke="${PAINT[color][1]}" stroke-dasharray="2 2" opacity=".46"/>
    </g>`;
  });
  return `<rect x="${col*U}" y="${row*U}" width="106" height="106" rx="17" fill="url(#tile-${color})" stroke="white" stroke-width="2.4"/>
    <rect x="${col*U+2}" y="${row*U+2}" width="102" height="102" rx="15" fill="none" stroke="#fff7" stroke-width="1.5"/>
    ${pads.join('')}`;
}

function ring() {
  return Object.entries(RING_SPOTS).map(([cell,[x,y]]) => {
    const id = Number(cell);
    const color = ringColor(id);
    // 双色转角用三角块，斜边朝向所在 2×2 方格的另一半。
    const cx = Math.round(x / U) * U, cy = Math.round(y / U) * U;
    const triangle = Math.abs(x - cx) > 1 && Math.abs(y - cy) > 1;
    const shape = triangle
      ? `<path transform="translate(${cx} ${cy}) scale(${Math.sign(x-cx)} ${Math.sign(y-cy)})"
          d="M-20 25H19Q25 25 25 19V-20Q25-24 22-21L-21 22Q-24 25-20 25Z"/>`
      : Math.abs(x-cx) > 1
        ? '<rect x="-12.6" y="-25.7" width="25.2" height="51.4" rx="5"/>'
        : '<rect y="-12.6" x="-25.7" height="25.2" width="51.4" rx="5"/>';
    return `<g data-ring="${cell}" fill="url(#tile-${color})" stroke="white" stroke-width="1.4"
      transform="translate(${triangle ? '0 0' : x+' '+y})">${shape}</g>
      <g transform="translate(${x} ${y})">
        <circle r="8.95" cy="1" fill="#ffffff70"/>
        <circle r="8.95" cy="-.7" fill="${PAINT[color][2]}" opacity=".55"/>
        <circle r="8.3" fill="url(#socket)"/>
      </g>`;
  }).join('');
}

function runway(color: ColorKey) {
  const {from, to} = RUNWAY_CELLS[color];
  const [x,y] = RING_SPOTS[from], [tx,ty] = RING_SPOTS[to];
  const angle = Math.atan2(ty-y,tx-x) * 180 / Math.PI;
  const length = Math.hypot(tx-x,ty-y);
  return `<g transform="translate(${x} ${y}) rotate(${angle})">
    <path d="M0 0H${length}" stroke="white" stroke-width="6" opacity=".85"/>
    <path d="M0 0H${length}" stroke="${PAINT[color][1]}" stroke-width="3.6" stroke-dasharray="7 4"/>
    ${[.29,.73].map(f => `<path transform="translate(${length*f} 0)" d="M-9-7L6 0L-9 7L-5 0Z" fill="${PAINT[color][1]}" stroke="white" stroke-width="1.2"/>`).join('')}
  </g>`;
}

function lane(color: ColorKey) {
  const angle = CLOCKWISE.indexOf(color) * 90;
  const crossing = ALL_COLORS.find(c => RUNWAY_CROSS_LANE[c] === color)!;
  return LANE_SPOTS[color].map(([x,y], i) => {
    const mark = i === 2
      ? `<path d="M-5-5V5M0-7V7M5-5V5" stroke="${PAINT[crossing][1]}" stroke-width="3.3"/>`
      : i === 5
        ? '<path d="M0-7 2-2 7-2 3 1 4 6 0 3-4 6-3 1-7-2-2-2Z"/>'
        : '<path d="M-5-3 0 1 5-3V1L0 5-5 1Z"/>';
    return `<g transform="translate(${x} ${y}) rotate(${angle})" fill="${PAINT[color][1]}">
      ${i < 5 ? `<rect x="-12.6" y="-12.6" width="25.2" height="25.2" rx="5" fill="url(#tile-${color})" stroke="white" stroke-width="1.4"/>` : ''}
      <circle r="9.3" fill="url(#socket)"/>${mark}
    </g>`;
  }).join('');
}

function port(color: ColorKey) {
  const [x,y] = DOOR_SPOTS[color];
  return `<g transform="translate(${x} ${y}) rotate(${CLOCKWISE.indexOf(color)*90+45})">
    <circle r="13.1" fill="${PAINT[color][2]}" stroke="white" stroke-width="1.4"/>
    <circle r="11.6" fill="url(#tile-${color})"/>
    <path d="M-5-5 0-1 5-5M-5 1 0 5 5 1" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round"/>
  </g>`;
}

export function flightTable() {
  const center = BOARD_SIZE / 2;
  return `<div class="flight-world">
    <div class="tray"></div>
    <svg class="surface" viewBox="0 0 ${BOARD_SIZE} ${BOARD_SIZE}" aria-hidden="true">
      ${sky()}
      ${ALL_COLORS.map(runway).join('')}
      <g transform="translate(${center} ${center})">
        ${CLOCKWISE.map((c,i) => `<path transform="rotate(${i*90})" d="M-39-39H39L0 0Z" fill="url(#tile-${c})" stroke="white" stroke-width="1.6" stroke-linejoin="round"/>`).join('')}
        <circle r="11.5" fill="#fff" stroke="#e5f1ff" stroke-width="2"/>
        <path d="M0-9 2-2 9 0 2 2 0 9-2 2-9 0-2-2Z" fill="#244f80"/>
      </g>
      ${ALL_COLORS.map(lane).join('')}
      ${ring()}
      ${ALL_COLORS.map(port).join('')}
      ${ALL_COLORS.map(airport).join('')}
    </svg>
    <div id="fx-pieces"></div>
    <svg class="board-svg" viewBox="0 0 ${BOARD_SIZE} ${BOARD_SIZE}" aria-label="飞行棋棋盘"></svg>
  </div>`;
}

// 飞机使用独立的高度层，机翼、机身、驾驶舱随姿态一起转动，投影留在桌面。
export function aircraft(color: ColorKey) {
  const [light, main, dark] = PAINT[color];
  const wing = 'M0-6L14 1Q16 2 15 5L2 3L0 5L-2 3L-15 5Q-16 2-14 1Z';
  const tail = 'M0 6L7 10Q8 11 7 13L0 12L-7 13Q-8 11-7 10Z';
  const hull = 'M0-15C6-15 5-1 2 10Q0 16-2 10C-5-1-6-15 0-15Z';
  const layer = (z: number, body: string) =>
    `<svg viewBox="-18 -18 36 36" style="transform:translateZ(calc(var(--u)*${z}))">${body}</svg>`;
  return `<svg class="plane-shade" viewBox="-18 -18 36 36">
      <path d="${wing} ${tail} ${hull}" fill="#08274f"/>
    </svg>
    <div class="airframe">
      ${layer(1, `<path d="${wing} ${tail} ${hull}" stroke="white" stroke-width="2.4" stroke-linejoin="round" fill="${dark}"/>`)}
      ${layer(2, `<path d="${wing} ${tail}" fill="${dark}" stroke="${dark}" stroke-width="1"/>`)}
      ${layer(3, `<path d="${wing} ${tail}" fill="url(#tile-${color})" stroke="${dark}" stroke-width=".6"/>
        <path d="M-11-1V4.4M11-1V4.4" stroke="white" stroke-width="2.2"/>
        <path d="M-7.5-1V1M7.5-1V1" stroke="${light}" stroke-width="1.4" stroke-linecap="round"/>`)}
      ${layer(4, `<path d="${hull}" fill="${dark}" stroke="${dark}" stroke-width="1.1"/>`)}
      ${layer(5, `<path d="${hull}" fill="url(#body-${color})"/>
        <path d="M-3-10Q0-13 3-10L3.3-6Q0-8-3.3-6Z" fill="url(#canopy)" stroke="white" stroke-width=".7"/>
        <path d="M-1.6-4L-1.2 3" stroke="white" stroke-opacity=".6" stroke-width="1" stroke-linecap="round"/>
        <path d="M0 6V12" stroke="${main}" stroke-width="2"/>`)}
      <svg class="tail-fin" viewBox="-18 -18 36 36">
        <path d="M0 4L-5 10V13H0Z" fill="${main}" stroke="${dark}" stroke-width=".7"/>
        <path d="M-4 10L-2 12" stroke="white" stroke-width="1.3"/>
      </svg>
    </div>`;
}
