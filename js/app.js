// JO10 Opstelling — UI-shell, schermen, state en rendering (JO10.App).
// Klassiek script (geen modules). Praat alleen via de API's uit CLAUDE.md met
// JO10.Scheduler / JO10.Store / JO10.IO / JO10.Live en blijft werken (met een
// vriendelijke melding) als een van die modules ontbreekt of een fout gooit.
(function (root) {
  'use strict';
  const JO10 = root.JO10 = root.JO10 || {};
  const doc = root.document;
  if (!doc) { if (typeof module !== 'undefined' && module.exports) module.exports = {}; return; }

  // ═══════════════════════════════════════════════════════════════════
  // Constanten & config
  // ═══════════════════════════════════════════════════════════════════
  const SCREENS = ['start', 'wedstrijd', 'live', 'seizoen', 'team'];
  const UI_KEY = 'jo10_ui_v2';           // alleen UI-voorkeuren (laatste tab, weergave, live-wedstrijd)
  const SESSION_KEY = 'jo10_session_v2'; // sessionStorage: zelfde sessie (herladen) → laatste scherm; nieuw geopend → Start
  const PITCH_ROWS = ['S', 'M', 'V', 'K']; // van boven (aanval) naar onder (keeper)
  const EDIT_CODES = ['K', 'V', 'M', 'S', 'W'];
  const FIELD = ['K', 'V', 'M', 'S'];

  const FALLBACK_CFG = {
    APP_NAME: 'Wisselwijs', TEAM_NAME: 'JO10', MIN_PLAYERS: 4,
    DEFAULT_SQUAD: { players: [], settings: { periods: 4, minutes: 50 } },
    POSITIONS: {
      K: { code: 'K', label: 'Keeper', short: 'K', icon: '🧤', color: '#f59e0b' },
      V: { code: 'V', label: 'Verdediger', short: 'V', icon: '🛡️', color: '#3b82f6' },
      M: { code: 'M', label: 'Middenvelder', short: 'M', icon: '⚙️', color: '#10b981' },
      S: { code: 'S', label: 'Spits', short: 'S', icon: '⚡', color: '#ef4444' },
      W: { code: 'W', label: 'Wissel', short: 'W', icon: '🪑', color: '#94a3b8' },
    },
    FORMATIONS: [
      { id: '2-1-2', label: 'K · 2-1-2', formation: { K: 1, V: 2, M: 1, S: 2 } },
      { id: '2-2-1', label: 'K · 2-2-1', formation: { K: 1, V: 2, M: 2, S: 1 } },
    ],
    DEFAULT_FORMATION: '2-1-2',
    formationFor(n, base) {
      const f = Object.assign({ K: 1, V: 2, M: 1, S: 2 }, base || {});
      while (f.K + f.V + f.M + f.S > Math.max(1, n)) {
        const order = ['S', 'M', 'V'].filter(c => f[c] > 0).sort((a, b) => f[b] - f[a]);
        if (!order.length) break;
        f[order[0]]--;
      }
      return f;
    },
    periodTimes(periods, minutes) {
      const len = minutes / periods; const f = x => String(Math.round(x * 10) / 10).replace('.', ',');
      return Array.from({ length: periods }, (_, i) => `${f(i * len)}–${f((i + 1) * len)} min`);
    },
    LS_MATCHES: 'jo10_matches_v1', LS_SQUAD: 'jo10_squad_v2', LS_DRAFT: 'jo10_draft_v2', LS_THEME: 'jo10_theme', LS_LIVE: 'jo10_live_v2',
    LS_FORMATION: 'jo10_formatie_v2', LS_ME: 'jo10_me_v2',
    TRAINER_ROLES: { hoofdtrainer: 'Trainer', trainer: 'Trainer' },
  };
  const C = () => JO10.Config || FALLBACK_CFG;
  const POS = code => ((C().POSITIONS || FALLBACK_CFG.POSITIONS)[code]) || { code, label: code, icon: '', color: '#94a3b8' };
  const TEAM = () => C().TEAM_NAME || 'JO10';
  const MIN_PLAYERS = () => C().MIN_PLAYERS || 4;

  // ── Formatie (per wedstrijd: '2-1-2' = K-VV-M-SS, '2-2-1' = K-VV-MM-S) ──
  const FORMATIONS = () => C().FORMATIONS || FALLBACK_CFG.FORMATIONS;
  const DEFAULT_FORMATIE = () => C().DEFAULT_FORMATION || FALLBACK_CFG.DEFAULT_FORMATION;
  const isFormatie = id => FORMATIONS().some(f => f.id === id);
  function formationById(id) {
    if (typeof C().formationById === 'function') return C().formationById(id);
    const f = FORMATIONS().find(x => x.id === id) || FORMATIONS().find(x => x.id === DEFAULT_FORMATIE());
    return Object.assign({}, f.formation);
  }
  const formatieId = f => `${f.V | 0}-${f.M | 0}-${f.S | 0}`;
  // Formatie van een opgeslagen wedstrijd (veld `formatie`, anders afgeleid uit de opstelling)
  function matchFormation(m) {
    if (typeof C().matchFormation === 'function') return C().matchFormation(m);
    return m && typeof m.formatie === 'string' ? formationById(m.formatie) : formationById(DEFAULT_FORMATIE());
  }
  const formationFor = (n, base) => (C().formationFor || FALLBACK_CFG.formationFor).call(C(), n, base);
  const fieldCount = f => f.K + f.V + f.M + f.S;
  // Laatst gekozen formatie (standaard voor een nieuwe wedstrijd)
  function lastFormatie() {
    const v = lsGet(C().LS_FORMATION || FALLBACK_CFG.LS_FORMATION);
    return isFormatie(v) ? v : DEFAULT_FORMATIE();
  }
  function formationWords(f) {
    const pl = (n, one, more) => `${n} ${n === 1 ? one : more}`;
    return `keeper, ${pl(f.V, 'verdediger', 'verdedigers')}, ${pl(f.M, 'middenvelder', 'middenvelders')}, ${pl(f.S, 'spits', 'spitsen')}`;
  }

  // ═══════════════════════════════════════════════════════════════════
  // Kleine hulpfuncties
  // ═══════════════════════════════════════════════════════════════════
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"'`]/g, c => ESC[c]);
  const clone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));
  const uniq = a => [...new Set(a)];
  const pad2 = n => String(n).padStart(2, '0');
  const isoOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const todayISO = () => isoOf(new Date());
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const $ = (sel, el) => (el || doc).querySelector(sel);
  const $$ = (sel, el) => Array.from((el || doc).querySelectorAll(sel));
  const sameId = (a, b) => a != null && b != null && String(a) === String(b);
  const randSeed = () => Math.floor(Math.random() * 2147483646) + 1;
  const reducedMotion = () => !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function nextSaturdayISO() { const d = new Date(); d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7)); return isoOf(d); }
  function parseISO(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
  function fmtDate(iso, opts) {
    const d = parseISO(iso); if (!d) return iso || '';
    try { return d.toLocaleDateString('nl-NL', opts || { weekday: 'short', day: 'numeric', month: 'short' }); } catch (e) { return iso; }
  }
  function lsGet(k) { try { return root.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { root.localStorage.setItem(k, v); } catch (e) { /* privémodus / vol */ } }
  function lsJSON(k) { try { return JSON.parse(lsGet(k) || 'null'); } catch (e) { return null; } }
  function scrollIntoView(el) { if (el) el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' }); }
  function nameKey(s) { return String(s || '').trim().toLowerCase(); }

  // ═══════════════════════════════════════════════════════════════════
  // Foutafhandeling & module-toegang
  // ═══════════════════════════════════════════════════════════════════
  const lastErr = {};
  function reportError(e, msg) {
    try { console.error('[JO10]', msg || '', e); } catch (_) { /* */ }
    const key = msg || String(e && e.message);
    const now = Date.now();
    if (lastErr[key] && now - lastErr[key] < 4000) return;
    lastErr[key] = now;
    toast(msg || 'Er ging iets mis. Probeer het nog eens.', 'error');
  }
  // Store weigert ongeldige wedstrijden met een Nederlandse foutmelding: die tonen we letterlijk.
  const errMsg = (e, fallback) => (e && typeof e.message === 'string' && e.message.trim() && !/^(TypeError|ReferenceError)/.test(String(e.name)) ? e.message : fallback);
  const MOD_LABEL = { Scheduler: 'De rekenmodule', Store: 'De opslagmodule', IO: 'De deel- en exportmodule', Live: 'De live-module' };
  function modFn(mod, fn) { const m = JO10[mod]; return m && typeof m[fn] === 'function' ? m[fn].bind(m) : null; }
  function callMod(mod, fn, args, fallback, errMsg) {
    const f = modFn(mod, fn);
    if (!f) { reportError(new Error(`${mod}.${fn} ontbreekt`), `${MOD_LABEL[mod] || mod} is niet geladen.`); return fallback; }
    try { return f.apply(null, args || []); } catch (e) { reportError(e, errMsg || `${MOD_LABEL[mod] || mod} gaf een fout.`); return fallback; }
  }

  // ═══════════════════════════════════════════════════════════════════
  // Datamodel-helpers (defensief lezen)
  // ═══════════════════════════════════════════════════════════════════
  function normPeriod(p) {
    p = p || {};
    const posities = {}; const wissels = [];
    Object.entries(p.posities || {}).forEach(([n, c]) => {
      if (c === 'W') wissels.push(n); else if (FIELD.includes(c)) posities[n] = c;
    });
    (Array.isArray(p.wissels) ? p.wissels : Array.isArray(p.subs) ? p.subs : []).forEach(n => { if (n && !posities[n]) wissels.push(n); });
    return { posities, wissels: uniq(wissels) };
  }
  function localNormMatch(raw) {
    const m = Object.assign({}, raw || {});
    m.periodes = (Array.isArray(m.periodes) ? m.periodes : []).map(normPeriod);
    const s = m.score;
    m.score = s && typeof s === 'object' && s.home !== '' && s.away !== '' && s.home != null && s.away != null &&
      !isNaN(+s.home) && !isNaN(+s.away) ? { home: +s.home, away: +s.away } : null;
    m.thuisUit = m.thuisUit === 'uit' ? 'uit' : 'thuis';
    if (!m.tegenstander && m.titel) { const t = /vs\s+(.+?)\s*(\(|$)/.exec(m.titel); if (t) m.tegenstander = t[1]; }
    return m;
  }
  function normMatch(raw) {
    const f = modFn('Store', 'normalizeMatch');
    let m = null;
    if (f) { try { m = f(raw); } catch (e) { console.warn('[JO10] normalizeMatch', e); } }
    m = localNormMatch(m || raw); // tweede laag: UI rekent op deze vorm
    return m;
  }
  function normSquad(sq) {
    const def = clone(C().DEFAULT_SQUAD || FALLBACK_CFG.DEFAULT_SQUAD);
    sq = sq && typeof sq === 'object' ? sq : def;
    const players = (Array.isArray(sq.players) ? sq.players : def.players).filter(p => p && p.name).map(p => ({
      name: String(p.name),
      active: p.active !== false,
      avoid: Array.isArray(p.avoid) ? p.avoid.filter(c => FIELD.includes(c)) : [],
      aliases: Array.isArray(p.aliases) ? p.aliases.filter(Boolean).map(String) : [],
    }));
    const settings = Object.assign({ periods: 4, minutes: 50 }, def.settings || {}, sq.settings || {});
    settings.periods = [2, 4].includes(+settings.periods) ? +settings.periods : 4;
    settings.minutes = clamp(+settings.minutes || 50, 10, 120);
    const trainers = (Array.isArray(sq.trainers) ? sq.trainers : []).filter(t => t && t.name).map(t => ({
      name: String(t.name), role: t.role === 'hoofdtrainer' ? 'hoofdtrainer' : 'trainer',
    }));
    return Object.assign({}, sq, { players, settings, trainers });
  }
  const byDate = (a, b) => String(a.datum || '').localeCompare(String(b.datum || '')) || (+a.id || 0) - (+b.id || 0);
  function codeOf(per, name) {
    if (!per) return null;
    if (per.posities && per.posities[name]) return per.posities[name];
    return (per.wissels || []).includes(name) ? 'W' : null;
  }
  function setCode(per, name, code) {
    delete per.posities[name];
    per.wissels = per.wissels.filter(n => n !== name);
    if (code === 'W') per.wissels.push(name); else if (code) per.posities[name] = code;
  }
  function namesOf(periodes) {
    const s = [];
    (periodes || []).forEach(p => { Object.keys(p.posities || {}).forEach(n => s.push(n)); (p.wissels || []).forEach(n => s.push(n)); });
    return uniq(s);
  }
  function orderNames(names, order) {
    const idx = new Map((order || []).map((n, i) => [n, i]));
    return names.slice().sort((a, b) => (idx.has(a) ? idx.get(a) : 999) - (idx.has(b) ? idx.get(b) : 999) || a.localeCompare(b));
  }
  function groupByCode(per, order) {
    const g = { K: [], V: [], M: [], S: [], W: [] };
    Object.entries(per.posities || {}).forEach(([n, c]) => { if (g[c]) g[c].push(n); });
    (per.wissels || []).forEach(n => g.W.push(n));
    Object.keys(g).forEach(k => { g[k] = orderNames(g[k], order); });
    return g;
  }
  function resultOf(m) { if (!m || !m.score) return null; const { home: h, away: a } = m.score; return h > a ? 'W' : h < a ? 'V' : 'G'; }
  const RESULT_LABEL = { W: 'Gewonnen', G: 'Gelijk', V: 'Verloren' };
  const RESULT_ICON = { W: '🏆', G: '🤝', V: '😞' };
  function titelOf(tegenstander, thuisUit) {
    return `${TEAM()} vs ${tegenstander || 'Onbekend'} (${thuisUit === 'uit' ? '✈️ Uit' : '🏠 Thuis'})`;
  }
  function periodTimes(n, minutes) {
    try { return (C().periodTimes || FALLBACK_CFG.periodTimes)(n, minutes); } catch (e) { return FALLBACK_CFG.periodTimes(n, minutes); }
  }
  function halvesOf(n) {
    if (n < 2) return [Array.from({ length: n }, (_, i) => i)];
    const mid = Math.ceil(n / 2);
    return [Array.from({ length: mid }, (_, i) => i), Array.from({ length: n - mid }, (_, i) => mid + i)];
  }
  const rangeLabel = idx => (idx.length > 1 ? `P${idx[0] + 1}–P${idx[idx.length - 1] + 1}` : `P${idx[0] + 1}`);

  // ═══════════════════════════════════════════════════════════════════
  // Store-facade (met lokale terugval als JO10.Store ontbreekt)
  // ═══════════════════════════════════════════════════════════════════
  const Local = {
    matches() { const a = lsJSON(C().LS_MATCHES); return Array.isArray(a) ? a.filter(Boolean) : []; },
    writeMatches(a) { lsSet(C().LS_MATCHES, JSON.stringify(a)); },
    squad() { return lsJSON(C().LS_SQUAD) || clone(C().DEFAULT_SQUAD); },
  };
  const St = {
    run(fn, args, fallbackFn) {
      const f = modFn('Store', fn);
      if (f) { try { return f.apply(null, args || []); } catch (e) { reportError(e, 'De opslag gaf een fout — we werken lokaal verder.'); } }
      return fallbackFn ? fallbackFn() : undefined;
    },
    async init(opts) {
      const f = modFn('Store', 'init');
      if (!f) { reportError(new Error('Store ontbreekt'), 'De opslagmodule is niet geladen — alles blijft op dit apparaat.'); return; }
      return f(opts);
    },
    getMatches() {
      const a = St.run('getMatches', [], () => Local.matches());
      return (Array.isArray(a) ? a : []).filter(Boolean).map(localNormMatch).sort(byDate);
    },
    getSquad() { return normSquad(St.run('getSquad', [], () => Local.squad())); },
    activePlayers() {
      const a = St.run('activePlayers', [], null);
      return Array.isArray(a) ? a.slice() : St.getSquad().players.filter(p => p.active).map(p => p.name);
    },
    async saveMatch(m) {
      const f = modFn('Store', 'saveMatch');
      // Store schrijft lokaal synchroon: meteen als "gezien" markeren, zodat de echo van de server
      // niet als wijziging van een andere trainer gemeld wordt.
      if (f) { const p = f(m); markSeen(); logStale(); return p; }
      const list = Local.matches(); const rec = Object.assign({}, m, { updatedAt: Date.now() });
      const i = list.findIndex(x => sameId(x.id, m.id));
      if (i >= 0) list[i] = rec; else list.push(rec);
      Local.writeMatches(list); return rec;
    },
    async deleteMatch(id) {
      const f = modFn('Store', 'deleteMatch');
      if (f) { const p = f(id); markSeen(); logStale(); return p; }
      Local.writeMatches(Local.matches().filter(x => !sameId(x.id, id)));
    },
    async saveSquad(sq) {
      const f = modFn('Store', 'saveSquad');
      if (f) { const p = f(sq); logStale(); return p; }
      lsSet(C().LS_SQUAD, JSON.stringify(Object.assign({}, sq, { updatedAt: Date.now() })));
    },
    getDraft() { return St.run('getDraft', [], () => lsJSON(C().LS_DRAFT)); },
    saveDraft(d) { St.run('saveDraft', [d], () => lsSet(C().LS_DRAFT, JSON.stringify(d))); },
    clearDraft() { St.run('clearDraft', [], () => { try { root.localStorage.removeItem(C().LS_DRAFT); } catch (e) { /* */ } }); },
    getStatus() { return St.run('getStatus', [], () => 'offline') || 'offline'; },
    onStatus(cb) { const f = modFn('Store', 'onStatus'); if (f) { try { f(cb); } catch (e) { console.warn(e); } } },
  };
  // Wijzigingslog verouderd na een eigen opslag of een wijziging van een ander → bij de volgende weergave opnieuw lezen
  function logStale() { if (S.log) S.log.at = 0; }
  const settings = () => St.getSquad().settings;
  const settingsFor = m => Object.assign({}, settings(), { periods: (m && m.periodes && m.periodes.length) || settings().periods });
  // Historie met bijnamen/oude namen omgezet naar de huidige spelersnaam (Team → bijnamen), zodat
  // hernoemen of "ben" ↔ "Benno" de seizoensbalans niet breekt.
  function aliasMap() {
    const map = new Map();
    St.getSquad().players.forEach(p => { map.set(nameKey(p.name), p.name); });
    St.getSquad().players.forEach(p => p.aliases.forEach(a => { if (!map.has(nameKey(a))) map.set(nameKey(a), p.name); }));
    return map;
  }
  function canonMatches(ms) {
    const map = aliasMap();
    const c = n => (typeof n === 'string' && map.get(nameKey(n))) || n;
    return ms.map(m => {
      const out = Object.assign({}, m, {
        periodes: (m.periodes || []).map(per => {
          const posities = {}; Object.entries(per.posities || {}).forEach(([n, code]) => { posities[c(n)] = code; });
          return { posities, wissels: (per.wissels || []).map(c) };
        }),
      });
      if (Array.isArray(m.aanwezig)) out.aanwezig = m.aanwezig.map(c);
      if (Array.isArray(m.keepers)) out.keepers = m.keepers.map(c);
      if (typeof m.aanvoerder === 'string') out.aanvoerder = c(m.aanvoerder);
      if (Array.isArray(m.goals)) out.goals = m.goals.map(g => (g && g.by ? Object.assign({}, g, { by: c(g.by) }) : g));
      return out;
    });
  }
  const historyExcl = id => canonMatches(St.getMatches().filter(m => !sameId(m.id, id)));
  const findMatch = id => St.getMatches().find(m => sameId(m.id, id)) || null;
  // Record zoals de Store het geeft (zonder extra UI-normalisatie) — basis voor patches.
  function rawMatch(id) {
    const a = St.run('getMatches', [], () => Local.matches());
    return (Array.isArray(a) ? a : []).find(m => m && sameId(m.id, id)) || null;
  }
  // Spelersnamen worden Firebase-sleutels (posities): geen . # $ / [ ]
  function nameError(name) {
    const f = modFn('Store', 'validName');
    if (f) { try { const r = f(name); if (r) return String(r); } catch (e) { console.warn(e); } }
    if (!String(name || '').trim()) return 'Naam mag niet leeg zijn.';
    if (/[.#$/[\]]/.test(name)) return 'Een naam mag geen . # $ / [ of ] bevatten.';
    return null;
  }

  // ═══════════════════════════════════════════════════════════════════
  // Trainers: wie ben ik op dit toestel, wie heeft wat gewijzigd
  // ═══════════════════════════════════════════════════════════════════
  function me() {
    const v = St.run('getMe', [], () => lsGet(C().LS_ME || FALLBACK_CFG.LS_ME) || '');
    return typeof v === 'string' ? v : '';
  }
  const isMe = n => !!n && !!me() && nameKey(n) === nameKey(me());
  const trainerList = () => St.getSquad().trainers || [];
  const ROLE_LABEL = r => ((C().TRAINER_ROLES || FALLBACK_CFG.TRAINER_ROLES)[r]) || 'Trainer';
  // Naam na "door": "Mark", of "jou" als het de trainer van dit toestel is
  const whoName = n => (n ? (isMe(n) ? 'jou' : n) : '');
  // Tijdstip kort: "10:32", "gisteren 10:32", "za 21 nov 10:32"
  function whenTxt(ts) {
    const t = +ts; if (!t) return '';
    const d = new Date(t); if (isNaN(d)) return '';
    const time = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
    const iso = isoOf(d); const today = todayISO();
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (iso === today) return time;
    if (iso === isoOf(y)) return `gisteren ${time}`;
    return `${fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
  }
  // Kort, voor lijsten: "door Mark · 10:32" (leeg als niemand bekend is)
  function byShort(m) {
    const by = m && (m.updatedBy || m.createdBy);
    if (!by) return '';
    const w = whenTxt(m.updatedAt);
    return `door ${whoName(by)}${w ? ` · ${w}` : ''}`;
  }
  // Lang, voor detail en editor
  function byLong(m) {
    if (!m) return '';
    const c = m.createdBy, u = m.updatedBy, w = whenTxt(m.updatedAt);
    if (c && u && nameKey(c) !== nameKey(u)) return `Gemaakt door ${whoName(c)} · laatst gewijzigd door ${whoName(u)}${w ? ` · ${w}` : ''}`;
    if (c || u) return `${c ? 'Gemaakt' : 'Laatst gewijzigd'} door ${whoName(c || u)}${w ? ` · ${w}` : ''}`;
    return w ? `Laatst opgeslagen ${w}` : '';
  }
  const capFirst = t => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
  // Handtekening van de opstelling zonder uitslag (Store.lineupSig), voor conflictdetectie
  function lineupSig(m) {
    const f = modFn('Store', 'lineupSig');
    if (f) { try { return f(m); } catch (e) { console.warn(e); } }
    return JSON.stringify([m.datum, m.tegenstander, m.thuisUit, m.aanwezig, m.keepers, m.formatie, m.periodes]);
  }
  // Laatst geziene toestand van alle wedstrijden (om wijzigingen van andere trainers te herkennen)
  function markSeen() { try { S.prevMatches = St.getMatches(); } catch (e) { /* */ } }

  // ═══════════════════════════════════════════════════════════════════
  // State
  // ═══════════════════════════════════════════════════════════════════
  const S = {
    ready: false,
    screen: 'wedstrijd',
    draft: null,
    view: 'veld',          // 'veld' | 'tabel' (schema-weergave)
    sel: null,             // { p, name } geselecteerde speler in het schema
    undo: [],
    genWarnings: [],
    carouselX: {},
    scroll: {},
    season: { sort: 'pct', dir: -1, detailId: null },
    liveMatchId: null,
    liveMounted: null,
    edit: null,            // speler-bewerken in Team
    pendingImport: null,
    shareMatch: null,
    prevMatches: null,     // laatst geziene wedstrijden (meldingen bij wijzigingen van andere trainers)
    editTrainer: null,     // trainer-bewerken in Team
    askMe: false,          // "Wie ben jij?" nog tonen zodra dat kan
    tourHint: false,       // kaartje "Nieuw: rondleiding" op Start (bestaande gebruiker, nog niet gezien)
  };

  function saveUI() {
    lsSet(UI_KEY, JSON.stringify({ screen: S.screen, view: S.view, liveMatchId: S.liveMatchId }));
  }

  // ── Concept (draft) ────────────────────────────────────────────────
  // Formatie telt alleen mee als die afwijkt van de standaard, zodat bestaande concepten (zonder formatie) niet verouderen.
  function sigOf(d) {
    const sig = [d.aanwezig.slice().sort(), d.keepers, d.periods];
    if (d.formatie && d.formatie !== DEFAULT_FORMATIE()) sig.push(d.formatie);
    return JSON.stringify(sig);
  }
  const draftFormation = d => formationById(d.formatie || DEFAULT_FORMATIE());
  // Formatie waarmee het huidige schema gemaakt is (uit de opstelling zelf), zodat de eerlijkheidsscore klopt
  // ook als de trainer net een andere formatie koos en nog niet op "Werk bij" tikte.
  const schemaFormation = d => (d.periodes ? matchFormation({ periodes: d.periodes }) : draftFormation(d));
  function isStale(d) { return !!(d.periodes && d.sig !== sigOf(d)); }
  function hasUnsaved(d) { return !!(d && d.periodes && d.dirty); }
  function keepersValid(d) { return d.keepers.length === d.periods && d.keepers.every(k => k && d.aanwezig.includes(k)); }

  function newDraft() {
    const st = settings();
    const d = {
      datum: todayISO(), tegenstander: '', thuisUit: 'thuis',
      aanwezig: St.activePlayers(), keepers: [], periodes: null, locks: [],
      seed: randSeed(), savedId: null, formatie: lastFormatie(), aanvoerder: '',
      // UI-extra's (lokaal concept, niet in Match)
      periods: st.periods, guests: [], sameKeeper: false, keepersAuto: true, dirty: false, sig: null,
      baseUpdatedAt: null, baseSig: null,   // versie van de opgeslagen wedstrijd waar dit concept op gebaseerd is
    };
    autoKeepers(d);
    return d;
  }
  function restoreDraft() {
    let raw = null;
    try { raw = St.getDraft(); } catch (e) { raw = null; }
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.aanwezig)) return newDraft();
    const st = settings();
    const d = Object.assign(newDraftShell(st), raw);
    d.aanwezig = uniq(d.aanwezig.filter(Boolean).map(String));
    d.guests = Array.isArray(d.guests) ? d.guests : [];
    d.aanvoerder = typeof d.aanvoerder === 'string' ? d.aanvoerder : '';
    d.locks = Array.isArray(d.locks) ? d.locks.filter(l => l && l.player != null && l.period != null) : [];
    d.periodes = Array.isArray(d.periodes) && d.periodes.length ? d.periodes.map(normPeriod) : null;
    // Concept van vóór de formatiekeuze: dat schema is 2-1-2. Onbekende id → afleiden uit het schema.
    if (typeof raw.formatie !== 'string' || !/^\d{1,2}-\d{1,2}-\d{1,2}$/.test(raw.formatie)) {
      d.formatie = d.periodes ? formatieId(matchFormation({ periodes: d.periodes })) : lastFormatie();
    }
    d.periods = d.periodes ? d.periodes.length : ([2, 4].includes(+d.periods) ? +d.periods : st.periods);
    d.keepers = Array.isArray(d.keepers) ? d.keepers.slice(0, d.periods) : [];
    while (d.keepers.length < d.periods) d.keepers.push('');
    if (d.savedId != null && !findMatch(d.savedId)) { d.savedId = null; if (d.periodes) d.dirty = true; }
    if (d.savedId != null && d.baseUpdatedAt == null) {   // concept van vóór de conflictcontrole
      const cur = findMatch(d.savedId);
      d.baseUpdatedAt = +cur.updatedAt || 0; d.baseSig = lineupSig(cur);
    }
    if (d.periodes && !d.sig) d.sig = sigOf(d);
    if (!d.periodes && d.keepersAuto) autoKeepers(d);
    return d;
  }
  function newDraftShell(st) {
    return { datum: todayISO(), tegenstander: '', thuisUit: 'thuis', aanwezig: [], keepers: [], periodes: null, locks: [],
      seed: randSeed(), savedId: null, formatie: lastFormatie(), aanvoerder: '', periods: st.periods, guests: [], sameKeeper: false, keepersAuto: true, dirty: false, sig: null,
      baseUpdatedAt: null, baseSig: null };
  }
  function draftFromMatch(m) {
    const periodes = (m.periodes || []).map(normPeriod);
    const squadOrder = St.getSquad().players.map(p => p.name);
    let aanwezig = Array.isArray(m.aanwezig) && m.aanwezig.length ? m.aanwezig.slice() : orderNames(namesOf(periodes), squadOrder);
    aanwezig = uniq(aanwezig.concat(namesOf(periodes)));
    const keepers = periodes.map((p, i) => (Array.isArray(m.keepers) && m.keepers[i] && p.posities[m.keepers[i]] === 'K')
      ? m.keepers[i] : (Object.keys(p.posities).find(n => p.posities[n] === 'K') || ''));
    const squadNames = new Set(squadOrder);
    const d = {
      datum: m.datum || todayISO(), tegenstander: m.tegenstander || '', thuisUit: m.thuisUit === 'uit' ? 'uit' : 'thuis',
      aanwezig, keepers, periodes: periodes.length ? periodes : null, locks: [], seed: randSeed(), savedId: m.id,
      formatie: formatieId(matchFormation(m)), aanvoerder: typeof m.aanvoerder === 'string' ? m.aanvoerder : '',
      periods: periodes.length || settings().periods, guests: aanwezig.filter(n => !squadNames.has(n)),
      sameKeeper: keepers.length > 1 && keepers.every(k => k && k === keepers[0]), keepersAuto: false, dirty: false, sig: null,
      baseUpdatedAt: +m.updatedAt || 0, baseSig: lineupSig(m),
    };
    d.sig = sigOf(d);
    return d;
  }

  let draftTimer = null;
  function persistDraft(now) {
    clearTimeout(draftTimer);
    const write = () => { try { St.saveDraft(clone(S.draft)); } catch (e) { console.warn(e); } };
    if (now) write(); else draftTimer = setTimeout(write, 250);
  }
  function changed() { if (S.draft.periodes) S.draft.dirty = true; persistDraft(); }

  // ── Samenwerken: is de opgeslagen wedstrijd van dit concept intussen elders gewijzigd? ──
  // Alleen de opstelling telt (uitslag/doelpunten neemt buildMatch toch uit de actuele versie over).
  function remoteConflict(d) {
    if (!d || d.savedId == null || !d.periodes || d.baseUpdatedAt == null) return null;
    const cur = findMatch(d.savedId); if (!cur) return null;
    if ((+cur.updatedAt || 0) <= (+d.baseUpdatedAt || 0)) return null;
    if (d.baseSig && lineupSig(cur) === d.baseSig) return null;
    return { match: cur, by: cur.updatedBy || null, at: cur.updatedAt };
  }
  // Na een remote wijziging: zonder eigen wijzigingen volgt het concept gewoon de nieuwste versie.
  // → 'reloaded' | 'conflict' | null
  function followRemote() {
    const d = S.draft; const c = remoteConflict(d);
    if (!c) return null;
    if (hasUnsaved(d)) return 'conflict';
    S.draft = draftFromMatch(c.match); S.undo = []; S.sel = null; S.genWarnings = [];
    persistDraft(true);
    return 'reloaded';
  }
  const conflictWho = c => (c.by ? (isMe(c.by) ? 'Jij (op een ander toestel)' : c.by) : 'Een andere trainer');
  function conflictHTML() {
    const c = remoteConflict(S.draft);
    if (!c || !hasUnsaved(S.draft)) return '';
    const who = conflictWho(c);
    const w = whenTxt(c.at);
    return `<div class="conflict" role="alert">
      <p class="conflict__msg"><span aria-hidden="true">⚠️</span> <span><b>${esc(who)}</b> ${who.startsWith('Jij') ? 'hebt' : 'heeft'} deze opstelling intussen gewijzigd${w ? ` (${esc(w)})` : ''}. Jij hebt wijzigingen die nog niet zijn opgeslagen.</span></p>
      <div class="conflict__btns">
        <button type="button" class="btn btn--primary btn--sm" data-act="conflict-load">${c.by && !isMe(c.by) ? `Laad versie van ${esc(c.by)}` : 'Laad nieuwe versie'}</button>
        <button type="button" class="btn btn--secondary btn--sm" data-act="conflict-keep">Mijn versie houden</button></div></div>`;
  }
  function renderConflict() {
    const el = $('#w-conflict'); if (!el) return;
    const h = conflictHTML();
    el.innerHTML = h; el.hidden = !h;
  }
  function conflictLoad() {
    const c = remoteConflict(S.draft);
    if (!c) { renderConflict(); return; }
    S.draft = draftFromMatch(c.match); S.undo = []; S.sel = null; S.genWarnings = []; S.carouselX = {};
    persistDraft(true);
    renderWedstrijd();
    toast(`Versie van ${c.by && !isMe(c.by) ? c.by : 'het andere toestel'} geladen`, 'success');
  }
  function conflictKeep() {
    const c = remoteConflict(S.draft);
    if (c) { S.draft.baseUpdatedAt = +c.at || Date.now(); S.draft.baseSig = lineupSig(c.match); persistDraft(true); }
    renderConflict();
    toast('Je houdt je eigen versie. Bij opslaan overschrijf je de andere.', 'info', { ms: 3500 });
  }

  // ── Keepers ────────────────────────────────────────────────────────
  // Aantal periodes op doel dit seizoen (zelfde maat als Scheduler.suggestKeepers gebruikt).

  // ── Aanvoerder (rouleert; verantwoordelijk voor de teamspirit) ───────
  const CAPTAIN_FALLBACK = [
    { icon: '⚡', titel: 'Power moment', when: 'voor', tekst: 'Start de wedstrijd met een power yell in de kring: zo komt de energie erin.' },
    { icon: '📣', titel: 'Positief aanmoedigen', when: 'tijdens', tekst: 'Moedig je teamgenoten aan, ook als er iets misgaat.' },
    { icon: '🎉', titel: 'Vieren', when: 'tijdens', tekst: 'Vier doelpunten en mooie acties samen met het team.' },
    { icon: '🤝', titel: 'Handjes geven', when: 'na', tekst: 'Geef aan het eind het goede voorbeeld: handjes geven aan de tegenstander.' },
  ];
  const captainTasks = () => (Array.isArray(C().CAPTAIN_TASKS) && C().CAPTAIN_TASKS.length ? C().CAPTAIN_TASKS : CAPTAIN_FALLBACK);
  const CBAND = '<span class="cband" aria-hidden="true">C</span>';
  // Actieve spelers op alfabet: de vaste volgorde van het rooster bij gelijkstand
  function captainPlayers() {
    return St.getSquad().players.filter(p => p.active).map(p => p.name).sort((a, b) => a.localeCompare(b, 'nl'));
  }
  // Komende kalenderwedstrijden (met eventuele opgeslagen opstelling) + de rest als geschiedenis
  function captainBase(ms, excludeId) {
    const up = (JO10.Fixtures ? upcomingFixtures(ms) : []).map(f => ({ f, m: fxFn('matchFor', [f, ms], null) }));
    const linked = new Set(up.filter(x => x.m).map(x => String(x.m.id)));
    const history = canonMatches(ms.filter(m => !linked.has(String(m.id)) && !(excludeId != null && sameId(m.id, excludeId))));
    const amap = aliasMap();
    const canon = n => (typeof n === 'string' && amap.get(nameKey(n))) || n;
    const entry = x => ({
      datum: x.f.datum,
      fixed: x.m && typeof x.m.aanvoerder === 'string' && x.m.aanvoerder ? canon(x.m.aanvoerder) : null,
      candidates: x.m && Array.isArray(x.m.aanwezig) && x.m.aanwezig.length ? x.m.aanwezig.map(canon) : null,
    });
    return { up, history, entry };
  }
  function runCaptainPlan(players, history, upcoming) {
    const f = modFn('Scheduler', 'captainPlan');
    if (f) { try { return f({ players, history, upcoming }); } catch (e) { console.warn(e); } }
    return { plan: upcoming.map(u => u.fixed || null), counts: {} };
  }
  // Rooster voor de komende kalenderwedstrijden → { rows: [{ f, m, name, fixed }], counts, queue }
  // queue = volgorde van wie daarna aan de beurt is (ook zonder kalender bruikbaar)
  function captainRota(ms) {
    ms = ms || St.getMatches();
    const players = captainPlayers();
    const { up, history, entry } = captainBase(ms, null);
    const ups = up.map(entry);
    // Het concept dat je nu voorbereidt telt direct mee (ook vóór opslaan): kies je iemand anders, dan schuift het rooster mee.
    const d = S.draft;
    const draftRow = d ? up.findIndex(x => (x.m && d.savedId != null && sameId(x.m.id, d.savedId)) || (!x.m && draftForFixture(x.f))) : -1;
    let draftPick = false;
    if (draftRow >= 0) {
      const sq = new Set(players);
      const cap = d.aanvoerder && d.aanwezig.includes(d.aanvoerder) ? d.aanvoerder : null;
      draftPick = !!cap && cap !== ups[draftRow].fixed;
      ups[draftRow] = { datum: ups[draftRow].datum, fixed: cap || ups[draftRow].fixed, candidates: d.aanwezig.filter(n => sq.has(n)) };
    }
    const res = runCaptainPlan(players, history, ups);
    const rows = up.map((x, i) => ({ f: x.f, m: x.m, name: res.plan[i] || null, fixed: !!ups[i].fixed, draft: i === draftRow && draftPick }));
    const rest = runCaptainPlan(players, history, ups.concat(players.map(() => ({ datum: '9999-12-31', fixed: null, candidates: null })))).plan.slice(ups.length);
    return { rows, counts: res.counts || {}, queue: rest.filter(Boolean), players, draftRow, order: res.order || players };
  }
  function captainForFixture(rota, f) { const r = rota.rows.find(x => x.f.id === f.id); return r ? r.name : null; }
  // Wie is volgens het rooster aan de beurt voor dit concept (uit de aanwezige selectiespelers)
  function captainSuggestion(d) {
    const ms = St.getMatches();
    const players = captainPlayers();
    const set = new Set(players);
    const { up, history, entry } = captainBase(ms, d.savedId);
    let dropped = false;
    const others = up.filter(x => {
      if (x.m && sameId(x.m.id, d.savedId)) return false;
      if (!x.m && !dropped && x.f.datum === d.datum) { dropped = true; return false; }   // de kalenderwedstrijd van dit concept
      return true;
    }).map(entry);
    const mine = { datum: d.datum, fixed: null, candidates: d.aanwezig.filter(n => set.has(n)) };
    const idx = others.findIndex(u => u.datum > d.datum);
    const list = idx < 0 ? others.concat([mine]) : others.slice(0, idx).concat([mine], others.slice(idx));
    const res = runCaptainPlan(players, history, list);
    return res.plan[list.indexOf(mine)] || '';
  }
  // Aanvoerder van het concept: gekozen (en aanwezig), anders volgens het rooster — maar nooit automatisch
  // bij een wedstrijd in het verleden (dan zou het rooster achteraf iemand een beurt geven).
  function draftCaptain(d) {
    if (d.aanvoerder && d.aanwezig.includes(d.aanvoerder)) return { name: d.aanvoerder, auto: false };
    if ((d.datum || todayISO()) < todayISO()) return { name: '', auto: true };
    return { name: captainSuggestion(d), auto: true };
  }
  function captainCounts(ms, excludeId) {
    const out = {};
    canonMatches(ms.filter(m => !(excludeId != null && sameId(m.id, excludeId)))).forEach(m => {
      if (typeof m.aanvoerder === 'string' && m.aanvoerder) out[m.aanvoerder] = (out[m.aanvoerder] || 0) + 1;
    });
    return out;
  }
  function captainTasksHTML(name) {
    const when = { voor: 'Voor de aftrap', tijdens: 'Tijdens de wedstrijd', na: 'Na het laatste fluitsignaal' };
    return `<ul class="ctasks">${captainTasks().map(t => `<li class="ctask"><span class="ctask__icon" aria-hidden="true">${esc(t.icon)}</span>
      <span class="ctask__txt"><b>${esc(t.titel)}</b>${when[t.when] ? ` <small>· ${esc(when[t.when])}</small>` : ''}<span>${esc(t.tekst)}</span></span></li>`).join('')}</ul>`;
  }
  function openCaptainTasks(name) {
    openSheet({
      title: `${CBAND} Taken van de aanvoerder`,
      body: `<p class="sheet__msg">${name ? `<b>${esc(name)}</b> is aanvoerder. ` : ''}De aanvoerder is verantwoordelijk voor de <b>teamspirit</b>.</p>
        ${captainTasksHTML(name)}
        <p class="hint">Iedereen is om de beurt aanvoerder. Het rooster staat bij 📊 Seizoen.</p>`,
      actions: '<button type="button" class="btn btn--primary btn--block" data-act="sheet-close">Top!</button>',
    });
  }
  function captainCardHTML(ms) {
    const rota = captainRota(ms);
    if (!rota.players.length) return '';
    const counts = rota.counts;
    const rows = rota.rows.slice(0, S.capAll ? rota.rows.length : 6).map((r, i) => {
      const d = parseISO(r.f.datum);
      return `<li class="crota__row${i === 0 ? ' is-next' : ''}">
        <span class="mrow__date" aria-hidden="true"><b>${d ? d.getDate() : '?'}</b><small>${d ? esc(d.toLocaleDateString('nl-NL', { month: 'short' })) : ''}</small></span>
        <span class="crota__opp">${r.f.thuisUit === 'uit' ? '✈️' : '🏠'} ${esc(fxShort(r.f))}<small>${esc(fmtDate(r.f.datum, { weekday: 'short', day: 'numeric', month: 'short' }))}</small></span>
        <span class="crota__name">${r.name ? `${CBAND} ${esc(r.name)}` : '<span class="hint">–</span>'}${r.draft ? '<small>gekozen · nog niet opgeslagen</small>' : r.fixed ? '<small>vastgelegd</small>' : ''}</span></li>`;
    }).join('');
    const been = Object.keys(counts).filter(n => counts[n].n > 0).sort((a, b) => counts[b].n - counts[a].n || a.localeCompare(b, 'nl'));
    const notYet = rota.players.filter(n => !(counts[n] && counts[n].n > 0));
    const queue = rota.queue.slice(0, 5);
    return `<div class="card" id="captains">
      <div class="card__head"><h2 class="card__title">${CBAND} Aanvoerder</h2>
        <button type="button" class="link-btn" data-act="captain-tasks">Taken</button></div>
      <p class="hint">De aanvoerder zorgt voor de teamspirit: ⚡ power moment, 📣 aanmoedigen, 🎉 vieren en 🤝 handjes geven. Iedereen is om de beurt.</p>
      ${rota.rows.length ? `<ol class="crota">${rows}</ol>
        ${rota.rows.length > 6 ? `<button type="button" class="link-btn fx-more" data-act="cap-all">${S.capAll ? 'Minder tonen' : `Alle ${rota.rows.length} wedstrijden`}</button>` : ''}
        ${rota.rows.length < 4 && queue.length ? `<p class="crota__queue">Daarna aan de beurt: ${queue.map(esc).join(', ')}${rota.queue.length > 5 ? ', …' : ''}</p>` : ''}`
        : `<p class="crota__queue">Volgende aan de beurt: ${queue.map((n, i) => (i === 0 ? `<b>${esc(n)}</b>` : esc(n))).join(', ')}${rota.queue.length > 5 ? ', …' : ''}</p>`}
      <details class="fx-past"><summary>Wie was al aanvoerder (${been.length})</summary>
        ${been.length ? `<ul class="cbeen">${been.map(n => `<li>${esc(n)} <b>${counts[n].n}×</b></li>`).join('')}</ul>` : '<p class="hint">Nog niemand.</p>'}
        ${notYet.length ? `<p class="hint">Nog niet geweest: ${notYet.map(esc).join(', ')}</p>` : ''}</details>
      <p class="hint">Het rooster begint bij de eerste aanvoerder${rota.order[0] && (been.length || rota.rows.some(r => r.fixed)) ? ` (${esc(rota.order[0])})` : ''} en gaat verder op alfabet; wie het minst vaak aanvoerder was, gaat voor. Kies je in het Wedstrijd-scherm iemand anders, dan past het rooster zich aan: wie werd overgeslagen, is daarna aan de beurt.</p>
    </div>`;
  }
  function captainPickHTML(d) {
    const sug = captainSuggestion(d);
    // Wie zijn daarna aan de beurt (volgens het rooster mét de keuze van dit concept)
    const nextTxt = () => {
      let rota; try { rota = captainRota(); } catch (e) { return ''; }
      if (rota.draftRow < 0) return '';
      const names = rota.rows.slice(rota.draftRow + 1).map(r => r.name).filter(Boolean).concat(rota.queue).slice(0, 3);
      return names.length ? ` Daarna: ${names.map(esc).join(', ')}.` : '';
    };
    const past = (d.datum || todayISO()) < todayISO();
    const valid = d.aanvoerder && d.aanwezig.includes(d.aanvoerder);
    const counts = captainCounts(St.getMatches(), d.savedId);
    const opts = `<option value="">${past ? '— geen aanvoerder —' : sug ? `Volgens rooster: ${esc(sug)}` : '— kies aanvoerder —'}</option>` +
      d.aanwezig.map(n => `<option value="${esc(n)}"${valid && n === d.aanvoerder ? ' selected' : ''}>${esc(n)} · ${counts[n] ? `${counts[n]}× aanvoerder` : 'nog niet geweest'}</option>`).join('');
    let hint = '';
    if (d.aanvoerder && !valid) hint = `<p class="note note--warn">⚠️ ${esc(d.aanvoerder)} is niet aanwezig.${!past && sug ? ` Volgens het rooster wordt <b>${esc(sug)}</b> aanvoerder.` : ''}</p>`;
    else if (!valid && !past && sug) hint = `<p class="hint">💡 <b>${esc(sug)}</b> is aan de beurt (${counts[sug] ? `${counts[sug]}× aanvoerder geweest` : 'nog niet geweest'}).${nextTxt()}</p>`;
    else if (valid && !past && sug && sug !== d.aanvoerder) hint = `<p class="hint">Volgens het rooster was ${esc(sug)} aan de beurt. Het rooster past zich aan.${nextTxt()} <button type="button" class="link-btn" data-act="captain-auto">Rooster volgen</button></p>`;
    else if (valid && !past) hint = `<p class="hint">${nextTxt().trim()}</p>`;
    return `<div class="captain-pick">
      <label class="keeper-row"><span class="keeper-row__label">${CBAND} Aanvoerder</span>
        <select class="input select" data-change="captain">${opts}</select></label>
      ${hint}
      <button type="button" class="link-btn" data-act="captain-tasks">Taken van de aanvoerder ›</button></div>`;
  }

  function keeperCounts(history) {
    const c = {};
    history.forEach(m => (m.periodes || []).forEach(p => Object.entries(p.posities || {}).forEach(([n, code]) => { if (code === 'K') c[n] = (c[n] || 0) + 1; })));
    return c;
  }
  const perTxt = n => `${n} ${n === 1 ? 'periode' : 'periodes'}`;
  function avoidSet(code) { return new Set(St.getSquad().players.filter(p => p.avoid.includes(code)).map(p => p.name)); }
  function suggestKeepersFor(d) {
    const players = d.aanwezig;
    if (!players.length) return Array(d.periods).fill('');
    const f = modFn('Scheduler', 'suggestKeepers');
    if (f) {
      try {
        const r = f({ players: players.slice(), history: historyExcl(d.savedId), squad: St.getSquad(), periods: d.periods });
        if (Array.isArray(r) && r.length && r.every(n => !n || players.includes(n))) {
          const out = r.slice(0, d.periods); while (out.length < d.periods) out.push(out[out.length - 1] || '');
          return out;
        }
      } catch (e) { console.warn('[JO10] suggestKeepers', e); }
    }
    // Terugval: wie het minst gekeept heeft (en K niet vermijdt)
    const counts = keeperCounts(historyExcl(d.savedId)); const avoid = avoidSet('K');
    const ranked = players.slice().sort((a, b) => (avoid.has(a) - avoid.has(b)) || (counts[a] || 0) - (counts[b] || 0) || a.localeCompare(b));
    const halves = halvesOf(d.periods); const out = [];
    halves.forEach((idx, h) => idx.forEach(() => out.push(ranked[Math.min(h, ranked.length - 1)] || '')));
    return out;
  }
  function autoKeepers(d) {
    const sug = suggestKeepersFor(d);
    if (d.sameKeeper) { d.keepers = Array(d.periods).fill(sug[0] || ''); return; }
    d.keepers = Array(d.periods).fill('');
    halvesOf(d.periods).forEach(idx => idx.forEach(i => { d.keepers[i] = sug[idx[0]] || ''; }));
  }
  function ensureKeepers(d) {
    while (d.keepers.length < d.periods) d.keepers.push('');
    d.keepers = d.keepers.slice(0, d.periods);
    if (d.keepersAuto) { autoKeepers(d); return; }
    d.keepers = d.keepers.map(k => (k && d.aanwezig.includes(k) ? k : ''));
  }

  // ═══════════════════════════════════════════════════════════════════
  // Toasts
  // ═══════════════════════════════════════════════════════════════════
  let toastSeq = 0; const toastActions = {};
  const TOAST_ICON = { info: 'ℹ️', success: '✅', warn: '⚠️', error: '❌' };
  function toast(msg, type, opts) {
    type = type || 'info'; opts = opts || {};
    const host = doc.getElementById('toast-root'); if (!host) return;
    const id = ++toastSeq;
    const el = doc.createElement('div');
    el.className = `toast toast--${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.innerHTML = `<span class="toast__icon" aria-hidden="true">${TOAST_ICON[type] || ''}</span><span class="toast__msg">${esc(msg)}</span>` +
      (opts.action ? `<button type="button" class="toast__btn" data-act="toast-action" data-id="${id}">${esc(opts.action.label)}</button>` : '');
    if (opts.action) toastActions[id] = opts.action.fn;
    el.dataset.toast = id;
    host.appendChild(el);
    while (host.children.length > 3) host.removeChild(host.firstChild);
    requestAnimationFrame(() => el.classList.add('is-in'));
    const ms = opts.ms || (type === 'error' ? 5500 : opts.action ? 5000 : 2600);
    setTimeout(() => dismissToast(el, id), ms);
    el.addEventListener('click', e => { if (!e.target.closest('.toast__btn')) dismissToast(el, id); });
  }
  function dismissToast(el, id) {
    delete toastActions[id];
    if (!el.parentNode) return;
    el.classList.remove('is-in');
    setTimeout(() => el.remove(), reducedMotion() ? 0 : 220);
  }
  // "Ongedaan"-toasts horen bij één specifieke wijziging: na een nieuwe wijziging of een undo
  // zou de knop een ándere stap terugdraaien, dus dan weghalen.
  function dismissActionToasts() {
    $$('#toast-root .toast').forEach(el => { if (el.querySelector('.toast__btn')) dismissToast(el, el.dataset.toast); });
  }

  // ═══════════════════════════════════════════════════════════════════
  // Bottom-sheet / dialogen
  // ═══════════════════════════════════════════════════════════════════
  let sheetState = null;
  function openSheet(o) {
    closeSheet(false);
    const host = doc.getElementById('sheet-root'); if (!host) return null;
    const prevFocus = doc.activeElement;
    host.innerHTML = `<div class="sheet-backdrop" data-act="sheet-close"></div>
      <div class="sheet${o.className ? ' ' + o.className : ''}" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
        <div class="sheet__grip" aria-hidden="true"></div>
        <div class="sheet__head"><h2 id="sheet-title" class="sheet__title">${o.title}</h2>
          <button type="button" class="icon-btn" data-act="sheet-close" aria-label="Sluiten">✕</button></div>
        <div class="sheet__body">${o.body || ''}</div>
        ${o.actions ? `<div class="sheet__actions">${o.actions}</div>` : ''}
      </div>`;
    doc.body.classList.add('has-sheet');
    sheetState = { prevFocus, onClose: o.onClose, resolve: null };
    requestAnimationFrame(() => {
      host.classList.add('is-open');
      const f = host.querySelector('[autofocus]') || host.querySelector('.sheet__body button, .sheet__body input, .sheet__actions button');
      if (f) try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); }
    });
    return host.querySelector('.sheet');
  }
  function closeSheet(silent) {
    if (!sheetState) return;
    const st = sheetState; sheetState = null;
    const host = doc.getElementById('sheet-root');
    host.classList.remove('is-open'); host.innerHTML = '';
    doc.body.classList.remove('has-sheet');
    if (!silent) { if (st.resolve) st.resolve(null); if (st.onClose) st.onClose(); }
    if (st.prevFocus && st.prevFocus.isConnected && st.prevFocus.focus) try { st.prevFocus.focus({ preventScroll: true }); } catch (e) { /* */ }
  }
  function confirmDialog(o) {
    return new Promise(resolve => {
      openSheet({
        title: esc(o.title || 'Weet je het zeker?'),
        body: o.message ? `<p class="sheet__msg">${esc(o.message)}</p>` : '',
        actions: `<button type="button" class="btn btn--secondary" data-act="sheet-resolve" data-v="0">${esc(o.cancel || 'Annuleren')}</button>
                  <button type="button" class="btn ${o.danger ? 'btn--danger' : 'btn--primary'}" data-act="sheet-resolve" data-v="1">${esc(o.ok || 'OK')}</button>`,
      });
      if (sheetState) sheetState.resolve = v => resolve(v === true);
      else resolve(false);
    });
  }
  function promptDialog(o) {
    return new Promise(resolve => {
      openSheet({
        title: esc(o.title),
        body: `<form data-form="prompt" class="stack" autocomplete="off">
          <label class="field"><span class="field__label">${esc(o.label || '')}</span>
          <input class="input" name="v" value="${esc(o.value || '')}" placeholder="${esc(o.placeholder || '')}" autocapitalize="words" enterkeyhint="done" maxlength="40" autofocus></label>
          ${o.hint ? `<p class="hint">${esc(o.hint)}</p>` : ''}
          <button type="submit" hidden></button></form>`,
        actions: `<button type="button" class="btn btn--secondary" data-act="sheet-close">Annuleren</button>
                  <button type="button" class="btn btn--primary" data-act="prompt-ok">${esc(o.ok || 'OK')}</button>`,
      });
      if (sheetState) sheetState.resolve = v => resolve(typeof v === 'string' ? v : null);
      else resolve(null);
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // Thema & sync-status
  // ═══════════════════════════════════════════════════════════════════
  const THEME_ICON = { auto: '🌗', light: '☀️', dark: '🌙' };
  const THEME_LABEL = { auto: 'automatisch', light: 'licht', dark: 'donker' };
  function currentTheme() { const t = lsGet(C().LS_THEME); return t === 'light' || t === 'dark' ? t : 'auto'; }
  function applyTheme(t, store) {
    if (t !== 'light' && t !== 'dark') t = 'auto';
    if (t === 'auto') doc.documentElement.removeAttribute('data-theme'); else doc.documentElement.setAttribute('data-theme', t);
    if (store) lsSet(C().LS_THEME, t);
    const b = doc.getElementById('theme-btn');
    if (b) { b.textContent = THEME_ICON[t]; b.setAttribute('aria-label', `Thema: ${THEME_LABEL[t]} (tik om te wisselen)`); b.title = `Thema: ${THEME_LABEL[t]}`; }
    $$('[data-act="set-theme"]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === t)));
  }
  const STATUS_TEXT = {
    offline: 'Offline – alles staat veilig op dit apparaat',
    syncing: 'Synchroniseren…',
    synced: 'Gesynchroniseerd met de cloud',
    error: 'Synchronisatie mislukt – lokaal opgeslagen',
    locked: 'Beveiligd – open de teamlink',
  };
  function showStatus(s) {
    if (!STATUS_TEXT[s]) s = 'offline';
    $$('.sync-dot').forEach(x => { x.dataset.status = s; });
    const el = doc.getElementById('sync-dot'); if (!el) return;
    el.title = STATUS_TEXT[s]; el.setAttribute('aria-label', STATUS_TEXT[s]);
    const t = doc.getElementById('team-sync-text'); if (t) t.textContent = STATUS_TEXT[s];
  }
  function applyPosColors() {
    const r = doc.documentElement.style;
    EDIT_CODES.forEach(c => { const col = POS(c).color; if (col) r.setProperty(`--pos-${c}`, col); });
  }

  // ═══════════════════════════════════════════════════════════════════
  // Navigatie
  // ═══════════════════════════════════════════════════════════════════
  function screenEl(name) { return doc.getElementById(`screen-${name}`); }
  function go(screen, params) {
    params = params || {};
    if (!SCREENS.includes(screen)) screen = 'start';
    const prev = S.screen;
    if (prev !== screen) {
      S.scroll[prev] = root.scrollY || 0;
      if (prev === 'live') unmountLive();
      if (prev === 'wedstrijd') S.sel = null;
      closeSheet(false);
    }
    if (screen === 'wedstrijd' && prev !== 'wedstrijd') closeOldDraft();
    S.screen = screen;
    if (screen === 'live' && params.matchId != null) { if (!sameId(S.liveMatchId, params.matchId)) unmountLive(); S.liveMatchId = params.matchId; }
    if (screen === 'seizoen' && 'matchId' in params) S.season.detailId = params.matchId;
    SCREENS.forEach(n => { const el = screenEl(n); if (el) el.hidden = n !== screen; });
    $$('.tabbar .tab').forEach(t => { if (t.dataset.screen === screen) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
    doc.body.dataset.screen = screen;
    renderScreen(screen);
    setSelbar();
    saveUI();
    if (prev !== screen || params.top) root.scrollTo(0, params.top ? 0 : (S.scroll[screen] || 0));
    if (S.askMe) setTimeout(maybeAskMe, 0);
  }
  function renderScreen(name) {
    const el = screenEl(name); if (!el) return;
    try {
      ({ start: renderStart, wedstrijd: renderWedstrijd, live: renderLive, seizoen: renderSeizoen, team: renderTeam })[name]();
    } catch (e) {
      reportError(e, 'Dit scherm kon niet getekend worden.');
      el.innerHTML = `<div class="container"><div class="card empty"><div class="empty__icon" aria-hidden="true">😕</div>
        <p><b>Oeps, hier ging iets mis.</b></p><p class="hint">${esc(e && e.message)}</p>
        <button type="button" class="btn btn--primary" data-act="reload">Opnieuw laden</button></div></div>`;
    }
  }
  function rerender() { if (S.ready) renderScreen(S.screen); }

  // ═══════════════════════════════════════════════════════════════════
  // Schema-weergave (gedeeld door editor en seizoensdetail)
  // ═══════════════════════════════════════════════════════════════════
  function isLocked(locks, p, name) { return (locks || []).some(l => l.period === p && l.player === name); }
  function chipHTML(name, code, p, o) {
    const locked = isLocked(o.locks, p, name);
    const sel = !!(o.sel && o.sel.p === p && o.sel.name === name);
    const target = !!(o.sel && o.sel.p === p && !sel);
    const cap = !!o.captain && o.captain === name;
    const cls = `pc pc--${code}${sel ? ' is-sel' : ''}${target ? ' is-target' : ''}${locked ? ' is-locked' : ''}${cap ? ' is-captain' : ''}`;
    const inner = `${cap ? '<span class="pc__band" aria-hidden="true">C</span>' : ''}<span class="pc__name">${esc(name)}</span>${locked ? '<span class="pc__lock" aria-hidden="true">🔒</span>' : ''}`;
    if (!o.editable) return `<span class="${cls}" title="${esc(POS(code).label)}${cap ? ' · aanvoerder' : ''}">${inner}${cap ? '<span class="sr-only">, aanvoerder</span>' : ''}</span>`;
    const label = `${name}${cap ? ' (aanvoerder)' : ''}, ${POS(code).label}, periode ${p + 1}${locked ? ', vastgezet' : ''}`;
    return `<button type="button" class="${cls}" data-act="chip" data-p="${p}" data-name="${esc(name)}" aria-pressed="${sel}" aria-label="${esc(label)}">${inner}</button>`;
  }
  function veldHTML(periodes, o) {
    const cards = periodes.map((per, p) => {
      const g = groupByCode(per, o.order);
      const rows = PITCH_ROWS.map(code => `<div class="pitch__row" data-code="${code}">${g[code].map(n => chipHTML(n, code, p, o)).join('')}</div>`).join('');
      const bench = g.W.length ? g.W.map(n => chipHTML(n, 'W', p, o)).join('') : '<span class="bench__none">geen wissels</span>';
      return `<article class="period${o.sel && o.sel.p === p ? ' is-active' : ''}" aria-label="Periode ${p + 1}">
        <header class="period__head"><span class="period__title">Periode ${p + 1}</span><span class="period__time">${esc(o.times[p] || '')}</span></header>
        <div class="pitch"><div class="pitch__lines" aria-hidden="true"><i class="pl-mid"></i><i class="pl-circle"></i><i class="pl-box pl-box--top"></i><i class="pl-box pl-box--bot"></i></div>${rows}</div>
        <div class="bench"><span class="bench__label">🪑 Wissel</span><div class="bench__chips">${bench}</div></div>
        ${o.board != null && p < periodes.length - 1 ? boardLinkHTML(periodes, p, o.board) : ''}
      </article>`;
    }).join('');
    const dots = periodes.length > 1 ? `<div class="carousel-dots" aria-hidden="true">${periodes.map((_, i) => `<span class="dot${i === 0 ? ' is-on' : ''}"></span>`).join('')}</div>` : '';
    return `<div class="periods" style="--np:${periodes.length}" data-carousel="${esc(o.key || 'x')}">${cards}</div>${dots}`;
  }
  function tabelHTML(periodes, o) {
    const names = orderNames(namesOf(periodes), o.order);
    const head = periodes.map((_, p) => `<th scope="col" title="${esc(o.times[p] || '')}">P${p + 1}</th>`).join('');
    const rows = names.map(n => {
      let field = 0, sub = 0;
      const cells = periodes.map((per, p) => {
        const code = codeOf(per, n);
        if (!code) return '<td class="sched__cell"><span class="pb pb--none" aria-label="niet ingedeeld">–</span></td>';
        if (code === 'W') sub++; else field++;
        const locked = isLocked(o.locks, p, n);
        const sel = !!(o.sel && o.sel.p === p && o.sel.name === n);
        const target = !!(o.sel && o.sel.p === p && !sel);
        const cls = `pb pb--${code}${sel ? ' is-sel' : ''}${target ? ' is-target' : ''}${locked ? ' is-locked' : ''}`;
        const inner = `<span class="pb__code">${esc(POS(code).short || code)}</span>${locked ? '<span class="pb__lock" aria-hidden="true">🔒</span>' : ''}`;
        const el = o.editable
          ? `<button type="button" class="${cls}" data-act="chip" data-p="${p}" data-name="${esc(n)}" aria-pressed="${sel}" aria-label="${esc(`${n}, ${POS(code).label}, periode ${p + 1}${locked ? ', vastgezet' : ''}`)}">${inner}</button>`
          : `<span class="${cls}" title="${esc(POS(code).label)}">${inner}</span>`;
        return `<td class="sched__cell${o.sel && o.sel.p === p ? ' is-col' : ''}">${el}</td>`;
      }).join('');
      const cap = !!o.captain && o.captain === n;
      return `<tr${cap ? ' class="is-captain"' : ''}><th scope="row" class="sched__name">${cap ? `${CBAND} ` : ''}${esc(n)}${cap ? '<span class="sr-only"> (aanvoerder)</span>' : ''}</th>${cells}<td class="sched__num">${field}</td><td class="sched__num sched__num--sub">${sub}</td></tr>`;
    }).join('');
    return `<div class="table-wrap"><table class="sched">
      <thead><tr><th scope="col" class="sched__name">Speler</th>${head}<th scope="col" title="Periodes in het veld"><span aria-hidden="true">⚽</span><span class="sr-only">Veld</span></th><th scope="col" title="Periodes wissel"><span aria-hidden="true">🪑</span><span class="sr-only">Wissel</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>${o.board != null && periodes.length > 1 ? boardStripHTML(periodes, o.board) : ''}`;
  }

  // ── Wisselborden: wie gaat eruit, wie komt erin tussen twee periodes ──
  // src = 'draft' (schema in de maak) of het id van een opgeslagen wedstrijd.
  function boardDiff(periodes, i) {
    const f = modFn('Live', 'diffPeriods');
    if (!f || !periodes[i] || !periodes[i + 1]) return null;
    try { return f(periodes[i], periodes[i + 1]); } catch (e) { console.warn('[JO10] diffPeriods', e); return null; }
  }
  function boardSummary(diff) {
    if (!diff) return '';
    if (diff.none) return 'geen wissels';
    const n = diff.swaps.length, m = diff.moves.length;
    return [n ? `${n} wissel${n === 1 ? '' : 's'}` : '', m ? `${m} andere positie${m === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  }
  function boardLinkHTML(periodes, p, src) {
    const diff = boardDiff(periodes, p);
    return `<button type="button" class="board-link" data-act="board" data-src="${esc(src)}" data-i="${p}">
      <span class="board-link__icon" aria-hidden="true">🔁</span><span class="board-link__txt"><b>Wisselbord P${p + 1} → P${p + 2}</b><small>${esc(boardSummary(diff))}</small></span><span aria-hidden="true">›</span></button>`;
  }
  function boardStripHTML(periodes, src) {
    return `<div class="board-strip" role="group" aria-label="Wisselborden">${periodes.slice(0, -1).map((_, p) => {
      const diff = boardDiff(periodes, p);
      return `<button type="button" class="board-chip" data-act="board" data-src="${esc(src)}" data-i="${p}">🔁 P${p + 1}→P${p + 2}<small>${esc(boardSummary(diff))}</small></button>`;
    }).join('')}</div>`;
  }
  function boardPeriodes(src) {
    if (src === 'draft') return S.draft && S.draft.periodes;
    const m = findMatch(src); return m && m.periodes;
  }
  function openBoard(src, i) {
    const periodes = boardPeriodes(src);
    if (!periodes || !periodes[i + 1]) { toast('Dit wisselbord is niet meer beschikbaar.', 'warn'); closeSheet(true); return; }
    const diff = boardDiff(periodes, i);
    if (!diff) { reportError(new Error('diffPeriods ontbreekt'), 'Wisselbord kon niet gemaakt worden.'); return; }
    const m = src === 'draft' ? null : findMatch(src);
    const minutes = (m ? settingsFor(m) : settings()).minutes || 50;
    const at = String(Math.round(minutes / periodes.length * (i + 1) * 10) / 10).replace('.', ',');
    const pos = c => `<span class="sb-pos" style="--pc:${esc(POS(c).color)}">${esc(POS(c).label)}</span>`;
    const rows = diff.swaps.map(sw => `<li class="sb-row">
        <span class="sb-off">${sw.off ? `<span class="sb-arrow sb-arrow--off" aria-hidden="true">▼</span>${esc(sw.off)}` : '<span class="sb-empty">—</span>'}</span>
        <span class="sb-swap" aria-hidden="true">⇄</span>
        <span class="sb-on">${sw.on ? `<span class="sb-arrow sb-arrow--on" aria-hidden="true">▲</span>${esc(sw.on)}` : '<span class="sb-empty">—</span>'}</span>
        ${sw.pos ? pos(sw.pos) : ''}
        <span class="sr-only">${esc(sw.off && sw.on ? `${sw.off} eruit, ${sw.on} erin als ${POS(sw.pos).label}` : sw.on ? `${sw.on} erin` : `${sw.off} eruit`)}</span></li>`).join('');
    const moves = diff.moves.map(mv => `<li class="sb-move"><b>${esc(mv.name)}</b><span>${esc(POS(mv.from).label)} → ${esc(POS(mv.to).label)}</span></li>`).join('');
    const nav = (j, label) => (j >= 0 && j < periodes.length - 1)
      ? `<button type="button" class="btn btn--secondary" data-act="board" data-src="${esc(src)}" data-i="${j}">${label}</button>` : '';
    openSheet({
      title: `🔁 Wisselbord P${i + 1} → P${i + 2}`,
      className: 'sheet--board',
      body: `<div class="sboard" aria-live="polite">
          <div class="sboard__head"><span class="sboard__label">WISSEL</span><span class="sboard__when">na ${esc(at)} min</span></div>
          ${diff.swaps.length ? `<ul class="sboard__rows">${rows}</ul>` : '<p class="sboard__none">Geen wissels — iedereen blijft staan.</p>'}
        </div>
        ${moves ? `<h3 class="sb-sub">Andere positie</h3><ul class="sb-moves">${moves}</ul>` : ''}`,
      actions: `${nav(i - 1, `‹ P${i}→P${i + 1}`)}${nav(i + 1, `P${i + 2}→P${i + 3} ›`)}<button type="button" class="btn btn--primary" data-act="sheet-close">Klaar</button>`,
    });
  }
  function legendHTML() {
    return `<div class="legend" aria-label="Legenda">${EDIT_CODES.map(c => `<span class="legend__item"><span class="pb pb--${c} pb--mini">${esc(POS(c).short || c)}</span>${esc(POS(c).label)}</span>`).join('')}</div>`;
  }
  function viewToggleHTML(view, act) {
    return `<div class="seg seg--sm" role="group" aria-label="Weergave">
      <button type="button" class="seg__btn" data-act="${act}" data-v="veld" aria-pressed="${view === 'veld'}">🏟️ Veld</button>
      <button type="button" class="seg__btn" data-act="${act}" data-v="tabel" aria-pressed="${view === 'tabel'}">📋 Tabel</button></div>`;
  }
  function bindCarousel(scope) {
    $$('.periods[data-carousel]', scope).forEach(car => {
      const key = car.dataset.carousel;
      if (S.carouselX[key]) car.scrollLeft = S.carouselX[key];
      const dots = car.nextElementSibling && car.nextElementSibling.classList.contains('carousel-dots') ? $$('.dot', car.nextElementSibling) : [];
      const update = () => {
        S.carouselX[key] = car.scrollLeft;
        if (!dots.length) return;
        const cards = car.children; if (!cards.length) return;
        const w = cards[0].getBoundingClientRect().width || 1;
        const i = clamp(Math.round(car.scrollLeft / (w + 10)), 0, dots.length - 1);
        dots.forEach((d, j) => d.classList.toggle('is-on', j === i));
      };
      car.addEventListener('scroll', update, { passive: true });
      update();
    });
  }
  function scrollCarouselTo(scope, p) {
    const car = $('.periods[data-carousel]', scope); if (!car || !car.children[p]) return;
    if (car.scrollWidth <= car.clientWidth + 4) return; // grid op desktop
    const target = car.children[p];
    const left = target.offsetLeft - car.offsetLeft - 8;
    if (Math.abs(car.scrollLeft - left) > 20) car.scrollTo({ left, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }

  // ═══════════════════════════════════════════════════════════════════
  // Speelkalender (officiële iCal, via data/kalender.ics)
  // ═══════════════════════════════════════════════════════════════════
  const Cal = { fixtures: [], trainings: [], material: {}, updatedAt: 0, source: '', loading: false, error: '' };
  const CAL_KEY = () => C().LS_CALENDAR || 'jo10_calendar_v2';
  const CAL_SOURCE = { site: 'clubsite (dagelijks automatisch)', club: 'clubsite', file: 'eigen .ics-bestand' };
  function calLoadCache() {
    const c = lsJSON(CAL_KEY());
    if (c && Array.isArray(c.fixtures)) Object.assign(Cal, { fixtures: c.fixtures, trainings: Array.isArray(c.trainings) ? c.trainings : [], updatedAt: +c.updatedAt || 0, source: c.source || '' });
  }
  function calApply(text, source) {
    const F = JO10.Fixtures;
    const r = F.parseICS(text, { team: C().CALENDAR_TEAM });
    r.trainings = typeof F.parseTrainings === 'function' ? F.parseTrainings(text) : [];
    r.ok = r.fixtures.length > 0 || r.trainings.length > 0;
    if (r.ok) {
      Object.assign(Cal, { fixtures: r.fixtures, trainings: r.trainings, updatedAt: Date.now(), source, error: '' });
      lsSet(CAL_KEY(), JSON.stringify({ fixtures: Cal.fixtures, trainings: Cal.trainings, updatedAt: Cal.updatedAt, source }));
    }
    return r;
  }
  async function calRefresh(manual) {
    if (!JO10.Fixtures || typeof root.fetch !== 'function') { Cal.tried = true; return; }
    if (Cal.loading) return;
    // Een eigen geïmporteerd bestand niet stil overschrijven; handmatig vernieuwen mag wel.
    if (!manual && Cal.source === 'file' && Cal.fixtures.length) return;
    Cal.loading = true;
    let r = null, err = '';
    // 1) Eigen site (data/kalender.ics, dagelijks bijgewerkt door GitHub)
    const files = C().CALENDAR_FILES || [C().CALENDAR_FILE];
    const texts = await Promise.all(files.filter(Boolean).map(f => root.fetch(f, { cache: 'no-cache' })
      .then(res => (res.ok ? res.text() : '')).catch(e => { err = e && e.message || String(e); return ''; })));
    const joined = texts.filter(t => /BEGIN:VCALENDAR/i.test(t)).join('\n');
    if (joined) { const rr = calApply(joined, 'site'); if (rr.ok) r = rr; else err = rr.warnings[0] || 'Geen wedstrijden gevonden'; }
    // 2) Reserve: direct bij de clubsite (lukt meestal niet door CORS)
    if (!r && C().CALENDAR_URL) {
      try {
        const res = await root.fetch(C().CALENDAR_URL, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rr = calApply(await res.text(), 'club');
        if (rr.ok) r = rr; else err = rr.warnings[0] || 'Geen wedstrijden gevonden';
      } catch (e) { err = e && e.message || String(e); }
    }
    Cal.loading = false; Cal.tried = true; Cal.error = r ? '' : err;
    if (manual) toast(r ? `📅 Kalender bijgewerkt: ${r.fixtures.length} wedstrijden, ${r.trainings.length} trainingen` : 'Kalender ophalen lukte niet. Importeer het .ics-bestand, of probeer het later nog eens.', r ? 'success' : 'warn', { ms: 4000 });
    if (r || manual) calRerender();
  }
  function calRerender() {
    if (!S.ready || sheetState) return;
    if (S.screen === 'wedstrijd') { if (!isTyping()) renderInfo(); }
    else if (S.screen === 'start') renderStart();
    else if (S.screen === 'seizoen') renderSeizoen();
    else if (S.screen === 'team') { if (!isTyping()) renderTeam(); }
  }
  // Trainingsstof per week (optioneel bestand; ontbreekt het, dan linken we naar de clubpagina)
  async function loadMaterial() {
    const T = C().TRAINING || {};
    if (!T.materialFile || typeof root.fetch !== 'function') return;
    try {
      const res = await root.fetch(T.materialFile, { cache: 'no-cache' });
      if (!res.ok) return;
      const j = await res.json();
      if (j && typeof j.weken === 'object') { Cal.material = j.weken; calRerender(); }
    } catch (e) { /* geen materiaalbestand: prima */ }
  }
  function trainingOpts() {
    const T = C().TRAINING || {};
    return { start: T.seasonStart, weekday: T.weekday == null ? 3 : T.weekday, holidays: T.holidays || [] };
  }
  // Komende reeks-trainingen (woensdag): week, vakantie, tijd/veld uit de kalender, stof
  function upcomingTrainings(n) {
    if (!modFn('Fixtures', 'trainingWeeks')) return [];
    const today = todayISO();
    const until = isoOf(new Date(Date.now() + 1000 * 60 * 60 * 24 * 7 * (n + 8)));
    return fxFn('trainingWeeks', [Object.assign(trainingOpts(), { until })], [])
      .filter(w => w.datum >= today).slice(0, n)
      .map(w => {
        const t = Cal.trainings.find(x => x.datum === w.datum) || null;
        const mat = w.week != null ? (Cal.material[String(w.week)] || null) : null;
        return Object.assign({}, w, { t, mat });
      });
  }
  function trainingRowHTML(w, first) {
    const d = parseISO(w.datum);
    const T = C().TRAINING || {};
    const when = `${fmtDate(w.datum, { weekday: 'short' })}${w.t ? ` ${w.t.tijd}${w.t.eind ? '–' + w.t.eind : ''}` : ''}${w.t && w.t.veld ? ` · veld ${w.t.veld}` : ''}`;
    const title = w.vakantie ? `🏖️ ${w.vakantie}` : `Week ${w.week}${w.mat && w.mat.titel ? ` · ${w.mat.titel}` : ''}`;
    const sub = w.vakantie ? 'telt niet mee in de reeks' : [when, w.mat && w.mat.thema].filter(Boolean).join(' · ');
    const link = !w.vakantie ? ((w.mat && w.mat.link) || T.materialUrl) : '';
    const inner = `<span class="mrow__date" aria-hidden="true"><b>${d ? d.getDate() : '?'}</b><small>${d ? esc(d.toLocaleDateString('nl-NL', { month: 'short' })) : ''}</small></span>
      <span class="mrow__main"><span class="mrow__opp">${esc(title)}</span><span class="mrow__meta">${esc(sub)}</span></span>
      ${link ? `<span class="fx-tag">${first ? 'Trainingsstof ›' : '›'}</span>` : ''}`;
    return link ? `<a class="mrow${w.vakantie ? ' is-off' : ''}" href="${esc(link)}" target="_blank" rel="noopener">${inner}</a>`
      : `<div class="mrow is-off">${inner}</div>`;
  }
  function trainingenHTML() {
    const list = upcomingTrainings(S.trAll ? 12 : 4);
    if (!list.length) return '';
    return `<div class="card"><h2 class="card__title">🏃 Trainingen</h2>
      <div class="mlist">${list.map((w, i) => trainingRowHTML(w, i === 0)).join('')}</div>
      <button type="button" class="link-btn fx-more" data-act="tr-all">${S.trAll ? 'Minder tonen' : 'Meer weken'}</button>
      <p class="hint">Woensdagtraining volgens de trainingsstof van de club (week 1 = ${esc(fmtDate((C().TRAINING || {}).seasonStart || '', { day: 'numeric', month: 'long' }))}). Schoolvakanties (regio Midden) tellen niet mee.</p></div>`;
  }
  async function onCalendarFile(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!JO10.Fixtures) { reportError(new Error('Fixtures ontbreekt'), 'De kalendermodule is niet geladen.'); return; }
    let text = '';
    try { text = await file.text(); } catch (e) { reportError(e, 'Dit bestand kon niet gelezen worden.'); return; }
    const r = calApply(text, 'file');
    if (r.ok) toast(`📅 ${r.fixtures.length} wedstrijden en ${r.trainings.length} trainingen uit ${file.name} ingelezen`, 'success');
    else toast(r.warnings[0] || 'Geen wedstrijden gevonden in dit bestand.', 'warn');
    renderTeam();
  }
  const fxFn = (fn, args, fb) => { const f = modFn('Fixtures', fn); if (!f) return fb; try { return f(...args); } catch (e) { console.warn(e); return fb; } };
  const fxShort = f => fxFn('shortName', [f.tegenstander], f.tegenstander);
  const fxById = id => Cal.fixtures.find(f => String(f.id) === String(id)) || null;
  function fxWhen(f, long) {
    const day = fmtDate(f.datum, long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'short', day: 'numeric', month: 'short' });
    return `${day}${f.tijd ? ` · ${f.tijd}` : ''}`;
  }
  function fxMeta(f) {
    return [f.thuisUit === 'uit' ? '✈️ uit' : '🏠 thuis', f.soort && f.soort !== 'competitie' ? f.soort : '', f.verzamel ? `verzamelen ${f.verzamel}` : '', f.locatie].filter(Boolean).join(' · ');
  }
  function fxApplyToDraft(d, f) {
    d.datum = f.datum; d.tegenstander = fxShort(f); d.thuisUit = f.thuisUit === 'uit' ? 'uit' : 'thuis';
  }
  // Wedstrijd voorbereiden vanuit de kalender (Seizoen → Programma)
  async function fxPlan(id) {
    const f = fxById(id); if (!f) return;
    const existing = fxFn('matchFor', [f, St.getMatches()], null);
    if (existing) { editMatch(existing.id); return; }
    let d = S.draft;
    const fresh = !d.periodes && !d.savedId;
    if (!fresh) {
      if (hasUnsaved(d)) {
        const ok = await confirmDialog({ title: 'Nieuwe wedstrijd?', message: 'Je huidige schema is nog niet opgeslagen. Weggooien en de wedstrijd uit de kalender voorbereiden?', ok: 'Ja', danger: true });
        if (!ok) return;
      }
      d = S.draft = newDraft(); S.undo = []; S.sel = null; S.genWarnings = []; S.carouselX = {};
    }
    fxApplyToDraft(d, f);
    persistDraft(true);
    go('wedstrijd', { top: true });
    toast(`${fxShort(f)} · ${fxWhen(f)} klaargezet`, 'success');
  }

  // ═══════════════════════════════════════════════════════════════════
  // Scherm: Start (eerste scherm: volgende wedstrijd, uitslagen, trainers)
  // ═══════════════════════════════════════════════════════════════════
  // Wedstrijd die live loopt (klok niet afgerond), of null
  function liveRunningId() {
    if (S.liveMatchId == null || !findMatch(S.liveMatchId)) return null;
    const all = lsJSON(C().LS_LIVE || FALLBACK_CFG.LS_LIVE) || {};
    const st = all[String(S.liveMatchId)];
    return st && st.finished ? null : S.liveMatchId;
  }
  function daysUntil(iso) {
    const d = parseISO(iso), t = parseISO(todayISO());
    return d && t ? Math.round((d - t) / 864e5) : null;
  }
  // Komende wedstrijden uit de kalender; een wedstrijd van vandaag met uitslag is al gespeeld.
  function upcomingFixtures(ms) {
    const today = todayISO();
    return fxFn('upcoming', [Cal.fixtures], []).filter(f => {
      if (f.datum !== today) return true;
      const m = fxFn('matchFor', [f, ms], null);
      return !(m && m.score);
    });
  }
  // Is het (niet opgeslagen) concept voor deze kalenderwedstrijd?
  function draftForFixture(f) {
    const d = S.draft;
    if (!d || d.savedId != null || d.datum !== f.datum) return false;
    if (!d.periodes && !d.tegenstander.trim()) return false;
    return !d.tegenstander.trim() || sameOpp(d.tegenstander, fxShort(f)) || sameOpp(d.tegenstander, f.tegenstander);
  }
  function homeStatusHTML(icon, title, sub, mod) {
    return `<div class="home-status${mod ? ` home-status--${mod}` : ''}"><span class="home-status__icon" aria-hidden="true">${icon}</span>
      <span class="home-status__txt"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span></div>`;
  }
  function nextCardHTML(f, ms, rota) {
    const m = fxFn('matchFor', [f, ms], null);
    const cap = rota ? captainForFixture(rota, f) : null;
    const d = S.draft;
    const days = daysUntil(f.datum);
    const chip = days === 0 ? 'Vandaag' : days === 1 ? 'Morgen' : days != null ? `Over ${days} dagen` : '';
    const facts = [
      `<li>${f.thuisUit === 'uit' ? '✈️ Uit' : '🏠 Thuis'}</li>`,
      f.verzamel ? `<li>⏰ Verzamelen <b>${esc(f.verzamel)}</b></li>` : '',
      f.soort && f.soort !== 'competitie' ? `<li>🏆 ${esc(f.soort)}</li>` : '',
      f.locatie ? `<li class="home-facts__loc"><a href="https://www.google.com/maps/search/?api=1&amp;query=${encodeURIComponent(f.locatie)}" target="_blank" rel="noopener">📍 ${esc(f.locatie)}</a></li>` : '',
    ].join('');
    let status, btns;
    if (m) {
      const editing = sameId(d.savedId, m.id) && hasUnsaved(d);
      const n = (Array.isArray(m.aanwezig) && m.aanwezig.length) || namesOf(m.periodes).length;
      const by = byShort(m);
      status = homeStatusHTML('✅', `Opstelling klaar${by ? ` <span class="home-status__by">· ${esc(by)}</span>` : ''}`,
        `${n} spelers · formatie ${esc(formatieId(matchFormation(m)))}${editing ? ' · jij hebt nog niet-opgeslagen wijzigingen' : ''}`, 'ok');
      btns = (editing ? '<button type="button" class="btn btn--secondary btn--lg" data-act="fx-continue">✏️ Verder</button>'
        : `<button type="button" class="btn btn--secondary btn--lg" data-act="go-match" data-id="${esc(m.id)}">Bekijk schema</button>`) +
        `<button type="button" class="btn btn--primary btn--lg" data-act="live-match" data-id="${esc(m.id)}">▶️ Start live</button>`;
    } else if (draftForFixture(f)) {
      status = homeStatusHTML('📝', 'Concept in bewerking', d.periodes ? 'Schema gemaakt, nog niet opgeslagen' : `${d.aanwezig.length} spelers aanwezig · nog geen schema`, 'draft');
      btns = '<button type="button" class="btn btn--primary btn--lg btn-grid__wide" data-act="fx-continue">✏️ Verder met opstelling</button>';
    } else {
      status = homeStatusHTML('⏳', 'Nog geen opstelling', 'Na opslaan zien alle trainers hem meteen.');
      btns = `<button type="button" class="btn btn--primary btn--lg btn-grid__wide" data-act="fx-plan" data-id="${esc(f.id)}">⚡ Maak opstelling</button>`;
    }
    return `<section class="card home-next" aria-labelledby="home-next-opp">
      <div class="home-next__top"><span class="home-kicker">📋 Volgende wedstrijd</span>${chip ? `<span class="home-chip${days === 0 ? ' is-today' : ''}">${esc(chip)}</span>` : ''}</div>
      <h2 class="home-next__opp" id="home-next-opp"><span class="sr-only">Tegen </span>${esc(fxShort(f))}</h2>
      <p class="home-next__when">${esc(fmtDate(f.datum, { weekday: 'long', day: 'numeric', month: 'long' }))}${f.tijd ? ` · <b>${esc(f.tijd)}</b>` : ''}</p>
      <ul class="home-facts">${facts}</ul>
      ${cap ? `<button type="button" class="home-cap" data-act="captain-tasks" data-name="${esc(cap)}">${CBAND}<span>Aanvoerder <b>${esc(cap)}</b></span><small>Taken ›</small></button>` : ''}
      ${status}
      <div class="btn-grid home-next__btns">${btns}</div>
    </section>`;
  }
  function noFixtureCardHTML() {
    const d = S.draft;
    const draftBusy = d && (d.periodes || d.tegenstander.trim()) && !(d.savedId != null && !d.dirty);
    const txt = Cal.loading || !Cal.tried ? 'Kalender laden…' : Cal.fixtures.length ? 'Geen komende wedstrijden in de speelkalender.' : 'De speelkalender is nog niet geladen.';
    return `<section class="card home-next">
      <div class="home-next__top"><span class="home-kicker">📋 Volgende wedstrijd</span></div>
      <p class="hint">${esc(txt)}</p>
      ${draftBusy ? homeStatusHTML('📝', `Concept in bewerking${d.tegenstander.trim() ? ` · ${esc(d.tegenstander.trim())}` : ''}`, esc(fmtDate(d.datum, { weekday: 'long', day: 'numeric', month: 'long' })), 'draft') : ''}
      <div class="btn-col">
        ${draftBusy ? '<button type="button" class="btn btn--primary btn--lg btn--block" data-act="fx-continue">✏️ Verder met opstelling</button>'
          : '<button type="button" class="btn btn--primary btn--lg btn--block" data-act="home-new">⚡ Nieuwe opstelling</button>'}
        ${JO10.Fixtures && !Cal.fixtures.length ? `<button type="button" class="btn btn--ghost btn--block" data-act="cal-refresh"${Cal.loading ? ' disabled' : ''}>🔄 Kalender ophalen</button>` : ''}
      </div></section>`;
  }
  function liveCardHTML() {
    const id = liveRunningId(); if (id == null) return '';
    const m = findMatch(id);
    const sc = m.score ? ` <b class="home-live__score">${m.score.home}–${m.score.away}</b>` : '';
    return `<div class="card card--accent home-live"><p><b>⏱️ Live bezig</b> · ${esc(m.tegenstander || 'Onbekend')}${sc}</p>
      <button type="button" class="btn btn--primary btn--block btn--lg" data-act="live-match" data-id="${esc(id)}">Terug naar live</button></div>`;
  }
  function nextTraining() {
    const today = todayISO();
    const d = new Date(); const nowT = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const t = (Cal.trainings || []).find(x => x && (x.datum > today || (x.datum === today && (x.eind || x.tijd || '99:99') > nowT)));
    if (!t) return null;
    const wk = fxFn('trainingWeekOf', [t.datum, trainingOpts()], null);
    const week = wk && wk.week != null ? wk.week : null;
    return { t, week, mat: week != null ? (Cal.material[String(week)] || null) : null };
  }
  function laterHTML(list, ms, rota) {
    const tr = nextTraining();
    if (!list.length && !tr) return '';
    const rows = list.map(f => {
      const m = fxFn('matchFor', [f, ms], null);
      const d = parseISO(f.datum);
      return `<button type="button" class="mrow mrow--compact" data-act="${m ? 'go-match' : 'fx-plan'}" data-id="${esc(m ? m.id : f.id)}">
        <span class="mrow__date" aria-hidden="true"><b>${d ? d.getDate() : '?'}</b><small>${d ? esc(d.toLocaleDateString('nl-NL', { month: 'short' })) : ''}</small></span>
        <span class="mrow__main"><span class="mrow__opp">${f.thuisUit === 'uit' ? '✈️' : '🏠'} ${esc(fxShort(f))}</span>
          <span class="mrow__meta">${esc(fmtDate(f.datum, { weekday: 'short' }) + (f.tijd ? ' ' + f.tijd : ''))}${(() => { const c = rota && captainForFixture(rota, f); return c ? ` · <span class="mrow__cap">${CBAND} ${esc(c)}</span>` : ''; })()}</span></span>
        <span class="fx-tag${m ? ' fx-tag--ok' : ''}">${m ? '✓ klaar' : 'Opstelling ›'}</span></button>`;
    }).join('');
    let trRow = '';
    if (tr) {
      const d = parseISO(tr.t.datum); const T = C().TRAINING || {};
      const link = tr.week != null ? ((tr.mat && tr.mat.link) || T.materialUrl || '') : '';
      const title = `Training${tr.week != null ? ` · week ${tr.week}` : ''}${tr.mat && tr.mat.titel ? ` · ${tr.mat.titel}` : ''}`;
      const meta = [`${fmtDate(tr.t.datum, { weekday: 'short' })} ${tr.t.tijd}${tr.t.eind ? '–' + tr.t.eind : ''}`, tr.t.veld ? `veld ${tr.t.veld}` : ''].filter(Boolean).join(' · ');
      const inner = `<span class="mrow__date mrow__date--tr" aria-hidden="true"><b>${d ? d.getDate() : '?'}</b><small>${d ? esc(d.toLocaleDateString('nl-NL', { month: 'short' })) : ''}</small></span>
        <span class="mrow__main"><span class="mrow__opp">🏃 ${esc(title)}</span><span class="mrow__meta">${esc(meta)}</span></span>
        ${link ? '<span class="fx-tag">Stof ›</span>' : ''}`;
      trRow = link ? `<a class="mrow mrow--compact" href="${esc(link)}" target="_blank" rel="noopener">${inner}</a>` : `<div class="mrow mrow--compact">${inner}</div>`;
    }
    return `<div class="card"><div class="card__head"><h2 class="card__title">📅 Daarna</h2>
        <button type="button" class="link-btn" data-act="go" data-screen="seizoen">Programma ›</button></div>
      <div class="mlist">${rows}${trRow}</div></div>`;
  }
  function playedHTML(ms) {
    const today = todayISO();
    const list = ms.filter(m => m.score || (m.datum && m.datum < today)).sort(byDate).reverse().slice(0, 5);
    const scored = ms.filter(m => m.score);
    const rec = { W: 0, G: 0, V: 0 }; scored.forEach(m => { rec[resultOf(m)]++; });
    return `<div class="card"><div class="card__head"><h2 class="card__title">📊 Gespeelde wedstrijden</h2>
        ${scored.length ? `<span class="home-rec" aria-label="${rec.W} gewonnen, ${rec.G} gelijk, ${rec.V} verloren"><span class="c-W">${rec.W}</span>-<span class="c-G">${rec.G}</span>-<span class="c-V">${rec.V}</span></span>` : ''}</div>
      ${list.length ? `<div class="mlist">${list.map(m => matchRowHTML(m, 'go-match')).join('')}</div>
        <button type="button" class="link-btn fx-more" data-act="go" data-screen="seizoen">Alle wedstrijden ›</button>`
        : '<p class="hint">Nog geen gespeelde wedstrijden. Na de wedstrijd staat de uitslag hier.</p>'}</div>`;
  }
  function trainersCardHTML() {
    const tl = trainerList();
    const names = tl.map(t => `<span class="tchip${isMe(t.name) ? ' is-me' : ''}">${esc(t.name)}${isMe(t.name) ? ' <small>jij</small>' : ''}</span>`).join('');
    return `<div class="card home-team"><h2 class="card__title">🤝 Samen coachen</h2>
      ${tl.length ? `<div class="tchips">${names}</div>` : '<p class="hint">Nog geen trainers ingesteld.</p>'}
      ${tl.length < 2 ? '<button type="button" class="btn btn--secondary btn--block home-team__btn" data-act="invite">📲 Tweede trainer uitnodigen</button>' : ''}
      <p class="hint">${me() ? `Op dit toestel ben je <b>${esc(me())}</b>. ` : ''}Alle trainers zien en bewerken dezelfde opstellingen; bij elke wijziging staat wie het deed.
        ${me() ? '' : '<button type="button" class="link-btn" data-act="me-change">Wie ben jij?</button>'}</p></div>`;
  }
  function renderStart() {
    const el = screenEl('start');
    const ms = St.getMatches();
    const up = upcomingFixtures(ms);
    let rota = null; try { rota = captainRota(ms); } catch (e) { console.warn(e); }
    const name = me();
    el.innerHTML = `<div class="container">
      <div class="page-head home-head"><h1 class="page-title">${name ? `Hoi ${esc(name)} 👋` : 'Welkom 👋'}</h1>
        <p class="hint">${esc(C().CALENDAR_TEAM || TEAM())}</p></div>
      ${liveCardHTML()}
      ${tourHintHTML()}
      ${up.length ? nextCardHTML(up[0], ms, rota) : noFixtureCardHTML()}
      ${laterHTML(up.slice(1, 4), ms, rota)}
      ${playedHTML(ms)}
      ${trainersCardHTML()}
      ${tourMod() ? '<p class="tour-link"><button type="button" class="link-btn" data-act="tour-open">🧭 Rondleiding door de app</button></p>' : ''}
    </div>`;
  }
  async function homeNew() {
    const d = S.draft;
    if (d.periodes || d.savedId != null) {
      if (hasUnsaved(d)) {
        const ok = await confirmDialog({ title: 'Nieuwe wedstrijd?', message: 'Je huidige schema is nog niet opgeslagen. Weggooien en opnieuw beginnen?', ok: 'Ja, nieuwe wedstrijd', danger: true });
        if (!ok) return;
      }
      S.draft = newDraft(); S.undo = []; S.sel = null; S.genWarnings = []; S.carouselX = {};
      persistDraft(true);
    }
    go('wedstrijd', { top: true });
  }

  // ── "Wie ben jij?" & trainers ──────────────────────────────────────
  function sessionGet(k) { try { return root.sessionStorage.getItem(k); } catch (e) { return null; } }
  function sessionSet(k, v) { try { root.sessionStorage.setItem(k, v); } catch (e) { /* */ } }
  function askWhoAmI() {
    S.askMe = false;
    const tl = trainerList(); const cur = me();
    const known = tl.some(t => isMe(t.name));
    openSheet({
      title: '👋 Wie ben jij?',
      className: 'sheet--me',
      body: `<p class="sheet__msg">Kies je naam. Dan zien de andere trainers wie een opstelling heeft gemaakt of aangepast.</p>
        ${tl.length ? `<div class="opt-list">${tl.map(t => `<button type="button" class="opt${isMe(t.name) ? ' is-current' : ''}" data-act="me-pick" data-name="${esc(t.name)}">
            <span class="prow__avatar" aria-hidden="true">${esc(t.name.slice(0, 1).toUpperCase())}</span>
            <span class="opt__text"><b>${esc(t.name)}</b><small>${esc(ROLE_LABEL(t.role))}</small></span>${isMe(t.name) ? '<span class="opt__check" aria-hidden="true">✓</span>' : ''}</button>`).join('')}</div>
          <p class="field__label me-or">Of een andere naam:</p>` : ''}
        <form data-form="me" class="add-row" autocomplete="off">
          <label class="sr-only" for="in-me">Je naam</label>
          <input class="input" id="in-me" name="name" value="${esc(known ? '' : cur)}" placeholder="Je naam, bijv. Joris" autocapitalize="words" enterkeyhint="done" maxlength="40"${tl.length ? '' : ' autofocus'}>
          <button type="submit" class="btn btn--primary">Dat ben ik</button></form>
        <p class="hint">Je naam wordt op dit toestel onthouden en komt in de lijst met trainers. Wijzigen kan bij 👥 Team.</p>`,
      actions: `<button type="button" class="btn btn--ghost" data-act="sheet-close">${cur ? 'Annuleren' : 'Later'}</button>`,
      onClose: () => { if (!me()) sessionSet('jo10_me_later', '1'); },
    });
  }
  // Naam van dit toestel vastleggen (+ trainer toevoegen als die nog niet in de lijst staat). Geeft de naam of null.
  async function setMyName(raw, opts) {
    opts = opts || {};
    const n = String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ');
    const input = () => $(opts.inputSel || '#in-me');
    if (!n) { toast('Vul je naam in.', 'warn'); const i = input(); if (i) i.focus(); return null; }
    const err = nameError(n);
    if (err) { toast(err, 'warn'); return null; }
    const existing = trainerList().find(t => nameKey(t.name) === nameKey(n));
    const name = existing ? existing.name : n;
    const e2 = St.run('setMe', [name], () => { lsSet(C().LS_ME || FALLBACK_CFG.LS_ME, name); return null; });
    if (e2) { toast(String(e2), 'warn'); return null; }
    if (opts.before) opts.before();
    if (!existing) {
      const role = opts.role || (trainerList().length ? 'trainer' : 'hoofdtrainer');
      const f = modFn('Store', 'addTrainer');
      try {
        if (f) await f({ name, role });
        else await St.saveSquad(Object.assign(clone(St.getSquad()), { trainers: trainerList().concat([{ name, role }]) }));
      } catch (e) { reportError(e, errMsg(e, 'Trainer toevoegen mislukt.')); }
    }
    return name;
  }
  async function pickMe(raw) {
    const name = await setMyName(raw, { before: () => closeSheet(true) });
    if (!name) return;
    toast(`Hoi ${name}! 👋 Wat je opslaat, staat nu op jouw naam.`, 'success', { ms: 3200 });
    rerender();
  }
  // Na het opstarten één keer vragen (niet tijdens live, niet over een ander venster heen)
  function maybeAskMe() {
    if (!S.askMe || me() || sheetState || tourIsOpen() || S.screen === 'live' || needsKey()) return;
    askWhoAmI();
  }
  // "Wie ben jij?": even wachten op de trainerslijst van de server (max ~4 s), dan vragen.
  function scheduleAskMe() {
    if (me() || sessionGet('jo10_me_later') === '1') return;
    const t0 = Date.now();
    const tryAsk = () => {
      if (me()) return;
      if (St.getStatus() === 'synced' || trainerList().length || Date.now() - t0 > 4000) { S.askMe = true; maybeAskMe(); }
      else setTimeout(tryAsk, 250);
    };
    setTimeout(tryAsk, 300);
  }

  // ── Welkomstronde na de teamlink ───────────────────────────────────
  // Wie via de teamlink binnenkomt (een nieuwe trainer), krijgt drie korte stappen: welkom → wie ben jij? → zo werkt het.
  // Wanneer: JO10.Tour.decideWelcome (puur, getest). Vervangt dan de automatische rondleiding en "Wie ben jij?".
  const WELCOME_KEY = () => C().LS_WELCOME || 'jo10_welkom_v1';
  const WK_STEPS = 3;
  function wantWelcome() {
    const T = tourMod(); if (!T || typeof T.decideWelcome !== 'function') return false;
    return T.decideWelcome(Object.assign({}, S.tourLocal || {}, {
      viaLink: true, welcomed: !!lsGet(WELCOME_KEY()), liveRunning: liveRunningId() != null,
    }));
  }
  // Na een geslaagde teamlink: nu tonen, of zodra de app klaar is met opstarten.
  function welcomeAfterKey() {
    if (S.ready) openWelcome(); else S.welcomeReady = true;
  }
  // Teamlink werkte niet: dan alsnog wat een nieuw toestel anders zou krijgen.
  function introFallback() {
    if (needsKey() || tourIsOpen() || sheetState) return;
    if (S.tourWhat === 'tour') openTour({ auto: true }); else scheduleAskMe();
  }
  function wkDots(step) {
    return `<div class="wk-dots" aria-hidden="true">${Array.from({ length: WK_STEPS }, (_, i) => `<span${i + 1 === step ? ' class="is-on"' : ''}></span>`).join('')}</div>`;
  }
  const wkSig = () => JSON.stringify([trainerList().map(t => [t.name, t.role]), tourNext()]);
  const WK_TITLE = { 1: '👋 Welkom!', 2: '🙋 Wie ben jij?', 3: '💡 Zo werkt het' };
  function wkBody(step) {
    const teamName = C().CALENDAR_TEAM || TEAM();
    const appName = C().APP_NAME || 'Wisselwijs';
    const sr = `<p class="sr-only">Stap ${step} van ${WK_STEPS}</p>`;
    if (step === 1) {
      const tl = trainerList();
      const nx = tourNext();
      return `${wkDots(step)}${sr}
        <p class="wk-lead">Je bent uitgenodigd om samen <b>${esc(teamName)}</b> te coachen.</p>
        <p class="sheet__msg">Met ${esc(appName)} maak je in een paar tikken een eerlijk wisselschema, begeleid je de wedstrijd live langs de lijn en houd je het seizoen bij.</p>
        ${tl.length ? `<div class="wk-box"><p class="wk-box__label">Al aan boord</p><ul class="wk-people">${tl.map(t => `<li><span class="prow__avatar" aria-hidden="true">${esc(t.name.slice(0, 1).toUpperCase())}</span><span><b>${esc(t.name)}</b> <small>${esc(ROLE_LABEL(t.role))}</small></span></li>`).join('')}</ul></div>` : ''}
        ${nx ? `<div class="wk-box"><p class="wk-box__label">Eerstvolgende wedstrijd${nx.chip ? ` · ${esc(nx.chip)}` : ''}</p><p class="wk-next"><b>${nx.thuisUit === 'uit' ? '✈️' : '🏠'} ${esc(nx.tegenstander)}</b><small>${esc(nx.when)}</small></p></div>` : ''}
        <div class="wk-actions"><button type="button" class="btn btn--primary btn--block" data-act="wk-step" data-step="2" autofocus>Verder</button></div>`;
    }
    if (step === 2) {
      const tl = trainerList(); const cur = me();
      const known = tl.some(t => isMe(t.name));
      return `${wkDots(step)}${sr}
        <p class="sheet__msg">Kies je naam of typ hem in. Dan zien de andere trainers wie een opstelling heeft gemaakt of aangepast.</p>
        ${tl.length ? `<div class="opt-list">${tl.map(t => `<button type="button" class="opt${isMe(t.name) ? ' is-current' : ''}" data-act="wk-me" data-name="${esc(t.name)}">
            <span class="prow__avatar" aria-hidden="true">${esc(t.name.slice(0, 1).toUpperCase())}</span>
            <span class="opt__text"><b>${esc(t.name)}</b><small>${esc(ROLE_LABEL(t.role))}</small></span>${isMe(t.name) ? '<span class="opt__check" aria-hidden="true">✓</span>' : ''}</button>`).join('')}</div>
          <p class="field__label me-or">Ben je nieuw? Typ je naam:</p>` : ''}
        <form data-form="wk-me" class="add-row" autocomplete="off">
          <label class="sr-only" for="in-wk-me">Je naam</label>
          <input class="input" id="in-wk-me" name="name" value="${esc(known ? '' : cur)}" placeholder="Je naam, bijv. Mark" autocapitalize="words" enterkeyhint="done" maxlength="40"${tl.length ? '' : ' autofocus'}>
          <button type="submit" class="btn btn--primary">Dat ben ik</button></form>
        <div class="wk-actions wk-actions--row">
          <button type="button" class="btn btn--ghost" data-act="wk-step" data-step="1">Terug</button>
          <button type="button" class="btn btn--ghost" data-act="wk-step" data-step="3">${cur ? 'Verder' : 'Later'}</button></div>`;
    }
    const name = me();
    const items = [
      ['🏠', 'Start', 'De volgende wedstrijd, of de opstelling al klaar is en wie er aanvoerder is.'],
      ['📋', 'Wedstrijd', 'Vink aan wie er is en kies de keepers: de app maakt een eerlijk wisselschema. Tik twee spelers aan om ze te ruilen.'],
      ['⏱️', 'Live', 'Klok, wissels per periode en de stand langs de lijn. Per ongeluk gestart? Onderaan kun je opnieuw beginnen of stoppen.'],
      ['👥', 'Samen', 'Iedereen met de teamlink ziet hetzelfde. Wat je opslaat staat op jouw naam en je ziet het als een ander iets wijzigt.'],
      ['🔒', 'De teamlink', 'Bewaar de link en deel hem alleen met trainers van het team. Zet je de app op je beginscherm (iPhone)? Plak de link daar één keer.'],
    ];
    return `${wkDots(step)}${sr}
      ${name ? `<p class="wk-lead">Hoi ${esc(name)}! Zo werkt het in het kort:</p>` : '<p class="wk-lead">Zo werkt het in het kort:</p>'}
      <ul class="wk-list">${items.map(([i, t, x]) => `<li><span class="wk-list__ic" aria-hidden="true">${i}</span><span><b>${esc(t)}</b>${esc(x)}</span></li>`).join('')}</ul>
      <div class="wk-actions">
        <button type="button" class="btn btn--primary btn--block" data-act="wk-done" autofocus>Aan de slag</button>
        ${tourMod() ? '<button type="button" class="btn btn--secondary btn--block" data-act="wk-tour">❓ Bekijk de rondleiding</button>' : ''}
        <button type="button" class="btn btn--ghost btn--block" data-act="wk-step" data-step="2">Terug</button></div>`;
  }
  function openWelcome() {
    S.welcomeReady = false;
    if (needsKey() || S.screen === 'live' || tourIsOpen()) return;
    lsSet(WELCOME_KEY(), String(Date.now()));
    // De rondleiding blijft te vinden onderaan Start en bij Team; niet ook nog automatisch of als hint.
    const T = tourMod(); if (T) try { T.markSeen(); } catch (e) { /* */ }
    if (S.tourHint) { S.tourHint = false; if (S.screen === 'start') renderStart(); }
    S.welcomeStep = 1; S.wkSig = wkSig();
    openSheet({
      title: WK_TITLE[1], className: 'sheet--welkom', body: wkBody(1),
      onClose: () => { S.welcomeStep = 0; if (!me()) sessionSet('jo10_me_later', '1'); },
    });
  }
  function welcomeStep(step) {
    if (!sheetState || !S.welcomeStep) return;
    step = Math.max(1, Math.min(WK_STEPS, +step || 1));
    S.welcomeStep = step; S.wkSig = wkSig();
    const host = doc.getElementById('sheet-root');
    const body = host && host.querySelector('.sheet__body'); const title = host && host.querySelector('#sheet-title');
    if (!body) return;
    if (title) title.textContent = WK_TITLE[step];
    body.innerHTML = wkBody(step);
    body.scrollTop = 0;
    const f = body.querySelector('[autofocus]') || body.querySelector('button, input');
    if (f) try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); }
  }
  async function welcomeMe(raw) {
    const name = await setMyName(raw, { inputSel: '#in-wk-me', role: 'trainer' });
    if (!name) return;
    rerender();
    welcomeStep(3);
  }
  function welcomeDone() {
    const name = me();
    closeSheet(true); S.welcomeStep = 0;
    if (!name) sessionSet('jo10_me_later', '1');
    toast(name ? `Welkom in het team, ${name}! ⚽` : 'Welkom in het team! ⚽', 'success', { ms: 3200 });
    if (S.screen !== 'start') go('start');
  }

  // ── Rondleiding (js/tour.js) ───────────────────────────────────────
  // Nieuw toestel: eerst de rondleiding, daarna "Wie ben jij?" (dan is de trainerslijst intussen van de server binnen).
  const tourMod = () => (JO10.Tour && typeof JO10.Tour.open === 'function' ? JO10.Tour : null);
  const tourIsOpen = () => { const t = tourMod(); return !!(t && t.isOpen()); };
  function tourNext() {
    try {
      const f = upcomingFixtures(St.getMatches())[0]; if (!f) return null;
      const days = daysUntil(f.datum);
      return {
        tegenstander: fxShort(f), thuisUit: f.thuisUit,
        when: `${fmtDate(f.datum, { weekday: 'long', day: 'numeric', month: 'long' })}${f.tijd ? ` · ${f.tijd}` : ''}`,
        chip: days === 0 ? 'Vandaag' : days === 1 ? 'Morgen' : days != null && days > 1 ? `Over ${days} dagen` : '',
      };
    } catch (e) { return null; }
  }
  function openTour(o) {
    o = o || {};
    const T = tourMod();
    if (!T) { toast('De rondleiding kon niet geladen worden. Herlaad de pagina.', 'warn'); return; }
    closeSheet(true);
    T.markSeen();
    if (S.tourHint) { S.tourHint = false; if (S.screen === 'start') renderStart(); }
    T.open({
      name: me(), players: St.activePlayers(), next: tourNext(), team: TEAM(), appName: C().APP_NAME || 'Wisselwijs',
      onInvite: () => openInvite(),
      onClose: () => { if (o.auto) scheduleAskMe(); },
    });
  }
  function dismissTourHint() {
    const T = tourMod();
    if (T) T.markSeen(); else lsSet(C().LS_TOUR || 'jo10_rondleiding_v1', String(Date.now()));
    S.tourHint = false;
    if (S.screen === 'start') renderStart();
    toast('De rondleiding vind je altijd onderaan Start en bij 👥 Team.', 'info', { ms: 3200 });
  }
  function tourHintHTML() {
    if (!S.tourHint || !tourMod()) return '';
    return `<section class="card tour-hint" aria-labelledby="tour-hint-title">
      <span class="tour-hint__icon" aria-hidden="true">🧭</span>
      <span class="tour-hint__txt"><b id="tour-hint-title">Nieuw: rondleiding door de app</b><small>In een minuutje alle handige functies op een rij.</small></span>
      <button type="button" class="icon-btn" data-act="tour-hint-close" aria-label="Melding over de rondleiding sluiten">✕</button>
      <button type="button" class="btn btn--primary btn--block" data-act="tour-open">🧭 Bekijk de rondleiding</button>
    </section>`;
  }

  // Team → Trainers
  function trainersTeamHTML() {
    const tl = trainerList(); const cur = me();
    const rows = tl.map((t, i) => `<li><button type="button" class="prow" data-act="edit-trainer" data-i="${i}">
      <span class="prow__avatar prow__avatar--tr" aria-hidden="true">${esc(t.name.slice(0, 1).toUpperCase())}</span>
      <span class="prow__main"><span class="prow__name">${esc(t.name)}${isMe(t.name) ? ' <span class="tag tag--me">jij</span>' : ''}</span>
        <span class="prow__meta"><span class="tag">${esc(ROLE_LABEL(t.role))}</span>${t.role === 'hoofdtrainer' ? '<span class="tag">📜 beheer</span>' : ''}</span></span>
      <span class="prow__chev" aria-hidden="true">›</span></button></li>`).join('');
    return `<div class="card" id="team-trainers"><div class="card__head"><h2 class="card__title">🧑‍🏫 Trainers <span class="count-badge">${tl.length}</span></h2></div>
      <p class="me-line">Op dit toestel: ${cur ? `<b>${esc(cur)}</b>` : '<i>nog niet ingesteld</i>'} <button type="button" class="link-btn" data-act="me-change">${cur ? 'Wijzig' : 'Wie ben jij?'}</button></p>
      ${tl.length ? `<ul class="plist">${rows}</ul>` : ''}
      <form class="add-row" data-form="add-trainer" autocomplete="off">
        <label class="sr-only" for="in-new-trainer">Nieuwe trainer</label>
        <input class="input" id="in-new-trainer" name="name" placeholder="Naam trainer" autocapitalize="words" enterkeyhint="done" maxlength="40">
        <button type="submit" class="btn btn--secondary">＋ Toevoegen</button></form>
      <button type="button" class="btn btn--primary btn--block btn--lg invite-btn" data-act="invite">📲 Tweede trainer uitnodigen</button>
      <p class="hint">Alle trainers gebruiken dezelfde ${teamKey() ? 'teamlink' : 'app-link'} en zien en bewerken dezelfde opstellingen. Bij elke opstelling staat wie hem gemaakt of gewijzigd heeft.</p></div>`;
  }

  // ── Wijzigingslog (beheer) ─────────────────────────────────────────
  // Wie heeft wat aangepast: Store.getLog (Firebase t/{sleutel}/log, plus nog niet verstuurde regels van dit toestel).
  // Zichtbaar voor de beheerder (rol 'hoofdtrainer' in de data, in de app gewoon "Trainer" + beheer), of voor iedereen
  // zolang er geen beheerder is ingesteld. Alleen weergave:
  // wie de teamlink heeft kan alles, dus dit is overzicht, geen beveiliging.
  const LOG_KIND = {
    nieuw: ['✨', 'opstelling'], opstelling: ['📋', 'opstelling'], verwijderd: ['🗑️', 'opstelling'], terug: ['↩️', 'opstelling'],
    uitslag: ['⚽', 'uitslag'], notitie: ['📝', 'uitslag'],
    speler: ['👤', 'team'], trainer: ['🧑‍🏫', 'team'], instelling: ['⚙️', 'team'], beveiliging: ['🔒', 'team'],
  };
  const LOG_FILTERS = [['all', 'Alles'], ['opstelling', 'Opstelling'], ['uitslag', 'Uitslag'], ['team', 'Team']];
  function isAdmin() {
    const tl = trainerList();
    if (!tl.some(t => t.role === 'hoofdtrainer')) return true;
    return tl.some(t => t.role === 'hoofdtrainer' && isMe(t.name));
  }
  function loadLog(force) {
    const f = modFn('Store', 'getLog'); if (!f) return Promise.resolve(null);
    if (S.logLoading) return S.logLoading;
    if (!force && S.log && Date.now() - S.log.at < 30000) return Promise.resolve(S.log);
    S.logLoading = Promise.resolve(f({ limit: 300 })).then(r => {
      S.log = Object.assign({ entries: [] }, r, { at: Date.now() });
      return S.log;
    }, e => { console.warn('[JO10] logboek', e); S.log = { entries: [], source: 'local', at: Date.now(), failed: true }; return S.log; })
      .then(r => {
        S.logLoading = null;
        if (S.screen === 'team') { const c = $('#team-log'); if (c) c.outerHTML = logCardHTML(); }
        if (S.logSheet) refreshLogSheet();
        return r;
      });
    return S.logLoading;
  }
  function logWhen(t) {
    const d = new Date(t);
    return d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  }
  function logDay(t) {
    const iso = isoOf(new Date(t)); const today = todayISO();
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (iso === today) return 'Vandaag';
    if (iso === isoOf(y)) return 'Gisteren';
    return fmtDate(iso, { weekday: 'long', day: 'numeric', month: 'long' });
  }
  function logRowHTML(e) {
    const k = LOG_KIND[e.kind] || ['•', 'team'];
    const m = e.mid != null ? findMatch(e.mid) : null;
    const inner = `<span class="lrow__ic" aria-hidden="true">${k[0]}</span>
      <span class="lrow__main"><span class="lrow__what">${esc(e.what)}</span>
        <span class="lrow__meta"><b>${esc(e.by ? (isMe(e.by) ? `${e.by} (jij)` : e.by) : 'onbekend')}</b> · ${esc(logWhen(e.t))}${e.pending ? ' · <span class="lrow__pend">⏳ nog niet verstuurd</span>' : ''}</span></span>
      ${m ? '<span class="prow__chev" aria-hidden="true">›</span>' : ''}`;
    return m ? `<li><button type="button" class="lrow lrow--btn" data-act="log-match" data-id="${esc(m.id)}">${inner}</button></li>`
      : `<li><div class="lrow">${inner}</div></li>`;
  }
  function logNoteHTML(L) {
    if (!L) return '';
    if (L.keyless) return '<p class="note note--warn">Het logboek wordt pas online bewaard als de beveiliging aan staat (🔒 Beveiliging). Tot dan zie je alleen wijzigingen van dit toestel.</p>';
    if (L.denied) return '<p class="note note--warn">Het logboek kan nog niet online worden bewaard: publiceer eerst de nieuwe database-regels in Firebase (zie BEVEILIGING.md, “Wijzigingslog”). Tot dan zie je alleen wijzigingen van dit toestel.</p>';
    if (L.source !== 'server') return '<p class="note note--info">Geen verbinding: je ziet de laatst geladen wijzigingen en die van dit toestel.</p>';
    return '';
  }
  function logCardHTML() {
    if (!modFn('Store', 'getLog') || !isAdmin()) return '<div id="team-log" hidden></div>';
    const L = S.log;
    if (!L || Date.now() - L.at > 30000) loadLog(true);   // logStale() zet at op 0 na een wijziging
    const recent = L ? L.entries.slice(0, 3) : [];
    return `<div class="card" id="team-log"><div class="card__head"><h2 class="card__title">📜 Wijzigingen</h2>
        ${L && L.entries.length ? `<span class="count-badge">${L.entries.length}${L.entries.length >= 300 ? '+' : ''}</span>` : ''}</div>
      <p class="hint log-hint">Wie heeft wat aangepast: opstellingen, uitslagen, spelers en trainers. Alleen zichtbaar voor wie de app beheert.</p>
      ${!L ? '<p class="hint">Laden…</p>' : recent.length ? `<ul class="llist">${recent.map(logRowHTML).join('')}</ul>` : '<p class="hint">Nog geen wijzigingen vastgelegd. Vanaf nu komt hier elke opgeslagen wijziging bij.</p>'}
      ${logNoteHTML(L)}
      ${L && L.entries.length ? '<button type="button" class="btn btn--secondary btn--block" data-act="log-open">📜 Alle wijzigingen bekijken</button>' : ''}</div>`;
  }
  function logSheetBody() {
    const L = S.log || { entries: [] };
    const F = S.logFilter || (S.logFilter = { kind: 'all', by: '' });
    const people = [...new Set(L.entries.map(e => e.by || ''))].sort((a, b) => (a || '~').localeCompare(b || '~', 'nl'));
    const list = L.entries.filter(e => (F.kind === 'all' || (LOG_KIND[e.kind] || [0, 'team'])[1] === F.kind) && (!F.by || (e.by || '') === (F.by === '-' ? '' : F.by)));
    let day = ''; let html = '';
    list.forEach(e => {
      const d = logDay(e.t);
      if (d !== day) { html += `${day ? '</ul>' : ''}<h3 class="lday">${esc(d)}</h3><ul class="llist">`; day = d; }
      html += logRowHTML(e);
    });
    if (day) html += '</ul>';
    return `<div class="log-filters" role="group" aria-label="Soort wijziging">${LOG_FILTERS.map(([v, l]) => `<button type="button" class="fchip" data-act="log-filter" data-v="${v}" aria-pressed="${F.kind === v}">${l}</button>`).join('')}</div>
      ${people.length > 1 ? `<label class="log-by"><span class="sr-only">Trainer</span><select class="input" data-change="log-by">
        <option value="">Alle trainers</option>${people.map(n => `<option value="${esc(n || '-')}"${(F.by || '') === (n || '-') && F.by ? ' selected' : ''}>${esc(n || 'onbekend')}</option>`).join('')}</select></label>` : ''}
      ${logNoteHTML(S.log)}
      ${S.logLoading && !S.log ? '<p class="hint">Laden…</p>' : html || '<p class="hint">Geen wijzigingen met dit filter.</p>'}
      <p class="hint">De laatste ${L.entries.length >= 300 ? '300 ' : ''}wijzigingen sinds het logboek bestaat. Wijzigingen met een oudere versie van de app staan er niet in.</p>`;
  }
  function openLogSheet() {
    S.logSheet = true;
    openSheet({
      title: '📜 Wijzigingen', className: 'sheet--log', body: logSheetBody(),
      actions: '<button type="button" class="btn btn--secondary" data-act="log-refresh">↻ Vernieuwen</button><button type="button" class="btn btn--primary" data-act="sheet-close">Sluiten</button>',
      onClose: () => { S.logSheet = false; },
    });
    loadLog();
  }
  function refreshLogSheet() {
    if (!S.logSheet || !sheetState) { S.logSheet = false; return; }
    const body = $('#sheet-root .sheet--log .sheet__body'); if (!body) { S.logSheet = false; return; }
    const y = body.scrollTop; body.innerHTML = logSheetBody(); body.scrollTop = y;
  }
  async function addTrainerForm(form) {
    const input = form.elements.namedItem('name');
    const n = (input.value || '').trim().replace(/\s+/g, ' ');
    if (!n) { input.focus(); return; }
    const err = nameError(n);
    if (err) { toast(err, 'warn'); input.focus(); return; }
    const sq = clone(St.getSquad());
    sq.trainers = (sq.trainers || []).slice();
    if (sq.trainers.some(t => nameKey(t.name) === nameKey(n))) { toast(`${n} staat al bij de trainers.`, 'warn'); return; }
    sq.trainers.push({ name: n, role: sq.trainers.length ? 'trainer' : 'hoofdtrainer' });
    await persistSquad(sq, `${n} toegevoegd als trainer`);
    const again = $('#in-new-trainer'); if (again) again.focus();
  }
  function openTrainerSheet(i) {
    const t = trainerList()[i]; if (!t) return;
    S.editTrainer = { name: t.name };
    openSheet({
      title: `${esc(t.name)}${isMe(t.name) ? ' <small class="sheet__sub">jij</small>' : ''}`,
      body: `<div class="field"><span class="field__label" id="lbl-role">Beheer</span>
          <div class="seg" role="group" aria-labelledby="lbl-role">${[['trainer', 'Trainer'], ['hoofdtrainer', 'Trainer + beheer']].map(([r, l]) =>
            `<button type="button" class="seg__btn" data-act="tr-role" data-v="${r}" aria-pressed="${t.role === r}">${esc(l)}</button>`).join('')}</div>
          <p class="hint">Beheer = ziet het wijzigingslog (📜 Wijzigingen).</p></div>
        ${isMe(t.name) ? '<p class="note note--ok">✓ Dit ben jij op dit toestel.</p>'
          : `<div class="opt-list tr-me"><button type="button" class="opt" data-act="tr-me"><span class="opt__icon" aria-hidden="true">🙋</span><span class="opt__text"><b>Dit ben ik</b><small>Op dit toestel opslaan als ${esc(t.name)}</small></span></button></div>`}`,
      actions: `<button type="button" class="btn btn--danger-ghost" data-act="tr-delete">🗑️ Verwijderen</button>
        <button type="button" class="btn btn--primary" data-act="sheet-close">Klaar</button>`,
    });
  }
  async function setTrainerRole(role, el) {
    if (!S.editTrainer) return;
    const sq = clone(St.getSquad());
    const t = (sq.trainers || []).find(x => nameKey(x.name) === nameKey(S.editTrainer.name));
    if (!t) { closeSheet(true); toast('Deze trainer bestaat niet meer.', 'warn'); renderTeam(); return; }
    if (t.role === role) return;
    t.role = role === 'hoofdtrainer' ? 'hoofdtrainer' : 'trainer';
    $$('#sheet-root [data-act="tr-role"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === t.role)));
    await persistSquad(sq, t.role === 'hoofdtrainer' ? `${t.name} beheert nu de app` : `${t.name} beheert de app niet meer`);
  }
  async function deleteTrainer() {
    if (!S.editTrainer) return;
    const name = S.editTrainer.name;
    const ok = await confirmDialog({ title: `${name} verwijderen?`, message: `${name} verdwijnt uit de lijst met trainers. Opgeslagen opstellingen houden de naam. De app-link blijft werken.`, ok: 'Verwijderen', danger: true });
    if (!ok) return;
    const sq = clone(St.getSquad());
    sq.trainers = (sq.trainers || []).filter(t => nameKey(t.name) !== nameKey(name));
    await persistSquad(sq, `${name} verwijderd`);
  }
  // Uitnodigen: de teamlink (app-adres + #k=<geheime sleutel>) als de beveiliging aan staat, anders het kale app-adres.
  function appURL() {
    const l = root.location;
    if (l.protocol === 'http:' || l.protocol === 'https:') return l.origin + l.pathname;
    return String(l.href).split('#')[0].split('?')[0];
  }
  const teamKey = () => { const k = St.run('getKey', [], () => ''); return typeof k === 'string' ? k : ''; };
  function inviteURL() {
    const k = teamKey();
    return k && typeof C().teamLink === 'function' ? C().teamLink(appURL(), k) : appURL();
  }
  function inviteText() {
    const n = me();
    return `${n ? `${n} nodigt je uit als trainer van ${TEAM()}.` : `Je bent uitgenodigd als trainer van ${TEAM()}.`} ` +
      `Open deze link op je telefoon, kies je naam, en je ziet en bewerkt dezelfde opstellingen.` +
      `${teamKey() ? ' Bewaar de link goed en deel hem alleen met trainers: wie hem heeft, kan het team zien en bewerken.' : ''}\n${inviteURL()}`;
  }
  const optBtn = (act, icon, title, sub) => `<button type="button" class="opt" data-act="${act}"><span class="opt__icon" aria-hidden="true">${icon}</span><span class="opt__text"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span></button>`;
  function shareOptsHTML() {
    return `<div class="opt-list">
          ${navigator.share ? optBtn('invite-share', '📤', 'Delen…', 'Via het deelmenu van je telefoon') : ''}
          ${optBtn('invite-wa', '💬', 'Via WhatsApp', 'Bericht met de link en korte uitleg')}
          ${optBtn('invite-copy', '📋', 'Link kopiëren', '')}
        </div>`;
  }
  function openInvite() {
    const secured = !!teamKey();
    openSheet({
      title: '📲 Tweede trainer uitnodigen',
      body: `<p class="sheet__msg">Stuur deze link naar de andere trainer. Die opent hem op zijn telefoon, kiest zijn naam, en ziet en bewerkt dezelfde opstellingen — ook live langs de lijn.</p>
        <p class="invite-url">${esc(inviteURL())}</p>
        ${shareOptsHTML()}
        ${secured
    ? '<p class="note note--warn">🔒 Dit is de geheime <b>teamlink</b>. Wie de link heeft, kan het team zien en bewerken: deel hem alleen met trainers.</p>'
    : '<p class="note note--warn">De beveiliging staat nog niet aan: dit is het gewone app-adres. Zet hem eerst aan bij 👥 Team → 🔒 Beveiliging, dan stuur je meteen de beveiligde teamlink.</p>'}
        <p class="hint">Tip: in Safari via Deel → “Zet op beginscherm” staat de app als icoon op de telefoon.${secured ? ' Open daarna de app vanaf het beginscherm en plak de teamlink daar één keer.' : ''}</p>`,
    });
  }
  async function copyText(t) {
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(t); return true; } } catch (e) { /* terugval */ }
    try {
      const ta = doc.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      doc.body.appendChild(ta); ta.select(); const ok = doc.execCommand('copy'); ta.remove(); return !!ok;
    } catch (e) { return false; }
  }
  async function inviteShare() {
    closeSheet(true);
    try { await navigator.share({ title: `${TEAM()} Opstelling`, text: inviteText() }); }
    catch (e) { if (!(e && e.name === 'AbortError')) inviteWhatsapp(); }
  }
  function inviteWhatsapp() {
    closeSheet(true);
    try { root.open(`https://wa.me/?text=${encodeURIComponent(inviteText())}`, '_blank', 'noopener'); } catch (e) { /* popup geblokkeerd */ }
  }
  async function inviteCopy() {
    const ok = await copyText(inviteURL());
    closeSheet(true);
    toast(ok ? 'Link gekopieerd — plak hem in een bericht aan de andere trainer' : `Kopiëren lukte niet. De link is: ${inviteURL()}`, ok ? 'success' : 'warn', { ms: ok ? 3000 : 7000 });
  }

  // ── Meldingen als een andere trainer iets wijzigt ──
  const announced = {};
  function announceRemote(diffs) {
    const nowMs = Date.now();
    const list = diffs.filter(x => {
      if (x.kind === 'other') return false;
      if ((x.kind === 'score' || x.kind === 'deleted') && S.screen === 'live' && sameId(S.liveMounted, x.id)) return false;   // live meldt dit zelf
      if (x.kind === 'lineup' && S.screen === 'wedstrijd' && S.draft && sameId(S.draft.savedId, x.id)) return false;   // editor: eigen melding/banner
      const k = `${x.id}|${x.kind}|${(x.match && x.match.updatedAt) || ''}`;   // zelfde wijziging niet twee keer melden
      if (announced[k] && nowMs - announced[k] < 15000) return false;
      announced[k] = nowMs;
      return true;
    });
    if (!list.length) return;
    if (list.length > 2) {
      const who = uniq(list.map(x => x.by).filter(Boolean));
      toast(who.length === 1 ? `${who[0]} heeft ${list.length} wedstrijden bijgewerkt` : `${list.length} wedstrijden zijn op een ander toestel bijgewerkt`, 'info', { ms: 4500 });
      return;
    }
    list.forEach(x => {
      const opp = (x.match && (x.match.tegenstander || '').trim()) || 'Onbekend';
      const who = x.by ? (isMe(x.by) ? 'Jij (ander toestel)' : x.by) : null;
      const sc = x.match && x.match.score;
      let msg;
      if (x.kind === 'new') msg = who ? `${who} heeft een opstelling tegen ${opp} gemaakt` : `Er is een opstelling tegen ${opp} bijgekomen`;
      else if (x.kind === 'lineup') msg = who ? `${who} heeft de opstelling tegen ${opp} aangepast` : `De opstelling tegen ${opp} is op een ander toestel aangepast`;
      else if (x.kind === 'score') msg = `${who ? `${who} heeft de uitslag` : 'De uitslag'} tegen ${opp} ${sc ? `bijgewerkt: ${sc.home}–${sc.away}` : 'gewist'}${who ? '' : ' (ander toestel)'}`;
      else msg = `De wedstrijd tegen ${opp} is op een ander toestel verwijderd`;
      const canOpen = x.kind !== 'deleted' && findMatch(x.id) && !(S.screen === 'wedstrijd' && sameId(S.draft.savedId, x.id));
      toast(msg, 'info', canOpen ? { ms: 6000, action: { label: 'Bekijk', fn: () => go('seizoen', { matchId: x.id, top: true }) } } : { ms: 5000 });
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // Scherm: Wedstrijd
  // ═══════════════════════════════════════════════════════════════════
  // ── Oude wedstrijd niet per ongeluk voortzetten ──────────────────────
  // Een concept met een datum in het verleden wordt bij het openen van het Wedstrijd-scherm vervangen door de
  // volgende wedstrijd (er gaat niets verloren: opgeslagen blijft opgeslagen, "Terug" zet hem terug). Heeft het oude
  // concept niet-opgeslagen wijzigingen, dan beslist de trainer (banner). Expliciet geopend via Seizoen → "Bewerk
  // opstelling" = vastgepind (pinnedUntil) en blijft staan.
  const PIN_MS = 6 * 3600 * 1000;
  const draftIsPast = d => !!(d && d.datum && d.datum < todayISO());
  const draftIsPinned = d => !!(d && +d.pinnedUntil > Date.now());
  const draftHasContent = d => !!(d && (d.periodes || d.savedId != null || (d.tegenstander || '').trim()));
  function draftForNext() {
    const f = Cal.fixtures.length ? fxFn('next', [Cal.fixtures], null) : null;
    if (!f) return { d: newDraft(), f: null };
    const existing = fxFn('matchFor', [f, St.getMatches()], null);
    if (existing && existing.periodes && existing.periodes.length) return { d: draftFromMatch(existing), f };
    const d = newDraft(); fxApplyToDraft(d, f); return { d, f };
  }
  function draftLabel(d) {
    const who = (d.tegenstander || '').trim() || 'zonder tegenstander';
    return `${who} (${fmtDate(d.datum, { weekday: 'short', day: 'numeric', month: 'short' })})`;
  }
  // Geeft true als het concept vervangen is.
  function closeOldDraft(opts) {
    opts = opts || {};
    const d = S.draft;
    if (!draftIsPast(d) || draftIsPinned(d) || !draftHasContent(d)) return false;
    if (hasUnsaved(d) && !opts.force) return false;      // banner in renderContext laat de trainer kiezen
    const old = clone(d);
    const { d: next, f } = draftForNext();
    S.draft = next; S.undo = []; S.sel = null; S.genWarnings = []; S.carouselX = {};
    persistDraft(true);
    if (!opts.silent) {
      toast(`${draftLabel(old)} gesloten${f ? ` · klaar voor ${fxShort(f)}` : ''}`, 'info', {
        ms: 6000,
        action: { label: 'Terug', fn: () => { S.draft = Object.assign(old, { pinnedUntil: Date.now() + PIN_MS }); persistDraft(true); if (S.screen === 'wedstrijd') renderWedstrijd(); } },
      });
    }
    return true;
  }
  async function discardOldDraft() {
    const ok = await confirmDialog({ title: 'Oude opstelling weggooien?', message: `De niet-opgeslagen wijzigingen van ${draftLabel(S.draft)} gaan verloren.`, ok: 'Weggooien', danger: true });
    if (!ok) return;
    closeOldDraft({ force: true, silent: true });
    renderWedstrijd(); root.scrollTo(0, 0);
    toast('Klaar voor de volgende wedstrijd', 'success');
  }
  function renderContext() {
    const el = $('#w-context'); if (!el) return;
    const d = S.draft;
    if (!draftHasContent(d)) { el.innerHTML = ''; return; }
    const past = draftIsPast(d), today = d.datum === todayISO();
    const days = Math.round((parseISO(d.datum) - parseISO(todayISO())) / 86400000);
    const when = today ? 'Vandaag' : past ? 'Gespeeld' : days === 1 ? 'Morgen' : `Over ${days} dagen`;
    const status = d.savedId != null ? (d.dirty ? 'gewijzigd, nog niet opgeslagen' : 'opgeslagen') : d.periodes ? 'concept, nog niet opgeslagen' : 'nieuwe opstelling';
    if (past && hasUnsaved(d) && !draftIsPinned(d)) {
      el.innerHTML = `<div class="ctx ctx--warn" role="status"><p><b>Dit is een oude opstelling:</b> ${esc(draftLabel(d))}, ${esc(status)}.</p>
        <div class="btn-row"><button type="button" class="btn btn--secondary btn--sm" data-act="ctx-save-old">💾 Eerst opslaan</button>
        <button type="button" class="btn btn--primary btn--sm" data-act="ctx-discard-old">Volgende wedstrijd</button></div></div>`;
      return;
    }
    el.innerHTML = `<div class="ctx${past ? ' ctx--past' : ''}">
      <span class="ctx__main"><small>${past ? 'Je bewerkt een gespeelde wedstrijd' : 'Je bereidt voor'}</small>
        <b>${d.thuisUit === 'uit' ? '✈️' : '🏠'} ${esc((d.tegenstander || '').trim() || 'Nieuwe wedstrijd')}</b>
        <span>${esc(fmtDate(d.datum, { weekday: 'short', day: 'numeric', month: 'short' }))} · ${esc(when)} · ${esc(status)}</span></span>
      ${past ? '<button type="button" class="btn btn--primary btn--sm" data-act="ctx-close">Sluiten</button>' : '<button type="button" class="btn btn--ghost btn--sm" data-act="new-match">＋ Nieuw</button>'}</div>`;
  }

  function renderWedstrijd() {
    const el = screenEl('wedstrijd');
    el.innerHTML = `<nav class="progress" id="w-progress" aria-label="Voortgang"></nav>
      <div class="container">
        <div id="w-context"></div>
        <div id="w-conflict" aria-live="polite" hidden></div>
        <div class="card" id="w-info"></div>
        <div class="card" id="w-aanwezig"></div>
        <div class="card" id="w-keepers"></div>
        <div id="w-generate"></div>
        <div class="card card--schema" id="w-schema" hidden></div>
        <div class="card" id="w-actions" hidden></div>
      </div>`;
    renderContext(); renderConflict(); renderInfo(); renderAanwezig(); renderKeepers(); renderGenerate(); renderSchema(); renderActions(); renderProgress();
  }
  function renderProgress() {
    renderContext();
    const el = $('#w-progress'); if (!el) return;
    const d = S.draft;
    const steps = [
      { k: 'w-info', l: 'Gegevens', done: !!d.tegenstander.trim() },
      { k: 'w-aanwezig', l: 'Aanwezig', done: d.aanwezig.length >= MIN_PLAYERS() },
      { k: 'w-keepers', l: 'Keepers', done: keepersValid(d) },
      { k: 'w-schema', l: 'Schema', done: !!d.periodes && !isStale(d) },
      { k: 'w-actions', l: 'Opslaan', done: !!d.savedId && !d.dirty },
    ];
    el.innerHTML = `<ol class="progress__list">${steps.map((s, i) => `<li><button type="button" class="progress__step${s.done ? ' is-done' : ''}" data-act="scroll-to" data-target="${s.k}">
      <span class="progress__dot" aria-hidden="true">${s.done ? '✓' : i + 1}</span><span class="progress__label">${s.l}</span><span class="sr-only">${s.done ? ' (klaar)' : ''}</span></button></li>`).join('')}</ol>`;
  }
  function opponents() {
    return uniq(St.getMatches().map(m => (m.tegenstander || '').trim()).filter(t => t && t !== 'Onbekend')).sort((a, b) => a.localeCompare(b));
  }
  function renderInfo() {
    const el = $('#w-info'); if (!el) return;
    const d = S.draft; const today = todayISO(); const sat = nextSaturdayISO();
    const quick = [`<button type="button" class="chip-btn" data-act="date-quick" data-v="${today}" aria-pressed="${d.datum === today}">Vandaag</button>`];
    if (sat !== today) quick.push(`<button type="button" class="chip-btn" data-act="date-quick" data-v="${sat}" aria-pressed="${d.datum === sat}">${esc(fmtDate(sat, { weekday: 'short', day: 'numeric', month: 'short' }))}</button>`);
    el.innerHTML = `<h2 class="card__title"><span class="step-num" aria-hidden="true">1</span> Wedstrijd</h2>
      <div class="form-grid">
        <label class="field field--opp"><span class="field__label">Tegenstander</span>
          <input class="input" id="in-opp" type="text" list="opp-list" data-input="tegenstander" value="${esc(d.tegenstander)}" placeholder="bijv. FC Stein" autocomplete="off" autocapitalize="words" enterkeyhint="done" maxlength="60"></label>
        <datalist id="opp-list">${opponents().map(o => `<option value="${esc(o)}"></option>`).join('')}</datalist>
        <div class="field"><span class="field__label" id="lbl-date">Datum</span>
          <div class="date-row"><input class="input" type="date" data-input="datum" value="${esc(d.datum)}" aria-labelledby="lbl-date">
          <div class="date-quick">${quick.join('')}</div></div></div>
        <div class="field"><span class="field__label" id="lbl-hu">Thuis of uit</span>
          <div class="seg" role="group" aria-labelledby="lbl-hu">
            <button type="button" class="seg__btn" data-act="thuisuit" data-v="thuis" aria-pressed="${d.thuisUit === 'thuis'}">🏠 Thuis</button>
            <button type="button" class="seg__btn" data-act="thuisuit" data-v="uit" aria-pressed="${d.thuisUit === 'uit'}">✈️ Uit</button></div></div>
      </div>
      <p class="hint" id="opp-hint" aria-live="polite"></p>
      ${fxHintHTML(d)}
      ${editingHTML(d)}`;
    renderOppHint();
  }
  // Bewerk je een opgeslagen wedstrijd: wie heeft hem gemaakt / laatst gewijzigd
  function editingHTML(d) {
    const m = d.savedId != null ? findMatch(d.savedId) : null;
    if (!m) return '';
    const by = byLong(m);
    return `<p class="attrib"><span aria-hidden="true">✏️</span> <span>Opgeslagen opstelling${by ? ` · ${esc(by.charAt(0).toLowerCase() + by.slice(1))}` : ''}</span></p>`;
  }
  function fxHintHTML(d) {
    if (!Cal.fixtures.length) return '';
    const same = fxFn('onDate', [Cal.fixtures, d.datum], [])[0];
    const nameMatches = f => { const t = nameKey(d.tegenstander); return t && (nameKey(fxShort(f)) === t || nameKey(f.tegenstander) === t); };
    if (same && nameMatches(same) && (same.thuisUit || 'thuis') === d.thuisUit) {
      return `<p class="fx-line">📅 ${esc(fxWhen(same))} · ${esc(fxMeta(same))}</p>`;
    }
    const f = same || (!d.tegenstander.trim() && !d.periodes ? fxFn('next', [Cal.fixtures], null) : null);
    if (!f) return '';
    return `<div class="fx-suggest"><span class="fx-suggest__txt"><small>${same ? 'Volgens de kalender' : 'Volgende wedstrijd'}</small>
        <b>${esc(fxShort(f))}</b> <span>${esc(fxWhen(f))} · ${f.thuisUit === 'uit' ? '✈️ uit' : '🏠 thuis'}</span></span>
      <button type="button" class="btn btn--primary btn--sm" data-act="fx-use" data-id="${esc(f.id)}">Overnemen</button></div>`;
  }
  function renderOppHint() {
    const el = $('#opp-hint'); if (!el) return;
    const t = nameKey(S.draft.tegenstander);
    const prev = t ? St.getMatches().filter(m => nameKey(m.tegenstander) === t && !sameId(m.id, S.draft.savedId)).sort(byDate).pop() : null;
    if (!prev) { el.textContent = ''; el.hidden = true; return; }
    const r = resultOf(prev);
    el.hidden = false;
    el.innerHTML = `Vorige keer tegen ${esc(prev.tegenstander)} (${esc(fmtDate(prev.datum))}): ` +
      (r ? `${RESULT_ICON[r]} <b>${prev.score.home}–${prev.score.away}</b> ${RESULT_LABEL[r].toLowerCase()}` : 'nog geen uitslag');
  }
  function renderAanwezig() {
    const el = $('#w-aanwezig'); if (!el) return;
    const d = S.draft; const sq = St.getSquad();
    const active = sq.players.filter(p => p.active).map(p => p.name);
    const extra = d.aanwezig.filter(n => !active.includes(n) && !d.guests.includes(n)); // bv. inactief maar wel aanwezig
    const names = uniq(active.concat(extra, d.guests));
    const n = d.aanwezig.length; const min = MIN_PLAYERS();
    const chips = names.map(name => {
      const on = d.aanwezig.includes(name); const guest = d.guests.includes(name);
      return `<span class="pchip-wrap"><button type="button" class="pchip${on ? ' is-on' : ''}${guest ? ' pchip--guest' : ''}" data-act="att-toggle" data-name="${esc(name)}" aria-pressed="${on}">
        <span class="pchip__check" aria-hidden="true">${on ? '✓' : ''}</span><span class="pchip__name">${esc(name)}</span>${guest ? '<span class="pchip__tag">gast</span>' : ''}</button>${guest ? `<button type="button" class="pchip__x" data-act="remove-guest" data-name="${esc(name)}" aria-label="Gast ${esc(name)} verwijderen">✕</button>` : ''}</span>`;
    }).join('');
    let hint;
    if (n < min) hint = `<p class="note note--warn">⚠️ Minimaal ${min} spelers nodig${n ? ` (nu ${n})` : ''}.</p>`;
    else if (n < fieldCount(draftFormation(d))) {
      const f = formationFor(n, draftFormation(d));
      hint = `<p class="note note--info">${n} spelers → geen wissels, je speelt met ${f.V} verdediger${f.V === 1 ? '' : 's'}, ${f.M} middenvelder${f.M === 1 ? '' : 's'} en ${f.S} spits${f.S === 1 ? '' : 'en'}.</p>`;
    } else {
      const w = n - fieldCount(draftFormation(d));
      hint = `<p class="note note--info">${n} spelers → <b>${w}</b> wissel${w === 1 ? '' : 's'} per periode${w === 0 ? ' (iedereen speelt alles)' : ''}${w > 4 ? ' — dat zijn er wel veel' : ''}.</p>`;
    }
    el.innerHTML = `<div class="card__head"><h2 class="card__title"><span class="step-num" aria-hidden="true">2</span> Aanwezig <span class="count-badge">${n}</span></h2>
      <div class="mini-actions"><button type="button" class="link-btn" data-act="att-all">Alle</button><button type="button" class="link-btn" data-act="att-none">Geen</button></div></div>
      <div class="pchips">${chips}<button type="button" class="pchip pchip--add" data-act="add-guest">＋ gastspeler</button></div>
      ${hint}`;
  }
  function renderKeepers() {
    const el = $('#w-keepers'); if (!el) return;
    const d = S.draft;
    const counts = keeperCounts(historyExcl(d.savedId));
    const avoidK = avoidSet('K');
    const opts = selName => `<option value="">— kies keeper —</option>` + d.aanwezig.map(n =>
      `<option value="${esc(n)}"${n === selName ? ' selected' : ''}>${esc(n)} · ${counts[n] ? `${perTxt(counts[n])} gekeept` : 'nog niet gekeept'}${avoidK.has(n) ? ' · liever niet' : ''}</option>`).join('');
    const halves = halvesOf(d.periods);
    let rows;
    if (d.sameKeeper || halves.length < 2) {
      rows = `<label class="keeper-row"><span class="keeper-row__label">Hele wedstrijd</span>
        <select class="input select" data-change="keeper" data-half="all">${opts(d.keepers[0])}</select></label>`;
    } else {
      rows = halves.map((idx, h) => {
        const mixed = idx.some(i => d.keepers[i] !== d.keepers[idx[0]]);
        return `<label class="keeper-row"><span class="keeper-row__label">${h === 0 ? '1e' : '2e'} helft <small>${rangeLabel(idx)}</small></span>
          <select class="input select" data-change="keeper" data-half="${h}">${opts(d.keepers[idx[0]])}</select>
          ${mixed ? `<small class="keeper-row__note">In het schema aangepast: ${idx.map(i => `P${i + 1} ${esc(d.keepers[i] || '–')}`).join(', ')}</small>` : ''}</label>`;
      }).join('');
    }
    const sug = suggestKeepersFor(d);
    const sugNames = uniq(sug.filter(Boolean));
    let hint = '';
    if (sugNames.length) {
      if (!historyExcl(d.savedId).length) hint = '💡 Nog geen wedstrijden opgeslagen — kies gerust wie graag wil keepen.';
      else if (sugNames.length === 1) hint = `💡 <b>${esc(sugNames[0])}</b> heeft dit seizoen het minst gekeept (${perTxt(counts[sugNames[0]] || 0)}).`;
      else hint = `💡 ${sugNames.map(n => `<b>${esc(n)}</b> (${perTxt(counts[n] || 0)})`).join(' en ')} hebben dit seizoen het minst gekeept.`;
      const cur = d.sameKeeper ? Array(d.periods).fill(sug[0]) : sug;
      const differs = JSON.stringify(cur) !== JSON.stringify(d.keepers);
      if (differs) hint += ` <button type="button" class="link-btn" data-act="keeper-suggest">Gebruik voorstel</button>`;
    }
    const missing = !keepersValid(d) && d.aanwezig.length >= MIN_PLAYERS();
    el.innerHTML = `<h2 class="card__title"><span class="step-num" aria-hidden="true">3</span> Keepers, aanvoerder &amp; formatie</h2>
      <div class="keeper-rows">${rows}</div>
      ${halves.length > 1 ? `<label class="switch"><input type="checkbox" data-change="same-keeper"${d.sameKeeper ? ' checked' : ''}><span class="switch__track" aria-hidden="true"></span><span>Zelfde keeper hele wedstrijd</span></label>` : ''}
      ${hint ? `<p class="hint">${hint}</p>` : ''}
      ${missing ? '<p class="note note--warn">⚠️ Kies voor elke helft een keeper.</p>' : ''}
      ${captainPickHTML(d)}
      ${formationHTML(d)}`;
  }
  function formationHTML(d) {
    const list = FORMATIONS();
    const cur = draftFormation(d);
    return `<div class="formation-pick"><span class="field__label" id="lbl-form">Formatie</span>
      <div class="seg" role="group" aria-labelledby="lbl-form">${list.map(f =>
        `<button type="button" class="seg__btn" data-act="formatie" data-v="${esc(f.id)}" aria-pressed="${d.formatie === f.id}" aria-label="Formatie ${esc(f.id)}: ${esc(formationWords(f.formation))}">${esc(f.id)}</button>`).join('')}</div>
      <p class="hint formation-pick__hint">${esc(formationWords(cur).replace(/^k/, 'K'))}</p></div>`;
  }
  function renderGenerate() {
    const el = $('#w-generate'); if (!el) return;
    const d = S.draft;
    if (d.periodes && !isStale(d)) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    const ready = d.aanwezig.length >= MIN_PLAYERS() && keepersValid(d);
    const nHist = historyExcl(d.savedId).length;
    const label = d.periodes ? '⚡ Werk schema bij' : '⚡ Maak wisselschema';
    el.innerHTML = `<div class="gen-block">
      <button type="button" class="btn btn--primary btn--xl" data-act="generate"${ready ? '' : ' aria-disabled="true"'}>${label}</button>
      <p class="hint hint--center">${ready
        ? (nHist ? `Houdt rekening met ${nHist} eerdere wedstrijd${nHist === 1 ? '' : 'en'} voor een eerlijke verdeling.` : 'Eerlijk verdeeld over de periodes.')
        : 'Kies eerst wie er zijn en wie er keept.'}${d.periodes && d.locks.length ? ` Vastgezette posities (${d.locks.length}) blijven staan.` : ''}</p></div>`;
  }
  function evaluateDraft(d) {
    const f = modFn('Scheduler', 'evaluate');
    let ev = null;
    if (f) {
      try { ev = f(clone(d.periodes), { players: d.aanwezig.slice(), keepers: d.keepers.slice(), history: historyExcl(d.savedId), squad: St.getSquad(), formation: schemaFormation(d) }); }
      catch (e) { reportError(e, 'Controle van het schema mislukte.'); }
    }
    ev = ev && typeof ev === 'object' ? ev : {};
    const perPlayer = ev.perPlayer && typeof ev.perPlayer === 'object' ? ev.perPlayer : {};
    d.aanwezig.forEach(n => {
      if (perPlayer[n]) return;
      const c = { field: 0, sub: 0, K: 0, V: 0, M: 0, S: 0 };
      d.periodes.forEach(per => { const code = codeOf(per, n); if (code === 'W') c.sub++; else if (code) { c.field++; c[code]++; } });
      perPlayer[n] = c;
    });
    return { warnings: Array.isArray(ev.warnings) ? ev.warnings : [], perPlayer, score: typeof ev.score === 'number' && isFinite(ev.score) ? ev.score : null };
  }
  function fairHTML(score) {
    if (score == null) return '';
    const s = Math.round(clamp(score, 0, 100));
    const lvl = s >= 85 ? 'good' : s >= 70 ? 'ok' : s >= 50 ? 'meh' : 'bad';
    const word = { good: 'Heel eerlijk', ok: 'Eerlijk', meh: 'Kan eerlijker', bad: 'Niet eerlijk' }[lvl];
    return `<div class="fair fair--${lvl}">
      <div class="fair__top"><span class="fair__label">Eerlijkheid</span><span class="fair__word">${word}</span><b class="fair__score">${s}<small>/100</small></b></div>
      <div class="meter" role="meter" aria-label="Eerlijkheidsscore" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${s}"><span style="width:${s}%"></span></div></div>`;
  }
  function perPlayerHTML(d, ev) {
    const names = orderNames(d.aanwezig.slice(), d.aanwezig);
    const subs = names.map(n => (ev.perPlayer[n] || {}).sub || 0);
    const avg = subs.reduce((a, b) => a + b, 0) / (subs.length || 1);
    return `<div class="pp-list">${names.map(n => {
      const c = ev.perPlayer[n] || {};
      const segs = d.periodes.map((per, p) => { const code = codeOf(per, n) || 'none'; return `<span class="pp__seg pb--${code}" title="P${p + 1}: ${esc(code === 'none' ? '–' : POS(code).label)}"></span>`; }).join('');
      const hi = (c.sub || 0) > avg + 0.5;
      return `<div class="pp"><span class="pp__name">${esc(n)}</span><span class="pp__bar" aria-hidden="true">${segs}</span>
        <span class="pp__nums${hi ? ' is-hi' : ''}">${c.field || 0}<small> veld</small> · ${c.sub || 0}<small> wissel</small></span></div>`;
    }).join('')}</div>`;
  }
  function renderSchema() {
    const el = $('#w-schema'); if (!el) return;
    const d = S.draft;
    if (!d.periodes) { el.hidden = true; el.innerHTML = ''; setSelbar(); return; }
    el.hidden = false;
    // carrousel-positie bewaren
    const car = $('.periods[data-carousel]', el); if (car) S.carouselX[car.dataset.carousel] = car.scrollLeft;
    const stale = isStale(d);
    const ev = evaluateDraft(d);
    const warnings = uniq(ev.warnings.concat(S.genWarnings || []));
    const times = periodTimes(d.periods, settings().minutes);
    const o = { editable: true, locks: d.locks, sel: S.sel, order: d.aanwezig, times, key: 'editor', board: 'draft', captain: draftCaptain(d).name };
    el.innerHTML = `<div class="card__head"><h2 class="card__title"><span class="step-num" aria-hidden="true">4</span> Wisselschema</h2>${viewToggleHTML(S.view, 'view')}</div>
      ${stale ? `<div class="note note--warn stale">Aanwezigheid, keepers of formatie zijn gewijzigd. <button type="button" class="btn btn--primary btn--sm" data-act="generate">⚡ Werk bij</button></div>` : ''}
      ${fairHTML(ev.score)}
      ${warnings.length ? `<ul class="warnings">${warnings.map(w => `<li>⚠️ ${esc(w)}</li>`).join('')}</ul>` : (ev.score != null ? '<p class="note note--ok">✓ Geen aandachtspunten — iedereen komt eerlijk aan bod.</p>' : '')}
      <div class="schema-view schema-view--${S.view}">${S.view === 'tabel' ? tabelHTML(d.periodes, o) + legendHTML() : veldHTML(d.periodes, o)}</div>
      <p class="hint hint--edit">✋ Tik een speler en daarna een tweede in dezelfde periode om ze te <b>ruilen</b>. Nog een keer tikken = meer opties.</p>
      <div class="toolbar">
        <button type="button" class="btn btn--secondary" data-act="reshuffle">🔀 Ander schema</button>
        <button type="button" class="btn btn--secondary" data-act="undo"${S.undo.length ? '' : ' disabled'}>↩️ Ongedaan</button>
        ${d.locks.length ? `<button type="button" class="btn btn--ghost" data-act="unlock-all">🔓 Alles los (${d.locks.length})</button>` : ''}
      </div>
      <details class="pp-details"${S.ppOpen ? ' open' : ''} data-toggle="pp"><summary>Speeltijd per speler</summary>${perPlayerHTML(d, ev)}</details>`;
    bindCarousel(el);
    setSelbar();
  }
  function setSelbar() {
    let bar = doc.getElementById('selbar');
    const d = S.draft;
    const sel = S.screen === 'wedstrijd' && S.sel && d && d.periodes ? S.sel : null;
    if (!sel) { if (bar) bar.remove(); doc.body.classList.remove('has-selbar'); return; }
    const code = codeOf(d.periodes[sel.p], sel.name);
    const locked = isLocked(d.locks, sel.p, sel.name);
    if (!bar) { bar = doc.createElement('div'); bar.id = 'selbar'; bar.className = 'selbar'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Geselecteerde speler'); doc.body.appendChild(bar); }
    bar.innerHTML = `<div class="selbar__text"><b>${esc(sel.name)}</b> · P${sel.p + 1} · ${esc(POS(code).label)}<small>Tik een speler in periode ${sel.p + 1} om te ruilen</small></div>
      <div class="selbar__btns">
        <button type="button" class="btn btn--sm btn--secondary" data-act="chip-menu">Positie…</button>
        <button type="button" class="icon-btn icon-btn--solid" data-act="chip-lock" aria-pressed="${locked}" aria-label="${locked ? 'Losmaken' : 'Vastzetten'}" title="${locked ? 'Losmaken' : 'Vastzetten'}">${locked ? '🔓' : '🔒'}</button>
        <button type="button" class="icon-btn icon-btn--solid" data-act="sel-clear" aria-label="Selectie opheffen">✕</button></div>`;
    doc.body.classList.add('has-selbar');
  }
  function renderActions() {
    const el = $('#w-actions'); if (!el) return;
    const d = S.draft;
    if (!d.periodes) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    const saved = d.savedId != null ? findMatch(d.savedId) : null;
    const by = saved ? byShort(saved) : '';
    const status = saved && !d.dirty ? `<p class="saved-line is-saved">✓ Opgeslagen${by ? ` ${esc(by)}` : saved.updatedAt ? ` om ${esc(whenTxt(saved.updatedAt))}` : ''}</p>`
      : saved ? `<p class="saved-line is-dirty">● Wijzigingen nog niet opgeslagen${by ? `<small> · laatste versie ${esc(by)}</small>` : ''}</p>` : '<p class="saved-line">Nog niet opgeslagen</p>';
    const saveLabel = !saved ? '✅ Opslaan' : d.dirty ? '💾 Wijzigingen opslaan' : '✓ Opgeslagen';
    el.innerHTML = `<h2 class="card__title"><span class="step-num" aria-hidden="true">5</span> Klaar!</h2>
      ${status}
      <div class="btn-grid">
        <button type="button" class="btn ${saved && !d.dirty ? 'btn--secondary' : 'btn--success'} btn--lg" data-act="save">${saveLabel}</button>
        <button type="button" class="btn btn--secondary btn--lg" data-act="share">📤 Delen</button>
        <button type="button" class="btn btn--primary btn--lg btn-grid__wide" data-act="start-live">▶️ Start live</button>
      </div>
      ${saved ? `<div class="subcard"><h3 class="subcard__title">⚽ Uitslag</h3>${scoreEditorHTML(saved)}</div>` : ''}
      <button type="button" class="btn btn--ghost btn--block" data-act="new-match">🆕 Nieuwe wedstrijd</button>`;
  }
  function scoreEditorHTML(m) {
    const s = m.score;
    return `<form class="score-edit" data-form="score" data-id="${esc(m.id)}" novalidate>
      <div class="score-edit__row">
        <label class="score-edit__team"><span class="score-edit__name">${esc(TEAM())}</span>
          <input class="score-num" name="home" type="number" inputmode="numeric" min="0" max="99" value="${s ? s.home : ''}" placeholder="–" aria-label="Doelpunten ${esc(TEAM())}"></label>
        <span class="score-edit__dash" aria-hidden="true">–</span>
        <label class="score-edit__team"><span class="score-edit__name">${esc(m.tegenstander || 'Tegenstander')}</span>
          <input class="score-num" name="away" type="number" inputmode="numeric" min="0" max="99" value="${s ? s.away : ''}" placeholder="–" aria-label="Doelpunten ${esc(m.tegenstander || 'tegenstander')}"></label>
      </div>
      <div class="score-edit__btns"><button type="submit" class="btn btn--primary btn--sm">💾 Uitslag opslaan</button>
        ${s ? `<button type="button" class="btn btn--ghost btn--sm" data-act="score-clear" data-id="${esc(m.id)}">Wissen</button>` : ''}</div>
    </form>`;
  }
  function refreshDraftUI(parts) {
    if (S.screen !== 'wedstrijd') return;
    renderConflict();
    (parts || ['info', 'aanwezig', 'keepers', 'generate', 'schema', 'actions']).forEach(p => ({
      info: renderInfo, aanwezig: renderAanwezig, keepers: renderKeepers, generate: renderGenerate, schema: renderSchema, actions: renderActions,
    })[p]());
    renderProgress();
  }

  // ── Wedstrijd: acties ──────────────────────────────────────────────
  function toggleAttendance(name) {
    const d = S.draft;
    if (d.aanwezig.includes(name)) d.aanwezig = d.aanwezig.filter(n => n !== name);
    else {
      // in selectie-volgorde terugzetten
      const order = St.getSquad().players.map(p => p.name).concat(d.guests);
      d.aanwezig = orderNames(d.aanwezig.concat(name), order);
    }
    ensureKeepers(d); changed();
    refreshDraftUI(['aanwezig', 'keepers', 'generate', 'schema', 'actions']);
  }
  function cleanLocks(d) {
    return (d.locks || []).filter(l => {
      if (!d.aanwezig.includes(l.player) || l.period >= d.periods || l.period < 0) return false;
      const k = d.keepers[l.period];
      if (l.code === 'K') return k === l.player;
      return k !== l.player;
    }).map(l => ({ period: l.period, player: l.player, code: l.code }));
  }
  function pushUndo() {
    const d = S.draft;
    S.undo.push(clone({ periodes: d.periodes, keepers: d.keepers, locks: d.locks, sig: d.sig, sameKeeper: d.sameKeeper, formatie: d.formatie }));
    if (S.undo.length > 30) S.undo.shift();
    dismissActionToasts();
  }
  function doUndo() {
    const snap = S.undo.pop(); if (!snap) return;
    dismissActionToasts();
    Object.assign(S.draft, snap); S.draft.dirty = true; S.sel = null; S.genWarnings = [];
    persistDraft();
    refreshDraftUI(['aanwezig', 'keepers', 'generate', 'schema', 'actions']);
    toast('Laatste wijziging teruggedraaid', 'info');
  }
  function doGenerate(newSeed) {
    const d = S.draft;
    if (d.aanwezig.length < MIN_PLAYERS()) { toast(`Minimaal ${MIN_PLAYERS()} spelers nodig.`, 'warn'); scrollIntoView($('#w-aanwezig')); return; }
    if (!keepersValid(d)) { toast('Kies eerst de keepers.', 'warn'); scrollIntoView($('#w-keepers')); return; }
    if (!modFn('Scheduler', 'generate')) { reportError(new Error('Scheduler ontbreekt'), 'De rekenmodule is niet geladen — herlaad de pagina.'); return; }
    const first = !d.periodes;
    const locks = cleanLocks(d);
    const before = d.periodes ? JSON.stringify(d.periodes) : null;
    let res = null; let seed = d.seed || randSeed();
    for (let attempt = 0; attempt < (newSeed ? 6 : 1); attempt++) {
      if (newSeed) seed = randSeed();
      res = callMod('Scheduler', 'generate', [{
        players: d.aanwezig.slice(), keepers: d.keepers.slice(), periods: d.periods,
        history: historyExcl(d.savedId), squad: St.getSquad(), seed, locks: clone(locks), formation: draftFormation(d),
      }], null, 'Het schema kon niet gemaakt worden.');
      if (!res || !Array.isArray(res.periodes) || !res.periodes.length) break;
      if (!newSeed || JSON.stringify(res.periodes.map(normPeriod)) !== before) break;
    }
    if (!res || !Array.isArray(res.periodes) || !res.periodes.length) { if (res) toast('Het schema kon niet gemaakt worden.', 'error'); return; }
    if (d.periodes) pushUndo();
    d.periodes = res.periodes.map(normPeriod);
    d.periods = d.periodes.length;
    d.periodes.forEach((per, i) => {
      const rk = Array.isArray(res.keepers) ? res.keepers[i] : null;
      const k = rk && per.posities[rk] === 'K' ? rk : Object.keys(per.posities).find(n => per.posities[n] === 'K');
      if (k) d.keepers[i] = k;
    });
    d.seed = seed; d.locks = locks; d.sig = sigOf(d); d.dirty = true;
    S.sel = null;
    S.genWarnings = Array.isArray(res.warnings) ? res.warnings.filter(w => typeof w === 'string') : [];
    persistDraft();
    if (newSeed && before && JSON.stringify(d.periodes) === before) toast('Geen ander schema mogelijk met deze keuzes en vastzettingen.', 'info');
    else if (newSeed) toast('Nieuw schema gemaakt', 'success', { action: { label: 'Ongedaan', fn: doUndo } });
    refreshDraftUI(['keepers', 'generate', 'schema', 'actions']);
    if (first) setTimeout(() => scrollIntoView($('#w-schema')), 30);
  }
  function afterEdit(msg) {
    const d = S.draft;
    d.sig = sigOf(d); d.dirty = true; S.genWarnings = [];
    persistDraft();
    refreshDraftUI(['keepers', 'schema', 'actions']);
    if (msg) toast(msg, 'info', { action: { label: 'Ongedaan', fn: doUndo }, ms: 3500 });
  }
  function moveLock(d, p, name, code) { d.locks.forEach(l => { if (l.period === p && l.player === name) l.code = code; }); }
  function doSwap(p, a, b) {
    const d = S.draft; const per = d.periodes[p];
    const ca = codeOf(per, a), cb = codeOf(per, b);
    if (!ca || !cb) return;
    if (ca === cb) { S.sel = null; renderSchema(); toast(`${a} en ${b} staan al allebei op ${POS(ca).label.toLowerCase()}.`, 'info'); return; }
    pushUndo();
    setCode(per, a, cb); setCode(per, b, ca);
    if (ca === 'K') d.keepers[p] = b;
    if (cb === 'K') d.keepers[p] = a;
    moveLock(d, p, a, cb); moveLock(d, p, b, ca);
    S.sel = null;
    afterEdit(`P${p + 1}: ${a} ⇄ ${b}`);
  }
  function partnerFor(d, p, name, code) {
    const per = d.periodes[p];
    const cands = namesOf([per]).filter(n => n !== name && codeOf(per, n) === code);
    cands.sort((x, y) => isLocked(d.locks, p, x) - isLocked(d.locks, p, y));
    return cands[0] || null;
  }
  function doSetPos(p, name, code) {
    const d = S.draft; const per = d.periodes[p];
    const cur = codeOf(per, name);
    closeSheet(true);
    if (cur === code) { S.sel = null; renderSchema(); return; }
    const partner = partnerFor(d, p, name, code);
    if (partner) { doSwap(p, name, partner); return; }
    pushUndo();
    setCode(per, name, code);
    if (code === 'K') d.keepers[p] = name;
    else if (cur === 'K') d.keepers[p] = '';
    moveLock(d, p, name, code);
    S.sel = null;
    afterEdit(`P${p + 1}: ${name} → ${POS(code).label}`);
  }
  function toggleLock(p, name) {
    const d = S.draft;
    const code = codeOf(d.periodes[p], name); if (!code) return;
    pushUndo();
    if (isLocked(d.locks, p, name)) { d.locks = d.locks.filter(l => !(l.period === p && l.player === name)); toast(`${name} in P${p + 1} losgemaakt`, 'info'); }
    else { d.locks.push({ period: p, player: name, code }); toast(`🔒 ${name} staat vast als ${POS(code).label.toLowerCase()} in P${p + 1}. “Ander schema” houdt dit vast.`, 'success'); }
    d.dirty = true; persistDraft();
    renderSchema(); renderGenerate();
  }
  function onChip(p, name) {
    const sel = S.sel;
    if (!sel) { S.sel = { p, name }; renderSchema(); return; }
    if (sel.p === p && sel.name === name) { openChipSheet(p, name); return; }
    if (sel.p === p) { doSwap(p, sel.name, name); return; }
    S.sel = { p, name }; renderSchema();
  }
  function openChipSheet(p, name) {
    const d = S.draft; const per = d.periodes[p]; if (!per) return;
    const cur = codeOf(per, name); const locked = isLocked(d.locks, p, name);
    const opts = EDIT_CODES.map(code => {
      const partner = code === cur ? null : partnerFor(d, p, name, code);
      const sub = code === cur ? 'huidige positie' : partner ? `ruilt met ${partner}` : '';
      return `<button type="button" class="opt opt--pos${code === cur ? ' is-current' : ''}" data-act="set-pos" data-p="${p}" data-name="${esc(name)}" data-code="${code}"${code === cur ? ' aria-current="true"' : ''}>
        <span class="pb pb--${code} pb--mini" aria-hidden="true">${esc(POS(code).short || code)}</span>
        <span class="opt__text"><b>${esc(POS(code).icon)} ${esc(POS(code).label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${code === cur ? '<span class="opt__check" aria-hidden="true">✓</span>' : ''}</button>`;
    }).join('');
    openSheet({
      title: `${esc(name)} <small class="sheet__sub">Periode ${p + 1}</small>`,
      body: `<div class="opt-list">${opts}</div>
        <button type="button" class="opt opt--lock" data-act="toggle-lock" data-p="${p}" data-name="${esc(name)}">
          <span class="opt__icon" aria-hidden="true">${locked ? '🔓' : '🔒'}</span><span class="opt__text"><b>${locked ? 'Losmaken' : 'Vastzetten'}</b><small>${locked ? 'Mag weer verschuiven bij een nieuw schema' : 'Blijft staan bij “Ander schema”'}</small></span></button>`,
      onClose: () => { S.sel = null; renderSchema(); },
    });
  }
  function buildMatch(d) {
    const existing = d.savedId != null ? findMatch(d.savedId) : null;
    const tegenstander = d.tegenstander.trim() || 'Onbekend';
    const periodes = d.periodes.map(per => {
      const posities = {}; Object.entries(per.posities).forEach(([n, c]) => { if (FIELD.includes(c)) posities[n] = c; });
      return { posities, wissels: per.wissels.filter(n => !posities[n]) };
    });
    const out = Object.assign({}, existing || {}, {
      id: existing ? existing.id : (d.savedId != null ? d.savedId : Date.now()),
      titel: titelOf(tegenstander, d.thuisUit),
      datum: d.datum || todayISO(),
      tegenstander, thuisUit: d.thuisUit,
      score: existing && existing.score ? existing.score : null,
      periodes, v: 2, aanwezig: d.aanwezig.slice(), keepers: d.keepers.slice(),
      // nieuw (optioneel, v1 negeert het): formatie waarmee gespeeld wordt
      formatie: d.formatie || DEFAULT_FORMATIE(), format: { formation: draftFormation(d) },
    });
    // Aanvoerder: gekozen, of volgens het rooster (niet achteraf invullen bij een gespeelde wedstrijd)
    const cap = draftCaptain(d).name;
    if (cap) out.aanvoerder = cap; else delete out.aanvoerder;
    return out;
  }
  // Eén opslag tegelijk: een dubbele tik (of "Opslaan" + "Start live") tijdens een trage Firebase-flush
  // mag geen tweede wedstrijd met een nieuw Date.now()-id aanmaken.
  let savePending = null;
  function doSave() {
    if (savePending) return savePending;
    savePending = doSaveNow().finally(() => { savePending = null; });
    return savePending;
  }
  async function doSaveNow() {
    const d = S.draft;
    if (!d.periodes || !d.periodes.length) { toast('Maak eerst een wisselschema — zonder schema kan er niets opgeslagen worden.', 'warn'); scrollIntoView($('#w-generate')); return null; }
    if (isStale(d)) {
      const ok = await confirmDialog({ title: 'Schema is niet bijgewerkt', message: 'Aanwezigheid, keepers of formatie zijn gewijzigd na het maken van het schema. Toch dit schema opslaan?', ok: 'Toch opslaan', cancel: 'Eerst bijwerken' });
      if (!ok) { scrollIntoView($('#w-schema')); return null; }
    }
    // Intussen door een andere trainer gewijzigd? Niet stil overschrijven.
    const c = remoteConflict(d);
    if (c) {
      const who = conflictWho(c); const w = whenTxt(c.at);
      const ok = await confirmDialog({ title: 'Opstelling is intussen gewijzigd',
        message: `${who} ${who.startsWith('Jij') ? 'hebt' : 'heeft'} deze opstelling${w ? ` om ${w}` : ''} gewijzigd. Als je nu opslaat, vervang je die versie door de jouwe.`,
        ok: 'Mijn versie opslaan', cancel: 'Annuleren', danger: true });
      if (!ok) { renderConflict(); root.scrollTo(0, 0); return null; }
    }
    // Nieuwe wedstrijd terwijl er al een opstelling voor dezelfde datum en tegenstander is (bv. van de andere trainer)?
    if (d.savedId == null) {
      const dup = duplicateOf(d);
      if (dup) {
        const by = dup.createdBy || dup.updatedBy;
        const ok = await confirmDialog({ title: 'Er is al een opstelling',
          message: `${by ? `${isMe(by) ? 'Je hebt' : `${by} heeft`} al` : 'Er staat al'} een opstelling tegen ${dup.tegenstander} voor ${fmtDate(dup.datum)} opgeslagen. Toch een tweede wedstrijd opslaan?`,
          ok: 'Toch opslaan', cancel: 'Annuleren' });
        if (!ok) {
          toast('Niet opgeslagen. Bekijk de bestaande opstelling bij 📊 Seizoen.', 'info', { action: { label: 'Bekijk', fn: () => go('seizoen', { matchId: dup.id, top: true }) } });
          return null;
        }
      }
    }
    const match = buildMatch(d);
    let saved;
    try { saved = await St.saveMatch(match); } catch (e) {
      // Store.saveMatch schrijft lokaal vóór de (eventueel time-out-ende) flush: staat hij er toch, dan id vasthouden.
      if (findMatch(match.id)) { d.savedId = match.id; persistDraft(true); }
      reportError(e, errMsg(e, 'Opslaan mislukt. Probeer het nog eens.')); return null;
    }
    const rec = saved && saved.id != null ? saved : match;
    d.savedId = rec.id; d.dirty = false;
    d.aanvoerder = typeof match.aanvoerder === 'string' ? match.aanvoerder : '';
    const cur = findMatch(rec.id) || rec;
    d.baseUpdatedAt = +cur.updatedAt || Date.now(); d.baseSig = lineupSig(cur);
    persistDraft(true);
    refreshDraftUI(['info', 'actions']);
    toast('Opgeslagen ✓', 'success');
    return rec;
  }
  // Opgeslagen wedstrijd met dezelfde datum en (ongeveer) dezelfde tegenstander als dit concept
  function sameOpp(a, b) {
    const x = nameKey(a), y = nameKey(b);
    return !!x && !!y && x !== 'onbekend' && (x === y || x.includes(y) || y.includes(x));
  }
  function duplicateOf(d) {
    if (!d.tegenstander.trim()) return null;
    return St.getMatches().find(m => m.datum === d.datum && !sameId(m.id, d.savedId) && sameOpp(m.tegenstander, d.tegenstander)) || null;
  }
  async function startLiveFromDraft() {
    const d = S.draft;
    let m = d.savedId != null && !d.dirty ? findMatch(d.savedId) : null;
    if (!m) m = await doSave();
    if (m) go('live', { matchId: m.id, top: true });
  }
  async function newMatch() {
    if (hasUnsaved(S.draft)) {
      const ok = await confirmDialog({ title: 'Nieuwe wedstrijd?', message: 'Je huidige schema is nog niet opgeslagen. Weggooien en opnieuw beginnen?', ok: 'Ja, nieuwe wedstrijd', danger: true });
      if (!ok) return;
    }
    const nx = draftForNext();
    const same = nx.d.savedId != null && sameId(nx.d.savedId, S.draft.savedId);
    S.draft = same ? newDraft() : nx.d; S.undo = []; S.sel = null; S.genWarnings = []; S.carouselX = {};
    persistDraft(true);
    renderWedstrijd();
    root.scrollTo(0, 0);
    toast('Nieuwe wedstrijd gestart', 'info');
  }
  async function addGuest() {
    const name = await promptDialog({ title: 'Gastspeler toevoegen', label: 'Naam', placeholder: 'bijv. Sam (JO9)', ok: 'Toevoegen', hint: 'Alleen voor deze wedstrijd. Vaste spelers voeg je toe bij 👥 Team.' });
    if (name == null) return;
    const n = name.trim().replace(/\s+/g, ' ');
    if (!n) return;
    const err = nameError(n);
    if (err) { toast(err, 'warn'); return; }
    const d = S.draft;
    const all = St.getSquad().players.map(p => p.name).concat(d.guests);
    const existing = all.find(x => nameKey(x) === nameKey(n));
    if (existing) {
      if (!d.aanwezig.includes(existing)) toggleAttendance(existing);
      toast(`${existing} staat er al bij`, 'info'); return;
    }
    d.guests.push(n); d.aanwezig.push(n);
    ensureKeepers(d); changed();
    refreshDraftUI(['aanwezig', 'keepers', 'generate', 'schema', 'actions']);
    toast(`${n} toegevoegd als gast`, 'success');
  }

  // ═══════════════════════════════════════════════════════════════════
  // Delen (PNG / WhatsApp / Excel)
  // ═══════════════════════════════════════════════════════════════════
  function openShare(match) {
    S.shareMatch = match;
    openSheet({
      title: 'Delen',
      body: `<div class="opt-list">
        <button type="button" class="opt" data-act="share-wa"><span class="opt__icon" aria-hidden="true">💬</span><span class="opt__text"><b>WhatsApp-tekst</b><small>Opstelling per periode als bericht</small></span></button>
        <button type="button" class="opt" data-act="share-png"><span class="opt__icon" aria-hidden="true">🖼️</span><span class="opt__text"><b>Afbeelding (PNG)</b><small>Handig voor de ouder-app</small></span></button>
        <button type="button" class="opt" data-act="share-xlsx"><span class="opt__icon" aria-hidden="true">📗</span><span class="opt__text"><b>Excel</b><small>Zelfde indeling als vroeger</small></span></button>
      </div>`,
    });
  }
  function fallbackWhatsapp(m, st) {
    const times = periodTimes(m.periodes.length, st.minutes);
    const lines = [`⚽ *${m.titel}*`, fmtDate(m.datum, { weekday: 'long', day: 'numeric', month: 'long' }), ''];
    m.periodes.forEach((per, i) => {
      const g = groupByCode(per, m.aanwezig);
      lines.push(`*Periode ${i + 1}* (${times[i]})`);
      FIELD.forEach(c => { if (g[c].length) lines.push(`${POS(c).icon} ${g[c].join(', ')}`); });
      lines.push(`🪑 ${g.W.join(', ') || '–'}`, '');
    });
    return lines.join('\n').trim();
  }
  async function shareWhatsapp(m) {
    const st = settingsFor(m);
    let text = null;
    const f = modFn('IO', 'whatsappText');
    if (f) { try { text = f(m, { settings: st }); } catch (e) { console.warn(e); } }
    if (!text) text = fallbackWhatsapp(m, st);
    if (navigator.share) {
      try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    let copied = false;
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); copied = true; } } catch (e) { copied = false; }
    toast(copied ? 'Tekst gekopieerd — WhatsApp wordt geopend' : 'WhatsApp wordt geopend', 'success');
    try { root.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener'); } catch (e) { /* popup geblokkeerd */ }
  }
  async function sharePNG(m) {
    const f = modFn('IO', 'exportPNG');
    if (!f) { reportError(new Error('IO.exportPNG ontbreekt'), 'De exportmodule is niet geladen.'); return; }
    try { await f(m, { settings: settingsFor(m) }); } catch (e) { if (!(e && e.name === 'AbortError')) reportError(e, 'Afbeelding maken mislukt.'); }
  }
  function shareExcel(matches) {
    if (typeof root.XLSX === 'undefined') { toast('Excel is nu niet beschikbaar (geen internet?). Probeer het later nog eens.', 'warn'); return; }
    const f = modFn('IO', 'exportExcel');
    if (!f) { reportError(new Error('IO.exportExcel ontbreekt'), 'De exportmodule is niet geladen.'); return; }
    try { f(matches, { settings: settings() }); toast('Excel-bestand gemaakt', 'success'); } catch (e) { reportError(e, 'Excel maken mislukt.'); }
  }

  // ═══════════════════════════════════════════════════════════════════
  // Scherm: Live
  // ═══════════════════════════════════════════════════════════════════
  function unmountLive() {
    if (S.liveMounted == null) return;
    S.liveMounted = null;
    const f = modFn('Live', 'unmount');
    if (f) try { f(); } catch (e) { console.warn('[JO10] Live.unmount', e); }
  }
  function exitLive(info) {
    const id = S.liveMounted;
    unmountLive();
    S.liveMatchId = null; saveUI();
    if (S.screen === 'live') renderLive();
    if (info && info.reason === 'stopped') {   // per ongeluk gestart: live gestopt zonder af te ronden
      toast(info.clearedScore ? '⏹️ Live gestopt · klok en score staan weer op 0' : '⏹️ Live gestopt · de klok staat weer op 0', 'info');
      return;
    }
    // Live wist zijn klokstatus alleen bij "Afronden"; bij "‹ Terug" loopt de klok door.
    let running = false;
    try { running = String(id) in JSON.parse(localStorage.getItem(C().LS_LIVE || 'jo10_live_v2') || '{}'); } catch (e) { /* negeren */ }
    if (id != null && !running) {
      const m = rawMatch(id), sc = m && m.score;
      toast(sc ? `🏁 Eindstand ${sc.home}–${sc.away} opgeslagen` : '🏁 Wedstrijd afgerond', 'success');
    } else if (id != null) {
      toast('⏱️ De klok loopt door — tik de wedstrijd aan om terug te gaan.');
    }
  }
  // Live geeft alleen een patch { id, score, goals }. Altijd mergen in de ACTUELE versie uit de Store, zodat
  // wijzigingen van een ander toestel (opstelling, notitie…) niet door een verouderde kopie overschreven worden.
  const LIVE_FIELDS = ['score', 'goals'];
  function onLiveUpdate(patch) {
    if (!patch || patch.id == null) return;
    const cur = rawMatch(patch.id);
    if (!cur) { reportError(new Error('live: wedstrijd niet gevonden'), 'Deze wedstrijd bestaat niet meer — live-stand niet opgeslagen.'); return; }
    const next = Object.assign({}, cur);
    LIVE_FIELDS.forEach(k => { if (Object.prototype.hasOwnProperty.call(patch, k)) next[k] = clone(patch[k]); });
    Promise.resolve().then(() => St.saveMatch(next)).catch(e => reportError(e, errMsg(e, 'Opslaan van de live-stand mislukt.')));
  }
  function mountLive(el, m) {
    if (sameId(S.liveMounted, m.id) && $('#live-host', el)) return;
    unmountLive();
    if (!modFn('Live', 'mount')) {
      el.innerHTML = `<div class="container"><div class="card empty"><div class="empty__icon" aria-hidden="true">⏱️</div>
        <p><b>De live-module is niet geladen.</b></p><p class="hint">Herlaad de pagina of probeer het straks opnieuw.</p>
        <button type="button" class="btn btn--secondary" data-act="live-exit">← Terug</button></div></div>`;
      reportError(new Error('Live ontbreekt'), 'De live-module is niet geladen.');
      return;
    }
    el.innerHTML = '<div class="live-host" id="live-host"></div>';
    try {
      JO10.Live.mount($('#live-host', el), { match: clone(m), settings: settingsFor(m), onUpdate: onLiveUpdate, onExit: exitLive });
      S.liveMounted = m.id;
    } catch (e) {
      S.liveMounted = null; S.liveMatchId = null; saveUI();
      reportError(e, 'Live-modus kon niet starten.');
      renderLiveList(el);
    }
  }
  function renderLive() {
    const el = screenEl('live');
    if (S.liveMatchId != null) {
      const m = findMatch(S.liveMatchId);
      if (m) { mountLive(el, m); return; }
      S.liveMatchId = null; saveUI();
    }
    unmountLive();
    renderLiveList(el);
  }
  function matchRowHTML(m, act, extra) {
    const r = resultOf(m);
    const badge = r ? `<span class="res res--${r}" title="${RESULT_LABEL[r]}">${r} <b>${m.score.home}–${m.score.away}</b></span>` : '<span class="res res--none">–</span>';
    const d = parseISO(m.datum);
    return `<button type="button" class="mrow" data-act="${act}" data-id="${esc(m.id)}">
      <span class="mrow__date" aria-hidden="true"><b>${d ? d.getDate() : '?'}</b><small>${d ? esc(d.toLocaleDateString('nl-NL', { month: 'short' })) : ''}</small></span>
      <span class="mrow__main"><span class="mrow__opp">${m.thuisUit === 'uit' ? '✈️' : '🏠'} ${esc(m.tegenstander || m.titel || 'Onbekend')}</span>
        <span class="mrow__meta">${esc(fmtDate(m.datum, { weekday: 'long', day: 'numeric', month: 'long' }))}</span>
        ${byShort(m) ? `<span class="mrow__by">✏️ ${esc(byShort(m))}</span>` : ''}</span>
      ${extra || badge}</button>`;
  }
  function renderLiveList(el) {
    const ms = St.getMatches(); const today = todayISO();
    const todays = ms.filter(m => m.datum === today).reverse();
    const recent = ms.filter(m => m.datum !== today).sort(byDate).reverse().slice(0, 6);
    const d = S.draft;
    const unsaved = d && d.periodes && (d.dirty || d.savedId == null);
    const goIcon = '<span class="mrow__go" aria-hidden="true">▶️</span>';
    el.innerHTML = `<div class="container">
      <div class="page-head"><h1 class="page-title">⏱️ Live</h1><p class="hint">Klok, wissels en score tijdens de wedstrijd.</p></div>
      ${unsaved ? `<div class="card card--accent"><p><b>Je opstelling${d.tegenstander ? ` tegen ${esc(d.tegenstander)}` : ''} is nog niet opgeslagen.</b></p>
        <button type="button" class="btn btn--primary btn--block btn--lg" data-act="start-live">▶️ Opslaan & live starten</button></div>` : ''}
      ${todays.length ? `<div class="card"><h2 class="card__title">Vandaag</h2><div class="mlist">${todays.map(m => matchRowHTML(m, 'live-match', goIcon)).join('')}</div></div>` : ''}
      ${recent.length ? `<div class="card"><h2 class="card__title">Andere wedstrijden</h2><div class="mlist">${recent.map(m => matchRowHTML(m, 'live-match', goIcon)).join('')}</div></div>` : ''}
      ${!todays.length && !recent.length && !unsaved ? `<div class="card empty"><div class="empty__icon" aria-hidden="true">📋</div>
        <p><b>Nog geen opstelling klaar.</b></p><p class="hint">Maak eerst een wisselschema, daarna kun je hier live meekijken.</p>
        <button type="button" class="btn btn--primary" data-act="go" data-screen="wedstrijd">⚽ Opstelling maken</button></div>` : ''}
    </div>`;
  }

  // ═══════════════════════════════════════════════════════════════════
  // Scherm: Seizoen
  // ═══════════════════════════════════════════════════════════════════
  function fallbackStats(matches, names) {
    const out = {}; names.forEach(n => { out[n] = { matches: 0, periods: 0, K: 0, V: 0, M: 0, S: 0, W: 0 }; });
    matches.forEach(m => {
      const seen = new Set();
      (m.periodes || []).forEach(per => names.forEach(n => {
        const c = codeOf(per, n); if (!c) return;
        out[n][c]++; out[n].periods++; seen.add(n);
      }));
      seen.forEach(n => out[n].matches++);
    });
    return out;
  }
  function seasonRows(matches) {
    const sq = St.getSquad();
    const names = sq.players.map(p => p.name);
    let st = null;
    const f = modFn('Scheduler', 'stats');
    const hist = canonMatches(matches);
    if (f) { try { st = f(hist, names.slice()); } catch (e) { reportError(e, 'Statistiek kon niet berekend worden.'); } }
    if (!st || typeof st !== 'object') st = fallbackStats(hist, names);
    return sq.players.map(p => {
      const s = st[p.name] || {};
      const K = +s.K || 0, V = +s.V || 0, M = +s.M || 0, Sx = +s.S || 0, W = +s.W || 0;
      const played = K + V + M + Sx, total = played + W;
      return { name: p.name, active: p.active, matches: +s.matches || 0, K, V, M, S: Sx, W, total, pct: total ? Math.round(played / total * 100) : null };
    }).filter(r => r.active || r.total > 0);
  }
  // ── Posities afgelopen wedstrijden: per speler per wedstrijd de positie in elke periode ──
  const POSN_KEY = 'jo10_posn_v1';
  const POSN_OPTIONS = [3, 5, 10, 0];   // 0 = alle
  function posN() { const raw = lsGet(POSN_KEY); const v = raw == null || raw === '' ? NaN : +raw; return POSN_OPTIONS.includes(v) ? v : 5; }
  function posHistoryHTML(all) {
    const today = todayISO();
    const played = canonMatches(all.filter(m => m && Array.isArray(m.periodes) && m.periodes.length && (m.score || (m.datum && m.datum <= today))))
      .sort(byDate).reverse();
    if (!played.length) return '';
    const n = posN();
    const list = n ? played.slice(0, n) : played;
    const sq = St.getSquad();
    const names = uniq(sq.players.filter(p => p.active).map(p => p.name)
      .concat(...list.map(m => namesOf(m.periodes)).map(a => a.filter(x => sq.players.some(p => p.name === x)))));
    const order = new Map(sq.players.map((p, i) => [p.name, i]));
    names.sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b));
    const head = list.map(m => {
      const d = parseISO(m.datum);
      return `<th scope="col" class="ph__match" title="${esc(`${m.tegenstander || ''} · ${fmtDate(m.datum)}`)}">
        <button type="button" class="ph__mbtn" data-act="open-match" data-id="${esc(m.id)}">
          <span class="ph__date">${d ? `${d.getDate()}/${d.getMonth() + 1}` : '–'}</span>
          <span class="ph__opp">${esc((m.tegenstander || '?').slice(0, 9))}</span></button></th>`;
    }).join('');
    const rows = names.map(nm => {
      const tot = { K: 0, V: 0, M: 0, S: 0, W: 0 };
      const cells = list.map(m => {
        const codes = m.periodes.map(per => codeOf(per, nm));
        if (codes.every(c => !c)) return '<td class="ph__cell ph__cell--away"><span class="ph__away">afw.</span></td>';
        codes.forEach(c => { if (c && tot[c] != null) tot[c]++; });
        return `<td class="ph__cell"><span class="ph__codes">${codes.map((c, i) => c
          ? `<span class="pd pd--${c}" title="P${i + 1}: ${esc(POS(c).label)}">${esc(POS(c).short || c)}</span>`
          : '<span class="pd pd--none">·</span>').join('')}</span></td>`;
      }).join('');
      const totHTML = ['K', 'V', 'M', 'S', 'W'].filter(c => tot[c]).map(c => `<span class="pt pt--${c}">${tot[c]}${esc(POS(c).short || c)}</span>`).join('') || '–';
      return `<tr><th scope="row" class="ph__name">${esc(nm)}</th>${cells}<td class="ph__tot">${totHTML}</td></tr>`;
    }).join('');
    const seg = POSN_OPTIONS.map(v => `<button type="button" class="seg__btn" data-act="posn" data-v="${v}" aria-pressed="${n === v}">${v ? v : 'Alle'}</button>`).join('');
    return `<div class="card" id="pos-history"><div class="card__head"><h2 class="card__title">🧩 Posities afgelopen wedstrijden</h2></div>
      <div class="ph__ctl"><span class="ph__ctl-label" id="lbl-posn">Aantal wedstrijden</span>
        <div class="seg seg--sm" role="group" aria-labelledby="lbl-posn">${seg}</div></div>
      <div class="table-wrap"><table class="ph"><thead><tr><th scope="col" class="ph__name">Speler</th>${head}<th scope="col" class="ph__tot">Totaal</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <p class="hint">Per wedstrijd de positie in periode 1 t/m ${Math.max(...list.map(m => m.periodes.length))}, nieuwste wedstrijd links. Tik op een wedstrijd voor de opstelling.</p>
      ${legendHTML()}</div>`;
  }

  function renderSeizoen() {
    const el = screenEl('seizoen');
    if (S.season.detailId != null) {
      const m = findMatch(S.season.detailId);
      if (m) { renderDetail(el, m); return; }
      S.season.detailId = null;
    }
    const ms = St.getMatches();
    const today = todayISO();
    const played = ms.filter(m => m.score || (m.datum && m.datum <= today));
    const scored = ms.filter(m => m.score);
    const rec = { W: 0, G: 0, V: 0 }; let gf = 0, ga = 0;
    scored.forEach(m => { rec[resultOf(m)]++; gf += m.score.home; ga += m.score.away; });
    const rows = seasonRows(ms);
    const { sort, dir } = S.season;
    rows.sort((a, b) => {
      const va = a[sort], vb = b[sort];
      if (sort === 'name') return dir * a.name.localeCompare(b.name);
      return dir * ((va == null ? -1 : va) - (vb == null ? -1 : vb)) || a.name.localeCompare(b.name);
    });
    const cols = [['name', 'Speler'], ['matches', 'Wed'], ['K', '🧤'], ['V', '🛡️'], ['M', '⚙️'], ['S', '⚡'], ['W', '🪑'], ['pct', 'Speeltijd']];
    const colTitle = { matches: 'Wedstrijden', K: 'Keeper', V: 'Verdediger', M: 'Middenveld', S: 'Spits', W: 'Wissel', pct: '% van de periodes gespeeld', name: 'Naam' };
    const th = cols.map(([k, l]) => {
      const active = sort === k;
      return `<th scope="col" class="st__th st__th--${k}" aria-sort="${active ? (dir > 0 ? 'ascending' : 'descending') : 'none'}">
        <button type="button" class="st__sort${active ? ' is-active' : ''}" data-act="sort" data-k="${k}" title="${esc(colTitle[k])}" aria-label="Sorteer op ${esc(colTitle[k])}">${l}<span class="st__arrow" aria-hidden="true">${active ? (dir > 0 ? '▲' : '▼') : ''}</span></button></th>`;
    }).join('');
    const tb = rows.map(r => `<tr${r.active ? '' : ' class="is-inactive"'}><th scope="row" class="st__name">${esc(r.name)}</th>
      <td>${r.matches || '–'}</td><td>${r.K || '–'}</td><td>${r.V || '–'}</td><td>${r.M || '–'}</td><td>${r.S || '–'}</td><td>${r.W || '–'}</td>
      <td class="st__pct">${r.pct == null ? '–' : `<span class="pbar" aria-hidden="true"><span style="width:${r.pct}%"></span></span><span>${r.pct}%</span>`}</td></tr>`).join('');
    // topscorers
    const goals = {};
    canonMatches(ms).forEach(m => (Array.isArray(m.goals) ? m.goals : []).forEach(g => { if (g && g.team === 'home' && g.by) goals[g.by] = (goals[g.by] || 0) + 1; }));
    const scorers = Object.entries(goals).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
    const list = ms.slice().sort(byDate).reverse();
    el.innerHTML = `<div class="container">
      <div class="page-head"><h1 class="page-title">📊 Seizoen</h1></div>
      <div class="stat-cards">
        <div class="stat"><span class="stat__num">${played.length}</span><span class="stat__label">gespeeld</span></div>
        <div class="stat"><span class="stat__num stat__num--rec"><span class="c-W">${rec.W}</span>-<span class="c-G">${rec.G}</span>-<span class="c-V">${rec.V}</span></span><span class="stat__label">W-G-V</span></div>
        <div class="stat"><span class="stat__num">${gf}<small>–</small>${ga}</span><span class="stat__label">doelpunten</span></div>
      </div>
      ${posHistoryHTML(ms)}
      ${captainCardHTML(ms)}
      ${trainingenHTML()}
      ${programmaHTML(ms)}
      <div class="card"><h2 class="card__title">Speeltijd & posities</h2>
        ${ms.length ? `<div class="table-wrap"><table class="st"><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>
        <p class="hint">Aantal periodes per positie over ${ms.length} wedstrijd${ms.length === 1 ? '' : 'en'}. Tik op een kolomkop om te sorteren.</p>` : '<p class="hint">Nog geen wedstrijden opgeslagen.</p>'}
      </div>
      ${scorers.length ? `<div class="card"><h2 class="card__title">⚽ Topscorers</h2><ol class="scorers">${scorers.map(([n, c], i) => `<li><span class="scorers__rank">${i + 1}</span><span class="scorers__name">${esc(n)}</span><span class="scorers__n">${c}</span></li>`).join('')}</ol></div>` : ''}
      <div class="card"><h2 class="card__title">Wedstrijden <span class="count-badge">${list.length}</span></h2>
        ${list.length ? `<div class="mlist">${list.map(m => matchRowHTML(m, 'open-match')).join('')}</div>` : `<div class="empty"><p class="hint">Hier verschijnen je opgeslagen wedstrijden.</p><button type="button" class="btn btn--primary" data-act="go" data-screen="wedstrijd">⚽ Eerste opstelling maken</button></div>`}
      </div></div>`;
  }
  function programmaHTML(ms) {
    if (!JO10.Fixtures) return '';
    if (!Cal.fixtures.length) {
      return `<div class="card"><h2 class="card__title">📅 Programma</h2>
        <p class="hint">${Cal.loading ? 'Kalender laden…' : Cal.trainings.length ? 'Er staan nog geen wedstrijden in de clubkalender. Zodra de club ze toevoegt, verschijnen ze hier vanzelf.' : 'De speelkalender is nog niet geladen.'}</p>
        <button type="button" class="btn btn--secondary btn--sm" data-act="cal-refresh">🔄 Kalender ophalen</button></div>`;
    }
    const up = fxFn('upcoming', [Cal.fixtures], []);
    const done = fxFn('past', [Cal.fixtures], []).slice().reverse();
    const row = (f, isPast) => {
      const m = fxFn('matchFor', [f, ms], null);
      const d = parseISO(f.datum);
      const r = m ? resultOf(m) : null;
      const sc = m && m.score ? m.score : f.score;
      const rr = r || (sc ? (sc.home > sc.away ? 'W' : sc.home < sc.away ? 'V' : 'G') : null);
      const right = rr ? `<span class="res res--${rr}" title="${RESULT_LABEL[rr]}">${rr} <b>${sc.home}–${sc.away}</b></span>`
        : isPast ? '<span class="res res--none">–</span>'
        : `<span class="fx-tag${m ? ' fx-tag--ok' : ''}">${m ? '✓ opstelling' : 'Opstelling ›'}</span>`;
      return `<button type="button" class="mrow" data-act="${m && isPast ? 'open-match' : 'fx-plan'}" data-id="${esc(m && isPast ? m.id : f.id)}">
        <span class="mrow__date" aria-hidden="true"><b>${d ? d.getDate() : '?'}</b><small>${d ? esc(d.toLocaleDateString('nl-NL', { month: 'short' })) : ''}</small></span>
        <span class="mrow__main"><span class="mrow__opp">${f.thuisUit === 'uit' ? '✈️' : '🏠'} ${esc(fxShort(f))}</span>
          <span class="mrow__meta">${esc([fmtDate(f.datum, { weekday: 'short' }) + (f.tijd ? ' ' + f.tijd : ''), f.soort && f.soort !== 'competitie' ? f.soort : '', f.locatie].filter(Boolean).join(' · '))}</span></span>
        ${right}</button>`;
    };
    return `<div class="card"><h2 class="card__title">📅 Programma <span class="count-badge">${up.length}</span></h2>
      ${up.length ? `<div class="mlist">${up.slice(0, S.fxAll ? up.length : 5).map(f => row(f, false)).join('')}</div>
        ${up.length > 5 ? `<button type="button" class="link-btn fx-more" data-act="fx-all">${S.fxAll ? 'Minder tonen' : `Alle ${up.length} wedstrijden`}</button>` : ''}`
        : '<p class="hint">Geen komende wedstrijden in de kalender.</p>'}
      ${done.length ? `<details class="fx-past"><summary>Gespeeld (${done.length})</summary><div class="mlist">${done.map(f => row(f, true)).join('')}</div></details>` : ''}
      <p class="hint">Tik op een wedstrijd om de opstelling voor te bereiden. Bron: ${esc(CAL_SOURCE[Cal.source] || 'clubsite')}.</p></div>`;
  }
  function renderDetail(el, m) {
    const r = resultOf(m);
    const st = settingsFor(m);
    const times = periodTimes(m.periodes.length, st.minutes);
    const order = Array.isArray(m.aanwezig) && m.aanwezig.length ? m.aanwezig : St.getSquad().players.map(p => p.name);
    const o = { editable: false, locks: [], sel: null, order, times, key: 'detail-' + m.id, board: m.id, captain: m.aanvoerder || '' };
    const goals = (Array.isArray(m.goals) ? m.goals : []).filter(Boolean);
    const view = S.view;
    el.innerHTML = `<div class="container">
      <div class="detail-top"><button type="button" class="btn btn--ghost btn--sm" data-act="close-detail">← Seizoen</button></div>
      <div class="card">
        <div class="detail-head"><h1 class="detail-title">${m.thuisUit === 'uit' ? '✈️' : '🏠'} ${esc(m.tegenstander || 'Onbekend')}</h1>
          <p class="hint">${esc(fmtDate(m.datum, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))} · ${m.thuisUit === 'uit' ? 'uit' : 'thuis'}${m.periodes.length ? ` · formatie ${esc(formatieId(matchFormation(m)))}` : ''}</p>
          ${m.aanvoerder ? `<p class="detail-cap">${CBAND} Aanvoerder: <b>${esc(m.aanvoerder)}</b></p>` : ''}
          ${byLong(m) ? `<p class="attrib"><span aria-hidden="true">✏️</span> <span>${esc(byLong(m))}</span></p>` : ''}
          ${r ? `<p class="detail-score res res--${r}">${RESULT_ICON[r]} ${RESULT_LABEL[r]} <b>${m.score.home}–${m.score.away}</b></p>` : ''}</div>
        <div class="subcard"><h3 class="subcard__title">Uitslag</h3>${scoreEditorHTML(m)}</div>
        ${goals.length ? `<div class="subcard"><h3 class="subcard__title">Doelpunten</h3><ul class="goals">${goals.map(g => `<li class="goal goal--${g.team === 'away' ? 'away' : 'home'}">
          <span class="goal__min">${g.minute != null ? `${esc(g.minute)}'` : ''}</span><span>${g.team === 'away' ? esc(m.tegenstander || 'Tegenstander') : `⚽ ${esc(g.by || TEAM())}`}</span></li>`).join('')}</ul></div>` : ''}
        ${m.notitie ? `<p class="note note--info">📝 ${esc(m.notitie)}</p>` : ''}
      </div>
      ${m.periodes.length ? `<div class="card card--schema">
        <div class="card__head"><h2 class="card__title">Opstelling</h2>${viewToggleHTML(view, 'view')}</div>
        <div class="schema-view schema-view--${view}">${view === 'tabel' ? tabelHTML(m.periodes, o) + legendHTML() : veldHTML(m.periodes, o)}</div></div>` : ''}
      <div class="btn-grid">
        <button type="button" class="btn btn--secondary btn--lg" data-act="edit-match" data-id="${esc(m.id)}">✏️ Bewerk opstelling</button>
        <button type="button" class="btn btn--secondary btn--lg" data-act="share-match" data-id="${esc(m.id)}">📤 Delen</button>
        <button type="button" class="btn btn--primary btn--lg" data-act="live-match" data-id="${esc(m.id)}">▶️ Start live</button>
        <button type="button" class="btn btn--danger-ghost btn--lg" data-act="delete-match" data-id="${esc(m.id)}">🗑️ Verwijder</button>
      </div></div>`;
    bindCarousel(el);
  }
  async function saveScore(form) {
    const home = form.elements.namedItem('home'), away = form.elements.namedItem('away');
    const h = home.value.trim(), a = away.value.trim();
    if (h === '' || a === '') { toast('Vul beide scores in (ook als het 0 is).', 'warn'); (h === '' ? home : away).focus(); return; }
    const hn = Number(h), an = Number(a);
    if (!Number.isInteger(hn) || !Number.isInteger(an) || hn < 0 || an < 0 || hn > 99 || an > 99) { toast('Een score is een heel getal van 0 t/m 99.', 'warn'); return; }
    const m = findMatch(form.dataset.id);
    if (!m) { toast('Wedstrijd niet gevonden.', 'error'); return; }
    try { await St.saveMatch(Object.assign({}, m, { score: { home: hn, away: an } })); } catch (e) { reportError(e, errMsg(e, 'Uitslag opslaan mislukt.')); return; }
    const r = hn > an ? 'W' : hn < an ? 'V' : 'G';
    toast(`${RESULT_ICON[r]} ${RESULT_LABEL[r]} — ${hn}–${an} opgeslagen`, 'success');
    rerender();
  }
  async function clearScore(id) {
    const m = findMatch(id); if (!m) return;
    const ok = await confirmDialog({ title: 'Uitslag wissen?', message: `De uitslag ${m.score ? `${m.score.home}–${m.score.away} ` : ''}wordt verwijderd.`, ok: 'Wissen', danger: true });
    if (!ok) return;
    try { await St.saveMatch(Object.assign({}, m, { score: null })); } catch (e) { reportError(e, errMsg(e, 'Opslaan mislukt.')); return; }
    toast('Uitslag gewist', 'info'); rerender();
  }
  async function editMatch(id) {
    const m = findMatch(id); if (!m) return;
    if (!m.periodes.length) { toast('Deze wedstrijd heeft geen opstelling.', 'warn'); return; }
    if (hasUnsaved(S.draft) && sameId(S.draft.savedId, id)) {
      // Deze wedstrijd staat al open met niet-opgeslagen wijzigingen: die niet stil overschrijven.
      go('wedstrijd', { top: true });
      setTimeout(() => scrollIntoView($('#w-schema')), 40);
      toast('Deze opstelling staat al open, met je wijzigingen die nog niet zijn opgeslagen', 'info');
      return;
    }
    if (hasUnsaved(S.draft)) {
      const ok = await confirmDialog({ title: 'Huidige opstelling vervangen?', message: 'Je opstelling op het Wedstrijd-scherm is nog niet opgeslagen. Die gaat verloren.', ok: 'Vervangen', danger: true });
      if (!ok) return;
    }
    S.draft = draftFromMatch(m); S.undo = []; S.sel = null; S.genWarnings = []; S.carouselX = {};
    S.draft.pinnedUntil = Date.now() + PIN_MS;   // bewust geopend: niet automatisch sluiten
    persistDraft(true);
    go('wedstrijd', { top: true });
    setTimeout(() => scrollIntoView($('#w-schema')), 40);
    toast('Opstelling geladen — wijzigingen worden in dezelfde wedstrijd opgeslagen', 'info');
  }
  async function deleteMatch(id) {
    const m = findMatch(id); if (!m) return;
    const ok = await confirmDialog({ title: 'Wedstrijd verwijderen?', message: `${m.tegenstander || 'Onbekend'} (${fmtDate(m.datum)}) wordt verwijderd, ook op andere apparaten.${modFn('Store', 'getTrash') ? ' Terughalen kan via 👥 Team → Prullenbak.' : ''}`, ok: 'Verwijderen', danger: true });
    if (!ok) return;
    try { await St.deleteMatch(m.id); } catch (e) { reportError(e, errMsg(e, 'Verwijderen mislukt.')); return; }
    if (sameId(S.draft.savedId, m.id)) { S.draft.savedId = null; if (S.draft.periodes) S.draft.dirty = true; persistDraft(); }
    if (sameId(S.liveMatchId, m.id)) { S.liveMatchId = null; saveUI(); }
    S.season.detailId = null;
    renderSeizoen(); root.scrollTo(0, 0);
    toast('Wedstrijd verwijderd', 'info');
  }

  // ═══════════════════════════════════════════════════════════════════
  // Scherm: Team
  // ═══════════════════════════════════════════════════════════════════
  function renderTeam() {
    const el = screenEl('team');
    const sq = St.getSquad(); const st = sq.settings; const theme = currentTheme();
    const rows = sq.players.map((p, i) => `<li><button type="button" class="prow${p.active ? '' : ' is-inactive'}" data-act="edit-player" data-i="${i}">
      <span class="prow__avatar" aria-hidden="true">${esc(p.name.slice(0, 1).toUpperCase())}</span>
      <span class="prow__main"><span class="prow__name">${esc(p.name)}</span>
        <span class="prow__meta">${p.active ? '' : '<span class="tag">inactief</span>'}${p.avoid.map(c => `<span class="tag tag--avoid" title="Liever geen ${esc(POS(c).label.toLowerCase())}">geen ${esc(POS(c).short || c)}</span>`).join('')}${p.aliases.length ? `<span class="prow__alias">ook: ${esc(p.aliases.join(', '))}</span>` : ''}</span></span>
      <span class="prow__chev" aria-hidden="true">›</span></button></li>`).join('');
    const nMatches = St.getMatches().length;
    el.innerHTML = `<div class="container">
      <div class="page-head"><h1 class="page-title">👥 Team</h1></div>
      <div class="card"><div class="card__head"><h2 class="card__title">Spelers <span class="count-badge">${sq.players.filter(p => p.active).length}</span></h2></div>
        <ul class="plist">${rows}</ul>
        <form class="add-row" data-form="add-player" autocomplete="off">
          <label class="sr-only" for="in-new-player">Nieuwe speler</label>
          <input class="input" id="in-new-player" name="name" placeholder="Naam nieuwe speler" autocapitalize="words" enterkeyhint="done" maxlength="40">
          <button type="submit" class="btn btn--primary">＋ Toevoegen</button></form>
        <p class="hint">Tik op een speler om de naam, “liever niet”-posities of bijnamen aan te passen.</p>
      </div>
      ${trainersTeamHTML()}
      ${logCardHTML()}
      ${securityHTML()}
      <div class="card"><h2 class="card__title">⚙️ Wedstrijd</h2>
        <div class="set-row"><span class="set-row__label" id="lbl-per">Aantal periodes</span>
          <div class="seg seg--sm" role="group" aria-labelledby="lbl-per">${[2, 4].map(n => `<button type="button" class="seg__btn" data-act="set-periods" data-v="${n}" aria-pressed="${st.periods === n}">${n}</button>`).join('')}</div></div>
        <label class="set-row"><span class="set-row__label">Wedstrijdduur</span>
          <span class="input-unit"><input class="input input--num" type="number" inputmode="numeric" min="10" max="120" step="1" value="${st.minutes}" data-change="minutes" aria-label="Wedstrijdduur in minuten"><span>min</span></span></label>
        <p class="hint">${st.periods} periodes van ${String(Math.round(st.minutes / st.periods * 10) / 10).replace('.', ',')} minuten.</p>
      </div>
      <div class="card"><h2 class="card__title">🎨 Weergave</h2>
        <div class="seg" role="group" aria-label="Thema">
          <button type="button" class="seg__btn" data-act="set-theme" data-v="auto" aria-pressed="${theme === 'auto'}">🌗 Auto</button>
          <button type="button" class="seg__btn" data-act="set-theme" data-v="light" aria-pressed="${theme === 'light'}">☀️ Licht</button>
          <button type="button" class="seg__btn" data-act="set-theme" data-v="dark" aria-pressed="${theme === 'dark'}">🌙 Donker</button></div>
      </div>
      <div class="card"><h2 class="card__title">💾 Gegevens</h2>
        <p class="sync-line"><span class="sync-dot" data-status="${esc(St.getStatus())}" aria-hidden="true"></span><span id="team-sync-text">${esc(STATUS_TEXT[St.getStatus()] || STATUS_TEXT.offline)}</span></p>
        <p class="hint">${nMatches} wedstrijd${nMatches === 1 ? '' : 'en'} opgeslagen.</p>
        <div class="btn-col">
          <button type="button" class="btn btn--secondary btn--block" data-act="import-xlsx">📥 Excel importeren</button>
          <input type="file" id="import-file" accept=".xlsx,.xls" data-change="import-file" hidden>
          <button type="button" class="btn btn--secondary btn--block" data-act="export-season"${nMatches ? '' : ' disabled'}>📗 Heel seizoen naar Excel</button>
        </div>
        ${trashHTML()}
      </div>
      ${calTeamHTML()}
      <div class="card"><h2 class="card__title">❓ Hulp</h2>
        ${tourMod() ? '<button type="button" class="btn btn--secondary btn--block" data-act="tour-open">❓ Rondleiding</button><p class="hint">De belangrijkste functies in 7 korte kaartjes.</p>' : ''}
        <details class="explain"><summary>🤝 Hoe werkt het eerlijk verdelen?</summary>
        <ul>
          <li><b>Iedereen evenveel spelen.</b> Wie vaker wissel was (deze wedstrijd én dit seizoen), is nu minder vaak wissel.</li>
          <li><b>Nooit twee keer achter elkaar wissel</b>, en de keeper is niet wissel in de periodes dat hij keept.</li>
          <li><b>Afwisseling:</b> niet meer dan 2 periodes op dezelfde plek, en over het seizoen ongeveer evenveel verdedigen, middenveld en aanvallen.</li>
          <li><b>Keepen eerlijk rond:</b> de app stelt voor wie het minst gekeept heeft.</li>
          <li><b>“Liever niet”</b>-posities worden zoveel mogelijk vermeden. Wie bijvoorbeeld geen spits speelt, verdeelt zijn tijd <b>eerlijk over verdediging én middenveld</b>.</li>
          <li>Niet tevreden? <b>Ruil</b> spelers met twee tikken, <b>zet vast</b> wat goed is 🔒 en kies <b>🔀 Ander schema</b>.</li>
        </ul></details></div>
      <p class="footer-note">${esc(C().APP_NAME || 'Wisselwijs')} · v2</p>
    </div>`;
  }
  function calTeamHTML() {
    if (!JO10.Fixtures) return '';
    const n = Cal.fixtures.length;
    const when = Cal.updatedAt ? new Date(Cal.updatedAt).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    return `<div class="card"><h2 class="card__title">📅 Speelkalender</h2>
      <p class="hint">${esc(C().CALENDAR_TEAM || '')}${n || Cal.trainings.length ? ` · <b>${n} wedstrijden</b>, ${Cal.trainings.length} trainingen · bijgewerkt ${esc(when)} · ${esc(CAL_SOURCE[Cal.source] || '')}` : ` · ${Cal.loading ? 'laden…' : 'nog niet geladen'}`}</p>
      ${Cal.error && !n && !Cal.trainings.length ? `<p class="note note--warn">Ophalen lukte niet (${esc(Cal.error)}).</p>` : ''}
      <div class="btn-col">
        <button type="button" class="btn btn--secondary btn--block" data-act="cal-refresh"${Cal.loading ? ' disabled' : ''}>🔄 Kalender vernieuwen</button>
        <button type="button" class="btn btn--ghost btn--block" data-act="cal-import">📥 .ics-bestand importeren</button>
        <input type="file" id="cal-file" accept=".ics,text/calendar" data-change="cal-file" hidden>
      </div>
      <p class="hint">De officiële kalender van de clubsite wordt elke avond automatisch opgehaald. Tegenstander, datum en thuis/uit neem je met één tik over bij ⚽ Wedstrijd.</p></div>`;
  }
  // ── Beveiliging (geheime teamlink, zie BEVEILIGING.md) ──
  function securityHTML() {
    if (!modFn('Store', 'enableSecurity')) return '';
    if (teamKey()) {
      return `<div class="card" id="team-security"><h2 class="card__title">🔒 Beveiliging</h2>
        <p class="note note--ok sec-note"><b>Beveiliging staat aan.</b> De teamgegevens zijn alleen te openen met de geheime teamlink.</p>
        <div class="btn-col">
          <button type="button" class="btn btn--primary btn--block" data-act="invite">📲 Teamlink delen</button>
          <button type="button" class="btn btn--secondary btn--block" data-act="invite-copy">📋 Teamlink kopiëren</button>
        </div>
        <p class="hint">Wie de link heeft, kan het team zien en bewerken. Deel hem alleen met trainers.</p></div>`;
    }
    const can = St.run('canEnableSecurity', [], () => null) || { ok: false, reason: 'offline' };
    const why = { offline: 'Maak eerst verbinding met internet.', syncing: 'Even wachten tot alles gesynchroniseerd is…', denied: 'De database is nu niet bereikbaar.' }[can.reason] || '';
    return `<div class="card" id="team-security"><h2 class="card__title">🔒 Beveiliging</h2>
      <p class="note note--warn sec-note"><b>Nog niet beveiligd.</b> Wie het adres van de database kent (het staat in de openbare code), kan de namen van de spelers lezen en alles wissen.</p>
      <button type="button" class="btn btn--primary btn--block btn--lg" data-act="sec-start"${can.ok ? '' : ' disabled'}>🔒 Beveiliging aanzetten</button>
      ${why ? `<p class="hint">${esc(why)}</p>` : ''}
      <p class="hint">Eenmalig, door de trainer die de app beheert. Doe eerst stap 1 uit de handleiding <b>BEVEILIGING.md</b> (nieuwe database-regels publiceren).</p></div>`;
  }
  function refreshSecurityCard() {
    const el = doc.getElementById('team-security');
    if (!el || S.secBusy) return;
    const tmp = doc.createElement('div'); tmp.innerHTML = securityHTML();
    if (tmp.firstElementChild && tmp.firstElementChild.outerHTML !== el.outerHTML) el.replaceWith(tmp.firstElementChild);
  }
  function confirmHTML(o) {
    return new Promise(resolve => {
      openSheet({
        title: esc(o.title), body: o.html,
        actions: `<button type="button" class="btn btn--secondary" data-act="sheet-resolve" data-v="0">Annuleren</button>
                  <button type="button" class="btn btn--primary" data-act="sheet-resolve" data-v="1">${esc(o.ok || 'OK')}</button>`,
      });
      if (sheetState) sheetState.resolve = v => resolve(v === true); else resolve(false);
    });
  }
  async function securityStart() {
    const f = modFn('Store', 'enableSecurity'); if (!f || S.secBusy) return;
    const n = St.getMatches().length; const p = St.getSquad().players.length;
    const ok = await confirmHTML({
      title: '🔒 Beveiliging aanzetten?', ok: 'Beveiliging aanzetten',
      html: `<p class="sheet__msg">Dit doe je één keer, op je eigen telefoon:</p>
        <ol class="sec-steps">
          <li>De app maakt een <b>geheime teamlink</b>.</li>
          <li>Alle wedstrijden (${n}) en de selectie (${p} spelers) worden gekopieerd naar een <b>beveiligde plek</b> en daarna gecontroleerd.</li>
          <li>Dit toestel werkt vanaf nu met die beveiligde plek.</li>
          <li>Andere toestellen vragen om de teamlink. Stuur hem straks naar de tweede trainer.</li>
        </ol>
        <p class="note note--warn"><b>Eerst stap 1:</b> de nieuwe database-regels moeten al gepubliceerd zijn (BEVEILIGING.md). Anders lukt het niet — er gaat dan niets verloren.</p>
        <p class="hint">De oude gegevens blijven staan tot je ze zelf verwijdert.</p>`,
    });
    if (!ok) return;
    S.secBusy = true;
    openSheet({ title: '🔒 Beveiliging aanzetten…', body: '<p class="sheet__msg sec-busy" role="status">Gegevens kopiëren en controleren… Laat de app even open.</p>' });
    let res;
    try { res = await f(); }
    catch (e) {
      S.secBusy = false; closeSheet(true);
      console.warn('[JO10] beveiliging', e);
      toast((e && e.message) || 'Beveiliging aanzetten is niet gelukt. Er is niets veranderd.', 'error', { ms: 9000 });
      if (S.screen === 'team') renderTeam();
      return;
    }
    S.secBusy = false;
    if (S.screen === 'team') renderTeam();
    openSheet({
      title: '✅ Beveiliging staat aan',
      body: `<p class="sheet__msg">${res.matches} wedstrijd${res.matches === 1 ? '' : 'en'} en ${res.players} spelers staan nu op de beveiligde plek. Dit is jullie teamlink:</p>
        <p class="invite-url">${esc(inviteURL())}</p>
        <p class="note note--warn"><b>Bewaar deze link. Stuur hem naar de tweede trainer. Wie de link heeft, kan het team zien en bewerken.</b></p>
        ${shareOptsHTML()}
        ${res.markerOk ? '' : '<p class="note note--warn">Andere toestellen konden nog niet automatisch gewaarschuwd worden. Ze vragen om de teamlink zodra stap 3 (oude plek dichtzetten) gedaan is.</p>'}
        <p class="hint">Volgende stappen: open de link op je andere toestellen (ook de app op je beginscherm), laat de tweede trainer hem openen, en doe dan stap 3 en 4 uit BEVEILIGING.md.</p>`,
    });
  }

  // ── Op slot: geen teamlink op dit toestel terwijl de gegevens beveiligd zijn ──
  const needsKey = () => !!St.run('needsKey', [], () => false);
  function setLockInert(on) {
    ['.app-header', '#main', '.tabbar', '#sheet-root', '.skip-link'].forEach(sel => {
      const el = doc.querySelector(sel); if (!el) return;
      if (on) { el.inert = true; el.setAttribute('inert', ''); el.setAttribute('aria-hidden', 'true'); }
      else { el.inert = false; el.removeAttribute('inert'); el.removeAttribute('aria-hidden'); }
    });
  }
  function renderLock() {
    if (S.keyBusy) return;
    let host = doc.getElementById('lock-root');
    if (!needsKey()) {
      if (host) { host.remove(); setLockInert(false); doc.body.classList.remove('has-lock'); }
      return;
    }
    if (host) return;   // staat er al (niet opnieuw tekenen: wat je aan het plakken bent blijft staan)
    closeSheet(true);
    const T = tourMod(); if (T && T.isOpen()) { S.tourAfterKey = true; try { T.close('lock', true); } catch (e) { /* */ } }
    const unknown = St.run('lockReason', [], () => null) === 'unknown';
    host = doc.createElement('div');
    host.id = 'lock-root';
    host.innerHTML = `<div class="lock" role="dialog" aria-modal="true" aria-labelledby="lock-title" aria-describedby="lock-msg">
      <div class="lock__card">
        <div class="lock__icon" aria-hidden="true">🔒</div>
        <h1 id="lock-title" class="lock__title">Deze app is beveiligd</h1>
        <p id="lock-msg" class="lock__msg">${unknown ? 'De teamlink op dit toestel werkt niet (meer). ' : ''}Open de teamlink die je van de trainer kreeg, of plak hem hier.</p>
        <form data-form="team-key" class="stack" autocomplete="off" novalidate>
          <label class="field"><span class="field__label">Teamlink</span>
            <input class="input" id="lock-input" name="link" type="text" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="https://…#k=…" enterkeyhint="go"></label>
          <p class="lock__err" id="lock-err" role="alert"></p>
          ${navigator.clipboard && navigator.clipboard.readText ? '<button type="button" class="btn btn--secondary btn--block" data-act="key-paste">📋 Plak uit klembord</button>' : ''}
          <button type="submit" class="btn btn--primary btn--block btn--lg">🔓 Openen</button>
        </form>
        <p class="hint">Geen link? Vraag hem aan de trainer (👥 Team → 🔒 Beveiliging → Teamlink delen).</p>
        <p class="hint">Staat de app op je beginscherm? Dan moet je de link daar één keer plakken, ook als je hem in Safari al geopend hebt.</p>
      </div></div>`;
    doc.body.appendChild(host);
    doc.body.classList.add('has-lock');
    setLockInert(true);
    requestAnimationFrame(() => { const i = doc.getElementById('lock-input'); if (i && !('ontouchstart' in root)) try { i.focus({ preventScroll: true }); } catch (e) { /* */ } });
  }
  async function keyPaste() {
    const i = doc.getElementById('lock-input'); if (!i) return;
    try { const t = await navigator.clipboard.readText(); if (t) { i.value = t.trim(); const f = i.form; if (f && C().parseTeamKey(i.value)) await submitKey(f); } }
    catch (e) { const err = doc.getElementById('lock-err'); if (err) err.textContent = 'Plakken lukte niet. Houd je vinger in het veld en kies “Plak”.'; i.focus(); }
  }
  async function submitKey(form) {
    const f = modFn('Store', 'useKey'); if (!f || S.keyBusy) return;
    const input = form.elements.namedItem('link'); const err = doc.getElementById('lock-err');
    const btn = form.querySelector('button[type="submit"]');
    const v = (input.value || '').trim();
    if (!C().parseTeamKey(v)) {
      if (err) err.textContent = v ? 'Dit is geen geldige teamlink. Plak de hele link die je van de trainer kreeg (met #k= erin).' : 'Plak eerst de teamlink.';
      input.focus(); return;
    }
    if (err) err.textContent = '';
    if (btn) { btn.disabled = true; btn.textContent = 'Controleren…'; }
    S.keyBusy = true;
    let r;
    try { r = await f(v); } catch (e) { r = { ok: false, error: 'Er ging iets mis. Probeer het opnieuw.' }; }
    S.keyBusy = false;
    if (r && r.ok) { afterKey(r); return; }
    if (btn) { btn.disabled = false; btn.textContent = '🔓 Openen'; }
    if (err) err.textContent = (r && r.error) || 'Deze teamlink werkt niet.';
    renderLock();
  }
  function afterKey(r) {
    renderLock();
    toast(r && r.state === 'timeout' ? 'Teamlink opgeslagen. De gegevens laden zodra er verbinding is.' : 'Teamlink opgeslagen op dit toestel 🔒', 'success', { ms: 3200 });
    rerender();
    S.welcomeWait = false;
    if (wantWelcome()) { S.tourAfterKey = false; welcomeAfterKey(); }   // nieuwe trainer: welkomstronde
    else if (S.tourAfterKey) { S.tourAfterKey = false; openTour({ auto: true }); }   // rondleiding werd door het slotscherm onderbroken
    else if (!me()) scheduleAskMe();
  }
  // Teamlink geopend (#k=…): sleutel overnemen en de hash meteen uit de adresbalk halen
  // (niet per ongeluk in schermafdrukken of bladwijzers; delen kan via de app).
  function takeHashKey() {
    let h = '';
    try { h = String(root.location.hash || ''); } catch (e) { return null; }
    if (!/[#&]k=/.test(h)) return null;
    try { root.history.replaceState(root.history.state, '', root.location.pathname + root.location.search); } catch (e) { /* file:// e.d. */ }
    return (typeof C().parseTeamKey === 'function' && C().parseTeamKey(h)) || 'invalid';
  }
  async function applyHashKey(k) {
    if (k === 'invalid') { toast('Deze teamlink is niet compleet. Vraag de trainer om hem opnieuw te sturen.', 'warn', { ms: 7000 }); return; }
    const f = modFn('Store', 'useKey'); if (!f) return;
    if (teamKey() === k && !needsKey()) {   // deze link stond al op dit toestel
      if (S.welcomeWait) { S.welcomeWait = false; welcomeAfterKey(); }
      return;
    }
    S.keyBusy = true;
    let r;
    try { r = await f(k); } catch (e) { r = { ok: false }; }
    S.keyBusy = false;
    if (r && r.ok) afterKey(r);
    else {
      renderLock(); toast((r && r.error) || 'Deze teamlink werkt niet.', 'error', { ms: 8000 });
      if (S.welcomeWait) { S.welcomeWait = false; if (S.ready) introFallback(); }
    }
  }

  // ── Prullenbak (lokaal vangnet van de Store) ──
  const TRASH_REASON = { deleted: 'zelf verwijderd', delete: 'zelf verwijderd', user: 'zelf verwijderd', remote: 'verdwenen bij synchroniseren', sync: 'verdwenen bij synchroniseren', import: 'vervangen bij import', oud: 'oudere versie (van vóór de teamlink)' };
  function trashItems() {
    if (!modFn('Store', 'getTrash')) return null;
    const t = St.run('getTrash', [], () => []);
    return (Array.isArray(t) ? t : []).filter(x => x && x.match && x.match.id != null)
      .sort((a, b) => (+b.removedAt || 0) - (+a.removedAt || 0));
  }
  function trashHTML() {
    const items = trashItems();
    if (items == null) return '';
    const fmtTs = ts => { const d = new Date(+ts); return isNaN(d) ? '' : d.toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
    return `<details class="trash"${S.trashOpen ? ' open' : ''} data-toggle="trash"><summary>🗑️ Prullenbak / herstellen <span class="count-badge">${items.length}</span></summary>
      ${items.length ? `<p class="hint">Wedstrijden die verwijderd zijn of bij het synchroniseren verdwenen. Alleen op dit apparaat bewaard.</p>
      <ul class="trash__list">${items.map(it => { const m = normMatch(it.match); return `<li class="trash__item">
        <span class="trash__main"><b>${esc(m.tegenstander || m.titel || 'Onbekend')}</b>
          <small>${esc(m.datum ? fmtDate(m.datum) : '–')} · weg sinds ${esc(fmtTs(it.removedAt))}${it.reason ? ` · ${esc(TRASH_REASON[it.reason] || it.reason)}` : ''}</small></span>
        <button type="button" class="btn btn--secondary btn--sm" data-act="trash-restore" data-id="${esc(m.id)}">Herstel</button></li>`; }).join('')}</ul>`
        : '<p class="hint">Leeg — er is niets verwijderd.</p>'}</details>`;
  }
  async function restoreTrash(id) {
    const f = modFn('Store', 'restoreFromTrash');
    if (!f) { reportError(new Error('restoreFromTrash ontbreekt'), 'Herstellen is niet beschikbaar.'); return; }
    if (findMatch(id)) {
      const ok = await confirmDialog({ title: 'Wedstrijd bestaat al', message: 'Er staat al een wedstrijd met deze gegevens. Toch de versie uit de prullenbak terugzetten?', ok: 'Terugzetten' });
      if (!ok) return;
    }
    let m;
    try { m = await f(isNaN(Number(id)) ? id : Number(id)); } catch (e) { reportError(e, errMsg(e, 'Herstellen mislukt.')); return; }
    toast(`${(m && m.tegenstander) || 'Wedstrijd'} hersteld`, 'success');
    renderTeam();
  }

  async function persistSquad(sq, okMsg) {
    try { await St.saveSquad(sq); if (okMsg) toast(okMsg, 'success'); }
    catch (e) { console.warn(e); toast('Opgeslagen op dit apparaat (synchroniseren lukte niet).', 'warn'); }
    renderTeam();
  }
  async function addPlayer(form) {
    const input = form.elements.namedItem('name');
    const n = (input.value || '').trim().replace(/\s+/g, ' ');
    if (!n) { input.focus(); return; }
    const err = nameError(n);
    if (err) { toast(err, 'warn'); input.focus(); return; }
    const sq = clone(St.getSquad());
    if (sq.players.some(p => nameKey(p.name) === nameKey(n))) { toast(`${n} staat al in het team.`, 'warn'); return; }
    sq.players.push({ name: n, active: true, avoid: [], aliases: [] });
    const d = S.draft;
    d.guests = d.guests.filter(g => nameKey(g) !== nameKey(n));
    if (!d.periodes && !d.aanwezig.includes(n)) { d.aanwezig.push(n); ensureKeepers(d); persistDraft(); }
    await persistSquad(sq, `${n} toegevoegd`);
    const again = $('#in-new-player'); if (again) again.focus();
  }
  function openPlayerSheet(i) {
    const p = St.getSquad().players[i]; if (!p) return;
    S.edit = { i, orig: p.name, avoid: p.avoid.slice() };
    openSheet({
      title: `Speler bewerken`,
      body: `<form data-form="player" class="stack" autocomplete="off">
        <label class="field"><span class="field__label">Naam</span><input class="input" name="name" value="${esc(p.name)}" maxlength="40" autocapitalize="words"></label>
        <label class="switch"><input type="checkbox" name="active"${p.active ? ' checked' : ''}><span class="switch__track" aria-hidden="true"></span><span>Actief (staat standaard bij aanwezig)</span></label>
        <div class="field"><span class="field__label" id="lbl-avoid">Liever niet op…</span>
          <div class="avoid-row" role="group" aria-labelledby="lbl-avoid">${FIELD.map(c => `<button type="button" class="avoid-btn${p.avoid.includes(c) ? ' is-on' : ''}" data-act="ep-avoid" data-code="${c}" aria-pressed="${p.avoid.includes(c)}">${esc(POS(c).icon)} ${esc(POS(c).label)}</button>`).join('')}</div>
          <p class="hint">Rood doorgestreept = liever niet. Met “Keeper” aan wordt de speler niet als keeper voorgesteld.</p></div>
        <label class="field"><span class="field__label">Bijnamen / oude namen</span><input class="input" name="aliases" value="${esc(p.aliases.join(', '))}" placeholder="bijv. Ben, Benny"></label>
        <p class="hint">Gescheiden door komma’s. Zo herkennen de Excel-import en het seizoensoverzicht die namen als ${esc(p.name)}.</p>
        <button type="submit" hidden></button>
      </form>`,
      actions: `<button type="button" class="btn btn--danger-ghost" data-act="ep-delete">🗑️</button>
        <button type="button" class="btn btn--secondary" data-act="sheet-close">Annuleren</button>
        <button type="button" class="btn btn--primary" data-act="ep-save">Opslaan</button>`,
    });
  }
  function renameInDraft(oldN, newN) {
    const d = S.draft; const r = n => (n === oldN ? newN : n);
    d.aanwezig = d.aanwezig.map(r); d.keepers = d.keepers.map(r); d.guests = d.guests.map(r);
    d.locks.forEach(l => { l.player = r(l.player); });
    if (d.periodes) d.periodes.forEach(per => {
      if (per.posities[oldN]) { per.posities[newN] = per.posities[oldN]; delete per.posities[oldN]; }
      per.wissels = per.wissels.map(r);
    });
    if (d.periodes) d.sig = sigOf(d);
    persistDraft();
  }
  async function savePlayerSheet() {
    const form = $('#sheet-root form[data-form="player"]'); if (!form || !S.edit) return;
    const sq = clone(St.getSquad()); const p = sq.players[S.edit.i];
    if (!p || p.name !== S.edit.orig) { closeSheet(true); toast('Het team is intussen gewijzigd. Probeer het opnieuw.', 'warn'); renderTeam(); return; }
    const name = form.elements.namedItem('name').value.trim().replace(/\s+/g, ' ');
    const nErr = name ? nameError(name) : 'Naam mag niet leeg zijn.';
    if (nErr) { toast(nErr, 'warn'); form.elements.namedItem('name').focus(); return; }
    if (sq.players.some((q, j) => j !== S.edit.i && nameKey(q.name) === nameKey(name))) { toast(`${name} bestaat al.`, 'warn'); return; }
    let aliases = form.elements.namedItem('aliases').value.split(',').map(s => s.trim()).filter(Boolean);
    const renamed = name !== p.name;
    if (renamed && !aliases.some(a => nameKey(a) === nameKey(p.name))) aliases.push(p.name);
    aliases = uniq(aliases.filter(a => nameKey(a) !== nameKey(name)));
    const oldName = p.name;
    Object.assign(p, { name, active: form.elements.namedItem('active').checked, avoid: S.edit.avoid.slice(), aliases });
    closeSheet(true);
    if (renamed) renameInDraft(oldName, name);
    await persistSquad(sq, renamed ? `Hernoemd naar ${name}. “${oldName}” blijft als bijnaam gekoppeld aan de historie.` : 'Opgeslagen');
  }
  async function deletePlayer() {
    if (!S.edit) return;
    const name = S.edit.orig;
    const ok = await confirmDialog({ title: `${name} verwijderen?`, message: 'De speler verdwijnt uit het team. Opgeslagen wedstrijden blijven bewaard. Tip: “inactief” maken kan ook.', ok: 'Verwijderen', danger: true });
    if (!ok) return;
    const sq = clone(St.getSquad());
    sq.players = sq.players.filter(p => p.name !== name);
    await persistSquad(sq, `${name} verwijderd`);
  }
  async function setPeriods(n) {
    const sq = clone(St.getSquad());
    if (sq.settings.periods === n) return;
    sq.settings.periods = n;
    const d = S.draft;
    if (!d.periodes) { d.periods = n; ensureKeepers(d); if (!d.keepersAuto && d.keepers.some(k => !k)) { d.keepersAuto = true; autoKeepers(d); } persistDraft(); }
    await persistSquad(sq, `${n} periodes ingesteld`);
    if (d.periodes && d.periods !== n) toast('Je huidige schema houdt zijn eigen aantal periodes. Nieuwe wedstrijden gebruiken de nieuwe instelling.', 'info', { ms: 4500 });
  }
  async function setMinutes(v) {
    const n = Math.round(Number(v));
    if (!isFinite(n) || n < 10 || n > 120) { toast('Kies een duur tussen 10 en 120 minuten.', 'warn'); renderTeam(); return; }
    const sq = clone(St.getSquad()); sq.settings.minutes = n;
    await persistSquad(sq, `Wedstrijdduur: ${n} minuten`);
  }
  function importKey(m) { return `${m.datum || ''}|${nameKey(m.tegenstander || m.titel || '')}`; }
  async function onImportFile(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (typeof root.XLSX === 'undefined') { toast('Excel is nu niet beschikbaar (geen internet?). Probeer het later nog eens.', 'warn'); return; }
    const f = modFn('IO', 'importExcel');
    if (!f) { reportError(new Error('IO.importExcel ontbreekt'), 'De importmodule is niet geladen.'); return; }
    let res;
    try { res = await f(file, St.getSquad()); } catch (e) { reportError(e, 'Dit Excel-bestand kon niet gelezen worden.'); return; }
    const found = (res && Array.isArray(res.matches) ? res.matches : []).filter(Boolean);
    const warnings = res && Array.isArray(res.warnings) ? res.warnings : [];
    const keys = new Set(St.getMatches().map(importKey));
    const fresh = []; const seen = new Set();
    let empty = 0;
    found.forEach(m => {
      if (!Array.isArray(m.periodes) || !m.periodes.length) { empty++; return; }
      const k = importKey(m); if (!keys.has(k) && !seen.has(k)) { seen.add(k); fresh.push(m); }
    });
    if (empty) warnings.push(`${empty} wedstrijd${empty === 1 ? '' : 'en'} zonder opstelling overgeslagen`);
    const dupes = found.length - empty - fresh.length;
    S.pendingImport = fresh;
    openSheet({
      title: '📥 Excel importeren',
      body: `<p class="sheet__msg"><b>${found.length} wedstrijd${found.length === 1 ? '' : 'en'} gevonden</b> in ${esc(file.name)}.</p>
        <p class="hint">${fresh.length} nieuw${dupes ? ` · ${dupes} stond${dupes === 1 ? '' : 'en'} er al in (worden overgeslagen)` : ''}.</p>
        ${warnings.length ? `<ul class="warnings">${warnings.slice(0, 6).map(w => `<li>⚠️ ${esc(w)}</li>`).join('')}${warnings.length > 6 ? `<li>… en nog ${warnings.length - 6}</li>` : ''}</ul>` : ''}
        ${fresh.length ? `<ul class="import-list">${fresh.slice(0, 20).map(m => `<li>${esc(m.datum ? fmtDate(m.datum) : '–')} · ${esc(m.tegenstander || m.titel || 'Onbekend')} <small>(${(m.periodes || []).length} periodes)</small></li>`).join('')}${fresh.length > 20 ? `<li>…</li>` : ''}</ul>` : ''}`,
      actions: `<button type="button" class="btn btn--secondary" data-act="sheet-close">Annuleren</button>
        <button type="button" class="btn btn--primary" data-act="import-confirm"${fresh.length ? '' : ' disabled'}>Importeer ${fresh.length}</button>`,
    });
  }
  async function confirmImport() {
    const list = S.pendingImport || []; S.pendingImport = null;
    closeSheet(true);
    if (!list.length) return;
    const used = new Set(St.getMatches().map(m => String(m.id)));
    let ok = 0; let base = Date.now(); let firstErr = '';
    for (const raw of list) {
      const m = Object.assign({}, raw);
      if (m.id == null || used.has(String(m.id))) { while (used.has(String(base))) base++; m.id = base++; }
      used.add(String(m.id));
      if (!m.titel) m.titel = titelOf(m.tegenstander, m.thuisUit);
      try { await St.saveMatch(m); ok++; } catch (e) { console.warn(e); if (!firstErr) firstErr = errMsg(e, ''); }
    }
    toast(`${ok} wedstrijd${ok === 1 ? '' : 'en'} geïmporteerd${ok < list.length ? ` · ${list.length - ok} overgeslagen${firstErr ? ` (${firstErr})` : ''}` : ''}`, ok === list.length ? 'success' : 'warn');
    rerender();
  }

  // ═══════════════════════════════════════════════════════════════════
  // Events (delegatie)
  // ═══════════════════════════════════════════════════════════════════
  const ACT = {
    go: ds => {
      if (ds.screen === S.screen) { // nogmaals op de actieve tab: terug naar boven (en detail sluiten)
        if (S.screen === 'seizoen' && S.season.detailId != null) { S.season.detailId = null; renderSeizoen(); }
        root.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
        return;
      }
      go(ds.screen);
    },
    reload: () => root.location.reload(),
    'theme-cycle': () => { const order = ['auto', 'light', 'dark']; const t = order[(order.indexOf(currentTheme()) + 1) % 3]; applyTheme(t, true); toast(`Thema: ${THEME_LABEL[t]}`, 'info', { ms: 1400 }); },
    'set-theme': ds => applyTheme(ds.v, true),
    'scroll-to': ds => { const t = doc.getElementById(ds.target); if (t && !t.hidden) scrollIntoView(t); else if (ds.target === 'w-schema' || ds.target === 'w-actions') scrollIntoView($('#w-generate')); },
    thuisuit: ds => { S.draft.thuisUit = ds.v === 'uit' ? 'uit' : 'thuis'; changed(); $$('[data-act="thuisuit"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.draft.thuisUit))); renderActions(); renderProgress(); },
    'date-quick': ds => { S.draft.datum = ds.v; changed(); renderInfo(); renderActions(); renderProgress(); },
    'att-toggle': ds => toggleAttendance(ds.name),
    'att-all': () => { const d = S.draft; d.aanwezig = uniq(St.activePlayers().concat(d.guests)); ensureKeepers(d); changed(); refreshDraftUI(['aanwezig', 'keepers', 'generate', 'schema', 'actions']); },
    'att-none': () => { const d = S.draft; d.aanwezig = []; ensureKeepers(d); changed(); refreshDraftUI(['aanwezig', 'keepers', 'generate', 'schema', 'actions']); },
    'add-guest': () => addGuest(),
    'remove-guest': ds => { const d = S.draft; d.guests = d.guests.filter(g => g !== ds.name); d.aanwezig = d.aanwezig.filter(n => n !== ds.name); ensureKeepers(d); changed(); refreshDraftUI(['aanwezig', 'keepers', 'generate', 'schema', 'actions']); },
    formatie: ds => {
      const d = S.draft;
      if (!isFormatie(ds.v) || d.formatie === ds.v) return;
      d.formatie = ds.v;
      lsSet(C().LS_FORMATION || FALLBACK_CFG.LS_FORMATION, ds.v);
      S.sel = null; changed();
      refreshDraftUI(['aanwezig', 'keepers', 'generate', 'schema', 'actions']);
      if (d.periodes) toast(`Formatie ${ds.v} gekozen — tik op ⚡ Werk bij voor een nieuw schema.`, 'info');
    },
    'keeper-suggest': () => { const d = S.draft; d.keepersAuto = true; autoKeepers(d); changed(); refreshDraftUI(['keepers', 'generate', 'schema', 'actions']); },
    generate: () => doGenerate(false),
    reshuffle: () => doGenerate(true),
    undo: () => doUndo(),
    'unlock-all': () => { pushUndo(); S.draft.locks = []; S.draft.dirty = true; persistDraft(); renderSchema(); renderGenerate(); toast('Alle vastzettingen opgeheven', 'info'); },
    view: ds => { S.view = ds.v === 'tabel' ? 'tabel' : 'veld'; saveUI(); if (S.screen === 'wedstrijd') renderSchema(); else rerender(); },
    chip: ds => onChip(+ds.p, ds.name),
    'chip-menu': () => { if (S.sel) openChipSheet(S.sel.p, S.sel.name); },
    'chip-lock': () => { if (S.sel) { const { p, name } = S.sel; S.sel = null; toggleLock(p, name); } },
    'sel-clear': () => { S.sel = null; renderSchema(); },
    'set-pos': ds => doSetPos(+ds.p, ds.name, ds.code),
    'toggle-lock': ds => { closeSheet(true); S.sel = null; toggleLock(+ds.p, ds.name); },
    save: () => doSave(),
    share: () => { if (!S.draft.periodes) return; openShare(buildMatch(S.draft)); },
    'share-match': ds => { const m = findMatch(ds.id); if (m) openShare(m); },
    'share-wa': () => { const m = S.shareMatch; closeSheet(true); if (m) shareWhatsapp(m); },
    'share-png': () => { const m = S.shareMatch; closeSheet(true); if (m) sharePNG(m); },
    'share-xlsx': () => { const m = S.shareMatch; closeSheet(true); if (m) shareExcel([m]); },
    'start-live': () => startLiveFromDraft(),
    'new-match': () => newMatch(),
    'ctx-close': async () => {
      const d = S.draft;
      if (hasUnsaved(d)) { const ok = await confirmDialog({ title: 'Sluiten zonder opslaan?', message: `De wijzigingen in ${draftLabel(d)} zijn nog niet opgeslagen.`, ok: 'Sluiten', danger: true }); if (!ok) return; }
      d.pinnedUntil = 0; closeOldDraft({ force: true });
      renderWedstrijd(); root.scrollTo(0, 0);
    },
    'ctx-discard-old': () => discardOldDraft(),
    'ctx-save-old': async () => { S.draft.pinnedUntil = Date.now() + PIN_MS; persistDraft(true); renderWedstrijd(); await doSave(); },
    'score-clear': ds => clearScore(ds.id),
    'open-match': ds => { S.season.detailId = ds.id; S.scroll.seizoenList = root.scrollY; renderSeizoen(); root.scrollTo(0, 0); },
    'close-detail': () => { S.season.detailId = null; renderSeizoen(); root.scrollTo(0, S.scroll.seizoenList || 0); },
    posn: ds => { lsSet(POSN_KEY, String(+ds.v)); renderSeizoen(); },
    sort: ds => { const k = ds.k; if (S.season.sort === k) S.season.dir *= -1; else { S.season.sort = k; S.season.dir = k === 'name' ? 1 : -1; } renderSeizoen(); },
    'edit-match': ds => editMatch(ds.id),
    'delete-match': ds => deleteMatch(ds.id),
    'live-match': ds => { const m = findMatch(ds.id); if (m) go('live', { matchId: m.id, top: true }); },
    'live-exit': () => exitLive(),
    'edit-player': ds => openPlayerSheet(+ds.i),
    'ep-avoid': (ds, el) => {
      if (!S.edit) return; const c = ds.code;
      S.edit.avoid = S.edit.avoid.includes(c) ? S.edit.avoid.filter(x => x !== c) : S.edit.avoid.concat(c);
      const on = S.edit.avoid.includes(c); el.classList.toggle('is-on', on); el.setAttribute('aria-pressed', String(on));
    },
    'ep-save': () => savePlayerSheet(),
    'ep-delete': () => deletePlayer(),
    'set-periods': ds => setPeriods(+ds.v),
    'import-xlsx': () => { const i = doc.getElementById('import-file'); if (i) i.click(); },
    'import-confirm': () => confirmImport(),
    'export-season': () => shareExcel(St.getMatches()),
    'trash-restore': ds => restoreTrash(ds.id),
    board: ds => openBoard(ds.src, +ds.i),
    'fx-use': ds => { const f = fxById(ds.id); if (!f) return; fxApplyToDraft(S.draft, f); changed(); renderInfo(); renderActions(); renderProgress(); toast(`${fxShort(f)} overgenomen`, 'success', { ms: 1600 }); },
    'fx-plan': ds => fxPlan(ds.id),
    'fx-continue': () => go('wedstrijd', { top: true }),
    'go-match': ds => { if (findMatch(ds.id)) go('seizoen', { matchId: ds.id, top: true }); },
    'home-new': () => homeNew(),
    'me-change': () => askWhoAmI(),
    'me-pick': ds => pickMe(ds.name),
    'log-open': () => openLogSheet(),
    'log-refresh': () => { loadLog(true).then(() => toast('Wijzigingen bijgewerkt', 'info', { ms: 1800 })); },
    'log-filter': ds => { S.logFilter = Object.assign(S.logFilter || { by: '' }, { kind: ds.v }); refreshLogSheet(); },
    'log-match': ds => { S.logSheet = false; closeSheet(true); go('seizoen', { matchId: findMatch(ds.id) ? findMatch(ds.id).id : ds.id }); },
    'wk-step': ds => welcomeStep(ds.step),
    'wk-me': ds => welcomeMe(ds.name),
    'wk-done': () => welcomeDone(),
    'wk-tour': () => { S.welcomeStep = 0; openTour({ auto: !me() }); },   // zonder naam daarna alsnog "Wie ben jij?"
    'edit-trainer': ds => openTrainerSheet(+ds.i),
    'tr-role': (ds, el) => setTrainerRole(ds.v, el),
    'tr-me': () => { const t = S.editTrainer; if (t) pickMe(t.name); },
    'tr-delete': () => deleteTrainer(),
    invite: () => openInvite(),
    'tour-open': () => openTour(),
    'tour-hint-close': () => dismissTourHint(),
    'invite-share': () => inviteShare(),
    'invite-wa': () => inviteWhatsapp(),
    'invite-copy': () => inviteCopy(),
    'sec-start': () => securityStart(),
    'key-paste': () => keyPaste(),
    'conflict-load': () => conflictLoad(),
    'conflict-keep': () => conflictKeep(),
    'fx-all': () => { S.fxAll = !S.fxAll; renderSeizoen(); },
    'cap-all': () => { S.capAll = !S.capAll; renderSeizoen(); },
    'captain-tasks': ds => openCaptainTasks(ds.name || (S.screen === 'wedstrijd' ? draftCaptain(S.draft).name : '')),
    'captain-auto': () => { S.draft.aanvoerder = ''; changed(); refreshDraftUI(['keepers', 'schema', 'actions']); },
    'tr-all': () => { S.trAll = !S.trAll; renderSeizoen(); },
    'cal-refresh': () => calRefresh(true),
    'cal-import': () => { const i = doc.getElementById('cal-file'); if (i) i.click(); },
    'sheet-close': () => closeSheet(false),
    'sheet-resolve': ds => { const st = sheetState; if (st && st.resolve) { const r = st.resolve; st.resolve = null; r(ds.v === '1'); } closeSheet(true); },
    'prompt-ok': () => { const f = $('#sheet-root form[data-form="prompt"]'); if (f) FORM.prompt(f); },
    'toast-action': (ds, el) => { const fn = toastActions[ds.id]; const t = el.closest('.toast'); if (t) dismissToast(t, ds.id); if (fn) fn(); },
  };
  const INPUT = {
    tegenstander: v => { S.draft.tegenstander = v; changed(); renderOppHint(); renderProgress(); },
    datum: v => { if (!v) return; S.draft.datum = v; changed(); $$('[data-act="date-quick"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === v))); renderProgress(); },
  };
  const CHANGE = {
    'log-by': t => { S.logFilter = Object.assign(S.logFilter || { kind: 'all' }, { by: t.value }); refreshLogSheet(); },
    keeper: (el) => {
      const d = S.draft; const v = el.value; const half = el.dataset.half;
      const idx = half === 'all' ? Array.from({ length: d.periods }, (_, i) => i) : halvesOf(d.periods)[+half] || [];
      idx.forEach(i => { d.keepers[i] = v; });
      d.keepersAuto = false; changed();
      refreshDraftUI(['keepers', 'generate', 'schema', 'actions']);
    },
    'same-keeper': (el) => {
      const d = S.draft; d.sameKeeper = el.checked;
      if (d.sameKeeper) { const k = d.keepers.find(Boolean) || suggestKeepersFor(d)[0] || ''; d.keepers = Array(d.periods).fill(k); }
      else if (d.keepersAuto) autoKeepers(d);
      changed(); refreshDraftUI(['keepers', 'generate', 'schema', 'actions']);
    },
    captain: (el) => { S.draft.aanvoerder = el.value; changed(); refreshDraftUI(['keepers', 'schema', 'actions']); },
    minutes: el => setMinutes(el.value),
    'import-file': el => onImportFile(el),
    'cal-file': el => onCalendarFile(el),
  };
  const FORM = {
    prompt: f => { const v = f.elements.namedItem('v').value; const st = sheetState; if (st && st.resolve) { const r = st.resolve; st.resolve = null; r(v); } closeSheet(true); },
    score: f => saveScore(f),
    'add-player': f => addPlayer(f),
    'add-trainer': f => addTrainerForm(f),
    me: f => pickMe(f.elements.namedItem('name').value),
    'wk-me': f => welcomeMe(f.elements.namedItem('name').value),
    player: () => savePlayerSheet(),
    'team-key': f => submitKey(f),
  };
  function bindEvents() {
    doc.addEventListener('click', e => {
      const t = e.target.closest('[data-act]'); if (!t) return;
      if (t.closest('#live-host')) return; // live.js heeft eigen data-act-afhandeling
      if (t.getAttribute('aria-disabled') === 'true' && t.dataset.act !== 'generate') return;
      const h = ACT[t.dataset.act]; if (!h) return;
      if (t.tagName === 'A') e.preventDefault();
      try { const r = h(t.dataset, t, e); if (r && typeof r.catch === 'function') r.catch(err => reportError(err)); } catch (err) { reportError(err); }
    });
    doc.addEventListener('input', e => {
      const t = e.target.closest('[data-input]'); if (!t) return; if (t.closest('#live-host')) return;
      const h = INPUT[t.dataset.input]; if (h) try { h(t.value, t); } catch (err) { reportError(err); }
    });
    doc.addEventListener('change', e => {
      const t = e.target.closest('[data-change]'); if (!t) return; if (t.closest('#live-host')) return;
      const h = CHANGE[t.dataset.change]; if (h) try { const r = h(t); if (r && r.catch) r.catch(err => reportError(err)); } catch (err) { reportError(err); }
    });
    doc.addEventListener('submit', e => {
      const f = e.target.closest('form[data-form]'); if (!f) return; if (f.closest('#live-host')) return;
      e.preventDefault();
      const h = FORM[f.dataset.form]; if (h) try { const r = h(f); if (r && r.catch) r.catch(err => reportError(err)); } catch (err) { reportError(err); }
    });
    doc.addEventListener('toggle', e => {
      const t = e.target && e.target.dataset && e.target.dataset.toggle;
      if (t === 'pp') S.ppOpen = e.target.open; else if (t === 'trash') S.trashOpen = e.target.open;
    }, true);
    doc.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (sheetState) { closeSheet(false); e.preventDefault(); }
        else if (S.sel) { S.sel = null; renderSchema(); }
      } else if (e.key === 'Tab' && sheetState) {
        const f = $$('#sheet-root button, #sheet-root input, #sheet-root select, #sheet-root a[href]').filter(x => !x.disabled && x.offsetParent !== null);
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && doc.activeElement === first) { last.focus(); e.preventDefault(); }
        else if (!e.shiftKey && doc.activeElement === last) { first.focus(); e.preventDefault(); }
      }
    });
    // Concept direct wegschrijven als Safari de pagina in de achtergrond zet
    const flush = () => { if (S.draft) persistDraft(true); };
    root.addEventListener('pagehide', flush);
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') flush(); });
    root.addEventListener('error', e => { if (e && e.error) reportError(e.error, 'Er ging iets mis. Herlaad de pagina als het niet goed werkt.'); });
    // Promise-fouten van externe libs (Firebase offline e.d.) alleen loggen; eigen async-acties melden zichzelf.
    root.addEventListener('unhandledrejection', e => { console.warn('[JO10] unhandledrejection', e && e.reason); });
  }

  // Remote wijziging (ander apparaat / Firebase)
  function isTyping() { const a = doc.activeElement; return !!(a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)); }
  function onRemoteChange() {
    if (!S.ready) return;
    logStale();
    if (S.logSheet) loadLog(true);
    try {
      // Welkomstronde open: trainers en volgende wedstrijd komen vaak pas net binnen → stap 1/2 bijwerken.
      if ((S.welcomeStep === 1 || S.welcomeStep === 2) && !isTyping() && wkSig() !== S.wkSig) welcomeStep(S.welcomeStep);
      // Wat is er door een andere trainer gewijzigd? (eerste lading van een leeg toestel: niets melden)
      const prev = S.prevMatches; markSeen();
      const diffF = modFn('Store', 'diffByOthers');
      if (diffF && prev && prev.length) { try { announceRemote(diffF(prev, S.prevMatches, me())); } catch (e) { console.warn('[JO10] diff', e); } }
      if (S.draft && S.draft.savedId != null && !findMatch(S.draft.savedId)) { S.draft.savedId = null; if (S.draft.periodes) S.draft.dirty = true; persistDraft(); }
      // Concept van een opgeslagen wedstrijd die elders gewijzigd is: volgen (geen eigen wijzigingen) of melden (wel).
      const follow = followRemote();
      if (follow === 'reloaded' && S.screen === 'wedstrijd' && !sheetState && !isTyping()) {
        renderWedstrijd();
        const m = findMatch(S.draft.savedId);
        toast(`Opstelling bijgewerkt met de versie van ${m && m.updatedBy && !isMe(m.updatedBy) ? m.updatedBy : 'het andere toestel'}`, 'info');
        return;
      }
      if (S.screen === 'wedstrijd') renderConflict();
      if (S.screen === 'start') { if (!sheetState) renderStart(); }
      else if (S.screen === 'seizoen') renderSeizoen();
      else if (S.screen === 'team') { if (!sheetState && !isTyping()) renderTeam(); }
      else if (S.screen === 'live') {
        if (S.liveMounted == null) renderLive();
        else {
          const latest = findMatch(S.liveMounted);
          const up = modFn('Live', 'update');
          if (!latest) { toast('Deze wedstrijd is op een ander toestel verwijderd.', 'warn'); exitLive(); }
          else if (up) { try { up(clone(latest)); } catch (e) { console.warn('[JO10] Live.update', e); } }
        }
      }
      else if (S.screen === 'wedstrijd' && !isTyping() && !sheetState) { renderInfo(); renderKeepers(); renderActions(); renderProgress(); const dl = $('#opp-list'); if (dl) dl.innerHTML = opponents().map(o => `<option value="${esc(o)}"></option>`).join(''); }
    } catch (e) { console.warn('[JO10] onChange', e); }
  }

  // ═══════════════════════════════════════════════════════════════════
  // Opstarten
  // ═══════════════════════════════════════════════════════════════════
  async function boot() {
    applyPosColors();
    applyTheme(currentTheme(), false);
    bindEvents();
    // Rondleiding: kijken wat dit toestel al kent vóórdat de Store gegevens van de server binnenhaalt
    const tourLocal = tourMod() ? (() => { try { return JO10.Tour.readLocal(); } catch (e) { return null; } })() : null;
    const ui = lsJSON(UI_KEY) || {};
    S.view = ui.view === 'tabel' ? 'tabel' : 'veld';
    S.liveMatchId = ui.liveMatchId != null ? ui.liveMatchId : null;
    const hashKey = takeHashKey();
    S.tourLocal = tourLocal;
    // Teamlink geopend door een nieuwe trainer → welkomstronde (na de sleutelcontrole) i.p.v. rondleiding/"Wie ben jij?"
    S.welcomeWait = !!hashKey && hashKey !== 'invalid' && wantWelcome();
    showStatus('syncing');
    try {
      await Promise.race([St.init({ onChange: onRemoteChange }), new Promise(r => setTimeout(r, 2500))]);
    } catch (e) { reportError(e, 'Opslag starten mislukt — we werken lokaal verder.'); }
    if (hashKey) applyHashKey(hashKey).catch(e => console.warn('[JO10] teamlink', e));
    showStatus(St.getStatus());
    St.onStatus(showStatus);
    St.onStatus(() => {
      if (!S.ready) return;
      renderLock();
      if (S.screen === 'team' && !sheetState) refreshSecurityCard();
    });
    ['Scheduler', 'IO', 'Live'].forEach(m => { if (!JO10[m]) console.warn(`[JO10] ${m} niet geladen`); });
    if (!JO10.Scheduler) reportError(new Error('Scheduler ontbreekt'), 'De rekenmodule is niet geladen — wisselschema maken lukt nu niet.');
    try { S.draft = restoreDraft(); } catch (e) { reportError(e, 'Je concept kon niet hersteld worden.'); S.draft = newDraft(); }
    try { followRemote(); } catch (e) { console.warn('[JO10] followRemote', e); }
    markSeen();
    calLoadCache();
    S.ready = true;
    // Vers geopend → Start (tenzij er een wedstrijd live loopt); herladen in dezelfde sessie → laatste scherm.
    const sameSession = sessionGet(SESSION_KEY) === '1';
    sessionSet(SESSION_KEY, '1');
    let start = 'start';
    if (liveRunningId() != null) start = 'live';
    else if (sameSession && SCREENS.includes(ui.screen)) start = ui.screen;
    // Nieuw toestel → rondleiding (niet over een lopende live-wedstrijd); bestaande gebruiker → hint op Start.
    const tourWhat = tourLocal ? JO10.Tour.decide(Object.assign({}, tourLocal, { liveRunning: liveRunningId() != null })) : 'none';
    S.tourWhat = tourWhat;
    S.tourHint = tourWhat === 'hint';
    S.screen = null;
    go(start);
    root.scrollTo(0, 0);
    renderLock();
    if (needsKey()) { /* eerst de teamlink; daarna pas "Wie ben jij?" (afterKey) */ }
    else if (S.welcomeReady) openWelcome();
    else if (S.welcomeWait) { /* teamlink wordt nog gecontroleerd; afterKey opent de welkomstronde */ }
    else if (tourWhat === 'tour') openTour({ auto: true });
    else scheduleAskMe();
    // Speelkalender op de achtergrond verversen (cache is al direct zichtbaar)
    setTimeout(() => { calRefresh(false).catch(e => console.warn('[JO10] kalender', e)); loadMaterial(); }, 400);
  }

  JO10.App = {
    go: (screen, params) => go(screen, params),
    toast: (msg, type, opts) => toast(msg, type, opts),
    confirm: o => confirmDialog(o || {}),
    render: () => rerender(),
    tour: () => openTour(),
    get state() { return S; },
    _esc: esc,
  };

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => { boot().catch(e => reportError(e)); });
  else boot().catch(e => reportError(e));

  if (typeof module !== 'undefined' && module.exports) module.exports = JO10.App;
})(typeof window !== 'undefined' ? window : globalThis);
