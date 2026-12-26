import { WEATHER_DURATION_TURNS } from '../core';
import type { RuleDef } from './table-lobby';

function icon(shape: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

function die(five = false): string {
  const dots = five ? [[8,8],[24,8],[16,16],[8,24],[24,24]] : [[9,8],[23,8],[9,16],[23,16],[9,24],[23,24]];
  return `<rect width="32" height="32" rx="8" fill="${five ? '#f59d35' : '#248cda'}" stroke="white" stroke-width="1.5"/>
    ${dots.map(([x,y]) => `<circle cx="${x}" cy="${y}" r="2.6" fill="white"/>`).join('')}`;
}

const cloud = (fill: string) => `<path fill="${fill}" d="M12 31a9 9 0 0 1-1-18 13 13 0 0 1 25 2 8 8 0 1 1 0 16Z"/>`;

export const flightRules: RuleDef[] = [
  {
    key: 'ranking', label: '排名方式', type: 'radio',
    options: [
      { value: 'first', label: '只决出第一名', desc: '首位完赛即结束',
        icon: icon('<path d="M14 10H5q0 14 13 14m16-14h9q0 14-13 14M24 28v9m-8 4h16" fill="none" stroke="#de8520" stroke-width="4"/><path d="M11 5h26v10a13 15 0 0 1-26 0Z" fill="#ffbd32"/><path d="m24 9 2 5 6 1-4 4 1 6-5-3-5 3 1-6-4-4 6-1Z" fill="#fff8da"/>') },
      { value: 'all', label: '决出所有名次', desc: '剩一人时自动结算',
        icon: icon('<path fill="#5ca7ec" d="M3 23h12v18H3Z"/><path fill="#19ad98" d="M17 12h14v29H17Z"/><path fill="#f4a036" d="M33 28h12v13H33Z"/><path stroke="#fff" stroke-width="3" fill="none" d="m21 22 4-3v13"/>') },
    ],
  },
  {
    key: 'launch', label: '出子规则', desc: '只有掷出 6 点才可连投', type: 'radio',
    options: [
      { value: 'six-only', label: '仅 6 点', desc: '经典起飞',
        icon: icon(`<g transform="translate(8 8) rotate(-10 16 16)">${die()}</g>`) },
      { value: 'five-or-six', label: '5 或 6 点', desc: '更容易起飞',
        icon: icon(`<g transform="translate(1 4) scale(.81)">${die(true)}</g><g transform="translate(19 18) scale(.85)">${die()}</g>`) },
    ],
  },
  {
    key: 'weathers', label: '天气', desc: `${WEATHER_DURATION_TURNS} 回合无人踩中自动消失，连投不另计。可多选，仅在外圈出现，踩中即生效。`, type: 'multi',
    options: [
      { value: 'rain', label: '下雨', desc: '暂停一回合',
        icon: icon(cloud('#66b9ef') + '<path d="m14 35-3 6m14-6-3 8m14-8-3 6" stroke="#2682d0" stroke-width="4"/>') },
      { value: 'typhoon', label: '台风', desc: '外圈随机移位',
        icon: icon('<path d="M6 17h17a6 6 0 1 0-6-6M4 24h32a7 7 0 1 0-7-7M10 31h15a6 6 0 1 1-6 6" fill="none" stroke="#17aa9e" stroke-width="4"/>') },
      { value: 'thunder', label: '打雷', desc: '返回停机坪',
        icon: icon(cloud('#8985db') + '<path d="M24 19h10l-7 10h8L17 46l4-13h-8Z" fill="#ffc12e" stroke="#fff" stroke-width="1.5"/>') },
    ],
  },
  { key: 'stack', label: '叠子编队', desc: '同色飞机在外圈或直道同格时一起走', type: 'toggle' },
];
