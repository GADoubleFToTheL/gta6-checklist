# GTA 6 Story-Checkliste

Private Web-App (PWA, offline nutzbar), die zeigt, was du **vor der nächsten Story-Mission** noch erledigen solltest – Missables, Points of no Return und Nebenmissionen. Kein Zugriff auf Spielstände; der Fortschritt ist die zuletzt gespielte Mission, die du selbst setzt.

Statisch (HTML/CSS/JS, kein Build, keine Laufzeit-Abhängigkeiten). Fortschritt liegt im `localStorage`, Sicherung als JSON oder Übertragung per Link/QR-Code unter „Mehr“.

## Aufbau der App

| Reiter | Inhalt |
| --- | --- |
| **Jetzt** | Nächste Mission mit Bild und Kurzbeschreibung, „Mission gespielt – weiter“, „Im Spiel schon weiter?“, Aufgaben, die vorher erledigt sein müssen, Warnungen vor Points of no Return |
| **Story** | Alle 109 Story-Einträge nach Kapiteln (inkl. kleiner Story-Aufgaben), eigene Seite je Mission mit „Spiele ich gerade“ |
| **Neben** | 89 Nebenmissionen (optional, Fremde & Freaks). Standard-Filter „Verfügbar“: nur was nach Story-Stand und erledigten Nebenmissionen jetzt startbar ist – zeitkritische zuerst („Bald weg“), mit Hinweis, wie die Mission im Spiel startet. Weitere Filter: Offen, Alle, Optional, Fremde (Auswahl wird gemerkt) |
| **Fundorte** | Alle Orte der GTABase-Karte (über 6.500), filterbar nach Gebiet (Geheimnisse, einzigartige Waffen, besondere Fahrzeuge, Sammelobjekte, Karten, Aktivitäten …) nach Art gruppiert, mit Filter, Suche, Abhaken und Direktlink auf den Marker der Live-Karte |
| **Mehr** | Alle Aufgaben, Trophäen & 100 %, Geld-Rechner, **Jagd & Tiere**, Übertragen, Sicherung, Spoiler-Schutz, Hilfe „Fortschritt im Spiel finden“ (wo GTA 6 erledigte Missionen zeigt) |

**Jagd & Tiere:** Alle Jagdtiere – auch die, die du im Spiel noch nicht entdeckt hast – mit Foto des echten Vorbilds, „So erkennst du es“, Fundorten, Tageszeit, Waffe und Transport. Dazu Brets 15 Jagdsets zum Abhaken (einzeln je Tier oder ganzes Set); das aktuelle Set steht oben und auf „Jetzt“, sobald „Von Veteranen gejagt“ erledigt ist. Filter: Alle, Für Bret, Selten, Einzigartig; Suche nach deutschem oder englischem Namen. Erreichbar über Mehr, die Bret-Missionen im Reiter Neben, die Fundorte-Kategorie Jagdgebiete und die Missionssuche.

Missionssuche (Story und Neben): sucht immer in beiden Listen und findet Titel aus dem Spiel, Texte von der Karte (z. B. „Lucias Freilassung“), alte App- und GTABase-Namen, englische Titel und Auftraggeber – Wörter in beliebiger Reihenfolge, mit Tippfehler-Vorschlägen („Meintest du?“). Findet sie nichts, erklärt ein Hinweis, warum eine Mission fehlen kann.

Spoiler-Schutz: Alles nach der aktuellen Mission ist ausgeblendet („Noch 11 Missionen in diesem Kapitel – anzeigen“).

Bedienung: Aufgabe nach rechts wischen = erledigt, nach links = Details. Jede Änderung lässt sich über die Meldungsleiste rückgängig machen.

Zurück-Geste: Wischen vom Bildschirmrand (Android) bzw. die Zurück-Taste geht in der App eine Ebene zurück – offenes Blatt schließen, Unterseite verlassen, zurück zu „Jetzt“. Auf „Jetzt“ beendet erst ein zweites Zurück die App. Technisch liegt dafür ein Wächter-Eintrag im Browser-Verlauf. In der installierten iPhone-App (ohne System-Geste) erkennt die App das Wischen vom linken oder rechten Rand selbst.

## Lokal starten

```
npm start      # http://localhost:8080
npm test       # Logik- und Daten-Tests (Node 20+)
```

Alternativ jeder Static-Server im Projektordner. Direkt per `file://` geht nicht (ES-Module, `fetch`).

## Dateien

- `app.js` – Oberfläche (DOM wird nur über `h()`/Textknoten gebaut, kein `innerHTML`)
- `logic.js` – reine Logik (Fortschritt, Dringlichkeit, Geld-Rechner, Teilen), getestet in `test/logic.test.mjs`
- `art.js` – eigene Illustrationen als SVG: bewegte Kulissen (Key Lento, Port Gellhorn, Vice City) und Bilder je Mission
- `icons.js` – Linien-Icons (aus Lucide, ISC-Lizenz)
- `sw.js` – Offline-Cache. Nach Änderungen an Dateien in `SHELL` die Konstante `CACHE` hochzählen, damit Handys die neue Version laden
- `vendor/` – Schriften Inter und Barlow Condensed (SIL OFL 1.1, siehe `vendor/fonts/LICENSE-fonts.txt`), qrcode-generator 1.4.4 (MIT), Lucide-Lizenz
- `icons/` – App-Symbol (`icon.svg`, PNGs per `node icons/make-icons.mjs`, braucht Playwright) und Logo für die Kopfzeile

Vorschaubilder werden beim ersten Anzeigen aus dem SVG in kleine PNGs umgerechnet und im Browser-Cache `gta6-thumbs-v1` abgelegt; ein neuer Service Worker löscht sie, sodass geänderte Zeichnungen neu entstehen.

## Hosting über GitHub Pages

1. Branch `main` pushen.
2. **Settings → Pages → Build and deployment**: Source „Deploy from a branch“, Branch `main`, Ordner `/ (root)`.
3. Nach ~1 Minute erreichbar unter `https://<user>.github.io/<repo>/`.
4. Am Handy öffnen → „Zum Startbildschirm hinzufügen“ → läuft als App, auch offline.

## Daten

- `data/missions.json` – Story in GTABase-Reihenfolge: `id`, `name` (englisch), `nameDe` (Titel im deutschen Spiel), `aka` (andere Namen für die Suche, optional), `chapter`, `character`, `order`, `step` (kleine Story-Aufgabe), `pointOfNoReturn`, `ponrNote`, `desc` (deutsche Kurzbeschreibung, spoilerarm), `art`
- `data/sidemissions.json` – Nebenmissionen: `id`, `name`, `nameDe`, `aka`, `kind` (`optional` | `stranger`), `giver`, `chapter`, `after` (Story-Mission, die gespielt sein muss), `requires` (Nebenmissionen, die vorher erledigt sein müssen), `until` (mit dem Start dieser Story-Mission ist sie weg), `who` (`Jason` | `Lucia`, falls nur eine Figur sie spielen kann), `viaCall` (erscheint erst nach Anruf/SMS), `missable`, `description`, `start` (wie sie im Spiel startet), `url`, `item` (verknüpfte Aufgabe), `art`
- „Verfügbar“ (`sideState` in `logic.js`): nicht erledigt, nicht verpasst, `after` gespielt (ohne `after`: Kapitel erreicht), alle `requires` erledigt oder verpasst, `until` noch nicht begonnen.
- `data/items.json` – Aufgaben/Missables: `id`, `title`, `category`, `description`, `availableFrom`, `lostAt` (`{mission, when: "start"|"end"}`), `importance`, `trophy`, `completion100` (`true`/`false`/`"umstritten"`), `confidence`, `note`, `location`, `gtabaseUrl` (Marker-Link `https://www.gtabase.com/de/gta-6/karte/#<marker-id>`), `mapFeature`, `sources`
- `data/chapters.json` – Kapitelnamen
- `data/spots.json` – Fundorte: Gruppen, Gebiete (`regions`), Ortsnamen (`places`) und Kategorien mit Einträgen `[markerId, name, gebiet, ort (-1 = keiner), foto (1/0), typ (-1 = keiner)]`; `types` enthält Name und grobe Art (z. B. „Revolver“/„Revolver“ oder „Sportwagen“/„Auto“). Der Typ von Waffen und Fahrzeugen wird über die GTABase-Datenbanken (Waffen- bzw. Fahrzeugklasse) zugeordnet, Revolver anhand des realen Vorbilds, sonst über Stichwörter. Erzeugt mit `node tools/fetch-spots.cjs` (Playwright) aus der GTABase-Karte: Gebiete werden aus deren Landkreis-Grenzen bestimmt (Mariana County geteilt in Leonida Keys und Grassrivers), der Ort ist der nächste Ortsname im Umkreis. Übernommen werden nur ID, Name, Kategorie, Gebiet/Ort und ob es ein Foto gibt – Beschreibungen und Fotos bleiben auf GTABase (deren Bilder dürfen nicht eingebettet werden). Link: `https://www.gtabase.com/de/gta-6/karte/#<markerId>`. Gefundene Orte stehen im Fortschritt unter `found` und werden im Teilen-Link als Bitfeld je ID-Präfix übertragen.

- `data/animals.json` – Jagd: `info` (`unlock`, `where`, `rules`), `decks` (`n`, `nameDe`, `nameEn`, `animals` = Tier-IDs, `areas`, `pay`, `rewards`, `note`) und `animals` (`id`, `nameDe`, `nameEn`, `akaDe`, `kind` = `common` | `rare` | `unique`, `base` = ID der normalen Art bei Farbvarianten, `family`, `habitat`, `areas`, `time` = `day` | `night` | `any`, `timeNote`, `weapon`, `size`, `transport` = `carry` | `photo` | `deliver`, `decks`, `look`, `where`, `tip`, `url` (GTABase-Seite, nur verlinkt), `sources`, `photo`). `photo`: `src`/`thumb` (WebP unter `img/animals/`), `w`, `h`, `author`, `license`, `licenseUrl`, `page` (Commons-Dateiseite), `exact` (`false` = Foto zeigt die echte Grundart, nicht die Spiel-Variante), `caption`. Erledigte Sets stehen im Fortschritt unter `doneDecks`, einzeln abgegebene Tiere unter `deckAnimals` (`"<set>:<tier-id>"`); beides wird im Teilen-Link übertragen.
- Tierfotos: echte Tiere von Wikimedia Commons, nur gemeinfrei, CC0, CC BY oder CC BY-SA (kein NC/ND), Urheber und Lizenz stehen unter jedem Foto. `python3 tools/fetch-animal-photos.py` (braucht Pillow) lädt alle Fotos zu den `photo.page`-Links neu, verkleinert sie (960 px und 216 × 162) und holt Urheber und Lizenz frisch aus der Commons-API; `--only id,id` für einzelne Tiere. Die Tests prüfen Lizenz, Urheber und dass jede Datei existiert.

`art` beschreibt das Bild: `{ loc, motif, time }` mit `loc` ∈ keys, swamp, gellhorn, vice, beach, country; `time` ∈ dusk, day, night; `motif` ist ein Motiv aus `art.js` (z. B. `car`, `motel`, `pills`, `bank`). Die Tests prüfen, dass jedes Motiv existiert.

Semantik: Eine Aufgabe ist sichtbar, sobald `availableFrom` gespielt ist, und muss erledigt sein, bevor die Mission aus `lostAt` startet bzw. endet. Rot markiert = geht mit der nächsten Mission verloren, lila = geht bis zum nächsten Point of no Return verloren.

## Datenstand & Lücken (Stand 01.12.2026)

- Story-Reihenfolge und Nebenmissionen nach GTABase (Missionslog, Abgleich 30.11.2026: 15 fehlende Fremde & Freaks ergänzt, „Steal the Zorrusso for Randy“ heißt jetzt „Clonin' Keys, Makin' Gs“).
- Deutsche Titel: wie im deutschen Spiel, belegt durch deutsche Let's Plays (Spieltitel in den Videotiteln) und deutsche Guides (GIGA, EtalonGame, GameStar, Red Bull). Die früheren, teils maschinell übersetzten GTABase-Namen stehen in `aka`. Ohne Beleg (z. B. „Dodo, Rise!“, „UFO Abduction“) bleibt der bisherige Name.
- Fortschritt im Spiel (Hilfe-Seite): Menüwege laut GameStar, GIGA, EtalonGame, PowerPyx, Game8. Der deutsche Menüname „Story-Zusammenfassung“ ist nur durch GIGA belegt.
- Points of no Return: Touristenfalle (Kap. 1), Check-out (Kap. 2), Sonnenuntergang (Kap. 4), Offene Rechnungen (Kap. 5, laut GTABase).
- Missables: KeenGamer, Gamerant, Output Lag, game-checklists, vicemissions, Everyblip. Widersprüchliche Einträge sind als „unsicher“ markiert, mit Notiz; eine wöchentliche Aufgabe prüft sie nach.
- Einträge mit `lostAt: null` haben keinen festen Verlustpunkt: sie bleiben offen und werden nie rot.
- GTABase-Karte wird nur verlinkt. Eigene Marker-Links stehen im Fortschritt.
- Bilder: eigene Zeichnungen, keine Spielgrafiken. Logo: eigene „VI“-Bildschirm-Gestaltung. Tierfotos: echte Vorbilder von Wikimedia Commons (freie Lizenzen, Nachweis je Foto); GTABase-Bilder werden nur verlinkt.
- Jagd (Stand __JAGD_STAND__): Tierliste nach GTABase (Gruppe „Jagd“) und dem Jagd-Tracker im Spiel, Jagdsets, Fundorte, Tageszeiten und Waffen nach PushSquare, PowerPyx, GamePro, PlayCentral, EtalonGame, outputlag, VGC u. a., jeweils gegengeprüft. Deutsche Tiernamen: wie im deutschen Spiel, soweit belegt (Let's Plays, deutsche Guides); GTABase DE ist teils maschinell übersetzt und steht nur in `akaDe`. Bei den Jagdsets weichen die Suchgebiete je nach Guide etwas ab.

Fan-Projekt, nicht mit Rockstar Games verbunden.
