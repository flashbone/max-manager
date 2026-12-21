# MAX! Manager

MAX! Manager verwaltet einen oder mehrere eQ-3 MAX! Cubes im lokalen Netzwerk. Das Dashboard liest Zustände und schreibt Änderungen direkt über die lokale TCP-Schnittstelle des Cubes. Für den Betrieb genügen Docker Compose, ein Browser und die IPv4-Adresse des Cubes.

Die erste stabile Version ist [v0.1.0](https://github.com/flashbone/max-manager/releases/tag/v0.1.0). Die Änderungen und bekannten Einschränkungen stehen in den [Release Notes zu v0.1.0](RELEASE-NOTES-v0.1.0.md).

[Fehler und Sicherheitsprobleme melden](#fehler-und-sicherheitsprobleme-melden)

## Funktionsumfang

### Live-Ansicht und Raumsteuerung

- **Cubes und Räume anzeigen.** Wechsle zwischen Cubes und einzelnen Räumen oder zeige alle Räume eines Cubes als Karten an. Cube-Namen und Raumreihenfolgen speichert MAX! Manager installationsweit. Die drei Raumdesigns und fünf Farbschemata speichert der Browser.
- **Gerätestatus prüfen.** Die Raumkarten zeigen Ist- und Solltemperatur, Betriebsmodus, Fensterkontakte, Batteriestatus und Gerätefehler. In den Gerätedetails siehst du die verfügbaren Live-Werte je Gerät, darunter bei Heizkörperthermostaten die Ventilöffnung. Fehlende Messwerte und unbekannte Zustände bleiben erkennbar. Ein Wandthermostat dient, wenn vorhanden, als Hauptgerät.
- **Temperatur und Modus ändern.** Wähle die Solltemperatur in 0,5-°C-Schritten oder schalte zwischen **Automatik** und **Manuell** um. Das Dashboard liest die Rückmeldung der Thermostate aus. Bei offenem Fenster oder unbekanntem Status eines installierten Fensterkontakts sperrt MAX! Manager eine Sollwertänderung.
- **Live-Daten auf Abruf.** Solange mindestens ein Browser die Live-Ansicht sichtbar geöffnet hat, fragt MAX! Manager die Cubes höchstens alle 30 Sekunden ab. Nach dem Schließen oder Ausblenden der letzten Live-Ansicht endet die automatische Abfrage. Die Live-Ansicht verwendet aktuelle Cube-Daten.

### Wochenprogramme und Geräteeinstellungen

- **Wochenprogramme ansehen und bearbeiten.** Öffne den Wochenplan eines Raums, bearbeite Tagespläne mit Zeitfenstern und Solltemperaturen und kopiere sie auf ausgewählte Wochentage. Änderungen oder ein kompletter Wochenplan lassen sich auf ausgewählte Räume desselben Cubes übertragen. Vor dem Schreiben zeigt MAX! Manager eine Vorschau und liest anschließend das Ergebnis zur Bestätigung aus.
- **Geräteeinstellungen pro Raum verwalten.** Je nach Gerät kannst du Komfort- und Eco-Temperatur, Sollwertgrenzen, Temperaturkorrektur, Fenster-offen-Absenkung und -Dauer, Entkalkungszeit und Ventilwerte bearbeiten. Die Vorschau zeigt die vorgesehenen Änderungen. Die Übernahme ist für den aktuellen Raum, ausgewählte Räume oder alle Räume desselben Cubes möglich.
- **Wandthermostat-Anzeige umstellen.** Wähle am Wandthermostat zwischen Anzeige der Ist- und der Solltemperatur.

### Räume, Geräte und Ersteinrichtung

- **Räume und Geräte organisieren.** Lege Räume an, ändere Raum- und Gerätenamen auf dem Cube oder verschiebe Geräte innerhalb desselben Cubes. Du kannst einzelne Geräte entfernen oder einen Raum mitsamt seinen Geräten löschen.
- **Geräte anlernen.** Starte das 60-Sekunden-Anlernfenster, prüfe unzugeordnete Geräte und weise sie einem vorhandenen oder neuen Raum zu. Beim Anlernen aus einer Sicherung schlägt MAX! Manager für wiedererkannte Geräte die gesicherten Namen und Räume vor.
- **Cube-Uhr einrichten.** Lies die Cube-Uhr aus und stelle sie in der Ersteinrichtung auf `Europe/Berlin` oder `UTC` ein. Für `Europe/Berlin` kannst du die automatische Sommerzeit wählen.
- **Gerätefehler prüfen.** Lies den Gerätestatus erneut aus und quittiere gemeldete Gerätefehler. Bei ausstehenden Rückmeldungen lassen sich die noch offenen Geräte erneut prüfen.
- **Unerreichbare Fenster- und Türkontakte entfernen.** Bei einem gemeldeten Funkfehler oder einer unbestätigten Entfernung kannst du **Entfernen erzwingen** wählen. MAX! Manager legt vorher eine Sicherung an und prüft das Ergebnis beim Cube. Für die spätere Nutzung muss der Kontakt neu angelernt werden.

### Sicherungen, Wiederherstellung und Diagnose

- **Sicherungen pro Cube verwalten.** Erstelle Sicherungen, lade sie als JSON herunter und lösche manuelle Sicherungen. Gesicherte Archivstände kannst du ansehen und miteinander vergleichen.
- **Gezielt zurückspielen.** Die Vorschau zeigt geänderte Namen und Thermostateinstellungen pro Raum und Gerät mit aktuellem und gesichertem Wert. Die Wiederherstellung kann den ganzen Cube oder einen Raum umfassen und auf Wochenpläne beschränkt werden. Beim [Anlernen aus einer Sicherung](#sicherung-wiederherstellen-und-geräte-anlernen) werden die ausstehenden Wochenplantage vollständig angelernter Räume automatisch eingereiht. Die Oberfläche zeigt den Fortschritt pro Raum, das Funkbudget und den Zeitpunkt der nächsten Prüfung. Laufende Aufträge lassen sich abbrechen.
- **Diagnoseprotokoll ansehen.** Der Reiter **Protokoll** zeigt Zustandswechsel, Verbindungsfehler, Befehle und Cube-Rückmeldungen. Die Aufbewahrung ist auf den aktuellen und den vorherigen Kalendertag begrenzt.

### Kompatibilität und Betrieb

- Zu den erkannten Gerätetypen gehören Heizkörperthermostate, Heizkörperthermostate Plus, Wandthermostate, Fensterkontakte und Eco-Taster. Verfügbare Messwerte und Einstellungen hängen vom Gerät und seinen Rückmeldungen ab.
- Bei mehreren vollständigen Raummetadatenblöcken bleiben Räume und Geräte sichtbar. Anlegen, Löschen, Umbenennen, Verschieben, Anlernen und die Display-Einstellung am Wandthermostat setzen einen Block voraus. Bei leeren Raummetadaten sperrt die Live-Ansicht Änderungen an Räumen und Geräten. Die Ersteinrichtung erlaubt das Anlernen, wenn der Cube keine Geräte mit bestehender oder unbekannter Raumzuordnung meldet.
- Eine Rücksicherung setzt die passende Cube-Identität und eine eindeutige Gerätezuordnung voraus. Fehlen Kopplungen, müssen die Geräte erneut angelernt werden. Wenn gespeicherte Wochenpläne verschiedener Thermostate eines Raums an einem Tag voneinander abweichen, zeigt die Vorschau diesen Konflikt an und überspringt den betroffenen Tag.
- Der Standardzugriff erfolgt lokal am Docker-Host. Für Geräte im Heimnetz kannst du die LAN-Bindung konfigurieren. Das Dashboard besitzt keine Benutzeranmeldung und ist für ein vertrauenswürdiges lokales Netzwerk vorgesehen.

## Docker-Installation

MAX! Manager hat keine Benutzeranmeldung. Die mitgelieferte Compose-Datei bindet den Port standardmäßig an `127.0.0.1`. Nutze die LAN-Freigabe nur in einem vertrauenswürdigen Heimnetz und lasse den Port am Internet-Router geschlossen. [Docker-Hinweise zur Portfreigabe](https://docs.docker.com/engine/network/port-publishing/)

### Voraussetzungen

- Docker mit dem Compose-Plugin (`docker compose version`).
- Git zum Klonen des Projekts (`git --version`).
- Die IPv4-Adressen deiner Cubes. Der Container muss sie über TCP-Port `62910` erreichen können.
- Port `8080` muss an der gewählten Adresse des Docker-Hosts frei sein.

### Erststart

1. Öffne ein Terminal auf dem Rechner, auf dem Docker läuft. Klone die stabile Version und wechsle in den Projektordner.

   ```sh
   git clone --branch v0.1.0 https://github.com/flashbone/max-manager.git
   cd max-manager
   ```

   Wenn du den Quellcode bereits lokal hast, öffne direkt den Ordner mit `docker-compose.yaml`.

   Kopiere dort `.env.example` nach `.env`.

   ```sh
   cp .env.example .env
   ```

   In PowerShell lautet der Befehl `Copy-Item .env.example .env`.

2. Trage in `.env` unter `MAX_MANAGER_CUBES` die tatsächliche IPv4-Adresse deines Cubes ein. Für mehrere Cubes trennst du die Adressen mit Kommas, etwa `MAX_MANAGER_CUBES=192.0.2.183,192.0.2.184`. Ersetze die Beispieladressen durch die Adressen deiner Cubes. Die Reihenfolge bestimmt die Auswahl im Dashboard.

3. Prüfe die Compose-Konfiguration und starte den Dienst.

   ```sh
   docker compose config --quiet
   docker compose up -d
   docker compose ps
   ```

4. Öffne auf dem Docker-Host [http://127.0.0.1:8080](http://127.0.0.1:8080). Diese Adresse verweist immer auf den Rechner, auf dem der Browser läuft.

   Wenn Docker auf einer VM oder einem Server ohne Browser läuft, öffne auf deinem eigenen Rechner ein Terminal und leite den Port per SSH weiter. Ersetze `BENUTZER` und `DOCKER-HOST` durch deinen SSH-Benutzernamen und die Adresse des Docker-Hosts.

   ```sh
   ssh -N -L 127.0.0.1:8080:127.0.0.1:8080 BENUTZER@DOCKER-HOST
   ```

   Lass die Verbindung offen und rufe [http://127.0.0.1:8080](http://127.0.0.1:8080) im Browser auf deinem Rechner auf. Für dauerhaften Zugriff von mehreren Geräten kannst du den [Heimnetzzugriff](#zugriff-von-anderen-geräten-im-heimnetz) konfigurieren.

   Unter **Live** erscheinen die Geräte der erreichbaren Cubes. Unter **Ersteinrichtung** kannst du die Uhr auslesen und Geräte anlernen. Die erste Sicherung legst du unter **Backup & Restore → Cube sichern** an. Beim Erststart genügt ein leeres Datenverzeichnis.

### Zugriff von anderen Geräten im Heimnetz

Für den Zugriff vom Handy oder einem anderen Rechner setzt du in `.env` alle drei Werte. `MAX_MANAGER_LAN_IP` ist die konkrete IPv4-Adresse des **Docker-Hosts**. `DASHBOARD_LAN_HOST` enthält dieselbe Adresse mit Port `8080`. `DASHBOARD_LAN_PREFIX` besteht aus den ersten drei Abschnitten der IPv4-Adresse mit abschließendem Punkt. Damit ist der Zugriff auf Clients im selben `/24`-Netz ausgelegt.

Für einen Docker-Host mit der Adresse `192.0.2.10` sieht das so aus.

```dotenv
MAX_MANAGER_LAN_IP=192.0.2.10
DASHBOARD_LAN_HOST=192.0.2.10:8080
DASHBOARD_LAN_PREFIX=192.0.2.
```

MAX! Manager prüft die Werte beim Start. Bei fehlenden oder widersprüchlichen Angaben und bei einer Bindung an `0.0.0.0` startet der Dienst nicht. Die Fehlermeldung findest du mit `docker compose logs --tail 60 max-manager`. Für lokalen Zugriff oder einen SSH-Tunnel lass die drei Variablen leer.

Führe nach einer Änderung `docker compose up -d` erneut aus. Rufe das Dashboard im Heimnetz über die eingetragene IPv4-Adresse mit Port `8080` auf.

### Datenverzeichnis und Übernahme einer bestehenden Installation

Standardmäßig liegen die Daten auf dem Docker-Host in `./data`. Docker bindet den Ordner im Container als `/data` ein. MAX! Manager legt die Unterordner `settings/` und `snapshots/` bei Bedarf an. Cube-Namen, Raumreihenfolgen und Sicherungen bleiben beim Neuerstellen des Containers erhalten.

Für einen späteren Umzug oder eine Wiederherstellung auf einem neuen Docker-Host sichere das gesamte Datenverzeichnis. Die heruntergeladene JSON-Datei enthält die Daten der ausgewählten Cube-Sicherung. Die Sicherungsliste einer neuen Installation übernimmt ihre Einträge aus dem eingebundenen Datenverzeichnis.

Für einen anderen Speicherort setze `MAX_MANAGER_DATA_DIR` in `.env` auf den gewünschten Pfad auf dem Docker-Host. Zur Übernahme einer bestehenden Installation verwendest du eine Kopie ihres Datenverzeichnisses mit `settings/`, `snapshots/` und gegebenenfalls den Dateien `max-inventory.json` und `max-schedules.json` auf der obersten Ebene. Verwende dieselben Cube-Adressen wie zuvor. Prüfe nach dem Start die Cube-Namen, Raumreihenfolgen und die Sicherungsliste unter **Backup & Restore**.

Lass vor einem Wechsel laufende Rücksicherungen abschließen. Stoppe vor dem Start der neuen Instanz den bisherigen MAX! Manager, wenn beide dieselben Cubes ansprechen würden. Für einen Test auf demselben Docker-Host verwende einen eigenen Projektordner. Docker Compose benennt den Container anhand des Projekts.

### Diagnose

Der Reiter **Protokoll** zeigt Zustandswechsel der Cubes, Verbindungsfehler und gesendete Befehle. Anhand der Zeitstempel lässt sich eingrenzen, wann ein Cube zuletzt Raumdaten geliefert hat. Der Reiter verwendet die bereits aufgezeichneten Daten und löst selbst keine Cube-Abfrage aus.

MAX! Manager speichert das Protokoll im Unterordner `settings` des Datenverzeichnisses. Es bleiben der aktuelle und der vorherige Kalendertag in der Zeitzone Europe/Berlin erhalten, mit höchstens 128 KiB pro Tagesdatei. Bei Erreichen der Grenze werden die ältesten Einträge des Tages entfernt.

```sh
docker compose ps
docker compose logs --tail 60 max-manager
```

- **Dashboard nicht erreichbar:** Prüfe den Containerstatus und ob Port `8080` am Docker-Host frei ist. Beim Zugriff aus dem Heimnetz müssen die Adresse im Browser und `DASHBOARD_LAN_HOST` übereinstimmen.
- **Cube liefert keine Live-Daten:** Prüfe die IP-Adresse, die Erreichbarkeit auf TCP-Port `62910` und ob eine andere MAX!-Anwendung den Cube gerade abfragt.

#### Fenster- oder Türkontakt mit Funkfehler neu anlernen

1. Öffne unter **Live** den betroffenen Raum, klappe **Geräte anzeigen** auf und suche den Kontakt. Wenn der Funkfehler nach dem Öffnen und Schließen bestehen bleibt, versuche **Vom Cube entfernen**.
2. Bei einem gemeldeten Funkverbindungsfehler oder einer unbestätigten Entfernung bietet MAX! Manager **Entfernen erzwingen** an. Bestätige diese Aktion, um die Kopplung aus dem Cube zu löschen. MAX! Manager legt vorher eine Sicherung an und prüft beim erneuten Auslesen, ob der Kontakt aus dem Cube verschwunden ist.
3. Sobald die Entfernung bestätigt ist, öffne **Ersteinrichtung**, wähle den Cube und klicke auf **Anlernen starten**. Aktiviere den Anlernmodus am Kontakt, wähle seinen Raum und bestätige mit **Gerät dem Raum zuordnen**. Öffne und schließe den Kontakt und kontrolliere den neuen Fensterstatus unter **Live**.

## Sicherung wiederherstellen und Geräte anlernen

1. Öffne **Backup & Restore**, wähle beim gewünschten Cube eine Sicherung und stelle den Umfang auf **Ganzer Cube**. Klicke auf **Wiederherstellung prüfen**. Wenn alle gesicherten Geräte vorhanden sind und die Vorschau Änderungen zeigt, starte die Rücksicherung mit **Auf diesen Cube zurückspielen**. Mit **Nur Wochenpläne** beschränkst du diesen manuellen Auftrag auf die Wochenpläne.
2. Fehlen bei der Prüfung des ganzen Cubes Geräte aus der Sicherung, öffnet MAX! Manager die **Ersteinrichtung** mit der gewählten Sicherung. Du erreichst dieselbe Ansicht auch über **Geräte aus dieser Sicherung anlernen**. Klicke auf **Anlernen starten**, aktiviere den Anlernmodus am Gerät und bestätige den Zielraum über **Gerät dem Raum zuordnen**. MAX! Manager schlägt bei wiedererkannten Geräten den gesicherten Raum vor.
3. Sobald der Cube die Zuordnung aller gesicherten Geräte eines Raums bestätigt hat, reiht MAX! Manager dessen ausstehende Wochenplantage automatisch ein. Die Reihenfolge ergibt sich daraus, wann die Räume vollständig angelernt sind. Du kannst währenddessen weitere Räume einrichten. Für die übrigen Geräteeinstellungen kannst du anschließend erneut **Wiederherstellung prüfen** verwenden.

Unter **Wochenplan-Rücksicherung pro Raum** in der Ersteinrichtung siehst du, welche Räume noch auf Geräte warten und wie viele Tage der Cube bereits bestätigt hat. Ab 75 % belegtem Funkbudget oder bei weniger als fünf freien Warteschlangenplätzen wartet MAX! Manager auf Funkreserve. Die Rücksicherung läuft im Hintergrund weiter, auch wenn du das Dashboard schließt.

### Änderungen in der Vorschau prüfen

**Wiederherstellung prüfen** liest den Cube aus und vergleicht ihn mit der gewählten Sicherung. Die Tabelle zeigt pro Raum und Gerät nur die Namen und Thermostateinstellungen, die sich ändern würden. Unter **Aktuell** steht der Wert vom Cube, unter **Gesichert** der Wert aus der Sicherung.

Abweichende Wochenpläne erscheinen mit den betroffenen Wochentagen. Wenn du **Nur Wochenpläne** auswählst, beschränkt sich die Vorschau auf diese. Bei einer Vorschau allein wird nichts zurückgespielt.

## Kommandozeilenwerkzeuge

Die Werkzeuge laufen lokal mit Node.js 24. Für die Beispiele gelten das Standard-Datenverzeichnis `./data` und die Cube-Adressen aus `.env`.

| Werkzeug | Funktion |
| --- | --- |
| `refresh-snapshot.mjs` | Liest die konfigurierten Cubes mit `--capture` aus oder verarbeitet mit `--from-file` ein vorhandenes Rohdatenarchiv. Erstellt daraus einen Archivstand mit Rohdaten, Inventar und Wochenplänen. |
| `activate-snapshot.mjs` | Wählt einen vorhandenen Archivstand als aktive Sicherung. |
| `decode-inventory.mjs`, `decode-schedules.mjs` | Erzeugen aus einem Rohdatenarchiv lesbare JSON-Dateien für Inventar und Wochenpläne. |
| `export-dashboard-data.mjs` | Erstellt aus zusammengehörigen Inventar- und Wochenplanexporten die Datei `dashboard-data.js` für die Offline-Ansicht von `dashboard.html`. |
| `export-mqtt.mjs` | Gibt Home-Assistant-MQTT-Nachrichten für den Gerätestand einer Sicherung als JSON auf der Standardausgabe aus. |
| `set-room-temperature.mjs` | Liest den Raumstatus oder setzt Solltemperatur beziehungsweise Modus am Cube. Das Skript benötigt die zugehörige Cube-Identität. |

```sh
node --env-file=.env refresh-snapshot.mjs --capture ./data/snapshots
node export-mqtt.mjs ./max-inventory.json
```

## Lokale Tests

Die Funktionsprüfung benötigt Node.js 24. Sie prüft den Erststart mit einem und mehreren simulierten Cubes in leeren Datenverzeichnissen sowie den Betrieb mit bestehenden Sicherungen.

```sh
node tests/max-manager-release-check.mjs
```

Wenn `MAX_MANAGER_TEST_BROWSER` auf die Chrome-Anwendung zeigt, prüft die Funktionsprüfung zusätzlich beide Erststartvarianten im Browser. Der Wiederherstellungstest klickt sich dann von der Sicherungsauswahl über das Anlernen bis zur Bestätigung der Wochenpläne pro Raum durch. Er prüft auch die Funkpause und die Übertragungsreihenfolge. GitHub Actions führt diese Tests bei Pushes und Pull Requests mit simulierten Cubes aus. Beim Push eines Tags werden die Tests übersprungen, wenn derselbe Commit diesen Workflow nach einem Push auf `main` bereits erfolgreich durchlaufen hat.

Die allgemeine Browserprüfung kann auch separat mit einem laufenden Dashboard und erreichbaren Cubes ausgeführt werden. Der optionale zweite Parameter ist der Pfad zur Chrome-Anwendung.

```sh
node tests/max-manager-ui-check.mjs http://127.0.0.1:8080 /pfad/zu/chrome
```

## Fehler und Sicherheitsprobleme melden

- **Fehler** meldest du mit der [Fehlerbericht-Vorlage auf GitHub](https://github.com/flashbone/max-manager/issues/new?template=fehlerbericht.yml). Gib die Version und die Schritte an, mit denen sich das Problem nachvollziehen lässt.
- **Sicherheitsprobleme** meldest du vertraulich über den in [SECURITY.md](SECURITY.md) beschriebenen Weg.

Teile bei Bedarf bereinigte Protokollauszüge oder Screenshots. Entferne vorher IP-Adressen, Seriennummern, persönliche Raum- oder Gerätenamen und Zugangsdaten. Sicherungen und `.env`-Dateien enthalten private Daten und gehören in einen vertraulichen Austausch.

## Lizenz

MAX! Manager steht unter der [MIT-Lizenz](LICENSE).
