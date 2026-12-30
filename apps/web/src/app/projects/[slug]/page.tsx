import type { Metadata } from "next";
import { roleLabel } from "@/lib/field/media-types";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ComponentType, ReactNode } from "react";
import { Collapsible } from "@/components/Collapsible";
import { CompareToggle } from "@/components/explore/CompareTray";
import {
  ArrowRight,
  Buildings,
  CalendarBlank,
  CurrencyInr,
  FilePdf,
  House,
  Info,
  HardHat,
  MapPin,
  Play,
  Train,
  Warning,
  type IconProps,
} from "@/components/icons";
import { Breadcrumbs, type Crumb } from "@/components/project/Breadcrumbs";
import { EnquiryForm } from "@/components/project/EnquiryForm";
import { MobileEnquireBar } from "@/components/project/MobileEnquireBar";
import { ProjectMap } from "@/components/project/ProjectMap";
import { BuildingsUnits } from "@/components/profile/BuildingsUnits";
import { DataCompleteness } from "@/components/profile/DataCompleteness";
import { LegalSection } from "@/components/profile/LegalSection";
import { MarketConfigurations } from "@/components/profile/MarketConfigurations";
import { ParkingSection, QprSection } from "@/components/profile/ParkingQprDocs";
import { ProfessionalsAgents } from "@/components/profile/ProfessionalsAgents";
import { RegulatoryDetails } from "@/components/profile/RegulatoryDetails";
import { SaveButton } from "@/components/project/SaveButton";
import { ViewBeacon } from "@/components/project/ViewBeacon";
import { DossierNav, type NavItem } from "@/components/dossier/DossierNav";
import {
  AddressModule, AppealsModule, ReferenceDocs, BuildingModule, ComplaintsModule, InsolvencyModule, LandModule, LegalRecordsModule,
  LocationIntelModule, OverviewModule, ParkingModule, PromoterModule, SourcesAuditModule, UnitsModule,
} from "@/components/dossier/modules";
import type { Conflicts, Modules, Provenance } from "@/components/dossier/primitives";
import { BuyerDueDiligenceModule, FinalRecommendationModule, RiskAssessmentModule } from "@/components/dossier/risk";
import { LockedModule, LockedValue, lockedId } from "@/components/dossier/locked";
import { JsonLd } from "@/components/content/JsonLd";
import { PublicFaq } from "@/components/project/PublicFaq";
import { btn, cardCls, ConfidenceTag, LocationBadge, sectionLabelCls, StatusChip } from "@/components/ui";
import { canSeeFullDossier, fieldVisible, fullAccess, getPublicAccess, historyFieldKey, type AccessKey, type PublicAccess } from "@/lib/access";
import { currentSessionHash, getCurrentUser } from "@/lib/auth";
import { editUnlocked } from "@/lib/edit-unlock";
import { listNotes } from "@/lib/field/notes";
import { ProjectNotes } from "@/components/field/ProjectNotes";
import { EditButton } from "@/components/edit/EditButton";
import { editHref, StaffEditBar } from "@/components/edit/StaffEditBar";
import { getPossession } from "@/lib/field/possession";
import { query } from "@/lib/db";
import { STATUS_LABEL, TYPE_LABEL } from "@/lib/filters";
import { displayName, formatDay, formatInr, formatMonthYear, monthsBetween } from "@/lib/format";
import { getProjectMarket, type ProjectMarket } from "@/lib/market/store";
import { getProjectProfile, type ProjectProfile } from "@/lib/profile";
import { DOSSIER_MODULES, getProjectDossier, getPublicProjectOverview } from "@/lib/dd/queries";
import { scrub } from "@/lib/dd/source-record";
import { getProject, type ProjectDetail } from "@/lib/projects";
import { projectJsonLd, projectMetadata, siteOrigin, type PublicProjectFacts } from "@/lib/seo/project-jsonld";
import { publicBrandOfProject } from "@/lib/developer-directory";
import { buildersOfProject } from "@/lib/builders";
import { qaLabel } from "@/lib/qa-flags";
import { optimizedSrc, optimizedSrcSet } from "@/lib/image-url";
import { isAreaPin } from "@/lib/area-pin";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

/**
 * SEO facts (contract C8) from fields the PUBLIC policy shows, whoever is viewing: metadata, JSON-LD and the FAQ are
 * the same for staff and search engines, and never carry a locked field (lib/access).
 */
function publicFacts(p: ProjectDetail, access: PublicAccess): PublicProjectFacts {
  const reg = p.registrations;
  const original = reg.map((r) => r.originalCompletion).filter(Boolean).sort()[0] ?? null;
  const image = access.overview && access["overview.media"] ? p.media.find((m) => m.kind === "image" && m.url)?.url ?? null : null;
  return {
    slug: p.slug,
    name: p.name,
    reraIds: p.reraIds.split(",").map((x) => x.trim()).filter(Boolean),
    status: p.status,
    projectType: access["facts.type"] ? p.projectType : null,
    developer: p.developer,
    taluka: p.taluka,
    district: p.district,
    originalCompletion: access["facts.completion"] ? original : null,
    currentCompletion: access["facts.completion"] ? p.completion : null,
    registrationDate: access["registration.dates"] ? reg.map((r) => r.registrationDate).filter(Boolean).sort()[0] ?? null : null,
    updatedAt: reg[0]?.snapshotAsOf ?? null,
    districtSlug: p.districtSlug,
    talukaSlug: p.talukaSlug,
    image,
  };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const p = await getProject(slug, { withNearby: false });
  if (!p) return { title: "Project not found", robots: { index: false } };
  return projectMetadata(publicFacts(p, await getPublicAccess(p.id)), siteOrigin());
}

/** "₹1.2 Cr – ₹1.5 Cr", or a single value when both ends format the same. Never invents a value. */
function priceRange(min: number | null | undefined, max: number | null | undefined): string {
  if (!min) return "Unavailable";
  const lo = formatInr(min);
  const hi = max ? formatInr(max) : lo;
  return hi !== lo && hi !== "Unavailable" ? `${lo} – ${hi}` : lo;
}

const linkInText = "font-medium text-accent underline underline-offset-2 hover:text-ink";


/** One headline number in the hero strip. */
function KeyStat({ icon: Icon, label, value, muted, children }: { icon: ComponentType<IconProps>; label: string; value: ReactNode; muted?: boolean; children?: ReactNode }) {
  return (
    <div className="min-w-0 py-2 sm:px-4 sm:py-0 sm:first:pl-0">
      <dt className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-2">
        <Icon size={16} className="shrink-0 text-ink-3" aria-hidden />
        {label}
      </dt>
      <dd className={`mt-1 tabular-nums ${muted ? "text-base font-medium text-ink-3" : "text-lg font-semibold text-ink"}`}>{value}</dd>
      {children && <dd className="mt-0.5 text-xs text-ink-2">{children}</dd>}
    </div>
  );
}

/** A fact row: label + confidence on one line, value, then an optional compact source line. */
function Fact({ label, confidence, source, children }: { label: string; confidence?: string; source?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-line py-3">
      <dt className="flex items-center justify-between gap-2 text-xs text-ink-2">
        <span>{label}</span>
        {confidence && <ConfidenceTag level={confidence} />}
      </dt>
      <dd className="mt-0.5 text-sm font-medium text-ink">{children}</dd>
      {source && <dd className="mt-0.5 text-xs text-ink-3">{source}</dd>}
    </div>
  );
}

/** A legacy profile card nested inside a dossier module (h3 under the module's h2). */
function Card({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Collapsible
      id={`${id}-section`}
      title={title}
      labelledBy={id}
      className={`${cardCls} p-4 md:p-5`}
      headerClassName="flex items-center gap-2"
      header={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={id} className={sectionLabelCls}>{title}</h3>
          {aside}
        </div>
      }
    >
      {children}
    </Collapsible>
  );
}

/** Nav labels for the rendered modules, in spec order (docs/DUE_DILIGENCE_SPEC.md §5). */
// Owner decision 2026-11-18: "Source files & image analysis", "Approvals", "Technical documents" and the documents
// list are not rendered (their data and risk signals stay in the dossier and the risk engine). Owner request 2026-11-18:
// "Financial encumbrances" is not rendered either (rera_encumbrances, the risk-engine inputs and admin access are unchanged).
// `access` = the module's public-access policy key (lib/access PUBLIC_ACCESS_REGISTRY).
const MODULE_NAV: { key: (typeof DOSSIER_MODULES)[number]; id: string; label: string; title: string; access: AccessKey }[] = [
  { key: "overview", id: "m-overview", label: "Overview", title: "Overview", access: "overview" },
  { key: "land", id: "m-land", label: "Land & ownership", title: "Land & ownership", access: "m-land" },
  { key: "address", id: "m-address", label: "Address & map", title: "Address & map", access: "m-address" },
  { key: "promoter", id: "m-promoter", label: "Promoter & directors", title: "Promoter & directors", access: "m-promoter" },
  { key: "building", id: "m-building", label: "Building & construction", title: "Building & construction", access: "m-building" },
  { key: "units", id: "m-units", label: "Apartments & units", title: "Apartments & units", access: "m-units" },
  { key: "parking", id: "m-parking", label: "Parking", title: "Parking", access: "m-parking" },
  { key: "complaints", id: "m-complaints", label: "Complaints & orders", title: "Complaints & MahaRERA orders", access: "m-complaints" },
  { key: "appeals", id: "m-appeals", label: "Appeals & tribunal", title: "Appeals & tribunal", access: "m-appeals" },
  { key: "legalRecords", id: "m-legal", label: "Legal & court records", title: "Legal & court records", access: "m-legal" },
  { key: "insolvency", id: "m-insolvency", label: "Insolvency & financial", title: "Insolvency & financial risk", access: "m-insolvency" },
  { key: "locationIntelligence", id: "m-location", label: "Location intelligence", title: "Location intelligence", access: "m-location" },
  { key: "riskAssessment", id: "m-risk", label: "Risk assessment", title: "Risk assessment", access: "m-risk" },
  { key: "buyerDueDiligence", id: "m-buyer", label: "Buyer due diligence", title: "Buyer due diligence", access: "m-buyer" },
  { key: "finalRecommendation", id: "m-final", label: "Final recommendation", title: "Final recommendation", access: "m-final" },
  { key: "sourcesAudit", id: "m-sources", label: "Sources & audit", title: "Sources & audit history", access: "m-sources" },
];
/** Modules whose content comes from the enriched MahaRERA profile (getProjectProfile). */
const PROFILE_MODULES: AccessKey[] = ["m-land", "m-promoter", "m-building", "m-units", "m-parking", "m-sources"];

/** Every module "missing" (projects with no registration on file): the page still renders all 20 modules honestly. */
function allMissing(reason: string): Modules {
  return Object.fromEntries(DOSSIER_MODULES.map((k) => [k, { status: "missing", reason }])) as unknown as Modules;
}

export default async function ProjectPage({ params }: Props) {
  const { slug } = await params;
  const p = await getProject(slug, { withNearby: false });
  if (!p) notFound();

  const user = await getCurrentUser().catch(() => null);
  // Team = signed-in agents and above: every module, review states and the verdict. Everyone else sees what the
  // admin-controlled public-access policy allows (lib/access); nothing locked is fetched, rendered or serialised.
  const team = canSeeFullDossier(user);
  // Staff edit buttons (owner request 2026-12-16): any signed-in staff role; editing asks for the MPIN first.
  const staffRole = user && user.role !== "user" ? user.role : null;
  const unlocked = staffRole && user ? await editUnlocked(await currentSessionHash(), user.id).catch(() => false) : false;
  const notes = staffRole ? await listNotes(p.id).catch(() => null) : null; // staff only: never loaded for visitors
  const publicAccess = await getPublicAccess(p.id);
  const access: PublicAccess = team ? fullAccess() : publicAccess;
  const show = (k: AccessKey) => access[k];
  const fv = (k: AccessKey) => fieldVisible(access, k);
  const signInHref = `/login?next=${encodeURIComponent(`/projects/${p.slug}`)}`;
  const locked = <LockedValue signInHref={signInHref} />;

  // Public developer (brand) of this project: per-project override or CONFIRMED brand link only (lib/developer-directory).
  const [brand, builders] = await Promise.all([publicBrandOfProject(p.id).catch(() => null), buildersOfProject(p.id)]);
  const reg = p.registrations;
  const reraIdList = reg.map((r) => r.reraId);
  const anyModule = MODULE_NAV.some((m) => m.key !== "overview" && show(m.access));
  const needProfile = PROFILE_MODULES.some(show);
  const needMarket = show("facts.price") || show("m-units");
  // The dossier covers one registration: the one with an assessment when a project has several (phases / wings).
  const ddRera = reraIdList.length > 1 && (show("overview") || anyModule)
    ? ((await query<{ rera_id: string }>("SELECT rera_id FROM risk_assessments WHERE rera_id IN (?) ORDER BY computed_at DESC LIMIT 1", [reraIdList]).catch(() => []))[0]?.rera_id ?? reraIdList[0])
    : reraIdList[0] ?? null;
  type Dossier = Awaited<ReturnType<typeof getProjectDossier>>;
  const loadDossier = async (): Promise<Dossier> => {
    if (!ddRera) return null;
    // Staff: everything. Public with any module unlocked: the public dossier (no pending items, no manual-review list,
    // the verdict only when module 15 is public). Public overview only: just the registration facts.
    if (team || anyModule) return getProjectDossier(ddRera, { team, verdict: !team && show("m-final") });
    if (!show("overview")) return null;
    const overview = await getPublicProjectOverview(ddRera, { withRisk: fv("overview.riskBand") || fv("overview.coverage") });
    return overview ? ({ reraId: ddRera, projectId: p.id, modules: { ...allMissing("Locked."), overview } } as unknown as Dossier) : null;
  };
  const [, profile, market, nearby, dossier] = await Promise.all([
    Promise.resolve(false), // saved state now lives on the visitor's device (components/project/SaveButton)
    // Enriched MahaRERA profile (regulatory details, units, QPR, documents, completeness). Never blocks the page.
    reg.length && needProfile ? getProjectProfile(reraIdList).catch(() => null) : Promise.resolve(null),
    // Public price: verified > developer-published > cited manual entry, with source + date (lib/market, docs/MARKET_DATA.md).
    needMarket ? getProjectMarket(p.id, { staff: team }).catch(() => null) : Promise.resolve(null),
    // Nearest infrastructure (Location intelligence) only when that module is shown.
    show("m-location") ? getProject(slug, { withNearby: true }).then((x) => x?.nearby ?? []).catch(() => []) : Promise.resolve([]),
    loadDossier().catch(() => null),
  ]) as [boolean, ProjectProfile | null, ProjectMarket | null, ProjectDetail["nearby"], Dossier];
  // Possession dates are staff-only (owner decision 2026-12-16): never loaded for public viewers.
  const possession = team ? await getPossession(p.id).catch(() => null) : null;
  const loaded: Modules = dossier?.modules ?? allMissing(ddRera ? "The due-diligence data for this registration could not be loaded." : "No MahaRERA registration is linked to this project.");
  // Overview rows governed by field rules: their data is dropped, not only hidden.
  const overviewLocks = {
    projectType: !show("facts.type"), promoter: !show("registration.promoter"), registrationDate: !show("registration.dates"),
    completion: !show("facts.completion"), totalUnits: !show("facts.units"), riskBand: !fv("overview.riskBand"), coverage: !fv("overview.coverage"),
  };
  const ov = loaded.overview;
  const mods: Modules = {
    ...loaded,
    overview: ov.status === "ok"
      ? {
        ...ov,
        data: {
          ...ov.data,
          projectType: overviewLocks.projectType ? null : ov.data.projectType,
          promoter: overviewLocks.promoter ? null : ov.data.promoter,
          registrationDate: overviewLocks.registrationDate ? null : ov.data.registrationDate,
          originalCompletion: overviewLocks.completion ? null : ov.data.originalCompletion,
          revisedCompletion: overviewLocks.completion ? null : ov.data.revisedCompletion,
          totalUnits: overviewLocks.totalUnits ? null : ov.data.totalUnits,
          riskBand: overviewLocks.riskBand ? null : ov.data.riskBand,
          coverage: overviewLocks.coverage ? null : ov.data.coverage,
        },
      }
      : ov,
  };
  const audit = mods.sourcesAudit.status === "ok" ? mods.sourcesAudit.data : null;
  const prov: Provenance = audit?.provenance ?? [];
  const conflicts: Conflicts = audit?.conflicts ?? [];
  const ctx = { team, prov, conflicts };
  const nav: NavItem[] = MODULE_NAV.map((m, i) => ({
    id: show(m.access) ? m.id : lockedId(m.id), n: i + 1, label: m.label,
    state: !show(m.access) ? "locked" : mods[m.key].status === "ok" ? "ok" : "missing",
  }));
  /** The module when its policy key is shown to this viewer, else a locked placeholder that carries no data. */
  const gate = (key: (typeof DOSSIER_MODULES)[number], node: ReactNode) => {
    const i = MODULE_NAV.findIndex((m) => m.key === key);
    const m = MODULE_NAV[i];
    return show(m.access) ? node : <LockedModule n={i + 1} id={m.id} title={m.title} signInHref={signInHref} />;
  };
  const snapshot = reg[0]?.snapshotAsOf ?? null;
  const attribution = reg[0]?.attribution ?? reg[0]?.sourceName ?? "Registry";
  const sourceUrl = reg[0]?.sourceUrl ?? null;
  const original = reg.map((r) => r.originalCompletion).filter(Boolean).sort()[0] ?? null;
  const delay = monthsBetween(original, p.completion);
  const flags = [...new Set(reg.flatMap((r) => (r.qaFlags ? r.qaFlags.split(",") : [])))].filter((f) => f !== "placeholder_like_name");
  const area = [p.taluka, p.district].filter(Boolean).join(", ");
  const reraIds = p.reraIds.split(",").map((s) => s.trim()).filter(Boolean);
  const pub = market?.price ?? null;
  const price = pub ? priceRange(pub.priceMin, pub.priceMax) : priceRange(p.priceMin, p.priceMax);
  const hasPrice = price !== "Unavailable";
  const priceConf = pub ? (pub.basis === "verified" ? "verified" : "indicative") : p.priceConfidence;
  const type = p.projectType ? TYPE_LABEL[p.projectType] ?? null : null;
  const images = show("overview.media") ? p.media.filter((m) => m.kind === "image" || m.kind === "floor_plan").slice(0, 6) : [];
  const videos = show("overview.media") ? p.media.filter((m) => m.kind === "video_embed").slice(0, 2) : [];
  const clips = show("overview.media") ? p.media.filter((m) => m.kind === "video").slice(0, 4) : [];
  const brochures = show("overview.brochures") ? p.media.filter((m) => m.kind === "brochure_pdf") : [];
  // Change-history entries about a locked field stay hidden with it.
  const history = fv("registration.history") ? p.history.filter((h) => { const k = historyFieldKey(h.field); return !k || show(k); }) : [];
  const showEnquiry = !team; // staff never get the enquiry form (owner decision 2)

  const crumbs: Crumb[] = [
    { label: "Explore", href: "/" },
    ...(p.district && p.districtSlug ? [{ label: p.district, href: `/areas/${p.districtSlug}` }] : []),
    ...(p.taluka && p.districtSlug && p.talukaSlug ? [{ label: p.taluka, href: `/areas/${p.districtSlug}/${p.talukaSlug}` }] : []),
    { label: p.name },
  ];

  // Structured data and the FAQ use the public policy for every viewer; geo / street / postcode only for staff (C8)
  // or when an admin made the location / address public and left the Key facts section (their only visible card) open.
  const facts = publicFacts(p, publicAccess);
  const geoPublic = team || fieldVisible(publicAccess, "facts.location");
  const addrPublic = team || fieldVisible(publicAccess, "facts.address");
  const jsonLd = projectJsonLd(facts, {
    team,
    locationPublic: geoPublic || addrPublic,
    geo: geoPublic && !isAreaPin(p.locationAccuracyM) && p.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null,
    street: addrPublic ? p.address : null,
    postalCode: addrPublic ? p.pincode : null,
  });

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 pb-40 lg:pb-24">
      <JsonLd data={jsonLd} />
      {/* Page-view count for the admin "Visitors & leads" section; never for staff (agent+). */}
      {!team && <ViewBeacon projectId={p.id} />}
      <Breadcrumbs items={crumbs} />

      {/* ---------- Hero ---------- */}
      <header className={`${cardCls} mt-3 p-4 md:p-6`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-72">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <StatusChip status={p.status} />
              <LocationBadge status={p.locationStatus} />
            </div>
            <h1 className="mt-2 text-2xl font-semibold text-ink md:text-3xl">{p.name}</h1>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
              <span>
                {brand ? (
                  <span data-project-brand>
                    by <Link href={`/developers/${brand.slug}`} className={linkInText}>{brand.name}</Link>
                    {p.developer && (
                      <span className="text-ink-3">
                        {" "}(promoter: {p.developerSlug ? <Link href={`/developers/${p.developerSlug}`} className={linkInText}>{p.developer}</Link> : p.developer})
                      </span>
                    )}
                  </span>
                ) : p.developer ? (
                  <>by {p.developerSlug ? <Link href={`/developers/${p.developerSlug}`} className={linkInText}>{p.developer}</Link> : <span className="font-medium text-ink">{p.developer}</span>}</>
                ) : (
                  "Developer unavailable"
                )}
              </span>
            </p>
            {/* Builders whose own website shows this project (lib/builders); 2+ = joint development. */}
            {builders.length > 0 && (
              <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-ink-2" data-project-builders>
                <HardHat size={16} className="shrink-0 text-ink-3" aria-hidden />
                <span>
                  {builders.length > 1 ? "Joint development, listed by " : "Listed by builder "}
                  {builders.map((b, i) => (
                    <span key={b.slug}>{i > 0 && (i === builders.length - 1 ? " and " : ", ")}<Link href={`/builders/${b.slug}`} className={linkInText}>{b.name}</Link></span>
                  ))}
                  <span className="text-ink-3"> ({builders.length > 1 ? "on their websites" : "on its website"})</span>
                </span>
              </p>
            )}
            {/* The real address (MahaRERA filing, else stored address, else area): one line, full text on hover.
                Public visitors see the taluka and district unless an admin made the address public (lib/access). */}
            {show("header.address") ? (
              <p className="mt-1 flex min-w-0 items-center gap-1.5 text-sm text-ink-2" data-project-address>
                <MapPin size={16} className="shrink-0 text-ink-3" aria-hidden />
                <span className="min-w-0 truncate" title={p.address ?? undefined}>{p.address ?? (area || "Address unavailable")}</span>
              </p>
            ) : (
              <p className="mt-1 flex min-w-0 items-center gap-1.5 text-sm text-ink-2" data-project-area>
                <MapPin size={16} className="shrink-0 text-ink-3" aria-hidden />
                <span className="min-w-0 truncate">{area || "Area unavailable"}</span>
              </p>
            )}
            {show("facts.location") && p.approximate && (
              <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-indicative-soft px-2 py-0.5 text-xs font-medium text-indicative-strong" data-location-approximate>
                <Warning size={14} weight="fill" aria-hidden className="shrink-0" />
                {p.approximate}
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-ink-2">
              <span className="font-medium">MahaRERA</span>
              {reraIds.map((id) => (
                <span key={id} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-ink">{id}</span>
              ))}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <SaveButton slug={p.slug} name={p.name} />
            <CompareToggle slug={p.slug} name={p.name} className="tap inline-flex h-10 items-center text-sm" />
          </div>
        </div>

        {/* Key stats */}
        <dl className="mt-5 grid grid-cols-2 gap-x-4 border-t border-line pt-4 sm:grid-cols-4 sm:gap-x-0 sm:divide-x sm:divide-line">
          <KeyStat icon={CalendarBlank} label="Completion" value={show("facts.completion") ? formatMonthYear(p.completion) : locked} muted={!show("facts.completion") || !p.completion}>
            {!show("facts.completion") ? null : delay != null && delay > 0 ? (
              <span className="inline-flex items-center gap-1 font-medium text-indicative">
                <Warning size={16} weight="fill" className="shrink-0" aria-hidden />
                <span>Completion extended by {delay} month{delay === 1 ? "" : "s"}</span>
              </span>
            ) : delay === 0 ? (
              "Same as at registration"
            ) : null}
          </KeyStat>
          {show("facts.units") ? (
            <KeyStat icon={Buildings} label="Units" value={p.totalUnits != null ? p.totalUnits.toLocaleString("en-IN") : "Unavailable"} muted={p.totalUnits == null}>
              {p.totalUnits != null ? "As filed with MahaRERA" : "Not in the filing"}
            </KeyStat>
          ) : (
            <KeyStat icon={Buildings} label="Units" value={locked} muted />
          )}
          <KeyStat icon={CurrencyInr} label="Price" value={!show("facts.price") ? locked : hasPrice ? price : "Unavailable"} muted={!show("facts.price") || !hasPrice}>
            {!show("facts.price") ? null : hasPrice ? (
              <>
                <ConfidenceTag level={priceConf} />
                {pub && <span className="mt-0.5 block">{pub.label}</span>}
              </>
            ) : market?.priceOnRequest ? "Price on request" : "No sourced price yet"}
          </KeyStat>
          <KeyStat icon={House} label="Type" value={!show("facts.type") ? locked : type ?? "Unavailable"} muted={!show("facts.type") || !type} />
        </dl>
      </header>
      {staffRole && <StaffEditBar projectId={p.id} role={staffRole} unlocked={unlocked} />}
      {staffRole && notes && (
        <Collapsible id="staff-notes" title="Staff notes" labelledBy="staff-notes-h" className={`${cardCls} mt-3 p-4 md:p-5`} headerClassName="flex items-center gap-2"
          header={<h2 id="staff-notes-h" className={sectionLabelCls}>Staff notes{notes.length ? ` (${notes.length})` : ""}</h2>}>
          <ProjectNotes projectId={p.id} notes={notes} canDelete={staffRole === "admin"} idPrefix="public-note" />
        </Collapsible>
      )}

      <div className={`mt-6 lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-8 ${showEnquiry ? "xl:grid-cols-[200px_minmax(0,1fr)_300px]" : ""}`}>
        <DossierNav items={nav} />

        {/* ---------- Due-diligence modules (spec order; see MODULE_NAV) ---------- */}
        <div className="min-w-0 space-y-12 pt-6 lg:pt-0" data-dossier={dossier?.reraId ?? "none"} data-team={team ? "1" : "0"}>
          {dossier && reg.length > 1 && (
            <p className="rounded-md bg-info-soft px-3 py-2 text-sm text-info">This dossier covers MahaRERA registration <span className="font-mono">{dossier.reraId}</span>; the project has {reg.length} registrations (see Overview).</p>
          )}
          {gate("overview", <OverviewModule m={mods.overview} {...ctx} locked={overviewLocks} signInHref={signInHref}>
            {images.length + videos.length + clips.length + brochures.length > 0 && (
            <section aria-label="Media" className="space-y-3">
              {staffRole && (
                <div className="flex justify-end"><EditButton href={editHref(p.id, "media")} label="Edit photos & videos" unlocked={unlocked} section="media" /></div>
              )}
              {images.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {images.map((m) => (
                    <figure key={m.id} className={`${cardCls} overflow-hidden`}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- storage may be local or S3; dimensions recorded */}
                      <img src={optimizedSrc(m.url, 640)} srcSet={optimizedSrcSet(m.url, [640, 1080])} sizes="(min-width: 640px) 50vw, 100vw" decoding="async" alt={m.title ? `${p.name}: ${m.title}` : `${p.name}${m.kind === "floor_plan" ? ` ${roleLabel(m.role).toLowerCase()}` : ""}`} width={m.width ?? undefined} height={m.height ?? undefined} loading="lazy" className="h-56 w-full object-cover" />
                      <figcaption className="px-3 py-1.5 text-xs text-ink-3">
                        © {m.attribution ?? m.rightsHolder ?? "Rights holder"}
                        {m.licenceUrl && (
                          <>
                            {" · "}
                            <a href={m.licenceUrl} rel="noopener noreferrer license" target="_blank" className="underline">Licence</a>
                          </>
                        )}
                        {m.sourcePageUrl && (
                          <>
                            {" · "}
                            <a href={m.sourcePageUrl} rel="noopener noreferrer" target="_blank" className="underline">Source</a>
                          </>
                        )}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
              {videos.map((m) => (
                <figure key={m.id} className={`${cardCls} overflow-hidden`}>
                  <iframe src={m.url} title={`${p.name} video`} loading="lazy" allow="encrypted-media; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" className="aspect-video w-full" />
                  <figcaption className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-ink-3">
                    <Play size={16} aria-hidden />
                    Video: {m.attribution ?? m.rightsHolder} (official channel embed)
                  </figcaption>
                </figure>
              ))}
              {clips.map((m) => (
                <figure key={m.id} className={`${cardCls} overflow-hidden`}>
                  <video src={m.url} poster={m.posterUrl ?? undefined} controls preload="none" playsInline className="aspect-video w-full bg-black" aria-label={`${p.name}: ${m.title ?? roleLabel(m.role)}`} />
                  <figcaption className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-ink-3">
                    <Play size={16} aria-hidden />
                    {m.title ?? roleLabel(m.role)}{m.attribution ?? m.rightsHolder ? ` · © ${m.attribution ?? m.rightsHolder}` : ""}
                  </figcaption>
                </figure>
              ))}
              {brochures.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {brochures.map((m) => (
                    <a key={m.id} href={m.url} target="_blank" rel="noopener" className={btn({ variant: "secondary" })}>
                      <FilePdf size={20} aria-hidden />
                      {m.role === "brochure" || m.role === "gallery" ? "Download brochure (PDF)" : `${m.title ?? roleLabel(m.role)} (PDF)`}
                    </a>
                  ))}
                </div>
              )}
            </section>
          )}
            {show("facts") ? (
            <Card id="facts" title="Key facts" aside={staffRole ? <EditButton href={editHref(p.id, "details")} label="Edit" srLabel="key facts" unlocked={unlocked} section="details" /> : undefined}>
            <dl className="mt-1 grid gap-x-8 sm:grid-cols-2">
              {p.registrations.length === 0 ? (
                <Fact label="Registry status" source="Added by Vantique Properties from a site visit or developer information">No MahaRERA registration linked yet</Fact>
              ) : <Fact label="Registry status" confidence="verified">{STATUS_LABEL[p.status] ?? p.status}</Fact>}
              {fv("facts.type") ? <Fact label="Project type" confidence={type ? (p.registrations.length ? "verified" : "indicative") : undefined}>{type ?? "Unavailable"}</Fact> : <Fact label="Project type">{locked}</Fact>}
              {fv("facts.completion") ? (
                <>
                  <Fact label="Original completion (at registration)" confidence={original ? "verified" : undefined}>{formatMonthYear(original)}</Fact>
                  <Fact label="Current committed completion" confidence={p.completion ? "verified" : undefined}>{formatMonthYear(p.completion)}</Fact>
                </>
              ) : <Fact label="Completion dates">{locked}</Fact>}
              {possession && (
                <>
                  <Fact label="Possession date (staff only)" source={possession.updatedAt ? `Updated ${possession.updatedAt} UTC${possession.updatedBy ? ` by ${possession.updatedBy}` : ""}` : "Not set: add it in the project editor"}>
                    <span data-possession-date>{possession.possessionDate ? formatDay(possession.possessionDate) : "Not set"}</span>
                  </Fact>
                  <Fact label="Soft possession date (staff only)">
                    <span data-soft-possession-date>{possession.softPossessionDate ? formatDay(possession.softPossessionDate) : "Not set"}</span>
                  </Fact>
                </>
              )}
              {fv("facts.units") ? (
                <Fact label="Total units" confidence={p.totalUnits != null ? "verified" : undefined} source={p.totalUnits == null ? "The filing lists no unit count" : undefined}>
                  {p.totalUnits?.toLocaleString("en-IN") ?? "Unavailable"}
                </Fact>
              ) : <Fact label="Total units">{locked}</Fact>}
              {fv("facts.price") ? (
                <Fact label="Price" confidence={hasPrice ? priceConf : undefined} source={hasPrice ? (pub ? `${pub.label} · see Price & configurations` : "See configurations below for sources") : "No sourced price yet"}>
                  {hasPrice ? price : "Unavailable"}
                </Fact>
              ) : <Fact label="Price">{locked}</Fact>}
              {fv("facts.address") ? (
                <Fact label="Address" source={p.reraAddress ? "MahaRERA address (manual assessment), tidied for display" : p.rawAddress ? undefined : "Not in the registry file; area shown"}>{p.address ?? "Unavailable"}</Fact>
              ) : <Fact label="Address">{locked}</Fact>}
              {fv("facts.location") ? <Fact
                label="Location"
                confidence={p.locationStatus === "pending" ? undefined : p.locationStatus === "verified" ? "verified" : "indicative"}
                source={
                  p.locationStatus === "pending" ? (
                    "The registry publishes no coordinates"
                  ) : (
                    <>
                      {scrub(p.locationSourceName) ?? "Source"}
                      {p.locationSourceRef && /^https?:/.test(p.locationSourceRef) ? (
                        <>
                          {" · "}
                          <a href={p.locationSourceRef} target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-ink">reference</a>
                        </>
                      ) : null}
                    </>
                  )
                }
              >
                {p.locationStatus === "pending" ? "Location pending" : `${p.lat?.toFixed(5)}, ${p.lng?.toFixed(5)}${p.locationAccuracyM ? ` (±${p.locationAccuracyM} m)` : ""}`}
                {p.approximate && <span className="mt-0.5 block text-xs font-medium text-indicative-strong">{p.approximate}: the pin marks the area, not the building.</span>}
              </Fact> : <Fact label="Location">{locked}</Fact>}
            </dl>
            <p className="mt-3 text-xs text-ink-3">
              Registry facts: {sourceUrl ? <a href={sourceUrl} target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-ink">MahaRERA filings via AskRera</a> : "MahaRERA filings"}
              {snapshot ? `, as of ${snapshot}` : ""}.
            </p>
            {fv("facts.dataNotes") && flags.length > 0 && (
              <div className="mt-3 flex gap-2 rounded-md bg-indicative-soft p-3 text-sm text-indicative-strong">
                <Info size={20} className="shrink-0" aria-hidden />
                <div>
                  <p className="font-semibold">Data notes</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">{flags.map((f) => <li key={f}>{qaLabel(f)}</li>)}</ul>
                </div>
              </div>
            )}
          </Card>
            ) : null}
            {show("registration") ? (
            <Card id="regs" title={`MahaRERA registration${reg.length > 1 ? "s" : ""}`}>
            <div role="group" aria-label="MahaRERA registrations" tabIndex={0} className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="text-left text-xs text-ink-2">
                  <tr className="border-b border-line">
                    <th scope="col" className="py-2 pr-3 font-medium">RERA ID</th>
                    <th scope="col" className="py-2 pr-3 font-medium">Registered name</th>
                    <th scope="col" className="py-2 pr-3 font-medium">Promoter</th>
                    <th scope="col" className="py-2 pr-3 font-medium">Status</th>
                    <th scope="col" className="py-2 pr-3 font-medium">Registered</th>
                    <th scope="col" className="py-2 pr-3 font-medium">Original completion</th>
                    <th scope="col" className="py-2 pr-3 font-medium">Current completion</th>
                    <th scope="col" className="py-2 font-medium">Units</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {reg.map((r) => (
                    <tr key={r.reraId}>
                      <td className="py-2 pr-3 font-mono text-xs">{r.reraId}</td>
                      <td className="py-2 pr-3">{r.registeredName}</td>
                      <td className="py-2 pr-3">{!fv("registration.promoter") ? locked : r.promoter ? displayName(r.promoter) : "Unavailable"}</td>
                      <td className="py-2 pr-3">{STATUS_LABEL[r.status] ?? r.status}</td>
                      <td className="py-2 pr-3 tabular-nums">{!fv("registration.dates") ? locked : r.registrationDate ?? "Unavailable"}</td>
                      <td className="py-2 pr-3 tabular-nums">{!show("facts.completion") ? locked : formatMonthYear(r.originalCompletion)}</td>
                      <td className="py-2 pr-3 tabular-nums">{!show("facts.completion") ? locked : formatMonthYear(r.proposedCompletion)}</td>
                      <td className="py-2 tabular-nums">{!show("facts.units") ? locked : r.totalUnits?.toLocaleString("en-IN") ?? "Unavailable"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-ink-3">
              {attribution}
              {snapshot ? `, as of ${snapshot}` : ""}. Verify current details on the official MahaRERA portal using the registration number.
            </p>
            {history.length > 0 && (
              <details className="mt-3 text-sm">
                <summary className="tap rounded-sm py-1 font-medium text-ink">Registry change history ({history.length})</summary>
                <ul className="mt-2 space-y-1.5 text-xs text-ink-2">
                  {history.map((h, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-x-1.5">
                      <span className="tabular-nums">{h.snapshotAsOf}</span>
                      <span aria-hidden>·</span>
                      <span className="font-mono">{h.reraId}</span>
                      <span aria-hidden>·</span>
                      <span>{h.field}:</span>
                      <span>{h.oldValue ?? "none"}</span>
                      <ArrowRight size={12} className="text-ink-3" aria-hidden />
                      <span className="sr-only">changed to</span>
                      <span className="font-medium text-ink">{h.newValue ?? "none"}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Card>
            ) : null}
          </OverviewModule>)}
          {gate("land", <LandModule m={mods.land} {...ctx}>
            {profile && (
              <RegulatoryDetails
                headingLevel="h3"
                details={profile.details}
                completion={Object.fromEntries(reg.map((r) => [r.reraId, { original: r.originalCompletion, revised: r.proposedCompletion }]))}
                provenance={profile.provenance.details}
              />
            )}
          </LandModule>)}
          {gate("address", <AddressModule m={mods.address} {...ctx}>
            <div className={`${cardCls} h-72 overflow-hidden sm:h-80`}>
            {p.lat != null && p.lng != null ? (
              <ProjectMap id={p.id} name={p.name} lat={p.lat} lng={p.lng} badge={p.badge} />
            ) : (
              <div className="grid h-full place-items-center bg-surface-2 p-6 text-center text-sm text-ink-2">
                <div>
                  <MapPin size={24} className="mx-auto text-ink-3" aria-hidden />
                  <p className="mt-2 font-medium text-ink">Location pending verification</p>
                  <p className="mt-1">The registry does not publish coordinates. We show a pin only once the location is verified or reviewed from an open source.</p>
                </div>
              </div>
            )}
          </div>
          </AddressModule>)}
          {gate("promoter", <PromoterModule m={mods.promoter} {...ctx}>
            {p.developerSlug && p.developer && (
              <p className="text-sm text-ink-2">Promoter profile: <Link href={`/developers/${p.developerSlug}`} className={linkInText}>{p.developer}</Link></p>
            )}
            {profile && <ProfessionalsAgents headingLevel="h3" professionals={profile.professionals} agents={profile.agents} provenance={profile.provenance.professionals ?? profile.provenance.agents} />}
          </PromoterModule>)}
          {gate("building", <BuildingModule m={mods.building} {...ctx}>
            {profile && <QprSection headingLevel="h3" qpr={profile.qpr} provenance={profile.provenance.qpr} />}
          </BuildingModule>)}
          {gate("units", <UnitsModule m={mods.units} {...ctx}>
            {profile && <BuildingsUnits headingLevel="h3" buildings={profile.buildings} unitTypes={profile.unitTypes} provenance={profile.provenance.unitTypes ?? profile.provenance.buildings} />}
            <MarketConfigurations headingLevel="h3" market={market ?? { price: null, priceOnRequest: null, possession: null, configurations: [], reraConfigurations: [] }} />
            {staffRole && (
              <div className="flex justify-end"><EditButton href={editHref(p.id, "configurations")} label="Edit prices & configurations" unlocked={unlocked} section="configurations" /></div>
            )}
          </UnitsModule>)}
          {gate("parking", <ParkingModule m={mods.parking} {...ctx}>
            {profile && <ParkingSection headingLevel="h3" parking={profile.parking} provenance={profile.provenance.parking} />}
          </ParkingModule>)}
          {gate("complaints", <ComplaintsModule m={mods.complaints} {...ctx} />)}
          {gate("appeals", <AppealsModule m={mods.appeals} {...ctx} />)}
          {gate("legalRecords", <LegalRecordsModule m={mods.legalRecords} {...ctx}>
            <LegalSection reraIds={reraIds} headingLevel="h3" />
            <ReferenceDocs docs={dossier?.referenceDocs ?? []} team={team} />
          </LegalRecordsModule>)}
          {gate("insolvency", <InsolvencyModule m={mods.insolvency} {...ctx} />)}
          {gate("locationIntelligence", <LocationIntelModule m={mods.locationIntelligence} {...ctx}>
            {nearby.length > 0 && (
            <Card id="nearby" title="Nearby (straight-line)">
              <ul className="mt-2 divide-y divide-line text-sm">
                {nearby.map((n, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <Train size={16} className="shrink-0 text-ink-3" aria-hidden />
                      <span className="min-w-0 truncate">
                        {n.name}
                        {n.status !== "operational" && <span className="ml-1 text-xs text-indicative">({n.status.replace("_", " ")})</span>}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums text-ink-2">{n.distanceM < 1000 ? `${n.distanceM} m` : `${(n.distanceM / 1000).toFixed(1)} km`}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-ink-3">
                <ConfidenceTag level="estimated" /> Straight-line distance from the indicated location. Stations: Wikidata (CC0).
              </p>
            </Card>
          )}
          </LocationIntelModule>)}
          {gate("riskAssessment", <RiskAssessmentModule m={mods.riskAssessment} team={team} />)}
          {gate("buyerDueDiligence", <BuyerDueDiligenceModule m={mods.buyerDueDiligence} team={team} />)}
          {gate("finalRecommendation", team ? (
            <FinalRecommendationModule m={mods.finalRecommendation} team reraId={dossier?.reraId ?? null} />
          ) : (
            <FinalRecommendationModule m={mods.finalRecommendation} team={false} reraId={null} publicView />
          ))}
          {gate("sourcesAudit", <SourcesAuditModule m={mods.sourcesAudit} {...ctx}>
            {profile && <DataCompleteness headingLevel="h3" quality={profile.quality} />}
          </SourcesAuditModule>)}
          {/* Public Q&A from public fields only, for every role (contract C8; same questions as the FAQPage JSON-LD). */}
          <PublicFaq facts={facts} />
        </div>

        {/* ---------- Enquiry: right column on xl (sticky), after the modules below xl. Buyers only (owner decision 2). ---------- */}
        {showEnquiry && (
          <aside aria-label="Enquiry" className="mt-12 space-y-4 lg:col-start-2 xl:col-start-3 xl:row-start-1 xl:mt-0 xl:sticky xl:top-[72px] xl:max-h-[calc(100dvh-88px)] xl:self-start xl:overflow-y-auto">
            <div id="enquire" className="scroll-mt-32">
              <EnquiryForm projectSlug={p.slug} projectName={p.name} />
            </div>
          </aside>
        )}
      </div>

      {showEnquiry && <MobileEnquireBar targetId="enquire" />}
    </main>
  );
}
