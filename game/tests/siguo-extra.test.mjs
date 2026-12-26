import test from 'node:test';
import assert from 'node:assert/strict';
import { games, start } from './military-harness.mjs';

test('siguo: guest only changes the board on a host update, including deployment', () => {
  const host = start('siguo');
  const state = host.project(host.state, 'south');
  const guest = start('siguo', { isHost: false, state });
  const [a, b] = guest.run("armOpenCells('south')");
  const before = structuredClone(state.cells);
  guest.run(`onCellClick(${a}); onCellClick(${b})`);
  assert.deepEqual(guest.intents, [{ type: 'swap', a, b }]);
  assert.deepEqual(structuredClone(state.cells), before);
  for (const seat of games.siguo) host.apply(seat, { type: 'ready' });
  const play = host.project(host.state, 'south');
  guest.run('onLobbyRoom')({ isHost: false, started: true, startedAt: 1, mySeat: 'south', state: play }, []);
  const { from, to } = guest.run("enumerateActions(view, 'south').find(a => !view.cells[a.to])");
  guest.run(`onCellClick(${from}); onCellClick(${to})`);
  assert.deepEqual(guest.intents.at(-1), { type: 'move', from, to, moveCount: 0 });
  assert.ok(play.cells[from]);
  assert.equal(play.cells[to], null);
});

test('siguo: guest rematch clears a selected deployment piece and pending resignation', () => {
  const host = start('siguo');
  const guest = start('siguo', { isHost: false, state: host.project(host.state, 'south') });
  guest.run("onCellClick(armOpenCells('south')[0])");
  guest.click('btn-resign');
  guest.run('room.startedAt++; onLobbyRoom(room, [])');
  assert.equal(guest.run('deploySel'), null);
  guest.click('btn-resign');
  assert.equal(guest.intents.length, 0);
});

test('siguo: the host rejects non-numeric coordinates even when they coerce to valid cells', () => {
  const host = start('siguo');
  const [a, b] = host.run("armOpenCells('south')");
  assert.equal(host.apply('south', { type: 'swap', a: [a], b }), false);
  for (const seat of games.siguo) host.apply(seat, { type: 'ready' });
  const { from, to } = host.run("enumerateActions(full, 'south')[0]");
  assert.equal(host.apply('south', { type: 'move', from, to: [to] }), false);
  assert.equal(host.state.moveCount, 0);
});

test('siguo: the AI defends its flag with a bomb and ignores an allied piece in a captured HQ', () => {
  const g = start('siguo');
  const { cells } = g.state;
  g.state.phase = 'play';
  cells.fill(null);
  g.run('Math.random = () => 0.5');
  const idx = g.run('idx');
  const put = (seat, kind, r, c) => {
    cells[idx(r,c)] = { seat, kind, team: g.run('SEAT_TEAM')[seat], rank: g.run('RANK_VAL')[kind] || 0 };
  };
  put('south','军旗',16,7);
  put('west','军旗',7,0);
  put('west','司令',15,7);
  put('south','炸弹',15,8);
  put('south','排长',15,6);
  put('north','排长',9,0);
  const dist = g.run("distancesToFlags(viewFor(full,'south'),'south')");
  assert.ok(dist.get(idx(9,0)) > 0);
  assert.equal(dist.get(idx(7,0)), 0);
  for (const kind of ['司令', '团长', '连长']) {
    put('west', kind, 15,7);
    for (const difficulty of ['medium','hard']) {
      const act = g.choose(g.state, 'south', difficulty);
      assert.equal(act.from, idx(15,8));
      assert.equal(act.to, idx(15,7));
    }
  }
});

test('siguo: every station, camp and railway treats rotated positions equally', () => {
  const g = start('siguo');
  const { cells } = g.state;
  const legal = g.run('movesForPiece');
  const rotate = (i) => (i % 17) * 17 + 16 - Math.floor(i / 17);
  cells.fill(null);
  const moves = (from, kind) => {
    cells[from] = { seat: 'south', team: 'red', kind };
    const to = legal(g.state, from);
    cells[from] = null;
    return new Set(to);
  };
  for (const i of g.run('CELLS')) {
    for (const kind of ['团长','工兵']) {
      const destinations = moves(i, kind);
      assert.ok(!destinations.has(i));
      assert.deepEqual(new Set([...destinations].map(rotate)), moves(rotate(i), kind));
    }
  }
});

test('siguo: capturing a flag removes one army, victory requires eliminating its ally as well', () => {
  const g = start('siguo');
  const { cells } = g.state;
  const idx = g.run('idx');
  g.state.phase = 'play';
  cells.fill(null);
  for (const [seat, kind, r, c] of [
    ['south','炸弹',7,1], ['west','军旗',7,0], ['west','团长',6,1],
    ['north','工兵',7,15], ['east','军旗',7,16], ['east','工兵',10,15],
  ]) cells[idx(r,c)] = { seat, kind, team: g.run('SEAT_TEAM')[seat] };
  assert.equal(g.apply('south',{type:'move',from:idx(7,1),to:idx(7,0)}),true);
  assert.equal(cells[idx(6,1)], null);
  assert.equal(g.state.out.west, true);
  assert.equal(g.state.over, false);
  assert.equal(g.state.turnSeat, 'north');
  assert.equal(g.apply('north',{type:'move',from:idx(7,15),to:idx(7,16)}),true);
  assert.equal(g.state.over, true);
  assert.equal(g.state.winnerTeam, 'red');
});
