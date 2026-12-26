import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// 直接执行各页面的模块，替换大厅、画布和计时器，保留规则、事件处理与侧栏渲染。
function game(name) {
  const html = readFileSync(new URL(`../site/${name}/index.html`, import.meta.url), 'utf8');
  const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*mountTableLobby.*$/m, '');
  const element = () => ({
    dataset: {}, classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    getContext() {}, appendChild() {}, setAttribute() {},
    replaceChildren(...nodes) { this.nodes = nodes; },
    addEventListener(type, fn) { this[type] = fn; },
  });
  const actions = [];
  const context = vm.createContext({
    assert, actions,
    document: { getElementById: element, createElement: element },
    window: { addEventListener() {}, matchMedia: () => ({ matches: true }) },
    setTimeout: (fn) => fn, clearTimeout() {},
    mountBoardDepth() {},
    mountTableLobby: () => ({
      init() {},
      async action(action, data) { actions.push({ action, ...data }); return {}; },
    }),
  });
  const run = (code) => vm.runInContext(code, context, { filename: name });
  run('"use strict";\n' + source);
  if (name !== 'tictactoe') run('render = renderSide;');
  run('st = newState();');
  return run;
}

test('井字棋只接受轮到的一方在有效空格落子，终局后停止', () => {
  game('tictactoe')(`
    for (const i of [null, undefined, '2', -1, 0.5, 9, NaN]) assert.equal(applyMove(i, 'X'), false);
    assert.equal(applyMove(0, 'O'), false);
    assert.ok(applyMove(0, 'X'));
    assert.equal(applyMove(0, 'O'), false);
    for (const i of [3, 1, 4, 2]) assert.ok(applyMove(i, st.turn));
    assert.equal(st.winner, 'X');
    assert.deepEqual(st.winLine, [0, 1, 2]);
    assert.equal(applyMove(8, 'O'), false);
  `);
});

test('井字棋客人确认认输会发送操作，昵称按纯文本显示', () => {
  game('tictactoe')(`
    mySeat = 'O';
    roomRef = { seats: { X: { name: '<b>玩家</b>' } } };
    btnResign.click();
    assert.equal(actions.length, 0);
    btnResign.click();
    assert.equal(actions[0].action, 'intent');
    assert.equal(actions[0].intent.type, 'resign');
    assert.equal(seatLineEl.nodes[0].textContent, 'X 方：<b>玩家</b>');
    isHost = true;
    onIntent('O', actions[0].intent);
    assert.equal(st.winner, 'X');
  `);
});

test('井字棋高级电脑执先执后均不会输', () => {
  game('tictactoe')(`
    function explore(board, turn, ai) {
      const result = checkWinner(board);
      if (result) return assert.ok(result.winner === ai || result.winner === 'draw');
      const moves = turn === ai ? [aiChoose(board, ai, 'hard')] : emptyCells(board);
      for (const move of moves) {
        assert.equal(board[move], null);
        board[move] = turn;
        explore(board, turn === 'X' ? 'O' : 'X', ai);
        board[move] = null;
      }
    }
    for (const mark of ['X','O']) explore(st.board, 'X', mark);
  `);
});

test('斗兽棋陷阱内战力归零，仍可进穴获胜，不能进己方兽穴', () => {
  game('jungle')(`
    st.cells.fill(null);
    st.cells[idx(0, 2)] = {color:'red',rank:8};
    st.cells[idx(0, 1)] = {color:'blue',rank:2};
    assert.ok(!movesFor(idx(0, 2)).includes(idx(0, 1)));
    assert.ok(movesFor(idx(0, 1)).includes(idx(0, 2)));
    st.cells[idx(7, 3)] = {color:'red',rank:1};
    assert.ok(!movesFor(idx(7, 3)).includes(DEN_RED));
    assert.ok(applyMove(idx(0, 2), DEN_BLUE));
    assert.equal(st.winner, 'red');
    assert.equal(applyMove(idx(7, 3), idx(6, 3)), false);
  `);
});

test('斗兽棋狮虎横跳和纵跳均受双方水鼠阻挡，鼠不能隔岸吃子', () => {
  game('jungle')(`
    st.cells.fill(null);
    const lion = idx(3, 0), tiger = idx(2, 1);
    st.cells[lion] = {color:'red',rank:7};
    st.cells[tiger] = {color:'blue',rank:6};
    assert.ok(movesFor(lion).includes(idx(3, 3)));
    assert.ok(movesFor(tiger).includes(idx(6, 1)));
    const water = idx(3, 1);
    st.cells[water] = {color:'red',rank:1};
    assert.ok(!movesFor(lion).includes(idx(3, 3)));
    assert.ok(!movesFor(tiger).includes(idx(6, 1)));
    st.cells[tiger].rank = 8;
    assert.ok(!movesFor(water).includes(tiger));
    st.cells[idx(4, 1)] = {color:'blue',rank:1};
    assert.ok(movesFor(water).includes(idx(4, 1)));
  `);
});

test('斗兽棋电脑会保卫兽穴，搜索不修改棋局', () => {
  game('jungle')(`
    st.cells.fill(null);
    st.cells[idx(7, 3)] = {color:'blue',rank:1};
    st.cells[idx(7, 2)] = {color:'red',rank:2};
    st.cells[idx(6, 1)] = {color:'red',rank:1};
    st.cells[idx(6, 0)] = {color:'blue',rank:8};
    const before = JSON.stringify(st);
    assert.equal(aiChoose('red', 'hard').to, idx(7, 3));
    assert.equal(JSON.stringify(st), before);
  `);
});

test('跳棋三人局认输后清除棋子，轮到下一家并继续调度电脑', () => {
  game('checkers')(`
    isHost = true;
    mySeat = 'red';
    roomRef = {seats: {red:{kind:'human'},yellow:{kind:'ai'},green:{kind:'ai'}}};
    st = newState();
    btnResign.click();
    btnResign.click();
    assert.equal(pieceKeys('red').length, 0);
    assert.equal(st.turn, 'yellow');
    assert.equal(st.winner, null);
    assert.equal(typeof aiTimer, 'function');
    aiTimer();
    assert.equal(st.turn, 'green');
    onIntent('green', {type:'resign'});
    assert.equal(st.winner, 'yellow');
    assert.equal(st.lastMove, null);
    assert.ok(!statusEl.textContent.includes('10 子全部到达'));
  `);
});

test('跳棋支持连跳到各中间站，但不能跳回起点或覆盖已有棋子', () => {
  game('checkers')(`
    const a = key(8, 0), b = key(8, 2), c = key(8, 4);
    st.board = { [a]:'red', [key(8,1)]:'blue', [key(8,3)]:'red' };
    const dest = legalDests(a);
    assert.equal(dest.get(b), 'jump');
    assert.equal(dest.get(c), 'jump');
    assert.ok(!dest.has(a));
    assert.deepEqual(jumpChain(st.board, a, c), [a,b,c]);
    assert.equal(applyMove(a, key(8,1)), false);
    assert.ok(applyMove(a,c));
  `);
});

test('跳棋电脑能在固定随机序列下完成 2 / 3 / 6 人对局', () => {
  game('checkers')(`
    let seed = 1;
    Math.random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    for (const players of [2,2,2,2,3,6]) {
      roomRef = {rules:{players}};
      st = newState();
      while (!st.winner && st.moveCount < players * 200) {
        const move = aiChoose(st.turn,'hard');
        assert.ok(move && applyMove(move.from,move.to));
      }
      assert.equal(progressOf(st.winner), 10);
      assert.equal(Object.keys(st.board).length, players * 10);
    }
  `);
});

for (const name of ['checkers', 'jungle']) {
  test(name + ' 真人对局按座位顺序先手，超时代走清除旧落点，重连广播保留有效选子', () => {
    game(name)(`
      roomRef = {started:true, startedAt:1, mySeat:'blue', seats:{red:{kind:'human'},blue:{kind:'human'}}};
      mySeat = 'blue';
      isHost = true;
      st = newState();
      assert.equal(st.turn, 'red');
      selected = allMovesFor('red')[0].from;
      dests.set(1, selected);
      hostTimeoutMove('red');
      assert.equal(st.turn, 'blue');
      assert.equal(selected, null);
      assert.equal(dests.size, 0);
      onLobbyRoom({...roomRef, isHost:false, state:st}, []);
      const move = allMovesFor('blue')[0];
      selected = move.from;
      dests.set(move.to, selected);
      onLobbyRoom({...roomRef, state:st}, [{type:'control'}]);
      assert.equal(selected, move.from);
      assert.ok(dests.has(move.to));
    `);
  });
}

for (const name of ['checkers', 'jungle', 'tictactoe']) {
  test(name + ' 房主刷新后保留已走的局面和当前回合', () => {
    game(name)(`
      if (typeof allMovesFor === 'function') {
        const m = allMovesFor(st.turn)[0];
        assert.ok(applyMove(m.from, m.to));
      } else {
        assert.ok(applyMove(4, 'X'));
      }
      const state = st;
      st = null;
      onLobbyRoom({started:true, startedAt:5, isHost:true, state}, []);
      assert.deepEqual(st, state);
      assert.notEqual(st, state);
      assert.equal(actions[0].action, 'publish');
      assert.deepEqual(actions[0].views._spec, state);
    `);
  });
}
