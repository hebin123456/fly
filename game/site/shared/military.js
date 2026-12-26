// 中继只确认转发。等房主下发新的座位视图，再允许下一次操作，避免重复换位和提前改动复盘。
export function createMilitarySync(showMessage, timers = globalThis) {
  let pending = null;

  function reset() {
    if (pending) timers.clearTimeout(pending.timer);
    pending = null;
  }

  function observe(next) {
    if (!pending) return;
    const { before, intent } = pending;
    const seat = before.mySeat;
    if (!next || next.over || next.phase !== before.phase || next.mySeat !== seat || next.out?.[seat]) {
      reset();
    } else if (intent.type === 'ready') {
      if (next.ready[seat]) reset();
    } else if (intent.type === 'auto' || intent.type === 'swap') {
      if (next.ready[seat] || next.cells.some((p, i) => p?.uid !== before.cells[i]?.uid)) reset();
    } else if (intent.type !== 'resign' && next.moveCount !== before.moveCount) {
      reset();
    }
  }

  function send(lobby, before, intent) {
    if (pending) return false;
    if (intent.type === 'move' || intent.type === 'flip') intent = { ...intent, moveCount: before.moveCount };
    const request = { intent, before };
    pending = request;
    const failed = () => {
      if (pending !== request) return;
      reset();
      showMessage('未收到确认，请检查棋盘后重试');
    };
    request.timer = timers.setTimeout(failed, 5000);
    showMessage('等待房主确认…');
    void lobby.action('intent', { intent }).then((room) => {
      if (!room) failed();
    }, failed);
    return true;
  }

  return { reset, observe, send, get busy() { return !!pending; } };
}

// 只保留最近十轮的公开空走路线。吃子或翻子后局面已变，可以重新尝试原路。
export function rememberMove(state, seat, from, to, target, players) {
  state.recentMoves = target ? [] : [
    ...(state.recentMoves || []).slice(1 - 10 * players),
    { seat, from, to },
  ];
}

export function repeatPenalty(state, seat, action) {
  let penalty = 0;
  for (const move of state.recentMoves || []) {
    if (move.seat === seat && move.from === action.from && move.to === action.to) penalty += 14;
  }
  return penalty;
}
