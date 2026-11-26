# Datenschutz in der lokalen LexNav-Web-App

Technischer Stand für den lokalen Browser-Test (W.4).

Der Browser sendet Suchbegriffe und angeforderte Dokumente an den LexNav-Server. Der Server
ruft die Rechtsquellen ab und kann abgerufene Rechtsdaten in einem gemeinsamen Cache ablegen.

Bei Gastzugriff hält der Server den Suchverlauf und weitere
Sitzungsdaten im Arbeitsspeicher der Verbindung. Beim Trennen der Verbindung verwirft er sie.
Für das tägliche Anfragelimit zählt der Server Anfragen anhand eines täglich wechselnden Hashs
der IP-Adresse bzw. des IPv6-Netzes. Der Zähler liegt im Arbeitsspeicher.

Der Browser merkt sich die Bestätigung des ersten Hinweises und die Anordnung der Bereiche
im lokalen Browser-Speicher. Für das Offline-Lesen speichert die Web-App dort außerdem bis zu
zehn zuletzt angezeigte öffentliche Rechtsdokumente. Die gespeicherten Kopien enthalten den
öffentlichen Text und seine Quellenangabe. Sie bleiben nach der Abmeldung im selben
Browserprofil verfügbar und lassen sich über die Website-Daten des Browsers löschen.
Beim Öffnen eines Links zur Originalquelle lädt der Browser die Website der jeweiligen Quelle direkt.

Für ein freiwilliges Testkonto speichert LexNav die E-Mail-Adresse, den Zeitpunkt der Zustimmung
und die Versionen der lokalen Nutzungsbedingungen und Datenschutzinformationen. Der konfigurierte
Mail-Empfänger erhält die E-Mail-Adresse und den Anmeldelink. Der Link gilt 15 Minuten.
Der notwendige Sitzungscookie läuft nach 30 Tagen Inaktivität ab. LexNav speichert serverseitig
nur Hashwerte der Anmelde- und Sitzungstoken.

Markierungen, Projekte, Watchlist, Verlauf und Einstellungen werden je Konto gespeichert.
Im Kontomenü kannst du die Nutzerdaten exportieren, dich abmelden und dein Konto mit seinen
gespeicherten Nutzerdaten löschen.

Der Server schreibt Betriebsprotokolle ohne Suchbegriffe, Dokumentinhalte oder Kontodaten
(nur Fehlerklassen, Quellenstatus und Zähler). Sie liegen im Systemprotokoll des Servers und
werden automatisch gelöscht: Einträge sind nach 30 Tagen zur Löschung vorgesehen und spätestens
nach 37 Tagen entfernt (Rotation in Wochenschritten); eine Kopie im Syslog des Servers rotiert
spätestens nach 35 Tagen aus. Zugriff hat nur der Betrieb.
