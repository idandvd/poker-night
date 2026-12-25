// Two phones on one server: what one saves, the other picks up with refresh().
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, merge3 } from '../store.js';
import { DEFAULT_PLAYERS, DEFAULT_SETTINGS } from '../logic.js';

const defaults = { settings: DEFAULT_SETTINGS, players: DEFAULT_PLAYERS };

function fakeServer() {
  const docs = new Map();
  return {
    docs,
    load: async () => [...docs.values()].map(d => structuredClone(d)),
    save: async (put, del) => {
      for (const d of put) docs.set(`${d.kind}/${d.id}`, structuredClone(d));
      for (const d of del) docs.delete(`${d.kind}/${d.id}`);
    },
  };
}
// A localStorage for the tests; each phone uses its own namespace, so "closing and reopening the app"
// is a new store with the same namespace.
const ls = new Map();
globalThis.localStorage = { getItem: k => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) };
let n = 0;
const phone = (backend, ns = 'test' + ++n) => createStore({ backend, defaults, ns });
const NIGHT = { id: 'n1', date: '2026-01-01', step: 'game', status: 'open', hostId: 'p01', extra: [], expenses: [],
  seats: [{ playerId: 'p02', buyIns: 2, final: null, left: false }, { playerId: 'p03', buyIns: 1, final: null, left: false }] };
async function twoPhonesWithANight() {
  const server = fakeServer();
  const a = phone(server, 'A'), b = phone(server, 'B');
  await a.load(); await a.flush();
  a.act('night', s => { s.nights.n1 = structuredClone(NIGHT); });
  await a.flush();
  await b.load(); await b.flush();
  return { server, a, b };
}
const seat = (st, pid) => st.nights.n1.seats.find(x => x.playerId === pid);

test('refresh picks up a change from another phone, and leaves unsaved changes alone', async () => {
  const server = fakeServer();
  const a = phone(server), b = phone(server);
  await a.load(); await b.load();
  await a.flush(); await b.flush();

  a.act('rename', s => { s.players.p01.name = 'שם חדש'; });
  await a.flush();
  assert.equal(b.state.players.p01.name, DEFAULT_PLAYERS.p01.name);
  assert.equal(await b.refresh(), true);
  assert.equal(b.state.players.p01.name, 'שם חדש');
  assert.equal(b.canUndo, false, 'undo would wipe the other phone\'s change');
  assert.equal(await b.refresh(), false, 'nothing new');

  // b has a change of its own that is not saved yet: it is merged with a's, not thrown away
  b.act('rename', s => { s.players.p02.name = 'עוד שם'; });
  a.act('rename', s => { s.players.p03.name = 'שלישי'; });
  await a.flush();
  await b.flush();
  assert.equal(b.state.players.p02.name, 'עוד שם');
  assert.equal(b.state.players.p03.name, 'שלישי');
  assert.equal(server.docs.get('player/p02').data.name, 'עוד שם');
  assert.equal(server.docs.get('player/p03').data.name, 'שלישי');
});

test('a phone with an old copy of the night does not undo buy-ins added on another phone', async () => {
  const { server, a, b } = await twoPhonesWithANight();
  // a raises p02 from 2 to 4 buy-ins
  a.act('+', s => { seat(s, 'p02').buyIns = 4; });
  await a.flush();
  // b never saw it, has an unsaved change of its own to the same night, and the app is closed
  b.quiet(s => { s.nights.n1.step = 'players'; });
  // ...and opened again
  const b2 = phone(server, 'B');
  await b2.load();
  await b2.flush();
  assert.equal(seat(b2.state, 'p02').buyIns, 4);
  assert.equal(server.docs.get('night/n1').data.seats.find(x => x.playerId === 'p02').buyIns, 4);
  assert.equal(server.docs.get('night/n1').data.step, 'players', 'b\'s own change is kept too');
});

test('two phones adding buy-ins for different players at once keep both', async () => {
  const { server, a, b } = await twoPhonesWithANight();
  a.act('+', s => { seat(s, 'p02').buyIns = 3; });
  b.act('+', s => { seat(s, 'p03').buyIns = 2; });
  await a.flush(); await b.flush(); await a.flush();
  for (const st of [a.state, b.state, { nights: { n1: server.docs.get('night/n1').data } }]) {
    assert.equal(seat(st, 'p02').buyIns, 3);
    assert.equal(seat(st, 'p03').buyIns, 2);
  }
});

test('a player seated on one phone and another removed on the other: both happen', async () => {
  const { server, a, b } = await twoPhonesWithANight();
  a.act('seat', s => { s.nights.n1.seats.push({ playerId: 'p04', buyIns: 1, final: null, left: false }); });
  b.act('unseat', s => { s.nights.n1.seats = s.nights.n1.seats.filter(x => x.playerId !== 'p03'); });
  await a.flush(); await b.flush();
  assert.deepEqual(server.docs.get('night/n1').data.seats.map(x => x.playerId).sort(), ['p02', 'p04']);
});

test('a new phone takes the server\'s settings, it does not push its defaults over them', async () => {
  const { server, a } = await twoPhonesWithANight();
  a.act('price', s => { s.settings.buyIn = 25; });
  await a.flush();
  const fresh = phone(server, 'FRESH');
  await fresh.load(); await fresh.flush();
  assert.equal(fresh.state.settings.buyIn, 25);
  assert.equal(server.docs.get('settings/main').data.buyIn, 25);
});

test('merge3: lists of ids and plain values', () => {
  assert.deepEqual(merge3(['a'], ['a', 'b'], ['a', 'c']).sort(), ['a', 'b', 'c']);
  assert.deepEqual(merge3(['a', 'b'], ['b'], ['a', 'b', 'c']).sort(), ['b', 'c']);
  assert.equal(merge3(1, 2, 3), 2, 'both changed the same value: this phone wins');
  assert.equal(merge3(1, 1, 3), 3);
  assert.equal(merge3({ x: 1 }, undefined, { x: 1 }), undefined, 'deleted here, untouched there');
});
