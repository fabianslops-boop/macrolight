# Macrolight

Kalorien-, Makro- und Trinkzähler fürs Handy. Eine einzige HTML-Seite ohne Build-Schritt, die als Cloudflare Worker ausgeliefert wird.

## Funktionen

- Energy Dial mit verbleibenden, gegessenen und Ziel-Kalorien
- Eiweiß, Kohlenhydrate und Fett mit eigenen Zielen
- Lebensmittelliste (je 100 g), eigene Einträge, „Wie gestern“
- Packungs-Scanner: Strichcode mit der Kamera scannen (oder die Nummer eintippen), Nährwerte kommen von Open Food Facts. Nutzt die Barcode-Erkennung des Browsers, sonst eine mitgelieferte zxing-Bibliothek aus `public/vendor/`
- Favoriten: Lebensmittel mit dem Stern merken, sie stehen beim Eintragen ganz oben
- Kochbuch: Gerichte aus einzelnen Zutaten zusammenstellen, direkt eingeben oder eine ganze Mahlzeit aus dem Tagebuch übernehmen, dann mit einem Tipp als ½, 1, 1½ oder 2 Portionen eintragen
- Trinkzähler mit 150, 200, 250, 330, 500, 750 und 1000 ml
- Kreatin-Check: einmal am Tag abhaken, Dosis einstellbar; nach der Erinnerungszeit wird die Karte markiert und beim Öffnen kommt ein Hinweis. "Im Kalender eintragen" legt einen täglichen Termin mit Alarm an (`/api/reminder.ics`), weil Web-Apps auf dem iPhone keine geplanten Mitteilungen senden können
- Verlauf über 7 oder 30 Tage für Kalorien und Trinken
- Gewicht als geglätteter Trend (gleitender Schnitt, Waagewerte als blasse Punkte); nach 14 Tagen mit Essen und Gewicht ein geschätzter Verbrauch, nur als Hinweis
- „Ø 7 Tage“ unten in der Kalorienkarte
- Ein-Tipp-„+“ an Favoriten und „Zuletzt“, mit der zuletzt gegessenen Menge; Einträge vergangener Tage lassen sich auf heute kopieren
- Suche versteht Umlaute ohne Punkte („hahnchen“) und ein paar Synonyme (Semmel, Spaghetti, Topfen …)
- Vier Stile: Kräftig (Standard, farbige Karten auf Creme), Klar (ruhig, ohne Karten), Glas (Milchglas über Farbflächen) und Weiß (deckende weiße Kacheln)
- Schalter neben „Darstellung“ im Profil blendet Farben, Stil und Schrift aus, wenn man sie nicht braucht
- Anpassbar: 17 Akzentfarben, 11 Hintergründe, Schrift, Schriftgröße, Ecken, Hell/Dunkel
- Weihnachtsdeko (Kugeln, Funkeln, Tannen, Schneeflocke, Mütze am +): von selbst vom 15. November bis 6. Januar sichtbar, mit dem Schalter unter Profil → Darstellung ganz ausblendbar. Die Icons liegen in `public/icons/weihnachten/`
- Gesten: zwischen Heute, Verlauf und Profil wischen; über die Leiste unten und über alle Segment-Schalter ziehen
- Haptisches Feedback (Android per Vibration, iPhone ab iOS 18 über den System-Schalter), im Profil abschaltbar
- Lässt sich als App zum Home-Bildschirm hinzufügen und funktioniert offline
- App-Symbol hell oder dunkel (Profil → App-Symbol). Das iPhone übernimmt es nur beim Hinzufügen zum Home-Bildschirm; `/?icon=dunkel` stellt es in Safari direkt ein
- Sicherung: Profil → Daten speichert alle Tage, Gerichte, Favoriten und Einstellungen als JSON-Datei und spielt sie wieder ein
- Deutsche Zahlen: „1.200“ ist 1200, „72,5“ ist 72,5. Negative und unrealistische Werte werden abgefangen

## Design: Calm Precision

Deep Navy (`#14243B`) auf Cremeweiß (`#F8F5ED`), Text in Charcoal (`#242B35`), Slate Blue (`#344C6B`) für Diagramme und Eiweiß. SF Pro mit Tabellenziffern. Wiederkehrendes Element sind Skalenstriche:

- **Energy Dial:** Zifferblatt mit 60 Strichen über 240°, das sich mit den Kalorien des Tages füllt
- **Macro Signature:** drei feine Skalen für Eiweiß, Kohlenhydrate und Fett
- **Hydration:** Messzylinder mit Teilstrichen
- **Food Journal:** Einträge je Mahlzeit in zeitlicher Reihenfolge mit Uhrzeit
- **Verlauf:** ruhige Linien für Kalorien und Gewicht, Strich-Säulen fürs Trinken

Logo ist ein geometrisches M (`public/icons/logo.svg`). Weitere Stile im Profil: Glas und Weiß.

## Speicherung

Auf der eigenen Domain speichert die App alles im Browser (`localStorage`), also nur auf dem jeweiligen Gerät. Unter Profil → Daten lässt sich alles als JSON-Datei sichern und wieder einspielen. Beschädigte Daten werden beim Start unter `kalorienbuch-v1-beschaedigt-<Zeit>` aufbewahrt statt überschrieben. In der Claude-Version (Artifact) kommen Speicherung im Konto und der CSV-Export dazu.

Auf dem iPhone hat eine App auf dem Home-Bildschirm einen eigenen Speicher, getrennt von Safari. Wer sie löscht und neu hinzufügt (zum Beispiel für das dunkle Symbol), startet ohne Einträge und spielt danach die Sicherung ein.

## Konto mit Google

Auf der Website kann man sich unter Profil → Konto mit Google anmelden. Dann liegen Tage, Gerichte und Einstellungen zusätzlich in der D1-Datenbank `macrolight` und werden zwischen allen angemeldeten Geräten abgeglichen. Jeder geänderte Tag geht kurz nach der Änderung hoch, bei Konflikten gewinnt die neuere Änderung des Tages. Beim ersten Anmelden werden die Einträge des Geräts mit dem Konto zusammengeführt. Offline gemachte Änderungen gehen hoch, sobald wieder Internet da ist.

Einrichten:

1. In der Google Cloud Console unter APIs & Dienste → Anmeldedaten eine OAuth-Client-ID vom Typ **Webanwendung** anlegen (vorher den OAuth-Zustimmungsbildschirm einrichten, Bereiche nur `openid`, `email`, `profile`).
2. Autorisierte Weiterleitungs-URI: `https://macrolight.fabianslops.workers.dev/api/auth/callback`
3. Im Cloudflare-Dashboard unter Workers & Pages → macrolight → Settings → Variables and Secrets zwei **Secrets** anlegen: `GOOGLE_CLIENT_ID` und `GOOGLE_CLIENT_SECRET`.

Ohne diese beiden Secrets bleibt der Konto-Bereich ausgeblendet. Die Anmeldung läuft als Umleitung (Authorization Code mit PKCE), damit sie auch in der Home-Bildschirm-App auf dem iPhone funktioniert; die App lädt dafür kein Google-Skript. Die Sitzung ist ein zufälliger Token in einem HttpOnly-Cookie, gespeichert wird nur sein Hash. Tabellen: `migrations/0001_init.sql`.

## KI-Scanner (Foto und Text)

In der Claude-Version schätzt Claude direkt. In der Web-Version übernimmt das der Worker unter `/api/estimate` mit Claude Haiku 5.5 und deinem eigenen Anthropic-API-Schlüssel (etwa 0,05 Cent pro Scan). Einrichten im Cloudflare-Dashboard unter Workers & Pages → macrolight → Settings → Variables and Secrets, beide als Typ **Secret**:

| Name | Inhalt |
| --- | --- |
| `ANTHROPIC_API_KEY` | dein API-Schlüssel von platform.claude.com |
| `ACCESS_CODE` | ein langer Zufallscode, z. B. `openssl rand -base64 24`; in der App unter Profil → KI-Scanner eintragen |

Schutz vor Missbrauch und Kosten:

- Rate-Limits in `wrangler.jsonc`: höchstens 10 falsche Codes pro IP und Minute, 20 Schätzungen pro Code und Minute
- Timeout 30 s, eine Wiederholung, `max_tokens` 1500, Anfragen über 7,5 MB und Bilder mit falschem Dateikopf werden abgewiesen
- Die Antwort wird auf die Felder der App und sinnvolle Bereiche gekürzt; ins Log gehen nur Status und Token-Zahlen
- Empfohlen: den API-Schlüssel in einem eigenen Anthropic-Workspace mit monatlichem Ausgabenlimit anlegen

Ohne beide Secrets bleiben Kamera und KI in der Web-Version ausgeblendet. Lokal testen: dieselben Werte in eine Datei `.dev.vars` schreiben (wird nicht eingecheckt) und `npm run dev`.

## Aufbau

```
public/
  index.html             die ganze App
  manifest.webmanifest   App-Name und Icons für den Home-Bildschirm
  sw.js                  Offline-Cache
  manifest-dark.webmanifest  dasselbe mit dunklem Symbol
  icons/                 App-Icons (hell und dunkel)
  vendor/                Scanner-Bibliothek für iPhone (barcode-detector, zxing-wasm), selbst ausgeliefert
  fonts/                 die wählbaren Schriften (lateinischer Teil, SIL OFL), selbst ausgeliefert statt von Google
  _headers               Sicherheits-Header für alle Seiten
src/worker.js            /api/status, /api/estimate und /api/reminder.ics, sonst die Dateien aus public/
src/account.js           Google-Anmeldung und Abgleich (/api/auth/*, /api/me, /api/sync, /api/logout, /api/account/delete)
migrations/              Tabellen der D1-Datenbank
wrangler.jsonc           Cloudflare-Konfiguration
```

## Veröffentlichen

```bash
npm install
npx wrangler login     # einmalig
npx wrangler deploy
```

Danach ist die App unter `https://macrolight.<dein-subdomain>.workers.dev` erreichbar.

## Lokal ansehen

```bash
npx wrangler dev
```
