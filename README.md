# Macrolight

Kalorien-, Makro- und Trinkzähler fürs Handy. Eine einzige HTML-Seite ohne Build-Schritt, die als Cloudflare Worker ausgeliefert wird.

## Funktionen

- Kalorien-Skala mit verbleibenden, gegessenen und Ziel-Kalorien
- Eiweiß, Kohlenhydrate und Fett mit eigenen Zielen
- Lebensmittelliste (je 100 g), eigene Einträge, „Wie gestern“
- Trinkzähler mit 150, 200, 250, 330, 500, 750 und 1000 ml
- Verlauf über 7 oder 30 Tage für Kalorien und Trinken, Gewichtskurve
- Drei Stile: Glas (Milchglas-Kacheln über weichen Farbflächen, Standard), Weiß (deckende weiße Kacheln) und Klar
- Anpassbar: 17 Akzentfarben, 11 Hintergründe, Schrift, Schriftgröße, Ecken, Hell/Dunkel
- Lässt sich als App zum Home-Bildschirm hinzufügen und funktioniert offline

## Design: Calm Precision

Warmes Papierweiß, Anthrazit, ein gedecktes Waldgrün als einziger Akzent. Das wiederkehrende Element ist die Skala: feine Skalenstriche wie auf einer Küchenwaage oder einem Messbecher. Sie zeigt Kalorien, Makros, Trinkmenge und die Zeitachse im Verlauf. Schrift ist SF Pro (Systemschrift) mit Tabellenziffern, damit Zahlen beim Ändern nicht springen.

## Speicherung

Auf der eigenen Domain speichert die App alles im Browser (`localStorage`), also nur auf dem jeweiligen Gerät. In der Claude-Version (Artifact) kommen Speicherung im Konto und der CSV-Export dazu.

## KI-Scanner (Foto und Text)

In der Claude-Version schätzt Claude direkt. In der Web-Version übernimmt das der Worker unter `/api/estimate` mit Claude Haiku 5.5 und deinem eigenen Anthropic-API-Schlüssel (etwa 0,05 Cent pro Scan). Einrichten im Cloudflare-Dashboard unter Workers & Pages → macrolight → Settings → Variables and Secrets, beide als Typ **Secret**:

| Name | Inhalt |
| --- | --- |
| `ANTHROPIC_API_KEY` | dein API-Schlüssel von platform.claude.com |
| `ACCESS_CODE` | ein selbst gewählter Code; in der App unter Profil → KI-Scanner eintragen |

Ohne beide Secrets bleiben Kamera und KI in der Web-Version ausgeblendet. Lokal testen: dieselben Werte in eine Datei `.dev.vars` schreiben (wird nicht eingecheckt) und `npm run dev`.

## Aufbau

```
public/
  index.html             die ganze App
  manifest.webmanifest   App-Name und Icons für den Home-Bildschirm
  sw.js                  Offline-Cache
  icons/                 App-Icons
src/worker.js            /api/status und /api/estimate, sonst die Dateien aus public/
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
