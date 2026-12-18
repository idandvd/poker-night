import test from 'node:test';
import assert from 'node:assert/strict';
import { timerNew, timerStart, timerPause, timerReset, timerLeft, timerRunning, timerDone, clock } from '../timer.js';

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
