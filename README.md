# SEPA-Import für DATEV Unternehmen online

Importiert SEPA-Lastschriften (XML, `pain.008`) automatisch in **DATEV Unternehmen online → Bank → Zahlungen** und legt sie dort als **Zahlungsauftrag** an. Das spart das Hochladen von Hand.

Es besteht aus einer kleinen Erweiterung für Microsoft Edge und einem PowerShell-Script. Weitere Programme sind nicht nötig.

> **Inoffizielles Projekt.** Es steht in keiner Verbindung zur DATEV eG. „DATEV“ ist eine Marke der DATEV eG. Die Nutzung erfolgt auf eigene Verantwortung. Bitte kläre vorab, ob der automatisierte Zugriff nach deinen DATEV-Nutzungsbedingungen erlaubt ist.

## Was es macht und was nicht

| Macht das Script | Machst du |
|---|---|
| XML-Ordner überwachen | Bei DATEV anmelden |
| XML prüfen und hochladen | Gespeicherten Auftrag prüfen |
| Auftrag in DATEV speichern | **Auftrag an die Bank senden** |
| XML ins Archiv verschieben | |

Das Script sendet **nie** etwas an die Bank, gibt keine Zahlungen frei und speichert keine Zugangsdaten.

## Voraussetzungen

- Windows mit Windows PowerShell 5.1 (ist vorinstalliert)
- Microsoft Edge
- DATEV Unternehmen online mit „Bank“ und dem Recht, Zahlungen zu importieren
- Ein Programm, das Lastschriften als `pain.008`-XML ausgibt, zum Beispiel ein CRM

## Installation

### 1. Herunterladen

Lade das Projekt als ZIP herunter, entpacke es in einen **festen Ordner**, zum Beispiel `C:\datev-import`, und lass es dort. Edge lädt die Erweiterung immer aus diesem Ordner.

### 2. Nummern heraussuchen

Öffne in DATEV Unternehmen online den Bereich **Bank**. In der Adresszeile stehen beide Nummern:

```
https://duo-apphost.apps.datev.de/app/1040?beraterId=1234567&mandantId=12345
```

### 3. Einrichten

Öffne PowerShell im Projektordner und starte:

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

Das Script fragt nach dem XML-Ordner, der Beraternummer und der Mandantennummer. Admin-Rechte sind nicht nötig.

### 4. Erweiterung laden

1. In Edge `edge://extensions` öffnen.
2. **Entwicklermodus** einschalten.
3. **Entpackte Erweiterung laden** anklicken und den Unterordner `extension` auswählen.

### 5. Testen

1. Bei DATEV Unternehmen online anmelden.
2. Eine XML in den XML-Ordner legen.
3. Auf das Symbol der Erweiterung und dann auf **Probelauf** klicken.

Der Probelauf macht alles bis kurz vor dem Speichern und legt **nichts** an. Steht dort „Probelauf OK“, kannst du **Auto-Import** einschalten.

## So läuft der Import ab

1. Solange DATEV in Edge geöffnet ist, sucht das Script **einmal pro Minute** nach einer neuen XML.
2. Es prüft, ob Anzahl und Summe mit dem Dateikopf übereinstimmen.
3. Es öffnet *Bank → Zahlungen* in einem eigenen Tab im Hintergrund und lädt die Datei hoch.
4. Es vergleicht Anzahl und Betrag mit der Anzeige in DATEV.
5. Es stellt *Übertragung an Kreditinstitut* auf **Zahlungsauftrag speichern** und speichert.
6. Es wartet auf die Bestätigung, verschiebt die XML nach `ARCHIVE\<Jahr>` und schließt den Tab.

Pro Durchlauf wird eine Datei importiert. Das Jahr kommt aus dem Dateinamen (`JJJJMMTT…`), sonst gilt das aktuelle Jahr.

## Sicherungen

- **Kein Senden:** Gespeichert wird nur, wenn im selben Moment „Zahlungsauftrag speichern“ ausgewählt ist und DATEV *Übernehmen* statt *Weiter* zeigt.
- **Kein Doppelimport:** Jede importierte Datei wird anhand ihres Inhalts gesperrt, auch wenn sie umbenannt wird.
- **Richtiges Unternehmen:** Berater- und Mandantennummer werden vor dem Speichern geprüft.
- **Kein Raten:** Bei jedem Fehler bricht das Script ab und schaltet den Auto-Import aus.
- **Unklares Ergebnis:** Fehlt die Bestätigung von DATEV, wird die Datei nie automatisch wiederholt. Der Tab bleibt zur Kontrolle offen.

## Einstellungen

`setup.ps1` legt die Datei `config.json` an. Änderungen wirken sofort.

| Wert | Bedeutung |
|---|---|
| `inbox` | Ordner für die XML-Dateien |
| `beraterId`, `mandantId` | Nummern aus der DATEV-Adresszeile |
| `claimDays` | Nach so vielen Tagen endet der Schutz vor Doppelimport (Standard: 365) |

## Dateien und Aufräumen

| Ort | Inhalt | Aufräumen |
|---|---|---|
| `<XML-Ordner>\ARCHIVE` | Importierte XML-Dateien | Nie |
| `state\claims` | Sperren gegen Doppelimport | Nach `claimDays` Tagen, unklare Fälle nie |
| `state\import.log` | Protokoll | Ab 1 MB |
| `diagnose` | Seitenaufbau bei Fehlern | Nach 30 Tagen |

**Den Ordner `state\claims` nicht von Hand leeren**, sonst ist der Schutz vor Doppelimporten weg.

## Hilfe bei Problemen

| Meldung | Lösung |
|---|---|
| „… ist nicht digital signiert“ | `setup.ps1` mit dem Befehl aus Schritt 3 starten |
| „native messaging host not found“ | `setup.ps1` noch einmal ausführen, danach die Erweiterung neu laden |
| „Dateiauswahl nicht erschienen“ oder „Dieser Inhalt ist blockiert“ | Bei DATEV ab- und wieder anmelden |
| „Bitte bei DATEV neu anmelden“ | Anmelden und **Jetzt importieren** klicken |
| „Bereits importiert oder Ergebnis unklar“ | In DATEV prüfen, ob der Auftrag schon da ist |
| „Anzahl/Summe im Dateikopf stimmt nicht“ | Die XML ist fehlerhaft und muss neu erzeugt werden |
| „nicht eindeutig“ | DATEV hat vermutlich die Seite geändert, das Script muss angepasst werden |

**Vor dem Veröffentlichen von Fehlerberichten:** Protokoll und Diagnosedateien können Firmendaten enthalten. Bitte vorher prüfen und unkenntlich machen.

## Grenzen

- Nur SEPA-Lastschriften, keine Überweisungen
- Genau ein Zahlungsauftrag (`PmtInf`) pro XML
- Ein Unternehmen pro Installation
- Die Fälligkeit bestimmt DATEV, sie kann von der XML abweichen
- DATEV muss geöffnet und angemeldet sein, die Anmeldung wird nicht automatisiert
- Das Script bedient die Webseite von DATEV. Ändert DATEV sie, kann eine Anpassung nötig sein.

## Aktualisieren und entfernen

**Aktualisieren:** Dateien ersetzen, dabei `config.json` und `state` behalten. Dann in `edge://extensions` auf **Neu laden** klicken.

**Ordner verschoben:** `setup.ps1` erneut ausführen und die Erweiterung aus dem neuen Ordner laden.

**Entfernen:** Erweiterung in `edge://extensions` löschen und ausführen:

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Entfernen
```

## Aufbau

```
extension/             Edge-Erweiterung, bedient die DATEV-Seite
host/host.ps1          PowerShell-Teil, liest, prüft und archiviert die XML
setup.ps1              Einrichtung
config.example.json    Beispiel für die Einstellungen
```

Edge startet `host.ps1` über *Native Messaging* bei jeder Anfrage neu. Es läuft kein dauerhafter Dienst und es wird kein Netzwerkport geöffnet.

## Haftungsausschluss

Dieses Projekt ist **kein Produkt von DATEV, Microsoft oder einer Bank** und wird von keinem dieser Unternehmen unterstützt, geprüft oder empfohlen. Bei Fragen zum Script hilft der DATEV-Support nicht weiter. Alle genannten Marken gehören ihren jeweiligen Inhabern.

Es geht um echte Zahlungen: Prüfe jeden gespeicherten Auftrag, bevor du ihn an die Bank sendest. Die Software wird ohne jede Gewährleistung bereitgestellt.

## Lizenz

Veröffentlicht unter der [MIT-Lizenz](LICENSE).

## Kaffeespende ☕

Das Script spart dir Zeit? Dann freue ich mich über einen Kaffee:

**[Kaffee spendieren über PayPal](https://www.paypal.com/donate/?hosted_button_id=FDJ5UHKLA8C7A)**
