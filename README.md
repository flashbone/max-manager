# MAX! Manager

MAX! Manager verwaltet eQ-3 MAX! Cubes lokal. Die Live-Ansicht zeigt Räume, Geräte und Wochenprogramme. Unter **Backup & Restore** lassen sich Sicherungen pro Cube erstellen und wiederherstellen.

## Stand dieser Arbeitskopie

Dies ist der lokale Ausgangsstand für die eigenständige Version. Die beiden fest hinterlegten Cube-Adressen und die Docker-Vorgaben verwenden die Dokumentationsadressen `192.0.2.183`, `192.0.2.184` und `192.0.2.158`. Der Erststart mit einer frei konfigurierbaren Cube-Liste und ohne vorhandenen Sicherungsstand ist noch offen.

## Lokale Tests

Die Funktionsprüfung benötigt Node.js 24. Sie verwendet zwei simulierte Cubes und ein temporäres Datenverzeichnis.

```sh
node tests/max-manager-release-check.mjs
```

Die Browserprüfung benötigt ein laufendes Dashboard mit den beiden Test-Cubes und Chrome. Der optionale zweite Parameter ist der Pfad zur Chrome-Anwendung.

```sh
node tests/max-manager-ui-check.mjs http://127.0.0.1:8080 /pfad/zu/chrome
```
