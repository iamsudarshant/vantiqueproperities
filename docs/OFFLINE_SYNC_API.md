# Offline app ↔ server sync API (v1)

*Vantique Properties, 2026-12-16. The server side lives in `apps/web/src/app/api/offline/*` and `apps/web/src/lib/offline/*`. The client side lives in `offline-app/src/sync/*`.*

Staff sign in to the offline app with their **server account** (email or mobile plus MPIN). They get the same rights as on the web:
- **Agents:** project field data, plus their own leads.
- **Editors and admins:** project field data, plus every lead.

Staff edit on phones and tablets, online or offline. Every change is queued on the device and sent when it is online. Server-side changes come back through a change feed.

## Basics

| Item | Rule |
|---|---|
| Server URL | Set in the app (Settings → Server address), for example `https://app.vantiqueproperties.com` or `http://192.168.1.20:3000` on the office LAN. All paths below are relative to it. |
| Auth | `Authorization: Bearer <token>`. The token comes from `POST /api/offline/login`. It is valid for 90 days from its last use. |
| Format | JSON (UTF-8), except the upload chunk `PUT`, which sends raw bytes. |
| CORS | `/api/offline/*` answers preflight for the app origins `https://localhost`, `capacitor://localhost` and `http://localhost` (more can be added in `OFFLINE_APP_ORIGINS`). No cookies are used. |
| Errors | `{ "error": "message for the user" }` with status 400 (invalid), 401 (token missing, expired or revoked: sign in again), 403 (role not allowed), 404, 409 (conflict) or 429 (slow down; obey `Retry-After`). |
| Money | Whole rupees as integers (`11000000` = ₹1,10,00,000). |
| Dates | `YYYY-MM-DD` for calendar dates. Timestamps are ISO 8601 in UTC (`2026-12-16T08:30:00Z`). |

## Endpoints

### `GET /api/offline/ping`
No auth. Returns `{ "ok": true, "app": "vantique-properties", "api": 1, "time": "<ISO>" }`. Use it to test the server URL in Settings and to detect that the server is reachable.

### `POST /api/offline/login`
Body: `{ "identifier": "priya@x.com" | "98765 43210", "mpin": "482913", "deviceName": "Galaxy Tab A9" }`.
- The identifier kind is detected (it is an email if it contains `@`).
- MPIN lockouts are shared with web sign-in. After 5 failed attempts the account waits at least 15 minutes, and the server answers 429 with the same generic message.
- Only active **agent, editor or admin** accounts may sign in. Buyers have no accounts.
- If the account still has a temporary MPIN, the server answers 403 `{ "error": "...", "code": "mpin_change_required" }`. The user must set their own MPIN on the website first.

Success:
```json
{ "token": "vpo_…", "expiresAt": "<ISO>",
  "user": { "id": 12, "name": "Priya Shah", "role": "agent", "email": "…", "phone": "+91…" } }
```

### `POST /api/offline/logout`
Auth. Revokes this device's token and returns `{ "ok": true }`. Admins can also revoke devices under Admin → Users.

### `GET /api/offline/me`
Auth. Returns `{ "user": {…same as login…}, "serverTime": "<ISO>" }`. Use it to check the token on start-up when online.

### `GET /api/offline/changes?after=<cursor>&limit=200`
Auth. This is the change feed of project data. `cursor` is an integer sequence number; `0` means from the beginning, and the bundled snapshot records its own cursor in `meta.json` as `changeCursor`. `limit` is 1–500 projects.

```json
{ "cursor": 4812, "more": false,
  "projects": [
    { "id": 1234, "removed": false, "index": { …IndexRow… }, "detail": { …ProjectBundle… } },
    { "id": 99, "removed": true }
  ] }
```

- Every project changed after `after` is listed once, with its **current** full data. A project that was unpublished or merged into another is returned with `removed: true`.
- Call it again with the returned `cursor` while `more` is true.
- `index` uses the same compact keys as `data/index.json` in the bundle: `id s n st t d di ta pin c u ls lat lng r pm px pc a img ini logo`. The new key `ap` is the lowest builder asking price; `pm`/`px` are the lowest/highest asking prices.
- `detail` is a **ProjectBundle**: the same object as `data/details/NNN.json` (the web app's `ProjectDetail`), plus a `staff` block:

```json
"staff": {
  "possessionDate": "2027-06-30" | null,
  "softPossessionDate": "2027-03-31" | null,
  "configurations": [
    { "id": 77, "label": "2 BHK", "configType": "standard" | "converted" | "jodi",
      "unitType": "2BHK" | null, "convertedFrom": "1.5BHK" | null, "jodiUnits": ["1BHK","2BHK"] | [],
      "customLabel": null, "carpetMin": 650, "carpetMax": 700,
      "askingPrice": 18000000 | null, "sellablePrice": 17200000 | null,
      "unitsAvailable": 4 | null, "notes": "…" | null }
  ],
  "contacts": [
    { "id": 5, "role": "sales_manager", "name": "…", "designation": "…", "phone": "+91…", "altPhone": null,
      "email": "…", "notes": null, "isPrimary": true }
  ],
  "media": [
    { "id": 301, "kind": "image" | "video" | "brochure_pdf" | "floor_plan", "role": "gallery", "title": "…",
      "url": "/uploads/…", "posterUrl": "/uploads/…" | null, "isCover": true, "status": "ready" | "processing" | "failed" }
  ],
  "updatedAt": "<ISO>"
}
```

Media URLs that start with `/uploads/` are on the server. The app loads them from `<serverUrl>/uploads/…` while online. Files bundled in the APK keep their local `media/…` path.

### `GET /api/offline/leads`
Auth. Returns the leads this user may see: agents get their own assigned leads; editors and admins get every open lead, newest first, up to 500. Phone and email are included because staff are allowed to see them.

```json
{ "leads": [
  { "id": 41, "name": "Ravi Kumar", "phone": "+91…", "email": null, "stage": "contacted", "priority": "normal",
    "projectId": 1234, "projectName": "Sky Tower", "assignedTo": 12, "nextFollowUpAt": "<ISO>" | null,
    "lastContactAt": "<ISO>" | null, "createdAt": "<ISO>" } ],
  "options": { "contactMethods": [...], "contactOutcomes": [...], "followUpTypes": [...], "budgetBands": [...], "enquiryTypes": [...] } }
```

### `POST /api/offline/sync`
Auth. Body: `{ "ops": [ Op, … ] }`, at most 100 ops, which the server applies **in order**.

```json
Op = { "opId": "uuid-v4 made on the device", "type": "<type>", "at": "<ISO time of the edit on the device>", "data": { … } }
```

Response: `{ "results": [ { "opId": "…", "ok": true, "id": 123 } | { "opId": "…", "ok": false, "error": "…", "retry": false } ] }`

**Idempotent.** The server remembers every `opId`. Re-sending an op returns the first result without applying it twice, so the app may safely resend after a timeout.

**Failures.**
- `retry: true` (server busy or database down): keep the op and send it again later.
- `retry: false` (invalid data, no permission, or the record no longer exists): show the error to the user, who can fix the data or discard the op.
- The server stops at the first `retry: true` failure and returns no results for the ops after it, so their order is kept.

**References to records created offline.** Any `…Id` field (`configId`, `contactId`, `leadId`) can be a number, or the string `"op:<opId>"` meaning "the id returned by that earlier op". The earlier op may have been in this batch or a previous one.

**Conflicts.** Last write wins. Each op is audited with the user and the device time `at`.

| type | data | result `id` | Who |
|---|---|---|---|
| `config.add` | `projectId`, `configType`, `unitType`, `convertedFrom`, `jodiUnits[]`, `customLabel`, `carpetMin`, `carpetMax`, `askingPrice`, `sellablePrice`, `unitsAvailable`, `notes` | new configuration id | agent+ |
| `config.update` | `configId` plus the same fields as `config.add` (send the full record) | configId | agent+ |
| `config.delete` | `projectId`, `configId` | configId | agent+ |
| `project.possession` | `projectId`, `possessionDate` (date or null), `softPossessionDate` (date or null) | projectId | agent+ |
| `project.location` | `projectId`, `lat`, `lng`, `accuracyM` (1–5000), `evidence` (text, for example "On-site GPS fix ±8 m") | projectId | agent+ |
| `contact.add` | `projectId`, `role`, `name`, `designation`, `phone`, `altPhone`, `email`, `notes`, `isPrimary` | contact id | agent+ |
| `contact.update` | `projectId`, `contactId` plus the fields of `contact.add` | contactId | agent+ |
| `contact.delete` | `projectId`, `contactId` | contactId | agent+ |
| `lead.create` | `name`, `phone`, `email`, `projectId` (or null), `budgetBand`, `enquiryType` (default `site_visit`), `notes`. The source is always `walk_in`; an agent's lead is assigned to that agent. | lead id | agent+ |
| `lead.contact` | `leadId`, `contactedAt` (ISO), `method`, `outcome`, `notes` | leadId | agent (own leads), editor+ |
| `followup.add` | `leadId`, `dueAt` (ISO), `type`, `notes` | follow-up id | agent (own leads), editor+ |

Validation is the same as the web forms:
- Config labels are generated from the type.
- Prices are whole rupees from 1 to 10^11.
- A sellable price needs an asking price.
- Phones are normalised to +91.
- A contact needs a phone or an email.

### Failed changes
The server remembers every opId it has seen, including failures (`ok: false, retry: false`). Sending the same opId again returns the stored result. To retry a corrected change, send it under a **new** opId and point any `op:<oldId>` references at the new one.

### Photo, video and document uploads
These use the same chunked protocol as the web, with Bearer auth, at `/api/offline/uploads`:

1. `POST /api/offline/uploads?op=start` with JSON `{ projectId, role, title, rights: "owned"|"developer_permission"|"unknown", rightsHolder, attribution, evidenceUrl, fileName, size }` returns `{ id, chunkBytes }`.
2. `PUT /api/offline/uploads?id=<id>&offset=<n>` with raw bytes of at most `chunkBytes` returns `{ received }`. A 409 with `{ received }` means: resume from `received`. A 404 means the upload session is unknown or expired (24 h): start the upload again.
3. `POST /api/offline/uploads?op=complete&id=<id>&projectId=<projectId>` returns `{ mediaId, kind, status, bytes, originalBytes }`.

The server compresses images and videos exactly as it does for web uploads. Roles are the web's photo, video and document roles (`gallery`, `elevation`, `floor_plan`, `brochure`, `price_sheet`, …).

## Device side (summary)
- **First start:** the user sets the server URL, signs in online, and sets a local 6-digit PIN for daily unlock. The bundled data is shown, and edits are allowed for agents and above.
- **Queue:** edits are saved locally at once (shown as "pending") in IndexedDB together with photo blobs. They are sent when online, whether through the "online" event, a timer every minute, or the "Sync now" button.
- **Pull:** after each push the app calls `/changes` from its saved cursor and replaces the affected projects locally. Pending local edits are re-applied on top until they are confirmed.
- **Revoked or expired token:** the app keeps the queue and asks the user to sign in again. Nothing is lost.
