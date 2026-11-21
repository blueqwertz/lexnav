# Datenschutz in der lokalen LexNav-Web-App

Technischer Stand für den Browser-Test (W.2).

Der Browser sendet Suchbegriffe und angeforderte Dokumente an den LexNav-Server. Der Server
ruft die Rechtsquellen ab und kann abgerufene Rechtsdaten in einem gemeinsamen Cache ablegen.

Die Web-App verwendet in diesem Schritt kein Konto. Der Server hält den Suchverlauf und weitere
Sitzungsdaten im Arbeitsspeicher der Verbindung. Beim Trennen der Verbindung verwirft er sie.
Für das tägliche Anfragelimit zählt der Server Anfragen anhand eines täglich wechselnden Hashs
der IP-Adresse bzw. des IPv6-Netzes. Der Zähler liegt im Arbeitsspeicher.

Der Browser merkt sich die Bestätigung des ersten Hinweises und die Anordnung der Bereiche
im lokalen Browser-Speicher. Beim Öffnen eines Links zur Originalquelle lädt der Browser
die Website der jeweiligen Quelle direkt.
