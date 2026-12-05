# Lernheld – Lern- und Belohnungs-PWA

Installierbare Web-App (iPhone/iPad, Android, PC) ohne App Store. Das Kind erfasst Lernzeit mit Timer,
dokumentiert sie mit Fotos und reicht Schulleistungen ein; die Eltern prüfen, geben Punkte frei und
bestätigen tatsächlich erfolgte Auszahlungen. 1.000 Punkte = 10 €.

## Aufbau

| Teil | Technik | Ort |
|---|---|---|
| Oberfläche | Vanilla-JS-PWA ohne Build-Schritt (wie „Bildschirmzeit“), Service Worker, IndexedDB | `app/` |
| Hosting | GitHub Pages über GitHub Action (erzeugt `js/config.js` aus Repository-Variablen) | `.github/workflows/pages.yml` |
| Anmeldung, Datenbank, Dateien | Supabase (Auth, Postgres mit Row-Level-Security, privater Storage-Bucket) | `supabase/migrations/` |
| Kontenverwaltung | Supabase Edge Function `family-admin` (Kinderkonto ohne E-Mail, Passwort zurücksetzen, 2. Elternteil) | `supabase/functions/family-admin/` |

**Sicherheitsprinzip:** Clients dürfen Tabellen nur *lesen* (RLS: nur eigene Familie, Kinder nur eigene Daten).
Jede Änderung läuft über serverseitige Funktionen (`public.*` RPC, `SECURITY DEFINER`), die Rolle, Familie und
Status prüfen. Interne Buchungsfunktionen liegen im nicht erreichbaren Schema `lh_private`. Fotos liegen im
privaten Bucket `proofs/<familie>/<kind>/…`, Zugriff nur über kurzlebige signierte URLs (1 h); Dateityp und
-größe (max. 6 MB, JPEG/PNG/WebP, bei Leistungen auch PDF) prüft der Server.

**Punkte & Zeit:** Aktive Lernzeit wird aus serverseitig bestätigten Zeitpunkten (Start/Pause/Weiter/Stopp)
berechnet; der Sekundentakt ist nur Anzeige. Bestätigte Sekunden laufen in ein Restzeit-Konto: je volle
1.200 s entstehen 25 Punkte, der Rest bleibt erhalten – ohne Obergrenze. Buchungen stehen im Journal
(`ledger`, ganze Punkte = Cent), Guthaben/Reservierungen werden in derselben Transaktion mit Zeilensperre
geändert; eindeutige Schlüssel verhindern Doppelbuchungen. Regeländerungen sind versioniert und bewerten
Zusagen und Restzeit nie schlechter.

## Einrichtung (einmalig)

### 1. Supabase-Projekt
1. Auf https://supabase.com ein kostenloses Projekt anlegen (Region z. B. Frankfurt).
2. **Authentication → Sign In / Providers → Email**: aktiviert lassen. „Confirm email“ kann an bleiben
   (Eltern bestätigen dann ihre Adresse); Kinderkonten werden ohne E-Mail-Versand angelegt.
3. Lokal im Projektordner (Node.js vorhanden):
   ```
   npm install
   npx supabase login
   npx supabase link --project-ref <PROJECT-REF>
   npx supabase db push                       # Tabellen, Regeln, Funktionen, Bucket
   npx supabase functions deploy family-admin --no-verify-jwt
   npx supabase secrets set ALLOWED_ORIGINS=https://<benutzer>.github.io
   ```
   (`--no-verify-jwt`: die Funktion prüft die Sitzung selbst; `SUPABASE_URL` und der Service-Schlüssel
   stehen Edge Functions automatisch zur Verfügung und gehören nie in den Quellcode.)
4. **Authentication → URL Configuration → Site URL**: die GitHub-Pages-Adresse eintragen.

### 2. GitHub Pages
1. Neues Repository (z. B. `lernheld`) anlegen und diesen Ordner pushen.
2. **Settings → Secrets and variables → Actions → Variables**:
   `SUPABASE_URL` (Project Settings → API → URL) und `SUPABASE_PUBLISHABLE_KEY`
   (Publishable/anon key – für Browser bestimmt, kein Geheimnis).
3. **Settings → Pages → Source: GitHub Actions**. Jeder Push auf `main` veröffentlicht die App unter
   `https://<benutzer>.github.io/lernheld/`.

### 3. Erste Schritte in der App
1. Seite öffnen → **Neu einrichten** → Eltern-E-Mail + Passwort → Familie benennen.
2. **Mehr → Kinderkonto anlegen** (Name, Benutzername, Passwort). Dabei werden die zehn Prüfungstermine
   aus den Untis-Screenshots genau einmal übernommen.
3. Empfohlen: danach in Supabase **Authentication → „Allow new users to sign up“ ausschalten**. Kinder- und
   weitere Elternkonten legt die App über die Edge Function an – das funktioniert weiterhin.
4. Auf dem Gerät des Kindes anmelden („Ich bin das Kind“) und installieren:
   iPhone/iPad: Safari → Teilen → „Zum Home-Bildschirm“; Android: Chrome-Menü → „App installieren“.

## Lokale Entwicklung & Tests

Voraussetzung: Docker Desktop.
```
npm install
npm run db:start            # lokale Supabase-Instanz
npm run functions:serve     # zweites Terminal: Edge Function
npm run config:local        # schreibt app/js/config.js für die lokale Instanz
npm run serve               # http://localhost:5173
npm test                    # Unit-Tests (Datum, Punkte, Timer, Planung)
npm run test:server         # Integrationstests gegen die lokale Instanz (Prüffälle 1–15)
node tools/demo-seed.mjs    # Testfamilie; Zugänge in .local/demo-accounts.json (nicht eingecheckt)
```

Bei App-Änderungen `VERSION` in `app/sw.js` erhöhen und neue Dateien in `ASSETS` eintragen.
Datenbankänderungen als **neue** Datei in `supabase/migrations/` anlegen und mit `npx supabase db push` ausrollen.

## Grenzen dieser Version (bewusst)
- **Erinnerungen** erscheinen beim Öffnen der App (Lernbeginn, Aufgaben des Tages, Tag vor der Prüfung).
  Keine Push-Nachrichten: Web-Push auf iOS geht nur bei installierter App ab iOS 16.4 und bräuchte einen
  Push-Server mit Zeitplan. Es wird keine Benachrichtigungsberechtigung angefragt.
- **Pausenvorschlag** nach 20 min nur bei geöffneter App; der Timer selbst läuft auch bei gesperrtem Display
  korrekt weiter, weil er aus Zeitpunkten rechnet.
- **Offline:** laufende Einheit, Start/Pause/Stopp und Foto-Entwürfe bleiben auf dem Gerät und werden beim
  nächsten Öffnen mit Verbindung übertragen (als „Offline erfasst“ markiert). Einreichen, Freigaben und
  Auszahlungsanfragen brauchen eine Serververbindung.
- Keine Untis-Synchronisation, keine KI-Bewertung, keine Bank-/Zahlungsanbindung, keine Rangliste, keine Serien.
