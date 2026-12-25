// Pure calculations for poker nights – no DOM, no storage. Money is in shekels.
//
// Sign convention everywhere: a positive amount is in the player's favour (I owe him / he is "זכאי"),
// a negative amount is against him (he owes me / he is "חייב"). "Me" (settings.meId) is the bank:
// every debtor transfers to me and I transfer to every creditor.

export const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const num = v => {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
export const sum = arr => round2(arr.reduce((a, b) => a + num(b), 0));
export const newId = () => Math.random().toString(36).slice(2, 10);

const DAYS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
export function dayLabel(date) {
  const d = new Date(date + 'T12:00:00');
  return `יום ${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
}
/** "2026-12-06" → "יום א׳ 6/12/2026" (day first, whatever the device language) */
export const fullDate = date => `${dayLabel(date)}/${date.slice(0, 4)}`;
export const todayISO =(d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** 75 → "75", 27.5 → "27.5" */
export const plain = n => {
  const r = round2(Math.abs(n));
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/0$/, '');
};
/** Signed with ₪, for screens: +240 ₪ / −75 ₪ / 0 */
export const money = n => {
  const r = round2(n);
  if (r === 0) return '0';
  return `${r > 0 ? '+' : '−'}${plain(r)} ₪`; // no-break space keeps ₪ on the same line
};

// ---------------------------------------------------------------- nights

export function createNight({ id, date, hostId, settings, players }) {
  const seats = Object.values(players)
    .filter(p => p.regular && !p.archived)
    .sort(byOrder)
    .map(p => ({ playerId: p.id, buyIns: 1, final: null, left: false }));
  return {
    id, date, hostId,
    status: 'open',          // open | closed  (closed nights count in the debts)
    step: 'players',         // players | game | end | ganya | expenses | summary
    buyIn: settings.buyIn,   // ₪ per buy-in, frozen for this night
    ganya: settings.ganya,   // ₪ per payer, frozen for this night
    seats,
    ganyaSkip: [],           // seated players who do NOT pay ganya (host never pays)
    expenses: [],            // [{id, label, amounts: {playerId: signed number}}]
    extra: [],               // players who did not play but appear in an expense
    message: null,           // edited WhatsApp text (null = generate)
    includePrevious: false,
    createdAt: new Date().toISOString(),
    closedAt: null,
  };
}

export const byOrder = (a, b) => (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, 'he');

export const seatOf = (night, pid) => night.seats.find(s => s.playerId === pid);
export const activeSeats = night => night.seats.filter(s => !s.left);

/** Poker win/loss in ₪: (buy-ins at the end − buy-ins bought) × value of a buy-in. */
export function pokerResult(night, pid) {
  const s = seatOf(night, pid);
  if (!s) return 0;
  return round2((num(s.final) - num(s.buyIns)) * night.buyIn);
}

export function cashbox(night) {
  const inUnits = sum(night.seats.map(s => s.buyIns));
  const outUnits = sum(night.seats.map(s => s.final ?? 0));
  return { inUnits, outUnits, diff: round2(outUnits - inUnits), inMoney: round2(inUnits * night.buyIn), balanced: round2(outUnits - inUnits) === 0 };
}

export function ganyaPayers(night) {
  return night.seats.map(s => s.playerId).filter(id => id !== night.hostId && !night.ganyaSkip.includes(id));
}

/** Ganya: each payer −ganya, the host receives all of it. */
export function ganyaResult(night, pid) {
  const payers = ganyaPayers(night);
  let r = 0;
  if (payers.includes(pid)) r -= night.ganya;
  if (pid === night.hostId) r += night.ganya * payers.length;
  return round2(r);
}

export const expenseAmount = (exp, pid) => num(exp.amounts[pid]);
export const expenseSum = exp => sum(Object.values(exp.amounts));

/** Everyone who has a line in this night, in a stable order, with me last (like the sheet). */
export function ledgerIds(night, meId) {
  const ids = [];
  const add = id => { if (id && !ids.includes(id)) ids.push(id); };
  night.seats.forEach(s => add(s.playerId));
  add(night.hostId);
  night.extra.forEach(add);
  night.expenses.forEach(e => Object.keys(e.amounts).forEach(id => { if (num(e.amounts[id]) !== 0) add(id); }));
  const mine = ids.indexOf(meId);
  if (mine >= 0) { ids.splice(mine, 1); ids.push(meId); }
  return ids;
}

/** The sheet-like table: one row per player with poker, ganya, each expense and the total. */
export function nightTable(night, meId) {
  const rows = ledgerIds(night, meId).map(pid => {
    const poker = pokerResult(night, pid);
    const ganya = ganyaResult(night, pid);
    const exp = night.expenses.map(e => expenseAmount(e, pid));
    return { pid, poker, ganya, exp, total: sum([poker, ganya, ...exp]) };
  });
  const totals = {
    poker: sum(rows.map(r => r.poker)),
    ganya: sum(rows.map(r => r.ganya)),
    exp: night.expenses.map((_, i) => sum(rows.map(r => r.exp[i]))),
    total: sum(rows.map(r => r.total)),
  };
  return { rows, totals, balanced: totals.total === 0 };
}

export function nightTotals(night, meId) {
  const out = {};
  for (const r of nightTable(night, meId).rows) out[r.pid] = r.total;
  return out;
}

// ---------------------------------------------------------------- debts
//
// payment: {id, playerId, amount, date, nightId|null, note, kind: 'payment'|'adjust', groupId}
//   amount > 0: the player paid me (or a correction in his favour)
//   amount < 0: I paid the player (or a correction against him)

export const closedNights = state =>
  Object.values(state.nights).filter(n => n.status === 'closed')
    .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''));

/** Running balance per player over every closed night and every payment. Me excluded. */
export function balances(state) {
  const me = state.settings.meId;
  const bal = {};
  for (const n of closedNights(state)) {
    for (const [pid, t] of Object.entries(nightTotals(n, me))) {
      if (pid !== me) bal[pid] = round2((bal[pid] || 0) + t);
    }
  }
  for (const p of Object.values(state.payments)) {
    if (p.playerId !== me) bal[p.playerId] = round2((bal[p.playerId] || 0) + num(p.amount));
  }
  return bal;
}

/** What is still open for one player in one night: his total there plus the payments tied to it. */
export function nightRemaining(state, night, pid) {
  const t = nightTotals(night, state.settings.meId)[pid] || 0;
  const paid = sum(Object.values(state.payments).filter(p => p.nightId === night.id && p.playerId === pid).map(p => p.amount));
  return round2(t + paid);
}

/** Balance from everything except this night (what was open before it). */
export function previousBalance(state, night, pid) {
  const bal = balances(state)[pid] || 0;
  return round2(night.status === 'closed' ? bal - nightRemaining(state, night, pid) : bal);
}

/**
 * Split one transfer over the oldest open nights it settles; any rest stays as a credit.
 * amount > 0: the player paid me; amount < 0: I paid the player.
 * Returns payment objects (without ids) to add.
 */
export function allocatePayment(state, pid, amount, { date, note = '', groupId }) {
  let left = round2(amount);
  const out = [];
  for (const n of closedNights(state)) {
    if (left === 0) break;
    const rem = nightRemaining(state, n, pid);
    if (left > 0 && rem < 0) {
      const take = Math.min(left, -rem);
      out.push({ playerId: pid, amount: round2(take), nightId: n.id, date, note, kind: 'payment', groupId });
      left = round2(left - take);
    } else if (left < 0 && rem > 0) {
      const take = Math.min(-left, rem);
      out.push({ playerId: pid, amount: round2(-take), nightId: n.id, date, note, kind: 'payment', groupId });
      left = round2(left + take);
    }
  }
  if (left !== 0) out.push({ playerId: pid, amount: left, nightId: null, date, note, kind: 'payment', groupId });
  return out;
}

/** A player's statement: nights and payments (payments of one transfer grouped), oldest first. */
export function statement(state, pid) {
  const me = state.settings.meId;
  const lines = [];
  for (const n of closedNights(state)) {
    const t = nightTotals(n, me)[pid];
    if (t !== undefined && t !== 0) lines.push({ type: 'night', date: n.date, amount: t, night: n, remaining: nightRemaining(state, n, pid) });
  }
  const groups = new Map();
  for (const p of Object.values(state.payments).filter(p => p.playerId === pid)) {
    const key = p.groupId || p.id;
    const g = groups.get(key) || { type: p.kind === 'adjust' ? 'adjust' : 'payment', date: p.date, amount: 0, note: p.note, ids: [], nights: [] };
    g.amount = round2(g.amount + num(p.amount));
    g.ids.push(p.id);
    if (p.nightId) g.nights.push(p.nightId);
    groups.set(key, g);
  }
  lines.push(...groups.values());
  lines.sort((a, b) => a.date.localeCompare(b.date) || (a.type === 'night' ? -1 : 1));
  return lines;
}

// ---------------------------------------------------------------- messages

const nameOf = (state, pid) => state.players[pid]?.name ?? '?';

export function nightMessage(state, night) {
  const me = state.settings.meId;
  const totals = nightTotals(night, me);
  const pay = [], get = [];
  const ids = ledgerIds(night, me);
  // With previous debts, also everyone who owes or is owed from before but did not come tonight
  if (night.includePrevious) for (const pid of Object.keys(balances(state))) if (!ids.includes(pid)) ids.push(pid);
  for (const pid of ids) {
    if (pid === me) continue;
    const prev = night.includePrevious ? previousBalance(state, night, pid) : 0;
    const amount = round2((totals[pid] || 0) + prev);
    if (amount === 0) continue;
    const extra = prev !== 0 ? ` (כולל ${prev < 0 ? '' : 'זיכוי '}${plain(prev)} מקודם)` : '';
    (amount < 0 ? pay : get).push({ name: nameOf(state, pid), amount, extra });
  }
  const lines = [`פוקר ${dayLabel(night.date)}`];
  if (pay.length) {
    lines.push('להעביר אליי בפייבוקס:');
    pay.forEach(p => lines.push(`${p.name} ${plain(p.amount)}${p.extra}`));
  }
  if (get.length) {
    if (pay.length) lines.push('');
    lines.push('אני מעביר:');
    get.forEach(p => lines.push(`ל${p.name} ${plain(p.amount)}${p.extra}`));
  }
  if (!pay.length && !get.length) lines.push('כולם מאוזנים, אין העברות 🙂');
  if (night.includePrevious) lines.push('', 'כולל חובות קודמים');
  return lines.join('\n');
}

export function reminderMessage(state) {
  const bal = balances(state);
  const ids = Object.keys(bal).filter(id => bal[id] !== 0)
    .sort((a, b) => bal[a] - bal[b]);
  const owe = ids.filter(id => bal[id] < 0), owed = ids.filter(id => bal[id] > 0).reverse();
  const lines = ['תזכורת פוקר – עדיין פתוח:'];
  owe.forEach(id => lines.push(`${nameOf(state, id)} ${plain(bal[id])}`));
  if (owed.length) {
    lines.push('', 'אני מעביר:');
    owed.forEach(id => lines.push(`ל${nameOf(state, id)} ${plain(bal[id])}`));
  }
  if (owe.length) lines.push('', 'להעביר בפייבוקס בבקשה 🙏');
  if (!ids.length) return 'אין חובות פתוחים 🎉';
  return lines.join('\n');
}

export const whatsappLink = text => `https://wa.me/?text=${encodeURIComponent(text)}`;

// ---------------------------------------------------------------- defaults

export const DEFAULT_SETTINGS = { buyIn: 10, ganya: 30, meId: 'p13', defaultHostId: 'p13' };
// Made-up names for the local test mode (?local) and the tests; the real players live only in the database.
export const DEFAULT_PLAYERS = [
  ['p01', 'דני', true], ['p02', 'יוסי', true], ['p03', 'משה', true], ['p04', 'רון', true],
  ['p05', 'טל', true], ['p06', 'אורי', true], ['p07', 'נועם', true], ['p08', 'שי', true],
  ['p09', 'בני', false], ['p10', 'חיים', false], ['p11', 'עמית', false], ['p12', 'אסף', false],
  ['p13', 'עידן', true],
].reduce((o, [id, name, regular], i) => (o[id] = { id, name, regular, order: i + 1 }, o), {});
