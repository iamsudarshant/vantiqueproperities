# Vantique Properties

A real-estate intelligence platform for the Mumbai Metropolitan Region. It maps MahaRERA-registered projects and shows the source and verification date of every fact.

- **Stack:** Next.js 16 · React 19 · TypeScript · Tailwind 4 · PostgreSQL 17 · MapLibre GL + OpenFreeMap with 2D/3D (free) · Python data pipeline
- **Status:** Phases 0–12 built (3–12 on 2026-11-16, awaiting review); 22,674 MMR registrations imported. Production-ready pass on 2026-11-23/24 (project-page access policy, sales CRM with Kanban, SEO/llms.txt, map performance, security gate), awaiting owner review: see [docs/PRODUCTION_READY_REPORT.md](docs/PRODUCTION_READY_REPORT.md). Progress log: [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md).
- **Roles:** visitor/buyer (public project view; locked modules), agent (full dossier + own CRM leads), editor (all CRM + data editing), admin (plus users, imports, Security, Public access). Details in [API_DOCUMENTATION.md](API_DOCUMENTATION.md#roles).
- **Run locally:** see [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md).

| Document | Purpose |
|---|---|
| [PROJECT_PLAN.md](PROJECT_PLAN.md) | Decisions, architecture, roadmap |
| [REQUIREMENTS.md](REQUIREMENTS.md) | Functional and non-functional requirements |
| [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) | Schema design ([db/migrations](db/migrations) is the source of truth) |
| [DATA_DICTIONARY.md](DATA_DICTIONARY.md) | Fields, confidence classes, display rules |
| [API_DOCUMENTATION.md](API_DOCUMENTATION.md) | API contract |
| [docs/DATA_SOURCES_POLICY.md](docs/DATA_SOURCES_POLICY.md) | Which sources may be used, and how |
| [docs/HANDOVER.md](docs/HANDOVER.md) | One-page index for whoever takes over |
| [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md) | How to run the admin (imports, pins, enquiries…) |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | Public help: filters, confidence labels, sources |
| [docs/SECURITY.md](docs/SECURITY.md) | Controls, known gaps, pre-launch checklist |
| [docs/PRODUCTION_READY_PLAN.md](docs/PRODUCTION_READY_PLAN.md) | Plan, contracts and owner decisions for the 2026-11-23 pass |
| [docs/PRODUCTION_READY_REPORT.md](docs/PRODUCTION_READY_REPORT.md) | Delivery report: architecture, RBAC, CRM, SEO, performance (before/after), QA, deployment, acceptance checklist |
| [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md) | Local setup, migrations 032–035 and rollback, production, pre-launch checklist |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Operations: backups, refreshes, incidents |
| [design-system/mmr-property-map/MASTER.md](design-system/mmr-property-map/MASTER.md) | UI design system |

**Data attribution:** registry data comes from *AskRera analysis of MahaRERA filings, askrera.com/data/maharera-registered-projects/, as of 15 Nov 2026* (CC BY 4.0). Map data © OpenStreetMap contributors; tiles by OpenFreeMap / © OpenMapTiles; stations from Wikidata (CC0).
