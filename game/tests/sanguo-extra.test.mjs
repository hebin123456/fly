import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './military-harness.mjs';

function position() {
  const g = start('sanguo');
  g.state.cells.fill(null);
  g.state.phase = 'play';
  return { ...g, cell: g.run('seatCell'), moves: g.run('movesForPiece'), cells: g.state.cells };
}

test('三国军棋的 100 格旋转 120° 后，工兵与普通棋子的合法走法完全对应', () => {
  const g = position();
  const { cells, state, moves } = g;
  const all = g.run('CELL_LIST');
  const rotate = g.run(`(i) => {
    const next = s => SEATS[(SEATS.indexOf(s) + 1) % 3];
    const a = ARM_LOCAL.get(i);
    if (a) return seatCell(next(a.seat), a.lr, a.lc);
    const h = HUB_GATE.get(i);
    return h ? HUB_GATE_IDS[next(h.seat)][h.gate] : SUMMIT;
  }`);
  assert.equal(all.length, 100);
  for (const kind of ['工兵', '排长']) {
    const dests = (i) => {
      cells[i] = { seat: 'wei', kind };
      const result = moves(state, i);
      cells[i] = null;
      return result;
    };
    for (const i of all) {
      assert.equal(rotate(rotate(rotate(i))), i);
      assert.deepEqual(new Set(dests(i).map(rotate)), new Set(dests(rotate(i))));
    }
  }
});

test('三条跨国弧线两端的公共门位和工兵铁路相同，普通棋子不能越过阻挡子', () => {
  const { run, cells, moves, state } = position();
  const adjacent = run('railNeighbors');
  for (const { a, b, gateA, gateB } of run('ARCS')) {
    assert.ok(adjacent(a).includes(gateA));
    assert.ok(adjacent(gateA).includes(gateB));
    assert.ok(adjacent(gateB).includes(b));
    assert.ok(!adjacent(a).includes(b));
    cells.fill(null);
    cells[a] = { seat: 'wei', kind: '团长' };
    assert.ok(moves(state, a).includes(b));
    for (const gate of [gateA, gateB]) {
      cells[gate] = { seat: 'wu', kind: '营长' };
      assert.ok(moves(state, a).includes(gate));
      assert.ok(!moves(state, a).includes(b));
      cells[gate] = null;
    }
  }
});

test('吴国右门位编号为 0，只能由明确的数字坐标落子', () => {
  const { run, cells, apply, state } = position();
  const from = run('HUB_GATE_IDS.wu[1]');
  cells[from] = { seat: 'wei', kind: '团长' };
  assert.equal(run('cellLabel(0)'), '吴国一侧右门位');
  for (const to of [null, false, '', '0']) assert.equal(apply('wei', { type:'move', from, to }), false);
  assert.equal(state.moveCount, 0);
  assert.ok(apply('wei', { type:'move', from, to:0 }));
  assert.equal(cells[0].kind, '团长');
});

test('工兵排雷后仍可行动，炸弹攻入敌旗后清场并跳过出局方', () => {
  const { cells, cell, apply, state } = position();
  const from = cell('shu', 1, 2);
  const mine = cell('shu', 1, 1);
  const flag = cell('shu', 0, 1);
  cells[from] = { seat: 'wei', kind: '工兵', rank: 1 };
  cells[mine] = { seat: 'shu', kind: '地雷' };
  cells[flag] = { seat: 'shu', kind: '军旗' };
  for (const seat of ['wei', 'shu', 'wu']) cells[cell(seat, 5, 2)] = { seat, kind: '营长', rank: 4 };
  assert.ok(apply('wei', { type: 'move', from, to:mine }));
  assert.equal(cells[mine].kind, '工兵');
  assert.equal(state.turnSeat, 'shu');
  assert.ok(apply('shu', { type:'move', from:cell('shu',5,2), to:cell('shu',4,2) }));
  assert.ok(apply('wu', { type:'move', from:cell('wu',5,2), to:cell('wu',4,2) }));
  cells[mine] = { seat:'wei', kind:'炸弹' };
  assert.ok(apply('wei', {type:'move', from:mine, to:flag}));
  assert.ok(state.out.shu && !state.over);
  assert.equal(state.turnSeat, 'wu');
  assert.ok(!cells.some(p => p?.seat === 'shu'));
});

test('客人请求换位及走子后等待房主确认，不能提前修改棋盘', () => {
  const host = start('sanguo');
  const proj = () => host.project(host.state, 'wei');
  const state = proj();
  const guest = start('sanguo', { isHost:false, state });
  const click = guest.run('onCellClick');
  const a = host.run("seatCell('wei',5,0)");
  const b = host.run("seatCell('wei',5,1)");
  const before = JSON.stringify(state.cells);
  click(a);
  click(b);
  assert.deepEqual(guest.intents[0], {type:'swap',a,b});
  assert.equal(JSON.stringify(state.cells), before);
  for (const seat of ['wei','shu','wu']) host.apply(seat, { type:'ready' });
  const move = host.run("enumerateActions(full,'wei').find(m=>!full.cells[m.to])");
  guest.run('onLobbyRoom')({ isHost:false, started:true, startedAt:1, mySeat:'wei',state:proj() }, []);
  click(move.from);
  click(move.to);
  assert.deepEqual(guest.intents[1], { type:'move', ...move, moveCount: 0 });
  assert.equal(guest.run('view').cells[move.to], null);
});

test('重新开局清空上一局认输确认、布阵选择、走子提示和复盘', () => {
  for (const isHost of [true,false]) {
    const host = start('sanguo');
    const g = isHost ? host : start('sanguo', { isHost, state:host.project(host.state, 'wei') });
    g.click('btn-resign');
    assert.ok(g.run('resignArmed'));
    g.run(`deploySel=12; selected=0; legalTargets.set(3, 0); record = {}; replayState.record = record;
      onLobbyRoom({...room,startedAt:2}, [])`);
    assert.ok(g.run('!resignArmed && deploySel===null && selected===null && !legalTargets.size && !record && !replayState.record'));
    g.click('btn-resign');
    assert.ok(g.run('resignArmed'));
  }
});

test('高级电脑在曾反复空走的种子 2 对局中可完成三国争霸', () => {
  const g = start('sanguo');
  g.run(`let seed = 2; Math.random=()=> (seed=seed*16807%2147483647)/2147483647;
    full = newFullGame(room);
    SEATS.forEach(seat=>hostApply(seat,{type:'ready'}));`);
  const state = g.run('full');
  while (!state.over && state.moveCount < 350) {
    const seat = state.turnSeat;
    assert.ok(g.apply(seat, { type: 'move', ...g.choose(state, seat, 'hard') }));
  }
  assert.ok(state.winnerSeat);
  assert.equal(Object.values(state.out).filter(Boolean).length, 2);
});

test('棋盘绘制的弧线始末端落在公共门位的圆周上，与实际阻挡位置一致', () => {
  const { run } = position();
  const paths = run(`
    const paths = new Set();
    document.createElementNS = () => ({
      setAttribute(key, value) { if (key === 'd') paths.add(value); },
    });
    drawRails(boardEl, document.createElement('svg'));
    [...paths];
  `);
  const arcs = run('ARCS');
  const positions = run('CELL_POS');
  const radius = run('CELL / 2');
  assert.equal(paths.length, 3);
  for (const [i, path] of paths.entries()) {
    const [x1, y1, , , x2, y2] = path.match(/-?[0-9.]+/g).map(Number);
    const a = positions.get(arcs[i].gateA);
    const b = positions.get(arcs[i].gateB);
    assert.ok(Math.abs(Math.hypot(x1 - a.x, y1 - a.y) - radius) < 0.001);
    assert.ok(Math.abs(Math.hypot(x2 - b.x, y2 - b.y) - radius) < 0.001);
  }
});
