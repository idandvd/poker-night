// Two phones on one server: what one saves, the other picks up with refresh().
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../store.js';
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
const phone = backend => createStore({ backend, defaults, ns: 'test' });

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

  // b has a change of its own that is not saved yet: refresh must not throw it away
  b.act('rename', s => { s.players.p02.name = 'עוד שם'; });
  a.act('rename', s => { s.players.p03.name = 'שלישי'; });
  await a.flush();
  assert.equal(await b.refresh(), false);
  assert.equal(b.state.players.p02.name, 'עוד שם');
  await b.flush();
  assert.equal(server.docs.get('player/p02').data.name, 'עוד שם');
});
