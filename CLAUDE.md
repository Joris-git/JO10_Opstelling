# Wisselwijs (JO10 Opstelling) — architectuur & contract

Webapp (statische site, geen build-stap) waarmee de trainer van een JO10-team per wedstrijd een eerlijk
wisselschema maakt, live de wedstrijd begeleidt en het seizoen bijhoudt. Taal van de UI: **Nederlands**.
Primair gebruik: **telefoon langs de lijn** (iPhone Safari), soms desktop.

- Naam in de app: **Wisselwijs** (`Config.APP_NAME`). Icoon: `icons/icon.svg` (bron) + PNG's (180 apple-touch, 192, 512,
  512 maskable, 32 favicon) en `manifest.webmanifest` (naam, kleuren, iconen voor "Zet op beginscherm").
- `index.html` — app (v2). Laadt klassieke `<script>`-bestanden (geen ES-modules, zodat ook `file://` werkt).
- `v1.html` (de oude app) is verwijderd: hij werkte niet meer na de eindregels en bevatte echte spelersnamen.
  Het datamodel blijft v1-compatibel (array + `titel`), zodat oude records en Excel-imports blijven werken.
- Geen frameworks. Externe libs alleen via CDN met vaste versie: SheetJS `xlsx@0.18.5` (cdnjs),
  Firebase compat `10.12.2` (jsdelivr). De app moet blijven werken als Firebase/CDN niet laadt (offline).

- **Geen echte namen van kinderen in de code** (de repository is openbaar). Voorbeelden en tests gebruiken verzonnen namen
  (Arno, Benno, Boris, Cor, Gilles, Ivo, Jelle, Niels…); de echte selectie staat alleen in Firebase.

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
| `database.rules.stap1.json` / `database.rules.json` | Firebase-regels: overgang (oude paden nog open) / eind (oude paden dicht), incl. `t/$key/log`. Handmatig in de console plakken | |
| `BEVEILIGING.md` | Stappenplan (NL) voor de trainer: regels publiceren, beveiliging aanzetten, oude plek dicht, opruimen | |

Elk JS-bestand is een IIFE: `(function(root){ const JO10 = root.JO10 = root.JO10 || {}; ... })(typeof window!=='undefined'?window:globalThis);`
en exporteert via `module.exports` als `module` bestaat (voor Node-tests). Laadvolgorde in `index.html`:
config → scheduler → store → io → fixtures → live → tour → app.

## Beveiliging: geheime teamlink (geen accounts)

De Firebase-config staat in de openbare code, dus de database-regels zijn de enige bescherming.
- **Teamsleutel** = 24 willekeurige tekens `[A-Za-z0-9]` (`crypto.getRandomValues`, `Store.newTeamKey`), per toestel in
  localStorage `jo10_teamkey_v1` (`Config.LS_KEY`). **Teamlink** = `<app-adres>#k=<sleutel>` (`Config.teamLink`); de hash gaat
  niet mee naar servers/Referer. Bij het laden vangt `App` een `#k=` op (`Store.useKey`) en haalt hem meteen uit de adresbalk
  (`history.replaceState`); delen kan via de app (Team → 🔒 Beveiliging / Tweede trainer uitnodigen).
- **Paden** (`Config.fbPaths(key)`): met sleutel `t/{sleutel}/matches` (zelfde **array** als vroeger, zelfde merge/transactie-logica)
  en `t/{sleutel}/squad`; zonder sleutel de oude open paden `jo10_matches`/`jo10_squad`. Met sleutel raakt de Store de oude
  paden **nooit** aan. Marker `jo10_meta/moved = true` op de oude plek = de gegevens zijn verhuisd.
- **Zonder sleutel**: eerst `jo10_meta/moved` lezen (niet leesbaar = niet verhuisd), pas daarna schrijven. `moved` true of
  oude paden PERMISSION_DENIED → Store **op slot** (`getStatus() === 'locked'`, `needsKey()`, `lockReason()`
  'moved'|'denied'|'unknown'): geen sync, lokale cache + ops blijven bewaard. App toont dan schermvullend "Deze app is beveiligd"
  met plakveld (link of kale sleutel), rest van de pagina `inert`.
- **Met sleutel**: eerst `t/{sleutel}/squad` lezen; bestaat die niet → onbekend team → niets verwerken/schrijven (geen lege
  selectie zaaien onder een verkeerde sleutel). `useKey` zet dan de vorige toestand terug.
- **Sleutelwissel** (link geopend/geplakt op een toestel met oude cache): `meta.scope`/`meta.squadScope` ≠ sleutel →
  openstaande ops van vóór de wissel alleen doorzetten als ze nieuwer zijn dan de serverversie (`updatedAt`); oude
  verwijderingen vervallen; een verouderde lokale versie gaat naar de prullenbak (reden `oud`). Lokale selectiewijziging
  idem (alleen als `squad.updatedAt` nieuwer is). Records die op de oude server stonden (`known`) maar niet op de nieuwe →
  prullenbak (zoals altijd).
- **Migratie** `Store.enableSecurity()` (Team → 🔒 Beveiliging → "Beveiliging aanzetten", eenmalig, hoofdtrainer): verse
  `get()` van beide oude paden + openstaande lokale ops (`applyOps`) → controle tegen een spiegel van de regels
  (`checkTeamData`, NL-melding per wedstrijd) → één multi-path `update()` naar `t/{sleutel}/…` → teruglezen en vergelijken
  (ids + spelers) → sleutel bewaren → sync omzetten → marker zetten. Tijdens de migratie geen flush naar de oude plek.
  Oude gegevens worden nooit automatisch verwijderd. Fout → niets veranderd (`err.code` NOT_READY|RULES|DATA|VERIFY|TIMEOUT).
- **Regels**: `database.rules.stap1.json` (overgang: oude paden open zoals voorheen) en `database.rules.json` (eind: oude paden
  dicht). Beide: root en `t` niet leesbaar (sleutels niet op te vragen), `t/$key` alleen met `$key` ~ `/^[A-Za-z0-9]{20,64}$/`,
  elke write moet `t/$key/squad` laten bestaan (team niet in één keer te wissen), validatie per veld (datum `JJJJ-MM-DD` of
  leeg, string-lengtes, max. 1000 wedstrijden/100 spelers, geen onbekende objecten), `jo10_meta` leesbaar en `moved` alleen
  `true`. Wijzig je velden in Match/Squad, pas dan óók de regels én `Store.checkTeamData` aan.
- Getest met de officiële RTDB-emulator (`firebase-database-emulator-v4.11.2.jar`, `java -jar … --port 9123`; regels via
  `PUT /.settings/rules.json?ns=…` met `Authorization: Bearer owner`) en de echte compat SDK; die tests staan niet in de repo.

## Datamodel (compatibel met v1 — NIET breken)

Firebase-pad `t/{sleutel}/matches` (vóór de beveiliging: `jo10_matches`) en localStorage `jo10_matches_v1` bevatten een
**array** van wedstrijden. Bestaande velden behouden hun betekenis; nieuwe velden zijn optioneel.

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
  aanvoerder: string,         // aanvoerder van deze wedstrijd (optioneel; telt mee in het rouleerschema)
}
```
`createdBy`/`updatedBy` zet `Store.saveMatch` zelf uit `Store.getMe()`. v1.html werkt `updatedAt`/`updatedBy` niet bij: een
naam telt daarom alleen als `updatedAt` echt nieuwer is (`Store.diffByOthers`).

Oude records kunnen `subs` i.p.v. `wissels` hebben en `score` kan `undefined` zijn — altijd defensief lezen
(`Store.normalizeMatch` doet dit).

Firebase-pad `t/{sleutel}/squad` (vóór de beveiliging: `jo10_squad`) en localStorage `jo10_squad_v2`:
```js
Squad = {
  players: [ { name: string, active: boolean, avoid: ['K'|'V'|'M'|'S'], aliases: [string] } ],
  settings: { periods: number /*4*/, minutes: number /*50*/ },
  trainers: [ { name: string, role: 'hoofdtrainer' | 'trainer' } ],   // optioneel; namen als spelersnamen (geen . # $ / [ ], ≤ 40)
  // In de app heet iedereen "Trainer" (de trainer wil geen "hoofdtrainer" heten): rol 'hoofdtrainer' = "Trainer + beheer"
  // (ziet het wijzigingslog), getoond als tag "📜 beheer". Het datamodel/de regels blijven 'hoofdtrainer'|'trainer'.
  updatedAt: number,
}
```
`avoid` = posities die deze speler liever niet speelt (bv. Benno: `['S']`; `'K'` = niet als keeper voorstellen).
Als `jo10_squad` niet bestaat of niet leesbaar/schrijfbaar is (database-rules!) → `Config.DEFAULT_SQUAD`/lokale kopie gebruiken.
Trainer van dít toestel ("Wie ben jij?"): localStorage `jo10_me_v2` (`Config.LS_ME`), via `Store.getMe()/setMe()`.
`Store.addTrainer()` voegt een trainer toe; is `jo10_squad` nog niet van de server gelezen, dan wordt hij pas samengevoegd
en verstuurd als die binnen is (meta `pendingTrainers`), zodat een nieuw toestel nooit de echte selectie overschrijft.

Draft (alleen lokaal, `jo10_draft_v2`): de wedstrijd die je nu aan het voorbereiden bent, zodat niets verloren
gaat bij herladen: `{ datum, tegenstander, thuisUit, aanwezig, keepers, periodes, locks, seed, savedId, formatie,
aanvoerder, baseUpdatedAt, baseSig }` (`aanvoerder` '' = volgens rooster). `baseUpdatedAt`/`baseSig` (= `Store.lineupSig`) = versie van de opgeslagen wedstrijd waarop het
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
  warnings: [string],         // Nederlandstalig, bv. "Niels staat twee periodes achter elkaar wissel (P2 en P3)"
  perPlayer: { [naam]: { field: n, sub: n, K: n, V: n, M: n, S: n } },
  score: 0..100,              // eerlijkheidsscore voor deze wedstrijd
}

suggestKeepers({ players, history, squad, periods }) → [naam]   // keeper per periode: wie het minst gekeept heeft, per helft
stats(history, names) → { [naam]: { matches, periods, K, V, M, S, W, fieldPct } }
captainPlan({ players, history, upcoming: [{ datum, fixed, candidates }] }) → { plan: [naam|null], counts: { [naam]: { n, last } } }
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
// beveiliging (zie "Beveiliging")
getStatus() → … | 'locked' ; needsKey() → bool ; lockReason() → 'moved'|'denied'|'unknown'|null
getKey() → sleutel|'' ; parseKey(linkOfSleutel) → sleutel|null ; newTeamKey() → string
useKey(linkOfSleutel) → Promise<{ ok, state: 'ok'|'same'|'timeout'|'invalid'|'unknown'|'denied', error? }>
canEnableSecurity() → { ok, reason: null|'on'|'locked'|'offline'|'denied'|'syncing' }
enableSecurity() → Promise<{ key, matches, players, markerOk }>   // migratie
checkTeamData(matches, squad) → [NL-melding]                    // spiegel van de validatieregels
// wijzigingslog (zie "Wijzigingslog")
getLog({ limit }) → Promise<{ entries: [{ id, t, by, kind, what, mid?, pending? }], source: 'server'|'local', denied, keyless }>
describeMatchChange(prev|null, next|null) → [{ kind, what, mid }] ; describeSquadChange(prev, next) → [{ kind, what }]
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
Per ongeluk gestart: onderaan Live (zodra de klok gelopen heeft, een latere periode, de samenvatting of er een stand is)
"↺ Opnieuw beginnen" (`Live.restart`: periode 1, 0:00, niet gestart) en "⏹ Live stoppen" (klokstatus wissen, niet afronden,
`onExit({ reason: 'stopped', clearedScore })` → App-toast "Live gestopt"). Staat er een stand, dan vraagt de bevestiging of de
score ook weg moet (`clearScorePatch` = `{ id, score: null, goals: [] }` via `onUpdate`).

### `JO10.App`
Owner van de DOM-shell en navigatie. Schermen (tabbalk, 5 tabs): `start` (🏠 Start), `wedstrijd` (voorbereiden), `live`,
`seizoen`, `team`. `App.go(screen, params)`; `App.toast(msg, type)`.
- **Start** (standaard eerste scherm): kaart "Volgende wedstrijd" (eerstvolgende kalenderwedstrijd; status: opstelling klaar ·
  door X → Bekijk schema / Start live, concept in bewerking → Verder, of Maak opstelling), "Daarna" (2–3 wedstrijden +
  volgende training), laatste 5 gespeelde wedstrijden, trainers ("Samen coachen").
- Opstarten: nieuwe sessie (sessionStorage `jo10_session_v2` leeg) → Start, of Live als daar een wedstrijd loopt; herladen in
  dezelfde sessie → laatste scherm (`jo10_ui_v2`).
- Team-tab: kaart **🔒 Beveiliging** (niet beveiligd → "Beveiliging aanzetten" met uitleg-sheet en daarna de teamlink met
  delen/WhatsApp/kopiëren en de waarschuwing "Bewaar deze link…"; beveiligd → Teamlink delen/kopiëren). Op slot →
  `#lock-root` (z-index boven sheets, onder toasts); een daardoor onderbroken rondleiding gaat na de teamlink alsnog open.

### Oude wedstrijd niet per ongeluk voortzetten
Bovenaan het Wedstrijd-scherm staat een contextbalk (`#w-context`): welke wedstrijd je voorbereidt, datum, status
(opgeslagen / concept / gewijzigd). Opent de trainer het Wedstrijd-scherm terwijl het concept een datum in het verleden heeft,
dan wordt het vervangen door de **volgende kalenderwedstrijd** (bestaande opstelling daarvoor wordt geladen, anders een nieuw
concept met tegenstander/datum/thuis-uit) met toast "PVC (za 31 okt) gesloten · klaar voor Maarssen" en knop **Terug**.
Niet-opgeslagen oud concept → banner met "Eerst opslaan" / "Volgende wedstrijd" (nooit stil weggooien). Bewust geopend via
Seizoen → "Bewerk opstelling" = vastgepind (`draft.pinnedUntil`, 6 uur) met gele balk "Je bewerkt een gespeelde wedstrijd" +
**Sluiten**. "＋ Nieuw" start bij de volgende kalenderwedstrijd.

### Twee trainers (samen coachen)
Geen accounts: iedereen met de teamlink deelt dezelfde gegevens. Per toestel vraagt de app één keer "Wie ben jij?" (kies een
bestaande trainer of typ een naam; Team → Trainers om te wijzigen). Team → Trainers: lijst, rol, toevoegen/verwijderen en
"📲 Tweede trainer uitnodigen" (de teamlink mét sleutel delen via deelmenu, WhatsApp of kopiëren; zonder sleutel het kale
app-adres met de melding dat de beveiliging nog niet aan staat).
- Toeschrijving "door Mark · 10:32" in wedstrijdrijen, detail, Start en editor.
- Remote wijziging (Store `onChange`) → `Store.diffByOthers` → toast ("Mark heeft de opstelling tegen PVC aangepast").
- Editor met een opgeslagen wedstrijd: zonder eigen wijzigingen volgt het concept de nieuwste versie; met eigen wijzigingen
  (`draft.dirty`) en een andere opstelling op de server → banner "Mark heeft deze opstelling intussen gewijzigd" met
  "Laad versie van Mark" / "Mijn versie houden". Opslaan terwijl de opstelling elders gewijzigd is → bevestigen.
- Nieuwe wedstrijd opslaan terwijl er al één is met dezelfde datum en tegenstander → bevestigen (geen dubbele).

### Wijzigingslog (beheer)
Elk toestel legt zijn eigen wijzigingen vast in Firebase `t/{sleutel}/log/{id}` (`Config.fbPaths(key).log`; zonder sleutel
alleen lokaal): `{ t, by, kind, what, mid? }`. `id` = tijd in base36 (9 tekens) + 5 willekeurige tekens `[a-z0-9]`.
`kind`: `nieuw`|`opstelling`|`uitslag`|`notitie`|`verwijderd`|`terug`|`speler`|`trainer`|`instelling`|`beveiliging`;
`what` = korte NL-zin (≤ 300) uit `Store.describeMatchChange(prev, next)` / `Store.describeSquadChange(prev, next)` (puur,
getest), bv. "Opstelling tegen PVCV (za 12 dec) aangepast: Benno afwezig, keepers …", "Stand tegen PVCV (za 12 dec): 3-2".
- Store: `saveMatch`/`deleteMatch`/`restoreFromTrash`/`saveSquad`/`addTrainer`/`enableSecurity` → `addLog` → wachtrij in
  localStorage `jo10_log_v1` (`Config.LS_LOG`: `{ pending, last, cache }`) → `flushLog` (per regel `set()`, idempotent).
  Snel na elkaar (zelfde soort + wedstrijd + trainer; opstelling/notitie 15 min, uitslag 4 uur) = dezelfde id bijwerken; de
  opstelling wordt dan vergeleken met de versie van vóór de eerste wijziging. Regels van vóór een sleutelwissel naar een
  ánder team worden niet verstuurd (wel die van zonder sleutel → na de migratie).
- Weigeren de regels het pad (nog niet gepubliceerd) → `S.logDenied`, regels blijven lokaal; sync van wedstrijden/selectie
  merkt er niets van. `getLog({ limit }) → { entries (nieuwste eerst, pending gemarkeerd), source, denied, keyless }`.
- Regels: `t/$key/log/$id` in beide regelbestanden (id `[a-z0-9]{8,24}`, `t` getal ≤ now + 1 dag, `by` ≤ 40, `kind` ≤ 20,
  `what` 1–300, `mid` getal of tekst ≤ 40, verder niets). Getest met de emulator + echte SDK.
- App: kaart **📜 Wijzigingen** in Team (laatste 3) + sheet met alles, per dag, filters Alles/Opstelling/Uitslag/Team en
  per trainer; tik op een wedstrijdregel → wedstrijddetail. Alleen voor de beheerder = rol `hoofdtrainer` (of iedereen
  zolang die er niet is). Weergave, geen beveiliging: wie de teamlink heeft kan het logboek ook wijzigen. Wijzigingen met een
  oudere app-versie staan er niet in.

### Posities afgelopen wedstrijden (Seizoen)
Bovenaan 📊 Seizoen: kaart "🧩 Posities afgelopen wedstrijden" (`posHistoryHTML`). Rij per speler, kolom per gespeelde
wedstrijd (nieuwste links; tik op de kop → wedstrijddetail), per wedstrijd vier gekleurde blokjes (positie per periode,
W = wissel, "afw." = niet aanwezig) en een totaalkolom. Keuze 3 / 5 / 10 / Alle wedstrijden, onthouden in localStorage
`jo10_posn_v1` (standaard 5). Alleen weergave: geen nieuwe velden in het datamodel.

### Aanvoerder (rouleerschema + taken)
De aanvoerder is verantwoordelijk voor de teamspirit. Taken in `Config.CAPTAIN_TASKS` (`{ icon, titel, tekst, when:
'voor'|'tijdens'|'na' }`): ⚡ power moment vóór de aftrap, 📣 positief aanmoedigen, 🎉 doelpunten/mooie acties vieren,
🤝 handjes geven aan de tegenstander na afloop.
- Rooster (`Scheduler.captainPlan`, puur): wie het minst vaak aanvoerder was is aan de beurt; gelijkstand → wie het langst
  geleden was, dan alfabet (actieve spelers) **beginnend bij de allereerste aanvoerder** (vroegste datum, ook een vastgelegde
  komende wedstrijd) en rondlopend — kiest de trainer als eerste iemand halverwege het alfabet, dan gaat de rij vanaf die speler
  verder. Geeft ook `order` terug. Het concept in de editor telt in `captainRota` direct mee (`draftRow`, rij "gekozen · nog
  niet opgeslagen"), zodat Start/Seizoen/editor ("Daarna: …") meteen het aangepaste rooster tonen. Al vastgelegde aanvoerders van komende wedstrijden tellen vooraf mee; voor een
  opgeslagen wedstrijd zijn alleen de aanwezigen kandidaat. Afwezig → volgende in de rij, de overgeslagen speler blijft eerst.
- App: `captainRota` (komende kalenderwedstrijden), `captainSuggestion(draft)` (zelfde berekening, dus Start, Seizoen en
  editor noemen dezelfde naam), `draftCaptain` (gekozen + aanwezig, anders rooster; **nooit automatisch** bij een datum in het
  verleden). `buildMatch` legt de aanvoerder vast bij opslaan (leeg → veld weg).
- Waar: Wedstrijd-scherm stap 3 (keuzelijst "Volgens rooster: X" + taken), Start (knop "Aanvoerder X" in Volgende wedstrijd,
  naam bij "Daarna"), Seizoen (kaart "Aanvoerder": rooster, wie al geweest is), wedstrijddetail, Live (kaart met power moment
  vóór de aftrap, aanmoedigen in de rust, handjes geven na afloop; naam in de kop), WhatsApp-tekst en PNG-kop.
- Gele aanvoerdersband (C) bij de aanvoerder in de opstelling: veld- en wisselchips (`chipHTML`, optie `o.captain`), tabel
  (naamkolom), Live-veld en -bank, PNG-chips (`drawChip`, `chip.captain`). In de editor volgt de band `draftCaptain(d)`.
- Firebase: `aanvoerder` is een tekstveld ≤ 200 en valt onder `$other` in de bestaande regels (geen nieuwe regels nodig);
  `checkTeamData` controleert het. `Store.lineupSig` neemt de aanvoerder alleen mee als die gezet is (oude handtekeningen gelijk).

### Rondleiding (`JO10.Tour`)
Schermvullende, veegbare kaartjes (scroll-snap, Volgende/Terug, stipjes, "Overslaan", laatste kaart "Aan de slag" +
"Tweede trainer uitnodigen"); `role="dialog"`, focus-trap, Escape = overslaan, pijltjestoetsen, rest van de pagina `inert`,
respecteert `prefers-reduced-motion`. Illustraties zijn HTML/CSS in de stijl van de app (chips, mini-veld, wisselbord, klok),
met echte spelersnamen/volgende wedstrijd als die er zijn (altijd ge-escaped).
```js
decide({ seen, hasMatches, hasMe, usedBefore, liveRunning }) → 'tour'|'hint'|'none'   // puur, getest
decideWelcome({ viaLink, welcomed, hasMe, hasMatches, usedBefore, liveRunning }) → bool  // welkomstronde na teamlink
readLocal(storage, cfg) → { seen, welcomed, hasMatches, hasMe, usedBefore }   // lezen vóór Store.init
markSeen() / isSeen() ; open({ name, players, next, team, onClose(reason), onInvite }) ; close() ; isOpen()
```
- Vlag: localStorage `jo10_rondleiding_v1` (`Config.LS_TOUR`), gezet bij openen of bij wegklikken van de hint.
- Nieuw toestel → rondleiding automatisch, **daarna** pas "Wie ben jij?" (dan is de trainerslijst intussen gesynct).
  Nooit automatisch als er een live-wedstrijd loopt.
- Bestaande gebruiker (wedstrijden in de lokale cache, naam gezet of v2 eerder geopend) → geen automatische rondleiding,
  wel eenmalig wegklikbaar kaartje "Nieuw: rondleiding door de app" op Start.
- Opnieuw bekijken: Team → ❓ Hulp → "❓ Rondleiding", of de link onderaan Start (`App.tour()`).

### Welkomstronde na de teamlink
Wie de teamlink opent (`#k=…`, of plakt op het slotscherm) krijgt na een geslaagde `Store.useKey` (ook `timeout`) een korte
welkomstronde in een sheet (`sheet--welkom`, 3 stappen met stipjes): 1) **Welkom** — uitgenodigd om samen
`Config.CALENDAR_TEAM` te coachen, wie er al trainer is, eerstvolgende wedstrijd; 2) **Wie ben jij?** — bestaande trainer kiezen
of naam typen (nieuwe naam → `Store.addTrainer` met rol `trainer`, nooit hoofdtrainer); 3) **Zo werkt het** — Start, Wedstrijd,
Live, Samen, de teamlink bewaren (iPhone-beginscherm: link één keer plakken) → "Aan de slag" of "Bekijk de rondleiding".
- Wanneer: `Tour.decideWelcome({ viaLink, welcomed, hasMe, hasMatches, usedBefore, liveRunning })` (puur, getest): alleen na
  een teamlink, één keer per toestel (localStorage `jo10_welkom_v1`, `Config.LS_WELCOME`), nooit tijdens live, niet voor een
  trainer die dit toestel al gebruikte (naam én wedstrijden/eerder geopend). `hasMe`/`hasMatches`/`usedBefore` = `Tour.readLocal`
  vóór `Store.init`.
- Vervangt dan de automatische rondleiding en "Wie ben jij?" (`S.welcomeWait` tijdens de sleutelcontrole); de rondleiding telt als
  gezien. Werkt de link niet, dan alsnog rondleiding/"Wie ben jij?" (`introFallback`). Wegklikken zonder naam → "Wie ben jij?"
  in een volgende sessie. Trainers/volgende wedstrijd die tijdens stap 1–2 binnenkomen worden bijgewerkt.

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
  (Benno, geen spits → V:M = 50:50, niet de formatieverhouding 2:1) en wisselt per wedstrijd tussen die linies
  (`W.VARIETY_AVOID`); spelers zonder `avoid` krijgen exact dezelfde schema's als voorheen (golden test); wie vorige wedstrijd in P1 wissel was, begint nu niet als wissel;
  liefst niet elke periode van positie wisselen (rust/continuïteit).

## Ontwikkelen & testen
- `node --test test/*.test.js` — unit tests (Node 22, geen npm-dependencies nodig).
- UI testen: `python3 -m http.server` in de repo-root en Playwright/Chromium (`/opt/pw-browsers`). Firebase is in de
  ontwikkelcontainer niet bereikbaar; de app moet dan netjes lokaal blijven werken (status "offline").
- Mobiel eerst: 375px breed, touch-targets ≥ 44px, geen horizontale scroll. Licht én donker thema.

## Bekende beperkingen
- Firebase bewaart geen lege arrays: bij precies 6 spelers komt `wissels: []` terug als ontbrekend veld. v2 leest dat
  defensief; v1.html crasht daarop. v1 werkt na de eindregels sowieso niet meer.
- Beveiliging = capability-link: wie de teamlink heeft, kan alles (ook alle wedstrijden overschrijven). Een nieuwe sleutel
  maken kan alleen via de console (zie `BEVEILIGING.md`). Een iPhone-beginscherm-app heeft eigen opslag: daar de link één keer plakken.
- Wat een toestel zonder sleutel ná de migratie nog met een oude app-versie naar de oude plek schrijft (tot de eindregels
  gepubliceerd zijn), komt niet op de nieuwe plek. Daarom de eindregels kort na de migratie publiceren.
- Echte Firebase-sync en de CDN's zijn in de ontwikkelcontainer niet bereikbaar; die paden zijn met fakes getest.
