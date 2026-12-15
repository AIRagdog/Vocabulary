# Karteikasten

Eine Web-App (PWA) zum Lernen von Anki-Karteikarten auf dem iPhone. Sie liest `.apkg`- und `.colpkg`-Exporte aus Anki ein und plant die Wiederholungen mit **FSRS**, demselben Algorithmus wie Anki (FSRS-6, bei älteren Parametern FSRS-5 oder 4.5). Alle Karten und der Lernstand bleiben auf dem Gerät. Der Server liefert nur den App-Code.

## 1. App online stellen (einmalig, kostenlos mit GitHub Pages)

Die App braucht eine HTTPS-Adresse, sonst erlaubt iOS keinen Offline-Betrieb.

1. Auf [github.com](https://github.com) ein Konto anlegen und ein neues **öffentliches** Repository erstellen, z. B. `karteikasten`.
2. Im Repository auf **Add file → Upload files** klicken und den **Inhalt** dieses Ordners hineinziehen: `index.html`, `manifest.webmanifest`, `sw.js`, `README.md` und die Ordner `css`, `js`, `lib`, `icons`. Dann **Commit changes** klicken.
3. **Settings → Pages**: bei *Branch* `main` und `/ (root)` wählen und speichern.
4. Nach ein bis zwei Minuten ist die App unter `https://DEIN-NAME.github.io/karteikasten/` erreichbar.

Der Code ist dort öffentlich, deine Karten aber nicht. Sie werden erst auf dem iPhone importiert und verlassen es nie.

## 2. Auf dem iPhone installieren

1. Die Adresse in **Safari** öffnen.
2. **Teilen** (Quadrat mit Pfeil) → **Zum Home-Bildschirm** → **Hinzufügen**.
3. Die App ab jetzt über das Symbol starten. Sie läuft im Vollbild und nach dem ersten Start auch offline.

## 3. Karten aus Anki übertragen

1. **Anki am PC:** *Datei → Exportieren …*
   - Format: **Anki-Stapelpaket (.apkg)** für einzelne Stapel oder **Anki-Sammlungspaket (.colpkg)** für alles.
   - Die Haken für Lernfortschritt (Planungsinformationen), Stapel-Voreinstellungen und Medien setzen.
2. **Datei aufs iPhone bringen:** über iCloud Drive (iCloud für Windows), OneDrive, Google Drive oder als Mail an dich selbst. Dort in der Dateien-App speichern.
3. **In der App:** **Daten → Datei auswählen …** antippen und die Datei wählen.

Übernommen werden Stapel samt Unterstapeln, Notiztypen mit Vorlagen und CSS, Karten mit Fälligkeit, Stabilität und Schwierigkeit, der Wiederholungsverlauf, Voreinstellungen (Limits, Lernschritte, Behaltensrate, **FSRS-Parameter**) und Medien (Bilder, Audio, Schriften).

**Falls du in Anki noch SM-2 statt FSRS nutzt:** Die App berechnet den FSRS-Zustand jeder Karte aus dem Wiederholungsverlauf, so wie Anki beim Einschalten von FSRS.

**Erneuter Import:** Karten, die schon in der App sind, bekommen den Stand aus der Datei.

## 4. Lernen

Die Bedienung ist wie in Anki: **Antwort zeigen**, dann **Nochmal / Schwer / Gut / Einfach**. Über jedem Knopf steht das nächste Intervall.

- Oben siehst du die Zähler für Neu (blau), Lernen (rot) und Fällig (grün), den Knopf **Rückgängig** und das Menü **⋯** (Karteninfo, Karte zurückstellen, Karte sperren).
- Unterstützt werden:
  - Lückentexte, auch mit Hinweis und verschachtelt
  - Bildverdeckung (Image Occlusion)
  - `{{type:…}}` (Antwort eintippen)
  - `{{hint:…}}`, `[sound:…]` und Vorlesen (TTS)
  - Furigana
  - Nachtmodus
- Tageslimits, Lernschritte, „Neuer Tag beginnt um“ und Vorauslernen verhalten sich wie in Anki.
- **Kartengröße:** unter **Einstellungen → Darstellung** per Regler (60–300 %). Beim Lernen geht es auch schnell über **⋯ → Karte größer/kleiner**.
- **Stapel gruppieren:** **Stapel → Bearbeiten**, die gewünschten Stapel antippen, dann **In Gruppe** und einen Namen eingeben, z. B. „Englisch“. Gruppen klappst du mit dem Pfeil oder mit **Alle zu / Alle auf** ein und aus. Eine Gruppe lässt sich als Ganzes lernen. Die Gruppierung bleibt auch bei einem erneuten Import erhalten.
- **Für Claude merken:** Unter der Antwort sitzt ein zusätzlicher Knopf, der die Karte für eine Erklärung durch Claude vormerkt (siehe Abschnitt 6).

## 5. Abgleich mit Anki am Laptop

Es gibt keinen automatischen Sync, aber einen Abgleich per Datei, bei dem nichts verloren geht. **Pro Karte gilt immer der neuere Lernstand.**

**Einmalig: Add-on in Anki installieren**
1. Auf dem Laptop [karteikasten-import.ankiaddon](anki-addon/karteikasten-import.ankiaddon) herunterladen.
2. Die Datei doppelt anklicken, oder in Anki **Extras → Add-ons (Erweiterungen) → Aus Datei installieren …** wählen. Danach Anki neu starten.

**Handy → Laptop**
1. In der App: **Daten → Für Anki exportieren**, die Datei z. B. in iCloud Drive speichern.
2. In Anki: **Extras → Karteikasten: Wiederholungen vom Handy einspielen …** und die Datei wählen.
   - Anki legt vorher automatisch eine Sicherung an.
   - Die Wiederholungen erscheinen in Ankis Verlauf und Statistik.
   - Karten, die du in Anki später gelernt hast, behalten ihren Anki-Stand.

**Laptop → Handy**
1. In Anki: als `.apkg` exportieren, mit Lernfortschritt.
2. In der App: **Daten → Datei auswählen …**
   - Karten, die du auf dem Handy zuletzt gelernt hast, behalten ihren Handy-Stand.
   - Neue und in Anki bearbeitete Karten kommen dazu.

Die Reihenfolge ist egal, und doppeltes Einspielen schadet nicht. Wurde eine Karte zwischendurch auf beiden Geräten gelernt, bestimmt die spätere Wiederholung den Stand. Anki berechnet Stabilität und Schwierigkeit dann aus allen Wiederholungen beider Geräte.

**Sicherung:** **Daten → Sicherung erstellen** speichert alles in eine `.zip`-Datei. Mit **Wiederherstellen** holst du alles zurück.

> **Wichtig:** Die Daten hängen an der installierten App. Wenn du das Home-Bildschirm-Symbol löschst, ist alles weg. Erstelle deshalb regelmäßig eine Sicherung.

## 6. Unklare Karten an Claude geben

Wenn eine Karte Begriffe oder Zusammenhänge offen lässt:

1. Beim Lernen nach dem Aufdecken **Für Claude merken** tippen (am Laptop: Taste **M**). Ein zweites Tippen öffnet ein Feld, in das du deine konkrete Frage schreiben kannst.
2. Die Karte erscheint im Ordner **Für Claude** oben in der Stapelliste. Sie bleibt trotzdem in ihrem Stapel und wird normal weitergelernt.
3. Im Ordner die Auswahl treffen: **Offen** (noch nicht an Claude gegeben) oder **Alle**, bei Bedarf nur ein Stapel.
4. **Kopieren** und in der Claude-App in einen neuen Chat einfügen. Oder **Teilen …** und im Teilen-Menü Claude wählen, dann kommt alles als Textdatei.

Der Text enthält eine Anweisung an Claude und alle gewählten Karten, nach Stapel gruppiert und durchnummeriert: `F:` Vorderseite, `A:` Rückseite, `Lückentext:` mit der Lücke **fett**, `Unklar:` deine Frage. Gespeichert wird nur eine knappe Textfassung ohne HTML. Bilder werden nicht mitgeschickt, sondern als `[Bild]` vermerkt.

Die Anweisung an Claude lässt sich im Ordner unter **Anweisung an Claude bearbeiten** anpassen. Weitergegebene Karten werden markiert. Mit **Gegebene entfernen** räumst du den Ordner auf. Die gemerkten Karten sind in der Sicherung enthalten.

## Unterschiede zu Anki

- Die Zufallsstreuung der Intervalle und Ankis Lastverteilung sind nicht identisch. Ein Intervall kann deshalb ein bis zwei Tage abweichen. Stabilität und Schwierigkeit rechnet die App identisch zu Anki.
- JavaScript in Kartenvorlagen wird aus Sicherheitsgründen nicht ausgeführt. Bildverdeckung ist trotzdem eingebaut.
- Formeln im MathJax-Format (`\( … \)`) werden nicht gesetzt. Als Bild exportiertes LaTeX funktioniert.
- Gefilterte Stapel werden nicht übernommen. Ihre Karten kehren in ihren Ursprungsstapel zurück.
- In der App kann man Karten weder bearbeiten noch neu anlegen, das geht weiter in Anki.

## Technik

Reines HTML, CSS und JavaScript ohne Build-Schritt. Mitgelieferte Bibliotheken (Lizenzen in `lib/LIZENZEN.txt`):

- [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) 6.0.1: FSRS
- [sql.js](https://github.com/sql-js/sql.js) 1.17.0: SQLite im Browser
- [JSZip](https://stuk.github.io/jszip/) 3.10.2: ZIP-Dateien lesen und schreiben
- [fzstd](https://github.com/101arrowz/fzstd) 0.1.1: Zstandard-Entpacker für neue Anki-Exporte

Die Daten liegen in der IndexedDB des Browsers. Der Service Worker (`sw.js`) hält die App offline bereit. Nach einer Änderung am Code die `VERSION` in `sw.js` erhöhen, dann holt sich die App das Update beim nächsten Start.

Lokal testen: `python -m http.server 8765` in diesem Ordner, dann `http://localhost:8765` öffnen.

Die App-Icons in `icons/` erzeugt `tools/make_icon.py` (numpy, scipy, Pillow): ein gemalter Hintergrund aus Pastellhimmel und rosa Acryltupfern, darauf das Karten-Symbol als weiße Kontur. `--seed N` malt eine andere Variante.
