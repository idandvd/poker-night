import { supabaseConfig } from './config.js';
import * as L from './logic.js';
import { createStore } from './store.js';
import * as T from './timer.js';

// ---------------------------------------------------------------- helpers
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LOCAL = new URLSearchParams(location.search).has('local') || !supabaseConfig.url;

let store = null;
const ui = { dialog: null, syncStatus: '' };

const S = () => store.state;
const me = () => S().settings.meId;
const nameOf = pid => S().players[pid]?.name ?? '?';
const nm = pid => esc(nameOf(pid));
const visiblePlayers = () => Object.values(S().players).filter(p => !p.archived)
  .sort((a, b) => (b.regular === true) - (a.regular === true) || L.byOrder(a, b));

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove('show'), 2600);
}

/** Signed number for tables, coloured: green = in his favour, red = he owes. */
function signed(n, { blankZero = true } = {}) {
  const r = L.round2(n);
  if (r === 0) return blankZero ? '<span class="zero">·</span>' : '<span class="zero">0</span>';
  return `<span class="num ${r > 0 ? 'pos' : 'neg'}">${r > 0 ? '+' : '−'}${L.plain(r)}</span>`;
}

/**
 * A date picker that always shows day/month/year in Hebrew. The browser's own date box takes its
 * format from the device language (month first in English), so it sits invisible on top of our label:
 * tapping still opens the native picker.
 */
function dateField(value, attrs) {
  return `<span class="date-field"><span class="date-show">${esc(L.fullDate(value))}</span><input type="date" class="date-native" value="${esc(value)}" ${attrs}></span>`;
}

function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [name, id] = h.split('/');
  return { name: name || 'home', id: id ? decodeURIComponent(id) : null };
}
const go = to => { location.hash = to; };

// ---------------------------------------------------------------- rendering
let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; doRender(); });
}

function doRender() {
  if (!store) return;
  const active = document.activeElement;
  const key = active?.dataset?.key;
  $('#view').innerHTML = view();
  const undo = $('#undoBtn');
  undo.disabled = !store.canUndo;
  undo.title = store.canUndo ? `בטל: ${store.undoLabel}` : 'אין מה לבטל';
  const r = route().name;
  document.querySelectorAll('nav.tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === (r === 'new' || r === 'night' ? 'home' : r)));
  if (ui.dialog && ui.dialog.live) renderDialog();
  if (key) {
    const el = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (el && el !== document.activeElement) el.focus({ preventScroll: true });
  }
}

function view() {
  const r = route();
  switch (r.name) {
    case 'new': return viewNew();
    case 'night': return S().nights[r.id] ? viewNight(S().nights[r.id]) : viewMissing();
    case 'debts': return r.id ? viewStatement(r.id) : viewDebts();
    case 'settings': return viewSettings();
    default: return viewHome();
  }
}
const viewMissing = () => `<div class="empty">הערב הזה לא קיים (אולי נמחק). <a href="#/">לדף הבית</a></div>`;

function setStatus(status) {
  ui.syncStatus = status;
  const text = {
    saved: 'נשמר', saving: 'שומר…', offline: 'אין חיבור – נשמר בטלפון', error: 'שגיאה בשמירה, מנסה שוב',
    local: 'מצב בדיקה – רק במכשיר הזה', loading: 'טוען…',
  }[status] || '';
  $('#sync').className = `sync ${status}`;
  $('#syncText').textContent = text;
}

// ---------------------------------------------------------------- home
function viewHome() {
  const s = S();
  const open = Object.values(s.nights).filter(n => n.status === 'open').sort((a, b) => b.date.localeCompare(a.date));
  const closed = L.closedNights(s).reverse();
  const bal = L.balances(s);
  const owe = L.sum(Object.values(bal).filter(v => v < 0).map(v => -v));
  const owed = L.sum(Object.values(bal).filter(v => v > 0));
  const stepName = { players: 'בחירת שחקנים', game: 'משחק', end: 'ספירת כניסות', ganya: 'גניה', expenses: 'חשבונות', summary: 'סיכום' };
  return `
    ${open.map(n => `
      <a class="card open-night" href="#/night/${esc(n.id)}">
        <div><b>ערב פתוח · ${esc(L.dayLabel(n.date))}</b><div class="muted">שלב: ${stepName[n.step] || ''} · ${n.seats.length} שחקנים</div></div>
        <span class="btn small primary">המשך</span>
      </a>`).join('')}
    <button class="btn primary big" data-a="go" data-to="#/new">+ ערב פוקר חדש</button>
    <a class="card debts-mini" href="#/debts">
      <div><div class="muted">חייבים לי</div><b class="neg">${L.plain(owe)} ₪</b></div>
      <div><div class="muted">אני חייב</div><b class="pos">${L.plain(owed)} ₪</b></div>
      <span class="chev">‹</span>
    </a>
    <h2>היסטוריה</h2>
    ${closed.length ? closed.map(n => {
      const ids = L.ledgerIds(n, me()).filter(id => id !== me());
      const openCount = ids.filter(id => L.nightRemaining(s, n, id) !== 0).length;
      const t = L.nightTotals(n, me());
      const best = ids.filter(id => L.seatOf(n, id)).sort((a, b) => L.pokerResult(n, b) - L.pokerResult(n, a))[0];
      return `<a class="card night-row" href="#/night/${esc(n.id)}">
        <div><b>${esc(L.dayLabel(n.date))}</b> <span class="muted">· ${n.date.slice(0, 4)}</span>
          <div class="muted">מארח: ${nm(n.hostId)} · ${n.seats.length} שחקנים${best && L.pokerResult(n, best) > 0 ? ` · 🏆 ${nm(best)} <span class="num">${L.money(L.pokerResult(n, best))}</span>` : ''}</div></div>
        <div class="${openCount ? 'tag warn' : 'tag ok'}">${openCount ? `${openCount} פתוחים` : '✓ סגור'}</div>
      </a>`;
    }).join('') : '<div class="empty">עוד אין ערבים סגורים.</div>'}
  `;
}

// ---------------------------------------------------------------- new night
function viewNew() {
  const s = S();
  return `
    <h2>ערב פוקר חדש</h2>
    <div class="card">
      <label class="f">תאריך</label>
      ${dateField(L.todayISO(), 'id="newDate"')}
      <label class="f">מי מארח?</label>
      <select id="newHost">${visiblePlayers().map(p => `<option value="${esc(p.id)}" ${p.id === s.settings.defaultHostId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
    </div>
    <button class="btn primary big" data-a="createNight">המשך לבחירת שחקנים ←</button>
  `;
}

// ---------------------------------------------------------------- night
const STEPS = [['players', 'שחקנים'], ['game', 'משחק'], ['end', 'ספירה'], ['ganya', 'גניה'], ['expenses', 'חשבונות'], ['summary', 'סיכום']];

function viewNight(n) {
  const closed = n.status === 'closed';
  const step = closed ? 'summary' : n.step;
  const body = { players: stepPlayers, game: stepGame, end: stepEnd, ganya: stepGanya, expenses: stepExpenses, summary: stepSummary }[step](n);
  return `
    <div class="night-head">
      <div><h2>${esc(L.dayLabel(n.date))}</h2><div class="muted">מארח: ${nm(n.hostId)} · כניסה ${L.plain(n.buyIn)} ₪${closed ? ' · <b>סגור</b>' : ''}</div></div>
      <button class="btn small ghost" data-a="nightMenu" data-id="${esc(n.id)}" aria-label="אפשרויות">⋯</button>
    </div>
    ${closed ? '' : `<div class="steps">${STEPS.map(([k, label], i) =>
      `<button class="${k === step ? 'on' : ''}" data-a="step" data-id="${esc(n.id)}" data-step="${k}">${label}</button>`).join('')}</div>`}
    ${body}
  `;
}

function stepPlayers(n) {
  const seated = new Set(n.seats.map(s => s.playerId));
  const players = visiblePlayers();
  const chip = p => `<button class="chip ${seated.has(p.id) ? 'on' : ''}" data-a="toggleSeat" data-id="${esc(n.id)}" data-pid="${esc(p.id)}">${seated.has(p.id) ? '✓ ' : ''}${esc(p.name)}</button>`;
  return `
    <h3>מי משחק הערב? <span class="muted">(${seated.size})</span></h3>
    <div class="chips">${players.filter(p => p.regular).map(chip).join('')}</div>
    ${players.some(p => !p.regular) ? `<div class="muted small-title">מזדמנים</div><div class="chips">${players.filter(p => !p.regular).map(chip).join('')}</div>` : ''}
    <form class="inline-add" data-f="newPlayerSeat" data-id="${esc(n.id)}">
      <input name="name" placeholder="שחקן חדש לרשימה" autocomplete="off">
      <button class="btn ghost">הוסף</button>
    </form>
    <button class="btn primary big" data-a="step" data-id="${esc(n.id)}" data-step="game" ${seated.size < 2 ? 'disabled' : ''}>התחל משחק ←</button>
  `;
}

// ---------------------------------------------------------------- dealing timer (this phone only)
const TIMER_KEY = 'poker.timer.v1';
let timer = (() => { try { return JSON.parse(localStorage.getItem(TIMER_KEY)) || T.timerNew(); } catch { return T.timerNew(); } })();
let wakeLock = null, audio = null, rang = T.timerDone(timer, Date.now()) && timer.endAt != null;

function saveTimer(t) {
  timer = t;
  try { localStorage.setItem(TIMER_KEY, JSON.stringify(t)); } catch { /* private mode */ }
  rang = false;
  keepAwake(T.timerRunning(t, Date.now()));
  holdPage();
  tickTimer();
}

/** Keep the screen on while the timer runs, so the phone does not lock before it rings. */
async function keepAwake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* not allowed – the timer still works */ }
}

/**
 * Ring with the screen locked too (per phone, off by default). A phone freezes a hidden page after a few
 * minutes, but not one that is playing sound, so while the timer runs we loop a hum too low and
 * quiet to hear. It has to be a real sound: complete silence does not count as playing.
 * Off by default because it takes over the phone's media playback, which can pause its music.
 */
const LOCKED_KEY = 'poker.timer.locked.v1';
let ringLocked = (() => { try { return localStorage.getItem(LOCKED_KEY) === '1'; } catch { return false; } })();
let hum = null;
function humUrl() {
  const rate = 8000, n = rate * 10, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(200 * Math.sin(2 * Math.PI * 30 * i / rate)), true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
function holdPage() {
  const on = ringLocked && (T.timerRunning(timer, Date.now()) || !!ringing);
  if (!on) { hum?.pause(); return; }
  if (!hum) { hum = new Audio(humUrl()); hum.loop = true; }
  if (!hum.paused) return;
  hum.play().catch(() => { /* needs a tap first; the next one tries again */ });
  try { navigator.mediaSession.metadata = new MediaMetadata({ title: 'טיימר חלוקה' }); } catch { }
}

/**
 * The alarm: a burst of four two-tone beeps with a vibration every 1.7 seconds for 20 seconds,
 * until any tap on the screen stops it. After the first burst a recorded voice says the dealing
 * round is over (the beeps pause while it speaks). Each burst is started on its own (and the sound
 * woken up again), so a phone that pauses the audio for a moment does not cut the alarm short.
 */
const RING_MS = 20000, RING_ROUND_MS = 1700, VOICE_AT_MS = 1100;
const VOICE_URL = 'sounds/dealer.mp3', VOICE_TEXT = 'סיבוב חלוקה נגמר, נא להעביר דילר';
let ringing = null, ringOut = null, voiceTimer = null, voiceOut = null, voiceBuf = null, voiceLoading = false, quietUntil = 0;
function getAudio() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state !== 'running') audio.resume();
    loadVoice();
  } catch { }
  return audio;
}
/** Fetch and decode the announcement once, so it plays at once when the timer ends. */
async function loadVoice() {
  if (voiceBuf || voiceLoading || !audio) return;
  voiceLoading = true;
  try {
    const data = await (await fetch(VOICE_URL)).arrayBuffer();
    voiceBuf = await new Promise((ok, no) => audio.decodeAudioData(data, ok, no));
  } catch { /* falls back to the phone's own speech */ }
  voiceLoading = false;
}
function announce() {
  voiceTimer = null;
  const a = getAudio();
  if (a && voiceBuf && a.state === 'running') {
    quietUntil = Date.now() + voiceBuf.duration * 1000 + 300;
    voiceOut = a.createGain();
    voiceOut.gain.value = 1;
    voiceOut.connect(a.destination);
    const src = a.createBufferSource();
    src.buffer = voiceBuf; src.connect(voiceOut); src.start();
    return;
  }
  try { // no recording: the phone's own Hebrew voice, if it has one
    const u = new SpeechSynthesisUtterance(VOICE_TEXT);
    u.lang = 'he-IL';
    speechSynthesis.cancel(); speechSynthesis.speak(u);
    quietUntil = Date.now() + 4500;
  } catch { }
}
function beepRound() {
  try { navigator.vibrate?.([150, 100, 150, 100, 150, 100, 150]); } catch { }
  const a = getAudio();
  if (!a || !ringOut) return;
  const t0 = a.currentTime + 0.03;
  for (let i = 0; i < 4; i++) {
    const s = t0 + i * 0.25;
    const o = a.createOscillator(), g = a.createGain();
    o.type = 'triangle';
    o.frequency.value = i % 2 ? 1320 : 990;
    o.connect(g); g.connect(ringOut);
    g.gain.setValueAtTime(0.0001, s);
    g.gain.exponentialRampToValueAtTime(0.9, s + 0.01);
    g.gain.setValueAtTime(0.9, s + 0.17);
    g.gain.exponentialRampToValueAtTime(0.0001, s + 0.2);
    o.start(s); o.stop(s + 0.21);
  }
}
function ring() {
  stopRing();
  const a = getAudio();
  if (a) {
    // Medium volume: triangle waves (between the soft sine and a harsh square wave).
    const comp = a.createDynamicsCompressor();
    comp.threshold.value = -10; comp.ratio.value = 4;
    ringOut = a.createGain();
    ringOut.gain.value = 0.7;
    ringOut.connect(comp); comp.connect(a.destination);
  }
  const until = Date.now() + RING_MS;
  quietUntil = 0;
  beepRound();
  voiceTimer = setTimeout(announce, VOICE_AT_MS);
  ringing = setInterval(() => {
    if (Date.now() >= until) stopRing();
    else if (Date.now() >= quietUntil) beepRound();
  }, RING_ROUND_MS);
}
function stopRing() {
  if (!ringing && !ringOut) return;
  clearInterval(ringing); ringing = null;
  clearTimeout(voiceTimer); voiceTimer = null;
  try { voiceOut?.disconnect(); } catch { }
  voiceOut = null;
  try { speechSynthesis.cancel(); } catch { }
  try { navigator.vibrate?.(0); } catch { }
  try { ringOut?.disconnect(); } catch { }
  ringOut = null;
  holdPage();
}
// Any tap silences a ringing alarm, and wakes the sound up so the alarm can be heard
// even when the timer was started before the page was reloaded (on touch screens a page may
// start sound only from the click, not from the finger going down).
document.addEventListener('pointerdown', stopRing, true);
document.addEventListener('click', () => { getAudio(); holdPage(); }, true);

function timerCard() {
  const now = Date.now(), left = T.timerLeft(timer, now);
  const running = T.timerRunning(timer, now), done = timer.endAt != null && left === 0;
  const fresh = !running && left === timer.total;
  return `
    <div class="timer ${running ? 'running' : ''} ${done ? 'done' : ''}" id="timer">
      <div class="timer-face">
        <span class="muted">טיימר חלוקה</span>
        <div class="timer-set">
          <button data-a="timerAdd" data-m="-1" aria-label="דקה פחות" ${left <= 0 || (fresh && timer.total <= 60000) ? 'disabled' : ''}>−</button>
          <b id="timerText" class="num">${T.clock(left)}</b>
          <button data-a="timerAdd" data-m="1" aria-label="דקה יותר">+</button>
        </div>
      </div>
      <div class="timer-btns">
        ${running ? `<button class="btn" data-a="timerPause">עצור</button>`
          : `<button class="btn primary" data-a="timerStart">${fresh || done ? 'התחל' : 'המשך'}</button>`}
        <button class="btn ghost" data-a="timerReset" ${fresh ? 'disabled' : ''}>איפוס</button>
      </div>
    </div>`;
}

/** Update the clock in place every quarter second; ring once when it reaches 0. */
function tickTimer() {
  const el = $('#timer');
  const now = Date.now(), left = T.timerLeft(timer, now);
  const done = timer.endAt != null && left === 0;
  if (done && !rang) {
    rang = true;
    ring();
    toast('⏰ הזמן נגמר');
    keepAwake(false);
    if (el) el.outerHTML = timerCard();
    return;
  }
  if (!el) return;
  $('#timerText').textContent = T.clock(left);
  if (el.classList.contains('running') !== T.timerRunning(timer, now) || el.classList.contains('done') !== done) el.outerHTML = timerCard();
}
setInterval(tickTimer, 250);
keepAwake(T.timerRunning(timer, Date.now()));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { keepAwake(T.timerRunning(timer, Date.now())); tickTimer(); }
});

function stepGame(n) {
  const box = L.cashbox(n);
  const active = n.seats.filter(s => !s.left), left = n.seats.filter(s => s.left);
  return `
    ${timerCard()}
    <label class="check timer-locked"><input type="checkbox" data-c="ringLocked" ${ringLocked ? 'checked' : ''}> לצלצל גם כשהמסך נעול <span class="muted tiny">(עלול לעצור מוזיקה בטלפון הזה)</span></label>
    <div class="pot"><span>בקופה</span><b>${L.plain(box.inUnits)}</b><span>כניסות · ${L.plain(box.inMoney)} ₪</span></div>
    <div class="card list">
      ${active.map(s => `
        <div class="row seat">
          <span class="name">${nm(s.playerId)}</span>
          <div class="stepper">
            <button data-a="buyIn" data-id="${esc(n.id)}" data-pid="${esc(s.playerId)}" data-d="-1" aria-label="הורד כניסה">−</button>
            <b>${L.plain(s.buyIns)}</b>
            <button data-a="buyIn" data-id="${esc(n.id)}" data-pid="${esc(s.playerId)}" data-d="1" aria-label="הוסף כניסה">+</button>
          </div>
          <span class="muted amt">${L.plain(s.buyIns * n.buyIn)} ₪</span>
        </div>`).join('') || '<div class="empty">אין שחקנים פעילים</div>'}
      ${left.map(s => `
        <div class="row seat gone">
          <span class="name">${nm(s.playerId)}</span>
          <span class="muted">יצא עם ${L.plain(s.final ?? 0)} (קנה ${L.plain(s.buyIns)})</span>
          <span class="amt">${signed(L.pokerResult(n, s.playerId), { blankZero: false })}</span>
          <button class="btn small ghost" data-a="leaveDialog" data-id="${esc(n.id)}" data-pid="${esc(s.playerId)}">ערוך</button>
        </div>`).join('')}
    </div>
    <div class="actions">
      <button class="btn ghost" data-a="addSeatDialog" data-id="${esc(n.id)}">+ הוסף שחקן</button>
      <button class="btn ghost" data-a="leaveDialog" data-id="${esc(n.id)}" ${active.length ? '' : 'disabled'}>יציאת שחקן</button>
    </div>
    <button class="btn primary big" data-a="step" data-id="${esc(n.id)}" data-step="end">סיום משחק ←</button>
  `;
}

function cashboxCard(n) {
  const box = L.cashbox(n);
  const state = box.balanced ? `<b class="ok-text">✓ הקופה מאוזנת</b>`
    : box.diff < 0 ? `<b class="neg">חסרות ${L.plain(-box.diff)} כניסות (${L.plain(-box.diff * n.buyIn)} ₪)</b>`
      : `<b class="neg">יש ${L.plain(box.diff)} כניסות יותר מדי (${L.plain(box.diff * n.buyIn)} ₪)</b>`;
  return `<div class="card cashbox ${box.balanced ? 'good' : 'bad'}">
    <div><span class="muted">נכנסו</span> <b>${L.plain(box.inUnits)}</b> <span class="muted">כניסות (${L.plain(box.inMoney)} ₪)</span></div>
    <div><span class="muted">חולקו</span> <b>${L.plain(box.outUnits)}</b> <span class="muted">כניסות</span></div>
    <div>${state}</div>
  </div>`;
}

function stepEnd(n) {
  const box = L.cashbox(n);
  return `
    <p class="hint">כמה כניסות יש לכל שחקן ביד בסוף? (כניסה = ${L.plain(n.buyIn)} ₪)</p>
    <div class="card list">
      ${n.seats.map(s => `
        <div class="row seat end">
          <span class="name">${nm(s.playerId)}${s.left ? ' <span class="tag">יצא</span>' : ''}<div class="muted tiny">קנה ${L.plain(s.buyIns)}</div></span>
          <div class="stepper">
            <button data-a="final" data-id="${esc(n.id)}" data-pid="${esc(s.playerId)}" data-d="-1" aria-label="פחות">−</button>
            <input type="number" inputmode="decimal" min="0" step="any" data-c="final" data-key="final-${esc(s.playerId)}"
              data-id="${esc(n.id)}" data-pid="${esc(s.playerId)}" value="${s.final ?? ''}" placeholder="0">
            <button data-a="final" data-id="${esc(n.id)}" data-pid="${esc(s.playerId)}" data-d="1" aria-label="יותר">+</button>
          </div>
          <span class="amt">${s.final === null ? '<span class="zero">?</span>' : signed(L.pokerResult(n, s.playerId), { blankZero: false })}</span>
        </div>`).join('')}
    </div>
    ${cashboxCard(n)}
    <button class="btn primary big" data-a="step" data-id="${esc(n.id)}" data-step="ganya" ${box.balanced ? '' : 'disabled'}>המשך לגניה ←</button>
    ${box.balanced ? '' : '<p class="hint center">אפשר להמשיך כשהקופה מאוזנת.</p>'}
  `;
}

function stepGanya(n) {
  const payers = L.ganyaPayers(n);
  const hostSeated = !!L.seatOf(n, n.hostId);
  return `
    <div class="card">
      <div class="row"><span>גניה לשחקן</span>
        <span class="money-in"><input type="number" inputmode="decimal" min="0" data-c="ganyaAmount" data-key="ganyaAmount" data-id="${esc(n.id)}" value="${L.plain(n.ganya)}"> ₪</span></div>
      <div class="muted">המארח <b>${nm(n.hostId)}</b> מקבל <b class="pos">${L.plain(n.ganya * payers.length)} ₪</b> מ-${payers.length} שחקנים${hostSeated ? '' : ' (הוא לא שיחק)'}</div>
    </div>
    <div class="card list">
      ${n.seats.filter(s => s.playerId !== n.hostId).map(s => {
        const pays = payers.includes(s.playerId);
        return `<label class="row check-row">
          <input type="checkbox" data-c="ganyaPay" data-id="${esc(n.id)}" data-pid="${esc(s.playerId)}" ${pays ? 'checked' : ''}>
          <span class="name">${nm(s.playerId)}</span>
          <span class="amt">${pays ? signed(-n.ganya) : '<span class="muted">לא משלם</span>'}</span>
        </label>`;
      }).join('')}
      <div class="row"><span class="name">${nm(n.hostId)} <span class="tag">מארח</span></span><span class="amt">${signed(n.ganya * payers.length)}</span></div>
    </div>
    <button class="btn primary big" data-a="step" data-id="${esc(n.id)}" data-step="expenses">המשך לחשבונות ←</button>
  `;
}

function expenseSummary(e) {
  return Object.entries(e.amounts).filter(([, v]) => L.num(v) !== 0)
    .sort((a, b) => b[1] - a[1])
    .map(([pid, v]) => `${nm(pid)} ${v > 0 ? 'זכאי' : 'חייב'} ${L.plain(v)}`).join(' · ');
}

function stepExpenses(n) {
  return `
    <p class="hint">טבק, גחלים, פיצות, עוגה, לוטו… כל מה שצריך להתחשבן עליו הערב. מי ששילם – זכאי, מי שצריך להחזיר לו – חייב.</p>
    ${n.expenses.map(e => {
      const total = L.expenseSum(e);
      return `<div class="card expense">
        <div class="top"><b>${esc(e.label)}</b>
          ${total === 0 ? '<span class="tag ok">✓ מאוזן</span>' : `<span class="tag warn">לא מאוזן (${L.money(total)})</span>`}</div>
        <div class="muted">${expenseSummary(e) || 'ריק'}</div>
        <div class="actions small">
          <button class="btn small ghost" data-a="expenseDialog" data-id="${esc(n.id)}" data-eid="${esc(e.id)}">ערוך</button>
          <button class="btn small danger" data-a="deleteExpense" data-id="${esc(n.id)}" data-eid="${esc(e.id)}">מחק</button>
        </div>
      </div>`;
    }).join('')}
    <button class="btn ghost big" data-a="expenseDialog" data-id="${esc(n.id)}">+ חשבון חדש</button>
    <button class="btn primary big" data-a="step" data-id="${esc(n.id)}" data-step="summary">לסיכום ←</button>
  `;
}

function stepSummary(n) {
  const s = S();
  const closed = n.status === 'closed';
  const t = L.nightTable(n, me());
  const box = L.cashbox(n);
  const msg = n.message ?? L.nightMessage(s, n);
  const paidRows = t.rows.filter(r => r.pid !== me() && r.total !== 0).map(r => {
    const rem = L.nightRemaining(s, n, r.pid);
    const what = r.total < 0 ? `<span class="neg">חייב ${L.plain(r.total)}</span>` : `<span class="pos">מגיע לו ${L.plain(r.total)}</span>`;
    const state = rem === 0 ? '<span class="ok-text">✓ הועבר</span>'
      : `${rem !== r.total ? `<span class="tiny muted">נשאר ${L.plain(rem)}</span>` : ''}
         <button class="btn small ${rem < 0 ? 'primary' : 'ghost'}" data-a="settleNight" data-id="${esc(n.id)}" data-pid="${esc(r.pid)}">${rem < 0 ? 'העביר' : 'העברתי'}</button>`;
    return `<div class="row"><span class="name">${nm(r.pid)}</span><span class="amt">${what}</span><span class="paid-state">${state}</span></div>`;
  });
  return `
    ${box.balanced ? '' : `<div class="banner warn">⚠ הקופה לא מאוזנת (${L.plain(box.outUnits)} חולקו מתוך ${L.plain(box.inUnits)}). <a href="#" data-a="step" data-id="${esc(n.id)}" data-step="end">לתיקון</a></div>`}
    ${t.balanced ? '' : `<div class="banner warn">⚠ הטבלה לא מתאפסת – הפרש של ${L.plain(t.totals.total)} ₪. כנראה חשבון לא מאוזן.</div>`}
    <div class="table-wrap"><table class="sheet">
      <thead><tr><th>שחקן</th><th>פוקר</th><th>גניה</th>${n.expenses.map(e => `<th>${esc(e.label)}</th>`).join('')}<th>סה"כ</th></tr></thead>
      <tbody>${t.rows.map(r => `<tr class="${r.pid === me() ? 'me' : ''}">
        <th>${nm(r.pid)}</th><td>${signed(r.poker)}</td><td>${signed(r.ganya)}</td>${r.exp.map(v => `<td>${signed(v)}</td>`).join('')}
        <td class="total">${signed(r.total, { blankZero: false })}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>בדיקה</th><td>${signed(t.totals.poker, { blankZero: false })}</td><td>${signed(t.totals.ganya, { blankZero: false })}</td>
        ${t.totals.exp.map(v => `<td>${signed(v, { blankZero: false })}</td>`).join('')}<td class="total">${signed(t.totals.total, { blankZero: false })}</td></tr></tfoot>
    </table></div>
    <p class="hint">חיובי = מגיע לו ממני, שלילי = מעביר אליי. שורת הבדיקה צריכה להיות 0.</p>
    ${closed ? `<h3>מי כבר העביר</h3>
      <div class="card list">${paidRows.join('') || '<div class="empty">אין העברות בערב הזה</div>'}</div>
      <p class="hint">העברה של כמה ערבים ביחד, או סכום חלקי – במסך החובות.</p>` : ''}

    <h3>הודעה לקבוצה</h3>
    <div class="card">
      <label class="check"><input type="checkbox" data-c="includePrevious" data-id="${esc(n.id)}" ${n.includePrevious ? 'checked' : ''}> כולל חובות קודמים שעוד לא הועברו</label>
      <textarea data-c="message" data-key="message" data-id="${esc(n.id)}" rows="${Math.min(16, msg.split('\n').length + 1)}">${esc(msg)}</textarea>
      <div class="actions">
        <button class="btn wa" data-a="sendNight" data-id="${esc(n.id)}">שלח בוואטסאפ</button>
        <button class="btn ghost" data-a="copyMsg">העתק</button>
        ${n.message !== null ? `<button class="btn ghost" data-a="resetMsg" data-id="${esc(n.id)}">צור מחדש</button>` : ''}
      </div>
    </div>
    ${closed
      ? `<button class="btn ghost big" data-a="reopenNight" data-id="${esc(n.id)}">פתח את הערב לעריכה</button>`
      : `<button class="btn primary big" data-a="closeNight" data-id="${esc(n.id)}">סגור את הערב ✓</button>
         <p class="hint center">סגירה מכניסה את הסכומים לחובות, ושם מסמנים מי כבר העביר.</p>`}
  `;
}

// ---------------------------------------------------------------- debts
function viewDebts() {
  const s = S();
  const bal = L.balances(s);
  const ids = Object.keys(bal).filter(id => bal[id] !== 0).sort((a, b) => bal[a] - bal[b]);
  const owe = L.sum(ids.filter(id => bal[id] < 0).map(id => -bal[id]));
  const owed = L.sum(ids.filter(id => bal[id] > 0).map(id => bal[id]));
  return `
    <h2>חובות</h2>
    <div class="card debts-mini">
      <div><div class="muted">חייבים לי</div><b class="neg">${L.plain(owe)} ₪</b></div>
      <div><div class="muted">אני חייב</div><b class="pos">${L.plain(owed)} ₪</b></div>
    </div>
    ${ids.length ? `<div class="card list">${ids.map(id => `
      <div class="row debt">
        <a class="name" href="#/debts/${esc(id)}">${nm(id)} <span class="chev">‹</span></a>
        <span class="amt">${bal[id] < 0 ? `<span class="neg">חייב ${L.plain(bal[id])}</span>` : `<span class="pos">מגיע לו ${L.plain(bal[id])}</span>`}</span>
        <button class="btn small ${bal[id] < 0 ? 'primary' : 'ghost'}" data-a="paymentDialog" data-pid="${esc(id)}">${bal[id] < 0 ? 'העביר' : 'העברתי'}</button>
      </div>`).join('')}</div>
      <button class="btn wa big" data-a="reminderDialog">שלח תזכורת בוואטסאפ</button>`
      : '<div class="empty">אין חובות פתוחים 🎉</div>'}
    <h3>כל השחקנים</h3>
    <div class="chips">${visiblePlayers().filter(p => p.id !== me()).map(p => `<a class="chip" href="#/debts/${esc(p.id)}">${esc(p.name)}</a>`).join('')}</div>
  `;
}

function viewStatement(pid) {
  const s = S();
  if (!s.players[pid]) return viewMissing();
  const bal = L.balances(s)[pid] || 0;
  const lines = L.statement(s, pid).reverse();
  return `
    <a class="back" href="#/debts">› חובות</a>
    <h2>${nm(pid)}</h2>
    <div class="card big-balance">${bal === 0 ? '<b class="ok-text">✓ אין חוב פתוח</b>'
      : bal < 0 ? `<span class="muted">חייב לי</span> <b class="neg">${L.plain(bal)} ₪</b>` : `<span class="muted">מגיע לו ממני</span> <b class="pos">${L.plain(bal)} ₪</b>`}</div>
    <div class="actions">
      <button class="btn primary" data-a="paymentDialog" data-pid="${esc(pid)}">רשום העברה</button>
      <button class="btn ghost" data-a="adjustDialog" data-pid="${esc(pid)}">תיקון ידני</button>
    </div>
    <h3>תנועות</h3>
    ${lines.length ? `<div class="card list">${lines.map(l => l.type === 'night' ? `
      <a class="row" href="#/night/${esc(l.night.id)}">
        <span class="name">ערב ${esc(L.dayLabel(l.date))}<div class="tiny muted">${l.remaining === 0 ? '✓ נסגר' : `פתוח: ${L.plain(l.remaining)}`}</div></span>
        <span class="amt">${signed(l.amount)}</span>
      </a>` : `
      <div class="row">
        <span class="name">${l.type === 'adjust' ? 'תיקון' : l.amount > 0 ? 'העביר לי' : 'העברתי לו'} · ${esc(l.date.split('-').slice(1).reverse().map(Number).join('/'))}
          ${l.note ? `<div class="tiny muted">${esc(l.note)}</div>` : ''}</span>
        <span class="amt">${signed(l.amount)}</span>
        <button class="btn tiny-btn danger" data-a="deletePayment" data-ids="${esc(l.ids.join(','))}" aria-label="מחק">✕</button>
      </div>`).join('')}</div>` : '<div class="empty">אין תנועות עדיין.</div>'}
  `;
}

// ---------------------------------------------------------------- settings
function viewSettings() {
  const s = S();
  const all = Object.values(s.players).sort(L.byOrder);
  const used = new Set();
  for (const n of Object.values(s.nights)) L.ledgerIds(n, me()).forEach(id => used.add(id));
  for (const p of Object.values(s.payments)) used.add(p.playerId);
  const opt = (sel) => visiblePlayers().map(p => `<option value="${esc(p.id)}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  return `
    <h2>שחקנים</h2>
    <p class="hint">★ = קבוע (מסומן מראש בערב חדש). לחיצה על שם משנה אותו.</p>
    <div class="card list">${all.filter(p => !p.archived).map(p => `
      <div class="row">
        <button class="star ${p.regular ? 'on' : ''}" data-a="toggleRegular" data-pid="${esc(p.id)}" aria-label="קבוע">★</button>
        <button class="name linkish" data-a="renamePlayer" data-pid="${esc(p.id)}">${esc(p.name)}${p.id === me() ? ' <span class="tag">אני</span>' : ''}</button>
        ${p.id === me() ? '' : used.has(p.id)
          ? `<button class="btn tiny-btn ghost" data-a="archivePlayer" data-pid="${esc(p.id)}">הסתר</button>`
          : `<button class="btn tiny-btn danger" data-a="deletePlayer" data-pid="${esc(p.id)}">מחק</button>`}
      </div>`).join('')}</div>
    <form class="inline-add" data-f="newPlayer">
      <input name="name" placeholder="שם שחקן חדש" autocomplete="off">
      <label class="check"><input type="checkbox" name="regular"> קבוע</label>
      <button class="btn ghost">הוסף</button>
    </form>
    ${all.some(p => p.archived) ? `<details class="card"><summary>שחקנים מוסתרים (${all.filter(p => p.archived).length})</summary>
      ${all.filter(p => p.archived).map(p => `<div class="row"><span class="name">${esc(p.name)}</span><button class="btn tiny-btn ghost" data-a="unarchivePlayer" data-pid="${esc(p.id)}">החזר</button></div>`).join('')}
    </details>` : ''}

    <h2>כללי</h2>
    <div class="card">
      <label class="f">אני (הקופה – כולם מעבירים אליי)</label>
      <select data-c="setting" data-k="meId">${opt(s.settings.meId)}</select>
      <label class="f">מארח קבוע לערב חדש</label>
      <select data-c="setting" data-k="defaultHostId">${opt(s.settings.defaultHostId)}</select>
      <div class="two">
        <div><label class="f">ערך כניסה (₪)</label><input type="number" inputmode="decimal" data-c="setting" data-k="buyIn" value="${L.plain(s.settings.buyIn)}"></div>
        <div><label class="f">גניה (₪)</label><input type="number" inputmode="decimal" data-c="setting" data-k="ganya" value="${L.plain(s.settings.ganya)}"></div>
      </div>
      <p class="hint">שינוי ערך הכניסה או הגניה חל מהערב הבא; ערבים קיימים שומרים את הערכים שלהם.</p>
    </div>

    <h2>שמירה</h2>
    <div class="card">
      ${LOCAL ? '<p>מצב בדיקה: הנתונים נשמרים רק בדפדפן הזה.</p>'
        : '<p class="hint">הנתונים נשמרים ב-Supabase (פרויקט Personal), ועותק נשאר בטלפון לעבודה בלי אינטרנט. אין כניסה עם סיסמה: כל מי שיש לו את כתובת האתר יכול לראות ולשנות. כל שינוי נשמר גם בהיסטוריה, אז אפשר לשחזר.</p>'}
    </div>
  `;
}

// ---------------------------------------------------------------- dialogs
function openDialog(d) {
  ui.dialog = d;
  renderDialog();
  const dlg = $('#dlg');
  if (!dlg.open) dlg.showModal();
}
function closeDialog() {
  ui.dialog = null;
  const dlg = $('#dlg');
  if (dlg.open) dlg.close();
}

function renderDialog() {
  const d = ui.dialog;
  if (!d) return;
  const html = ({ addSeat: dlgAddSeat, leave: dlgLeave, expense: dlgExpense, payment: dlgPayment, adjust: dlgAdjust, reminder: dlgReminder, nightMenu: dlgNightMenu })[d.type](d);
  $('#dlg').innerHTML = `<div class="dlg">${html}</div>`;
}

function dlgAddSeat(d) {
  const n = S().nights[d.nightId];
  const seated = new Set(n.seats.map(s => s.playerId));
  const free = visiblePlayers().filter(p => !seated.has(p.id));
  return `
    <h3>הוספת שחקן למשחק</h3>
    <p class="muted">מתחיל עם כניסה אחת.</p>
    <div class="grid-btns">${free.map(p => `<button class="btn ghost" data-a="addSeat" data-id="${esc(n.id)}" data-pid="${esc(p.id)}">${esc(p.name)}</button>`).join('') || '<span class="muted">כל השחקנים כבר משחקים</span>'}</div>
    <form class="inline-add" data-f="newPlayerSeat" data-id="${esc(n.id)}" data-close="1">
      <input name="name" placeholder="שחקן חדש לרשימה" autocomplete="off">
      <button class="btn ghost">הוסף</button>
    </form>
    <div class="dlg-foot"><button class="btn ghost" data-a="closeDialog">סגור</button></div>`;
}

function dlgLeave(d) {
  const n = S().nights[d.nightId];
  if (!d.pid) {
    const active = n.seats.filter(s => !s.left);
    return `
      <h3>מי יוצא?</h3>
      <div class="grid-btns">${active.map(s => `<button class="btn ghost" data-a="leavePick" data-pid="${esc(s.playerId)}">${nm(s.playerId)}</button>`).join('')}</div>
      <div class="dlg-foot"><button class="btn ghost" data-a="closeDialog">ביטול</button></div>`;
  }
  const seat = L.seatOf(n, d.pid);
  const result = L.round2((d.value - seat.buyIns) * n.buyIn);
  return `
    <h3>${nm(d.pid)} יוצא</h3>
    <p class="muted">קנה ${L.plain(seat.buyIns)} כניסות. עם כמה כניסות הוא סיים?</p>
    <div class="stepper big-stepper">
      <button data-a="leaveVal" data-d="-1">−</button>
      <b>${L.plain(d.value)}</b>
      <button data-a="leaveVal" data-d="1">+</button>
    </div>
    <p class="center">${result === 0 ? 'יוצא מאוזן' : result > 0 ? `מרוויח <b class="pos">${L.plain(result)} ₪</b>` : `מפסיד <b class="neg">${L.plain(result)} ₪</b>`}</p>
    <div class="dlg-foot">
      <button class="btn primary" data-a="leaveSave">שמור</button>
      ${seat.left ? '<button class="btn ghost" data-a="leaveReturn">חזר למשחק</button>' : ''}
      <button class="btn ghost" data-a="closeDialog">ביטול</button>
    </div>`;
}

function expenseRows(d) {
  return d.rows.map((r, i) => `
    <div class="row exp-row">
      <span class="name">${nm(r.pid)}</span>
      <input type="text" inputmode="decimal" data-i="expAmount" data-row="${i}" value="${esc(r.amount)}" placeholder="0">
      <div class="seg mini">
        <button class="${r.dir === 'owe' ? 'on neg-bg' : ''}" data-a="expDir" data-row="${i}" data-dir="owe">חייב</button>
        <button class="${r.dir === 'get' ? 'on pos-bg' : ''}" data-a="expDir" data-row="${i}" data-dir="get">זכאי</button>
      </div>
    </div>`).join('');
}
function expenseDraftSum(d) {
  return L.sum(d.rows.map(r => (r.dir === 'get' ? 1 : -1) * L.num(r.amount)));
}
function expenseBalanceHtml(d) {
  const total = expenseDraftSum(d);
  if (total === 0) return '<b class="ok-text">✓ מאוזן</b>';
  return `<span class="neg">לא מאוזן: ${total > 0 ? `חסרים ${L.plain(total)} בצד החייבים` : `חסרים ${L.plain(total)} בצד הזכאים`}</span>
    <button class="btn tiny-btn ghost" data-a="expFillMe">השלם על ${nm(me())}</button>`;
}
function dlgExpense(d) {
  const inRows = new Set(d.rows.map(r => r.pid));
  const others = visiblePlayers().filter(p => !inRows.has(p.id));
  return `
    <h3>${d.eid ? 'עריכת חשבון' : 'חשבון חדש'}</h3>
    <input type="text" data-i="expLabel" value="${esc(d.label)}" placeholder="על מה? (טבק, עוגה…)">
    <div class="chips sugg">${['טבק', 'גחלים', 'פיצות', 'עוגה', 'לוטו', 'על האש', 'שולם'].map(x => `<button class="chip" data-a="expLabelPick" data-v="${x}">${x}</button>`).join('')}</div>
    <div class="list exp-list">${expenseRows(d)}</div>
    ${others.length ? `<select data-c="expAddPlayer"><option value="">+ שחקן שלא שיחק הערב…</option>${others.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>` : ''}
    <div class="exp-bal" id="expBal">${expenseBalanceHtml(d)}</div>
    <div class="dlg-foot">
      <button class="btn primary" data-a="expSave">שמור</button>
      <button class="btn ghost" data-a="closeDialog">ביטול</button>
    </div>`;
}

function dlgPayment(d) {
  const p = nm(d.pid);
  return `
    <h3>רישום העברה – ${p}</h3>
    <div class="seg">
      <button class="${d.dir === 'in' ? 'on' : ''}" data-a="payDir" data-dir="in">${p} העביר לי</button>
      <button class="${d.dir === 'out' ? 'on' : ''}" data-a="payDir" data-dir="out">העברתי ל${p}</button>
    </div>
    <label class="f">סכום (₪)</label>
    <input type="text" inputmode="decimal" data-i="payAmount" value="${esc(d.amount)}">
    <label class="f">תאריך</label>
    ${dateField(d.date, 'data-i="payDate"')}
    <label class="f">הערה (לא חובה)</label>
    <input type="text" data-i="payNote" value="${esc(d.note)}" placeholder="למשל: פייבוקס">
    <p class="hint">הסכום נסגר קודם על הערבים הכי ישנים שעוד פתוחים.</p>
    <div class="dlg-foot">
      <button class="btn primary" data-a="paySave">שמור</button>
      <button class="btn ghost" data-a="closeDialog">ביטול</button>
    </div>`;
}

function dlgAdjust(d) {
  const p = nm(d.pid);
  return `
    <h3>תיקון ידני – ${p}</h3>
    <p class="muted">לקיזוזים ולחובות מחוץ לפוקר (למשל "קיזוז 20 על בירות").</p>
    <div class="seg">
      <button class="${d.dir === 'for' ? 'on' : ''}" data-a="adjDir" data-dir="for">לטובת ${p}</button>
      <button class="${d.dir === 'against' ? 'on' : ''}" data-a="adjDir" data-dir="against">לחובת ${p}</button>
    </div>
    <label class="f">סכום (₪)</label>
    <input type="text" inputmode="decimal" data-i="adjAmount" value="${esc(d.amount)}">
    <label class="f">הסבר</label>
    <input type="text" data-i="adjNote" value="${esc(d.note)}" placeholder="חובה – כדי שתזכור למה">
    <div class="dlg-foot">
      <button class="btn primary" data-a="adjSave">שמור</button>
      <button class="btn ghost" data-a="closeDialog">ביטול</button>
    </div>`;
}

function dlgReminder(d) {
  return `
    <h3>תזכורת חובות</h3>
    <textarea data-i="reminderText" rows="12">${esc(d.text)}</textarea>
    <div class="dlg-foot">
      <button class="btn wa" data-a="sendReminder">שלח בוואטסאפ</button>
      <button class="btn ghost" data-a="copyReminder">העתק</button>
      <button class="btn ghost" data-a="closeDialog">סגור</button>
    </div>`;
}

function dlgNightMenu(d) {
  const n = S().nights[d.nightId];
  return `
    <h3>${esc(L.dayLabel(n.date))}</h3>
    <label class="f">תאריך</label>
    ${dateField(n.date, `data-c="nightDate" data-id="${esc(n.id)}"`)}
    <label class="f">מארח</label>
    <select data-c="nightHost" data-id="${esc(n.id)}">${visiblePlayers().map(p => `<option value="${esc(p.id)}" ${p.id === n.hostId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
    <div class="dlg-foot">
      <button class="btn danger" data-a="deleteNight" data-id="${esc(n.id)}">מחק את הערב</button>
      <button class="btn ghost" data-a="closeDialog">סגור</button>
    </div>`;
}

// ---------------------------------------------------------------- actions
const night = id => S().nights[id];

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('הועתק'); }
  catch { toast('לא הצלחתי להעתיק'); }
}
function openWhatsApp(text) {
  window.open(L.whatsappLink(text), '_blank', 'noopener');
}

function addPlayer(state, name, regular = false) {
  const id = 'p' + L.newId();
  const order = Math.max(0, ...Object.values(state.players).map(p => p.order || 0)) + 1;
  state.players[id] = { id, name, regular, order };
  return id;
}

const actions = {
  go: d => go(d.to),
  undo: () => {
    const label = store.undo();
    if (label) toast(`בוטל: ${label}`);
    if (ui.dialog) closeDialog();
  },
  closeDialog: () => closeDialog(),

  timerStart: () => {
    getAudio();
    saveTimer(T.timerStart(timer, Date.now()));
    render();
  },
  timerPause: () => { saveTimer(T.timerPause(timer, Date.now())); render(); },
  timerReset: () => { saveTimer(T.timerReset(timer)); render(); },
  timerAdd: d => {
    saveTimer(T.timerAdd(timer, Number(d.m), Date.now()));
    render();
  },

  createNight: () => {
    const date = $('#newDate').value || L.todayISO();
    const hostId = $('#newHost').value;
    const id = `${date}-${L.newId().slice(0, 4)}`;
    store.act(`ערב חדש ${L.dayLabel(date)}`, s => {
      s.nights[id] = L.createNight({ id, date, hostId, settings: s.settings, players: s.players });
    });
    go(`#/night/${id}`);
  },
  step: d => {
    store.quiet(s => { s.nights[d.id].step = d.step; });
    window.scrollTo(0, 0);
  },
  toggleSeat: d => {
    const n = night(d.id);
    const seated = !!L.seatOf(n, d.pid);
    store.act(seated ? `${nameOf(d.pid)} לא משחק` : `${nameOf(d.pid)} משחק`, s => {
      const nn = s.nights[d.id];
      if (seated) nn.seats = nn.seats.filter(x => x.playerId !== d.pid);
      else nn.seats.push({ playerId: d.pid, buyIns: 1, final: null, left: false });
    });
  },
  buyIn: d => {
    const delta = Number(d.d);
    store.act(`${nameOf(d.pid)}: ${delta > 0 ? 'כניסה נוספת' : 'הורדת כניסה'}`, s => {
      const seat = L.seatOf(s.nights[d.id], d.pid);
      seat.buyIns = Math.max(0, L.round2(seat.buyIns + delta));
    });
  },
  final: d => {
    const delta = Number(d.d);
    store.act(`${nameOf(d.pid)}: ספירה ${delta > 0 ? '+1' : '−1'}`, s => {
      const seat = L.seatOf(s.nights[d.id], d.pid);
      seat.final = Math.max(0, L.round2((seat.final ?? 0) + delta));
    });
  },
  addSeatDialog: d => openDialog({ type: 'addSeat', nightId: d.id, live: true }),
  addSeat: d => {
    store.act(`${nameOf(d.pid)} הצטרף`, s => {
      s.nights[d.id].seats.push({ playerId: d.pid, buyIns: 1, final: null, left: false });
    });
    closeDialog();
  },
  leaveDialog: d => {
    if (d.pid) {
      const seat = L.seatOf(night(d.id), d.pid);
      openDialog({ type: 'leave', nightId: d.id, pid: d.pid, value: seat.final ?? seat.buyIns });
    } else openDialog({ type: 'leave', nightId: d.id, pid: null });
  },
  leavePick: d => {
    const seat = L.seatOf(night(ui.dialog.nightId), d.pid);
    Object.assign(ui.dialog, { pid: d.pid, value: seat.buyIns });
    renderDialog();
  },
  leaveVal: d => { ui.dialog.value = Math.max(0, ui.dialog.value + Number(d.d)); renderDialog(); },
  leaveSave: () => {
    const { nightId, pid, value } = ui.dialog;
    store.act(`${nameOf(pid)} יצא עם ${L.plain(value)}`, s => {
      const seat = L.seatOf(s.nights[nightId], pid);
      seat.left = true;
      seat.final = value;
    });
    closeDialog();
  },
  leaveReturn: () => {
    const { nightId, pid } = ui.dialog;
    store.act(`${nameOf(pid)} חזר למשחק`, s => {
      const seat = L.seatOf(s.nights[nightId], pid);
      seat.left = false;
      seat.final = null;
    });
    closeDialog();
  },

  expenseDialog: d => {
    const n = night(d.id);
    const exp = d.eid ? n.expenses.find(e => e.id === d.eid) : null;
    const ids = L.ledgerIds(n, me());
    if (exp) Object.keys(exp.amounts).forEach(id => { if (!ids.includes(id)) ids.push(id); });
    if (!ids.includes(me())) ids.push(me());
    const rows = ids.map(pid => {
      const v = exp ? L.num(exp.amounts[pid]) : 0;
      return { pid, amount: v ? L.plain(v) : '', dir: v > 0 ? 'get' : 'owe' };
    });
    openDialog({ type: 'expense', nightId: d.id, eid: d.eid || null, label: exp?.label || '', rows });
  },
  expLabelPick: d => { ui.dialog.label = d.v; renderDialog(); },
  expDir: d => { ui.dialog.rows[Number(d.row)].dir = d.dir; renderDialog(); },
  expFillMe: () => {
    const dd = ui.dialog;
    let row = dd.rows.find(r => r.pid === me());
    if (!row) { row = { pid: me(), amount: '', dir: 'owe' }; dd.rows.push(row); }
    const others = L.sum(dd.rows.filter(r => r !== row).map(r => (r.dir === 'get' ? 1 : -1) * L.num(r.amount)));
    row.amount = others === 0 ? '' : L.plain(others);
    row.dir = others > 0 ? 'owe' : 'get';
    renderDialog();
  },
  expSave: () => {
    const dd = ui.dialog;
    const label = dd.label.trim() || 'חשבון';
    const amounts = {};
    for (const r of dd.rows) {
      const v = L.round2((r.dir === 'get' ? 1 : -1) * L.num(r.amount));
      if (v !== 0) amounts[r.pid] = v;
    }
    store.act(`חשבון: ${label}`, s => {
      const n = s.nights[dd.nightId];
      if (dd.eid) {
        const e = n.expenses.find(x => x.id === dd.eid);
        e.label = label;
        e.amounts = amounts;
      } else n.expenses.push({ id: L.newId(), label, amounts });
      for (const pid of Object.keys(amounts)) {
        if (!L.seatOf(n, pid) && pid !== n.hostId && !n.extra.includes(pid)) n.extra.push(pid);
      }
    });
    closeDialog();
  },
  deleteExpense: d => {
    const e = night(d.id).expenses.find(x => x.id === d.eid);
    store.act(`מחיקת חשבון: ${e.label}`, s => {
      const n = s.nights[d.id];
      n.expenses = n.expenses.filter(x => x.id !== d.eid);
    });
  },

  closeNight: d => {
    store.act('סגירת הערב', s => {
      const n = s.nights[d.id];
      n.status = 'closed';
      n.closedAt = new Date().toISOString();
    });
    toast('הערב נסגר ונכנס לחובות. סמן כאן מי כבר העביר.');
    window.scrollTo(0, 0);
  },
  reopenNight: d => {
    store.act('פתיחת הערב לעריכה', s => { s.nights[d.id].status = 'open'; });
  },
  settleNight: d => {
    const n = night(d.id);
    const rem = L.nightRemaining(S(), n, d.pid);
    store.act(`${nameOf(d.pid)}: ${rem < 0 ? 'העביר' : 'העברתי'} ${L.plain(rem)}`, s => {
      const id = L.newId();
      s.payments[id] = { id, playerId: d.pid, amount: L.round2(-rem), date: L.todayISO(), nightId: d.id, note: '', kind: 'payment', groupId: id };
    });
  },
  sendNight: d => {
    const text = document.querySelector('textarea[data-c="message"]').value;
    saveMessage(d.id, text);
    openWhatsApp(text);
  },
  copyMsg: () => copy(document.querySelector('textarea[data-c="message"]').value),
  resetMsg: d => store.act('הודעה מחדש', s => { s.nights[d.id].message = null; }),
  nightMenu: d => openDialog({ type: 'nightMenu', nightId: d.id }),
  deleteNight: d => {
    if (!confirm('למחוק את הערב? (אפשר לבטל עם "בטל")')) return;
    store.act(`מחיקת ערב ${L.dayLabel(night(d.id).date)}`, s => {
      delete s.nights[d.id];
      for (const p of Object.values(s.payments)) if (p.nightId === d.id) delete s.payments[p.id];
    });
    closeDialog();
    go('#/');
  },

  paymentDialog: d => {
    const bal = L.balances(S())[d.pid] || 0;
    openDialog({ type: 'payment', pid: d.pid, dir: bal > 0 ? 'out' : 'in', amount: bal ? L.plain(bal) : '', date: L.todayISO(), note: '' });
  },
  payDir: d => { ui.dialog.dir = d.dir; renderDialog(); },
  paySave: () => {
    const dd = ui.dialog;
    const amount = L.round2(Math.abs(L.num(dd.amount)));
    if (!amount) { toast('צריך סכום'); return; }
    const signedAmount = dd.dir === 'in' ? amount : -amount;
    const groupId = L.newId();
    store.act(`${nameOf(dd.pid)}: ${dd.dir === 'in' ? 'העביר' : 'העברתי'} ${L.plain(amount)}`, s => {
      for (const p of L.allocatePayment(s, dd.pid, signedAmount, { date: dd.date || L.todayISO(), note: dd.note.trim(), groupId })) {
        const id = L.newId();
        s.payments[id] = { id, ...p };
      }
    });
    closeDialog();
    toast('נרשם');
  },
  adjustDialog: d => openDialog({ type: 'adjust', pid: d.pid, dir: 'for', amount: '', note: '' }),
  adjDir: d => { ui.dialog.dir = d.dir; renderDialog(); },
  adjSave: () => {
    const dd = ui.dialog;
    const amount = L.round2(Math.abs(L.num(dd.amount)));
    if (!amount) { toast('צריך סכום'); return; }
    if (!dd.note.trim()) { toast('כתוב הסבר קצר'); return; }
    store.act(`תיקון: ${nameOf(dd.pid)}`, s => {
      const id = L.newId();
      s.payments[id] = { id, playerId: dd.pid, amount: dd.dir === 'for' ? amount : -amount, date: L.todayISO(), nightId: null, note: dd.note.trim(), kind: 'adjust', groupId: id };
    });
    closeDialog();
  },
  deletePayment: d => {
    const ids = d.ids.split(',');
    store.act('מחיקת תנועה', s => { ids.forEach(id => delete s.payments[id]); });
  },
  reminderDialog: () => openDialog({ type: 'reminder', text: L.reminderMessage(S()) }),
  sendReminder: () => openWhatsApp(ui.dialog.text),
  copyReminder: () => copy(ui.dialog.text),

  toggleRegular: d => store.act(`${nameOf(d.pid)}: ${S().players[d.pid].regular ? 'לא קבוע' : 'קבוע'}`, s => { s.players[d.pid].regular = !s.players[d.pid].regular; }),
  renamePlayer: d => {
    const name = prompt('שם השחקן', nameOf(d.pid));
    if (!name || !name.trim() || name.trim() === nameOf(d.pid)) return;
    store.act(`שינוי שם ל${name.trim()}`, s => { s.players[d.pid].name = name.trim(); });
  },
  archivePlayer: d => store.act(`הסתרת ${nameOf(d.pid)}`, s => { s.players[d.pid].archived = true; s.players[d.pid].regular = false; }),
  unarchivePlayer: d => store.act(`החזרת ${nameOf(d.pid)}`, s => { s.players[d.pid].archived = false; }),
  deletePlayer: d => store.act(`מחיקת ${nameOf(d.pid)}`, s => { delete s.players[d.pid]; }),
};

function saveMessage(nightId, text) {
  const n = night(nightId);
  const generated = L.nightMessage(S(), n);
  const value = text === generated ? null : text;
  if (value !== n.message) store.act('עריכת ההודעה', s => { s.nights[nightId].message = value; });
}

// change events (inputs that save on blur / select)
const changes = {
  ringLocked: el => {
    ringLocked = el.checked;
    try { localStorage.setItem(LOCKED_KEY, ringLocked ? '1' : '0'); } catch { /* private mode */ }
    holdPage();
  },
  final: (el, d) => {
    const v = el.value.trim() === '' ? null : Math.max(0, L.round2(L.num(el.value)));
    store.act(`${nameOf(d.pid)}: סיים עם ${v ?? '—'}`, s => { L.seatOf(s.nights[d.id], d.pid).final = v; });
  },
  ganyaAmount: (el, d) => store.act(`גניה ${L.plain(L.num(el.value))}`, s => { s.nights[d.id].ganya = Math.max(0, L.round2(L.num(el.value))); }),
  ganyaPay: (el, d) => store.act(`${nameOf(d.pid)} ${el.checked ? 'משלם' : 'לא משלם'} גניה`, s => {
    const n = s.nights[d.id];
    n.ganyaSkip = el.checked ? n.ganyaSkip.filter(x => x !== d.pid) : [...n.ganyaSkip, d.pid];
  }),
  includePrevious: (el, d) => store.act(el.checked ? 'הודעה כולל חובות קודמים' : 'הודעה בלי חובות קודמים', s => { s.nights[d.id].includePrevious = el.checked; }),
  message: (el, d) => saveMessage(d.id, el.value),
  nightDate: (el, d) => { if (el.value) store.act(`תאריך ${L.dayLabel(el.value)}`, s => { s.nights[d.id].date = el.value; }); renderDialog(); },
  nightHost: (el, d) => { store.act(`מארח: ${nameOf(el.value)}`, s => { s.nights[d.id].hostId = el.value; }); },
  setting: (el, d) => {
    const k = d.k;
    const v = (k === 'buyIn' || k === 'ganya') ? Math.max(0, L.round2(L.num(el.value))) : el.value;
    store.act(`הגדרה: ${({ meId: 'אני', defaultHostId: 'מארח קבוע', buyIn: 'ערך כניסה', ganya: 'גניה' })[k]}`, s => { s.settings[k] = v; });
  },
  expAddPlayer: el => {
    if (!el.value) return;
    ui.dialog.rows.push({ pid: el.value, amount: '', dir: 'owe' });
    renderDialog();
  },
};

// live input events inside dialogs (no re-render while typing)
const inputs = {
  expAmount: (el, d) => { ui.dialog.rows[Number(d.row)].amount = el.value; $('#expBal').innerHTML = expenseBalanceHtml(ui.dialog); },
  expLabel: el => { ui.dialog.label = el.value; },
  payAmount: el => { ui.dialog.amount = el.value; },
  payDate: el => { ui.dialog.date = el.value; },
  payNote: el => { ui.dialog.note = el.value; },
  adjAmount: el => { ui.dialog.amount = el.value; },
  adjNote: el => { ui.dialog.note = el.value; },
  reminderText: el => { ui.dialog.text = el.value; },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]');
  if (!el || el.disabled) return;
  if (el.tagName === 'A' || el.closest('form')) e.preventDefault();
  actions[el.dataset.a]?.(el.dataset, el, e);
});
document.addEventListener('change', e => {
  const el = e.target.closest('[data-c]');
  if (el) changes[el.dataset.c]?.(el, el.dataset);
});
document.addEventListener('input', e => {
  const el = e.target.closest('[data-i]');
  if (el) inputs[el.dataset.i]?.(el, el.dataset);
});
document.addEventListener('submit', e => {
  const f = e.target.closest('form[data-f]');
  if (!f) return;
  e.preventDefault();
  const name = f.elements.name.value.trim();
  if (!name) return;
  if (Object.values(S().players).some(p => p.name === name && !p.archived)) { toast('כבר יש שחקן בשם הזה'); return; }
  if (f.dataset.f === 'newPlayer') {
    store.act(`שחקן חדש: ${name}`, s => { addPlayer(s, name, f.elements.regular.checked); });
  } else if (f.dataset.f === 'newPlayerSeat') {
    store.act(`${name} הצטרף`, s => {
      const id = addPlayer(s, name, false);
      s.nights[f.dataset.id].seats.push({ playerId: id, buyIns: 1, final: null, left: false });
    });
    if (f.dataset.close) closeDialog();
  }
  f.reset();
});
$('#dlg').addEventListener('click', e => { if (e.target.id === 'dlg') closeDialog(); });
// Date fields: open the native picker on any tap, and keep the Hebrew label in step with the value
document.addEventListener('click', e => {
  if (e.target.matches?.('.date-native')) { try { e.target.showPicker(); } catch { /* older browsers open it themselves */ } }
});
document.addEventListener('input', e => {
  if (e.target.matches?.('.date-native') && e.target.value) e.target.previousElementSibling.textContent = L.fullDate(e.target.value);
});
$('#dlg').addEventListener('close', () => { ui.dialog = null; });
window.addEventListener('hashchange', () => { closeDialog(); render(); window.scrollTo(0, 0); });
window.addEventListener('online', () => store?.flush());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') store?.flush();
  else refreshNow();
});

// Pick up what another phone changed: on coming back to the app, every 15 seconds while it is open,
// and on a tap on the save status. Not while a dialog is open or a field is being typed in.
async function refreshNow({ manual = false } = {}) {
  if (!store?.refresh || LOCAL) return;
  const busy = ui.dialog || document.activeElement?.matches?.('input, select, textarea');
  if (busy && !manual) return;
  try {
    const changed = await store.refresh();
    if (manual) toast(changed ? 'עודכן' : 'הכל מעודכן');
  } catch (e) {
    console.warn('refresh failed', e);
    setStatus('offline');
    if (manual) toast('אין חיבור לשרת');
  }
}
setInterval(() => { if (document.visibilityState === 'visible') refreshNow(); }, 15000);
$('#sync').addEventListener('click', () => refreshNow({ manual: true }));

// ---------------------------------------------------------------- start
function showGate(html) {
  $('#app').hidden = true;
  const g = $('#gate');
  g.hidden = false;
  g.innerHTML = html;
}

const DEFAULTS = { settings: L.DEFAULT_SETTINGS, players: L.DEFAULT_PLAYERS };

async function rpc(fn, body = {}) {
  const r = await fetch(`${supabaseConfig.url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: supabaseConfig.key, Authorization: `Bearer ${supabaseConfig.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${await r.text()}`);
  return r.json();
}

async function boot() {
  if (LOCAL) {
    document.body.classList.add('local');
    store = createStore({ backend: null, defaults: DEFAULTS, ns: 'poker-local', onChange: render, onStatus: setStatus });
    await store.load();
    render();
    return;
  }
  setStatus('loading');
  // No sign-in (like the Eilat site): the database functions are open to the public key.
  const backend = {
    load: () => rpc('poker_list'),
    save: (put, del) => rpc('poker_save', { p_put: put, p_del: del }),
  };
  store = createStore({ backend, defaults: DEFAULTS, ns: 'poker', onChange: render, onStatus: setStatus });
  render();
  try {
    await store.load();
  } catch (e) {
    console.warn('load failed', e);
    setStatus('offline');
    toast('אין חיבור לשרת – עובד עם מה שנשמר בטלפון');
  }
}

boot().catch(e => {
  console.error(e);
  showGate(`<div class="gate"><h1>משהו השתבש</h1><p class="muted">${esc(e.message)}</p><button class="btn primary" onclick="location.reload()">נסה שוב</button></div>`);
});
