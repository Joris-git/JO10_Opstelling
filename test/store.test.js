'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

require('../js/config.js');
const Store = require('../js/store.js');
const Config = globalThis.JO10.Config;

const unhandled = [];
process.on('unhandledRejection', e => unhandled.push(e));

// ── fakes ───────────────────────────────────────────────────────────────────
function fakeLS(init) {
  const data = Object.assign({}, init || {});
  return {
    data,
    getItem: k => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: k => { delete data[k]; },
  };
}

const clone = v => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)));
// Firebase-semantiek: lege arrays/objecten en null-velden worden niet opgeslagen; [] → null.
function fbNorm(v) {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) {
    const a = v.map(fbNorm);
    while (a.length && a[a.length - 1] === null) a.pop();
    return a.length ? a : null;
  }
  if (typeof v === 'object') {
    const o = {};
    Object.keys(v).forEach(k => { const x = fbNorm(v[k]); if (x !== null) o[k] = x; });
    return Object.keys(o).length ? o : null;
  }
  return v;
}

function permErr(path) {
  const e = new Error(`permission_denied at /${path}: Client doesn't have permission to access the desired data.`);
  e.code = 'PERMISSION_DENIED';
  return e;
}

function makeFakeFirebase(opts = {}) {
  const server = {};
  Object.keys(opts.initial || {}).forEach(k => { server[k] = fbNorm(clone(opts.initial[k])); });
  // deny: lijst met paden, of functie (pad, 'read'|'write') → true = geweigerd (regels). Te wijzigen met fb.setDeny().
  let denyFn = null;
  const setDeny = d => { denyFn = typeof d === 'function' ? d : (set => p => set.has(p))(new Set(d || [])); };
  setDeny(opts.deny);
  const deny = { has: p => !!denyFn(p, 'read'), write: p => !!denyFn(p, 'write') };
  const listeners = {};    // path -> [{cb, err}]
  const cache = {};        // wat deze client laatst zag (voor de eerste transactie-gok)
  let connected = opts.connected !== false;
  const queue = [];        // schrijfacties terwijl offline
  const hooks = { beforeCommit: null, afterUpdate: null };
  const log = { transactions: 0, txAttempts: 0, sets: [], writes: [], reads: [] };
  const snap = v => ({ val: () => clone(v) });
  const get = p => (p in server ? server[p] : null);

  function emit(path) {
    if (path === '.info/connected') {
      (listeners[path] || []).forEach(l => l.cb(snap(connected)));
      return;
    }
    if (!connected || deny.has(path)) return;
    cache[path] = clone(get(path));
    (listeners[path] || []).forEach(l => l.cb(snap(get(path))));
  }

  function whenOnline(fn) {
    if (connected) return Promise.resolve().then(fn);
    return new Promise((resolve, reject) => queue.push(() => Promise.resolve().then(fn).then(resolve, reject)));
  }

  function ref(path) {
    path = path || '';
    return {
      path,
      get() {
        log.reads.push(path);
        if (deny.has(path)) return Promise.reject(permErr(path));
        return whenOnline(() => snap(get(path)));
      },
      once(evt) { return this.get(); },
      update(obj) {
        const full = Object.keys(obj).map(k => (path ? path + '/' : '') + k);
        if (full.some(p => deny.write(p))) return Promise.reject(permErr(path));
        return whenOnline(() => {
          Object.keys(obj).forEach((k, i) => { log.writes.push(full[i]); server[full[i]] = fbNorm(clone(obj[k])); });
          if (hooks.afterUpdate) { const h = hooks.afterUpdate; hooks.afterUpdate = null; h(full); }
          full.forEach(emit);
        });
      },
      on(evt, cb, err) {
        (listeners[path] = listeners[path] || []).push({ cb, err });
        if (path === '.info/connected') { cb(snap(connected)); return cb; }
        queueMicrotask(() => {
          if (deny.has(path)) { if (err) err(permErr(path)); return; }
          if (connected) { cache[path] = clone(get(path)); cb(snap(get(path))); }
        });
        return cb;
      },
      off(evt, cb) {
        listeners[path] = (listeners[path] || []).filter(l => cb && l.cb !== cb);
      },
      set(v) {
        if (deny.has(path) || deny.write(path)) return Promise.reject(permErr(path));
        return whenOnline(() => { log.sets.push({ path, v: clone(v) }); log.writes.push(path); server[path] = fbNorm(clone(v)); emit(path); });
      },
      transaction(fn) {
        log.transactions++;
        if (deny.has(path) || deny.write(path)) return Promise.reject(permErr(path));
        return whenOnline(() => {
          let current = path in cache ? clone(cache[path]) : null;
          for (let i = 0; i < 25; i++) {
            log.txAttempts++;
            const result = fn(clone(current));
            if (result === undefined) return { committed: false, snapshot: snap(get(path)) };
            if (hooks.beforeCommit) { const h = hooks.beforeCommit; hooks.beforeCommit = null; h(); }
            if (JSON.stringify(fbNorm(current)) === JSON.stringify(get(path))) {
              log.writes.push(path);
              server[path] = fbNorm(clone(result));
              emit(path);
              return { committed: true, snapshot: snap(get(path)) };
            }
            current = clone(get(path));
          }
          throw new Error('maxretry');
        });
      },
    };
  }

  const fb = {
    apps: [],
    initializeApp(c) { fb.apps.push(c); return {}; },
    database() { return { ref }; },
    // test helpers
    server, hooks, log, cache, setDeny,
    remoteWrite(path, v) { server[path] = fbNorm(clone(v)); emit(path); },
    setConnected(v) {
      connected = v;
      emit('.info/connected');
      if (v) {
        Object.keys(listeners).forEach(p => { if (p !== '.info/connected') emit(p); });
        queue.splice(0).forEach(f => f());
      }
    },
    emitStale(path, v) { (listeners[path] || []).forEach(l => l.cb(snap(fbNorm(clone(v))))); },
  };
  return fb;
}

const tick = () => new Promise(r => setTimeout(r, 0));
async function settle(n = 5) { for (let i = 0; i < n; i++) await tick(); }

let clock = 1000;
const KEY = 'Ab3dEf6hIj9kLmN0pQ2sTu5w';
const SQUAD = { players: [{ name: 'Niels', active: true }, { name: 'Arno', active: true }], settings: { periods: 4, minutes: 50 }, updatedAt: 5 };
function setup(env = {}) {
  Store._reset();
  clock = 1_700_000_000_000;
  const ls = env.localStorage || fakeLS();
  Store._setEnv(Object.assign({ firebase: undefined, localStorage: ls, debounceMs: 0, now: () => ++clock }, env, { localStorage: ls }));
  return ls;
}

function mk(id, datum, extra = {}) {
  return Object.assign({
    id, titel: `JO10 vs Team${id} (🏠 Thuis)`, datum, tegenstander: `Team${id}`, thuisUit: 'thuis', score: null,
    periodes: [{ posities: { Arno: 'K', Niels: 'V', Boris: 'V', Cor: 'M', Jelle: 'S', Ivo: 'S' }, wissels: ['Gilles', 'Benno'] }],
  }, extra);
}

// ── normalizeMatch ──────────────────────────────────────────────────────────
test('normalizeMatch: legacy subs → wissels, score null, periodes [], numerieke strings, titel', () => {
  const raw = {
    id: '1700000000001', datum: '2025-09-14', titel: 'JO10 vs FC Stein (✈️ Uit)',
    periodes: [
      { posities: { Arno: 'K', Niels: 'v', Boris: 'Verdediger', Cor: 'M', Ben: 'W' }, subs: ['Gilles'], extraPeriodField: 7 },
    ],
    custom: { keep: true },
  };
  const m = Store.normalizeMatch(raw);
  assert.equal(m.id, 1700000000001);
  assert.equal(m.score, null);
  assert.equal(m.tegenstander, 'FC Stein');
  assert.equal(m.thuisUit, 'uit');
  assert.deepEqual(m.periodes[0].posities, { Arno: 'K', Niels: 'V', Boris: 'V', Cor: 'M' });
  assert.deepEqual(m.periodes[0].wissels, ['Ben', 'Gilles']);
  assert.equal(m.periodes[0].subs, undefined);
  assert.equal(m.periodes[0].extraPeriodField, 7);
  assert.deepEqual(m.custom, { keep: true });
  // raw niet gemuteerd
  assert.deepEqual(raw.periodes[0].subs, ['Gilles']);

  const bare = Store.normalizeMatch({ id: 5, tegenstander: 'VV Geleen', score: { home: '3', away: '1' } });
  assert.deepEqual(bare.periodes, []);
  assert.equal(bare.titel, 'JO10 vs VV Geleen (🏠 Thuis)');
  assert.deepEqual(bare.score, { home: 3, away: 1 });
  assert.equal(bare.datum, '');

  assert.equal(Store.normalizeMatch({ score: { home: 2 } }).score, null);
  assert.equal(Store.normalizeMatch({ datum: '12-10-2025' }).datum, '2025-10-12');
  assert.equal(Store.normalizeMatch(null).titel, 'JO10 vs Onbekend (🏠 Thuis)');
});

test('normalizeMatch is idempotent en behandelt Firebase-objecten als arrays', () => {
  const raw = {
    id: 3, datum: '2025-10-01', titel: 'x', periodes: { 0: { posities: { A: 'K' } }, 1: { wissels: { 0: 'B' } } },
    keepers: { 0: 'A', 2: 'C' }, goals: [{ team: 'away', minute: '12' }, { by: 'Niels' }], v: '2',
  };
  const a = Store.normalizeMatch(raw);
  assert.equal(a.periodes.length, 2);
  assert.deepEqual(a.periodes[1], { posities: {}, wissels: ['B'] });
  assert.deepEqual(a.keepers, ['A', null, 'C']);
  assert.deepEqual(a.goals, [{ team: 'away', minute: 12, by: null }, { team: 'home', minute: null, by: 'Niels' }]);
  assert.equal(a.v, 2);
  assert.deepEqual(Store.normalizeMatch(a), a);
});

test('applyOps: merge op id, onbekende records/velden blijven, array-vorm', () => {
  const remote = [{ id: 1, a: 1, futureField: 'x' }, 'rare-string-record', { noId: true }, null, { id: 2 }];
  const out = Store._applyOps(remote, { 1: 'put', 2: 'del', 9: 'put' }, { 1: { id: 1, a: 2 }, 9: { id: 9 } });
  assert.ok(Array.isArray(out));
  assert.deepEqual(out, [{ id: 1, a: 2, futureField: 'x' }, 'rare-string-record', { noId: true }, { id: 9 }]);
  assert.deepEqual(Store._applyOps({ 0: { id: 1 }, 1: { id: 2 } }, {}, {}), [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(Store._applyOps(null, { 1: 'del' }, {}), []);
});

// ── lokaal / offline ───────────────────────────────────────────────────────
test('zonder firebase: status offline, opslaan/verwijderen lokaal, gesorteerd', async () => {
  const ls = setup();
  await Store.init({});
  assert.equal(Store.getStatus(), 'offline');
  await Store.saveMatch(mk(undefined, '2025-10-05', { id: undefined }));
  const b = await Store.saveMatch(mk(20, '2025-09-01'));
  await Store.saveMatch(mk(10, '2025-09-01'));
  const list = Store.getMatches();
  assert.deepEqual(list.map(m => m.datum), ['2025-09-01', '2025-09-01', '2025-10-05']);
  assert.deepEqual(list.slice(0, 2).map(m => m.id), [10, 20]);
  assert.equal(typeof list[2].id, 'number');
  assert.equal(b.v, 2);
  assert.ok(b.updatedAt > 0);
  const stored = JSON.parse(ls.data[Config.LS_MATCHES]);
  assert.ok(Array.isArray(stored));
  assert.equal(stored.length, 3);

  await Store.deleteMatch(20);
  assert.deepEqual(Store.getMatches().map(m => m.id).filter(id => id === 20), []);
  assert.equal(JSON.parse(ls.data[Config.LS_MATCHES]).length, 2);
});

test('saveMatch update behoudt onbekende velden en zet titel in v1-formaat', async () => {
  const ls = setup({ localStorage: fakeLS({ jo10_matches_v1: JSON.stringify([mk(1, '2025-09-01', { legacyX: 42 })]) }) });
  await Store.init({});
  const m = Store.getMatches()[0];
  m.tegenstander = 'FC Stein'; m.thuisUit = 'uit'; m.score = { home: 2, away: 2 };
  await Store.saveMatch(m);
  const stored = JSON.parse(ls.data[Config.LS_MATCHES]);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].legacyX, 42);
  assert.equal(stored[0].titel, 'JO10 vs FC Stein (✈️ Uit)');
  assert.deepEqual(stored[0].score, { home: 2, away: 2 });
});

test('firebase die faalt bij initialisatie → offline, alles werkt lokaal', async () => {
  setup({ firebase: { apps: [], initializeApp() { throw new Error('boom'); }, database() { throw new Error('x'); } } });
  await Store.init({});
  assert.equal(Store.getStatus(), 'offline');
  await Store.saveMatch(mk(1, '2025-09-01'));
  assert.equal(Store.getMatches().length, 1);
});

test('draft get/save/clear en activePlayers', async () => {
  const ls = setup();
  await Store.init({});
  assert.equal(Store.getDraft(), null);
  Store.saveDraft({ datum: '2025-10-01', tegenstander: 'X', aanwezig: ['Arno'] });
  assert.deepEqual(Store.getDraft().aanwezig, ['Arno']);
  assert.ok(ls.data[Config.LS_DRAFT]);
  Store.clearDraft();
  assert.equal(Store.getDraft(), null);
  assert.equal(Store.activePlayers().length, Config.DEFAULT_SQUAD.players.length);
  const sq = Store.getSquad();
  sq.players[0].active = false;
  await Store.saveSquad(sq);
  assert.ok(!Store.activePlayers().includes(sq.players[0].name));
  // getSquad geeft een kopie
  Store.getSquad().players.length = 0;
  assert.ok(Store.getSquad().players.length > 0);
});

// ── firebase sync ──────────────────────────────────────────────────────────
test('remote data komt binnen → onChange, cache bijgewerkt, geen dubbele onChange bij gelijke data', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01'), mk(2, '2025-08-01', { subs: 'x' })] } });
  const ls = setup({ firebase: fb });
  const changes = [];
  const statuses = [];
  Store.onStatus(s => statuses.push(s));
  await Store.init({ onChange: c => changes.push(c) });
  await settle();
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].matches.map(m => m.id), [2, 1]);
  assert.equal(Store.getStatus(), 'synced');
  assert.ok(statuses.includes('syncing') && statuses.includes('synced'));
  assert.equal(JSON.parse(ls.data[Config.LS_MATCHES]).length, 2);
  assert.equal(fb.apps.length, 1);

  fb.remoteWrite('jo10_matches', fb.server.jo10_matches); // zelfde inhoud
  assert.equal(changes.length, 1);
  fb.remoteWrite('jo10_matches', [...fb.server.jo10_matches, mk(3, '2025-10-01')]);
  assert.equal(changes.length, 2);
  assert.equal(changes[1].matches.length, 3);
});

test('onChange wordt gedebounced', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb, debounceMs: 10 });
  const changes = [];
  await Store.init({ onChange: c => changes.push(c) });
  await settle();
  fb.remoteWrite('jo10_matches', [mk(1, '2025-09-01'), mk(2, '2025-09-02')]);
  fb.remoteWrite('jo10_matches', [mk(1, '2025-09-01'), mk(2, '2025-09-02'), mk(3, '2025-09-03')]);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(changes.length, 1);
  assert.equal(changes[0].matches.length, 3);
});

test('remote null (alles verwijderd op ander toestel) wordt verwerkt (v1-bug)', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  const ls = setup({ firebase: fb });
  const changes = [];
  await Store.init({ onChange: c => changes.push(c) });
  await settle();
  assert.equal(Store.getMatches().length, 1);
  fb.remoteWrite('jo10_matches', null);
  assert.equal(Store.getMatches().length, 0);
  assert.equal(changes.at(-1).matches.length, 0);
  assert.deepEqual(JSON.parse(ls.data[Config.LS_MATCHES]), []);
  assert.equal(fb.log.transactions, 0, 'niets terugschrijven');
});

test('lokale cache met records die al op de server stonden maar daar weg zijn → verdwijnen bij eerste snapshot', async () => {
  const ls = fakeLS({
    jo10_matches_v1: JSON.stringify([mk(1, '2025-09-01'), mk(2, '2025-09-02')]),
  });
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb, localStorage: ls });
  const p = Store.init({});
  assert.equal(Store.getMatches().length, 2, 'cache direct beschikbaar');
  await p;
  await settle();
  assert.deepEqual(Store.getMatches().map(m => m.id), [1]);
  assert.equal(fb.log.transactions, 0);
});

test('saveMatch: transactie merged met gelijktijdige schrijfactie van ander toestel', async () => {
  const other = mk(1, '2025-09-01', { v1OnlyField: 'bewaren', periodes: [{ posities: { Arno: 'K' }, wissels: ['Niels'], x: 1 }] });
  const fb = makeFakeFirebase({ initial: { jo10_matches: [other] } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  // tijdens onze transactie voegt een ander toestel (v1, met set()) wedstrijd 2 toe
  fb.hooks.beforeCommit = () => { fb.server.jo10_matches = fbNorm([other, mk(2, '2025-09-08', { byOther: true })]); };
  const saved = await Store.saveMatch(mk(3, '2025-09-15', { notitie: 'nieuw' }));
  await settle();
  const remote = fb.server.jo10_matches;
  assert.ok(Array.isArray(remote));
  assert.deepEqual(remote.map(r => r.id), [1, 2, 3]);
  assert.equal(remote[0].v1OnlyField, 'bewaren');
  assert.equal(remote[0].periodes[0].x, 1);
  assert.equal(remote[1].byOther, true);
  assert.equal(remote[2].notitie, 'nieuw');
  assert.equal(saved.id, 3);
  assert.ok(fb.log.txAttempts >= 2, 'transactie is opnieuw gedraaid');
  assert.deepEqual(Store.getMatches().map(m => m.id), [1, 2, 3]);
  assert.equal(Store.getStatus(), 'synced');
  assert.deepEqual(Store._state().meta.ops, {});
});

test('saveMatch update van bestaande remote record behoudt onbekende remote velden', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01', { remoteOnly: 'x' })] } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  const m = Store.getMatches()[0];
  delete m.remoteOnly;               // ook als de app het veld niet meestuurt
  m.score = { home: 4, away: 0 };
  await Store.saveMatch(m);
  assert.equal(fb.server.jo10_matches[0].remoteOnly, 'x');
  assert.deepEqual(fb.server.jo10_matches[0].score, { home: 4, away: 0 });
  assert.equal(fb.server.jo10_matches.length, 1);
});

test('deleteMatch: merge, echo herstelt record niet, laatste verwijderen → null', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01'), mk(2, '2025-09-02')] } });
  setup({ firebase: fb });
  const changes = [];
  await Store.init({ onChange: c => changes.push(c) });
  await settle();

  // offline verwijderen; een verouderde snapshot (met record 1) mag het niet terugbrengen
  fb.setConnected(false);
  await Store.deleteMatch(1);
  assert.equal(Store.getStatus(), 'offline');
  fb.emitStale('jo10_matches', [mk(1, '2025-09-01'), mk(2, '2025-09-02')]);
  assert.deepEqual(Store.getMatches().map(m => m.id), [2]);
  assert.equal(fb.server.jo10_matches.length, 2);

  fb.setConnected(true);
  await settle(10);
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [2]);
  assert.deepEqual(Store.getMatches().map(m => m.id), [2]);
  assert.equal(Store.getStatus(), 'synced');

  await Store.deleteMatch(2);
  await settle();
  assert.equal(fb.server.jo10_matches, null);
  assert.deepEqual(Store.getMatches(), []);
  assert.deepEqual(Store._state().meta.ops, {});
});

test('deleteMatch tijdens gelijktijdige toevoeging op ander toestel: niets anders gaat verloren', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  fb.hooks.beforeCommit = () => { fb.server.jo10_matches = fbNorm([mk(1, '2025-09-01'), mk(2, '2025-09-02')]); };
  await Store.deleteMatch(1);
  await settle();
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [2], 'geen null geschreven terwijl er nog data was');
  assert.deepEqual(Store.getMatches().map(m => m.id), [2]);
});

test('snel achter elkaar opslaan (tweede tijdens lopende transactie) → beide op server, geen open ops', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  const p1 = Store.saveMatch(mk(2, '2025-09-02'));
  const m2 = mk(2, '2025-09-02', { notitie: 'tweede versie' });
  const p2 = Store.saveMatch(m2);
  const p3 = Store.saveMatch(mk(3, '2025-09-03'));
  await Promise.all([p1, p2, p3]);
  await settle(10);
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1, 2, 3]);
  assert.equal(fb.server.jo10_matches[1].notitie, 'tweede versie');
  assert.deepEqual(Store._state().meta.ops, {});
  assert.equal(Store.getStatus(), 'synced');
});

test('offline opslaan, daarna herverbinden → lokale staat wordt gesynchroniseerd', async () => {
  const fb = makeFakeFirebase({ connected: false, initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb });
  const statuses = [];
  Store.onStatus(s => statuses.push(s));
  await Store.init({});
  await settle();
  assert.equal(Store.getStatus(), 'offline');
  const saved = await Store.saveMatch(mk(2, '2025-09-08'));   // mag niet blijven hangen
  assert.equal(saved.id, 2);
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1]);

  fb.setConnected(true);
  await settle(10);
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1, 2]);
  assert.deepEqual(Store.getMatches().map(m => m.id), [1, 2]);
  assert.equal(Store.getStatus(), 'synced');
  assert.ok(statuses.includes('offline') && statuses.includes('synced'));
});

test('openstaande wijzigingen overleven herladen (offline sessie → nieuwe sessie online)', async () => {
  const ls = fakeLS();
  // sessie 1: geen firebase (CDN niet geladen)
  setup({ localStorage: ls });
  await Store.init({});
  await Store.saveMatch(mk(7, '2025-09-07'));
  // sessie 2: online, server heeft al iets anders
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  Store._setEnv({ firebase: fb });
  await Store.init({});
  await settle(10);
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1, 7]);
  assert.deepEqual(Store.getMatches().map(m => m.id), [1, 7]);
});

test('record dat v1 offline in de gedeelde cache zette (nooit op server) wordt alsnog gepusht', async () => {
  const ls = fakeLS();
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb, localStorage: ls });
  await Store.init({});
  await settle();
  Store._reset();
  // v1 schrijft offline een nieuwe wedstrijd in jo10_matches_v1
  const cache = JSON.parse(ls.data[Config.LS_MATCHES]);
  cache.push(mk(5, '2025-09-05', { fromV1: true }));
  ls.setItem(Config.LS_MATCHES, JSON.stringify(cache));
  Store._setEnv({ firebase: fb, localStorage: ls, debounceMs: 0 });
  await Store.init({});
  await settle(10);
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1, 5]);
  assert.equal(fb.server.jo10_matches[1].fromV1, true);
});

test('nooit een lege array schrijven: opslaan bij lege remote geeft array met 1 record; object-vorm → array', async () => {
  const fb = makeFakeFirebase({ initial: {} });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  await Store.saveMatch(mk(1, '2025-09-01'));
  assert.ok(Array.isArray(fb.server.jo10_matches));
  assert.equal(fb.server.jo10_matches.length, 1);

  const fb2 = makeFakeFirebase({ initial: { jo10_matches: { 0: mk(1, '2025-09-01'), 1: mk(2, '2025-09-02') } } });
  setup({ firebase: fb2 });
  await Store.init({});
  await settle();
  assert.equal(Store.getMatches().length, 2);
  await Store.saveMatch(mk(3, '2025-09-03'));
  assert.ok(Array.isArray(fb2.server.jo10_matches));
  assert.deepEqual(fb2.server.jo10_matches.map(m => m.id), [1, 2, 3]);
});

test('onbekende records in de remote array blijven behouden bij opslaan', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [{ titel: 'zonder id', periodes: [] }, mk(1, '2025-09-01')] } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  await Store.saveMatch(mk(2, '2025-09-02'));
  assert.equal(fb.server.jo10_matches.length, 3);
  assert.equal(fb.server.jo10_matches[0].titel, 'zonder id');
});

test('met sleutel: t/{sleutel}/matches niet leesbaar → status error, lokaal blijft werken', async () => {
  const fb = makeFakeFirebase({ deny: [`t/${KEY}/matches`], initial: { [`t/${KEY}/squad`]: SQUAD } });
  setup({ firebase: fb, localStorage: fakeLS({ [Config.LS_KEY]: KEY }) });
  await Store.init({});
  await settle();
  assert.equal(Store.getStatus(), 'error');
  await Store.saveMatch(mk(1, '2025-09-01'));
  assert.equal(Store.getMatches().length, 1);
  assert.equal(Store.getStatus(), 'error');
});

// ── squad ──────────────────────────────────────────────────────────────────
test('squad permission denied → stil terugvallen op localStorage/default, status niet error', async () => {
  unhandled.length = 0;
  const fb = makeFakeFirebase({ deny: ['jo10_squad'], initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  const ls = setup({ firebase: fb });
  await Store.init({});
  await settle();
  assert.deepEqual(Store.getSquad().players.map(p => p.name), Config.DEFAULT_SQUAD.players.map(p => p.name));
  const sq = Store.getSquad();
  sq.players.push({ name: 'Nieuw' });
  await Store.saveSquad(sq);
  await settle();
  assert.equal(Store.getStatus(), 'synced');
  assert.ok(Store.getSquad().players.some(p => p.name === 'Nieuw' && p.active === true && Array.isArray(p.avoid)));
  assert.ok(JSON.parse(ls.data[Config.LS_SQUAD]).players.some(p => p.name === 'Nieuw'));
  assert.equal(unhandled.length, 0);
  // na herladen: lokale kopie
  Store._setEnv({ firebase: fb, localStorage: ls });
  await Store.init({});
  await settle();
  assert.ok(Store.getSquad().players.some(p => p.name === 'Nieuw'));
});

test('squad set() permission denied (lezen mag wel) → geen unhandled rejection', async () => {
  unhandled.length = 0;
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  const origDb = fb.database;
  // maak alleen set() op jo10_squad geweigerd
  const db = origDb();
  const origRef = db.ref;
  fb.database = () => ({ ref: p => { const r = origRef(p); if (p === 'jo10_squad') r.set = () => Promise.reject(permErr(p)); return r; } });
  await Store.init({});
  await settle();
  await Store.saveSquad(Object.assign(Store.getSquad(), { settings: { periods: 4, minutes: 40 } }));
  await settle();
  assert.equal(Store.getSquad().settings.minutes, 40);
  assert.equal(Store._state().squadDenied, true);
  assert.notEqual(Store.getStatus(), 'error');
  assert.equal(unhandled.length, 0);
});

test('squad sync: opslaan schrijft jo10_squad, remote wijziging → onChange', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb });
  const changes = [];
  await Store.init({ onChange: c => changes.push(c) });
  await settle();
  const sq = Store.getSquad();
  sq.players = sq.players.slice(0, 7);
  await Store.saveSquad(sq);
  await settle();
  assert.equal(fb.server.jo10_squad.players.length, 7);
  assert.equal(Store._state().meta.squadDirty, false);
  const n = changes.length;
  const remote = clone(fb.server.jo10_squad);
  remote.players.push({ name: 'Remote', active: true });
  fb.remoteWrite('jo10_squad', remote);
  assert.equal(changes.length, n + 1);
  assert.ok(changes.at(-1).squad.players.some(p => p.name === 'Remote' && Array.isArray(p.aliases)));
});

test('lokale squad wordt naar lege remote gezaaid', async () => {
  const ls = fakeLS({ jo10_squad_v2: JSON.stringify({ players: [{ name: 'A' }, { name: 'B', avoid: ['S', 'X'] }] }) });
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb, localStorage: ls });
  await Store.init({});
  await settle();
  assert.deepEqual(fb.server.jo10_squad.players.map(p => p.name), ['A', 'B']);
  assert.deepEqual(Store.getSquad().players[1].avoid, ['S']);
  assert.deepEqual(Store.getSquad().settings, { periods: 4, minutes: 50 });
});

test('onStatus: direct aanroepen met huidige status en afmelden', async () => {
  setup();
  const seen = [];
  const off = Store.onStatus(s => seen.push(s));
  await Store.init({});
  assert.deepEqual(seen, ['offline']);
  off();
  const fb = makeFakeFirebase({ initial: {} });
  Store._setEnv({ firebase: fb });
  await Store.init({});
  await settle();
  assert.deepEqual(seen, ['offline']);
});

// ── review-regressies (S1–S10) ─────────────────────────────────────────────
const ids = () => Store.getMatches().map(m => m.id);
const srvIds = fb => (fb.server.jo10_matches || []).filter(Boolean).map(m => m.id);

test('S1: v1 overschrijft gedeelde cache terwijl v2 een openstaande put heeft → match blijft bewaard en wordt gepusht', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] }, connected: false });
  const ls = setup({ firebase: fb });
  await Store.init({}); await settle();
  await Store.saveMatch(mk(undefined, '2025-09-08', { id: undefined, tegenstander: 'NEW' }));
  const newId = ids().find(i => i !== 1);
  ls.setItem('jo10_matches_v1', JSON.stringify([mk(1, '2025-09-01')]));   // v1.html on('value')
  Store._reset();
  Store._setEnv({ firebase: fb, localStorage: ls, debounceMs: 0 });
  fb.setConnected(true);
  const p = Store.init({});
  assert.ok(ids().includes(newId), 'direct na laden teruggezet uit meta.pending');
  await p; await settle(10);
  assert.deepEqual(srvIds(fb), [1, newId]);
  assert.deepEqual(Store._state().meta.ops, {});
  assert.deepEqual(Store._state().meta.pending, {});
});

test('S7: quota-fout op jo10_matches_v1 → openstaande match overleeft herladen', async () => {
  const ls = fakeLS();
  const real = ls.setItem;
  let full = false;
  ls.setItem = (k, v) => { if (full && k === 'jo10_matches_v1') throw new Error('QuotaExceededError'); real(k, v); };
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] }, connected: false });
  setup({ firebase: fb, localStorage: ls });
  await Store.init({}); await settle();
  full = true;
  const saved = await Store.saveMatch(mk(undefined, '2025-09-08', { id: undefined, tegenstander: 'Q' }));
  Store._reset();
  Store._setEnv({ firebase: fb, localStorage: ls, debounceMs: 0 });
  fb.setConnected(true);
  await Store.init({}); await settle(10);
  assert.deepEqual(srvIds(fb), [1, saved.id]);
});

test('S2: eerste v2-start, v1-cache met match die de server nooit haalde → niet stil weg maar in prullenbak', async () => {
  const ls = fakeLS({ jo10_matches_v1: JSON.stringify([mk(1, '2025-09-01'), mk(2, '2025-09-08')]) });
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb, localStorage: ls });
  await Store.init({}); await settle(10);
  assert.deepEqual(ids(), [1]);
  const trash = Store.getTrash();
  assert.equal(trash.length, 1);
  assert.equal(trash[0].match.id, 2);
  assert.equal(trash[0].reason, 'remote');
  assert.ok(trash[0].removedAt > 0);
  assert.ok(ls.data[Store.LS_TRASH]);
});

test('S3: v1 op vers toestel doet set([één]) → seizoen in prullenbak, terug te zetten', async () => {
  const season = [1, 2, 3, 4, 5].map(i => mk(i, '2025-09-0' + i, { extra: 'veld' + i }));
  const fb = makeFakeFirebase({ initial: { jo10_matches: season } });
  setup({ firebase: fb });
  await Store.init({}); await settle();
  fb.remoteWrite('jo10_matches', [mk(99, '2025-10-01')]);
  await settle();
  assert.deepEqual(ids(), [99]);
  assert.deepEqual(Store.getTrash().map(e => e.match.id).sort(), [1, 2, 3, 4, 5]);
  const restored = await Store.restoreFromTrash(3);
  await settle();
  assert.equal(restored.id, 3);
  assert.deepEqual(srvIds(fb), [99, 3]);
  assert.equal(fb.server.jo10_matches[1].extra, 'veld3');
  assert.deepEqual(Store.getTrash().map(e => e.match.id).sort(), [1, 2, 4, 5]);
  await assert.rejects(Store.restoreFromTrash(12345), /prullenbak/);
});

test('verwijderen zet de match in de prullenbak (reason deleted); prullenbak is begrensd op 200', async () => {
  setup();
  await Store.init({});
  await Store.saveMatch(mk(1, '2025-09-01', { notitie: 'n' }));
  await Store.deleteMatch(1);
  const t = Store.getTrash();
  assert.equal(t[0].reason, 'deleted');
  assert.equal(t[0].match.notitie, 'n');
  const back = await Store.restoreFromTrash(1);
  assert.deepEqual(ids(), [1]);
  assert.equal(back.notitie, 'n');
  for (let i = 0; i < 205; i++) { await Store.saveMatch(mk(1000 + i, '2025-09-01')); await Store.deleteMatch(1000 + i); }
  const trash = Store.getTrash();
  assert.equal(trash.length, 200);
  assert.equal(trash[0].match.id, 1204, 'nieuwste eerst');
});

test('S4: dubbel id in remote array → verwijderen verwijdert alle exemplaren', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01'), mk(7, '2025-09-02'), mk(7, '2025-09-02', { titel: 'dup' })] } });
  setup({ firebase: fb });
  await Store.init({}); await settle();
  await Store.deleteMatch(7); await settle();
  assert.deepEqual(srvIds(fb), [1]);
  assert.deepEqual(ids(), [1]);
  assert.equal(Store.getStatus(), 'synced');
});

test('S5: niet-numeriek string-id → opslaan werkt bestaande bij, geen duplicaat', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk('abc', '2025-09-01')] } });
  setup({ firebase: fb });
  await Store.init({}); await settle();
  const m = Store.getMatches()[0];
  await Store.saveMatch(Object.assign({}, m, { notitie: 'x' })); await settle();
  assert.deepEqual(ids(), ['abc']);
  assert.deepEqual(srvIds(fb), ['abc']);
  assert.equal(fb.server.jo10_matches[0].notitie, 'x');
});

test('S6: schrijven geweigerd (tentative+revert events) → geen transactielus, status error, herstel na herverbinden', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  const origRef = fb.database().ref;
  const listeners = [];
  let deny = true;
  fb.database = () => ({ ref: path => {
    const r = origRef(path);
    if (path !== 'jo10_matches') return r;
    const on = r.on.bind(r);
    const tx = r.transaction.bind(r);
    r.on = (e, cb, err) => { listeners.push(cb); return on(e, cb, err); };
    r.transaction = fn => {
      if (!deny) return tx(fn);
      fb.log.transactions++;
      const tentative = fbNorm(fn(clone(fb.server.jo10_matches)));
      listeners.forEach(cb => cb({ val: () => clone(tentative) }));
      return new Promise((_, rej) => setTimeout(() => {
        listeners.forEach(cb => cb({ val: () => clone(fb.server.jo10_matches) }));
        rej(permErr('jo10_matches'));
      }, 5));
    };
    return r;
  } });
  setup({ firebase: fb, flushTimeoutMs: 50, backoffMs: 1000 });
  await Store.init({}); await settle();
  const saved = await Store.saveMatch(mk(undefined, '2025-09-08', { id: undefined }));
  await new Promise(r => setTimeout(r, 300));
  assert.ok(fb.log.transactions <= 2, `transacties: ${fb.log.transactions}`);
  assert.equal(Store.getStatus(), 'error');
  assert.ok(ids().includes(saved.id), 'lokaal bewaard');
  deny = false;
  fb.setConnected(false);
  fb.setConnected(true);
  await settle(10);
  assert.deepEqual(srvIds(fb), [1, saved.id]);
  assert.equal(Store.getStatus(), 'synced');
});

test('synchrone throw in transaction() → geen unhandled rejection, status error, back-off', async () => {
  unhandled.length = 0;
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  const origRef = fb.database().ref;
  fb.database = () => ({ ref: path => { const r = origRef(path); if (path === 'jo10_matches') r.transaction = () => { fb.log.transactions++; throw new Error('boom'); }; return r; } });
  setup({ firebase: fb, flushTimeoutMs: 50, backoffMs: 1000 });
  await Store.init({}); await settle();
  await Store.saveMatch(mk(2, '2025-09-02'));
  fb.remoteWrite('jo10_matches', [mk(1, '2025-09-01')]);
  fb.remoteWrite('jo10_matches', [mk(1, '2025-09-01'), mk(3, '2025-09-03')]);
  await settle();
  assert.equal(fb.log.transactions, 1);
  assert.equal(Store.getStatus(), 'error');
  assert.equal(unhandled.length, 0);
});

test('S10: namen met . # $ / [ ] → saveMatch weigert; oude ongeldige op wordt in quarantaine gezet en blokkeert de rest niet', async () => {
  assert.equal(Store.validName('Niels'), null);
  for (const bad of ['M.J.', 'a#b', 'a$b', 'a/b', 'a[b', 'a]b', '', '   ']) assert.equal(typeof Store.validName(bad), 'string', bad);
  assert.deepEqual(Store.normalizeSquad({ players: [{ name: 'M.J.' }, { name: '[x]' }, { name: '...' }] }).players.map(p => p.name), ['MJ', 'x']);

  // oude openstaande op (bv. van vóór de validatie) met een ongeldige sleutel
  const badRec = mk(5, '2025-09-05', { periodes: [{ posities: { 'M.J.': 'K', Niels: 'V' }, wissels: [] }] });
  const ls = fakeLS({
    jo10_matches_v1: JSON.stringify([mk(1, '2025-09-01'), badRec]),
    jo10_sync_v2: JSON.stringify({ known: ['1'], ops: { 5: 'put' }, pending: { 5: badRec } }),
  });
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  const origRef = fb.database().ref;
  fb.database = () => ({ ref: path => {
    const r = origRef(path); const tx = r.transaction.bind(r);
    r.transaction = fn => { const out = fn(clone(fb.server[path])); const b = Store._findBadKey(out);
      if (b) throw new Error('transaction failed: Data returned contains an invalid key (' + b + ')'); return tx(fn); };
    return r; } });
  setup({ firebase: fb, localStorage: ls, flushTimeoutMs: 50 });
  await Store.init({}); await settle(10);
  await assert.rejects(Store.saveMatch(mk(undefined, '2025-09-08', { id: undefined, periodes: [{ posities: { 'M.J.': 'K' }, wissels: [] }] })), /Ongeldige naam "M\.J\."/);
  const m1 = Store.getMatches().find(m => m.id === 1);
  await Store.saveMatch(Object.assign({}, m1, { score: { home: 4, away: 2 } }));
  await settle();
  assert.deepEqual(fb.server.jo10_matches[0].score, { home: 4, away: 2 });
  assert.deepEqual(srvIds(fb), [1]);
  assert.deepEqual(Store._state().meta.ops, {});
  assert.ok(Store._state().meta.quarantine[5]);
  assert.ok(ids().includes(5), 'ongeldige match blijft lokaal');
  assert.equal(Store.getStatus(), 'synced');
  fb.remoteWrite('jo10_matches', fb.server.jo10_matches); await settle();
  assert.ok(ids().includes(5));
  assert.deepEqual(Store._state().meta.ops, {});
});

test('wedstrijd zonder periodes of met lege periode wordt geweigerd, zonder lokale wijziging', async () => {
  const ls = setup();
  await Store.init({});
  await assert.rejects(Store.saveMatch({ tegenstander: 'X', datum: '2025-09-01' }), /zonder periodes/);
  await assert.rejects(Store.saveMatch(mk(3, '2025-09-01', { periodes: [{ posities: {}, wissels: ['A'] }] })), /Periode 1 heeft geen opstelling/);
  assert.deepEqual(Store.getMatches(), []);
  assert.equal(ls.data[Config.LS_MATCHES], undefined);
  const ok = await Store.saveMatch(mk(4, '2025-09-01', { periodes: [{ posities: { Arno: 'K' } }] }));
  assert.deepEqual(ok.periodes[0].wissels, [], 'wissels altijd als array');
  assert.deepEqual(JSON.parse(ls.data[Config.LS_MATCHES])[0].periodes[0].wissels, []);
});

test('S8: v1 verwijdert terwijl v2 offline dezelfde match bewerkt → lokale bewerking wint (terug op server)', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01'), mk(2, '2025-09-02'), mk(3, '2025-09-03')] } });
  setup({ firebase: fb });
  await Store.init({}); await settle();
  fb.setConnected(false);
  const m3 = Store.getMatches().find(m => m.id === 3);
  await Store.saveMatch(Object.assign({}, m3, { score: { home: 1, away: 0 } }));
  fb.server.jo10_matches = fbNorm([mk(1, '2025-09-01')]);
  fb.setConnected(true); await settle(20);
  assert.deepEqual(ids(), [1, 3]);
  assert.deepEqual(srvIds(fb), [1, 3]);
  assert.deepEqual(Store.getTrash().map(e => e.match.id), [2]);
  assert.equal(Store.getStatus(), 'synced');
});

// ── tweede trainer: trainers, toeschrijving, wijzigingen van anderen ──────────
test('normalizeSquad: trainers blijven bewaard, rollen genormaliseerd, ongeldige/dubbele namen weg', () => {
  const sq = Store.normalizeSquad({
    players: [{ name: 'Niels' }],
    trainers: [{ name: ' Joris ', role: 'Hoofdtrainer' }, 'Mark', { name: 'mark' }, { name: 'Ki.m' }, { name: '' }, { name: 'Sam', role: 'baas', extra: 1 }],
  });
  assert.deepEqual(sq.trainers, [{ name: 'Joris', role: 'hoofdtrainer' }, { name: 'Mark', role: 'trainer' }, { name: 'Kim', role: 'trainer' }, { name: 'Sam', role: 'trainer', extra: 1 }]);
  assert.equal('trainers' in Store.normalizeSquad({ players: [], trainers: [] }), false, 'lege lijst → veld weg (Firebase bewaart geen lege arrays)');
  assert.equal('trainers' in Store.normalizeSquad({ players: [] }), false);
  // Firebase-object i.p.v. array
  assert.deepEqual(Store.normalizeSquad({ players: [], trainers: { 0: { name: 'Joris', role: 'hoofdtrainer' } } }).trainers, [{ name: 'Joris', role: 'hoofdtrainer' }]);
});

test('normalizeMatch: createdBy/updatedBy/createdAt blijven bewaard; leeg/null → weg', () => {
  const m = Store.normalizeMatch(mk(1, '2026-11-21', { createdBy: 'Joris', updatedBy: ' Mark ', createdAt: '1700000000000' }));
  assert.equal(m.createdBy, 'Joris');
  assert.equal(m.updatedBy, 'Mark');
  assert.equal(m.createdAt, 1700000000000);
  const n = Store.normalizeMatch(mk(1, '2026-11-21', { updatedBy: null, createdBy: '' }));
  assert.equal('updatedBy' in n, false);
  assert.equal('createdBy' in n, false);
});

test('getMe/setMe: naam per toestel, gevalideerd zoals spelersnamen', async () => {
  const ls = setup();
  assert.equal(Store.getMe(), '');
  assert.equal(Store.setMe('Jo/ris'), 'Naam mag geen . # $ / [ ] bevatten');
  assert.equal(Store.getMe(), '');
  assert.equal(Store.setMe('  Joris  '), null);
  assert.equal(Store.getMe(), 'Joris');
  assert.equal(ls.data[Config.LS_ME], 'Joris');
  assert.equal(Store.setMe(''), null);
  assert.equal(Store.getMe(), '');
});

test('saveMatch: createdBy alleen bij aanmaken, updatedBy = trainer van dit toestel', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb });
  Store.setMe('Joris');
  await Store.init({}); await settle();
  const a = await Store.saveMatch(mk(2, '2026-11-21'));
  assert.equal(a.createdBy, 'Joris');
  assert.equal(a.updatedBy, 'Joris');
  assert.ok(a.createdAt > 0);
  await settle();
  // tweede trainer op een ander toestel wijzigt dezelfde wedstrijd
  Store.setMe('Mark');
  const b = await Store.saveMatch(Object.assign({}, Store.getMatches().find(m => m.id === 2), { score: { home: 2, away: 1 } }));
  assert.equal(b.createdBy, 'Joris', 'createdBy blijft');
  assert.equal(b.updatedBy, 'Mark');
  assert.equal(b.createdAt, a.createdAt);
  await settle();
  const srv = fb.server.jo10_matches.find(r => r.id === 2);
  assert.equal(srv.createdBy, 'Joris');
  assert.equal(srv.updatedBy, 'Mark');
  // bestaande (v1-)wedstrijd zonder createdBy krijgt die niet achteraf
  const c = await Store.saveMatch(Store.getMatches().find(m => m.id === 1));
  assert.equal('createdBy' in c, false);
  assert.equal(c.updatedBy, 'Mark');
  // zonder naam: updatedBy niet laten staan van de vorige trainer
  Store.setMe('');
  const d = await Store.saveMatch(Store.getMatches().find(m => m.id === 2));
  assert.equal('updatedBy' in d, false);
  await settle();
  assert.equal('updatedBy' in fb.server.jo10_matches.find(r => r.id === 2), false);
  assert.equal(fb.server.jo10_matches.find(r => r.id === 2).createdBy, 'Joris');
});

test('addTrainer vóór de selectie van de server binnen is: lokaal tonen, daarna samenvoegen zonder spelers te overschrijven', async () => {
  const remoteSquad = { players: [{ name: 'Echt1' }, { name: 'Echt2' }], settings: { periods: 4, minutes: 50 }, trainers: [{ name: 'Joris', role: 'hoofdtrainer' }] };
  const fb = makeFakeFirebase({ initial: { jo10_squad: remoteSquad }, connected: false });
  setup({ firebase: fb });
  await Store.init({}); await settle();
  await Store.addTrainer({ name: 'Mark' });
  assert.deepEqual(Store.getSquad().trainers.map(t => t.name), ['Mark'], 'lokaal zichtbaar');
  assert.equal(fb.log.sets.length, 0, 'nog niets naar de server');
  fb.setConnected(true); await settle(10);
  const srv = fb.server.jo10_squad;
  assert.deepEqual(srv.players.map(p => p.name), ['Echt1', 'Echt2'], 'echte selectie niet overschreven');
  assert.deepEqual(srv.trainers.map(t => t.name), ['Joris', 'Mark']);
  assert.deepEqual(Store.getSquad().trainers.map(t => t.name), ['Joris', 'Mark']);
  assert.deepEqual(Store._state().meta.pendingTrainers, []);
  // nogmaals dezelfde naam (andere hoofdletters): geen dubbele
  await Store.addTrainer('mark'); await settle();
  assert.deepEqual(fb.server.jo10_squad.trainers.map(t => t.name), ['Joris', 'Mark']);
  await assert.rejects(Store.addTrainer('Ma$rk'), /\$/);
});

test('lineupSig: uitslag en doelpunten tellen niet mee, opstelling wel', () => {
  const a = mk(1, '2026-11-21');
  assert.equal(Store.lineupSig(a), Store.lineupSig(Object.assign({}, a, { score: { home: 3, away: 0 }, goals: [{ team: 'home' }], updatedAt: 5 })));
  const b = clone(a); b.periodes[0].posities = { Arno: 'V', Niels: 'K', Boris: 'V', Cor: 'M', Jelle: 'S', Ivo: 'S' };
  assert.notEqual(Store.lineupSig(a), Store.lineupSig(b));
});

test('diffByOthers: nieuw, opstelling, uitslag, verwijderd; eigen wijzigingen en v1-bewerkingen', () => {
  const base = [mk(1, '2026-11-14', { updatedAt: 10, updatedBy: 'Joris' }), mk(2, '2026-11-21', { updatedAt: 10, updatedBy: 'Joris' }), mk(3, '2026-11-28', { updatedAt: 10 })];
  const next = clone(base);
  next[0].score = { home: 1, away: 1 }; next[0].updatedAt = 20; next[0].updatedBy = 'Mark';
  next[1].periodes[0].wissels = ['Benno', 'Gilles']; next[1].updatedAt = 30; next[1].updatedBy = 'joris';   // eigen naam → telt niet
  next.splice(2, 1);
  next.push(mk(4, '2026-12-05', { createdBy: 'Mark', updatedBy: 'Mark', updatedAt: 40 }));
  const d = Store.diffByOthers(base, next, 'Joris');
  assert.deepEqual(d.map(x => [x.kind, x.id, x.by]), [['score', 1, 'Mark'], ['new', 4, 'Mark'], ['deleted', 3, null]]);
  // opstelling gewijzigd door Mark
  const n2 = clone(base); n2[1].periodes[0].posities.Niels = 'M'; n2[1].periodes[0].posities.Cor = 'V'; n2[1].updatedAt = 50; n2[1].updatedBy = 'Mark';
  assert.deepEqual(Store.diffByOthers(base, n2, 'Joris').map(x => [x.kind, x.by, x.match.tegenstander]), [['lineup', 'Mark', 'Team2']]);
  // v1 wijzigt zonder updatedAt bij te werken → oude updatedBy niet gebruiken
  const n3 = clone(base); n3[1].periodes[0].wissels = ['Benno']; n3[1].periodes[0].posities.Gilles = 'S'; delete n3[1].periodes[0].posities.Ivo; n3[1].periodes[0].wissels.push('Ivo');
  assert.deepEqual(Store.diffByOthers(base, n3, 'Mark').map(x => [x.kind, x.by]), [['lineup', null]]);
  // niets gewijzigd
  assert.deepEqual(Store.diffByOthers(base, clone(base), 'Joris'), []);
});

test('geen unhandled rejections in de hele suite', async () => {
  await settle();
  assert.equal(unhandled.length, 0, String(unhandled[0]));
});

// ── beveiliging: teamsleutel, slot, migratie ─────────────────────────────────
const oldWrites = fb => fb.log.writes.filter(p => !p.startsWith('t/'));
const KEY_LS = () => fakeLS({ [Config.LS_KEY]: KEY });

test('teamsleutel uit link/hash/kale sleutel; teamLink; ongeldige invoer', () => {
  assert.equal(Config.parseTeamKey(`https://joris-git.github.io/JO10_Opstelling/#k=${KEY}`), KEY);
  assert.equal(Config.parseTeamKey(`#k=${KEY}`), KEY);
  assert.equal(Config.parseTeamKey(`  ${KEY}\n`), KEY);
  assert.equal(Config.parseTeamKey(`Open deze link: https://x.nl/app/?a=1#k=${KEY}`), KEY);
  assert.equal(Store.parseKey(`https://x.nl/#k=${KEY}`), KEY);
  assert.equal(Config.parseTeamKey('https://x.nl/app/'), null);
  assert.equal(Config.parseTeamKey('#k=kort'), null);
  assert.equal(Config.parseTeamKey(KEY + '-'), null);
  assert.equal(Config.parseTeamKey(''), null);
  assert.equal(Config.parseTeamKey(null), null);
  assert.equal(Config.teamLink('https://x.nl/app/#oud', KEY), `https://x.nl/app/#k=${KEY}`);
  assert.deepEqual(Config.fbPaths(KEY), { base: `t/${KEY}`, matches: `t/${KEY}/matches`, squad: `t/${KEY}/squad`, log: `t/${KEY}/log` });
  assert.deepEqual(Config.fbPaths(''), { base: '', matches: 'jo10_matches', squad: 'jo10_squad', log: null });
  assert.deepEqual(Config.fbPaths('kort'), { base: '', matches: 'jo10_matches', squad: 'jo10_squad', log: null });
});

test('newTeamKey: 24 tekens [A-Za-z0-9], steeds anders', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const k = Store.newTeamKey();
    assert.match(k, /^[A-Za-z0-9]{24}$/);
    seen.add(k);
  }
  assert.equal(seen.size, 200);
});

test('met sleutel: alleen t/{sleutel}/… lezen en schrijven, nooit de oude paden', async () => {
  const fb = makeFakeFirebase({ initial: {
    jo10_matches: [mk(1, '2025-09-01')], jo10_squad: SQUAD,
    [`t/${KEY}/matches`]: [mk(2, '2025-09-02')], [`t/${KEY}/squad`]: SQUAD,
  } });
  setup({ firebase: fb, localStorage: KEY_LS() });
  await Store.init({});
  await settle();
  assert.equal(Store.getKey(), KEY);
  assert.equal(Store.getStatus(), 'synced');
  assert.deepEqual(Store.getMatches().map(m => m.id), [2]);
  await Store.saveMatch(mk(3, '2025-09-03'));
  const sq = Store.getSquad(); sq.players.push({ name: 'Boris' }); await Store.saveSquad(sq);
  await Store.deleteMatch(2);
  await settle();
  assert.deepEqual(fb.server[`t/${KEY}/matches`].map(m => m.id), [3]);
  assert.ok(fb.server[`t/${KEY}/squad`].players.some(p => p.name === 'Boris'));
  assert.deepEqual(oldWrites(fb), []);
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1], 'oude plek onaangeroerd');
  assert.equal(fb.server['jo10_meta/moved'], undefined);
});

test('migratie: actuele server + openstaande lokale ops → t/{sleutel}, controle, omschakelen, marker', async () => {
  // Schrijven naar de oude plek faalt even → de lokale wedstrijd 9 blijft als op staan (niet gesynchroniseerd)
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01'), mk(2, '2025-09-02')], jo10_squad: SQUAD } });
  const ls = setup({ firebase: fb, backoffMs: 60000 });
  await Store.init({});
  await settle();
  fb.setDeny((p, op) => op === 'write' && p === 'jo10_matches');
  await Store.saveMatch(mk(9, '2025-09-09', { notitie: 'nog niet gesynct' }));
  await settle();
  assert.deepEqual(Object.keys(Store._state().meta.ops), ['9']);
  fb.setDeny(null);
  // Een ander toestel schreef net iets dat deze client nog niet zag (alleen op de server)
  fb.server.jo10_matches = fbNorm([mk(1, '2025-09-01'), mk(2, '2025-09-02'), mk(3, '2025-09-03', { byOther: true })]);
  assert.deepEqual(Store.canEnableSecurity(), { ok: true, reason: null });
  fb.log.writes.length = 0;
  const res = await Store.enableSecurity();
  await settle();
  assert.match(res.key, /^[A-Za-z0-9]{24}$/);
  assert.equal(res.matches, 4);
  assert.equal(res.players, 2);
  assert.equal(res.markerOk, true);
  const base = `t/${res.key}`;
  assert.deepEqual(fb.server[`${base}/matches`].map(m => m.id).sort(), [1, 2, 3, 9]);
  assert.equal(fb.server[`${base}/matches`].find(m => m.id === 9).notitie, 'nog niet gesynct');
  assert.deepEqual(fb.server[`${base}/squad`].players.map(p => p.name), ['Niels', 'Arno']);
  assert.ok(fb.log.reads.includes('jo10_matches'), 'vers van de server gelezen');
  assert.ok(fb.log.reads.includes(`${base}/matches`), 'teruggelezen ter controle');
  assert.equal(fb.server['jo10_meta/moved'], true);
  assert.deepEqual(fb.log.writes.filter(p => p !== 'jo10_meta/moved' && !p.startsWith(base)), [], 'alleen nieuwe plek + marker');
  assert.equal(ls.data[Config.LS_KEY], res.key);
  assert.equal(Store.getKey(), res.key);
  assert.equal(Store.needsKey(), false);
  assert.equal(Store.getStatus(), 'synced');
  assert.deepEqual(Store._state().meta.ops, {});
  assert.deepEqual(Store.getMatches().map(m => m.id), [1, 2, 3, 9]);
  // oude gegevens blijven staan
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1, 2, 3]);
  // daarna: alles naar de nieuwe plek, niets meer naar de oude
  fb.log.writes.length = 0;
  await Store.saveMatch(mk(10, '2025-09-10'));
  await settle();
  // (plus regels voor het wijzigingslog, ook alleen op de nieuwe plek)
  assert.deepEqual(fb.log.writes.filter(w => !w.startsWith(`${base}/log/`)), [`${base}/matches`]);
  assert.ok(fb.log.writes.some(w => w.startsWith(`${base}/log/`)));
  assert.ok(fb.server[`${base}/matches`].some(m => m.id === 10));
  // herladen: sleutel blijft, zelfde gegevens, geen reconcile nodig
  Store._setEnv({ firebase: fb, localStorage: ls });
  await Store.init({});
  await settle();
  assert.equal(Store.getKey(), res.key);
  assert.deepEqual(Store.getMatches().map(m => m.id), [1, 2, 3, 9, 10]);
  assert.equal(Store.getTrash().length, 0);
});

test('migratie: regels van stap 1 nog niet gepubliceerd → RULES-fout, niets veranderd', async () => {
  const fb = makeFakeFirebase({ deny: p => p.startsWith('t/'), initial: { jo10_matches: [mk(1, '2025-09-01')], jo10_squad: SQUAD } });
  const ls = setup({ firebase: fb });
  await Store.init({});
  await settle();
  await assert.rejects(Store.enableSecurity(), e => e.code === 'RULES' && /stap 1/.test(e.message));
  assert.equal(Store.getKey(), '');
  assert.equal(ls.data[Config.LS_KEY], undefined);
  assert.equal(fb.server['jo10_meta/moved'], undefined);
  assert.equal(Store.getStatus(), 'synced');
  // gewoon doorwerken op de oude plek
  await Store.saveMatch(mk(2, '2025-09-02'));
  await settle();
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1, 2]);
});

test('migratie: controle (teruglezen) mislukt → VERIFY-fout, geen sleutel', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01'), mk(2, '2025-09-02')], jo10_squad: SQUAD } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  fb.hooks.afterUpdate = paths => { const p = paths.find(x => x.endsWith('/matches')); fb.server[p] = fb.server[p].slice(0, 1); };
  await assert.rejects(Store.enableSecurity(), e => e.code === 'VERIFY');
  assert.equal(Store.getKey(), '');
  assert.equal(fb.server['jo10_meta/moved'], undefined);
});

test('migratie: gegevens die de regels zouden weigeren → DATA-fout met naam van de wedstrijd', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01'), mk(2, '13-09-2025', { tegenstander: 'Rommel' })], jo10_squad: SQUAD } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  fb.log.writes.length = 0;
  await assert.rejects(Store.enableSecurity(), e => e.code === 'DATA' && /Rommel/.test(e.message) && /datum/.test(e.message));
  assert.deepEqual(fb.log.writes, []);
  assert.equal(Store.getKey(), '');
});

test('migratie kan niet zonder verbinding of als hij al aan staat', async () => {
  setup({ firebase: undefined });
  await Store.init({});
  assert.equal(Store.canEnableSecurity().reason, 'offline');
  await assert.rejects(Store.enableSecurity(), e => e.code === 'NOT_READY');
  const fb = makeFakeFirebase({ initial: { [`t/${KEY}/squad`]: SQUAD } });
  setup({ firebase: fb, localStorage: KEY_LS() });
  await Store.init({});
  await settle();
  assert.equal(Store.canEnableSecurity().reason, 'on');
});

test('zonder sleutel, marker moved = true → op slot, schrijft niets (ook geen openstaande ops) naar de oude plek', async () => {
  const pendingRec = mk(5, '2025-09-05');
  const ls = fakeLS({
    jo10_matches_v1: JSON.stringify([mk(1, '2025-09-01'), pendingRec]),
    [Store.LS_META]: JSON.stringify({ known: ['1'], ops: { 5: 'put' }, pending: { 5: pendingRec }, quarantine: {}, squadDirty: true }),
    [Config.LS_SQUAD]: JSON.stringify(SQUAD),
  });
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')], jo10_squad: SQUAD, 'jo10_meta/moved': true } });
  setup({ firebase: fb, localStorage: ls });
  const statuses = [];
  Store.onStatus(s => statuses.push(s));
  await Store.init({});
  await settle();
  assert.equal(Store.getStatus(), 'locked');
  assert.ok(statuses.includes('locked'));
  assert.equal(Store.needsKey(), true);
  assert.equal(Store.lockReason(), 'moved');
  assert.deepEqual(fb.log.writes, []);
  assert.equal(fb.log.transactions, 0);
  // lokale cache en ops blijven bewaard voor na de sleutel
  assert.deepEqual(Store.getMatches().map(m => m.id), [1, 5]);
  assert.equal(Store._state().meta.ops['5'], 'put');
  // lokaal opslaan kan nog, maar gaat nergens heen
  await Store.saveMatch(mk(6, '2025-09-06'));
  await settle();
  assert.deepEqual(fb.log.writes, []);
});

test('zonder sleutel, oude paden geweigerd (stap 2) → op slot', async () => {
  const fb = makeFakeFirebase({ deny: p => p === 'jo10_matches' || p === 'jo10_squad', initial: { 'jo10_meta/moved': true } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  assert.equal(Store.getStatus(), 'locked');
  assert.equal(Store.needsKey(), true);
  // ook als de marker (nog) niet leesbaar/gezet is: geweigerde oude paden = beveiligd
  const fb2 = makeFakeFirebase({ deny: p => p.startsWith('jo10_'), initial: {} });
  setup({ firebase: fb2 });
  await Store.init({});
  await settle();
  assert.equal(Store.lockReason(), 'denied');
  assert.deepEqual(fb2.log.writes, []);
});

test('zonder sleutel, marker niet leesbaar (huidige regels) → werkt zoals vroeger', async () => {
  const fb = makeFakeFirebase({ deny: ['jo10_meta/moved'], initial: { jo10_matches: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb });
  await Store.init({});
  await settle();
  assert.equal(Store.getStatus(), 'synced');
  await Store.saveMatch(mk(2, '2025-09-02'));
  await settle();
  assert.deepEqual(fb.server.jo10_matches.map(m => m.id), [1, 2]);
});

test('teamlink plakken na slot: laadt t/{sleutel}; oude ops alleen als ze nieuwer zijn dan de server', async () => {
  const newer = mk(2, '2025-09-02', { updatedAt: 500, notitie: 'lokaal nieuwer' });
  const older = mk(3, '2025-09-03', { updatedAt: 100, notitie: 'lokaal ouder' });
  const fresh = mk(4, '2025-09-04', { updatedAt: 50, notitie: 'alleen lokaal' });
  const ls = fakeLS({
    jo10_matches_v1: JSON.stringify([mk(1, '2025-09-01'), newer, older, fresh]),
    [Store.LS_META]: JSON.stringify({ known: ['1', '2', '3', '6'], ops: { 2: 'put', 3: 'put', 4: 'put', 1: 'del' }, pending: { 2: newer, 3: older, 4: fresh }, quarantine: {} }),
    [Config.LS_SQUAD]: JSON.stringify(Object.assign({}, SQUAD, { updatedAt: 1 })),
  });
  // de lokale cache had wedstrijd 1 verwijderd (del) — die staat nu nog bij 1 in de cache-array; maakt niet uit
  const fb = makeFakeFirebase({ initial: {
    jo10_matches: [mk(1, '2025-09-01')], 'jo10_meta/moved': true,
    [`t/${KEY}/matches`]: [mk(1, '2025-09-01', { updatedAt: 10 }), mk(2, '2025-09-02', { updatedAt: 200 }), mk(3, '2025-09-03', { updatedAt: 300, notitie: 'server nieuwer' }), mk(7, '2025-09-07')],
    [`t/${KEY}/squad`]: SQUAD,
  } });
  setup({ firebase: fb, localStorage: ls });
  await Store.init({});
  await settle();
  assert.equal(Store.getStatus(), 'locked');
  const r = await Store.useKey(`https://x.nl/app/#k=${KEY}`);
  await settle();
  assert.deepEqual(r, { ok: true, state: 'ok' });
  assert.equal(ls.data[Config.LS_KEY], KEY);
  assert.equal(Store.needsKey(), false);
  assert.equal(Store.getStatus(), 'synced');
  const srv = fb.server[`t/${KEY}/matches`];
  const byId = id => srv.find(m => m.id === id);
  assert.ok(byId(1), 'oude verwijdering niet doorgezet');
  assert.equal(byId(2).notitie, 'lokaal nieuwer');
  assert.equal(byId(3).notitie, 'server nieuwer');
  assert.equal(byId(4).notitie, 'alleen lokaal', 'nieuwe lokale wedstrijd wel doorgezet');
  assert.ok(byId(7));
  assert.ok(Store.getTrash().some(t => t.match.id === 3 && t.reason === 'oud'), 'verouderde lokale versie in de prullenbak');
  assert.deepEqual(Store.getMatches().map(m => m.id), [1, 2, 3, 4, 7]);
  assert.deepEqual(oldWrites(fb), []);
  assert.equal(Store._state().meta.scope, KEY);
});

test('sleutelwissel: lokale selectiewijziging alleen doorzetten als die nieuwer is', async () => {
  for (const [localAt, expectPushed] of [[1, false], [99, true]]) {
    const ls = fakeLS({
      [Config.LS_SQUAD]: JSON.stringify({ players: [{ name: 'Lokaal' }], settings: { periods: 4, minutes: 50 }, updatedAt: localAt }),
      [Store.LS_META]: JSON.stringify({ known: [], ops: {}, pending: {}, quarantine: {}, squadDirty: true }),
      [Config.LS_KEY]: KEY,
    });
    const fb = makeFakeFirebase({ initial: { [`t/${KEY}/squad`]: SQUAD } });
    setup({ firebase: fb, localStorage: ls });
    await Store.init({});
    await settle();
    assert.equal(fb.server[`t/${KEY}/squad`].players[0].name, expectPushed ? 'Lokaal' : 'Niels', `updatedAt ${localAt}`);
    assert.equal(Store.getSquad().players[0].name, expectPushed ? 'Lokaal' : 'Niels');
  }
});

test('onbekende sleutel (team bestaat niet) → niet gebruiken, terug naar vorige toestand', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2025-09-01')], 'jo10_meta/moved': true } });
  const ls = setup({ firebase: fb, keyWaitMs: 500 });
  await Store.init({});
  await settle();
  const r = await Store.useKey('Zz9yXx8wVv7uTt6sRr5qPp4o');
  await settle();
  assert.equal(r.ok, false);
  assert.equal(r.state, 'unknown');
  assert.match(r.error, /onbekend/);
  assert.equal(Store.getKey(), '');
  assert.equal(ls.data[Config.LS_KEY], undefined);
  assert.equal(Store.lockReason(), 'moved');
  assert.deepEqual(fb.log.writes, [], 'geen lege selectie gezaaid onder een verkeerde sleutel');
  const bad = await Store.useKey('geen link');
  assert.equal(bad.state, 'invalid');
});

test('opgeslagen sleutel van een onbekend team → op slot (unknown), niets geschreven', async () => {
  const ls = fakeLS({ [Config.LS_KEY]: KEY, [Config.LS_SQUAD]: JSON.stringify(SQUAD), jo10_matches_v1: JSON.stringify([mk(1, '2025-09-01')]) });
  const fb = makeFakeFirebase({ initial: {} });
  setup({ firebase: fb, localStorage: ls });
  await Store.init({});
  await settle();
  assert.equal(Store.lockReason(), 'unknown');
  assert.equal(Store.getStatus(), 'locked');
  assert.deepEqual(fb.log.writes, []);
});

test('sleutel zonder verbinding: useKey accepteert (timeout), team wordt gecontroleerd zodra online', async () => {
  const fb = makeFakeFirebase({ connected: false, initial: { [`t/${KEY}/squad`]: SQUAD, [`t/${KEY}/matches`]: [mk(1, '2025-09-01')] } });
  setup({ firebase: fb, keyWaitMs: 30 });
  await Store.init({});
  const r = await Store.useKey(KEY);
  assert.deepEqual(r, { ok: true, state: 'timeout' });
  await Store.saveMatch(mk(2, '2025-09-02'));
  fb.setConnected(true);
  await settle(10);
  assert.equal(Store.getStatus(), 'synced');
  assert.deepEqual(fb.server[`t/${KEY}/matches`].map(m => m.id), [1, 2]);
  assert.deepEqual(oldWrites(fb), []);
});

test('checkTeamData: alles wat de app maakt is geldig; rommel wordt benoemd', async () => {
  setup({});
  await Store.init({});
  const full = await Store.saveMatch(mk(1, '2025-09-01', {
    aanwezig: ['Arno', 'Niels'], keepers: ['Arno', null, 'Niels'], goals: [{ team: 'home', minute: 3, by: 'Jelle' }, { team: 'away', minute: null, by: null }],
    notitie: 'x'.repeat(2000), formatie: '2-2-1', format: { formation: { K: 1, V: 2, M: 2, S: 1 } }, score: { home: 2, away: 1 },
  }));
  const six = await Store.saveMatch(Object.assign(mk(2, ''), { periodes: [{ posities: { A: 'K', B: 'V', C: 'V', D: 'M', E: 'S', F: 'S' }, wissels: [] }] }));
  const legacy = { id: '17', titel: 'JO10 vs Oud', datum: '2025-01-01', periodes: [{ posities: { A: 'K' }, subs: ['B'] }], score: null };
  const squad = Store.normalizeSquad(Object.assign({}, SQUAD, { trainers: [{ name: 'Joris', role: 'hoofdtrainer' }] }));
  assert.deepEqual(Store.checkTeamData([full, six, legacy], squad), []);
  assert.deepEqual(Store.checkTeamData([], Store.getSquad()), []);
  const probs = Store.checkTeamData([
    Object.assign({}, full, { datum: '1-9-2025' }),
    { id: 3, tegenstander: 'Leeg', datum: '2025-09-03', periodes: [] },
    Object.assign({}, full, { tegenstander: 'Obj', extra: { a: 1 } }),
  ], { players: [{ name: 'x'.repeat(41) }] });
  assert.equal(probs.length, 4, probs.join(' | '));
  assert.ok(probs.some(p => /datum "1-9-2025"/.test(p)));
  assert.ok(probs.some(p => /Leeg.*geen periodes/.test(p)));
  assert.ok(probs.some(p => /Obj.*onbekend veld extra/.test(p)));
  assert.ok(probs.some(p => /selectie: instellingen ontbreken/.test(p)));
  assert.deepEqual(Store.checkTeamData([], { players: [{ name: 'x'.repeat(41) }], settings: { periods: 4, minutes: 50 } }),
    ['selectie: speler 1: naam ontbreekt of is te lang']);
});

// ── wijzigingslog ───────────────────────────────────────────────────────────
const logOf = fb => Object.keys(fb.server).filter(p => p.startsWith(`t/${KEY}/log/`)).map(p => Object.assign({ id: p.split('/').pop() }, fb.server[p]));

test('describeMatchChange: nieuw, opstelling (afwezig, keepers, aanvoerder), uitslag, notitie, verwijderd', () => {
  const a = mk(1, '2026-12-12', { tegenstander: 'PVCV', aanwezig: ['Arno', 'Niels', 'Boris', 'Cor', 'Jelle', 'Ivo', 'Gilles', 'Benno'], keepers: ['Arno', 'Arno', 'Niels', 'Niels'] });
  assert.deepEqual(Store.describeMatchChange(null, a), [{ kind: 'nieuw', mid: 1, what: 'Opstelling gemaakt tegen PVCV (za 12 dec): 8 spelers' }]);
  const b = Object.assign(JSON.parse(JSON.stringify(a)), { aanwezig: a.aanwezig.filter(n => n !== 'Benno'), keepers: ['Cor', 'Cor', 'Niels', 'Niels'], aanvoerder: 'Ivo' });
  const r = Store.describeMatchChange(a, b);
  assert.equal(r.length, 1);
  assert.equal(r[0].kind, 'opstelling');
  assert.equal(r[0].what, 'Opstelling tegen PVCV (za 12 dec) aangepast: Benno afwezig, keepers Cor, Cor, Niels, Niels, aanvoerder Ivo');
  const c = Object.assign(JSON.parse(JSON.stringify(a)), { periodes: [{ posities: { Arno: 'K', Niels: 'M', Boris: 'V', Cor: 'V', Jelle: 'S', Ivo: 'S' }, wissels: ['Gilles', 'Benno'] }] });
  assert.equal(Store.describeMatchChange(a, c)[0].what, 'Opstelling tegen PVCV (za 12 dec) aangepast: posities gewijzigd');
  const d = Object.assign(JSON.parse(JSON.stringify(a)), { score: { home: 3, away: 2 }, notitie: 'Goed gespeeld', updatedAt: 99 });
  assert.deepEqual(Store.describeMatchChange(a, d).map(x => [x.kind, x.what]), [
    ['uitslag', 'Stand tegen PVCV (za 12 dec): 3-2'], ['notitie', 'Notitie bij PVCV (za 12 dec) aangepast']]);
  assert.deepEqual(Store.describeMatchChange(a, Object.assign({}, a, { updatedAt: 5 })), [], 'alleen tijdstempel → niets');
  assert.deepEqual(Store.describeMatchChange(a, null), [{ kind: 'verwijderd', mid: 1, what: 'Wedstrijd tegen PVCV (za 12 dec) verwijderd' }]);
});

test('describeSquadChange: spelers, naam gewijzigd, inactief, liever niet, trainers, wedstrijdduur', () => {
  const base = { players: [{ name: 'Arno' }, { name: 'Benno' }], settings: { periods: 4, minutes: 50 }, trainers: [{ name: 'Joop', role: 'hoofdtrainer' }] };
  const w = n => Store.describeSquadChange(base, n).map(x => x.what);
  assert.deepEqual(w(Object.assign({}, base, { players: base.players.concat([{ name: 'Cor' }, { name: 'Ivo' }]) })), ['Speler toegevoegd: Cor', 'Speler toegevoegd: Ivo']);
  assert.deepEqual(w(Object.assign({}, base, { players: [{ name: 'Arno' }, { name: 'Bennie' }] })), ['Naam gewijzigd: Benno → Bennie']);
  assert.deepEqual(w(Object.assign({}, base, { players: [{ name: 'Arno', active: false }, { name: 'Benno', avoid: ['S', 'K'] }] })),
    ['Arno op inactief gezet', 'Benno liever niet: keeper, spits']);
  assert.deepEqual(w(Object.assign({}, base, { trainers: [{ name: 'Joop', role: 'hoofdtrainer' }, { name: 'Mark', role: 'trainer' }] })), ['Trainer toegevoegd: Mark']);
  assert.deepEqual(w(Object.assign({}, base, { trainers: [{ name: 'Joop', role: 'trainer' }] })), ['Joop beheert de app niet meer']);
  assert.deepEqual(w(Object.assign({}, base, { trainers: [] })), ['Trainer verwijderd: Joop']);
  assert.deepEqual(w(Object.assign({}, base, { settings: { periods: 2, minutes: 50 } })), ['Wedstrijdduur: 2 periodes, 50 min']);
  assert.deepEqual(w(JSON.parse(JSON.stringify(base))), []);
});

test('logboek: met sleutel naar t/{sleutel}/log, met naam; snel na elkaar = één regel; uitslag bijgewerkt', async () => {
  const fb = makeFakeFirebase({ initial: { [`t/${KEY}/matches`]: [mk(2, '2026-12-05')], [`t/${KEY}/squad`]: SQUAD } });
  const ls = KEY_LS(); ls.setItem(Config.LS_ME, 'Mark');
  setup({ firebase: fb, localStorage: ls });
  await Store.init({}); await settle();
  const m = Store.getMatches()[0];
  await Store.saveMatch(Object.assign({}, m, { aanwezig: ['Arno', 'Niels'] })); await settle();
  await Store.saveMatch(Object.assign({}, Store.getMatches()[0], { aanvoerder: 'Niels' })); await settle();
  let log = logOf(fb);
  assert.equal(log.length, 1, 'twee opstellingswijzigingen binnen 15 min = één regel');
  assert.equal(log[0].by, 'Mark');
  assert.equal(log[0].kind, 'opstelling');
  assert.match(log[0].what, /Team2 \(za 5 dec\) aangepast: Arno en Niels erbij, aanvoerder Niels/);
  await Store.saveMatch(Object.assign({}, Store.getMatches()[0], { score: { home: 1, away: 0 } })); await settle();
  await Store.saveMatch(Object.assign({}, Store.getMatches()[0], { score: { home: 2, away: 0 } })); await settle();
  log = logOf(fb);
  assert.deepEqual(log.filter(e => e.kind === 'uitslag').map(e => e.what), ['Stand tegen Team2 (za 5 dec): 2-0']);
  clock += 20 * 60000;   // later opnieuw aanpassen → nieuwe regel
  await Store.saveMatch(Object.assign({}, Store.getMatches()[0], { aanvoerder: 'Arno' })); await settle();
  assert.equal(logOf(fb).filter(e => e.kind === 'opstelling').length, 2);
  await Store.deleteMatch(2); await settle();
  assert.ok(logOf(fb).some(e => e.kind === 'verwijderd' && e.mid === 2));
  await Store.restoreFromTrash(2); await settle();
  assert.ok(logOf(fb).some(e => e.kind === 'terug' && /teruggezet/.test(e.what)));
  const sq = Store.getSquad(); sq.players.push({ name: 'Boris' }); await Store.saveSquad(sq); await settle();
  assert.ok(logOf(fb).some(e => e.kind === 'speler' && e.what === 'Speler toegevoegd: Boris'));
  assert.deepEqual(Object.keys(JSON.parse(ls.getItem(Config.LS_LOG)).pending), [], 'alles verstuurd');
  // lezen: van de server, nieuwste eerst
  fb.server[`t/${KEY}/log`] = Object.fromEntries(logOf(fb).map(e => [e.id, { t: e.t, by: e.by, kind: e.kind, what: e.what, mid: e.mid }]));
  const r = await Store.getLog();
  assert.equal(r.source, 'server');
  assert.equal(r.entries[0].what, 'Speler toegevoegd: Boris');
  assert.ok(r.entries.every((e, i, a) => !i || a[i - 1].t >= e.t));
});

test('logboek: regels weigeren het pad → lokaal bewaard, sync van wedstrijden gaat gewoon door', async () => {
  const fb = makeFakeFirebase({ initial: { [`t/${KEY}/matches`]: [mk(2, '2026-12-05')], [`t/${KEY}/squad`]: SQUAD },
    deny: (p, mode) => mode === 'write' && p.startsWith(`t/${KEY}/log`) });
  const ls = KEY_LS();
  setup({ firebase: fb, localStorage: ls });
  await Store.init({}); await settle();
  await Store.saveMatch(mk(3, '2026-12-19', { tegenstander: 'Maarssen' })); await settle();
  assert.ok(fb.server[`t/${KEY}/matches`].some(m => m.id === 3));
  assert.equal(Store.getStatus(), 'synced');
  assert.equal(logOf(fb).length, 0);
  const r = await Store.getLog();
  assert.equal(r.denied, true);
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].pending, true);
  assert.equal(r.entries[0].by, '');
  assert.match(r.entries[0].what, /^Opstelling gemaakt tegen Maarssen \(za 19 dec\)/);
});

test('logboek: zonder sleutel alleen lokaal; na het aanzetten van de beveiliging alsnog verstuurd', async () => {
  const fb = makeFakeFirebase({ initial: { jo10_matches: [mk(1, '2026-11-01')], jo10_squad: SQUAD } });
  const ls = setup({ firebase: fb });
  await Store.init({}); await settle();
  await Store.saveMatch(Object.assign({}, Store.getMatches()[0], { score: { home: 4, away: 1 } })); await settle();
  assert.ok(!fb.log.writes.some(w => w.includes('/log')));
  let r = await Store.getLog();
  assert.equal(r.keyless, true);
  assert.equal(r.entries[0].what, 'Stand tegen Team1 (zo 1 nov): 4-1');
  const res = await Store.enableSecurity(); await settle();
  const base = `t/${res.key}/log/`;
  assert.ok(Object.keys(fb.server).some(p => p.startsWith(base) && fb.server[p].kind === 'uitslag'));
  assert.deepEqual(Object.keys(JSON.parse(ls.getItem(Config.LS_LOG)).pending), []);
});
