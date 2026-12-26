import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createMilitarySync, rememberMove, repeatPenalty } from '../site/shared/military.js';

export const games = {
  army: ['red', 'black'],
  siguo: ['south', 'west', 'north', 'east'],
  sanguo: ['wei', 'shu', 'wu'],
};

export function start(game, options = {}) {
  const html = readFileSync(new URL(`../site/${game}/index.html`, import.meta.url), 'utf8');
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/^import .*;$/gm, '');
  const listeners = new Map();
  function element(id) {
    return {
      classList: { add() {}, remove() {} }, dataset: {}, style: { setProperty() {} },
      addEventListener(event, fn) { if (id) listeners.set(`${id}:${event}`, fn); },
      appendChild() {}, setAttribute() {},
    };
  }
  const timers = new Set();
  const room = {
    started: true, startedAt: 1, table: 1, isHost: true, mySeat: games[game][0],
    seats: Object.fromEntries(games[game].map((seat) => [seat, { kind: 'human' }])),
    ...options,
  };
  const intents = [];
  let publication;
  const sandbox = vm.createContext({
    rememberMove, repeatPenalty,
    createMilitarySync: (show) => createMilitarySync(show, sandbox),
    document: { getElementById: element, createElement: element, createElementNS: element },
    sessionStorage: { setItem(key, value) { this[key] = value; }, getItem(key) { return this[key]; } },
    location: { hostname: 'example.test' }, window: { ...element(), matchMedia: element }, room,
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    mountBoardDepth() {},
    mountTableLobby: () => ({
      init() {},
      action(type, data) {
        if (type === 'intent') {
          intents.push(structuredClone(data.intent));
          return Promise.resolve(room);
        }
        assert.equal(type, 'publish');
        publication = JSON.parse(JSON.stringify(data));
      },
    }),
  });
  function run(code) { return vm.runInContext(code, sandbox); }
  run(script);
  assert.equal(sandbox.window[`__${game}`], undefined);
  run('render = refreshHostTimers; onLobbyRoom(room, []);');
  return {
    run, intents, state: run('full'), apply: run('hostApply'), project: run('viewFor'), choose: run('aiChoose'),
    click(id) { listeners.get(id + ':click')(); },
    timeout() { for (const task of [...timers]) if (timers.delete(task)) task(); },
    published() { run('publishState()'); return publication; },
  };
}
