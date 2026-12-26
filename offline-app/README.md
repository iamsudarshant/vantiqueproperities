# Vantique Offline: team app for Android and iPhone

A separate, offline copy of the Vantique project database for the sales team. It is not part of `apps/web`, and building it never changes the website or its database: `npm run data` only reads from them.

> **Team only. Do not share the APK or the iOS build outside the team.** The app contains every project (22,674 at the last export) with team-only fields, including site contacts and builder/sellable prices. No CRM leads are bundled: a signed-in user's leads are downloaded from the server and cached on the device.

## What works offline

- **Search and filters:** search by project, developer, area, RERA ID or PIN, and filter by district, status and type. You can also sort the list and show pinned projects only.
- **Project pages:** facts, configurations and prices, MahaRERA registrations, nearby projects, history, documents and approved photos.
- **Offline map:** covers the Mumbai Metropolitan Region down to street level (zoom 15), plus a zoom 0 to 7 overview of the surrounding region. Pins are clustered.
- **No network needed for viewing:** the project data, photos and map ship inside the app package.
- **Editing and sync (needs a server account):** staff sign in once with their Vantique account. They can then edit project field data and add walk-in leads, online or offline. Changes are queued on the device and sent when online (see "Server, sign-in and sync").

## PIN lock and expiry

The app holds team-only data, so it is locked.

- **First launch:** the user sets a 6-digit PIN. The app rejects weak PINs: the same digit six times (`000000`), ascending or descending runs (`123456`, `987654`), and repeated short patterns (`121212`, `123123`).
- **What is stored:** only a salted PBKDF2-SHA-256 hash of the PIN (210,000 iterations, WebCrypto), in the app's `localStorage`. The PIN itself is never stored.
- **When it asks:** every cold start, and every return to the app after more than 2 minutes in the background. Project data is not loaded until the first unlock. After a later re-lock, the screen is covered and blocked until the PIN is entered.
- **Wrong PINs:** after 5 wrong PINs in a row, the app enforces a wait of 30 seconds, then 60 s, 120 s and so on, doubling with each further wrong PIN up to 24 hours. Restarting the app does not reset the wait.
- **Forgot PIN:** "Forgot PIN?" asks for the admin's **master PIN** (see "Master PIN" below). Only when it is correct does the app clear the local PIN and ask for a new one. The sign-in, unsynced changes and data are kept. Wrong master PINs count towards the same wrong-PIN waits as the app PIN.
- **Expiry:** each build records the date it was built. **120 days** later, the app refuses to open the data and shows "This copy has expired. Ask the office for the latest app." Winding the phone's clock back does not get round this, because the app remembers the latest date it has seen. Rebuild and redistribute the APK well before a copy expires.
  - To change the number of days for one build, set `EXPIRY_DAYS` (`0` turns expiry off):
    - bash: `EXPIRY_DAYS=90 npm run apk`
    - PowerShell: `$env:EXPIRY_DAYS=90; npm run apk`
  - To change the default, edit `DEFAULT_EXPIRY_DAYS` in `vite.config.ts`.

The code is in `src/lock.ts` (screens and storage), `src/lock-core.ts` (PIN rules, wait times, expiry maths and hashing) and `src/master-pin.ts` (master PIN hash). `npm test` runs the tests in `tests/`, using Node 22's built-in test runner.

**Limits:**

- The lock stops casual access to the data from the app's screens. It does not protect the files themselves. The project data inside the APK is not encrypted, because the key would have to ship in the same APK. Anyone who has the APK file can unzip it and read `assets/public/data/`. Treat the APK file itself as team-only.
- The master PIN is a 6-digit secret that ships (hashed) in every copy. Someone with the APK and enough computing time could brute-force a 6-digit hash offline, so treat the master PIN as a convenience control, not strong security, and change it if a copy goes astray.
- Android's recent-apps screen may show a snapshot of the last screen. The app does not set `FLAG_SECURE`, which would also block screenshots.

## Master PIN

- One master PIN for every copy of the app. Only the admin knows it. It is used only to reset a forgotten app PIN.
- The app stores only a salted PBKDF2-SHA-256 hash of it (210,000 iterations) in `src/master-pin.ts`. The PIN itself is not in the source, the tests or this README.
- **To change it,** you need a new build:
  1. Run `node scripts/master-pin-hash.mjs` and type the new PIN at the hidden prompt (twice). Alternatively, set it in the `MASTER_PIN` environment variable for that one command; never pass it as a command-line argument, which would end up in shell history. In PowerShell: `$env:MASTER_PIN = Read-Host -MaskInput; node scripts/master-pin-hash.mjs; Remove-Item Env:MASTER_PIN`.
  2. Paste the printed `MASTER_PIN_RECORD` line into `src/master-pin.ts`.
  3. Rebuild and redistribute the app. Older copies keep the old master PIN until they are updated.

## Server, sign-in and sync

The contract between the app and the server is `docs/OFFLINE_SYNC_API.md`. The client side is in `src/sync/`.

**First run** (needs network): enter the server address, sign in, then set the local 6-digit app PIN. After that, the daily unlock with the app PIN works fully offline.

- **Server address** (Settings → Server address): `https://host[:port]`, or `http://` on the office Wi-Fi (for example `http://192.168.1.20:3000`). Trailing slashes are removed. "Test connection" calls `GET /api/offline/ping`. Set a build-time default with `VITE_DEFAULT_SERVER_URL` (bash: `VITE_DEFAULT_SERVER_URL=https://app.example.com npm run apk`; PowerShell: `$env:VITE_DEFAULT_SERVER_URL="https://app.example.com"; npm run apk`). Plain-http LAN servers work because `capacitor.config.ts` sets `android.allowMixedContent`, the Android manifest allows cleartext traffic, and iOS allows local networking. Use https for anything outside the office.
- **Sign-in:** the user enters the email or mobile and the 6-digit MPIN they use on the website (`POST /api/offline/login`). The app keeps the token and the user's name and role in `localStorage`, never the MPIN. If the account still has a temporary MPIN, the app says "Set your own MPIN on the website first". The header shows the user and role. The account menu has Sync now, Settings, Lock app and Sign out.
- **Sign out** revokes the device token when online and forgets the cached leads. **Unsynced changes stay on the device** (the app warns first). They are sent after the same account signs in again. Changes made by another account are listed in Settings and can be discarded.
- **Expired or revoked token** (HTTP 401 on any call): the queue is kept and the app asks the user to sign in again.
- **Rights:** agents, editors and admins can edit project field data and add walk-in leads. Agents see their own leads; editors and admins see all open leads (the server decides).

**What can be edited offline** (each edit is applied on the device at once, with a "Pending sync" badge):

- **Configurations and prices:** standard, converted (unit plus "converted from") or jodi (2–3 units) configurations, with unit types Studio to 6 BHK, Penthouse, Row house, Plot, Shop, Office, Showroom, or a custom label. You can set carpet min and max, the builder asking price, an optional sellable price (whole rupees, shown with Indian digit grouping such as 1,10,00,000), units available and notes.
- **Possession and soft-possession dates.**
- **Location:** "Use GPS" keeps the best fix for up to 15 s and stops early at ±15 m or better. Alternatively, drag the pin or tap the offline map. The edit saves lat/lng, accuracy and evidence.
- **Site contacts:** role, name, designation, phone and/or email, plus notes and a primary flag. The app shows Call, WhatsApp and email links.
- **Photos, videos and documents:** take a photo or choose files, then pick the type (photo, elevation, floor plan, brochure and so on) and a title. Files wait in IndexedDB and upload in chunks when online, resuming after interruptions. Rights are "owned".
- **Walk-in leads:** a new lead form, the "My leads" list (cached for offline use), contact logs and follow-ups. Leads created offline can take contact logs and follow-ups at once.

**Sync engine** (`src/sync/engine.ts`, rules in `queue-core.ts` and `merge.ts`):

- The queue is stored in IndexedDB (`vqo-sync`). Ops are sent in order, at most 100 per call. Editing a change that has not been sent yet rewrites the pending op where safe; otherwise the new op refers to the earlier one as `op:<opId>`.
- Sync runs when the device comes online, every 60 s while the app is open and online, and on "Sync now". `retry: true` answers are retried with backoff. `retry: false` answers go to **Settings → Sync problems**, where the user can **Retry** or **Discard** them. The server remembers every opId, so a retried or corrected change is sent under a new opId.
- After pushing, the app pulls `GET /api/offline/changes` from its saved cursor. The first pull starts from `changeCursor` in the bundled `meta.json`. Changed projects replace the bundled copy on the device, and removed projects are hidden. Pending edits are shown on top until the server confirms them.
- Settings shows the last sync time, the pending count and the upload progress. A status pill in the header shows the same, and screen readers hear changes through a polite live region.
- Media URLs that start with `/uploads/` are loaded from `<server>/uploads/…`.

## Layout

The app is checked at 360×800 and 412×915 (phones), 768×1024 (tablet portrait) and 1280×800 (tablet landscape). On phones the List, Map, Leads and Settings views are tabs. From 1000 px wide, the project list and the map sit side by side. Project pages show every section, in two columns on wide screens. Touch targets are at least 44 px, and safe-area insets are respected. Dialogs fill the screen on phones and manage focus, and the Android back button closes them.

## Folder layout

| Path | What it is |
| --- | --- |
| `src/`, `index.html` | The app (TypeScript, MapLibre). `src/lock.ts` and `src/lock-core.ts` hold the PIN lock and expiry. `src/master-pin.ts` holds the master PIN hash. |
| `src/core/` | Pure logic: money formatting and parsing, server URL checks, field-data validation, GPS fix selection. |
| `src/sync/` | Sync client: session, API calls, IndexedDB queue, op builders, coalescing and change merging (pure, tested), and the engine. |
| `src/ui/` | Screens and dialogs: sign-in, Settings, editors, leads. |
| `tests/` | Unit tests (`npm test`). |
| `scripts/master-pin-hash.mjs` | Generates a new master PIN hash. |
| `scripts/export-data.ts` | Reads the MariaDB database and writes `public/data/` and `public/media/`. It only reads. Each detail includes the `staff` block, and `meta.json` records `changeCursor` (both come from `apps/web/src/lib/offline/bundle.ts`). |
| `scripts/fetch-tiles.mjs` | Downloads the offline map tiles into `public/tiles/` from the Protomaps daily OpenStreetMap build. |
| `public/basemap/` | Map fonts and icons. |
| `android/` | Android Studio / Gradle project. |
| `ios/` | Xcode project. |
| `release/` | Signed APKs and the **signing key**. Git-ignored; back it up privately. |

`public/data`, `public/media`, `public/tiles`, `dist/`, `release/` and `android/keystore.properties` are all git-ignored on purpose, because they hold the data or secrets.

## Refreshing the data

Requirements: XAMPP MySQL running and Node 22+.

```bash
cd offline-app
npm install
npm run data     # export all projects (~2 min)
npm run tiles    # only when you want a newer map; skips tiles already on disk
```

After a refresh, rebuild Android and iOS as described below. Bump `versionCode`/`versionName` in `android/app/build.gradle` (and the version in Xcode) so phones accept the update.

## Android APK (on this Windows machine)

```bash
npm run apk
```

This builds the app, copies it into the Android project, signs a release APK and writes `release/VantiqueOffline-YYYY-MM-DD.apk`.

To install it, send the APK to the phone, open it and allow "Install unknown apps" for whichever app opened it (Files, Drive and so on).

### Signing key: back it up

The APK is signed with `release/vantique-offline.jks`. Its password is in `android/keystore.properties`.

**Keep both files somewhere safe and private** (for example a password manager). Android only installs updates signed with the same key. If you lose the key, every phone has to uninstall the app before installing a new build.

## iPhone (iPhone 16 Pro Max and other iPhones/iPads, iOS 15+)

An iOS app can only be compiled on a Mac. On the Mac:

1. Install Xcode 16 or newer and Node 22+.
2. Copy this whole `offline-app` folder to the Mac, including `public/data`, `public/media` and `public/tiles`. Alternatively, copy only `dist/` and skip the build in step 3.
3. Run:
   ```bash
   cd offline-app
   npm install
   npm run ios          # builds dist/ and copies it into ios/App/App/public
   npx cap open ios     # opens Xcode
   ```
4. In Xcode, select the **App** target, open **Signing & Capabilities** and choose your team. Change the bundle ID `com.vantiqueproperties.offline` if Apple says it is taken.
5. Install the app:
   - **One phone, for testing:** plug in the iPhone and press Run. A free Apple ID works, but the app expires after 7 days.
   - **The team:** you need an Apple Developer account ($99/year). Use **Product → Archive**, then distribute through **TestFlight** (easiest) or **Ad Hoc** (register each phone's UDID first).

The app runs full-screen on the iPhone 16 Pro Max and respects the Dynamic Island and home-indicator safe areas.

## Developing

```bash
npm run dev      # http://localhost:5173: the same app in a browser
npm test         # unit tests (lock, master PIN, money/URL/validation, queue coalescing, change merging)
```

The map reads its tiles, fonts and icons through an `offline://` protocol that maps to files bundled in the app, so the browser and the phones load them the same way.

To sync from the dev server, the web server must allow its origin: add `OFFLINE_APP_ORIGINS=http://localhost:5173` to `apps/web/.env.local` (the defaults cover only the Capacitor origins).

## Credits

- Map data © OpenStreetMap contributors (ODbL), via Protomaps.
- Project data comes from MahaRERA public records, as of the snapshot date shown in the app header.
