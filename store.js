// State, undo and saving.
//
// The whole app state lives in memory and in localStorage (so the phone keeps working offline).
// Every change is also saved to Supabase as documents: settings/main, player/<id>, night/<id>, payment/<id>.
// Only documents that changed since the last successful save are sent.

const MAX_UNDO = 60;

const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private mode */ } };
const clone = o => structuredClone(o);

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
  let saved = new Map(Object.entries(lsGet(LS_SAVED, {})));
  let undoStack = lsGet(LS_UNDO, []);
  let saving = false, again = false, timer = null, retryTimer = null;

  const persist = () => {
    lsSet(LS_STATE, state);
    lsSet(LS_UNDO, undoStack);
  };
  const emit = info => onChange?.(state, info);

  function pendingChanges() {
    const docs = docsOf(state);
    const put = [], del = [];
    for (const [k, d] of docs) if (saved.get(k) !== JSON.stringify(d.data)) put.push(d);
    for (const k of saved.keys()) if (!docs.has(k)) { const [kind, id] = k.split('/'); del.push({ kind, id }); }
    return { put, del };
  }

  async function flush() {
    if (!backend) { onStatus?.('local'); return; }
    if (saving) { again = true; return; }
    const { put, del } = pendingChanges();
    if (!put.length && !del.length) { onStatus?.('saved'); return; }
    saving = true;
    onStatus?.('saving');
    try {
      await backend.save(put, del);
      for (const d of put) saved.set(`${d.kind}/${d.id}`, JSON.stringify(d.data));
      for (const d of del) saved.delete(`${d.kind}/${d.id}`);
      lsSet(LS_SAVED, Object.fromEntries(saved));
      onStatus?.(pendingChanges().put.length ? 'saving' : 'saved');
    } catch (e) {
      console.warn('save failed', e);
      onStatus?.(navigator.onLine === false ? 'offline' : 'error');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(flush, 8000);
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

    /** Load from the server. Local changes that never reached the server win (offline edits). */
    async load() {
      if (!backend) { emit({ loaded: true }); onStatus?.('local'); return; }
      const hadLocal = !!lsGet(LS_STATE, null);
      const localPending = hadLocal ? pendingChanges() : { put: [], del: [] };
      const rows = await backend.load();
      const serverSaved = new Map(rows.map(r => [`${r.kind}/${r.id}`, JSON.stringify(r.data)]));
      if (hadLocal && (localPending.put.length || localPending.del.length)) {
        saved = serverSaved;          // keep local state, push it over the server's
      } else {
        state = stateFromDocs(rows, defaults);
        saved = serverSaved;
      }
      lsSet(LS_SAVED, Object.fromEntries(saved));
      persist();
      emit({ loaded: true });
      flush();
    },

    /**
     * Pick up changes made on another phone. Does nothing while this phone has changes of its own
     * waiting to be saved. Returns true if something changed. The undo list is cleared then,
     * because undoing an older step would also wipe the other phone's change.
     */
    async refresh() {
      if (!backend || saving || timer || pendingChanges().put.length || pendingChanges().del.length) return false;
      const rows = await backend.load();
      if (saving || timer || pendingChanges().put.length || pendingChanges().del.length) return false;
      const serverSaved = new Map(rows.map(r => [`${r.kind}/${r.id}`, JSON.stringify(r.data)]));
      const same = serverSaved.size === saved.size && [...serverSaved].every(([k, v]) => saved.get(k) === v);
      onStatus?.('saved');
      if (same) return false;
      state = stateFromDocs(rows, defaults);
      saved = serverSaved;
      undoStack = [];
      lsSet(LS_SAVED, Object.fromEntries(saved));
      persist();
      emit({ refreshed: true });
      return true;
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
