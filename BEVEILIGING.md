# Beveiliging aanzetten (teamlink)

Tot nu toe kon iedereen die het adres van de database kent (het staat in de openbare code op GitHub) de
namen van de spelers lezen en alle gegevens wissen. Met de **beveiliging** staan de gegevens achter een
**geheime teamlink**. Er komen geen accounts of wachtwoorden: wie de teamlink heeft, kan het team zien en
bewerken. Deel hem dus alleen met trainers.

De teamlink ziet er zo uit: `https://…/JO10_Opstelling/#k=Ab3dEf6hIj9kLmN0pQ2sTu5w`
(het stuk na `#k=` is de geheime sleutel; 24 tekens).

Je doet dit **één keer**, in vier stappen. Neem er een kwartiertje voor, op een moment dat er geen
wedstrijd is. Er gaat onderweg niets verloren: de oude gegevens blijven staan tot jij ze in stap 4 zelf
verwijdert.

---

## Voorbereiding

1. Zorg dat de nieuwe versie van de app online staat (met de kaart **🔒 Beveiliging** bij 👥 Team).
2. Maak een reservekopie:
   - in de app: 👥 Team → 💾 Gegevens → **📗 Heel seizoen naar Excel**, en
   - in de Firebase-console: **Realtime Database** → tabblad **Gegevens** → menu **⋮** (rechtsboven) →
     **JSON exporteren**. Bewaar dat bestand.

## Stap 1 — Nieuwe regels publiceren (overgang)

1. Open <https://console.firebase.google.com> → project **opstellingjo10**.
2. Links: **Build → Realtime Database** → tabblad **Regels**.
3. Selecteer alles wat er staat en vervang het door de inhoud van het bestand
   **`database.rules.stap1.json`** uit deze repository.
4. Klik **Publiceren**.

Controle: open de app. Alles werkt nog zoals altijd (de oude plek is in deze stap nog open).

## Stap 2 — Beveiliging aanzetten in de app (hoofdtrainer)

1. Open de app op je eigen telefoon, **met internet**. Wacht tot het bolletje rechtsboven groen is.
2. Ga naar **👥 Team → 🔒 Beveiliging** en tik **Beveiliging aanzetten**.
3. Lees de uitleg en tik nog een keer **Beveiliging aanzetten**.
   De app kopieert alle wedstrijden en de selectie naar de beveiligde plek, leest ze terug ter controle
   en laat dan de **teamlink** zien.
4. **Bewaar deze link.** Stuur hem bijvoorbeeld via WhatsApp naar jezelf én naar de tweede trainer.
5. Andere toestellen (ook je eigen iPad/laptop) laten nu het scherm **"Deze app is beveiligd"** zien.
   Open daar de teamlink, of plak hem in het veld en tik **Openen**.

> **App op het beginscherm van een iPhone?** Die heeft een eigen geheugen, los van Safari. Open de app
> vanaf het beginscherm en plak de teamlink daar één keer (ook als je hem in Safari al geopend had).

Lukt stap 2 niet ("publiceer eerst de regels van stap 1")? Dan is stap 1 nog niet (goed) gedaan. Er is
dan niets veranderd; doe stap 1 en probeer opnieuw.

Controle in de console (tabblad **Gegevens**): er is nu een knooppunt **`t`** met daaronder één lange
sleutel, met **`matches`** (evenveel wedstrijden als in de app) en **`squad`**. En
**`jo10_meta` → `moved: true`**.

## Stap 3 — Oude plek dichtzetten

Doe dit pas als **beide trainers** de app met de nieuwe teamlink gebruiken (bij 👥 Team staat
"Beveiliging staat aan").

1. Console → **Realtime Database → Regels**.
2. Vervang alles door de inhoud van **`database.rules.json`** uit deze repository.
3. Klik **Publiceren**.

Vanaf nu is de oude plek (`jo10_matches`, `jo10_squad`) voor de app niet meer leesbaar of schrijfbaar.
Een toestel zonder teamlink ziet het slotscherm en kan de link plakken. De oude versie van de app
(`v1.html`) werkt vanaf nu niet meer.

Ging er iets mis? Publiceer dan tijdelijk weer `database.rules.stap1.json`: de oude plek is dan weer open
(de oude gegevens staan er nog).

## Stap 4 — Oude gegevens verwijderen (na een paar dagen)

Als alles een paar dagen goed werkt:

1. Console → **Realtime Database** → tabblad **Gegevens**.
2. Ga met de muis op **`jo10_matches`** → prullenbak-icoon → bevestigen. Doe hetzelfde bij **`jo10_squad`**.
3. Laat **`jo10_meta`** en **`t`** staan.

(In de console mag jij als eigenaar altijd alles; de regels gelden alleen voor de app.)

## Wijzigingslog (december 2026)

De app houdt bij wie wat heeft aangepast (👥 Team → **📜 Wijzigingen**, alleen zichtbaar voor de trainer met beheer).
Daarvoor is er in Firebase een nieuw onderdeel `log` bij het team. De regels moeten dat toestaan:

1. Console → **Realtime Database → Regels**.
2. Vervang alles door de inhoud van **`database.rules.json`** uit deze repository (of
   `database.rules.stap1.json` als je stap 3 nog niet gedaan hebt).
3. Klik **Publiceren**.

Zolang dat niet gebeurd is, blijft alles gewoon werken; alleen het logboek blijft dan op elk toestel staan en
toont de app de melding "publiceer eerst de nieuwe database-regels". Daarna worden de bewaarde regels
vanzelf verstuurd.

---

## Vragen

**Teamlink kwijt?** Op elk toestel dat de app al gebruikt: 👥 Team → 🔒 Beveiliging → **Teamlink delen**
of **Teamlink kopiëren**. Alle toestellen kwijt: in de console onder **Gegevens → t** staat de sleutel als
naam van het knooppunt; de link is dan het adres van de app + `#k=` + die sleutel.

**Link uitgelekt (bijv. in een verkeerde groepsapp)?** Wie de link heeft, kan het team zien en wijzigen.
Een nieuwe sleutel maken gaat (nog) niet in de app. In de console: **Gegevens → t → (oude sleutel) → ⋮ →
JSON exporteren**; maak een nieuwe sleutel van 24 letters/cijfers; **⋮ → JSON importeren** op
`t/<nieuwe sleutel>`; verwijder `t/<oude sleutel>`; stuur de nieuwe link (adres + `#k=` + nieuwe sleutel)
aan de trainers. Toestellen met de oude link zien daarna "Deze teamlink werkt niet (meer)" en kunnen de
nieuwe plakken.

**Wat houden de regels tegen?**
- Zonder sleutel kan niemand iets lezen; de lijst met sleutels (`t`) is niet op te vragen.
- Sleutels moeten 20–64 letters/cijfers zijn.
- Ook met de sleutel kan het team niet in één keer gewist worden: de selectie (`squad`) moet blijven
  bestaan. Alle velden hebben type- en lengtecontroles (bijv. datum `JJJJ-MM-DD`, notitie max. 2000
  tekens, max. 1000 wedstrijden en 100 spelers).
- `jo10_meta/moved` kan alleen `true` worden (een seintje voor oude toestellen dat de gegevens verhuisd zijn).

**Back-up?** De app bewaart op elk toestel een prullenbak (👥 Team → 💾 Gegevens → 🗑️ Prullenbak) met
wedstrijden die verdwenen zijn. Maak daarnaast af en toe een Excel-export of een JSON-export in de console.
