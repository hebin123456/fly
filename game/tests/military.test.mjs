// node tests/military.test.mjs
// Run the production inline rules, lobby callbacks and timers without a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { games, start } from './military-harness.mjs';

for (const [game, seats] of Object.entries(games)) {
  const [first, next] = seats;
  test(`${game}: deployment stays private and host rearrangement preserves all deadlines`, () => {
    const g = start(game);
    const view = g.project(g.state, first);
    assert.equal(view.cells.filter((p) => p?.kind).length, 25);
    for (const p of view.cells.filter((p) => p?.hidden)) {
      assert.equal(p.uid, null);
      assert.equal(p.kind, null);
    }
    g.click('btn-auto-deploy');
    g.click('btn-ready');
    g.timeout();
    assert.equal(g.state.phase, 'play');
    assert.equal(g.state.cells.filter(Boolean).length, seats.length * 25);
    assert.equal(g.project(g.state, null).cells.filter((p) => p?.kind).length, 0);
  });

  test(`${game}: JSON recovery keeps the exact board and turn, seat views hide enemy ranks`, () => {
    const g = start(game);
    for (const seat of seats) assert.equal(g.apply(seat, { type: 'ready' }), true);
    const act = g.choose(g.state, first, 'hard');
    assert.equal(g.apply(first, { ...act, type: 'move' }), true);
    const { hostState, views } = g.published();
    assert.equal(hostState.moveCount, 1);
    assert.equal(hostState.turnSeat ?? hostState.turn, next);
    for (const p of views[first].cells.filter((p) => p?.hidden)) {
      assert.equal(p.kind, null);
      assert.equal(p.rank, 0);
    }
    const restored = start(game, { hostState: structuredClone(hostState) });
    assert.deepEqual(restored.published().hostState, hostState);
    assert.ok(restored.choose(restored.state, next, 'medium'));
  });

  test(`${game}: AI does not read unrevealed enemy flag positions`, () => {
    const g = start(game);
    const { state } = g;
    state.phase = 'play';
    state.cells.fill(null);
    const [left, right, fromLeft, fromRight] = g.run(game === 'army'
      ? '[idx(0,1), idx(0,3), idx(1,1), idx(1,3)]'
      : `[seatCell('${next}',0,1), seatCell('${next}',0,3), seatCell('${next}',1,1), seatCell('${next}',1,3)]`);
    const make = (seat, kind) => ({
      color: seat, seat, team: seat === first ? 'red' : 'blue', kind, rank: kind === '团长' ? 5 : 0,
    });
    state.cells[fromLeft] = make(first, '团长');
    state.cells[fromRight] = make(first, '团长');
    state.cells[left] = make(next, '军旗');
    state.cells[right] = make(next, '地雷');
    g.run('Math.random = () => 0.5');
    for (const difficulty of ['medium', 'hard']) {
      const a = g.choose(state, first, difficulty);
      [state.cells[left], state.cells[right]] = [state.cells[right], state.cells[left]];
      assert.deepEqual(g.choose(state, first, difficulty), a);
    }
    state.flagRevealed[next] = true;
    assert.equal(g.choose(state, first, 'hard').to, left);
  });

  test(`${game}: host replay hides ranks until the last frame`, () => {
    const g = start(game);
    for (const seat of seats) g.apply(seat, { type: 'ready' });
    const snapshot = () => g.run(`
      recordFrameIfNeeded(viewFor(full, mySeat));
      JSON.parse(sessionStorage.getItem(currentRecordKey()))
    `);
    const record = snapshot();
    assert.equal(record.frames[0].cells.filter((p) => p?.k).length, 25);
    const act = g.choose(g.state, first, 'medium');
    g.apply(first, { ...act, type: 'move' });
    assert.equal(snapshot().frames.length, 2);
    g.run('openReplay()');
    assert.equal(g.run('replayState.record'), null);
    for (const seat of seats) {
      if (!g.state.over) g.apply(seat, { type: 'resign' });
    }
    assert.equal(g.state.over, true);
    const finished = snapshot();
    assert.equal(finished.frames[0].cells.filter((p) => p?.k).length, seats.length * 25);
  });

  if (game === 'army') continue;
  test(`${game}: a resigning first seat cannot be redeployed and the game starts without them`, () => {
    const g = start(game);
    assert.equal(g.apply(first, { type: 'resign' }), true);
    assert.equal(g.apply(first, { type: 'auto' }), false);
    g.timeout();
    assert.equal(g.state.phase, 'play');
    assert.equal(g.state.turnSeat, next);
    assert.ok(!g.state.cells.some((p) => p?.seat === first));
    const last = start(game);
    for (const seat of seats.slice(1)) last.apply(seat, { type: 'ready' });
    last.apply(first, { type: 'resign' });
    assert.equal(last.state.turnSeat, next);
    assert.equal(last.state.phase, 'play');
  });

  test(`${game}: resignation skips the next seat if it has no movable piece`, () => {
    const g = start(game);
    for (const seat of seats) g.apply(seat, { type: 'ready' });
    g.state.cells = g.state.cells.map((p) => p?.seat === next && p.kind !== '军旗' ? null : p);
    g.apply(first, { type: 'resign' });
    assert.equal(g.state.out[next], true);
    if (game === 'sanguo') assert.equal(g.state.winnerSeat, 'wu');
    else assert.equal(g.state.turnSeat, 'north');
  });
}

test('army: first flip assigns colors without granting a second turn, including AI first', () => {
  for (const first of games.army) {
    const next = first === 'black' ? 'red' : 'black';
    for (const flipped of games.army) {
      const g = start('army', {
        seats: { red: { kind: 'human' }, black: { kind: 'ai' } },
        rules: { mode: 'flip', first: first === 'black' ? 'ai' : 'me' },
      });
      const i = g.state.cells.findIndex((p) => p?.color === flipped);
      assert.equal(g.project(g.state, first).cells[i].uid, null);
      assert.equal(g.apply(first, { type: 'flip', i }), true);
      assert.equal(g.state.seatColor[first], flipped);
      assert.equal(g.run('actingSeatOf(full)'), next);
      const act = g.choose(g.state, g.state.turn, 'hard');
      assert.equal(act.kind, 'flip');
      assert.equal(g.apply(first, { type: 'flip', i: act.to }), false);
      assert.equal(g.apply(next, { type: 'flip', i: act.to }), true);
    }
  }
});

test('siguo: allies block, camps protect, engineers can turn on railways', () => {
  const g = start('siguo');
  const { cells } = g.state;
  cells.fill(null);
  const from = g.run('idx(15,6)');
  const curved = g.run('idx(10,1)');
  const corner = g.run('idx(8,8)');
  const moves = () => g.run(`movesForPiece(full, ${from})`);
  cells[from] = { seat: 'south', team: 'red', kind: '团长' };
  assert.ok(moves().includes(curved));
  assert.ok(!moves().includes(corner));
  cells[from].kind = '工兵';
  assert.ok(moves().includes(corner));
  const blocked = g.run('idx(14,6)');
  cells[blocked] = { seat: 'north', team: 'red', kind: '工兵' };
  assert.ok(!moves().includes(blocked));
  const camp = g.run('idx(14,7)');
  cells[camp] = { seat: 'west', team: 'blue', kind: '司令' };
  assert.ok(!moves().includes(camp));
});

for (const [game, seats] of Object.entries(games)) {
  test(`${game}: resignations before the first move keep the opening and each elimination in replay`, () => {
    const g = start(game);
    for (const seat of seats) g.apply(seat, { type: 'ready' });
    const snapshot = () => g.run(`
      recordFrameIfNeeded(viewFor(full, mySeat));
      JSON.parse(sessionStorage.getItem(currentRecordKey())).frames
    `);
    assert.equal(snapshot().length, 1);
    let count = 1;
    for (const seat of seats) {
      if (g.state.over) break;
      g.apply(seat, { type: 'resign' });
      assert.equal(snapshot().length, ++count);
      assert.equal(snapshot().length, count); // repeated lobby notifications
    }
    const frames = snapshot();
    assert.equal(frames[0].cells.filter(Boolean).length, seats.length * 25);
    assert.equal(frames[0].over, false);
    assert.equal(frames.at(-1).over, true);
  });
}

for (const [game, [seat]] of Object.entries(games)) {
  test(`${game}: pending deployment ignores duplicate input and can retry after a missing acknowledgement`, () => {
    const host = start(game);
    const state = host.project(host.state, seat);
    const guest = start(game, { isHost: false, state });
    guest.click('btn-auto-deploy');
    guest.run('onLobbyRoom(room, [])');
    guest.click('btn-auto-deploy');
    assert.equal(guest.intents.length, 1);
    guest.timeout();
    assert.match(guest.run('msg'), /重试/);
    guest.click('btn-auto-deploy');
    assert.equal(guest.intents.length, 2);
    host.apply(seat, guest.intents.at(-1));
    guest.run('onLobbyRoom')({ isHost: false, mySeat: seat, started: true, startedAt: 1, state: host.project(host.state, seat) }, []);
    assert.equal(guest.run('sync.busy'), false);
    guest.timeout();
    assert.equal(guest.run('msg'), '');
  });
}
