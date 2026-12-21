# MAX! Manager v0.1.0

Die erste stabile Version verwaltet einen oder mehrere eQ-3 MAX! Cubes lokal. Docker Compose startet den Manager auch mit einem leeren Datenverzeichnis.

## Funktionsumfang

- **Live-Dashboard.** Raumtemperaturen, Betriebsmodus, Fensterkontakte, Batterien und Gerätefehler anzeigen. Solltemperatur und Modus direkt am Cube ändern.
- **Wochenprogramme und Geräteeinstellungen.** Änderungen vorab prüfen und auf ausgewählte Räume desselben Cubes übertragen.
- **Räume und Geräte verwalten.** Geräte anlernen, zuordnen, verschieben, umbenennen und entfernen. Räume anlegen und löschen.
- **Sicherung und Wiederherstellung pro Cube.** Sicherungen als JSON herunterladen und in der Vorschau aktuelle und gesicherte Werte vergleichen. Beim Anlernen aus einer Sicherung reiht der Manager die Wochenpläne vollständig angelernter Räume automatisch ein.

## Seit v0.1.0-beta.2

- **Schutz bei leeren Raummetadaten.** Die Live-Ansicht sperrt Änderungen an Räumen und Geräten. Meldet der Cube weiterhin Geräte mit bestehender oder unbekannter Raumzuordnung, werden auch Anlernen und Wiederherstellung gesperrt. Die Ersteinrichtung eines zurückgesetzten Cubes bleibt möglich.
- **Hinweise zu mehrteiligen Metadaten.** Vollständige Raum- und Gerätedaten bleiben lesbar. Das Dashboard erklärt, welche Aktionen einen einzelnen Metadatenblock voraussetzen.
- **Wiederherstellungstests.** Die Tests prüfen, dass der Auftrag nach Freigabe des Funkbudgets nur ausstehende Änderungen fortsetzt und der Abbruch keine weiteren Schreibbefehle auslöst.

## Getestet

Frische Docker-Compose-Installationen mit einem und mit zwei simulierten Cubes haben Sicherungen erstellt und einen ganzen Cube erfolgreich zurückgespielt. Ein weiterer Start mit einer Kopie vorhandener Beta-Daten bestätigte die Übernahme von Cube-Namen, Raumreihenfolge und Sicherungen. Am echten Cube wurde die Wiederherstellungsvorschau lesend geprüft.

## Installation und bekannte Grenzen

- Für den Wechsel von der Beta das vorhandene Datenverzeichnis zuerst sichern und beim ersten Start der stabilen Version eine Kopie einbinden. Pro Cube darf nur eine Manager-Instanz gleichzeitig darauf zugreifen. [Docker-Installation und Datenübernahme](https://github.com/flashbone/max-manager/blob/v0.1.0/README.md#docker-installation)
- Dauer und Fortschritt einer Rücksicherung hängen vom Funkbudget und den Geräterückmeldungen ab. Fehlende Kopplungen erfordern erneutes Anlernen. [Ablauf der Wiederherstellung](https://github.com/flashbone/max-manager/blob/v0.1.0/README.md#sicherung-wiederherstellen-und-geräte-anlernen)
- Das Dashboard besitzt keine Benutzeranmeldung. Die Standardinstallation bindet an `127.0.0.1`. Für Zugriffe im vertrauenswürdigen Heimnetz ist eine ausdrückliche LAN-Konfiguration vorgesehen. [Heimnetz-Konfiguration](https://github.com/flashbone/max-manager/blob/v0.1.0/README.md#zugriff-von-anderen-geräten-im-heimnetz)

[Fehler und Sicherheitsprobleme melden](https://github.com/flashbone/max-manager/blob/v0.1.0/README.md#fehler-und-sicherheitsprobleme-melden)
