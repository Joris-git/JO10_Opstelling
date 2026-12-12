// JO10 Opstelling — opslag: localStorage-cache + Firebase realtime sync (compat SDK), selectie, concept.
//
// Compatibiliteit met v1.html (deelt Firebase `jo10_matches` en localStorage `jo10_matches_v1`):
//  - de wedstrijden blijven ALTIJD een array; onbekende velden en onbekende records blijven behouden;
//  - schrijven gaat via ref.transaction() die per id samenvoegt in de actuele remote array
//    (v1 deed set() van de hele array → twee toestellen overschreven elkaar);
//  - een remote `null` (alles verwijderd) wordt wél verwerkt (v1 negeerde dat);
//  - er wordt nooit een lege array/null geschreven, behalve als de gebruiker expliciet de laatste wedstrijd verwijdert.
//
// Sync-model: lokale wijzigingen worden als "ops" ({ [id]: 'put'|'del' }) in localStorage bewaard tot een transactie
// ze bevestigd heeft. Remote snapshots zijn leidend, behalve voor ids met een openstaande op (lokaal wint tot
// bevestiging). Bij herverbinden (`.info/connected`) worden openstaande ops opnieuw verstuurd. Alle ops zijn
// idempotent (samenvoegen op id), dus dubbel versturen kan geen kwaad.
// Van elke openstaande put staat een kopie in `jo10_sync_v2` (meta.pending), omdat v1.html `jo10_matches_v1`
// op hetzelfde toestel kan overschrijven. Wat door sync of verwijderen lokaal verdwijnt, gaat eerst naar een
// lokale prullenbak (`jo10_trash_v2`, max. 200) — zie getTrash()/restoreFromTrash().
//
// Beveiliging (teamsleutel, zie BEVEILIGING.md): met een sleutel op dit toestel (localStorage `jo10_teamkey_v1`) leest en
// schrijft de Store ALLEEN `t/{sleutel}/matches` (zelfde array) en `t/{sleutel}/squad`; de oude open paden worden dan nooit
// meer aangeraakt. Zonder sleutel werkt alles zoals vroeger op `jo10_matches`/`jo10_squad`, maar pas nadat de marker
// `jo10_meta/moved` gelezen is. Is die true, of weigeren de eindregels (database.rules.json) de oude paden, dan gaat de Store op slot
// (status 'locked', needsKey()) en schrijft niets meer. enableSecurity() verhuist de gegevens eenmalig (migratie).
// Wisselt de sleutel (link geopend/geplakt), dan worden openstaande lokale ops van vóór die wissel alleen doorgezet als ze
// nieuwer zijn dan de serverversie (meta.scope ≠ sleutel → reconcileOps): oude verwijderingen worden niet doorgezet,
// een verouderde lokale versie gaat naar de prullenbak (reden 'oud').
(function (root) {
  const JO10 = root.JO10 = root.JO10 || {};

  function cfg() {
    if (JO10.Config) return JO10.Config;
    if (typeof require === 'function') { try { return require('./config.js'); } catch (e) { /* ignore */ } }
    return {};
  }

  const LS_META = 'jo10_sync_v2';   // { known: [id], ops: { [id]: 'put'|'del' }, pending: { [id]: rec }, quarantine: { [id]: reden }, squadDirty, pendingTrainers: [trainer], scope: sleutel|'', squadScope: sleutel|'' }
  const LS_TRASH = 'jo10_trash_v2'; // [{ match, removedAt, reason: 'deleted'|'remote' }]
  const TRASH_MAX = 200;
  const BAD_KEY_CHARS = /[.#$\/\[\]\u0000-\u001f\u007f]/;   // Firebase-sleutels mogen dit niet bevatten
  const CODES = ['K', 'V', 'M', 'S'];
  const CODE_WORDS = { keeper: 'K', verdediger: 'V', verdediging: 'V', middenvelder: 'M', midden: 'M', spits: 'S', aanval: 'S', wissel: 'W' };

  // ── omgeving (injecteerbaar voor tests) ────────────────────────────────────
  const memStorage = (() => {
    let data = {};
    return {
      getItem: k => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
      setItem: (k, v) => { data[k] = String(v); },
      removeItem: k => { delete data[k]; },
      clear: () => { data = {}; },
    };
  })();
  let envOverride = {};
  function envFirebase() { return 'firebase' in envOverride ? envOverride.firebase : root.firebase; }
  function envLS() {
    if ('localStorage' in envOverride) return envOverride.localStorage || memStorage;
    try { return root.localStorage || memStorage; } catch (e) { return memStorage; }
  }
  function now() { return envOverride.now ? envOverride.now() : Date.now(); }
  function debounceMs() { return 'debounceMs' in envOverride ? envOverride.debounceMs : 50; }
  function flushTimeoutMs() { return 'flushTimeoutMs' in envOverride ? envOverride.flushTimeoutMs : 4000; }
  function backoffBaseMs() { return 'backoffMs' in envOverride ? envOverride.backoffMs : 2000; }
  function keyWaitMs() { return 'keyWaitMs' in envOverride ? envOverride.keyWaitMs : 8000; }
  function migrateTimeoutMs() { return 'migrateTimeoutMs' in envOverride ? envOverride.migrateTimeoutMs : 20000; }

  // ── helpers ────────────────────────────────────────────────────────────────
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  function toNum(v) {
    if (typeof v === 'number' && isFinite(v)) return v;
    if (typeof v === 'string' && /^\s*-?\d+(?:[.,]\d+)?\s*$/.test(v)) return Number(v.trim().replace(',', '.'));
    return undefined;
  }

  // Firebase geeft arrays soms als object terug ({0:…,1:…}) of met gaten (null). Dense array zonder null.
  function toArray(v) {
    if (Array.isArray(v)) return v.filter(x => x !== null && x !== undefined);
    if (isObj(v)) {
      return Object.keys(v).sort((a, b) => (toNum(a) ?? Infinity) - (toNum(b) ?? Infinity) || (a < b ? -1 : 1))
        .map(k => v[k]).filter(x => x !== null && x !== undefined);
    }
    return [];
  }
  // Zoals toArray, maar met behoud van posities (voor keepers[] per periode).
  function toSparseArray(v) {
    if (Array.isArray(v)) return v.map(x => (x === undefined ? null : x));
    if (isObj(v)) {
      const out = [];
      Object.keys(v).forEach(k => { const i = toNum(k); if (i !== undefined && i >= 0 && i < 100) out[i] = v[k]; });
      return Array.from(out, x => (x === undefined ? null : x));
    }
    return [];
  }

  function keyOf(rec) {
    if (!isObj(rec) || rec.id === undefined || rec.id === null || rec.id === '') return null;
    const n = toNum(rec.id);
    return String(n !== undefined ? n : rec.id);
  }

  function isPermissionError(err) {
    if (!err) return false;
    return /permission/i.test(String(err.code || '') + ' ' + String(err.message || err));
  }

  function pad2(n) { return String(n).padStart(2, '0'); }
  function normDate(v) {
    if (typeof v !== 'string') return v instanceof Date && !isNaN(v) ? `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}` : '';
    const s = v.trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (m) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
    return s;
  }

  function buildTitel(teg, thuisUit) {
    const team = cfg().TEAM_NAME || 'JO10';
    return `${team} vs ${teg || 'Onbekend'} (${thuisUit === 'uit' ? '✈️ Uit' : '🏠 Thuis'})`;
  }

  // ── validatie ──────────────────────────────────────────────────────────────
  // Spelersnaam (wordt sleutel in posities → Firebase-regels). Geeft foutmelding (NL) of null.
  function validName(name) {
    const s = name === undefined || name === null ? '' : String(name).trim();
    if (!s) return 'Naam mag niet leeg zijn';
    if (/[.#$/[\]]/.test(s)) return 'Naam mag geen . # $ / [ ] bevatten';
    if (BAD_KEY_CHARS.test(s)) return 'Naam bevat ongeldige tekens';
    if (s.length > 40) return 'Naam is te lang (max. 40 tekens)';
    return null;
  }
  function sanitizeName(name) {
    return String(name).replace(new RegExp(BAD_KEY_CHARS.source, 'g'), '').replace(/\s+/g, ' ').trim();
  }
  // Eerste sleutel die Firebase zou weigeren (synchrone throw in transaction/set), of null.
  function findBadKey(v, path) {
    path = path || '';
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) { const b = findBadKey(v[i], path + '/' + i); if (b) return b; }
      return null;
    }
    if (isObj(v)) {
      for (const k of Object.keys(v)) {
        if (k === '' || BAD_KEY_CHARS.test(k)) return path + '/' + k;
        const b = findBadKey(v[k], path + '/' + k);
        if (b) return b;
      }
    }
    return null;
  }
  // Zoals Firebase opslaat: null/undefined, lege arrays en lege objecten verdwijnen.
  function fbNorm(v) {
    if (v === undefined || v === null) return null;
    if (Array.isArray(v)) {
      const o = {}; v.forEach((x, i) => { const y = fbNorm(x); if (y !== null) o[i] = y; });
      return Object.keys(o).length ? o : null;
    }
    if (isObj(v)) {
      const o = {}; Object.keys(v).forEach(k => { const y = fbNorm(v[k]); if (y !== null) o[k] = y; });
      return Object.keys(o).length ? o : null;
    }
    return typeof v === 'number' && !isFinite(v) ? null : v;
  }
  // Spiegel van de validatie in database.rules.json (t/$key/matches en t/$key/squad), zodat de migratie vooraf
  // precies kan zeggen wélke wedstrijd geweigerd zou worden (de regels zelf geven alleen "permission denied").
  // → [NL-melding]; leeg = in orde.
  function checkTeamData(matches, squad) {
    const out = [];
    const isStr = (v, max, min) => typeof v === 'string' && v.length <= max && v.length >= (min || 0);
    const prim = v => typeof v === 'boolean' || typeof v === 'number' || isStr(v, 200);
    const idx = (k, digits) => new RegExp(`^[0-9]{1,${digits}}$`).test(k);
    const strList = (v, max) => isObj(v) && Object.keys(v).every(k => idx(k, 2) && isStr(v[k], max));
    const M = fbNorm(clone(toArray(matches))) || {};
    Object.keys(M).forEach(i => {
      const m = M[i];
      const label = isObj(m) ? `${m.tegenstander || m.titel || 'wedstrijd'}${m.datum ? ` (${m.datum})` : ''}` : `record ${i}`;
      const bad = why => out.push(`${label}: ${why}`);
      if (!idx(i, 3)) return bad('meer dan 1000 wedstrijden');
      if (!isObj(m)) return bad('geen geldige wedstrijd');
      if (!isObj(m.periodes)) return bad('geen periodes');
      Object.keys(m).forEach(f => {
        const v = m[f];
        switch (f) {
          case 'id': if (!(typeof v === 'number' || isStr(v, 40, 1))) bad('ongeldig id'); break;
          case 'datum': if (!(typeof v === 'string' && /^([0-9]{4}-[0-9]{2}-[0-9]{2})?$/.test(v))) bad(`datum "${v}" is niet JJJJ-MM-DD`); break;
          case 'titel': if (!isStr(v, 300)) bad('titel te lang'); break;
          case 'tegenstander': if (!isStr(v, 200)) bad('tegenstander te lang'); break;
          case 'thuisUit': case 'formatie': if (!isStr(v, 10)) bad(`ongeldig veld ${f}`); break;
          case 'notitie': if (!isStr(v, 2000)) bad('notitie langer dan 2000 tekens'); break;
          case 'createdBy': case 'updatedBy': if (!isStr(v, 40)) bad(`ongeldig veld ${f}`); break;
          case 'aanvoerder': if (!isStr(v, 100)) bad('ongeldige aanvoerder'); break;
          case 'v': case 'createdAt': case 'updatedAt': if (typeof v !== 'number') bad(`ongeldig veld ${f}`); break;
          case 'score': {
            const ok = x => typeof x === 'number' || isStr(x, 5);
            if (!isObj(v) || !ok(v.home) || !ok(v.away) || !Object.keys(v).every(k => k === 'home' || k === 'away' || prim(v[k]))) bad('ongeldige uitslag');
            break;
          }
          case 'periodes':
            Object.keys(v).forEach(p => {
              const per = v[p];
              if (!idx(p, 2) || !isObj(per)) { bad(`periode ${+p + 1} ongeldig`); return; }
              Object.keys(per).forEach(pf => {
                const pv = per[pf];
                if (pf === 'posities') { if (!isObj(pv) || !Object.keys(pv).every(n => n.length <= 100 && isStr(pv[n], 20, 1))) bad(`periode ${+p + 1}: ongeldige posities`); }
                else if (pf === 'wissels' || pf === 'subs') { if (!strList(pv, 100)) bad(`periode ${+p + 1}: ongeldige wissels`); }
                else if (!prim(pv)) bad(`periode ${+p + 1}: onbekend veld ${pf}`);
              });
            });
            break;
          case 'aanwezig': case 'keepers': if (!strList(v, 100)) bad(`ongeldige lijst ${f}`); break;
          case 'goals':
            if (!isObj(v) || !Object.keys(v).every(g => idx(g, 3) && isObj(v[g]) && Object.keys(v[g]).every(gf => {
              const gv = v[g][gf];
              return gf === 'team' ? isStr(gv, 10) : gf === 'minute' ? typeof gv === 'number' : gf === 'by' ? isStr(gv, 100) : prim(gv);
            }))) bad('ongeldige doelpunten');
            break;
          case 'format':
            if (!isObj(v) || !Object.keys(v).every(k => (k === 'formation'
              ? isObj(v[k]) && Object.keys(v[k]).every(pos => /^[KVMS]$/.test(pos) && typeof v[k][pos] === 'number' && v[k][pos] >= 0 && v[k][pos] <= 20)
              : prim(v[k])))) bad('ongeldige formatie');
            break;
          default: if (!prim(v)) bad(`onbekend veld ${f}`);
        }
      });
    });
    const sq = fbNorm(clone(squad));
    const sbad = why => out.push(`selectie: ${why}`);
    if (!isObj(sq) || !isObj(sq.settings)) sbad('instellingen ontbreken');
    else {
      Object.keys(sq).forEach(f => {
        const v = sq[f];
        if (f === 'players') {
          if (!isObj(v)) return sbad('ongeldige spelerslijst');
          Object.keys(v).forEach(i => {
            const p = v[i];
            if (!idx(i, 2)) return sbad('meer dan 100 spelers');
            if (!isObj(p) || !isStr(p.name, 40, 1)) return sbad(`speler ${+i + 1}: naam ontbreekt of is te lang`);
            Object.keys(p).forEach(pf => {
              const pv = p[pf];
              const ok = pf === 'name' ? true : pf === 'active' ? typeof pv === 'boolean'
                : pf === 'avoid' ? isObj(pv) && Object.keys(pv).every(j => /^[0-9]$/.test(j) && typeof pv[j] === 'string' && /^[KVMSkvms]$/.test(pv[j]))
                  : pf === 'aliases' ? strList(pv, 40) : prim(pv);
              if (!ok) sbad(`${p.name}: ongeldig veld ${pf}`);
            });
          });
        } else if (f === 'settings') {
          Object.keys(v).forEach(k => {
            const x = v[k];
            const ok = k === 'periods' ? typeof x === 'number' && x >= 1 && x <= 20 : k === 'minutes' ? typeof x === 'number' && x > 0 && x <= 300 : prim(x);
            if (!ok) sbad(`ongeldige instelling ${k}`);
          });
        } else if (f === 'trainers') {
          if (!isObj(v) || !Object.keys(v).every(i => idx(i, 2) && isObj(v[i]) && isStr(v[i].name, 40, 1) &&
            Object.keys(v[i]).every(tf => tf === 'name' || (tf === 'role' ? isStr(v[i][tf], 20) : prim(v[i][tf]))))) sbad('ongeldige trainerslijst');
        } else if (f === 'updatedAt') { if (typeof v !== 'number') sbad('ongeldig updatedAt'); }
        else if (!prim(v)) sbad(`onbekend veld ${f}`);
      });
    }
    return out;
  }

  // Reden waarom een (genormaliseerde) wedstrijd niet gesynchroniseerd mag worden, of null.
  function matchProblem(m) {
    if (!m.periodes.length) return 'Wedstrijd zonder periodes kan niet opgeslagen worden';
    for (let i = 0; i < m.periodes.length; i++) {
      const p = m.periodes[i];
      const names = Object.keys(p.posities).concat(p.wissels);
      if (!Object.keys(p.posities).length) return `Periode ${i + 1} heeft geen opstelling`;
      for (const n of names) {
        const err = validName(n);
        if (err && err !== 'Naam is te lang (max. 40 tekens)') return `Ongeldige naam "${n}" in periode ${i + 1}: ${err}`;
      }
    }
    const bad = findBadKey(m);
    if (bad) return `Ongeldige sleutel ${bad} (geen . # $ / [ ] toegestaan)`;
    return null;
  }

  // ── normalisatie ───────────────────────────────────────────────────────────
  function normalizePeriode(raw) {
    const p = isObj(raw) ? clone(raw) : {};
    const posities = {};
    const wissels = [];
    const addW = n => { n = String(n).trim(); if (n && !wissels.includes(n)) wissels.push(n); };
    if (isObj(p.posities)) {
      Object.keys(p.posities).forEach(name => {
        const rawCode = p.posities[name];
        if (rawCode === null || rawCode === undefined || rawCode === '') return;
        let code = String(rawCode).trim();
        const up = code.toUpperCase();
        if (CODES.includes(up) || up === 'W') code = up;
        else if (CODE_WORDS[code.toLowerCase()]) code = CODE_WORDS[code.toLowerCase()];
        if (code === 'W') addW(name);
        else posities[name] = code;   // onbekende codes blijven ongemoeid
      });
    }
    const w = p.wissels !== undefined && p.wissels !== null ? p.wissels : p.subs;
    toArray(w).forEach(x => { if (typeof x === 'string' || typeof x === 'number') addW(x); });
    p.posities = posities;
    p.wissels = wissels.filter(n => !(n in posities));
    delete p.subs;
    return p;
  }

  function normalizeMatch(raw) {
    const m = isObj(raw) ? clone(raw) : {};
    const id = toNum(m.id);
    if (id !== undefined) m.id = id;
    ['v', 'updatedAt', 'createdAt'].forEach(k => { if (m[k] !== undefined) { const n = toNum(m[k]); if (n !== undefined) m[k] = n; } });
  // Wie heeft de wedstrijd gemaakt / laatst gewijzigd (trainernaam, optioneel). Leeg/null → veld weg.
  ['createdBy', 'updatedBy', 'aanvoerder'].forEach(k => {
    if (!(k in m)) return;
    const v = typeof m[k] === 'string' || typeof m[k] === 'number' ? sanitizeName(m[k]).slice(0, 40) : '';
    if (v) m[k] = v; else delete m[k];
  });

    m.datum = normDate(m.datum);
    if (typeof m.titel !== 'string') m.titel = m.titel === undefined || m.titel === null ? '' : String(m.titel);

    const tm = m.titel.match(/\bvs\.?\s+(.+?)\s*(?:\(([^)]*)\))?\s*$/i);
    if (typeof m.tegenstander !== 'string' || !m.tegenstander.trim()) m.tegenstander = tm ? tm[1].trim() : (typeof m.tegenstander === 'string' ? m.tegenstander : '');
    const tu = typeof m.thuisUit === 'string' ? m.thuisUit.trim().toLowerCase() : '';
    if (tu === 'thuis' || tu === 'uit') m.thuisUit = tu;
    else m.thuisUit = tm && tm[2] && /uit/i.test(tm[2]) ? 'uit' : 'thuis';
    if (!m.titel.trim()) m.titel = buildTitel(m.tegenstander, m.thuisUit);

    if (isObj(m.score)) {
      const h = toNum(m.score.home), a = toNum(m.score.away);
      m.score = h !== undefined && a !== undefined ? Object.assign({}, m.score, { home: h, away: a }) : null;
    } else m.score = null;

    m.periodes = toArray(m.periodes).map(normalizePeriode);

    if (m.aanwezig !== undefined) m.aanwezig = toArray(m.aanwezig).map(String);
    if (m.keepers !== undefined) m.keepers = toSparseArray(m.keepers).map(x => (x === null || x === '' ? null : String(x)));
    if (m.goals !== undefined) {
      m.goals = toArray(m.goals).filter(isObj).map(g => Object.assign({}, g, {
        team: g.team === 'away' ? 'away' : 'home',
        minute: toNum(g.minute) !== undefined ? toNum(g.minute) : null,
        by: g.by === undefined || g.by === null || g.by === '' ? null : String(g.by),
      }));
    }
    return m;
  }

  function normalizeSquad(raw) {
    const def = cfg().DEFAULT_SQUAD || { players: [], settings: { periods: 4, minutes: 50 } };
    const r = isObj(raw) ? clone(raw) : clone(def);
    const players = [];
    toArray(r.players).forEach(p => {
      const o = typeof p === 'string' ? { name: p } : (isObj(p) ? p : null);
      if (!o || o.name === undefined || o.name === null) return;
      const name = sanitizeName(o.name);
      if (!name || players.some(x => x.name.toLowerCase() === name.toLowerCase())) return;
      players.push(Object.assign({}, o, {
        name,
        active: o.active !== false,
        avoid: toArray(o.avoid).map(c => String(c).toUpperCase()).filter(c => CODES.includes(c)),
        aliases: toArray(o.aliases).map(a => String(a).trim()).filter(Boolean),
      }));
    });
    const s = isObj(r.settings) ? r.settings : {};
    r.players = players;
    r.settings = Object.assign({}, s, {
      periods: toNum(s.periods) > 0 ? toNum(s.periods) : (def.settings && def.settings.periods) || 4,
      minutes: toNum(s.minutes) > 0 ? toNum(s.minutes) : (def.settings && def.settings.minutes) || 50,
    });
    if (r.updatedAt !== undefined) r.updatedAt = toNum(r.updatedAt) || 0;
    if (r.trainers !== undefined) {
      const trainers = normalizeTrainers(r.trainers);
      if (trainers.length) r.trainers = trainers; else delete r.trainers;   // Firebase bewaart geen lege lijst
    }
    return r;
  }

  // ── trainers ──────────────────────────────────────────────────────────────
  // Squad.trainers = [{ name, role: 'hoofdtrainer'|'trainer' }] (optioneel). Namen zoals spelersnamen.
  const ROLES = ['hoofdtrainer', 'trainer'];
  function normalizeTrainer(t) {
    const o = typeof t === 'string' ? { name: t } : (isObj(t) ? t : null);
    if (!o || o.name === undefined || o.name === null) return null;
    const name = sanitizeName(o.name);
    if (validName(name)) return null;
    const role = ROLES.includes(String(o.role || '').toLowerCase()) ? String(o.role).toLowerCase() : 'trainer';
    return Object.assign({}, o, { name, role });
  }
  function normalizeTrainers(list) {
    const out = [];
    toArray(list).forEach(t => {
      const tr = normalizeTrainer(t);
      if (tr && !out.some(x => x.name.toLowerCase() === tr.name.toLowerCase())) out.push(tr);
    });
    return out.slice(0, cfg().MAX_TRAINERS || 20);
  }
  // Voeg ontbrekende trainers toe aan een squad (bestaande namen blijven zoals ze zijn). → nieuwe squad
  function mergeTrainers(squad, list) {
    const sq = clone(squad) || {};
    const cur = normalizeTrainers(sq.trainers);
    normalizeTrainers(list).forEach(t => { if (!cur.some(x => x.name.toLowerCase() === t.name.toLowerCase())) cur.push(t); });
    if (cur.length) sq.trainers = cur.slice(0, cfg().MAX_TRAINERS || 20);
    return sq;
  }
  function sameName(a, b) { return !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }

  // ── wijzigingen van andere trainers herkennen (puur) ──────────────────────
  // Handtekening van de opstelling (zonder uitslag/doelpunten/tijdstempels): verandert alleen als
  // datum, tegenstander, thuis/uit, aanwezigen, keepers, formatie of periodes wijzigen.
  function lineupSig(raw) {
    const m = normalizeMatch(raw);
    const per = m.periodes.map(p => {
      const pos = {}; Object.keys(p.posities).sort().forEach(n => { pos[n] = p.posities[n]; });
      return [pos, p.wissels.slice().sort()];
    });
    const sig = [m.datum, (m.tegenstander || '').trim(), m.thuisUit, (m.aanwezig || []).slice().sort(),
      m.keepers || [], m.formatie || null, per];
    if (m.aanvoerder) sig.push(m.aanvoerder);   // alleen als gezet: oude handtekeningen blijven gelijk
    return JSON.stringify(sig);
  }
  function scoreSig(raw) {
    const m = normalizeMatch(raw);
    return JSON.stringify([m.score ? [m.score.home, m.score.away] : null, (m.goals || []).length]);
  }
  // Vergelijk twee lijsten wedstrijden (vorige en nieuwe toestand) en geef de wijzigingen die NIET van `me` komen:
  // [{ kind: 'new'|'lineup'|'score'|'other'|'deleted', id, by: naam|null, match }]
  //  - by = updatedBy alleen als updatedAt echt nieuwer is (v1.html laat een oude updatedBy staan) → anders null;
  //  - wijzigingen met by === me (zelfde naam, ook op een ander toestel) tellen niet mee.
  function diffByOthers(prev, next, me) {
    const keyed = list => { const map = {}; toArray(list).forEach(r => { const k = keyOf(r); if (k !== null) map[k] = r; }); return map; };
    const P = keyed(prev), N = keyed(next);
    const out = [];
    Object.keys(N).forEach(k => {
      const n = normalizeMatch(N[k]);
      const p = P[k] ? normalizeMatch(P[k]) : null;
      if (!p) {
        const by = n.createdBy || n.updatedBy || null;
        if (!sameName(by, me)) out.push({ kind: 'new', id: n.id, by, match: n });
        return;
      }
      const newer = (toNum(n.updatedAt) || 0) > (toNum(p.updatedAt) || 0);
      const lineup = lineupSig(p) !== lineupSig(n);
      const score = scoreSig(p) !== scoreSig(n);
      if (!newer && !lineup && !score) return;
      const by = newer ? (n.updatedBy || null) : null;
      if (sameName(by, me)) return;
      out.push({ kind: lineup ? 'lineup' : score ? 'score' : 'other', id: n.id, by, match: n });
    });
    Object.keys(P).forEach(k => { if (!N[k]) { const p = normalizeMatch(P[k]); out.push({ kind: 'deleted', id: p.id, by: null, match: p }); } });
    return out;
  }


  // ── wijzigingslog: beschrijvingen (puur) ──────────────────────────────────
  // Eén regel per wijziging: { kind, what, mid? }. kind: 'nieuw'|'opstelling'|'uitslag'|'notitie'|'verwijderd'|'terug'|
  // 'speler'|'trainer'|'instelling'. what = korte Nederlandse zin (≤ 300 tekens).
  const LOG_DAYS = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
  const LOG_MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const LOG_POS = { K: 'keeper', V: 'verdediger', M: 'middenveld', S: 'spits' };
  function logDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return '';
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return `${LOG_DAYS[d.getUTCDay()]} ${+m[3]} ${LOG_MONTHS[+m[2] - 1]}`;
  }
  function logMatchName(m) {
    const d = logDate(m.datum);
    return `${(m.tegenstander || '').trim() || 'onbekende tegenstander'}${d ? ` (${d})` : ''}`;
  }
  function cut(str, n) { str = String(str); return str.length > n ? str.slice(0, n - 1) + '…' : str; }
  function listTxt(a) { return a.length <= 1 ? (a[0] || '') : `${a.slice(0, -1).join(', ')} en ${a[a.length - 1]}`; }
  function periodSig(m) {
    return JSON.stringify(m.periodes.map(p => {
      const pos = {}; Object.keys(p.posities).sort().forEach(n => { pos[n] = p.posities[n]; });
      return [pos, p.wissels.slice().sort()];
    }));
  }
  // prev = vorige versie (of null = nieuw), next = nieuwe versie (of null = verwijderd)
  function describeMatchChange(prevRaw, nextRaw) {
    const p = prevRaw ? normalizeMatch(prevRaw) : null;
    const n = nextRaw ? normalizeMatch(nextRaw) : null;
    if (!p && !n) return [];
    if (!n) return [{ kind: 'verwijderd', mid: p.id, what: `Wedstrijd tegen ${logMatchName(p)} verwijderd` }];
    const name = logMatchName(n);
    if (!p) {
      const parts = [];
      if (n.aanwezig && n.aanwezig.length) parts.push(`${n.aanwezig.length} spelers`);
      if (n.aanvoerder) parts.push(`aanvoerder ${n.aanvoerder}`);
      return [{ kind: 'nieuw', mid: n.id, what: cut(`Opstelling gemaakt tegen ${name}${parts.length ? `: ${parts.join(', ')}` : ''}`, 300) }];
    }
    const out = [];
    const d = [];
    if ((p.tegenstander || '').trim() !== (n.tegenstander || '').trim() && p.tegenstander) d.push(`tegenstander was ${p.tegenstander.trim()}`);
    if (p.datum !== n.datum && p.datum) d.push(`datum was ${logDate(p.datum) || p.datum}`);
    if (p.thuisUit !== n.thuisUit) d.push(n.thuisUit === 'uit' ? 'nu een uitwedstrijd' : 'nu een thuiswedstrijd');
    const pa = p.aanwezig || [], na = n.aanwezig || [];
    const weg = pa.filter(x => !na.includes(x)), bij = na.filter(x => !pa.includes(x));
    if (weg.length) d.push(`${listTxt(weg)} afwezig`);
    if (bij.length) d.push(`${listTxt(bij)} erbij`);
    if (JSON.stringify(p.keepers || []) !== JSON.stringify(n.keepers || []) && (n.keepers || []).length) d.push(`keepers ${(n.keepers || []).join(', ')}`);
    if ((p.formatie || null) !== (n.formatie || null) && n.formatie) d.push(`formatie ${n.formatie}`);
    if ((p.aanvoerder || '') !== (n.aanvoerder || '')) d.push(n.aanvoerder ? `aanvoerder ${n.aanvoerder}` : 'aanvoerder volgens rooster');
    const posChanged = periodSig(p) !== periodSig(n);
    if (posChanged && !d.length) d.push('posities gewijzigd');
    else if (posChanged && !weg.length && !bij.length && !(n.keepers || []).length) d.push('posities gewijzigd');
    if (d.length) out.push({ kind: 'opstelling', mid: n.id, what: cut(`Opstelling tegen ${name} aangepast: ${d.join(', ')}`, 300) });
    if (scoreSig(p) !== scoreSig(n)) {
      out.push({ kind: 'uitslag', mid: n.id, what: n.score ? `Stand tegen ${name}: ${n.score.home}-${n.score.away}` : `Uitslag tegen ${name} gewist` });
    }
    if ((p.notitie || '') !== (n.notitie || '')) out.push({ kind: 'notitie', mid: n.id, what: `Notitie bij ${name} ${n.notitie ? 'aangepast' : 'verwijderd'}` });
    return out;
  }
  function describeSquadChange(prevRaw, nextRaw) {
    const p = normalizeSquad(prevRaw || {}), n = normalizeSquad(nextRaw || {});
    const out = [];
    const byName = list => { const m = {}; list.forEach(x => { m[String(x.name).toLowerCase()] = x; }); return m; };
    const P = byName(p.players), N = byName(n.players);
    const added = n.players.filter(x => !P[x.name.toLowerCase()]), removed = p.players.filter(x => !N[x.name.toLowerCase()]);
    // Eén weg en één erbij in dezelfde opslag = naam gewijzigd
    if (added.length === 1 && removed.length === 1) out.push({ kind: 'speler', what: `Naam gewijzigd: ${removed[0].name} → ${added[0].name}` });
    else {
      added.forEach(x => out.push({ kind: 'speler', what: `Speler toegevoegd: ${x.name}` }));
      removed.forEach(x => out.push({ kind: 'speler', what: `Speler verwijderd: ${x.name}` }));
    }
    n.players.forEach(x => {
      const o = P[x.name.toLowerCase()]; if (!o) return;
      if ((o.active !== false) !== (x.active !== false)) out.push({ kind: 'speler', what: `${x.name} ${x.active !== false ? 'weer actief' : 'op inactief gezet'}` });
      const oa = (o.avoid || []).slice().sort().join(), na = (x.avoid || []).slice().sort().join();
      if (oa !== na) out.push({ kind: 'speler', what: (x.avoid || []).length ? `${x.name} liever niet: ${['K', 'V', 'M', 'S'].filter(c => (x.avoid || []).includes(c)).map(c => LOG_POS[c]).join(', ')}` : `${x.name}: geen “liever niet”-posities meer` });
    });
    const PT = byName(normalizeTrainers(p.trainers)), NT = byName(normalizeTrainers(n.trainers));
    const role = r => (r === 'hoofdtrainer' ? 'hoofdtrainer' : 'trainer');
    normalizeTrainers(n.trainers).forEach(t => {
      const o = PT[t.name.toLowerCase()];
      if (!o) out.push({ kind: 'trainer', what: `Trainer toegevoegd: ${t.name} (${role(t.role)})` });
      else if (role(o.role) !== role(t.role)) out.push({ kind: 'trainer', what: `${t.name} is nu ${role(t.role)}` });
    });
    normalizeTrainers(p.trainers).forEach(t => { if (!NT[t.name.toLowerCase()]) out.push({ kind: 'trainer', what: `Trainer verwijderd: ${t.name}` }); });
    const ps = p.settings || {}, ns = n.settings || {};
    if (ps.periods !== ns.periods || ps.minutes !== ns.minutes) out.push({ kind: 'instelling', what: `Wedstrijdduur: ${ns.periods} periodes, ${ns.minutes} min` });
    return out.slice(0, 12).map(e => Object.assign(e, { what: cut(e.what, 300) }));
  }

  // Pure merge: pas lokale ops toe op een (remote) array. Records die we niet kennen blijven staan.
  function applyOps(current, ops, localByKey) {
    const arr = toArray(current).slice();
    Object.keys(ops || {}).forEach(key => {
      if (ops[key] === 'del') {   // alle records met dit id (ook dubbele)
        for (let i = arr.length - 1; i >= 0; i--) if (keyOf(arr[i]) === key) arr.splice(i, 1);
        return;
      }
      const idx = arr.findIndex(r => keyOf(r) === key);
      const loc = localByKey && localByKey[key];
      if (!loc) return;
      if (idx >= 0) arr[idx] = Object.assign({}, isObj(arr[idx]) ? arr[idx] : {}, clone(loc));
      else arr.push(clone(loc));
    });
    return arr;
  }

  // ── state ──────────────────────────────────────────────────────────────────
  function freshState(statusCbs) {
    return {
      raw: [],                 // wedstrijden zoals opgeslagen (niet genormaliseerd, met alle onbekende velden)
      squad: null,             // genormaliseerde squad of null (→ default)
      squadDenied: false,
      meta: { known: [], ops: {}, pending: {}, quarantine: {}, squadDirty: false, pendingTrainers: [], scope: '', squadScope: '' },
      revs: {}, rev: 0,
      status: 'offline',
      statusCbs: statusCbs || [],
      onChange: null,
      refs: null,
      connected: false,
      gotRemote: false,
      gotRemoteSquad: false,   // jo10_squad minstens één keer van de server gelezen
      matchesDenied: false,
      flushQueued: false,
      syncError: null,         // laatste transactiefout → status 'error' + back-off
      blocked: false,
      backoffMs: 0,
      retryTimer: null,
      changeTimer: null,
      flushChain: Promise.resolve(),
      // beveiliging
      key: '',                 // teamsleutel van dit toestel ('' = oude, open paden)
      gotMeta: false,          // zonder sleutel: marker jo10_meta/moved gelezen (of niet leesbaar) → pas dan schrijven
      locked: null,            // null | 'moved' | 'denied' | 'unknown' → needsKey()
      teamOk: false,           // met sleutel: t/{sleutel}/squad bestaat (team bekend) → pas dan verwerken/schrijven
      buffered: null,          // { val } matches-snapshot die binnenkwam vóór teamOk
      migrating: false,
      keyWaiters: [],
    };
  }
  let S = freshState();

  function readJSON(key, fallback) {
    try { const s = envLS().getItem(key); return s === null || s === undefined ? fallback : JSON.parse(s); }
    catch (e) { return fallback; }
  }
  function writeJSON(key, val) {
    try { envLS().setItem(key, JSON.stringify(val)); } catch (e) { /* quota / private mode */ }
  }
  function persistMatches() { writeJSON(cfg().LS_MATCHES || 'jo10_matches_v1', S.raw); }
  function persistMeta() { writeJSON(LS_META, S.meta); }
  function lsKeyName() { return cfg().LS_KEY || 'jo10_teamkey_v1'; }
  function keyRe() { return cfg().KEY_RE || /^[A-Za-z0-9]{20,64}$/; }
  function readKey() {
    let v = null;
    try { v = envLS().getItem(lsKeyName()); } catch (e) { v = null; }
    return v && keyRe().test(v) ? v : '';
  }
  function writeKey(key) {
    try { if (key) envLS().setItem(lsKeyName(), key); else envLS().removeItem(lsKeyName()); } catch (e) { /* privémodus */ }
  }

  function setStatus(st) {
    if (S.status === st) return;
    S.status = st;
    S.statusCbs.slice().forEach(cb => { try { cb(st); } catch (e) { /* ignore */ } });
  }
  // Ops die echt verstuurd kunnen worden (een put zonder record — zou niet mogen gebeuren — blijft bewaard maar telt niet).
  function pendingCount() {
    const ops = S.meta.ops;
    const local = localByKey();
    return Object.keys(ops).filter(k => ops[k] === 'del' || local[k] || S.meta.pending[k]).length;
  }
  function settleStatus() {
    if (S.locked) return setStatus('locked');
    if (!S.refs) return setStatus('offline');
    if (!S.connected) return setStatus('offline');
    if (S.matchesDenied || S.syncError) return setStatus('error');
    setStatus(pendingCount() || !S.gotRemote ? 'syncing' : 'synced');
  }

  function emitChange() {
    S.changeTimer = null;
    if (typeof S.onChange !== 'function') return;
    try { S.onChange({ matches: getMatches(), squad: getSquad() }); }
    catch (e) { if (typeof console !== 'undefined') console.error('[Store] onChange', e); }
  }
  function scheduleChange() {
    const ms = debounceMs();
    if (ms <= 0) return emitChange();
    if (S.changeTimer) clearTimeout(S.changeTimer);
    S.changeTimer = setTimeout(emitChange, ms);
  }

  function bumpRev(key) { S.revs[key] = ++S.rev; }
  function localByKey() {
    const map = {};
    S.raw.forEach(r => { const k = keyOf(r); if (k !== null) map[k] = r; });
    return map;
  }

  function readTrash() { return toArray(readJSON(LS_TRASH, [])).filter(e => isObj(e) && isObj(e.match)); }
  function addToTrash(recs, reason) {
    recs = recs.filter(isObj);
    if (!recs.length) return;
    let trash = readTrash();
    const t = now();
    recs.forEach(rec => {
      const k = keyOf(rec);
      if (k !== null) trash = trash.filter(e => keyOf(e.match) !== k);
      trash.push({ match: clone(rec), removedAt: t, reason });
    });
    if (trash.length > TRASH_MAX) trash = trash.slice(trash.length - TRASH_MAX);
    writeJSON(LS_TRASH, trash);
  }
  function quarantine(key, reason) {
    delete S.meta.ops[key];
    S.meta.quarantine[key] = reason;
    persistMeta();
    if (typeof console !== 'undefined') console.warn('[Store] wedstrijd ' + key + ' niet gesynchroniseerd: ' + reason);
  }

  function loadCache() {
    const C = cfg();
    S.raw = toArray(readJSON(C.LS_MATCHES || 'jo10_matches_v1', []));
    const sq = readJSON(C.LS_SQUAD || 'jo10_squad_v2', null);
    S.squad = isObj(sq) ? normalizeSquad(sq) : null;
    const meta = readJSON(LS_META, null);
    if (isObj(meta)) {
      S.meta = {
        known: toArray(meta.known).map(String),
        ops: isObj(meta.ops) ? Object.fromEntries(Object.entries(meta.ops).filter(([, v]) => v === 'put' || v === 'del')) : {},
        pending: isObj(meta.pending) ? meta.pending : {},
        quarantine: isObj(meta.quarantine) ? meta.quarantine : {},
        squadDirty: !!meta.squadDirty,
        pendingTrainers: normalizeTrainers(meta.pendingTrainers),
        scope: typeof meta.scope === 'string' ? meta.scope : '',            // ontbreekt = oude paden
        squadScope: typeof meta.squadScope === 'string' ? meta.squadScope : '',
      };
      // Openstaande records terugzetten als v1.html (of een volle quota) de gedeelde cache heeft overschreven.
      Object.keys(S.meta.pending).forEach(k => {
        const rec = S.meta.pending[k];
        if (!isObj(rec) || (S.meta.ops[k] !== 'put' && !S.meta.quarantine[k])) { delete S.meta.pending[k]; return; }
        const idx = S.raw.findIndex(r => keyOf(r) === k);
        if (idx >= 0) S.raw[idx] = Object.assign({}, isObj(S.raw[idx]) ? S.raw[idx] : {}, rec);
        else S.raw.push(clone(rec));
      });
    } else {
      // Eerste start van v2 op dit toestel: neem aan dat de cache van de server kwam (geen wederopstanding).
      // Wat daarna bij de eerste snapshot wegvalt, gaat naar de prullenbak.
      S.meta = { known: S.raw.map(keyOf).filter(k => k !== null), ops: {}, pending: {}, quarantine: {}, squadDirty: false, pendingTrainers: [], scope: S.key, squadScope: S.key };
    }
    Object.keys(S.meta.ops).forEach(bumpRev);
  }

  // ── remote → lokaal ───────────────────────────────────────────────────────
  // Sleutel gewisseld (link geopend/geplakt): openstaande ops van vóór de wissel alleen doorzetten als ze nieuwer zijn
  // dan de serverversie. Oude verwijderingen vervallen (gegevens gaan voor); een verouderde lokale versie → prullenbak.
  function reconcileOps(remote) {
    const R = {};
    remote.forEach(r => { const k = keyOf(r); if (k !== null) R[k] = r; });
    const local = localByKey();
    const stale = [];
    Object.keys(S.meta.ops).forEach(k => {
      if (S.meta.ops[k] === 'del') { delete S.meta.ops[k]; return; }
      const rec = local[k] || S.meta.pending[k];
      const r = R[k];
      if (rec && r && (toNum(r.updatedAt) || 0) >= (toNum(rec.updatedAt) || 0)) {
        delete S.meta.ops[k]; delete S.meta.pending[k];
        if (!same(fbNorm(rec), fbNorm(r))) stale.push(rec);
      }
    });
    addToTrash(stale, 'oud');
  }

  function handleRemote(val) {
    if (S.key && !S.teamOk) { S.buffered = { val }; return; }   // eerst weten of dit team bestaat
    S.gotRemote = true;
    const remote = toArray(val);
    if ((S.meta.scope || '') !== S.key) { reconcileOps(remote); S.meta.scope = S.key; }
    const ops = S.meta.ops;
    const local = localByKey();
    Object.keys(S.meta.pending).forEach(k => { if (!local[k]) local[k] = S.meta.pending[k]; });
    const known = new Set(S.meta.known);
    const remoteKeys = new Set();
    const result = [];
    const dropped = [];
    remote.forEach(rec => {
      const k = keyOf(rec);
      if (k !== null) remoteKeys.add(k);
      if (k !== null && ops[k] === 'del') return;                       // verwijderd, wacht op bevestiging
      if (k !== null && ops[k] === 'put' && local[k]) { result.push(Object.assign({}, rec, local[k])); return; }
      result.push(rec);
    });
    const kept = new Set();
    S.raw.concat(Object.values(S.meta.pending)).forEach(rec => {
      const k = keyOf(rec);
      if (k === null || remoteKeys.has(k) || kept.has(k)) return;
      if (ops[k] === 'put' || S.meta.quarantine[k]) { kept.add(k); result.push(local[k] || rec); }   // lokaal, nog niet bevestigd
      else if (!known.has(k) && ops[k] !== 'del') {                     // nooit op de server geweest (bv. offline v1)
        ops[k] = 'put'; bumpRev(k); S.meta.pending[k] = clone(rec); kept.add(k); result.push(rec);
      } else if (ops[k] !== 'del') dropped.push(rec);                    // stond op de server, daar verwijderd → prullenbak
    });
    addToTrash(dropped, 'remote');
    S.meta.known = Array.from(remoteKeys);
    const changed = !same(result, S.raw);
    S.raw = result;
    persistMatches();
    persistMeta();
    if (changed) scheduleChange();
    settleStatus();
    if (pendingCount() && S.connected) flush();
  }

  // ── lokaal → remote ───────────────────────────────────────────────────────
  // Pas versturen na de eerste remote snapshot: dan heeft de SDK de actuele waarde in cache en draait de
  // transactie niet eerst op een `null`-gok (die lokaal even een bijna lege lijst zou tonen).
  function canFlush() {
    return !!(S.refs && S.connected && S.gotRemote && !S.matchesDenied && !S.blocked && !S.locked && !S.migrating &&
      (S.key ? S.teamOk : S.gotMeta));
  }

  // Na een transactiefout niet meteen opnieuw (de SDK vuurt tentative+revert value-events → anders een lus);
  // wachten met groeiende vertraging, of tot herverbinden.
  function syncFailed(err) {
    S.syncError = err || new Error('sync mislukt');
    S.backoffMs = Math.min(60000, S.backoffMs ? S.backoffMs * 2 : backoffBaseMs());
    S.blocked = true;
    if (S.retryTimer) clearTimeout(S.retryTimer);
    S.retryTimer = setTimeout(() => { S.retryTimer = null; S.blocked = false; flush(); }, S.backoffMs);
    if (S.retryTimer && typeof S.retryTimer.unref === 'function') S.retryTimer.unref();
    settleStatus();
  }
  function unblock() {
    if (S.retryTimer) { clearTimeout(S.retryTimer); S.retryTimer = null; }
    S.blocked = false;
  }
  function flush() {
    if (!canFlush() || !pendingCount()) return Promise.resolve(true);
    if (S.flushQueued) return S.flushChain;
    S.flushQueued = true;
    const run = () => { S.flushQueued = false; return doFlush(); };
    S.flushChain = S.flushChain.then(run, run);
    return S.flushChain;
  }

  function doFlush() {
    if (!canFlush() || !pendingCount()) return Promise.resolve(true);
    const ops = Object.assign({}, S.meta.ops);
    const revs = Object.assign({}, S.revs);
    const all = localByKey();
    const local = {};
    Object.keys(ops).forEach(k => {
      if (ops[k] !== 'put') return;
      const rec = all[k] || S.meta.pending[k];
      if (!rec) { delete ops[k]; return; }          // geen record: op blijft in meta staan, nooit stil weggooien
      const bad = findBadKey(rec);
      if (bad) { quarantine(k, 'ongeldige sleutel ' + bad); delete ops[k]; return; }   // blokkeert de rest niet
      local[k] = clone(rec);
    });
    if (!Object.keys(ops).length) { settleStatus(); return Promise.resolve(true); }
    const refs = S.refs;
    setStatus('syncing');
    let p;
    try {
      p = refs.matches.transaction(current => {
        const next = applyOps(current, ops, local);
        // Lege array nooit schrijven; null alleen als (expliciet) de laatste wedstrijd verwijderd is.
        return next.length ? next : null;
      });
    } catch (e) { p = Promise.reject(e); }
    return Promise.resolve(p).then(res => {
      if (refs !== S.refs) return false;
      if (res && res.committed === false) { settleStatus(); return false; }
      Object.keys(ops).forEach(k => {
        if (S.meta.ops[k] === ops[k] && S.revs[k] === revs[k]) { delete S.meta.ops[k]; delete S.meta.pending[k]; }
      });
      S.syncError = null;
      S.backoffMs = 0;
      persistMeta();
      if (res && res.snapshot && typeof res.snapshot.val === 'function') handleRemote(res.snapshot.val());
      settleStatus();
      return true;
    }, err => {
      if (refs !== S.refs) return false;
      if (typeof console !== 'undefined') console.warn('[Store] transactie mislukt', err && (err.message || err));
      syncFailed(err);
      return false;
    });
  }

  function withTimeout(p, ms) {
    return new Promise(resolve => {
      const t = setTimeout(() => resolve(false), ms);
      if (t && typeof t.unref === 'function') t.unref();
      p.then(v => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(false); });
    });
  }

  function pushSquad() {
    if (S.squadDenied) { S.meta.squadDirty = false; persistMeta(); return; }
    if (!S.refs || !S.connected || !S.squad || S.locked || S.migrating || !(S.key ? S.teamOk : S.gotMeta)) return;
    const refs = S.refs;
    const data = clone(S.squad);
    const sent = JSON.stringify(data);
    let p;
    try { p = refs.squad.set(data); } catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(() => {
      if (JSON.stringify(S.squad) === sent) { S.meta.squadDirty = false; persistMeta(); }
    }, err => {
      if (isPermissionError(err)) { S.squadDenied = true; S.meta.squadDirty = false; persistMeta(); }
      // andere fouten: squadDirty blijft staan → opnieuw bij herverbinden
    });
  }

  function handleRemoteSquad(val) {
    if (S.key && !S.teamOk) {
      // Met sleutel: bestaat dit team? (de migratie schrijft altijd een selectie; de regels houden die verplicht)
      if (!isObj(val)) { lock('unknown'); resolveKeyWaiters('unknown'); return; }
      S.teamOk = true;
      if ((S.meta.squadScope || '') !== S.key) {
        // Lokale selectiewijziging van vóór de sleutelwissel alleen doorzetten als die nieuwer is dan de server.
        if (S.meta.squadDirty && !(S.squad && (toNum(S.squad.updatedAt) || 0) > (toNum(val.updatedAt) || 0))) S.meta.squadDirty = false;
        S.meta.squadScope = S.key;
        persistMeta();
      }
      resolveKeyWaiters('ok');
      handleRemoteSquad(val);
      flushLog();
      if (S.buffered) { const b = S.buffered; S.buffered = null; handleRemote(b.val); }
      settleStatus();
      return;
    }
    S.gotRemoteSquad = true;
    if (isObj(val) && val.players !== undefined) {
      if (S.meta.squadDirty) { pushSquad(); return; }   // lokale wijziging nog niet bevestigd → lokaal wint
      let sq = normalizeSquad(val);
      // Trainer die zich op dit toestel aanmeldde vóór de selectie binnen was: nu pas samenvoegen en versturen,
      // zodat een (verouderde) lokale selectie nooit de echte overschrijft.
      const pend = S.meta.pendingTrainers || [];
      if (pend.length) {
        const merged = normalizeSquad(mergeTrainers(sq, pend));
        S.meta.pendingTrainers = [];
        if (!same(merged, sq)) {
          sq = normalizeSquad(Object.assign({}, merged, { updatedAt: now() }));
          if (!S.squadDenied) S.meta.squadDirty = true;
        }
        persistMeta();
      }
      const changed = !same(sq, S.squad);
      S.squad = sq;
      writeJSON(cfg().LS_SQUAD || 'jo10_squad_v2', sq);
      if (changed) scheduleChange();
      if (S.meta.squadDirty) pushSquad();
    } else if ((val === null || val === undefined) && S.squad) {
      if ((S.meta.pendingTrainers || []).length) { S.meta.pendingTrainers = []; persistMeta(); }   // zitten al in S.squad
      pushSquad();   // remote leeg, lokaal een eigen selectie → zaaien
    }
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────
  function teardown() {
    if (S.changeTimer) { clearTimeout(S.changeTimer); S.changeTimer = null; }
    if (S.retryTimer) { clearTimeout(S.retryTimer); S.retryTimer = null; }
    const refs = S.refs;
    S.refs = null;
    if (!refs) return;
    ['matches', 'squad', 'connected', 'moved'].forEach(k => {
      try { if (refs[k] && refs[k].off) refs[k].off('value', refs.handlers[k]); } catch (e) { /* ignore */ }
    });
  }

  function startSync() {
    const fb = envFirebase();
    if (!fb || typeof fb.database !== 'function') {
      setStatus('offline');
      waitForFirebase();
      return;
    }
    try {
      const C = cfg();
      if (typeof fb.initializeApp === 'function' && (!fb.apps || !fb.apps.length)) fb.initializeApp(C.FIREBASE);
      const db = fb.database();
      const paths = typeof C.fbPaths === 'function' ? C.fbPaths(S.key)
        : { matches: C.FB_MATCHES || 'jo10_matches', squad: C.FB_SQUAD || 'jo10_squad' };
      const refs = {
        db,
        key: S.key,
        matches: db.ref(paths.matches),
        squad: db.ref(paths.squad),
        connected: db.ref('.info/connected'),
        moved: S.key ? null : db.ref(C.FB_MOVED || 'jo10_meta/moved'),
        handlers: {},
      };
      S.refs = refs;
      setStatus('syncing');
      // Zonder sleutel: eerst de verhuismarker lezen. Niet leesbaar (oude regels) = niet verhuisd.
      if (refs.moved) {
        const metaSeen = moved => {
          if (S.refs !== refs) return;
          S.gotMeta = true;
          if (moved) { lock('moved'); return; }
          settleStatus();
          if (S.connected) { flush(); if (S.meta.squadDirty) pushSquad(); }
        };
        refs.handlers.moved = snap => metaSeen(!!(snap && snap.val() === true));
        refs.moved.on('value', refs.handlers.moved, () => metaSeen(false));
      }
      refs.handlers.connected = snap => {
        if (S.refs !== refs) return;
        S.connected = !!(snap && snap.val());
        if (S.connected) unblock();
        settleStatus();
        if (S.connected) {
          flush();
          if (S.meta.squadDirty) pushSquad();
          flushLog();
        }
      };
      refs.handlers.matches = snap => { if (S.refs === refs) handleRemote(snap ? snap.val() : null); };
      refs.handlers.squad = snap => { if (S.refs === refs) handleRemoteSquad(snap ? snap.val() : null); };
      refs.connected.on('value', refs.handlers.connected, () => {});
      refs.matches.on('value', refs.handlers.matches, err => {
        if (S.refs !== refs) return;
        // Oude paden dicht (eindregels database.rules.json) en geen sleutel → de app is beveiligd: om de teamlink vragen.
        if (!S.key && isPermissionError(err)) { lock('denied'); return; }
        S.matchesDenied = true;
        setStatus('error');
        resolveKeyWaiters('denied');
        if (typeof console !== 'undefined') console.warn('[Store] wedstrijden niet leesbaar', err && err.message);
      });
      refs.squad.on('value', refs.handlers.squad, () => {
        // Database-rules staan de selectie mogelijk niet toe → stil terugvallen op localStorage/default.
        if (S.refs !== refs) return;
        S.squadDenied = true;
        if (S.key && !S.teamOk) resolveKeyWaiters('denied');
      });
    } catch (e) {
      teardown();
      S.connected = false;
      setStatus('offline');
    }
  }

  // Firebase laadt asynchroon (index.html). Zolang het er nog niet is: even blijven kijken (max ~60 s),
  // alleen in de browser en niet als tests een eigen firebase injecteren.
  function waitForFirebase() {
    if (S.fbWait || 'firebase' in envOverride || typeof window === 'undefined') return;
    const started = Date.now();
    S.fbWait = setInterval(() => {
      const fb = envFirebase();
      if (fb && typeof fb.database === 'function') {
        clearInterval(S.fbWait); S.fbWait = null;
        if (!S.refs) startSync();
      } else if (Date.now() - started > 60000) {
        clearInterval(S.fbWait); S.fbWait = null;
      }
    }, 300);
  }

  function init(opts) {
    opts = opts || {};
    if (opts.env) _setEnv(opts.env);
    teardown();
    if (S.fbWait) clearInterval(S.fbWait);
    S = freshState(S.statusCbs);
    S.onChange = opts.onChange || null;
    S.key = readKey();
    loadCache();
    startSync();
    return Promise.resolve();
  }

  // ── beveiliging: sleutel, slot, migratie ──────────────────────────────────
  // Op slot: geen sync meer (refs weg), lokale cache en openstaande ops blijven bewaard voor na de sleutel.
  function lock(reason) {
    S.locked = reason;
    teardown();
    S.connected = false;
    persistMeta();
    setStatus('locked');
    resolveKeyWaiters(reason === 'unknown' ? 'unknown' : 'denied');
  }
  function resolveKeyWaiters(state) {
    const w = S.keyWaiters; S.keyWaiters = [];
    w.forEach(fn => { try { fn(state); } catch (e) { /* ignore */ } });
  }
  function waitTeam() {
    if (!S.key) return Promise.resolve('none');
    if (S.teamOk) return Promise.resolve('ok');
    if (S.locked === 'unknown') return Promise.resolve('unknown');
    return new Promise(resolve => {
      let done = false;
      const finish = st => { if (!done) { done = true; resolve(st); } };
      S.keyWaiters.push(finish);
      setTimeout(() => finish('timeout'), keyWaitMs());
    });
  }
  // Sync opnieuw starten op de paden van deze sleutel ('' = oude paden). Lokale cache/ops blijven.
  function switchKey(key) {
    teardown();
    if (S.fbWait) { clearInterval(S.fbWait); S.fbWait = null; }
    resolveKeyWaiters('timeout');
    S.key = key || '';
    writeKey(S.key);
    Object.assign(S, {
      locked: null, teamOk: false, gotMeta: false, gotRemote: false, gotRemoteSquad: false, matchesDenied: false,
      squadDenied: false, connected: false, syncError: null, buffered: null, backoffMs: 0, logDenied: false, logBusy: false,
    });
    unblock();
    startSync();
  }
  function newTeamKey() {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const len = cfg().KEY_LENGTH || 24;
    let c = root.crypto;
    if ((!c || !c.getRandomValues) && typeof require === 'function') { try { c = require('crypto').webcrypto; } catch (e) { c = null; } }
    if (!c || typeof c.getRandomValues !== 'function') throw new Error('Dit apparaat kan geen veilige sleutel maken.');
    let out = '';
    while (out.length < len) {
      const buf = new Uint8Array(len * 2);
      c.getRandomValues(buf);
      for (let i = 0; i < buf.length && out.length < len; i++) if (buf[i] < 248) out += A[buf[i] % 62];   // geen modulo-bias
    }
    return out;
  }
  function parseKey(text) {
    const C = cfg();
    if (typeof C.parseTeamKey === 'function') return C.parseTeamKey(text);
    const s = String(text == null ? '' : text).trim();
    const m = /[#?&]k=([A-Za-z0-9]+)/.exec(s);
    const cand = m ? m[1] : s.replace(/\s+/g, '');
    return keyRe().test(cand) ? cand : null;
  }
  function getKey() { return S.key; }
  function needsKey() { return !!S.locked; }
  function lockReason() { return S.locked; }

  // Teamlink of sleutel gebruiken (link geopend of geplakt). Wacht tot duidelijk is of het team bestaat:
  //  ok → { ok: true, state: 'ok' } ; geen verbinding → { ok: true, state: 'timeout' } (sleutel blijft, team wordt
  //  gecontroleerd zodra er verbinding is) ; onbekend/geweigerd → terug naar de vorige toestand, { ok: false, error }.
  function useKey(input) {
    const key = parseKey(input);
    if (!key) return Promise.resolve({ ok: false, state: 'invalid', error: 'Dit is geen geldige teamlink. Plak de hele link die je van de trainer kreeg.' });
    if (key === S.key && !S.locked) return Promise.resolve({ ok: true, state: 'same' });
    const prev = S.key;
    const prevLocked = S.locked;
    switchKey(key);
    return waitTeam().then(state => {
      if (state === 'ok' || state === 'timeout') { settleStatus(); return { ok: true, state }; }
      // Terug naar hoe het was. Stond dit toestel al op slot, dan meteen weer op slot (niet eerst even "syncing").
      if (prevLocked) { teardown(); S.key = prev; writeKey(prev); lock(prevLocked); }
      else switchKey(prev);
      return {
        ok: false, state,
        error: state === 'unknown' ? 'Deze teamlink is onbekend. Controleer of je de hele link hebt geplakt.'
          : 'Geen toegang met deze teamlink. Zijn de nieuwe database-regels al gepubliceerd?',
      };
    });
  }

  function canEnableSecurity() {
    if (S.key) return { ok: false, reason: 'on' };
    if (S.locked) return { ok: false, reason: 'locked' };
    if (!S.refs || !S.connected) return { ok: false, reason: 'offline' };
    if (S.matchesDenied) return { ok: false, reason: 'denied' };
    if (!S.gotRemote || !S.gotMeta) return { ok: false, reason: 'syncing' };
    return { ok: true, reason: null };
  }
  function failWith(msg, code, cause) { const e = new Error(msg); e.code = code; if (cause) e.cause = cause; return e; }
  function timed(p, ms, what) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(failWith(`${what} duurde te lang. Controleer de verbinding en probeer het opnieuw.`, 'TIMEOUT')), ms);
      if (t && typeof t.unref === 'function') t.unref();
      Promise.resolve(p).then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
    });
  }
  function readOnce(ref) {
    try { return Promise.resolve(typeof ref.get === 'function' ? ref.get() : ref.once('value')).then(snap => (snap && typeof snap.val === 'function' ? snap.val() : null)); }
    catch (e) { return Promise.reject(e); }
  }

  // Eenmalige migratie ("Beveiliging aanzetten"): actuele servergegevens van de oude paden + openstaande lokale ops →
  // t/{nieuwe sleutel}/… (één multi-path update) → teruglezen en vergelijken → sleutel bewaren → sync omzetten →
  // marker jo10_meta/moved = true. De oude gegevens blijven staan (de trainer verwijdert ze zelf, zie BEVEILIGING.md).
  // → Promise<{ key, matches, players, markerOk }> ; fout: Error met NL-melding en code
  //   ('NOT_READY'|'RULES'|'DATA'|'VERIFY'|'TIMEOUT'). Bij een fout is er op dit toestel niets veranderd.
  async function enableSecurity() {
    const can = canEnableSecurity();
    if (!can.ok) {
      const msg = { on: 'De beveiliging staat al aan op dit toestel.', locked: 'Deze app is al beveiligd. Open de teamlink.',
        offline: 'Geen verbinding met de database. Probeer het opnieuw als je online bent.', denied: 'De gegevens zijn niet leesbaar.',
        syncing: 'Nog bezig met synchroniseren. Probeer het over een paar seconden opnieuw.' }[can.reason];
      throw failWith(msg, 'NOT_READY');
    }
    const refs = S.refs;
    const C = cfg();
    S.migrating = true;   // geen flush naar de oude paden meer; wat nu nog wijzigt, blijft als op staan voor de nieuwe plek
    try {
      // 1. Actuele servergegevens (niet alleen de cache)
      const [remoteM, remoteSq] = await timed(Promise.all([
        readOnce(refs.matches),
        readOnce(refs.squad).catch(e => { if (isPermissionError(e)) return null; throw e; }),
      ]), migrateTimeoutMs(), 'Gegevens ophalen');
      if (S.refs !== refs) throw failWith('De verbinding wisselde tijdens het overzetten. Probeer het opnieuw.', 'NOT_READY');
      // 2. Openstaande lokale ops erin (zoals een flush dat zou doen)
      const ops = Object.assign({}, S.meta.ops);
      const revs = Object.assign({}, S.revs);
      const all = localByKey();
      const local = {};
      Object.keys(ops).forEach(k => {
        if (ops[k] !== 'put') return;
        const rec = all[k] || S.meta.pending[k];
        if (!rec || findBadKey(rec)) { delete ops[k]; return; }   // blijft als op staan (quarantaine bij de volgende flush)
        local[k] = clone(rec);
      });
      const merged = clone(applyOps(remoteM, ops, local));
      let squad;
      if ((S.meta.squadDirty || !(isObj(remoteSq) && remoteSq.players !== undefined)) && S.squad) squad = S.squad;
      else if (isObj(remoteSq)) squad = remoteSq;
      else squad = C.DEFAULT_SQUAD;
      squad = normalizeSquad(mergeTrainers(normalizeSquad(squad), S.meta.pendingTrainers || []));
      if (squad.updatedAt === undefined) squad.updatedAt = now();
      squad = clone(squad);
      const problems = checkTeamData(merged, squad);
      if (problems.length) {
        throw failWith(`Deze gegevens zou de beveiligde database weigeren: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? ` (en nog ${problems.length - 3})` : ''}. Pas ze aan en probeer opnieuw.`, 'DATA');
      }
      // 3. Schrijven in één keer
      const key = newTeamKey();
      const paths = C.fbPaths(key);
      const upd = {};
      upd[paths.squad] = squad;
      if (merged.length) upd[paths.matches] = merged;
      try { await timed(refs.db.ref().update(upd), migrateTimeoutMs(), 'Opslaan op de beveiligde plek'); }
      catch (e) {
        if (isPermissionError(e)) throw failWith('De beveiligde plek is nog niet beschikbaar: publiceer eerst de regels van stap 1 (zie BEVEILIGING.md).', 'RULES', e);
        throw e;
      }
      // 4. Teruglezen en vergelijken
      const [backM, backSq] = await timed(Promise.all([readOnce(refs.db.ref(paths.matches)), readOnce(refs.db.ref(paths.squad))]), migrateTimeoutMs(), 'Controleren');
      const ids = list => toArray(list).map(r => keyOf(r) || JSON.stringify(r)).sort();
      const names = sq => toArray(isObj(sq) ? sq.players : null).map(p => (isObj(p) ? p.name : p)).sort();
      if (toArray(backM).length !== merged.length || !same(ids(backM), ids(merged)) || !isObj(backSq) || !same(names(backSq), names(squad))) {
        throw failWith(`Controle mislukt: ${toArray(backM).length} van ${merged.length} wedstrijden teruggelezen. Er is op dit toestel niets veranderd; probeer het opnieuw.`, 'VERIFY');
      }
      // 5. Sleutel bewaren en omschakelen. Meegenomen ops zijn nu bevestigd; nieuwere blijven staan voor de nieuwe plek.
      Object.keys(ops).forEach(k => {
        if (S.meta.ops[k] === ops[k] && S.revs[k] === revs[k]) { delete S.meta.ops[k]; delete S.meta.pending[k]; }
      });
      if (S.meta.squadDirty && same(S.squad, squad)) S.meta.squadDirty = false;
      S.meta.pendingTrainers = [];
      S.meta.scope = key;
      S.meta.squadScope = key;
      S.meta.known = merged.map(keyOf).filter(k => k !== null);
      S.squad = normalizeSquad(squad);
      writeJSON(C.LS_SQUAD || 'jo10_squad_v2', S.squad);
      persistMeta();
      S.migrating = false;
      switchKey(key);
      S.teamOk = true;   // net zelf geschreven en teruggelezen
      try { addLog([{ kind: 'beveiliging', what: 'Beveiliging aangezet: gegevens verhuisd naar de teamlink' }]); } catch (e) { /* */ }
      flushLog();
      // 6. Marker op de oude plek, zodat andere toestellen weten dat ze de teamlink nodig hebben
      let markerOk = true;
      try { await timed(refs.db.ref(C.FB_MOVED || 'jo10_meta/moved').set(true), migrateTimeoutMs(), 'Marker zetten'); }
      catch (e) { markerOk = false; if (typeof console !== 'undefined') console.warn('[Store] marker jo10_meta/moved', e && e.message); }
      settleStatus();
      scheduleChange();
      return { key, matches: merged.length, players: squad.players.length, markerOk };
    } finally {
      if (S.migrating) {
        S.migrating = false;
        settleStatus();
        if (S.connected) { flush(); if (S.meta.squadDirty) pushSquad(); }
      }
    }
  }

  // ── publieke API ──────────────────────────────────────────────────────────
  function getMatches() {
    return S.raw.filter(isObj).map(normalizeMatch).sort((a, b) => {
      const da = a.datum || '', db = b.datum || '';
      if (da !== db) return da < db ? -1 : 1;
      const ia = toNum(a.id) ?? 0, ib = toNum(b.id) ?? 0;
      return ia - ib;
    });
  }

  function saveMatch(match) {
    const m = normalizeMatch(match);
    const problem = matchProblem(m);
    if (problem) return Promise.reject(new Error(problem));   // niets lokaal gewijzigd
    const keys = new Set(S.raw.map(keyOf).filter(k => k !== null));
    if (m.id === undefined || m.id === null || m.id === '') {   // bestaande (ook niet-numerieke) ids behouden
      let id = now();
      while (keys.has(String(id))) id++;
      m.id = id;
    }
    if (m.tegenstander && m.tegenstander.trim()) m.titel = buildTitel(m.tegenstander.trim(), m.thuisUit);
    if (m.v === undefined) m.v = 2;
    m.updatedAt = now();
    const key0 = keyOf(m);
    const isNew = !S.raw.some(r => keyOf(r) === key0) && !S.meta.pending[key0];
    const before = S.raw.find(r => keyOf(r) === key0) || S.meta.pending[key0] || null;
    // Wie: trainer van dit toestel. Zonder naam updatedBy expliciet leegmaken (null), anders blijft via de
    // merge de naam van de vorige trainer staan terwijl updatedAt nieuwer is.
    const me = getMe();
    m.updatedBy = me || null;
    if (isNew) {
      if (!m.createdBy && me) m.createdBy = me;
      if (m.createdAt === undefined) m.createdAt = m.updatedAt;
    }
    const clean = clone(m);   // haalt undefined weg (Firebase weigert undefined)
    const key = keyOf(clean);
    const idx = S.raw.findIndex(r => keyOf(r) === key);
    if (idx >= 0) S.raw[idx] = Object.assign({}, isObj(S.raw[idx]) ? S.raw[idx] : {}, clean);
    else S.raw.push(clean);
    S.meta.ops[key] = 'put';
    S.meta.pending[key] = clone(idx >= 0 ? S.raw[idx] : clean);
    delete S.meta.quarantine[key];
    bumpRev(key);
    persistMatches();
    persistMeta();
    const result = normalizeMatch(idx >= 0 ? S.raw[idx] : clean);
    try {
      const after = idx >= 0 ? S.raw[idx] : clean;
      const items = S.logRestore === key ? [{ kind: 'terug', mid: result.id, what: `Wedstrijd tegen ${logMatchName(result)} teruggezet uit de prullenbak` }]
        : describeMatchChange(before ? clone(before) : null, after);
      addLog(items, { prev: before ? clone(before) : null, next: clone(after) });
    } catch (e) { /* logboek mag opslaan nooit tegenhouden */ }
    if (!canFlush()) { settleStatus(); return Promise.resolve(result); }
    return withTimeout(flush(), flushTimeoutMs()).then(() => result);
  }

  function deleteMatch(id) {
    const key = keyOf({ id });
    if (key === null) return Promise.resolve();
    const removed = S.raw.filter(r => keyOf(r) === key);
    if (!removed.length && S.meta.pending[key]) removed.push(S.meta.pending[key]);
    addToTrash(removed, 'deleted');
    try { if (removed.length) addLog(describeMatchChange(removed[0], null)); } catch (e) { /* */ }
    S.raw = S.raw.filter(r => keyOf(r) !== key);
    delete S.meta.pending[key];
    delete S.meta.quarantine[key];
    S.meta.ops[key] = 'del';
    bumpRev(key);
    persistMatches();
    persistMeta();
    if (!canFlush()) { settleStatus(); return Promise.resolve(); }
    return withTimeout(flush(), flushTimeoutMs()).then(() => undefined);
  }

  // Lokale prullenbak, nieuwste eerst.
  function getTrash() { return clone(readTrash()).reverse(); }

  function restoreFromTrash(id) {
    const key = keyOf({ id });
    const trash = readTrash();
    let entry = null;
    for (let i = trash.length - 1; i >= 0; i--) if (keyOf(trash[i].match) === key) { entry = trash[i]; break; }
    if (!entry) return Promise.reject(new Error('Wedstrijd niet gevonden in de prullenbak'));
    const k = keyOf(entry.match);
    delete S.meta.ops[k];                     // een openstaande 'del' mag het terugzetten niet tegenhouden
    S.logRestore = k;
    const p = saveMatch(entry.match);
    S.logRestore = null;
    return p.then(m => {
      writeJSON(LS_TRASH, readTrash().filter(e => keyOf(e.match) !== k));
      return m;
    });
  }

  function getSquad() {
    return clone(S.squad || normalizeSquad(cfg().DEFAULT_SQUAD));
  }

  function saveSquad(squad) {
    const prevSquad = S.squad || normalizeSquad(cfg().DEFAULT_SQUAD);
    try { addLog(describeSquadChange(prevSquad, squad)); } catch (e) { /* logboek mag opslaan nooit tegenhouden */ }
    S.squad = normalizeSquad(Object.assign({}, clone(squad) || {}, { updatedAt: now() }));
    writeJSON(cfg().LS_SQUAD || 'jo10_squad_v2', S.squad);
    if (!S.squadDenied) { S.meta.squadDirty = true; persistMeta(); }
    pushSquad();
    return Promise.resolve();
  }

  function activePlayers() {
    return getSquad().players.filter(p => p.active !== false).map(p => p.name);
  }

  // ── trainer op dit toestel ────────────────────────────────────────────────
  function lsMe() { return cfg().LS_ME || 'jo10_me_v2'; }
  function getMe() {
    let v = null;
    try { v = envLS().getItem(lsMe()); } catch (e) { v = null; }
    const name = v ? sanitizeName(v) : '';
    return name && !validName(name) ? name : '';
  }
  // → NL-foutmelding of null. Lege naam = vergeten.
  function setMe(name) {
    const raw = name === undefined || name === null ? '' : String(name).replace(/\s+/g, ' ').trim();
    if (!raw) { try { envLS().removeItem(lsMe()); } catch (e) { /* ignore */ } return null; }
    const err = validName(raw);
    if (err) return err;
    const s = sanitizeName(raw);
    try { envLS().setItem(lsMe(), s); } catch (e) { /* privémodus */ }
    return null;
  }
  // Trainer aan de selectie toevoegen (bv. via "Wie ben jij?" op een nieuw toestel). Is de selectie nog niet van
  // de server gelezen, dan alleen lokaal tonen en pas samenvoegen + versturen als die binnen is.
  function addTrainer(t) {
    const rawErr = validName(isObj(t) ? t.name : t);
    if (rawErr) return Promise.reject(new Error(rawErr));
    const tr = normalizeTrainer(t);
    if (!tr) return Promise.reject(new Error('Ongeldige naam'));
    const cur = getSquad();
    if (normalizeTrainers(cur.trainers).some(x => sameName(x.name, tr.name))) return Promise.resolve(cur);
    const merged = mergeTrainers(cur, [tr]);
    if (S.gotRemoteSquad || S.squadDenied) return saveSquad(merged).then(getSquad);
    S.meta.pendingTrainers = normalizeTrainers((S.meta.pendingTrainers || []).concat([tr]));
    persistMeta();
    try { addLog([{ kind: 'trainer', what: `Trainer toegevoegd: ${tr.name} (${tr.role === 'hoofdtrainer' ? 'hoofdtrainer' : 'trainer'})` }]); } catch (e) { /* */ }
    S.squad = normalizeSquad(merged);
    writeJSON(cfg().LS_SQUAD || 'jo10_squad_v2', S.squad);
    return Promise.resolve(getSquad());
  }


  // ── wijzigingslog (Firebase t/{sleutel}/log/{id}) ─────────────────────────
  // Elk toestel schrijft zijn eigen wijzigingen: { t, by, kind, what, mid? }. Eerst lokaal in de wachtrij
  // (localStorage jo10_log_v1), dan per regel set() — idempotent, dus opnieuw versturen kan geen kwaad.
  // Snel na elkaar (zelfde soort, wedstrijd en trainer) = één regel die bijgewerkt wordt (zelfde id); bij de opstelling
  // vergeleken met de versie van vóór de eerste wijziging, zodat alle aanpassingen erin blijven staan.
  // Weigeren de regels het pad (nieuwe regels nog niet gepubliceerd), dan blijven de regels lokaal staan; de sync van
  // wedstrijden en selectie merkt daar niets van.
  const LOG_MAX = 300;
  const LOG_WINDOW = { opstelling: 15 * 60000, uitslag: 4 * 3600000, notitie: 15 * 60000, instelling: 5 * 60000 };
  function lsLogName() { return cfg().LS_LOG || 'jo10_log_v1'; }
  function readLog() {
    const L = readJSON(lsLogName(), null);
    return {
      pending: isObj(L && L.pending) ? L.pending : {},
      last: isObj(L && L.last) ? L.last : {},
      cache: toArray(L && L.cache).filter(isObj),
    };
  }
  function writeLog(L) { writeJSON(lsLogName(), L); }
  function logId(t) {
    const A = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let r = '';
    for (let i = 0; i < 5; i++) r += A[Math.floor(Math.random() * A.length)];
    return Math.max(0, Math.floor(t)).toString(36).padStart(9, '0') + r;
  }
  function normLogEntry(e, id) {
    if (!isObj(e)) return null;
    const t = toNum(e.t);
    const what = typeof e.what === 'string' ? e.what.slice(0, 300) : '';
    if (!t || !what) return null;
    const out = { id: String(id || e.id || ''), t, by: typeof e.by === 'string' ? e.by.slice(0, 40) : '', kind: String(e.kind || '').slice(0, 20), what };
    if (e.mid !== undefined && e.mid !== null && e.mid !== '') out.mid = toNum(e.mid) ?? String(e.mid).slice(0, 40);
    if (e.pending) out.pending = true;
    return out;
  }
  // items: [{ kind, what, mid? }]; base: vorige versie (voor het samenvoegen van opstellingswijzigingen)
  function addLog(items, ctx) {
    if (!items || !items.length) return;
    ctx = ctx || {};
    const L = readLog();
    const t = now(); const by = getMe();
    items.forEach(it => {
      const k = `${it.kind}|${it.mid != null ? it.mid : ''}`;
      const last = L.last[k];
      const win = LOG_WINDOW[it.kind] || 0;
      let entry = Object.assign({ t, by, kind: it.kind, what: it.what }, it.mid != null ? { mid: it.mid } : {});
      let id;
      if (last && win && last.by === by && t - last.t < win && (last.scope || '') === (S.key || '')) {
        id = last.id;
        if (it.kind === 'opstelling' && last.base && ctx.next) {
          const again = describeMatchChange(last.base, ctx.next).find(x => x.kind === 'opstelling');
          if (!again) { delete L.pending[id]; L.pending[id] = { del: true, scope: S.key || '' }; delete L.last[k]; return; }   // terug naar het origineel
          entry.what = again.what;
        }
        L.last[k] = Object.assign({}, last, { t });
      } else {
        id = logId(t);
        L.last[k] = { id, t, by, scope: S.key || '' };
        if (it.kind === 'opstelling' && ctx.prev) L.last[k].base = clone(ctx.prev);
      }
      L.pending[id] = Object.assign(entry, { scope: S.key || '' });
    });
    // "last" klein houden: alleen recente regels
    Object.keys(L.last).forEach(k => { if (t - (L.last[k].t || 0) > 5 * 3600000) delete L.last[k]; });
    writeLog(L);
    flushLog();
  }
  function logRef(id) {
    const C = cfg();
    const paths = typeof C.fbPaths === 'function' ? C.fbPaths(S.key) : {};
    if (!S.refs || !paths.log) return null;
    return S.refs.db.ref(id ? `${paths.log}/${id}` : paths.log);
  }
  function canFlushLog() {
    return !!(S.refs && S.connected && S.key && S.teamOk && !S.locked && !S.migrating && !S.logDenied);
  }
  function flushLog() {
    if (!canFlushLog() || S.logBusy) return Promise.resolve();
    const L = readLog();
    const ids = Object.keys(L.pending).filter(id => (L.pending[id].scope || '') === '' || L.pending[id].scope === S.key);
    if (!ids.length) return Promise.resolve();
    S.logBusy = true;
    const refs = S.refs;
    return Promise.all(ids.map(id => {
      const e = L.pending[id];
      const sent = JSON.stringify(e);
      const ref = logRef(id);
      let p;
      try {
        p = e.del ? ref.set(null) : ref.set({ t: e.t, by: e.by || '', kind: e.kind, what: e.what, ...(e.mid != null ? { mid: e.mid } : {}) });
      } catch (err) { p = Promise.reject(err); }
      return Promise.resolve(p).then(() => {
        const L2 = readLog();
        if (L2.pending[id] && JSON.stringify(L2.pending[id]) === sent) {
          delete L2.pending[id];
          if (!e.del) { L2.cache = L2.cache.filter(x => x.id !== id); L2.cache.push(normLogEntry(e, id)); L2.cache = L2.cache.slice(-LOG_MAX); }
          else L2.cache = L2.cache.filter(x => x.id !== id);
          writeLog(L2);
        }
      }, err => { if (isPermissionError(err)) S.logDenied = true; });
    })).then(() => {
      S.logBusy = false;
      if (refs === S.refs && !S.logDenied && Object.keys(readLog().pending).some(id => !ids.includes(id))) flushLog();
    });
  }
  // Laatste regels van het logboek, nieuwste eerst. → { entries, source: 'server'|'local', denied, keyless }
  function getLog(opts) {
    const limit = Math.max(1, Math.min(LOG_MAX, toNum(opts && opts.limit) || LOG_MAX));
    const local = () => {
      const L = readLog();
      const pend = Object.keys(L.pending).filter(id => !L.pending[id].del).map(id => normLogEntry(Object.assign({}, L.pending[id], { pending: true }), id));
      const dels = new Set(Object.keys(L.pending).filter(id => L.pending[id].del));
      const ids = new Set(pend.map(e => e && e.id));
      return L.cache.map(e => normLogEntry(e)).filter(e => e && !ids.has(e.id) && !dels.has(e.id)).concat(pend.filter(Boolean));
    };
    const done = (list, source) => ({
      entries: list.sort((a, b) => b.t - a.t || (a.id < b.id ? 1 : -1)).slice(0, limit),
      source, denied: !!S.logDenied, keyless: !S.key,
    });
    if (!canFlushLog()) return Promise.resolve(done(local(), 'local'));
    const ref = logRef();
    let q = ref;
    try { if (typeof ref.orderByKey === 'function') q = ref.orderByKey().limitToLast(limit); } catch (e) { q = ref; }
    const read = typeof q.once === 'function' ? q.once('value') : q.get();
    return timed(Promise.resolve(read), 8000, 'logboek').then(snap => {
      const val = snap && typeof snap.val === 'function' ? snap.val() : null;
      const list = isObj(val) ? Object.keys(val).map(id => normLogEntry(val[id], id)).filter(Boolean) : [];
      const L = readLog();
      L.cache = list.slice().sort((a, b) => a.t - b.t).slice(-LOG_MAX);
      writeLog(L);
      return done(local(), 'server');
    }, err => {
      if (isPermissionError(err) || (err && err.cause && isPermissionError(err.cause))) S.logDenied = true;
      return done(local(), 'local');
    });
  }

  function getDraft() { const d = readJSON(cfg().LS_DRAFT || 'jo10_draft_v2', null); return isObj(d) ? d : null; }
  function saveDraft(draft) { writeJSON(cfg().LS_DRAFT || 'jo10_draft_v2', draft); }
  function clearDraft() { try { envLS().removeItem(cfg().LS_DRAFT || 'jo10_draft_v2'); } catch (e) { /* ignore */ } }

  function getStatus() { return S.status; }
  function onStatus(cb) {
    if (typeof cb !== 'function') return () => {};
    S.statusCbs.push(cb);
    try { cb(S.status); } catch (e) { /* ignore */ }
    return () => { S.statusCbs = S.statusCbs.filter(x => x !== cb); };
  }

  // ── test hooks ────────────────────────────────────────────────────────────
  function _setEnv(e) { envOverride = Object.assign({}, envOverride, e || {}); }
  function _reset() { teardown(); envOverride = {}; S = freshState(); memStorage.clear(); }

  const Store = JO10.Store = {
    init, getMatches, saveMatch, deleteMatch, getSquad, saveSquad, activePlayers,
    getDraft, saveDraft, clearDraft, getStatus, onStatus, normalizeMatch, normalizeSquad,
    getTrash, restoreFromTrash, validName,
    getMe, setMe, addTrainer, normalizeTrainers, mergeTrainers, lineupSig, diffByOthers,
    // beveiliging
    getKey, needsKey, lockReason, useKey, parseKey, newTeamKey, canEnableSecurity, enableSecurity, checkTeamData,
    // wijzigingslog
    getLog, describeMatchChange, describeSquadChange,
    // intern / tests
    _setEnv, _reset, _applyOps: applyOps, _flush: flush, _state: () => S, _flushLog: flushLog, _findBadKey: findBadKey, _fbNorm: fbNorm, LS_META, LS_TRASH,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Store;
})(typeof window !== 'undefined' ? window : globalThis);
