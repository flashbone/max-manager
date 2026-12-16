# MAX! Manager

MAX! Manager verwaltet einen oder mehrere eQ-3 MAX! Cubes im lokalen Netzwerk. Die Live-Ansicht zeigt Räume, Geräte und Wochenprogramme. Unter **Backup & Restore** lassen sich Sicherungen pro Cube erstellen und wiederherstellen.

## Docker-Installation

### Voraussetzungen

- Docker mit dem Compose-Plugin (`docker compose version`).
- Git zum Klonen des Projekts (`git --version`).
- Die IPv4-Adressen deiner Cubes. Der Container muss sie über TCP-Port `62910` erreichen können.
- Port `8080` muss an der gewählten Adresse des Docker-Hosts frei sein.

### Erststart

1. Öffne ein Terminal auf dem Rechner, auf dem Docker läuft. Klone das Repository und wechsle in den Projektordner.

   ```sh
   git clone https://github.com/flashbone/max-manager.git
   cd max-manager
   ```

   Solange das Repository privat ist, brauchst du ein GitHub-Konto mit Zugriff. Wenn du den Quellcode bereits lokal hast, öffne direkt den Ordner mit `docker-compose.yaml`.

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

Für den Zugriff vom Handy oder einem anderen Rechner trägst du zusätzlich die IPv4-Adresse des **Docker-Hosts**, den zugehörigen HTTP-Host und den Client-Präfix in `.env` ein. Beispiel für einen Docker-Host mit der Adresse `192.0.2.10` und Clients im selben `/24`-Netz.

```dotenv
MAX_MANAGER_LAN_IP=192.0.2.10
DASHBOARD_LAN_HOST=192.0.2.10:8080
DASHBOARD_LAN_PREFIX=192.0.2.
```

Führe danach `docker compose up -d` erneut aus. Rufe das Dashboard im Heimnetz über die eingetragene Host-Adresse mit Port `8080` auf. MAX! Manager hat keine Benutzeranmeldung. Betreibe den Dienst in einem vertrauenswürdigen lokalen Netzwerk und verzichte auf eine Portfreigabe ins Internet.

### Datenverzeichnis und Übernahme einer bestehenden Installation

Standardmäßig liegen die Daten auf dem Docker-Host in `./data`. Docker bindet den Ordner im Container als `/data` ein. MAX! Manager legt die Unterordner `settings/` und `snapshots/` bei Bedarf an. Cube-Namen, Raumreihenfolgen und Sicherungen bleiben beim Neuerstellen des Containers erhalten.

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

## Sicherung wiederherstellen und Geräte anlernen

1. Öffne **Backup & Restore**, wähle beim gewünschten Cube eine Sicherung und stelle den Umfang auf **Ganzer Cube**. Klicke auf **Wiederherstellung prüfen**. Wenn alle gesicherten Geräte vorhanden sind und die Vorschau Änderungen zeigt, starte die Rücksicherung mit **Auf diesen Cube zurückspielen**. Mit **Nur Wochenpläne** beschränkst du diesen manuellen Auftrag auf die Wochenpläne.
2. Fehlen bei der Prüfung des ganzen Cubes Geräte aus der Sicherung, öffnet MAX! Manager die **Ersteinrichtung** mit der gewählten Sicherung. Du erreichst dieselbe Ansicht auch über **Geräte aus dieser Sicherung anlernen**. Klicke auf **Anlernen starten**, aktiviere den Anlernmodus am Gerät und bestätige den Zielraum über **Gerät dem Raum zuordnen**. MAX! Manager schlägt bei wiedererkannten Geräten den gesicherten Raum vor.
3. Sobald der Cube die Zuordnung aller gesicherten Geräte eines Raums bestätigt hat, reiht MAX! Manager dessen ausstehende Wochenplantage automatisch ein. Die Reihenfolge ergibt sich daraus, wann die Räume vollständig angelernt sind. Du kannst währenddessen weitere Räume einrichten. Für die übrigen Geräteeinstellungen kannst du anschließend erneut **Wiederherstellung prüfen** verwenden.

Unter **Wochenplan-Rücksicherung pro Raum** in der Ersteinrichtung siehst du, welche Räume noch auf Geräte warten und wie viele Tage der Cube bereits bestätigt hat. Ab 75 % belegtem Funkbudget oder bei weniger als fünf freien Warteschlangenplätzen wartet MAX! Manager auf Funkreserve. Die Rücksicherung läuft im Hintergrund weiter, auch wenn du das Dashboard schließt.

## Lokale Tests

Die Funktionsprüfung benötigt Node.js 24. Sie prüft den Erststart mit einem und mehreren simulierten Cubes in leeren Datenverzeichnissen sowie den Betrieb mit bestehenden Sicherungen.

```sh
node tests/max-manager-release-check.mjs
```

Wenn `MAX_MANAGER_TEST_BROWSER` auf die Chrome-Anwendung zeigt, prüft die Funktionsprüfung zusätzlich beide Erststartvarianten im Browser. Der Wiederherstellungstest klickt sich dann von der Sicherungsauswahl über das Anlernen bis zur Bestätigung der Wochenpläne pro Raum durch. Er prüft auch die Funkpause und die Übertragungsreihenfolge. GitHub Actions führt diese Tests bei Pushes und Pull Requests mit simulierten Cubes aus.

Die allgemeine Browserprüfung kann auch separat mit einem laufenden Dashboard und erreichbaren Cubes ausgeführt werden. Der optionale zweite Parameter ist der Pfad zur Chrome-Anwendung.

```sh
node tests/max-manager-ui-check.mjs http://127.0.0.1:8080 /pfad/zu/chrome
```

## Lizenz

MAX! Manager steht unter der [MIT-Lizenz](LICENSE).
