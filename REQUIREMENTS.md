# Requirements

Status: baseline agreed for Phase 0, 2026-11-16. Changes are logged in [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md).

## 1. Scope

The platform is a real-estate intelligence site for the Mumbai Metropolitan Region (MMR). It covers:

- Mumbai City
- Mumbai Suburban
- Thane
- Navi Mumbai (a market zone across Thane and Raigad)
- Palghar
- Raigad MMR talukas (final list to be confirmed)

Admins can extend the geographic hierarchy.

## 2. Functional requirements

| ID | Requirement | Phase |
|---|---|---|
| F-01 | Interactive map (Mapbox GL JS) with clustering, district/locality boundaries, and fit-to-results | 3 |
| F-02 | Search across projects, developers and localities, with typo tolerance and RERA ID lookup | 4 |
| F-03 | Filters: location, status, type, possession window, developer, price (when available), units, data quality, "location pending" toggle | 4 |
| F-04 | SEO project pages: slug URLs, SSR/ISR, structured data, breadcrumbs, sitemap | 5 |
| F-05 | Locality and developer landing pages | 5 |
| F-06 | Media management with rights metadata. Media with unknown rights is never public | 6 |
| F-07 | Compare up to 4 projects; tray persists in the URL and local storage; shareable link | 5 |
| F-08 | Developer directory (group → legal entities → projects) | 5 |
| F-09 | Admin dashboard: CRUD, review queues, conflicts, publishing, audit log | 2, 7 |
| F-10 | Excel/CSV importer: upload, column mapping, dry-run diff, conflict handling, publish | 2 |
| F-11 | Enrichment engine: geocoding, developer-site extraction (robots/ToS-compliant), infra distances, scheduled jobs | 8 |
| F-12 | Infrastructure layers: metro, suburban rail, highways, airport (operational / under construction / proposed) | 8 |
| F-13 | AI assistant that answers from the database only, cites records, and declines otherwise | 10 |
| F-14 | CRM: enquiry forms (brochure, price, site visit, callback), assignment, pipeline, notifications | 9 |
| F-15 | WhatsApp click-to-chat (floating on mobile), with prefilled project context | 9 |
| F-16 | User accounts: saved projects, saved searches, enquiry history | 9 |
| F-17 | Provenance UI: source, date and confidence on every displayed fact | 3–5 |
| F-18 | Deep links: filters, viewport, selected project and UTM captured into enquiries | 4 |

## 3. Non-functional requirements

| ID | Requirement |
|---|---|
| N-01 | Performance: LCP < 2.5 s on 4G for project pages; map interactive < 3 s; filter response < 500 ms p95 |
| N-02 | Accessibility: WCAG 2.2 AA; keyboard-navigable filters and list; colour is never the only signal |
| N-03 | Responsive: desktop (filter panel, map, cards, compare tray) and mobile (full map, top search, filter sheet, bottom cards, WhatsApp) |
| N-04 | Security: RLS on all tables; server-only secrets; rate limits on forms and AI; OWASP top-10 review; CSP headers |
| N-05 | Privacy: consent capture; enquiry PII is never sent to the AI or exposed publicly; deletion on request (DPDP Act 2023) |
| N-06 | Data integrity: provenance per field; no fabricated data or coordinates; verified data never auto-overwritten |
| N-07 | Legal: respect robots.txt and ToS; no CAPTCHA/auth/paywall bypass; media rights recorded; OSM/ODbL attribution |
| N-08 | Testing: unit (Vitest), integration (DB functions), E2E (Playwright), Python pipeline tests (pytest); CI on every PR |
| N-09 | Observability: error tracking, import and job logs, AI token usage logging |
| N-10 | SEO: canonical URLs, sitemap, robots.txt, OpenGraph, JSON-LD (`Residence`/`Place` + `BreadcrumbList`) |

## 4. Out of scope (unless approved later)

- Resale and rental listings.
- Payment processing.
- Automated scraping of CAPTCHA-protected registry pages.
- Republishing third-party media without permission.
- Price predictions presented as fact.
