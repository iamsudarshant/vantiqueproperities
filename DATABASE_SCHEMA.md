# Database Schema

**Engine:** MySQL 8.0+ or MariaDB 10.4+ (InnoDB, utf8mb4). Local development uses XAMPP MariaDB 10.4, with no Docker.
**Source of truth:** the SQL files in [db/migrations/](db/migrations/), applied with `npm run db:migrate` (run from `apps/web`). This document explains the design. If the two ever disagree, the migrations win.

| Migration | Contents |
|---|---|
| `001_core_schema.sql` | All tables below |
| `002_reference_data.sql` | Sources (AskRera CC BY 4.0, OSM, OpenFreeMap, admin entry), MMR region, 5 districts, Navi Mumbai market zone, raw district mappings. **No project records.** |
| `003_geo_talukas.sql` | Mumbai City ward groups, talukas for Mumbai Suburban / Thane / Palghar / Raigad (MMR talukas), raw-string → area mappings (incl. `CTSO …` variants), Navi Mumbai zone membership, and the `navi_mumbai_pincode_rules` table (indicative, admin-editable) |
| `004_project_seed_rera.sql` | `projects.seed_rera_id` (unique): the registration a project record was created from |
| `005_location_candidates.sql` | `location_candidates`: proposed pins from OSM name matches / geocoders with score, evidence and status (pending / approved / rejected / superseded). Never public until approved |
| `006_infra_layers.sql` | Wikidata source (CC0) and infrastructure layers: `metro_station`, `rail_station`, `airport` |
| `007_highway_layer.sql` | `infra_features.props_json` (JSON attributes without a column: road `ref`, OSM `highway` class, member `osm_ways`) and the `highway` line layer ("Highways & expressways", OSM source). Its features are LineStrings loaded by `npm run geo:highways` |
| `008_list_indexes.sql` | Project-list indexes: `rera_registrations(project_id, registration_date, rera_id)` (covering index for the per-project RERA-ID list / registration dates), `projects(is_published, latest_completion)`, `projects(is_published, total_units)` |
| `009_ai_conversation_owner.sql` | `ai_conversations.client_hash`: anonymous assistant conversations are bound to a keyed hash of the client IP, so a sequential conversation id alone cannot be used to read someone else's conversation |
| `010_enrichment_sites_facts.sql` | Developer-website enrichment (Phase 8): sources `developer_site` and `nominatim`; `developer_sites` (official sites, admin-added with evidence), `developer_site_entities`, `fact_candidates` (extracted facts awaiting editor review; nothing public until approved) |
| `011_rera_profile_pipeline.sql` | Multi-agent RERA enrichment model. `field_provenance` gains `confidence_score` (0–1), `extraction_method`, `source_name`. New: `source_registry` (per-source access policy: automated / manual_only / licensed_only / blocked_captcha / blocked_auth / policy_excluded, seeded for AskRera, MahaRERA, MCA, courts, portals, OSM, Wikidata, IGR); regulatory detail `rera_project_details`, `rera_buildings`, `rera_unit_types`, `rera_parking`, `rera_professionals`, `rera_agents`; promoter fields on `developers` / `developer_groups`, `promoter_projects`, `directors` + `promoter_directors` (public regulatory data only), `promoter_charges`; `litigation`; `rera_documents`, `qpr`; `market_listings` (licensed feed / manual only), `location_context`, `ready_reckoner_rates`, `igr_transactions`; `conflict_log` (MahaRERA wins), `record_history`, `pipeline_batches`, `pipeline_jobs`, `raw_evidence`, `project_quality`. **`media_assets`**: new rights `official_regulatory`, `official_builder`, `third_party_reference_only`, kind `logo`, `asset_type`, `developer_id`, `phash`, `display_approved`; `is_public` is regenerated so official assets are public only when `display_approved = 1`, and `third_party_reference_only` / `link_only` / `unknown` never |

| `012`–`031` | Pipeline orchestrator, entity resolution, RERA profile capture, sources review, media pipeline, market data, monitoring, legal records, brand links, MPIN, admin jobs, due diligence, area rank, developer mapping, site content, explore indexes, builders. Not summarised here yet; read the file headers in [db/migrations/](db/migrations/) |
| `032_crm.sql` | Sales CRM (2026-11-23). New: `buyers`, `buyer_projects`, `lead_stage_history`, `lead_contacts`, `lead_follow_ups`, `site_visits`, `lead_negotiations`, `lead_closings`, `lead_closing_documents`, `notifications`. Extends `enquiries` (a lead is an enquiry) with stage, priority, source, follow-up and soft-delete columns, and adds `enquiry_events ix_ee_enquiry_time`. Backfills stage, `lead_source`, one stage-history row per enquiry, and buyers from existing non-spam enquiries. Rollback: [db/rollback/032_crm_down.sql](db/rollback/032_crm_down.sql) |
| `033_security.sql` | Security and anti-scraping (2026-11-23): `security_events`, `ip_blocks`, `security_settings` (defaults inserted with `INSERT IGNORE`; `auto_block_enabled = 0`, i.e. log-only). Rollback: [db/rollback/033_security_down.sql](db/rollback/033_security_down.sql) |
| `034_public_access.sql` | Admin-controlled public access on the project page (2026-11-23): `public_access_rules`. Rollback: [db/rollback/034_public_access_down.sql](db/rollback/034_public_access_down.sql) |
| `035_crm_email_link.sql` | Data-only catch-up for the 032 buyer backfill: links enquiries that have no valid E.164 phone to the buyer with the same email, and adds the missing `buyer_projects` rows. Fills only `buyer_id IS NULL`; deletes nothing. No rollback file (see its header) |
| `036_security_blocks.sql` | Auto-block on with 30-minute blocks (2026-11-24): new `security_block_incidents`; settings `auto_block_minutes = 30` and `auto_block_loopback = 0`; sets `auto_block_enabled = 1` only while it still holds the untouched 033 default (`updated_by IS NULL`). Rollback: [db/rollback/036_security_blocks_down.sql](db/rollback/036_security_blocks_down.sql) (drops the incidents table; resets only untouched settings) |
| `037_media_sources.sql` | Project images from trusted sources (2026-11-24): `media_source_runs`, `media_source_candidates`, and 7 `source_registry` rows (`media_developer_site`, `media_developer_youtube`, `media_brochure_pdf`, `media_wikimedia_commons`, `media_openverse`, `media_mapillary`, `media_maharera_photos`). Rollback: [db/rollback/037_media_sources_down.sql](db/rollback/037_media_sources_down.sql) (drops the two tables and the 7 registry rows; stored `media_assets` are kept) |
| `038_project_views.sql` | Per-project visitor analytics (2026-11-24): `project_view_daily` and `project_view_seen`. No IP addresses or User-Agents are stored. Rollback: [db/rollback/038_project_views_down.sql](db/rollback/038_project_views_down.sql) |

Project data is loaded by the **importer** (Phase 2), not by migrations: `npm run import:maharera -- <csv>` or Admin → Imports.

## Design rules

- **Keys:** `BIGINT UNSIGNED AUTO_INCREMENT` surrogate keys. Public URLs use `slug`. RERA registrations use their natural key `rera_id`.
- **Time:** every connection runs with `time_zone = '+00:00'`, so all `DATETIME` values are UTC.
- **JSON:** stored in `LONGTEXT` columns with a `JSON_VALID` check (MariaDB 10.4 compatible).
- **Spatial:** coordinates are stored as lon/lat (SRID 4326). InnoDB spatial indexes require `NOT NULL` geometry, so spatial data lives in side tables:
  - `project_locations(project_id, geom POINT NOT NULL, SPATIAL KEY)`. A row exists only when a location is verified or geocoded.
  - `geo_boundaries(area_id, boundary GEOMETRY NOT NULL, SPATIAL KEY)`.
  - `infra_features.geom` (NOT NULL, SPATIAL KEY). Point layers (stations, airports) hold POINTs; the `highway` layer holds LINESTRINGs. "Nearby" distances use point layers only (`ST_Distance_Sphere` is point-only on MariaDB).
  - `projects.lat/lng` duplicates the point for simple bbox queries. A **CHECK constraint** forbids coordinates on `pending` projects and forces any coordinates to fall within the MMR envelope (lat 18.0–20.5, lng 72.0–74.0).
  - Distances use `ST_Distance_Sphere`.
- **Access control:** MySQL has no row-level security. Every query goes through server-side code that checks the role (`user < agent < editor < admin`). In production the web app connects as a DML-only database user (no DDL). Migrations run under a separate privileged user.
- **Provenance:** each core record carries `primary_source_id`, `confidence` and `last_verified_at`. Individual facts get `field_provenance` rows (value, source, source_ref/URL, retrieved_at, verified_at, confidence, is_current).
- **Overwrite rule:** an incoming value replaces the current one only if its confidence rank is ≥ the current one (verified > indicative > estimated > unavailable). Otherwise it is stored with `is_current = 0` and a `data_conflicts` row is opened for review.

## Tables

| Group | Tables | Notes |
|---|---|---|
| Auth | `users`, `auth_otps`, `sessions` | Email one-time-code login. Codes and session tokens are stored only as keyed SHA-256 hashes. 5 attempts per code, 5 codes per hour, 10-minute expiry, 30-day sessions |
| Provenance | `sources`, `field_provenance`, `data_conflicts` | See the overwrite rule above |
| Geography | `geo_areas` (self-referencing; levels region → district → taluka/ward → market_zone → locality → micro_market), `geo_boundaries`, `geo_area_links` (zone membership, e.g. Navi Mumbai), `pincodes`, `geo_raw_mappings` (registry strings → areas, e.g. `Raigarh` → Raigad) | Admin-extendable without schema changes |
| Developers | `developer_groups` (brand), `developers` (legal promoter entity, unique `normalized_name`) | Group mapping is manual or rule-based, with a confidence score |
| Projects | `projects` (marketed development), `project_locations`, `rera_registrations` (one per RERA ID; many per project), `registration_status_history`, `project_configurations` (BHK / carpet / price, each sourced), `amenities`, `project_amenities` | `location_status` = verified / geocoded / pending |
| Infrastructure | `infra_layers`, `infra_features`, `project_infra_distances` | Status: operational / under construction / proposed |
| Media | `media_assets`, `project_media` | `is_public` is a generated column. It is false when rights are `unknown` or `link_only`, so unlicensed media can never be served |
| CRM | `enquiries` (CHECK: consent = 1 and phone or email present), `enquiry_events`, `saved_projects`, `saved_searches` | Enquiries are emailed to `ENQUIRY_NOTIFY_TO` |
| Sales CRM (032) | `buyers`, `buyer_projects`, `lead_stage_history`, `lead_contacts`, `lead_follow_ups`, `site_visits`, `lead_negotiations`, `lead_closings`, `lead_closing_documents`, `notifications` | See "Sales CRM" below |
| Security (033, 036) | `security_events`, `ip_blocks`, `security_settings`, `security_block_incidents` | See "Security tables" below |
| Public access (034) | `public_access_rules` | See "Public access rules" below |
| Media sources (037) | `media_source_runs`, `media_source_candidates` | See "Media sources" below |
| Pipeline | `imports`, `raw_import_rows`, `enrichment_jobs`, `audit_log` | Raw snapshot rows are kept for audit |
| AI | `ai_conversations`, `ai_messages` | Token usage and cited entity IDs are logged |

## Sales CRM (032_crm.sql, 035_crm_email_link.sql)

A **lead is an enquiry**. The CRM extends `enquiries` and uses `enquiry_events` as the activity timeline instead of duplicating them. All rows are kept: buyers and leads are soft-deleted (`deleted_at`), and contacts, negotiations and stage history are append-only.

**New columns on `enquiries`:**

| Column | Type | Notes |
|---|---|---|
| `buyer_id` | BIGINT, FK `buyers.id` ON DELETE SET NULL | The person behind the lead |
| `stage` | ENUM `new_lead, contacted, follow_up, site_visit, negotiation, closing, won, lost, on_hold`, default `new_lead` | The Kanban column |
| `stage_changed_at` | DATETIME | Drives "days in stage" |
| `priority` | ENUM `low, normal, high, urgent`, default `normal` | |
| `lead_source` | VARCHAR(40), default `website` | `website, contact_form, walk_in, phone, whatsapp, referral, partner, campaign, other` (`src/lib/crm/pipeline.ts LEAD_SOURCES`) |
| `last_contact_at`, `next_follow_up_at` | DATETIME | Maintained by the contact log and follow-ups |
| `lost_reason` | VARCHAR(300) | `spam` for leads backfilled from status `spam` |
| `on_hold_until` | DATE | |
| `created_by` | BIGINT, FK `users.id` | NULL for public enquiries |
| `deleted_at` | DATETIME | Soft delete (admin archive) |

Indexes: `ix_enq_stage (stage, stage_changed_at)`, `ix_enq_assignee_stage (assigned_to, stage)`, `ix_enq_buyer`, `ix_enq_next_fu`, `ix_enq_source`, `ix_enq_deleted`; `enquiry_events ix_ee_enquiry_time (enquiry_id, created_at)`.

**`status` is kept** and synced from `stage` by `statusForStage()`: new_lead→new, contacted→contacted, follow_up/negotiation/closing→qualified, site_visit→visit, won→won, lost→lost (a lead flagged `spam` stays `spam`), on_hold→contacted. `spam` remains a status-only flag.

**New tables:**

| Table | Key points |
|---|---|
| `buyers` | One person. `phone` is E.164 and **UNIQUE** (`uq_buyers_phone`, owner decision 7: dedupe by normalised phone). `CHECK (phone IS NOT NULL OR email IS NOT NULL)`. Optional whatsapp, preferred location / property type, budget band, purpose (`self_use, investment, both, other`), funding (`home_loan, self_funded, mixed, undecided`), lead source, assignee, notes. Soft delete |
| `buyer_projects` | PK (buyer_id, project_id); relation `interested, preferred, visited, booked` |
| `lead_stage_history` | Every stage change: from_stage (NULL = created/backfilled), to_stage, actor, reason |
| `lead_contacts` | Contact attempts: method (`call, whatsapp, email, sms, meeting, other`), outcome (`reached, no_answer, busy, call_back, interested, not_interested, wrong_number, other`), notes. Append-only |
| `lead_follow_ups` | Due time, type, assignee, notes, status (`pending, done, missed, cancelled`); completion notes go in `outcome_notes`, so the original note is never overwritten |
| `site_visits` | Visit time, project, assignee, status (`scheduled, completed, rescheduled, cancelled, no_show`), feedback. A reschedule creates a new row with `rescheduled_from_id` |
| `lead_negotiations` | Offered / expected price (whole rupees), offer status (`discussing, offered, countered, accepted, rejected, withdrawn`). Append-only: the newest row is the current position |
| `lead_closings` | One per lead (`UNIQUE enquiry_id`): verification, booking, agreement and payment status, expected / actual closing date |
| `lead_closing_documents` | Required document type and its status only (`required, requested, submitted, verified, rejected, waived`). **Never the document itself or any ID number** (`src/lib/crm/closing.ts` also refuses PAN/Aadhaar-like values in closing and document notes) |
| `notifications` | In-app only (owner decision 8). `UNIQUE (user_id, dedupe_key)` with `INSERT IGNORE`, so a reminder is created once |

**Backfill in 032** (skips enquiries that already have stage history, so a re-run changes nothing): stage from status (spam → lost with `lost_reason = 'spam'`), `lead_source = 'contact_form'` where `subject` is set, one `lead_stage_history` row per enquiry, and buyers from non-spam enquiries (one per E.164 phone, then one per email for email-only enquiries) linked through `enquiries.buyer_id` and `buyer_projects`. **035** links the remaining email-only enquiries whose email belongs to a phone-keyed buyer.

**Runtime rules** (code, not schema): a public enquiry links to an existing buyer by phone (then email) but never changes that buyer's fields or un-archives them; staff-created leads may fill a missing email and restore an archived buyer, with a `crm.buyer.restore` audit row. Every CRM write is in a transaction, locks the lead with `SELECT … FOR UPDATE` inside the actor's scope (agents: only leads assigned to them) and writes `audit_log` (`crm.*` actions, phone/email keys redacted).

## Security tables (033_security.sql)

| Table | Key points |
|---|---|
| `security_events` | category (`auth, rate_limit, authz, bot, block, export, admin, system`), severity (`info, low, medium, high, critical`), event name, `ip_hash` (keyed SHA-256, **never the raw IP**), `ip_prefix` (/24 IPv4, /48 IPv6), user_id, route, ua, `detail_json`, request_id. Indexes on (created_at), (ip_hash, created_at), (category, created_at). Retention 90 days via `npm run security:cleanup` (dry run unless `-- --apply`) |
| `ip_blocks` | `ip_or_cidr`, `ip_hash`, kind (`block`, `allow`; allow always wins), reason (required), source (`manual`, `auto`), rule, created_by, expires_at (NULL = until revoked, manual only), revoked_at / revoked_by. Rows are never deleted by the app: unblock sets `revoked_at` |
| `security_settings` | Key/value thresholds. 033 defaults: `auto_block_enabled=0`, `page_per_min=120`, `page_burst_10s=40`, `api_per_min=300`, `post_per_min=60`, `crawler_per_min=600`, `risk_block_score=80`, `strikes_to_block=5`, `block_base_minutes=15`, `block_max_minutes=1440`, `events_retention_days=90`. **036** adds `auto_block_minutes=30` (1–1440) and `auto_block_loopback=0` (test-only; honoured only outside production or on the E2E server; never shown in the admin form) and turns `auto_block_enabled` to `1` if an admin had not changed it. `block_base_minutes` / `block_max_minutes` remain but are no longer read. The FK is named `fk_secset_user` |
| `security_block_incidents` (036) | One row per automatic block decision. `block_id` (FK `ip_blocks.id`, ON DELETE SET NULL; NULL for a shared-address record that did not block), `ip` (full address, kept like `ip_blocks` so an admin can act on it), `ip_hash` (joins `security_events`), `network` (/24 IPv4, /48 IPv6), `ua_fingerprint` (16 hex chars of sha256 of the version-stripped UA), `user_agents_json` `[{ua, count}]`, `paths_json` `[{path, count}]` (up to 40, then "(other paths)"), `request_count`, `window_seconds`, `rule`, `reasons_json`, `risk_score`, `first_seen_at`, `last_seen_at`, `blocked_at`, `expires_at`, `repeat_number` (1, 2, … for this address), `country` (CF-IPCountry / X-Vercel-IP-Country only), `ip_source` (`xff-direct`, `xff-trusted`, `cf-connecting-ip`, `vercel`). Indexes on (ip, blocked_at), network, ua_fingerprint, blocked_at, block_id. Never deleted by the app |

**Runtime rules (code, not schema), 2026-11-24:**
- Auto-blocks apply to signed-out visitors only. Each writes an `ip_blocks` row with `source = 'auto'` that expires after `auto_block_minutes`, plus an incident. For IPv6 the block row is the /64 CIDR; the incident keeps the full address.
- At most 8 active auto-blocks per /24 (IPv6 /48); the next one is written as a block of that network. At most 30 new auto-blocks per process per minute.
- An address with 6 or more User-Agent families is recorded as a shared address (rule `shared address (rate-limited, not blocked)`) with no block.
- In production with `TRUSTED_PROXY` unset, no auto-block rows are written ("would block" event only).
- `npm run security:cleanup` reports the size of `ip_blocks` and `security_block_incidents` but never deletes or archives them.

## Public access rules (034_public_access.sql)

`public_access_rules` holds the admin's decisions about what anonymous visitors and signed-in buyers see on `/projects/[slug]`. Staff (agent and above) always see everything.

| Column | Notes |
|---|---|
| `project_id` | NULL = global rule; N = override for project N. FK to `projects` is RESTRICT (MariaDB forbids CASCADE/SET NULL on the base column of a stored generated column) |
| `scope_id` | Generated PERSISTENT `IFNULL(project_id, 0)`, so `UNIQUE (scope_id, target_key)` covers both scopes |
| `target_key` | A key from `PUBLIC_ACCESS_REGISTRY` in `src/lib/access.ts`, e.g. `m-land` (section) or `facts.units` (field) |
| `is_public` | 1 public, 0 locked, **NULL = no rule** ("reset to default" / "inherit global"). Rows are never deleted |
| `updated_by`, `created_at`, `updated_at` | Who last touched it; full history is in `audit_log` (`access.rule.set`, `access.rule.reset`) |

Resolution: per-project override > global rule > registry default. No rows = the defaults (public: header, overview, key facts without address/location, MahaRERA registration; everything else locked). Items with `lockable: false` ignore stored rows. If the table is missing, the app falls back to the locked defaults.

Since 2026-11-24 the same rules govern every page and API that shows project data (lists, map, search, facets, compare, area, developer and builder pages, account, assistant), not only `/projects/[slug]`. Two keys were added without a migration (rules are stored by key): `lists` (fixed public) and `lists.mapPins` (pins and card coordinates; lockable, public by default). The rule cache lives on `globalThis` (60 s, cleared on save), so every route bundle sees a saved rule at once.

## Media sources (037_media_sources.sql)

The image importer (`apps/web/scripts/images/import.ts`, [docs/IMAGE_SOURCES.md](docs/IMAGE_SOURCES.md)) records every candidate image here. The image file itself is a normal `media_assets` row. Rows are never deleted, so a rejected, duplicate or skipped image is not queued again.

| Table | Key points |
|---|---|
| `media_source_runs` | One row per `--apply` run (dry runs write nothing): `started_at`, `finished_at`, `actor_id` (FK `users`), `args_json`, `summary_json` |
| `media_source_candidates` | One row per (project, image URL): `UNIQUE (project_id, url_hash)` where `url_hash` is a generated PERSISTENT `SHA2(image_url, 256)`. `source` ENUM `developer_site, developer_youtube, brochure_pdf, wikimedia_commons, openverse, mapillary`; `match_basis` (how the image is tied to this project, e.g. `approved_fact_page`, `osm_element_tag`, `wikidata_item`, `brochure_attached`), `match_ref`, `match_confidence`; `image_url`, `page_url`, `title`, `licence`, `licence_url`, `author`, `attribution`; `proposed_rights` ENUM `official_builder, cc_licence, public_domain`; `status` ENUM `pending, approved, rejected, duplicate, skipped, failed` with `status_reason`; `media_id` (FK `media_assets`, the stored file), `duplicate_of` (FK `media_assets`), `width`, `height`, `sha256`, `phash`, `run_id`; `reviewed_by`, `reviewed_at`, `review_note`. Indexes on (status, source), media_id, run_id. FK to `projects` is RESTRICT |

How rights are stored:
- **Developer-site images** served from the approved site's own host (or a subdomain): stored `official_builder` and published at once with the owner's 2026-11-17 attestation note. Images from any other host are stored pending review.
- **YouTube thumbnails and brochure images:** `official_builder`, pending review. A YouTube video known only from an OSM tag is refused.
- **Open-licence images (Commons):** stored with rights `link_only` (never public, enforced by the generated `media_assets.is_public`) until an editor approves them, which switches the rights to the proposed `cc_licence` or `public_domain`. Licence, attribution, author and licence URL are recorded.
- De-duplication by SHA-256 and perceptual hash against the project's existing images. An editor's decision is never overwritten by a later run.

## Project visitor analytics (038_project_views.sql)

| Table | Key points |
|---|---|
| `project_view_daily` | PK (`project_id`, `day`), where `day` is the IST calendar day. Counters: `views` (counted page loads), `unique_visitors` (distinct visitors that day), `signed_in_visitors` (of those, signed-in customers; always ≤ `unique_visitors`). FK `projects` ON DELETE CASCADE; index on `day` |
| `project_view_seen` | Daily de-duplication set: PK (`day`, `project_id`, `visitor_hash`), where `visitor_hash` is a BINARY(16) HMAC of the visitor key and the day. Old days are pruned. A visitor cannot be followed from one day to the next |

**Runtime rules (code, not schema), 2026-11-25:**
- The visitor key is the `vp_vid` first-party cookie (16 random bytes) whenever the browser sends one, signed in or not. The cookie is also set for signed-in customers.
- Without the cookie, a signed-in customer is keyed by their user id. Signing in partway through a visit therefore no longer counts as a second visitor.
- Do Not Track and Global Privacy Control (`DNT: 1`, `Sec-GPC: 1`, or `np=1` from the page): the visit adds to `views` only. No cookie is read or set and no hash is written.
- Not counted: staff, crawlers and other bots, prefetches, cross-site requests, and unpublished projects.

## Import model (Phase 2)

1. **Stage (dry run):** the file is parsed and validated, MMR-scope rows are normalised with QA flags, and those rows are stored in `raw_import_rows`. A diff against `rera_registrations` (new / changed / unchanged / missing) goes into `imports.stats_json`. Live tables are not touched.
2. **Publish (one transaction):**
   - Create developers by `normalized_name`.
   - Upsert `rera_registrations`. Every changed tracked field writes a `registration_status_history` row.
   - Registrations absent from the snapshot are flagged `missing_from_snapshot`, **never deleted**.
   - Create one project per new registration (`grouping_method = 'single'`).
   - Recompute registry-derived project fields (status roll-up, completion range, units, developer, district/taluka, `search_text`).
   - Refresh `pincodes` with the Navi Mumbai zone.
   - Write `audit_log`.
3. Registry facts take their provenance from `rera_registrations.source_id` + `snapshot_as_of`. `field_provenance` is used for values from other sources: enrichment and admin edits.
4. Raw strings with no taluka mapping (`Mumbai City / Mumbai City`, `Mumbai Suburban / Mumbai`) are linked to the district only. Nothing is guessed.

## Phase 0 → Phase 1 changes

- PostgreSQL/PostGIS/Supabase was replaced by MySQL/MariaDB, per the owner's decision on 2026-11-16 (no Docker, use XAMPP MySQL).
- UUID keys were replaced by auto-increment keys. RLS was replaced by application-layer authorization. PostGIS geometry columns were replaced by MySQL spatial side tables.
- Supabase Auth was replaced by custom email-OTP auth (`users`, `auth_otps`, `sessions`).
- Media `rights` gained `cc_licence`, `platform_embed` (e.g. official YouTube embeds) and `link_only`.
