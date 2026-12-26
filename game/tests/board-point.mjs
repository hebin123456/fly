// 让浏览器将交叉点或格心投影到屏幕。与应用的点击处理独立，避免用外框宽度估算透视后的高度。
export function boardPoint(tab, row, col) {
  return tab.js(`(() => {
    const box = document.querySelector('#board-box');
    const gomoku = window.__bg.kind() === 'gomoku';
    const pos = i => gomoku ? 5.6 + 88.8 * i / 14 : 3.5 + 93 * (i + .5) / 8;
    const pin = document.createElement('span');
    pin.style.cssText = 'position:absolute;pointer-events:none;left:' + pos(${col}) + '%;top:' + pos(${row}) + '%';
    box.append(pin);
    const { x, y } = pin.getBoundingClientRect();
    pin.remove();
    return { x, y };
  })()`);
}
