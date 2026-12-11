// Aanvoerder: rouleerschema (Scheduler.captainPlan), opslag (Store) en deeltekst (IO). Verzonnen namen.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../js/config.js');
const Scheduler = require('../js/scheduler.js');
const Store = require('../js/store.js');
const IO = require('../js/io.js');

const P = ['Arno', 'Benno', 'Boris', 'Cor'];
const m = (datum, aanvoerder) => ({ datum, aanvoerder, periodes: [] });

test('captainPlan: zonder geschiedenis op volgorde, daarna iedereen om de beurt', () => {
  const up = Array.from({ length: 6 }, (_, i) => ({ datum: `2026-12-${10 + i}`, fixed: null, candidates: null }));
  const { plan } = Scheduler.captainPlan({ players: P, history: [], upcoming: up });
  assert.deepEqual(plan, ['Arno', 'Benno', 'Boris', 'Cor', 'Arno', 'Benno']);
});

test('captainPlan: wie het minst vaak aanvoerder was eerst, bij gelijkstand wie het langst geleden was', () => {
  const history = [m('2026-10-01', 'Arno'), m('2026-10-08', 'Benno'), m('2026-10-15', 'Cor'), m('2026-10-22', 'Arno')];
  const { plan, counts } = Scheduler.captainPlan({ players: P, history, upcoming: [{ datum: '2026-11-01' }, { datum: '2026-11-08' }, { datum: '2026-11-15' }] });
  assert.equal(counts.Arno.n, 2);
  assert.equal(counts.Boris.n, 0);
  // Boris nog nooit; dan Benno (1×, 8 okt) vóór Cor (1×, 15 okt); Arno (2×) als laatste
  assert.deepEqual(plan, ['Boris', 'Benno', 'Cor']);
});

test('captainPlan: afwezige speler schuift door en is daarna als eerste aan de beurt', () => {
  const up = [
    { datum: '2026-11-01', candidates: ['Benno', 'Boris', 'Cor'] },   // Arno afwezig
    { datum: '2026-11-08', candidates: null },
  ];
  const { plan } = Scheduler.captainPlan({ players: P, history: [], upcoming: up });
  assert.deepEqual(plan, ['Benno', 'Arno']);
});

test('captainPlan: al gekozen aanvoerders (ook later) tellen vooraf mee', () => {
  const up = [{ datum: '2026-11-01' }, { datum: '2026-11-08', fixed: 'Arno' }];
  const { plan } = Scheduler.captainPlan({ players: P, history: [], upcoming: up });
  assert.deepEqual(plan, ['Benno', 'Arno']);
});

test('captainPlan: onbekende namen (gasten, oud-spelers) tellen niet; lege kandidatenlijst → null', () => {
  const { plan } = Scheduler.captainPlan({ players: P, history: [m('2026-10-01', 'Gast')], upcoming: [{ datum: '2026-11-01', candidates: ['Gast'] }, { datum: '2026-11-02' }] });
  assert.deepEqual(plan, [null, 'Arno']);
});

test('captainPlan: deterministisch en zonder invoer veilig', () => {
  assert.deepEqual(Scheduler.captainPlan({}), { plan: [], counts: {}, order: [] });
  const a = Scheduler.captainPlan({ players: P, history: [m('2026-10-01', 'Cor')], upcoming: [{ datum: 'x' }, { datum: 'y' }] });
  const b = Scheduler.captainPlan({ players: P, history: [m('2026-10-01', 'Cor')], upcoming: [{ datum: 'x' }, { datum: 'y' }] });
  assert.deepEqual(a, b);
});

test('Store: aanvoerder wordt genormaliseerd; leeg → veld weg', () => {
  const base = { id: 1, datum: '2026-11-01', tegenstander: 'PVC', periodes: [{ posities: { Arno: 'K' }, wissels: [] }] };
  assert.equal(Store.normalizeMatch(Object.assign({}, base, { aanvoerder: '  Benno ' })).aanvoerder, 'Benno');
  assert.equal('aanvoerder' in Store.normalizeMatch(Object.assign({}, base, { aanvoerder: '' })), false);
  assert.equal('aanvoerder' in Store.normalizeMatch(base), false);
});

test('Store.lineupSig: zonder aanvoerder gelijk aan vroeger, wijziging van aanvoerder telt als opstellingswijziging', () => {
  const base = { id: 1, datum: '2026-11-01', tegenstander: 'PVC', periodes: [{ posities: { Arno: 'K' }, wissels: [] }] };
  const s0 = Store.lineupSig(base);
  assert.equal(JSON.parse(s0).length, 7);   // zelfde vorm als vóór de aanvoerder (geen valse conflicten)
  const s1 = Store.lineupSig(Object.assign({}, base, { aanvoerder: 'Arno' }));
  const s2 = Store.lineupSig(Object.assign({}, base, { aanvoerder: 'Benno' }));
  assert.notEqual(s0, s1);
  assert.notEqual(s1, s2);
});

test('Store.checkTeamData: aanvoerder is toegestaan (tekst ≤ 100), geen tekst → melding', () => {
  const squad = { players: [{ name: 'Arno', active: true }], settings: { periods: 4, minutes: 50 } };
  const ok = { id: 1, datum: '2026-11-01', periodes: [{ posities: { Arno: 'K' } }], aanvoerder: 'Arno' };
  assert.deepEqual(Store.checkTeamData([ok], squad), []);
  const bad = Object.assign({}, ok, { aanvoerder: { naam: 'Arno' } });
  assert.ok(Store.checkTeamData([bad], squad).some(t => /aanvoerder/.test(t)));
});

test('IO.whatsappText: noemt de aanvoerder (alleen als die er is)', () => {
  const match = { id: 1, datum: '2026-11-01', tegenstander: 'PVC', thuisUit: 'thuis', aanvoerder: 'Benno',
    periodes: [{ posities: { Arno: 'K', Benno: 'V', Boris: 'V', Cor: 'M', Ivo: 'S', Jelle: 'S' }, wissels: [] }] };
  const txt = IO.whatsappText(match, { settings: { minutes: 50 } });
  assert.match(txt.split('\n')[1], /Aanvoerder: Benno/);
  const zonder = IO.whatsappText(Object.assign({}, match, { aanvoerder: undefined }), { settings: { minutes: 50 } });
  assert.doesNotMatch(zonder, /Aanvoerder/);
});

test('Config: vier aanvoerderstaken met moment', () => {
  const C = require('../js/config.js');
  assert.deepEqual(C.CAPTAIN_TASKS.map(t => t.when), ['voor', 'tijdens', 'tijdens', 'na']);
  assert.ok(C.CAPTAIN_TASKS.every(t => t.icon && t.titel && t.tekst));
});

test('captainPlan: begin je zelf bij iemand (eerste aanvoerder), dan gaat de rij vanaf die speler verder en loopt rond', () => {
  const players = ['Arno', 'Benno', 'Boris', 'Cor', 'Gilles', 'Ivo'];
  const up = Array.from({ length: 6 }, (_, i) => ({ datum: `2026-12-${12 + i}` }));
  up[0].fixed = 'Boris';                                    // trainer kiest Boris voor de eerste wedstrijd
  const r = Scheduler.captainPlan({ players, history: [], upcoming: up });
  assert.deepEqual(r.plan, ['Boris', 'Cor', 'Gilles', 'Ivo', 'Arno', 'Benno']);
  assert.deepEqual(r.order, ['Boris', 'Cor', 'Gilles', 'Ivo', 'Arno', 'Benno']);
  // zelfde als Boris al in de geschiedenis staat
  const h = Scheduler.captainPlan({ players, history: [m('2026-12-05', 'Boris')], upcoming: up.slice(1).map(u => ({ datum: u.datum })) });
  assert.deepEqual(h.plan, ['Cor', 'Gilles', 'Ivo', 'Arno', 'Benno']);
});

test('captainPlan: iemand anders kiezen dan het rooster → de overgeslagen speler is daarna aan de beurt, de rest schuift door', () => {
  const players = ['Arno', 'Benno', 'Boris', 'Cor'];
  const history = [m('2026-11-01', 'Arno')];
  // rooster zegt Benno; trainer kiest Cor
  const r = Scheduler.captainPlan({ players, history, upcoming: [{ datum: '2026-11-08', fixed: 'Cor' }, { datum: '2026-11-15' }, { datum: '2026-11-22' }, { datum: '2026-11-29' }] });
  assert.deepEqual(r.plan, ['Cor', 'Benno', 'Boris', 'Arno']);
});
