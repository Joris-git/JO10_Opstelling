# Wisselwijs (JO10 Opstelling) — architectuur & contract

Webapp (statische site, geen build-stap) waarmee de trainer van een JO10-team per wedstrijd een eerlijk
wisselschema maakt, live de wedstrijd begeleidt en het seizoen bijhoudt. Taal van de UI: **Nederlands**.
Primair gebruik: **telefoon langs de lijn** (iPhone Safari), soms desktop.

- Naam in de app: **Wisselwijs** (`Config.APP_NAME`). Icoon: `icons/icon.svg` (bron) + PNG's (180 apple-touch, 192, 512,
  512 maskable, 32 favicon) en `manifest.webmanifest` (naam, kleuren, iconen voor "Zet op beginscherm").
- `index.html` — app (v2). Laadt klassieke `<script>`-bestanden (geen ES-modules, zodat ook `file://` werkt).
- `v1.html` — de oude app, ongewijzigd bewaard als terugvaloptie. Niet aanpassen.
- Geen frameworks. Externe libs alleen via CDN met vaste versie: SheetJS `xlsx@0.18.5` (cdnjs),
  Firebase compat `10.12.2` (jsdelivr). De app moet blijven werken als Firebase/CDN niet laadt (offline).

## Bestanden en eigenaarschap

| Bestand | Inhoud | Globale naam |
|---|---|---|
| `js/config.js` | Constanten (posities, formaties + `formationFor`/`matchFormation`, Firebase-config, localStorage-sleutels) | `JO10.Config` |
| `js/scheduler.js` | Pure logica: schema genereren, evalueren, keepers voorstellen, statistiek. Geen DOM. | `JO10.Scheduler` |
| `js/store.js` | Opslag: localStorage-cache + Firebase realtime sync, selectie, concept | `JO10.Store` |
| `js/io.js` | PNG-export, Excel import/export, WhatsApp-tekst | `JO10.IO` |
| `js/live.js` + `css/live.css` | Live-wedstrijdmodus (klok, wissels, score) | `JO10.Live` |
| `js/fixtures.js` | Speelkalender: iCal (.ics) ontleden, thuis/uit bepalen, koppelen aan wedstrijden | `JO10.Fixtures` |
| `data/kalender.ics` | Officiële iCal van de clubsite (wedstrijden + trainingen), dagelijks (20:00) bijgewerkt door `.github/workflows/kalender.yml` | |
| `js/tour.js` + `css/tour.css` | Rondleiding door de app (7 veegbare kaartjes) + pure beslislogica wanneer tonen | `JO10.Tour` |
| `js/app.js` + `css/app.css` | UI-shell, schermen, state, rendering | `JO10.App` |
| `test/*.test.js` | `node --test test/*.test.js` — unit tests voor scheduler/store/io-logica | |

Elk JS-bestand is een IIFE: `(function(root){ const JO10 = root.JO10 = root.JO10 || {}; ... })(typeof window!=='undefined'?window:globalThis);`
en exporteert via `module.exports` als `module` bestaat (voor Node-tests). Laadvolgorde in `index.html`:
config → scheduler → store → io → fixtures → live → tour → app.

## Datamodel (compatibel met v1 — NIET breken)

Firebase-pad `jo10_matches` en localStorage `jo10_matches_v1` bevatten een **array** van wedstrijden.
v1.html leest/schrijft dezelfde array, dus bestaande velden behouden hun betekenis; nieuwe velden zijn optioneel.

```js
Match = {
  id: number,                 // Date.now() bij aanmaken; uniek
  titel: string,              // "JO10 vs FC Stein (🏠 Thuis)"  (v1-formaat, blijven vullen)
  datum: 'YYYY-MM-DD',
  tegenstander: string,
  thuisUit: 'thuis' | 'uit',
  score: { home: number, away: number } | null,   // home = ONS team (JO10), ook bij uitwedstrijd
  periodes: [ { posities: { [naam]: 'K'|'V'|'M'|'S' }, wissels: [naam] } ],  // wissels staan NIET in posities
  // ── nieuw in v2, optioneel ──
  v: 2,
  aanwezig: [naam],
  keepers: [naam],            // keeper per periode (lengte = aantal periodes)
  goals: [ { team: 'home'|'away', minute: number|null, by: naam|null } ],
  notitie: string,
  updatedAt: number,
  formatie: '2-1-2' | '2-2-1',              // formatie van deze wedstrijd ('V-M-S'); ontbreekt → afleiden uit posities
  format: { formation: { K, V, M, S } },     // zelfde formatie als object (voor de Sporting-app)
  createdBy: string,          // trainer die de wedstrijd aanmaakte (alleen bij aanmaken gezet; oude records: ontbreekt)
  createdAt: number,          // tijdstip van aanmaken
  updatedBy: string,          // trainer die laatst opsloeg (Store.saveMatch zet dit; zonder naam → veld weg)
}
```
`createdBy`/`updatedBy` zet `Store.saveMatch` zelf uit `Store.getMe()`. v1.html werkt `updatedAt`/`updatedBy` niet bij: een
naam telt daarom alleen als `updatedAt` echt nieuwer is (`Store.diffByOthers`).

Oude records kunnen `subs` i.p.v. `wissels` hebben en `score` kan `undefined` zijn — altijd defensief lezen
(`Store.normalizeMatch` doet dit).

Firebase-pad `jo10_squad` (nieuw) en localStorage `jo10_squad_v2`:
```js
Squad = {
  players: [ { name: string, active: boolean, avoid: ['K'|'V'|'M'|'S'], aliases: [string] } ],
  settings: { periods: number /*4*/, minutes: number /*50*/ },
  trainers: [ { name: string, role: 'hoofdtrainer' | 'trainer' } ],   // optioneel; namen als spelersnamen (geen . # $ / [ ], ≤ 40)
  updatedAt: number,
}
```
`avoid` = posities die deze speler liever niet speelt (bv. Bastiaan: `['S']`; `'K'` = niet als keeper voorstellen).
Als `jo10_squad` niet bestaat of niet leesbaar/schrijfbaar is (database-rules!) → `Config.DEFAULT_SQUAD`/lokale kopie gebruiken.
Trainer van dít toestel ("Wie ben jij?"): localStorage `jo10_me_v2` (`Config.LS_ME`), via `Store.getMe()/setMe()`.
`Store.addTrainer()` voegt een trainer toe; is `jo10_squad` nog niet van de server gelezen, dan wordt hij pas samengevoegd
en verstuurd als die binnen is (meta `pendingTrainers`), zodat een nieuw toestel nooit de echte selectie overschrijft.

Draft (alleen lokaal, `jo10_draft_v2`): de wedstrijd die je nu aan het voorbereiden bent, zodat niets verloren
gaat bij herladen: `{ datum, tegenstander, thuisUit, aanwezig, keepers, periodes, locks, seed, savedId, formatie,
baseUpdatedAt, baseSig }`. `baseUpdatedAt`/`baseSig` (= `Store.lineupSig`) = versie van de opgeslagen wedstrijd waarop het
concept gebaseerd is (conflictcontrole, zie "Twee trainers").
Laatst gekozen formatie (standaard voor een nieuwe wedstrijd): localStorage `jo10_formatie_v2`.

## API-contracten

### `JO10.Scheduler` (pure functies, deterministisch bij gelijke `seed`)
```js
generate({
  players: [naam],            // aanwezige spelers
  keepers: [naam],            // keeper per periode, lengte = periods
  periods: 4,
  history: [Match],           // eerdere wedstrijden (seizoensbalans)
  squad: Squad,               // voor avoid-voorkeuren
  seed: number,               // andere seed = ander (bijna-optimaal) schema → "Shuffle"
  locks: [ { period: i, player: naam, code: 'K'|'V'|'M'|'S'|'W' } ],  // vastgezette posities die behouden blijven
  formation: { K:1, V, M, S },  // basisformatie van deze wedstrijd; weglaten = 1-2-1-2 (exact dezelfde schema's als vroeger)
}) → { periodes: [{posities, wissels}], cost: number, warnings: [string], fairness: {...} }

evaluate(periodes, { players, keepers, history, squad, formation }) → {
  warnings: [string],         // Nederlandstalig, bv. "Noud staat twee periodes achter elkaar wissel (P2 en P3)"
  perPlayer: { [naam]: { field: n, sub: n, K: n, V: n, M: n, S: n } },
  score: 0..100,              // eerlijkheidsscore voor deze wedstrijd
}

suggestKeepers({ players, history, squad, periods }) → [naam]   // keeper per periode: wie het minst gekeept heeft, per helft
stats(history, names) → { [naam]: { matches, periods, K, V, M, S, W, fieldPct } }
formationFor(n, base) → zie Config
```

### `JO10.Store`
```js
init({ onChange }) → Promise<void>  // laadt cache, start Firebase-sync; onChange({matches, squad}) bij remote wijziging
getMatches() → [Match]  (genormaliseerd, gesorteerd op datum oplopend)
saveMatch(match) → Promise<Match>   // insert of update op id; zet updatedAt; merge-veilig (transaction)
deleteMatch(id) → Promise<void>
getSquad() → Squad ; saveSquad(squad) → Promise<void>
activePlayers() → [naam]
getDraft() / saveDraft(draft) / clearDraft()
getStatus() → 'offline'|'syncing'|'synced'|'error' ; onStatus(cb)
normalizeMatch(raw) → Match
getTrash() → [{ match, removedAt, reason }]   // lokaal vangnet: wedstrijden die door sync/verwijderen verdwenen
restoreFromTrash(id) → Promise<Match>        // zet terug (als nieuwe put)
getMe() → naam|'' ; setMe(naam) → NL-foutmelding|null      // trainer van dit toestel (jo10_me_v2)
addTrainer({ name, role }) → Promise<Squad>                // zie Squad.trainers
lineupSig(match) → string                                  // opstelling zonder uitslag/doelpunten/tijdstempels
diffByOthers(prevMatches, nextMatches, me) → [{ kind: 'new'|'lineup'|'score'|'other'|'deleted', id, by, match }]
```
Spelersnamen mogen geen `. # $ / [ ]` bevatten (Firebase-sleutels); Store/UI valideren dit.
Een wedstrijd zonder periodes wordt niet naar Firebase geschreven (v1 crasht op lege `periodes`).

### `JO10.IO`
```js
exportPNG(match, { settings }) → Promise<void>   // deelblad (navigator.share) op mobiel, anders download
exportExcel(matches, { settings }) → void         // zelfde kolommen als v1: Tijd|Keeper|Verd 1|Verd 2|Midden|Spits 1|Spits 2|Wissel 1|Wissel 2
importExcel(file, squad) → Promise<{ matches: [Match], warnings: [string] }>  // v1-formaat ("Wedstrijd…"-blokken)
whatsappText(match, { settings }) → string        // opstelling per periode als platte tekst met emoji
```

### `JO10.Live`
```js
mount(containerEl, { match, settings, onUpdate(patch), onExit() })  // rendert live-scherm in container
// onUpdate krijgt ALLEEN een patch { id, score, goals } — nooit de hele (mogelijk verouderde) wedstrijd.
// App merget die patch in de actuele versie uit Store.getMatches() en slaat dan op (anders overschrijft live-modus
// wijzigingen die intussen op een ander toestel zijn gedaan).
unmount()
```
Live-state (klok, huidige periode, start-tijdstempel) staat in localStorage `jo10_live_v2`, zodat herladen of
scherm vergrendelen de klok niet reset (rekenen met `Date.now()`, niet met tellers).

### `JO10.App`
Owner van de DOM-shell en navigatie. Schermen (tabbalk, 5 tabs): `start` (🏠 Start), `wedstrijd` (voorbereiden), `live`,
`seizoen`, `team`. `App.go(screen, params)`; `App.toast(msg, type)`.
- **Start** (standaard eerste scherm): kaart "Volgende wedstrijd" (eerstvolgende kalenderwedstrijd; status: opstelling klaar ·
  door X → Bekijk schema / Start live, concept in bewerking → Verder, of Maak opstelling), "Daarna" (2–3 wedstrijden +
  volgende training), laatste 5 gespeelde wedstrijden, trainers ("Samen coachen").
- Opstarten: nieuwe sessie (sessionStorage `jo10_session_v2` leeg) → Start, of Live als daar een wedstrijd loopt; herladen in
  dezelfde sessie → laatste scherm (`jo10_ui_v2`).

### Oude wedstrijd niet per ongeluk voortzetten
Bovenaan het Wedstrijd-scherm staat een contextbalk (`#w-context`): welke wedstrijd je voorbereidt, datum, status
(opgeslagen / concept / gewijzigd). Opent de trainer het Wedstrijd-scherm terwijl het concept een datum in het verleden heeft,
dan wordt het vervangen door de **volgende kalenderwedstrijd** (bestaande opstelling daarvoor wordt geladen, anders een nieuw
concept met tegenstander/datum/thuis-uit) met toast "PVC (za 31 okt) gesloten · klaar voor Maarssen" en knop **Terug**.
Niet-opgeslagen oud concept → banner met "Eerst opslaan" / "Volgende wedstrijd" (nooit stil weggooien). Bewust geopend via
Seizoen → "Bewerk opstelling" = vastgepind (`draft.pinnedUntil`, 6 uur) met gele balk "Je bewerkt een gespeelde wedstrijd" +
**Sluiten**. "＋ Nieuw" start bij de volgende kalenderwedstrijd.

### Twee trainers (samen coachen)
Geen accounts: iedereen met de app-link deelt dezelfde gegevens. Per toestel vraagt de app één keer "Wie ben jij?" (kies een
bestaande trainer of typ een naam; Team → Trainers om te wijzigen). Team → Trainers: lijst, rol, toevoegen/verwijderen en
"📲 Tweede trainer uitnodigen" (app-URL delen via deelmenu, WhatsApp of kopiëren).
- Toeschrijving "door Mark · 10:32" in wedstrijdrijen, detail, Start en editor.
- Remote wijziging (Store `onChange`) → `Store.diffByOthers` → toast ("Mark heeft de opstelling tegen PVC aangepast").
- Editor met een opgeslagen wedstrijd: zonder eigen wijzigingen volgt het concept de nieuwste versie; met eigen wijzigingen
  (`draft.dirty`) en een andere opstelling op de server → banner "Mark heeft deze opstelling intussen gewijzigd" met
  "Laad versie van Mark" / "Mijn versie houden". Opslaan terwijl de opstelling elders gewijzigd is → bevestigen.
- Nieuwe wedstrijd opslaan terwijl er al één is met dezelfde datum en tegenstander → bevestigen (geen dubbele).

### Rondleiding (`JO10.Tour`)
Schermvullende, veegbare kaartjes (scroll-snap, Volgende/Terug, stipjes, "Overslaan", laatste kaart "Aan de slag" +
"Tweede trainer uitnodigen"); `role="dialog"`, focus-trap, Escape = overslaan, pijltjestoetsen, rest van de pagina `inert`,
respecteert `prefers-reduced-motion`. Illustraties zijn HTML/CSS in de stijl van de app (chips, mini-veld, wisselbord, klok),
met echte spelersnamen/volgende wedstrijd als die er zijn (altijd ge-escaped).
```js
decide({ seen, hasMatches, hasMe, usedBefore, liveRunning }) → 'tour'|'hint'|'none'   // puur, getest
readLocal(storage, cfg) → { seen, hasMatches, hasMe, usedBefore }   // lezen vóór Store.init
markSeen() / isSeen() ; open({ name, players, next, team, onClose(reason), onInvite }) ; close() ; isOpen()
```
- Vlag: localStorage `jo10_rondleiding_v1` (`Config.LS_TOUR`), gezet bij openen of bij wegklikken van de hint.
- Nieuw toestel → rondleiding automatisch, **daarna** pas "Wie ben jij?" (dan is de trainerslijst intussen gesynct).
  Nooit automatisch als er een live-wedstrijd loopt.
- Bestaande gebruiker (wedstrijden in de lokale cache, naam gezet of v2 eerder geopend) → geen automatische rondleiding,
  wel eenmalig wegklikbaar kaartje "Nieuw: rondleiding door de app" op Start.
- Opnieuw bekijken: Team → ❓ Hulp → "❓ Rondleiding", of de link onderaan Start (`App.tour()`).

### Speelkalender
Bron: `Config.CALENDAR_URL`, de VoetbalAssist-iCal van team O10-3 op de clubsite. Die bevat wedstrijden
(`CATEGORIES:Wedstrijdprogramma…`, titel "PVC O10-3 tegen Sporting 70 O10-3JM") én trainingen (`CATEGORIES:Training`).
Browsers mogen hem niet direct ophalen (CORS), daarom downloadt `.github/workflows/kalender.yml` hem elke dag om 20:00
naar `data/kalender.ics` (zelfde origin als de app). De app leest eerst dat bestand, dan (reserve) de URL, en cachet in
localStorage `jo10_calendar_v2`. Handmatig een `.ics` importeren kan ook (Team → Speelkalender).
Fixture: `{ id, datum, tijd, tegenstander, thuisUit, locatie, soort, verzamel, uid, score }`. Ons team wordt herkend aan
"Sporting 70"/"Sporting '70"; de andere ploeg is de tegenstander (thuis = wij eerst genoemd).

### Trainingen
Alleen de woensdagtraining volgt de trainingsstof van de club (`Config.TRAINING`): eerste woensdag van het seizoen
(`seasonStart`) = week 1, elke volgende woensdag +1, woensdagen in schoolvakanties (regio Midden, `holidays`) tellen niet
mee. `Fixtures.trainingWeeks()` rekent dit uit; tijden/veld komen uit de trainingen in `data/kalender.ics`. Inhoud per week
kan in `data/trainingen.json` (`{ "weken": { "7": { "titel", "thema", "link" } } }`); zonder dat bestand linkt de app naar
de trainingenpagina van de club. Elk seizoen `seasonStart` en `holidays` bijwerken.

## Regels voor het wisselschema (domein)
- 6 tegen 6. **Formatie per wedstrijd** (`Config.FORMATIONS`, keuze in het Wedstrijd-scherm bij de keepers):
  `2-1-2` = keeper, 2 verdedigers, 1 middenvelder, 2 spitsen (standaard, `Config.DEFAULT_FORMATION`) of
  `2-2-1` = keeper, 2 verdedigers, 2 middenvelders, 1 spits. Generiek: formatie = `{ K:1, V, M, S }`; meer formaties =
  regel toevoegen aan `FORMATIONS`. Formatie wijzigen na genereren maakt het schema verouderd ("Werk bij").
  Minder spelers: `Config.formationFor(n, base)` haalt een speler weg uit de grootste linie (aanval eerst bij gelijkstand).
  Weergave (veld, live, PNG, WhatsApp) volgt de aantallen in de opstelling; Excel krijgt kolommen uit de formatie
  (1-2-1-2 = exact de v1-kopregel, 2-2-1 = `…|Midden 1|Midden 2|Spits|…`); import leest beide.
  v1.html kent alleen 2-1-2: een 2-2-1-wedstrijd crasht daar niet, maar v1 toont/exporteert maar één middenvelder.
- 4 periodes van 12,5 min (instelbaar).
- Aantal wissels per periode = aanwezig − 6 (0 t/m 4).
- **Hard:** formatie exact gevuld; keeper van periode p staat op K; niemand twee periodes achter elkaar wissel;
  een keeper is niet wissel in de periodes dat hij keept; vastgezette locks worden gerespecteerd.
- **Zacht (kosten):** speeltijd zo gelijk mogelijk binnen de wedstrijd, en over het seizoen (wie vaak wissel was,
  is nu minder vaak wissel); niet meer dan ~helft van de periodes (`max(2, ceil(P/2))`, bij 2–4 periodes 2) dezelfde veldpositie
  per wedstrijd; seizoensbalans V:M:S volgens de formatie van de wedstrijd (2-1-2 → 2:1:2, 2-2-1 → 2:2:1);
  `avoid`-posities vermijden (zwaar); wie `avoid`-linies heeft, verdeelt zijn seizoenstijd **gelijk over de overige linies**
  (Bastiaan, geen spits → V:M = 50:50, niet de formatieverhouding 2:1) en wisselt per wedstrijd tussen die linies
  (`W.VARIETY_AVOID`); spelers zonder `avoid` krijgen exact dezelfde schema's als voorheen (golden test); wie vorige wedstrijd in P1 wissel was, begint nu niet als wissel;
  liefst niet elke periode van positie wisselen (rust/continuïteit).

## Ontwikkelen & testen
- `node --test test/*.test.js` — unit tests (Node 22, geen npm-dependencies nodig).
- UI testen: `python3 -m http.server` in de repo-root en Playwright/Chromium (`/opt/pw-browsers`). Firebase is in de
  ontwikkelcontainer niet bereikbaar; de app moet dan netjes lokaal blijven werken (status "offline").
- Mobiel eerst: 375px breed, touch-targets ≥ 44px, geen horizontale scroll. Licht én donker thema.

## Bekende beperkingen
- Firebase bewaart geen lege arrays: bij precies 6 spelers komt `wissels: []` terug als ontbrekend veld. v2 leest dat
  defensief; v1.html crasht daarop (bestond al in v1 bij eigen 6-spelerswedstrijden). v1 is alleen nog terugvaloptie.
- Echte Firebase-sync en de CDN's zijn in de ontwikkelcontainer niet bereikbaar; die paden zijn met fakes getest.
