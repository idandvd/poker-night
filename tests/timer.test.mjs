import test from 'node:test';
import assert from 'node:assert/strict';
import { timerNew, timerStart, timerPause, timerReset, timerAdd, timerLeft, timerRunning, timerDone, clock } from '../timer.js';

const MIN = 60000;

test('start, stop, continue, run out, reset', () => {
  let t = timerNew();
  assert.equal(clock(timerLeft(t, 0)), '15:00');
  assert.equal(timerRunning(t, 0), false);

  t = timerStart(t, 1000);
  assert.equal(timerRunning(t, 1000 + 5 * MIN), true);
  assert.equal(clock(timerLeft(t, 1000 + 5 * MIN)), '10:00');

  t = timerPause(t, 1000 + 5 * MIN);
  assert.equal(clock(timerLeft(t, 1000 + 50 * MIN)), '10:00', 'stopped: time does not move');

  t = timerStart(t, 2 * 3600000);          // continue an hour later
  assert.equal(clock(timerLeft(t, 2 * 3600000 + 9 * MIN + 30000)), '0:30');
  assert.equal(timerDone(t, 2 * 3600000 + 10 * MIN), true);
  assert.equal(timerRunning(t, 2 * 3600000 + 11 * MIN), false);
  assert.equal(timerLeft(t, 2 * 3600000 + 11 * MIN), 0, 'never below zero');

  // starting after it ran out begins a new 15 minutes
  const again = timerStart(t, 3 * 3600000);
  assert.equal(clock(timerLeft(again, 3 * 3600000)), '15:00');

  assert.deepEqual(timerReset(t), timerNew());
});

test('clock rounds up, so 0:00 shows only at the end', () => {
  assert.equal(clock(899500), '15:00');
  assert.equal(clock(59001), '1:00');
  assert.equal(clock(59000), '0:59');
  assert.equal(clock(1), '0:01');
  assert.equal(clock(0), '0:00');
});

test('plus and minus a minute', () => {
  let t = timerNew();
  t = timerAdd(t, 1, 0); t = timerAdd(t, 1, 0);
  assert.equal(clock(timerLeft(t, 0)), '17:00', 'before start: changes the length');
  assert.equal(clock(timerLeft(timerReset(t), 0)), '17:00', 'reset goes back to the new length');
  t = timerAdd(t, -2, 0); t = timerAdd(t, -1, 0);
  assert.equal(clock(timerLeft(t, 0)), '14:00');

  t = timerStart(t, 0);
  t = timerAdd(t, -2, 60000);                 // running, 13:00 left → 11:00
  assert.equal(clock(timerLeft(t, 60000)), '11:00');
  assert.equal(timerRunning(t, 60000), true);
  assert.equal(clock(timerLeft(timerReset(t), 0)), '14:00', 'only the length set before start comes back on reset');

  t = timerPause(t, 60000);
  t = timerAdd(t, 1, 99999);
  assert.equal(clock(timerLeft(t, 5000000)), '12:00', 'stopped: moves the time left');

  t = timerAdd(t, -20, 0);
  assert.equal(timerLeft(t, 0), 0, 'never below zero');

  // after it ran out, + gives one more minute and runs again
  let done = timerStart(timerNew(1), 0);
  assert.equal(timerDone(done, 60000), true);
  done = timerAdd(done, 1, 70000);
  assert.equal(timerRunning(done, 70000), true);
  assert.equal(clock(timerLeft(done, 70000)), '1:00');

  // length stays between 1 and 99 minutes
  assert.equal(timerAdd(timerNew(1), -1, 0).total, 60000);
  assert.equal(timerAdd(timerNew(99), 1, 0).total, 99 * 60000);
});
