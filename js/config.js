// JO10 Opstelling — gedeelde constanten. Geen DOM, werkt in browser én Node.
(function (root) {
  const JO10 = root.JO10 = root.JO10 || {};

  JO10.Config = {
    APP_NAME: 'Wisselwijs',
    TEAM_NAME: 'JO10',

    // Standaard selectie (wordt gebruikt tot er een eigen selectie in de Store staat)
    DEFAULT_SQUAD: {
      players: [
        { name: 'Niels',     active: true, avoid: [], aliases: [] },
        { name: 'Benno', active: true, avoid: ['S'], aliases: ['ben'] },
        { name: 'Jelle',    active: true, avoid: [], aliases: ['jel'] },
        { name: 'Gilles',   active: true, avoid: [], aliases: [] },
        { name: 'Boris',     active: true, avoid: [], aliases: [] },
        { name: 'Cor',     active: true, avoid: [], aliases: [] },
        { name: 'Ivo',     active: true, avoid: [], aliases: [] },
        { name: 'Arno',     active: true, avoid: [], aliases: [] },
      ],
      settings: { periods: 4, minutes: 50 },
    },

    // Positiecodes. Volgorde = volgorde van achter naar voren.
    POSITIONS: {
      K: { code: 'K', label: 'Keeper',       short: 'K', icon: '🧤', color: '#f59e0b' },
      V: { code: 'V', label: 'Verdediger',   short: 'V', icon: '🛡️', color: '#3b82f6' },
      M: { code: 'M', label: 'Middenvelder', short: 'M', icon: '⚙️', color: '#10b981' },
      S: { code: 'S', label: 'Spits',        short: 'S', icon: '⚡', color: '#ef4444' },
      W: { code: 'W', label: 'Wissel',       short: 'W', icon: '🪑', color: '#94a3b8' },
    },
    FIELD_CODES: ['V', 'M', 'S'],

    // 6 tegen 6. Formatie kies je per wedstrijd; standaard 1-2-1-2 (keeper, 2 verdedigers, 1 middenvelder, 2 spitsen).
    FORMATION: { K: 1, V: 2, M: 1, S: 2 },
    FORMATIONS: [
      { id: '2-1-2', label: 'K · 2-1-2', formation: { K: 1, V: 2, M: 1, S: 2 } },
      { id: '2-2-1', label: 'K · 2-2-1', formation: { K: 1, V: 2, M: 2, S: 1 } },
    ],
    DEFAULT_FORMATION: '2-1-2',
    // id ('V-M-S', bv. '2-2-1') → { K, V, M, S }. Bekende ids uit FORMATIONS, andere 'V-M-S' worden ontleed;
    // onbekend/leeg → standaard.
    formationById(id) {
      const hit = this.FORMATIONS.find(x => x.id === id);
      if (hit) return Object.assign({}, hit.formation);
      const m = /^\s*(\d{1,2})-(\d{1,2})-(\d{1,2})\s*$/.exec(String(id == null ? '' : id));
      if (m && +m[1] + +m[2] + +m[3] > 0) return { K: 1, V: +m[1], M: +m[2], S: +m[3] };
      return Object.assign({}, this.FORMATIONS.find(x => x.id === this.DEFAULT_FORMATION).formation);
    },
    // { K, V, M, S } → id ('V-M-S')
    formationId(f) {
      if (!f || typeof f !== 'object') return this.DEFAULT_FORMATION;
      return `${f.V | 0}-${f.M | 0}-${f.S | 0}`;
    },
    // Formatie waarmee een (opgeslagen) wedstrijd gespeeld is: match.formatie ('2-2-1') → match.format.formation →
    // afgeleid uit de opstelling (grootste aantal per linie). Oude records zonder veld die binnen 1-2-1-2 passen
    // (ook bij 4–5 spelers) → standaard 1-2-1-2.
    matchFormation(m) {
      if (m && typeof m.formatie === 'string' && m.formatie.trim()) return this.formationById(m.formatie.trim());
      const ff = m && m.format && typeof m.format === 'object' ? m.format.formation : null;
      if (ff && typeof ff === 'object') {
        const f = { K: 1, V: Math.max(0, ff.V | 0), M: Math.max(0, ff.M | 0), S: Math.max(0, ff.S | 0) };
        if (f.V + f.M + f.S > 0) return f;
      }
      const def = this.formationById(this.DEFAULT_FORMATION);
      const cnt = { K: 1, V: 0, M: 0, S: 0 };
      const per = m && m.periodes;
      (Array.isArray(per) ? per : per && typeof per === 'object' ? Object.values(per) : []).forEach(p => {
        const c = { V: 0, M: 0, S: 0 };
        Object.values((p && p.posities) || {}).forEach(code => { if (code in c) c[code]++; });
        ['V', 'M', 'S'].forEach(k => { cnt[k] = Math.max(cnt[k], c[k]); });
      });
      return ['V', 'M', 'S'].every(k => cnt[k] <= def[k]) ? def : cnt;
    },
    // Formatie bij n aanwezige spelers, uitgaande van de basisformatie (standaard 1-2-1-2).
    // Te weinig spelers: haal één voor één een speler weg uit de grootste linie (aanval eerst bij gelijkstand,
    // dan middenveld, dan verdediging). Keeper blijft altijd. 2-1-2 bij 5 → 2-1-1, bij 4 → 1-1-1.
    formationFor(n, base) {
      const f = Object.assign({ K: 1, V: 2, M: 1, S: 2 }, base || {});
      const total = () => f.K + f.V + f.M + f.S;
      while (total() > Math.max(1, n)) {
        const order = ['S', 'M', 'V'].filter(c => f[c] > 0).sort((a, b) => f[b] - f[a]);
        if (!order.length) break;
        f[order[0]]--;
      }
      return f;
    },
    MIN_PLAYERS: 4,

    // Tijdsindeling per periode, bv. ['0–12.5', '12.5–25', ...]
    periodTimes(periods, minutes) {
      const len = minutes / periods;
      const f = x => String(Math.round(x * 10) / 10).replace('.', ',');
      return Array.from({ length: periods }, (_, i) => `${f(i * len)}–${f((i + 1) * len)} min`);
    },

    FIREBASE: {
      apiKey: 'AIzaSyA4TvAEc7lfSgEHy7i4YexkyHfSrBkoBeY',
      authDomain: 'opstellingjo10.firebaseapp.com',
      databaseURL: 'https://opstellingjo10-default-rtdb.europe-west1.firebasedatabase.app',
      projectId: 'opstellingjo10',
      storageBucket: 'opstellingjo10.firebasestorage.app',
      messagingSenderId: '774358533306',
      appId: '1:774358533306:web:2d5c5c82e1257ea9edae83',
    },
    // Firebase-paden.
    // Oud (open, vóór de beveiliging; ook v1.html): jo10_matches (ARRAY) en jo10_squad.
    // Nieuw (beveiligd met de geheime teamsleutel uit de teamlink): t/{sleutel}/matches (zelfde array) en
    // t/{sleutel}/squad. Zie database.rules*.json en BEVEILIGING.md.
    FB_MATCHES: 'jo10_matches',
    FB_SQUAD: 'jo10_squad',
    FB_TEAMS: 't',
    FB_MOVED: 'jo10_meta/moved',                   // true = de gegevens zijn verhuisd naar t/{sleutel} (marker op de oude plek)
    // Teamsleutel: 24 willekeurige tekens [A-Za-z0-9] (≈ 143 bits). De regels accepteren 20–64 tekens.
    KEY_LENGTH: 24,
    KEY_RE: /^[A-Za-z0-9]{20,64}$/,
    // Firebase-paden voor deze sleutel ('' = oude, open paden).
    fbPaths(key) {
      if (key && this.KEY_RE.test(key)) {
        const base = `${this.FB_TEAMS}/${key}`;
        return { base, matches: `${base}/matches`, squad: `${base}/squad`, log: `${base}/log` };
      }
      return { base: '', matches: this.FB_MATCHES, squad: this.FB_SQUAD, log: null };   // logboek alleen met sleutel
    },
    // Teamsleutel uit een geplakte tekst: volledige teamlink (…#k=<sleutel>), alleen de hash, of de kale sleutel.
    // → sleutel of null.
    parseTeamKey(text) {
      const s = String(text == null ? '' : text).trim();
      if (!s) return null;
      const m = /[#?&]k=([A-Za-z0-9]+)/.exec(s);
      const cand = m ? m[1] : s.replace(/\s+/g, '');
      return this.KEY_RE.test(cand) ? cand : null;
    },
    // Teamlink: <app-adres>#k=<sleutel>. De sleutel staat in de hash → gaat niet mee naar servers of Referer.
    teamLink(base, key) {
      return `${String(base || '').split('#')[0]}#k=${key}`;
    },

    // localStorage-sleutels. jo10_matches_v1 is gedeeld met v1.html.
    LS_MATCHES: 'jo10_matches_v1',
    LS_SQUAD: 'jo10_squad_v2',
    LS_DRAFT: 'jo10_draft_v2',
    LS_THEME: 'jo10_theme',
    LS_LIVE: 'jo10_live_v2',
    LS_CALENDAR: 'jo10_calendar_v2',
    LS_FORMATION: 'jo10_formatie_v2',             // laatst gekozen formatie (standaard voor een nieuwe wedstrijd)
    LS_ME: 'jo10_me_v2',                           // naam van de trainer op dit toestel ("Wie ben jij?")
    LS_TOUR: 'jo10_rondleiding_v1',                // rondleiding gezien / hint weggeklikt (tijdstempel) — zie js/tour.js
    LS_LOG: 'jo10_log_v1',                         // wijzigingslog: nog te versturen regels + laatst gelezen kopie (zie Store.getLog)
    LS_WELCOME: 'jo10_welkom_v1',                  // welkomstronde na het openen van de teamlink gehad (tijdstempel)
    LS_KEY: 'jo10_teamkey_v1',                     // geheime teamsleutel van dit toestel (uit de teamlink #k=…)

    // Trainers (in jo10_squad.trainers). Iedereen met de app-link ziet en bewerkt dezelfde gegevens;
    // de naam is alleen voor "door Mark · 10:32" en meldingen als een andere trainer iets wijzigt.
    TRAINER_ROLES: { hoofdtrainer: 'Trainer', trainer: 'Trainer' },   // rol 'hoofdtrainer' = beheer (wijzigingslog); in de app heet iedereen "Trainer"
    MAX_TRAINERS: 20,

    // Aanvoerder: rouleert per wedstrijd (Scheduler.captainPlan) en is verantwoordelijk voor de teamspirit.
    // when: 'voor' (vóór de aftrap), 'tijdens', 'na' (einde wedstrijd) — Live toont de taak op het juiste moment.
    CAPTAIN_TASKS: [
      { icon: '⚡', titel: 'Power moment', when: 'voor', tekst: 'Start de wedstrijd met een power yell in de kring: zo komt de energie erin.' },
      { icon: '📣', titel: 'Positief aanmoedigen', when: 'tijdens', tekst: 'Moedig je teamgenoten aan, ook als er iets misgaat.' },
      { icon: '🎉', titel: 'Vieren', when: 'tijdens', tekst: 'Vier doelpunten en mooie acties samen met het team.' },
      { icon: '🤝', titel: 'Handjes geven', when: 'na', tekst: 'Geef aan het eind het goede voorbeeld: handjes geven aan de tegenstander.' },
    ],

    // Speelkalender: officiële iCal van de clubsite. Een GitHub Action zet die dagelijks in CALENDAR_FILE
    // (zelfde site als de app → geen CORS). CALENDAR_URL is de bron (en reserve voor direct ophalen).
    CALENDAR_FILE: 'data/kalender.ics',            // wedstrijden + trainingen van team O10-3 (clubsite)
    CALENDAR_URL: 'https://sporting70.voetbalassist.nl/Modules/UitslagenEnStanden/Front/ICal.ashx?id=149',
    CALENDAR_TEAM: "Sporting '70 O10-3",

    // Trainingsstof van de club (JO10–JO12). Alleen de woensdagtraining volgt de reeks:
    // eerste woensdag van het seizoen = week 1; woensdagen in schoolvakanties (regio Midden) tellen niet mee.
    TRAINING: {
      weekday: 3,                 // woensdag
      seasonStart: '2026-09-02',  // eerste woensdag na de zomervakantie (regio Midden: t/m 30 aug 2026)
      materialUrl: 'https://sporting70.voetbalassist.nl/569/trainingen/',
      materialFile: 'data/trainingen.json',   // optioneel: { "weken": { "1": { "titel", "thema", "link" } } }
      holidays: [                 // schoolvakanties 2026-2027 regio Midden (rijksoverheid.nl)
        { naam: 'Herfstvakantie',    van: '2026-10-17', tot: '2026-10-25' },
        { naam: 'Kerstvakantie',     van: '2026-12-19', tot: '2027-01-03' },
        { naam: 'Voorjaarsvakantie', van: '2027-02-20', tot: '2027-02-28' },
        { naam: 'Meivakantie',       van: '2027-04-24', tot: '2027-05-02' },
        { naam: 'Zomervakantie',     van: '2027-07-17', tot: '2027-08-29' },
      ],
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = JO10.Config;
})(typeof window !== 'undefined' ? window : globalThis);
