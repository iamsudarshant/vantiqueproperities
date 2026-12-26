# Promoter entities: resolution and corporate registry (Agents C and D)

This covers Agents C and D of `prompt/rera_enrichment_multi_agent_prompt.md`:

- **Agent C (Entity Resolver):** clusters the promoters (`developers` rows) into legal entities and builder groups.
- **Agent D (Corporate Registry):** CIN/LLPIN, incorporation, status, capital, directors, charges and risk markers.

Code lives in `apps/web/src/lib/entities/`. Every step is a plain function that a pipeline adapter can wrap.

| Function | File | Purpose |
|---|---|---|
| `normalisePromoterName`, `inferPromoterType`, `normaliseAddress`, `identifierKind` | `normalise.ts` | Pure name, address and identifier rules |
| `resolveEntities(inputs, opts)` | `cluster.ts` | Pure clustering. Returns legal entities, groups, evidence and stats |
| `runResolution(pool, { dryRun })` | `resolve-db.ts` | Loads `developers`, clusters them, writes the results (idempotent) |
| `computeRiskFlags(input, opts)` | `risk.ts` | Pure risk markers |
| `RegistryProvider`, `createLicensedProvider()`, `createManualProvider()`, `applyMapping()` | `registry.ts` | Provider interface and providers |
| `saveCorporateFields`, `upsertDirector`, `addCharge`, `removeDirector`, `removeCharge`, `applyRegistryResult`, `recomputeAllRisk` | `store.ts` | Writes with provenance, history and audit |
| `validateCorporate`, `validateDirector`, `validateCharge`, `validateMeta` | `validate.ts` | Pure form validation |

## Data model

Migration `013_entity_resolution.sql` adds:

| Table | Purpose |
|---|---|
| `promoter_entities` | One row per `developers` row. `entity_key` is the legal-entity cluster, i.e. the spec's `promoter_id`. Keyed `cin:<CIN>` when a CIN is known, otherwise `name:<normalised key>` |
| `resolver_groups` | The `developer_groups` rows that the resolver owns, with their kind (`legal_entity` or `builder_group`) |
| `promoter_identifiers` | Every CIN, LLPIN or PAN claim for a row, with its source and confidence. Needed because `developers.cin_or_llpin` is UNIQUE, so a second spelling variant cannot hold the same CIN there |
| `entity_resolution_runs` | One row per run, with `stats_json` |

The migration also adds two sources rows, `entity_resolver` and `mca_licensed`.

The resolver also writes to these existing tables:

- `developer_groups` and `developers.group_id`, `group_match_method = 'rule'`, `group_match_confidence`
- `developer_groups.linking_evidence_json`
- `promoter_projects` (role `promoter`)
- `developers.promoter_type` and `registry_status`
- `field_provenance`

## Method (Agent C)

**Rows are never deleted or merged.** Registrations reference them. Spelling variants of one legal entity, and related companies, share one `developer_groups` row instead.

### 1. Name normalisation

The steps, in order:

1. Fold accents and upper-case the name. `&` becomes `AND`, and `(I)` becomes `INDIA`.
2. Strip the prefixes `M/S`, `M/S.`, `MESSRS` and a leading `THE`.
3. Split off `(formerly known as …)` parentheticals. These become *former names*.
4. Turn punctuation into spaces, then canonicalise the legal suffix:
   - `PVT LTD`, `PVT. LTD.`, `P LTD`, `(P) LTD`, `PRIVATE LTD`, `PVTLTD` and common typos (`LIMTED`, `LIMTIED`, `LTDC`, …) become `PRIVATE LIMITED`.
   - `LTD` becomes `LIMITED`.
   - `L.L.P.` and `LIMITED LIABILITY PARTNERSHIP` become `LLP`. A suffix glued to the last word (`PROPERTIESLLP`) is split off.
   - A trailing `CO` becomes `COMPANY`.
   - `CO-OP` and `COOP` become `COOPERATIVE`.
5. Merge runs of single-letter initials: `D P HOMES` becomes `DP HOMES`.

The comparison key is the normalised name with the spaces removed, so `BUILD TECH` matches `BUILDTECH`.

### 2. Clustering

Clustering uses union-find and is deterministic. It works in this order.

**Legal entities** (spelling variants of one legal person):

1. Exact normalised legal name: `exact_normalised_name`.
   - Confidence 0.95 for Private Limited, Limited and LLP names. These are unique by law, because the ROC approves each name.
   - Confidence 0.60 for unregistered firm names. A name such as "SAI DEVELOPERS" can belong to two different partnerships.
2. A former name that equals another row's current name: `former_name` (0.90).
3. Shared CIN or LLPIN, from `developers.cin_or_llpin` or `promoter_identifiers`: `shared_cin` (1.0).
4. Shared full PAN: `shared_pan` (0.90). A masked PAN (`AAACX****K`) is never used.

**Builder groups** link legal entities:

5. Shared registered address: `shared_address` (0.70).
   - The address is normalised first. It must contain a 6-digit pincode and at least 4 other words.
   - An address shared by more than 10 entities is treated as a service address (a CA or ROC-agent office) and is not linked. The run counts these under `skipped.address_fanout`.
6. Shared **current** director, keyed by DIN: `shared_director:<DIN>` (0.80). Directors with a `ceased_on` date are ignored.
   - A DIN shared by more than 30 entities is treated as a professional or nominee director and is not linked (`skipped.director_fanout`).
   - **A person's name alone never links anything.**

Every component with two or more `developers` rows becomes one group:

- `kind = legal_entity` when every member is one legal entity.
- `kind = builder_group` when it spans several legal entities. The group's name ends in "group".

The group's confidence is that of its weakest link. `linking_evidence_json` looks like this:

```json
{ "method": "entity_resolver", "run_id": 3, "kind": "builder_group", "confidence": 0.8,
  "evidence": [ { "type": "shared_director:07654321", "value": "07654321", "confidence": 0.8, "developer_ids": [10, 11, 12] } ] }
```

### 3. Manual control and re-runs

- Rows with `group_match_method = 'manual'`, and rows in a group the resolver did not create, are never moved.
- Re-running reuses the resolver's existing groups. Its effects depend on what changed:
  - Rows whose evidence has gone (for example, a director who ceased) are ungrouped.
  - Empty resolver groups are deleted, unless a project or developer site points at them.
- `promoter_type` is only set where it is NULL. An editor's value is never overwritten.

### 4. Promoter type from the name

Types are assigned only in clear cases:

| Name contains | `promoter_type` |
|---|---|
| `LLP` | `llp` |
| `CO-OPERATIVE`, `CHS`, `HOUSING SOCIETY` | `society` |
| `PRIVATE LIMITED`, `LIMITED` | `company` |
| `AUTHORITY`, `MUNICIPAL CORPORATION`, `MUNICIPAL COUNCIL` and similar | `government` |
| `TRUST` | `trust` |
| `PROPRIETOR` | `proprietorship` |
| An honorific (`MR`, `MRS`, `SMT`, `DR`, `KUMARI`) and no business word | `individual` |

Everything else stays NULL, for example "& Co", "Associates" and "Developers" without a company suffix. Partnership and proprietorship cannot be told apart from the name.

`SHRI` and `SHREE` are not treated as honorifics, because "SHRI KRISHNA VASTU" is a firm.

Types that cannot have a CIN (society, trust, government, individual and the firm types) get `registry_status = 'not_applicable'`.

## Numbers on `vpapp_mmr` (run #2, 2026-11-17)

| Measure | Value |
|---|---|
| MMR registrations | 22,674 (132 have no promoter link in the registry) |
| `developers` rows | 13,965 |
| **Unique promoters (legal entities) after resolution** | **13,639** |
| Groups formed | 312, all `legal_entity`, covering 638 rows |
| Groups by evidence | 312 `exact_normalised_name`, 1 of which also has `former_name` |
| Group confidence | 115 groups at 0.95 (company or LLP names); 197 at 0.60 (unregistered firm names) |
| Builder groups | 0. There are no directors, CINs or registered addresses yet, so no address or director evidence exists |
| `promoter_projects` rows inserted | 22,541 |
| `promoter_type` | unknown 9,857 · company 2,102 · llp 1,817 · society 172 · proprietorship 7 · trust 5 · individual 3 · government 2 |
| `registry_status = not_applicable` | 189 |

The spec expects 8–15k promoters for 50k projects across Maharashtra. For MMR alone, 13.6k entities for 22.7k registrations reflects many single-project SPVs and small firms. The number will fall as CINs and directors are entered, because those add `shared_cin` links and builder groups.

## Corporate registry (Agent D)

`source_registry.mca` has access `licensed_only`. The MCA portal is CAPTCHA-gated, so **it is never fetched or automated** (spec rule 6). There are two ways in.

### Manual entry: Admin → Promoters (`/admin/promoters`)

- **Search:** by name, exact CIN/LLPIN, exact RERA number, or `#id`. Filters: companies, LLPs, in a group, CIN on file, risk flags.
- **Promoter page:**
  - Corporate registry form with these fields:
    - CIN/LLPIN, validated as follows:
      - CIN: `^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$`
      - LLPIN: `^[A-Z]{3}-\d{4}$`
    - incorporation date, ROC, company status, authorised and paid-up capital, last AGM, registered office address, website.
  - Directors: DIN of 8 digits, name, designation, appointed and ceased dates.
  - Charges: lender, charge ID, amount, created date, status.
  - Group membership with its linking evidence, spelling variants, projects, provenance and change history.
- **Every save requires a source note** (document and date, or a URL) and a confidence from 0 to 1. Each save writes:
  - `field_provenance` with `extraction_method = 'manual'`, source `admin_entry` and `confidence_score`. A score of 0.9 or more is stored as `verified`, with the editor recorded in `verified_by`.
  - `record_history` (old → new) for each changed value. Removals record the old value.
  - one `audit_log` row.
  - a recomputed `developers.risk_flags`.
- **Duplicate CIN:** a CIN already held by another row is saved as a `promoter_identifiers` claim, and the editor sees a warning. The next resolver run links the two rows with `shared_cin`.
- **Access:** the page uses `requireRole('editor')`, and every action calls `assertRole('editor')`.

### Personal data (spec rule 9)

- Directors are stored as name, DIN, designation and dates only.
- Name fields reject digits and `@`.
- The registered address rejects phone numbers and e-mail addresses.
- The licensed-provider mapping reads only those director fields. Phone, e-mail and residential-address keys in a provider response are ignored.

### Risk flags (`risk.ts`, stored comma-separated in `developers.risk_flags`)

| Flag | Rule |
|---|---|
| `status_not_active` | Company status is known and does not start with "Active" |
| `strike_off` | Status mentions strike/struck off |
| `under_liquidation` | Status mentions liquidation, dissolved, wound up or CIRP |
| `many_open_charges` | More than 5 open charges. The threshold is configurable with `maxOpenCharges` |
| `recent_spv` | Incorporated less than 12 months before the promoter's first RERA registration |
| `incorporated_after_first_registration` | The incorporation date is after the first registration. This is a data-quality check |

An unknown input never raises a flag.

## Adding licensed MCA data

The licensed provider is **disabled by default**. Without credentials, `lookup()` returns `blocked_auth` (`no_licensed_credentials`) and nothing is written.

No vendor API is assumed. Point it at any licensed aggregator that returns JSON over HTTPS GET, using these environment variables:

| Variable | Meaning |
|---|---|
| `MCA_PROVIDER_URL` | URL template with `{cin}` and/or `{name}`, e.g. `https://api.vendor.example/v1/company?cin={cin}` |
| `MCA_PROVIDER_KEY` | API key. It is never stored; provenance URLs are redacted |
| `MCA_PROVIDER_AUTH_HEADER` | Header name, default `Authorization` |
| `MCA_PROVIDER_AUTH_SCHEME` | Prefix, default `Bearer`. Set it to empty to send the bare key (e.g. with `X-Api-Key`) |
| `MCA_PROVIDER_NAME` | Source name shown in provenance, default "MCA data via licensed provider" |
| `MCA_PROVIDER_MAPPING` | JSON field mapping from response paths to fields (below). Defaults to `DEFAULT_MAPPING` in `registry.ts` |

The mapping uses dot paths, and array indexes are allowed (`items.0.cin`):

```json
{
  "record": "data.company",
  "fields": { "cinOrLlpin": "cin", "legalName": "name", "incorporationDate": "doi", "companyStatus": "status", "roc": "roc",
              "authorisedCapital": "capital.authorised", "paidUpCapital": "capital.paid", "registeredAddress": "address", "lastAgmDate": "agm" },
  "directors": { "path": "officers", "din": "din", "name": "full_name", "designation": "role", "appointedOn": "from", "ceasedOn": "to" },
  "charges":   { "path": "charges", "chargeId": "id", "lender": "holder", "amount": "amount", "createdOn": "created", "status": "state" }
}
```

The provider handles responses as follows:

- **Dates:** accepted as ISO, `DD/MM/YYYY`, `DD-MM-YYYY` or `DD.MM.YYYY`.
- **Amounts:** numbers, or strings like `"5,00,00,000"`.
- **Charge status:** open, satisfied or unknown.
- **Invalid values are dropped:** a bad CIN, or a DIN that is not 8 digits.
- **HTTP status:**
  - 401 or 403 → `blocked_auth`.
  - 404 → `not_found`.
  - 429 or 5xx → retried 3 times with exponential back-off.
- **Pacing:** requests are at least 2.5 s apart, with jitter.

To run it:

- `npm run entities:registry -- --limit 50` looks up pending company and LLP promoters and writes results through `applyRegistryResult`:
  - provenance has `extraction_method = 'api'` and source `mca_licensed`;
  - `registry_status` becomes `done`, `not_found` or `blocked`.
- The promoter page also shows a **"Look up with licensed provider"** button once the variables are set.
- After directors arrive, re-run `npm run entities:resolve`. Shared DINs and addresses then form builder groups.

## Commands

```
npm run db:migrate                          # applies 013
npm run entities:resolve -- --dry-run       # report only
npm run entities:resolve                    # apply (idempotent)
npm run entities:registry                   # licensed provider (blocked_auth without credentials)
npm run entities:registry -- --risk-only    # recompute risk flags
ENTITIES_TEST_DATABASE_URL=mysql://root@localhost/vpapp_entities_test npx vitest run src/lib/entities
```

## Limitations

- **Exact matching only.** Typos that survive normalisation (`DEVELOPRS`, `Lts`) are not linked. There is deliberately no fuzzy matching, because a wrong link is worse than a missing one.
- **Common firm names are uncertain.** An exact match on an unregistered firm name ("SAI DEVELOPERS") may join two different firms. These links carry confidence 0.60 and should be reviewed before anything relies on them publicly.
- **Groups appear publicly.** The public developer page shows "Part of <group name>". For legal-entity variant groups, that is the entity's own name.
- **No builder groups yet.** Directors, addresses and CINs are all empty today. Builder groups appear only after manual or licensed registry entry.
- **Partial `developers` changes.** `promoter_projects` stale rows (a registration's promoter changed) are counted, not deleted. `projects.developer_group_id` is not changed by the resolver.

## Brand linking (Admin → Promoters → Brands)

Many brands register each project under its own SPV (e.g. Marathon: Marathon Realty, Marathon Nextgen Realty, Sanvo Resorts; Piramal: PRL Developers, Glider Buildcon Realtors). A **brand** is a `developer_groups` row listed in `brand_groups` (migration `024_brand_links.sql`); the map badge keys off `developers.group_id`, so every project of the brand shows one badge.

- **Linking** (`/admin/promoters/brands`, editor+): choose or create a brand, enter the promoter id, evidence (URL or note, required) and confidence. Spelling variants in the same resolver legal-entity group move with it. Each link is a `brand_links` row, sets `group_match_method = 'manual'` (so the resolver never moves it), and writes `record_history` (`group_id`) and `audit_log` (`brand.create`, `brand.link`).
- **Unlinking** restores the previous group from `brand_links.prev_*` (if that group still exists) and writes `brand.unlink`. The link row is kept with `unlinked_at`.
- **Suggestions** (`src/lib/entities/brands.ts`, pure): promoter names sharing a distinctive first word (≥ 4 letters, not in `BRAND_STOP`: devotional words, common words, given names, surnames, places); SPVs whose projects are named after a brand that has a promoter with the brand in its name; promoters sharing a current director (when `promoter_directors` is populated). A shared CIN prefix is not used: it encodes listing, industry, state and year, not ownership. Editors confirm a whole suggestion or one member with one click, or dismiss a member (`brand_suggestion_dismissals`).
- **Clear cases** (owner-approved seed, `scripts/brands-seed.ts`, dry run by default, `--apply` to write): name-token members that are companies/LLPs when ≥ 2 such companies also market projects under the word; project-brand SPVs (company/LLP) with ≥ 2 and ≥ half of their projects named after the brand, when the brand is used by ≥ 2 promoters. Everything else stays a suggestion.

## Developer mapping (Admin → Developer mapping) and public use

Migration `029_developer_mapping.sql`. A **developer** shown to the public is a brand (`brand_groups` + `developer_groups`).

- **Link status** `brand_links.status`: `confirmed` or `suggested` (with `confirmed_by` / `confirmed_at`). Backfill: links an editor confirmed one by one (method `suggestion`/`manual` with a user: 50 links, 16 brands) are `confirmed`. The 205 rule-based **seed** links are `suggested` until an editor confirms them. Editor links default to `confirmed`; seeds to `suggested`. When a promoter is linked to a different brand, its older active link is closed, so a promoter has at most one active link.
- **Per-project override** `project_developer_overrides (project_id → group_id, note)`: one project that belongs to a different developer than its promoter's default. Made by editors and always treated as confirmed. Removing it restores the default.
- **Admin** (`/admin/developers`, editor+; `src/lib/entities/developer-mapping-db.ts`): create a developer (name, website, optional logo upload through the asset pipeline: `media_assets`, pending until approved in Admin → Assets), search promoters, link one or many as confirmed or suggested (evidence required), confirm, unconfirm, unlink (single or bulk, with a confirm dialog), and set or remove project overrides. **Suggested matches** (`developer-mapping.ts`, pure scoring) come only from real data: the same official website (`developer_site_entities`), a shared director DIN, the same registered address, the same person name in `rera_promoter_persons` (name only, flagged "not verified by DIN"), projects named after the developer, and the same distinctive first word. They are never applied automatically; a dismissed match is stored in `brand_suggestion_dismissals` (`map:<group id>`). Audit actions: `brand.create`, `brand.update`, `brand.logo`, `brand.link`, `brand.confirm_link`, `brand.unconfirm_link`, `brand.unlink`, `brand.dismiss_suggestion`, `brand.override_set`, `brand.override_remove`.
- **Public** (`src/lib/developer-directory.ts`): a project's public developer is its override, else the brand its promoter is **confirmed** in, else the promoter itself. This applies to `/developers` (brands roll up all their entities; search also matches project names and member legal names; "Known for" = largest projects by registered units, with phases added together), `/developers/<brand slug>` (all projects across entities), the legal-entity page (a "Part of …" callout) and the project page ("by <developer> (promoter: …)"). Suggested links are never shown. Map badges still follow `developers.group_id`, as before. Directory aggregates are cached for 60 s in each server process and cleared by every mapping action.
