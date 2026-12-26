import assert from 'node:assert/strict';
import test from 'node:test';
import { start } from './military-harness.mjs';

const idx = (r, c) => r * 5 + c;
const flip = { rules: { mode: 'flip' } };

function position(options, pieces) {
  const g = start('army', options);
  g.state.phase = 'play';
  g.state.flipStarted = true;
  g.state.cells.fill(null);
  const ranks = g.run('RANK_VAL');
  for (const [r, c, color, kind, faceUp = true] of pieces) {
    g.state.cells[idx(r,c)] = { uid: String(idx(r,c)), color, kind, rank: ranks[kind] ?? 0, faceUp };
  }
  return g;
}

test('army: central roads have exactly three crossings, camps are protected, railways cannot jump pieces', () => {
  const g = position({}, [
    [5, 0, 'red', '团长'], [5, 2, 'black', '工兵'], [4, 1, 'black', '工兵'],
    [6, 0, 'red', '工兵'], [0, 1, 'black', '司令'],
  ]);
  for (let c = 0; c < 5; c++) {
    const open = c % 2 === 0;
    assert.equal(g.run(`roadNeighbors(idx(5,${c})).includes(idx(6,${c}))`), open);
    assert.equal(g.run(`roadNeighbors(idx(6,${c})).includes(idx(5,${c}))`), open);
  }
  const moves = () => g.run('movesForPiece(full, idx(5,0))');
  assert.ok(moves().includes(idx(5,2)));
  assert.ok(!moves().includes(idx(5,3)));
  assert.ok(!moves().includes(idx(4,1)));
  assert.ok(!moves().includes(idx(6,0)));
  assert.ok(!moves().includes(idx(1,4)));
  g.state.cells[idx(5,0)].kind = '工兵';
  assert.ok(moves().includes(idx(1,4)));
  assert.equal(g.run('movesForPiece(full, idx(0,1)).length'), 0);
});

test('army: two commanders trading reveal both flags and leave immobile side defeated', () => {
  const g = position({}, [
    [5, 0, 'red', '司令'], [5, 1, 'black', '司令'], [0, 1, 'black', '军旗'],
    [11, 1, 'red', '军旗'], [1, 2, 'black', '地雷'], [10, 0, 'red', '工兵'],
  ]);
  assert.equal(g.apply('red', { type: 'move', from: 25, to: 26 }), true);
  const spectator = g.project(g.state, null);
  assert.equal(spectator.cells.filter(p => p?.flagShown).length, 2);
  assert.equal(spectator.cells.filter(p => p?.kind).length, 2);
  assert.equal(g.state.winnerSeat, 'red');
  assert.equal(g.state.over, true);
});

test('army: bombs, mines and engineers have distinct combat outcomes', () => {
  const g = start('army');
  const battle = (a, b) => g.run(`battle({kind:'${a}'},{kind:'${b}'}).result`);
  assert.equal(battle('炸弹', '军旗'), 'flag');
  assert.equal(battle('炸弹', '地雷'), 'trade');
  assert.equal(battle('工兵', '地雷'), 'win');
  assert.equal(battle('司令', '地雷'), 'lose');
  assert.equal(battle('工兵', '炸弹'), 'trade');
});

test('army flip: AI blocks a railway attack on its flag instead of leaving it exposed', () => {
  const g = position(flip, [
    [5, 0, 'red', '军旗'], [5, 4, 'black', '司令'], [4, 1, 'red', '工兵'],
    [1, 2, 'black', '军旗'], [11, 2, 'red', '排长'],
  ]);
  g.run('Math.random = () => 0.5');
  for (const difficulty of ['medium', 'hard']) {
    const act = g.choose(g.state, 'red', difficulty);
    assert.equal(act.from, idx(4,1));
    assert.ok([idx(5,1),idx(5,2)].includes(act.to));
  }
});

test('army flip: an unrevealed piece blocks a rail, an exposed flag can be taken anywhere', () => {
  const g = position(flip, [
    [5, 0, 'red', '炸弹'], [5, 4, 'black', '军旗'], [5, 2, 'black', '工兵', false],
    [11, 1, 'black', '连长'], [1, 1, 'red', '军旗'],
  ]);
  const moves = () => g.run('movesForPiece(full, idx(5,0))');
  assert.ok(!moves().includes(idx(5,2)));
  assert.ok(!moves().includes(idx(5,4)));
  assert.ok(g.run('movesForPiece(full,idx(11,1)).length > 0'));
  g.state.cells[idx(5,2)] = null;
  for (const d of ['easy', 'medium', 'hard']) assert.equal(g.choose(g.state, 'red', d).to, idx(5,4));
  assert.equal(g.apply('red', { type:'move', from: 25, to: 29 }), true);
  assert.equal(g.state.winnerSeat, 'red');
  assert.doesNotMatch(g.state.log[0], /大本营/);
});

test('army flip: seat labels, surrender and replay follow swapped colors', () => {
  const g = start('army', flip);
  const i = g.state.cells.findIndex(p => p?.color === 'black');
  assert.equal(g.apply('red', { type: 'flip', i }), true);
  assert.equal(g.run("playerLabel(full,'red')"), '黑方');
  assert.equal(g.apply('black', { type: 'resign' }), true);
  assert.equal(g.state.winnerSeat, 'red');
  assert.match(g.state.log[0], /红方 认输，黑方 获胜/);
  g.run('recordFrameIfNeeded(viewFor(full,mySeat))');
  assert.equal(g.run('playerLabel(record,full.winnerSeat)'), '黑方');
});

test('army: guest deployment waits for the host and duplicate taps do not reverse a swap', () => {
  const host = start('army');
  const state = host.project(host.state, 'black');
  const guest = start('army', { isHost: false, mySeat: 'black', state });
  const piece = state.cells[0].uid;
  guest.run('onCellClick(0); onCellClick(1); onCellClick(0); onCellClick(1)');
  assert.equal(guest.intents.length, 1);
  assert.equal(state.cells[0].uid, piece);
  assert.equal(host.apply('black', guest.intents[0]), true);
  guest.run('onLobbyRoom(room, [])');
  assert.ok(guest.run('sync.busy'));
  // Deliver a fresh projection as SSE would.
  const confirmed = host.project(host.state, 'black');
  guest.run(`room.state = ${JSON.stringify(confirmed)}; onLobbyRoom(room, [])`);
  assert.equal(guest.run('sync.busy'), false);
  assert.equal(guest.run('view.cells[1].uid'), piece);
});

test('army: guest moves cannot alter recorded frames or apply twice after a full turn', () => {
  const host = position({}, [[6,0,'red','排长'], [1,0,'black','团长']]);
  const state = host.project(host.state, 'red');
  const guest = start('army', { isHost: false, mySeat: 'red', state });
  guest.run('recordFrameIfNeeded(view); onCellClick(30); onCellClick(35); onCellClick(30); onCellClick(40); recordFrameIfNeeded(view)');
  assert.equal(guest.run('record.frames[0].cells[30].k'), '排长');
  assert.equal(guest.intents.length, 1);
  assert.equal(state.cells[30].kind, '排长');
  assert.equal(state.cells[35], null);
  assert.equal(host.apply('red', guest.intents[0]), true);
  assert.equal(host.apply('black', {type:'move',from:5,to:10}), true);
  assert.equal(host.apply('red', { ...guest.intents[0], from:35, to:40 }), false);
});

test('army: new game resets pending deployment, selected moves, surrender and replay for both roles', () => {
  const initial = start('army');
  for (const isHost of [true,false]) {
    const g = start('army', {isHost, state: initial.project(initial.state,'red')});
    g.click('btn-resign');
    g.run('deploySel=32; selected=33; legalTargets.set(2,33); replayState.record={}; room.startedAt++; onLobbyRoom(room, [])');
    assert.ok(g.run('deploySel == null && selected == null && !legalTargets.size && !resignArmed && !replayState.record'));
    g.click('btn-resign');
    assert.equal(g.run('resignArmed'), true);
  }
});

test('army flip: an invalid or replayed request cannot trigger a first flip on square zero', () => {
  const g = start('army', flip);
  for (const i of [null, false, '', [], -1, 1.5, 60]) {
    assert.equal(g.apply('red', { type: 'flip', i }), false);
  }
  assert.equal(g.state.moveCount, 0);
  assert.equal(g.apply('red', { type: 'flip', i: 0 }), true);
  assert.equal(g.apply('black', { type: 'flip', i: 1, moveCount: 0 }), false);
  assert.equal(g.apply('black', { type: 'flip', i: 0 }), false);
  assert.equal(g.state.moveCount, 1);
});

test('army: an unseated host setting human first still starts with the only human', () => {
  const g = start('army', {
    mySeat: null,
    rules: { mode: 'flip', first: 'me' },
    seats: { red: { kind: 'ai' }, black: { kind: 'human' } },
  });
  assert.equal(g.run('actingSeatOf(full)'), 'black');
});

test('army: hard AI breaks a repeated camp shuttle in a dark endgame', () => {
  const g = start('army', {rules:{mode:'dark'}});
  const state = g.run(`let seed=12; Math.random=()=> (seed=seed*16807%2147483647)/2147483647;
    full = newFullGame(room);
    hostApply('red',{type:'ready'});
    hostApply('black',{type:'ready'});
    full`);
  while (!state.over && state.moveCount < 350) {
    const act = g.choose(state, state.turn, 'hard');
    assert.equal(g.apply(state.turn, { ...act, type: 'move' }), true);
    assert.ok((state.recentMoves?.length || 0) <= 20);
  }
  assert.ok(state.winnerSeat);
});
