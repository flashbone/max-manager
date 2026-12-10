# MAX! Manager

MAX! Manager verwaltet eQ-3 MAX! Cubes lokal. Die Live-Ansicht zeigt Räume, Geräte und Wochenprogramme. Unter **Backup & Restore** lassen sich Sicherungen pro Cube erstellen und wiederherstellen.

## Erststart

1. Kopiere `.env.example` nach `.env` und trage in `MAX_MANAGER_CUBES` die IPv4-Adresse deines Cubes ein. Für mehrere Cubes trenne die Adressen mit Kommas. Die Reihenfolge bestimmt die Auswahl im Dashboard.
2. Starte MAX! Manager mit `docker compose up -d`. Auf dem Docker-Host ist das Dashboard unter `http://127.0.0.1:8080` erreichbar.
3. Öffne **Live**, um die Daten der konfigurierten Cubes zu sehen. Bei Bedarf stellst du unter **Ersteinrichtung** die Uhr ein oder lernst Geräte an. Deine erste Sicherung erstellst du unter **Backup & Restore**.

MAX! Manager legt beim Start `settings/` und `snapshots/` im Datenverzeichnis an. Bei der ersten Verbindung speichert er die Geräteidentität des Cubes und prüft sie bei späteren Verbindungen. Das Datenverzeichnis liegt bei Docker standardmäßig unter `./data`. Mit `MAX_MANAGER_DATA_DIR` in der `.env` kannst du einen anderen Ordner einbinden, etwa einen Ordner mit vorhandenen Sicherungen und Einstellungen.

Für den Zugriff im Heimnetz kannst du `MAX_MANAGER_LAN_IP` auf die IPv4-Adresse des Docker-Hosts setzen. Trage dann dieselbe Adresse mit Port 8080 in `DASHBOARD_LAN_HOST` und den Netzpräfix des Heimnetzes inklusive abschließendem Punkt in `DASHBOARD_LAN_PREFIX` ein. MAX! Manager ist für ein vertrauenswürdiges lokales Netzwerk vorgesehen.

## Lokale Tests

Die Funktionsprüfung benötigt Node.js 24. Sie prüft den Erststart mit einem und mehreren simulierten Cubes in leeren Datenverzeichnissen sowie den Betrieb mit bestehenden Sicherungen.

```sh
node tests/max-manager-release-check.mjs
```

Wenn `MAX_MANAGER_TEST_BROWSER` auf die Chrome-Anwendung zeigt, führt die Funktionsprüfung zusätzlich Browsertests mit beiden Erststartvarianten aus. Die Browserprüfung kann auch separat mit einem laufenden Dashboard und erreichbaren Cubes ausgeführt werden. Der optionale zweite Parameter ist der Pfad zur Chrome-Anwendung.

```sh
node tests/max-manager-ui-check.mjs http://127.0.0.1:8080 /pfad/zu/chrome
```
