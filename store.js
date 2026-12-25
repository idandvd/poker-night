// State, undo and saving.
//
// The whole app state lives in memory and in localStorage (so the phone keeps working offline).
// Every change is also saved to Supabase as documents: settings/main, player/<id>, night/<id>, payment/<id>.
// Only documents that changed since the last successful save are sent.
//
// Two phones can change the same night at once. So every save first reads the server, and a document
// that another phone changed meanwhile is merged field by field (seats by player, expenses by id)
// with this phone's change, instead of one phone's whole copy overwriting the other's.

const MAX_UNDO = 60;

const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private mode */ } };
const clone = o => structuredClone(o);

/** JSON with sorted keys, so the same data always gives the same text (the server reorders keys). */
export function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
const same = (a, b) => canon(a) === canon(b);
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const keyOf = v => isObj(v) ? (v.playerId ?? v.id) : undefined;

/**
 * Three-way merge: base is what both phones started from, mine is this phone's version, theirs is the
 * server's. What only one side changed is kept; where both changed the same value, this phone wins.
 * undefined means "not there".
 */
export function merge3(base, mine, theirs) {
  if (same(mine, base)) return theirs === undefined ? undefined : clone(theirs);
  if (same(theirs, base) || same(mine, theirs)) return mine === undefined ? undefined : clone(mine);
  if (mine === undefined) return clone(theirs);      // deleted here, changed there: keep their change
  if (theirs === undefined) return clone(mine);      // deleted there, changed here: keep mine
  if (isObj(mine) && isObj(theirs)) {
    const b = isObj(base) ? base : {}, out = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const v = merge3(b[k], mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const b = Array.isArray(base) ? base : [];
    const all = [...b, ...mine, ...theirs];
    if (all.length && all.every(x => keyOf(x) !== undefined)) {        // e.g. seats, expenses
      const map = arr => new Map(arr.map(x => [keyOf(x), x]));
      const B = map(b), M = map(mine), T = map(theirs), out = [];
      for (const k of new Set([...theirs.map(keyOf), ...mine.map(keyOf)])) {
        const v = merge3(B.get(k), M.get(k), T.get(k));
        if (v !== undefined) out.push(v);
      }
      return out;
    }
    if (all.every(x => typeof x !== 'object')) {                         // e.g. a list of player ids
      const inB = x => b.includes(x), out = [];
      for (const x of [...theirs, ...mine]) {
        if (out.includes(x)) continue;
        const m = mine.includes(x), t = theirs.includes(x);
        if ((m && t) || (m && !inB(x)) || (t && !inB(x))) out.push(x);
      }
      return out;
    }
  }
  return clone(mine);
}

export function docsOf(state) {
  const docs = new Map();
  docs.set('settings/main', { kind: 'settings', id: 'main', data: state.settings });
  for (const p of Object.values(state.players)) docs.set(`player/${p.id}`, { kind: 'player', id: p.id, data: p });
  for (const n of Object.values(state.nights)) docs.set(`night/${n.id}`, { kind: 'night', id: n.id, data: n });
  for (const p of Object.values(state.payments)) docs.set(`payment/${p.id}`, { kind: 'payment', id: p.id, data: p });
  return docs;
}

export function stateFromDocs(rows, defaults) {
  const state = { settings: { ...defaults.settings }, players: {}, nights: {}, payments: {} };
  for (const r of rows) {
    if (r.kind === 'settings') state.settings = { ...defaults.settings, ...r.data };
    else if (r.kind === 'player') state.players[r.id] = r.data;
    else if (r.kind === 'night') state.nights[r.id] = r.data;
    else if (r.kind === 'payment') state.payments[r.id] = r.data;
  }
  if (!Object.keys(state.players).length) state.players = clone(defaults.players);
  return state;
}

/**
 * backend: { load(): Promise<rows>, save(put, del): Promise<void> } or null for local-only mode.
 * onChange(state, info) is called after every change; onStatus(status) with 'saved' | 'saving' | 'offline' | 'error'.
 */
export function createStore({ backend, defaults, onChange, onStatus, ns = 'poker' }) {
  // Separate keys for the real data and for the local test mode (?local)
  const LS_STATE = `${ns}.state.v1`;
  const LS_SAVED = `${ns}.saved.v1`;   // what the server is known to hold: key -> JSON
  const LS_UNDO = `${ns}.undo.v1`;
  let state = lsGet(LS_STATE, null) || stateFromDocs([], defaults);
  let saved = new Map(Object.entries(lsGet(LS_SAVED, {})).map(([k, v]) => { try { return [k, canon(JSON.parse(v))]; } catch { return [k, v]; } }));
  let undoStack = lsGet(LS_UNDO, []);
  let saving = false, failed = false, again = false, timer = null, retryTimer = null;

  const persist = () => {
    lsSet(LS_STATE, state);
    lsSet(LS_UNDO, undoStack);
  };
  const emit = info => onChange?.(state, info);

  function pendingChanges() {
    const docs = docsOf(state);
    const put = [], del = [];
    for (const [k, d] of docs) if (saved.get(k) !== canon(d.data)) put.push(d);
    for (const k of saved.keys()) if (!docs.has(k)) { const [kind, id] = k.split('/'); del.push({ kind, id }); }
    return { put, del };
  }

  /**
   * Bring the server's rows into this phone: documents another phone changed are merged with this
   * phone's unsaved changes. Returns true if anything from the server changed what this phone shows.
   */
  function reconcile(rows) {
    const theirs = new Map(rows.map(r => [`${r.kind}/${r.id}`, r]));
    const serverSaved = new Map(rows.map(r => [`${r.kind}/${r.id}`, canon(r.data)]));
    const unchanged = serverSaved.size === saved.size && [...serverSaved].every(([k, v]) => saved.get(k) === v);
    if (unchanged) return false;
    const mine = docsOf(state), before = canon(state), merged = [];
    for (const k of new Set([...theirs.keys(), ...mine.keys(), ...saved.keys()])) {
      const base = saved.has(k) ? JSON.parse(saved.get(k)) : undefined;
      const data = merge3(base, mine.get(k)?.data, theirs.get(k)?.data);
      if (data === undefined) continue;
      const [kind, ...id] = k.split('/');
      merged.push({ kind, id: id.join('/'), data });
    }
    state = stateFromDocs(merged, defaults);
    saved = serverSaved;
    lsSet(LS_SAVED, Object.fromEntries(saved));
    if (canon(state) === before) return false;
    undoStack = [];   // undoing an older step would also wipe the other phone's change
    persist();
    return true;
  }

  /** Read the server, merge, save what this phone changed. Returns true if another phone's change came in. */
  async function flush() {
    if (!backend) { onStatus?.('local'); return false; }
    if (saving) { again = true; return false; }
    saving = true;
    let changed = false;
    failed = false;
    try {
      const rows = await backend.load();
      changed = reconcile(rows);
      if (changed) emit({ refreshed: true });
      const { put, del } = pendingChanges();
      if (!put.length && !del.length) { onStatus?.('saved'); return changed; }
      onStatus?.('saving');
      await backend.save(put, del);
      for (const d of put) saved.set(`${d.kind}/${d.id}`, canon(d.data));
      for (const d of del) saved.delete(`${d.kind}/${d.id}`);
      lsSet(LS_SAVED, Object.fromEntries(saved));
      onStatus?.(pendingChanges().put.length ? 'saving' : 'saved');
      return changed;
    } catch (e) {
      console.warn('save failed', e);
      failed = true;
      onStatus?.(navigator.onLine === false ? 'offline' : 'error');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(flush, 8000);
      return changed;
    } finally {
      saving = false;
      if (again) { again = false; flush(); }
    }
  }
  const scheduleSave = (delay = 700) => { clearTimeout(timer); timer = setTimeout(() => { timer = null; flush(); }, delay); };

  return {
    get state() { return state; },
    get canUndo() { return undoStack.length > 0; },
    get undoLabel() { return undoStack.at(-1)?.label ?? ''; },

    /**
     * Load from the server. Changes made on this phone that never reached the server (offline, or the
     * app was closed before it saved) are merged with the server's data, not pushed over it.
     */
    async load() {
      if (!backend) { emit({ loaded: true }); onStatus?.('local'); return; }
      const hadLocal = !!lsGet(LS_STATE, null);
      const rows = await backend.load();
      if (hadLocal) reconcile(rows);
      else {                                            // nothing on this phone yet: take the server's as is
        state = stateFromDocs(rows, defaults);
        saved = new Map(rows.map(r => [`${r.kind}/${r.id}`, canon(r.data)]));
        lsSet(LS_SAVED, Object.fromEntries(saved));
      }
      persist();
      emit({ loaded: true });
      flush();
    },

    /**
     * Pick up changes made on another phone (merged with this phone's unsaved ones, which are then
     * saved). Returns true if something changed; throws if the server could not be reached.
     */
    async refresh() {
      if (!backend || saving || timer) return false;
      const changed = await flush();
      if (failed) throw new Error('refresh failed');
      return changed;
    },

    /** An undoable change. fn mutates the state in place. */
    act(label, fn) {
      const before = clone(state);
      const result = fn(state);
      if (JSON.stringify(before) === JSON.stringify(state)) return result;
      undoStack.push({ label, snapshot: before });
      if (undoStack.length > MAX_UNDO) undoStack.shift();
      persist(); emit({ label }); scheduleSave();
      return result;
    },

    /** A change that is not worth undoing (which step of the night is on screen). */
    quiet(fn) {
      fn(state);
      persist(); emit({}); scheduleSave(1500);
    },

    undo() {
      const last = undoStack.pop();
      if (!last) return null;
      const steps = Object.fromEntries(Object.values(state.nights).map(n => [n.id, n.step]));
      state = last.snapshot;
      for (const n of Object.values(state.nights)) if (steps[n.id]) n.step = steps[n.id];
      persist(); emit({ undone: last.label }); scheduleSave(300);
      return last.label;
    },

    flush,
    /** Forget everything stored on this device (used on sign-out). */
    clearLocal() {
      [LS_STATE, LS_SAVED, LS_UNDO].forEach(k => localStorage.removeItem(k));
    },
  };
}
