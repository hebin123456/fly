// 视角只影响本机。切换时不重建棋盘，保留选子、动画和联机状态。
export function mountBoardDepth(game: string, surface: HTMLElement, anchor: HTMLElement, redraw?: () => void): void {
  const key = 'board-view-' + game;
  let raised = true;
  try { raised = localStorage.getItem(key) !== 'flat'; } catch { /* 隐私模式 */ }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'board-view-toggle';
  button.setAttribute('aria-label', '3D 视角');
  button.innerHTML = `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M10 1.8 18 6v8l-8 4.2L2 14V6zM2 6l8 4.3L18 6M10 10.3v8"/></svg>3D`;
  function update() {
    surface.classList.toggle('board-depth', raised);
    button.setAttribute('aria-pressed', String(raised));
    button.title = raised ? '切换到俯视棋盘' : '切换到 3D 棋盘';
  }
  button.addEventListener('click', () => {
    raised = !raised;
    update();
    try { localStorage.setItem(key, raised ? '3d' : 'flat'); } catch { /* 仍允许当局切换 */ }
    redraw?.();
  });
  anchor.after(button);
  update();
}

// 将棋盘内的点投影到屏幕。用于定位落点的 pixelOf 接口，和渲染共用 CSS 矩阵。
export function boardPoint(canvas: HTMLCanvasElement, x: number, y: number) {
  const frame = canvas.parentElement!;
  const rect = canvas.getBoundingClientRect();
  if (!frame.classList.contains('board-depth')) return { x: rect.left + x, y: rect.top + y };
  const matrix = new DOMMatrixReadOnly(getComputedStyle(frame).transform);
  const halfH = canvas.clientHeight / 2;
  const top = matrix.transformPoint({ y: -halfH });
  const p = matrix.transformPoint({ x: x - canvas.clientWidth / 2, y: y - halfH });
  return { x: rect.left + rect.width / 2 + p.x / p.w, y: rect.top - top.y / top.w + p.y / p.w };
}
