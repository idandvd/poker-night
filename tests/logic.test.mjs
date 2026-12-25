// Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNight, cashbox, fullDate, nightTable, nightTotals, nightMessage, balances, allocatePayment,
  nightRemaining, previousBalance, reminderMessage, statement, ganyaPayers, DEFAULT_PLAYERS, DEFAULT_SETTINGS,
} from '../logic.js';

const clone = o => structuredClone(o);
const P = { a: 'p01', b: 'p02', c: 'p03', d: 'p04', e: 'p05', f: 'p06', g: 'p07', h: 'p08', k: 'p11', me: 'p13' };

function baseState() {
  return { settings: clone(DEFAULT_SETTINGS), players: clone(DEFAULT_PLAYERS), nights: {}, payments: {} };
}

/** A real night from the old sheet (3/12), with made-up names. */
function night0312(state) {
  const n = createNight({ id: 'n1', date: '2026-12-03', hostId: P.me, settings: state.settings, players: state.players });
  const seat = (pid, buyIns, final) => ({ playerId: pid, buyIns, final, left: false });
  n.seats = [seat(P.b, 2, 1), seat(P.c, 3, 0), seat(P.d, 4, 0), seat(P.f, 1, 3), seat(P.g, 3, 0), seat(P.h, 1, 5), seat(P.me, 1, 6)];
  n.expenses = [
    { id: 'e1', label: 'טבק', amounts: { [P.f]: 225, [P.b]: -75, [P.me]: -150 } },
    { id: 'e2', label: 'גחלים', amounts: { [P.f]: 25, [P.me]: -25 } },
    { id: 'e3', label: 'שולם', amounts: { [P.b]: 40, [P.me]: -40 } },
    { id: 'e4', label: 'לוטו', amounts: { [P.g]: -63, [P.me]: 63 } },
  ];
  return n;
}

test('new night seats the regular players with one buy-in each', () => {
  const s = baseState();
  const n = createNight({ id: 'x', date: '2026-12-10', hostId: P.me, settings: s.settings, players: s.players });
  assert.equal(n.seats.length, 9);
  assert.ok(n.seats.every(x => x.buyIns === 1 && x.final === null));
  assert.ok(!n.seats.some(x => x.playerId === P.k));
});

test('3/12 reproduces the sheet totals exactly', () => {
  const s = baseState();
  const n = night0312(s);
  assert.deepEqual(cashbox(n), { inUnits: 15, outUnits: 15, diff: 0, inMoney: 150, balanced: true });
  const t = nightTotals(n, P.me);
  assert.deepEqual(
    { b: t[P.b], c: t[P.c], d: t[P.d], f: t[P.f], g: t[P.g], h: t[P.h], me: t[P.me] },
    { b: -75, c: -60, d: -70, f: 240, g: -123, h: 10, me: 78 });
  const table = nightTable(n, P.me);
  assert.equal(table.balanced, true);
  assert.equal(table.totals.ganya, 0);
  assert.equal(table.rows.at(-1).pid, P.me, 'me last, like the sheet');
});

test('3/12 message matches the one that was sent', () => {
  const s = baseState();
  const n = night0312(s);
  assert.equal(nightMessage(s, n), [
    'פוקר יום ה׳ 3/12',
    'להעביר אליי בפייבוקס:',
    'יוסי 75', 'משה 60', 'רון 70', 'נועם 123',
    '',
    'אני מעביר:',
    'לאורי 240', 'לשי 10',
  ].join('\n'));
});

test('ganya goes to the host; the host and skipped players do not pay', () => {
  const s = baseState();
  const n = night0312(s);
  n.hostId = P.f;                 // player f hosts
  n.ganyaSkip = [P.e, P.k];    // not seated anyway – no effect
  const payers = ganyaPayers(n);
  assert.ok(!payers.includes(P.f));
  assert.ok(payers.includes(P.me));
  const t = nightTable(n, P.me);
  const hostRow = t.rows.find(r => r.pid === P.f), meRow = t.rows.find(r => r.pid === P.me);
  assert.equal(hostRow.ganya, 6 * 30);
  assert.equal(meRow.ganya, -30);
  assert.equal(t.totals.ganya, 0);
  n.ganyaSkip = [P.g];
  assert.equal(nightTable(n, P.me).rows.find(r => r.pid === P.f).ganya, 5 * 30);
});

test('a host who did not play still gets the ganya and appears in the table', () => {
  const s = baseState();
  const n = night0312(s);
  n.hostId = P.e;
  const row = nightTable(n, P.me).rows.find(r => r.pid === P.e);
  assert.equal(row.poker, 0);
  assert.equal(row.ganya, 7 * 30);
});

test('debts: closed nights add up, transfers settle the oldest nights first', () => {
  const s = baseState();
  const a = night0312(s); a.status = 'closed';
  const b = night0312(s); b.id = 'n2'; b.date = '2026-12-10'; b.status = 'closed';
  s.nights = { n1: a, n2: b };
  assert.equal(balances(s)[P.c], -120);
  assert.equal(balances(s)[P.f], 480);
  assert.equal(balances(s)[P.me], undefined, 'me is not in my own debts');

  // player c transfers 90: 60 closes 3/12, 30 goes to 10/12
  const pays = allocatePayment(s, P.c, 90, { date: '2026-12-11', groupId: 'g1' });
  assert.deepEqual(pays.map(p => [p.nightId, p.amount]), [['n1', 60], ['n2', 30]]);
  pays.forEach((p, i) => (s.payments['x' + i] = { id: 'x' + i, ...p }));
  assert.equal(nightRemaining(s, a, P.c), 0);
  assert.equal(nightRemaining(s, b, P.c), -30);
  assert.equal(balances(s)[P.c], -30);
  assert.equal(previousBalance(s, b, P.c), 0);

  // I pay player f 500: 480 closes both nights, the extra 20 stays open (now he owes me 20)
  const r = allocatePayment(s, P.f, -500, { date: '2026-12-11', groupId: 'g2' });
  assert.deepEqual(r.map(p => [p.nightId, p.amount]), [['n1', -240], ['n2', -240], [null, -20]]);

  const st = statement(s, P.c);
  assert.deepEqual(st.map(l => [l.type, l.amount]), [['night', -60], ['night', -60], ['payment', 90]]);
});

test('message with previous debts, and the reminder', () => {
  const s = baseState();
  const a = night0312(s); a.status = 'closed';
  s.nights = { n1: a };
  const b = night0312(s); b.id = 'n2'; b.date = '2026-12-10';
  b.includePrevious = true;
  const msg = nightMessage(s, b);
  assert.match(msg, /^משה 120 \(כולל 60 מקודם\)$/m);
  assert.match(msg, /^לאורי 480 \(כולל זיכוי 240 מקודם\)$/m);
  assert.match(msg, /כולל חובות קודמים$/);

  // someone who owes from before but did not come tonight is in the message too
  const c = night0312(s); c.id = 'n3'; c.date = '2026-12-17'; c.includePrevious = true;
  c.seats = c.seats.filter(x => x.playerId !== P.c);
  const withAbsent = nightMessage(s, c);
  assert.match(withAbsent, /^משה 60 \(כולל 60 מקודם\)$/m);
  c.includePrevious = false;
  assert.doesNotMatch(nightMessage(s, c), /משה/);
  const rem = reminderMessage(s);
  assert.match(rem, /^נועם 123$/m);
  assert.match(rem, /^לאורי 240$/m);
});

test('dates are written day first', () => {
  assert.equal(fullDate('2026-12-06'), 'יום א׳ 6/12/2026');
  assert.equal(fullDate('2027-01-21'), 'יום ה׳ 21/1/2027');
});
