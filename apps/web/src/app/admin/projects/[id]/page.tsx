import { formatRupees } from "@/lib/field/money";
import { requireRole } from "@/lib/authz";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { editUnlocked } from "@/lib/edit-unlock";
import { listNotes } from "@/lib/field/notes";
import { ProjectNotes } from "@/components/field/ProjectNotes";
import { Badge, PageHeader, SectionCard, tableCls, tdCls, thCls, tbodyCls } from "@/components/admin/Page";
import { ArrowSquareOut, Eye, EyeSlash, ImageSquare, Plus, ShieldCheck, Warning } from "@/components/icons";
import { ConfidenceTag, EmptyState, LocationBadge, StatusChip } from "@/components/ui";
import { getProjectAdmin } from "@/lib/admin-projects";
import { formatInr } from "@/lib/format";
import { btn } from "@/components/ui";
import { ContactsEditor } from "@/components/field/ContactsEditor";
import { MediaList } from "@/components/field/MediaList";
import { MediaUploader } from "@/components/field/MediaUploader";
import { listContacts } from "@/lib/field/contacts";
import { getPossession } from "@/lib/field/possession";
import { PossessionForm } from "@/components/field/PossessionForm";
import { listProjectMedia, resumeVideos } from "@/lib/field/media-store";
import { isDocRole } from "@/lib/field/media-types";
import { parseLegacyLabel, type StructuredConfig } from "@/lib/field/config-types";
import { PinEditor } from "@/components/admin/PinEditor";
import { pinEditorData } from "@/lib/pin-editor";
import { ConfigForm, EditConfig, FieldForm, GroupForm, MediaForm, PublishToggle, RemoveConfig } from "../EditorForms";
import { GroupEditor, ReviewForm, RowsEditor, ReviewBadge, type RowView } from "../RecordEditors";
import { getEditData } from "@/lib/project-edit/store";
import { currentSessionHash, hasRole } from "@/lib/auth";
import { ProjectPublicAccess } from "@/components/admin/PublicAccessServer";
import { ProjectAudience } from "@/components/admin/ProjectAudience";
import { GROUPS, ROWS, toInput, type FieldSpec, type GroupKey, type RowKey } from "@/lib/project-edit/specs";

export const dynamic = "force-dynamic";

/** Sections agents may edit (owner decision 2026-12-16); the rest are for editors and admins. */
const FIELD_SECTIONS = ["audience", "details", "location", "possession", "notes", "contacts", "configurations", "media", "documents"];

const SECTIONS = [
  ["audience", "Visitors & leads"],
  ["details", "Details"],
  ["location", "Location"],
  ["possession", "Possession dates"],
  ["notes", "Staff notes"],
  ["contacts", "Site contacts"],
  ["registrations", "Registrations"],
  ["registry", "Registry record"],
  ["status", "Status & planning"],
  ["land", "Land"],
  ["rera-address", "MahaRERA address"],
  ["promoter", "Promoter"],
  ["building", "Buildings & QPR"],
  ["units", "Units"],
  ["configurations", "Configurations & prices"],
  ["parking", "Parking"],
  ["legal", "Legal & financial"],
  ["media", "Photos & videos"],
  ["documents", "Documents"],
  ["provenance", "Provenance"],
] as const;

/** Form defaults (strings) for a spec'd record. */
function defaultsOf(fields: readonly FieldSpec[], rec: Record<string, unknown> | null | undefined): Record<string, string> {
  return Object.fromEntries(fields.map((f) => [f.col, toInput(f, rec?.[f.col])]));
}

/** Structured form defaults for a stored row; older free-text rows are parsed from their label. */
function structureOf(c: { label: string; config_type: "standard" | "converted" | "jodi"; unit_type: string | null; converted_from: string | null; jodi_units: string | null }): StructuredConfig {
  if (c.config_type === "jodi") return { configType: "jodi", unitType: null, convertedFrom: null, jodiUnits: (c.jodi_units ?? "").split("+").filter(Boolean), customLabel: null };
  if (c.unit_type) return { configType: c.config_type, unitType: c.unit_type, convertedFrom: c.converted_from, jodiUnits: [], customLabel: null };
  return parseLegacyLabel(c.label);
}

const isUrl = (s: string | null) => !!s && /^https?:\/\//i.test(s);

function SourceRef({ value }: { value: string | null }) {
  if (!value) return <span className="text-ink-3">Unavailable</span>;
  if (!isUrl(value)) return <span className="wrap-anywhere">{value}</span>;
  return (
    <a href={value} target="_blank" rel="noopener noreferrer" className="wrap-anywhere inline-flex items-center gap-1 text-accent underline">
      {value}
      <ArrowSquareOut size={16} aria-hidden className="shrink-0" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

function sqft(min: number | null, max: number | null) {
  const f = (n: number) => Number(n).toLocaleString("en-IN");
  if (min == null && max == null) return "Unavailable";
  if (min != null && max != null && Number(min) !== Number(max)) return `${f(min)}–${f(max)} sq ft`;
  return `${f((min ?? max)!)} sq ft`;
}

/** ₹1,10,00,000 (₹1.1 Cr) - exact rupees for staff, with the short form. */
function rupees(v: number | null) {
  if (v == null) return "–";
  return `₹${formatRupees(Number(v))} (${formatInr(Number(v))})`;
}

export default async function AdminProjectEditor({
  params, searchParams,
}: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Agents may open this page for the Visitors & leads section only (their own leads, CRM scoping); editing needs editor.
  const user = await requireRole("agent");
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const p = await getProjectAdmin(id);
  if (!p) notFound();
  const sp = await searchParams;
  // Editing project details needs a recent MPIN confirmation (owner request 2026-12-16; sign-in counts for 30 min).
  const focus = typeof sp.section === "string" && SECTIONS.some(([h]) => h === sp.section) ? sp.section : null;
  if (!(await editUnlocked(await currentSessionHash(), user.id))) {
    redirect(`/unlock?next=${encodeURIComponent(`/admin/projects/${id}${focus ? `?section=${focus}#${focus}` : ""}`)}`);
  }
  const audience = (
    <SectionCard
      id="audience"
      title="Visitors & leads"
      description="How many people viewed, saved and enquired about this project through the site, and its leads."
    >
      <ProjectAudience actor={user} projectId={p.id} />
    </SectionCard>
  );
  const isEditor = hasRole(user, "editor");
  void resumeVideos(p.id).catch(() => {});
  const [allMedia, contacts, possession, notes] = await Promise.all([listProjectMedia(p.id), listContacts(p.id), getPossession(p.id), listNotes(p.id)]);
  const docs = allMedia.filter((m) => isDocRole(m.role) || (m.kind === "brochure_pdf" && m.role !== "video"));
  const media = allMedia.filter((m) => !docs.includes(m));
  const manual = Number(p.reg_count) === 0;
  const wanted = sp.rera;
  const ed = await getEditData(p.id, typeof wanted === "string" ? wanted.trim().toUpperCase() : null);
  const ctx = ed.reraId ? { projectId: p.id, reraId: ed.reraId } : null;
  const group = (key: GroupKey, rec: Record<string, unknown> | null | undefined, held: readonly string[]) =>
    ctx ? <GroupEditor ctx={ctx} group={key} defaults={defaultsOf(GROUPS[key].fields, rec)} held={[...held]} /> : null;
  const rows = (key: RowKey) => {
    if (!ctx || !ed.reraId) return null;
    const views: RowView[] = ed.rows[key].map((r) => ({ id: r.id, held: r.held, devLevel: r.devLevel, defaults: defaultsOf(ROWS[key].fields, r.raw) }));
    return <RowsEditor ctx={ctx} rowKey={key} rows={views} />;
  };
  const noReg = <p className="text-sm text-ink-2">No MahaRERA registration is linked to this project, so there is no registry record to edit.</p>;
  const pin = (await pinEditorData([{ id: p.id, name: p.name, pincode: p.pincode }], user)).get(p.id)!;
  const place = [p.taluka, p.district].filter(Boolean).join(", ");
  // Public-access overrides (lib/access, plan §6 F11) are an admin-only setting.
  const isAdmin = hasRole(user, "admin");
  const sections = !isEditor ? SECTIONS.filter(([h]) => FIELD_SECTIONS.includes(h)) : isAdmin ? [...SECTIONS, ["public-access", "Public access"] as const] : SECTIONS;
  const addAnother = (
    <Link href={`/admin/projects/new?from=${p.id}`} className={btn({ variant: "secondary", size: "sm" })} data-add-another>
      <Plus size={16} aria-hidden /> Add another project for {p.developer_name ? "this developer" : "this builder"}
    </Link>
  );

  const focusLabel = focus ? sections.find(([h]) => h === focus)?.[1] ?? null : null;
  return (
    <div className="space-y-6" data-editor-root>
      <PageHeader
        back={{ href: "/admin/projects", label: "Projects" }}
        title={p.name}
        actions={isEditor ? <PublishToggle projectId={p.id} published={!!p.is_published} /> : undefined}
      >
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-ink-2">
          <span>{place || "Area unavailable"}{p.pincode ? <span className="tabular-nums"> {p.pincode}</span> : null}</span>
          <StatusChip status={p.derived_status} />
          <LocationBadge status={p.location_status as "verified" | "geocoded" | "pending"} />
          {p.is_published ? (
            <Link href={`/projects/${p.slug}`} className="inline-flex items-center gap-1 font-medium text-accent underline">
              <Eye size={16} aria-hidden />
              View public page
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1 text-ink-3"><EyeSlash size={16} aria-hidden />Unpublished{!isEditor ? " (an editor publishes it)" : ""}</span>
          )}
        </div>
        {p.developer_name && <p className="mt-1 text-sm text-ink-2">Developer: <span className="text-ink">{p.developer_name}</span></p>}
        <div className="mt-3">{addAnother}</div>
      </PageHeader>

      {sp.created === "1" && (
        <p role="status" className="rounded-md border border-verified/40 bg-verified-soft p-3 text-sm text-ink">
          Project created as a draft. Next: drop its pin below, add contacts, configurations, photos and documents.{isEditor ? " Publish it when it is ready." : " An editor publishes it when it is ready."}
        </p>
      )}
      {manual && (
        <p className="flex items-start gap-2 rounded-md border border-indicative/40 bg-indicative-soft p-3 text-sm text-ink" data-manual-project>
          <Warning size={20} aria-hidden className="mt-0.5 shrink-0 text-indicative-strong" />
          Added by staff: no MahaRERA registration is linked. When it is registered, attach its RERA ID under Registrations.
        </p>
      )}

      {focusLabel && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-2 p-3 text-sm" data-section-focus={focus}>
          <span>Editing only <strong className="text-ink">{focusLabel}</strong>. Changes are saved section by section.</span>
          <span className="flex flex-wrap gap-2">
            <Link href={`/projects/${p.slug}`} className={btn({ variant: "secondary", size: "sm" })}>Back to project page</Link>
            <Link href={`/admin/projects/${p.id}`} className={btn({ variant: "secondary", size: "sm" })} data-show-all-sections>Show all sections</Link>
          </span>
        </div>
      )}
      {focus && (
        // Hide every other section (and its nav) while one section is being edited from the public page.
        <style>{`[data-editor-root] [data-collapsible][id]:not(#${focus}):not(#${focus} *){display:none}[data-editor-root] nav[aria-label="Editor sections"]{display:none}`}</style>
      )}
      <nav aria-label="Editor sections" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1 text-sm">
          {sections.map(([hash, label]) => (
            <li key={hash}>
              <a href={`#${hash}`} className="tap inline-flex h-8 items-center whitespace-nowrap rounded-md border border-line bg-surface px-3 font-medium text-ink-2 hover:border-line-strong hover:text-ink">
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {audience}

      <div className="grid gap-6">
        <SectionCard id="details" title="Details" description="Each change needs a source and is recorded in Provenance.">
          <div className="divide-y divide-line [&>*]:py-4 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
            <FieldForm projectId={p.id} field="name" label="Display name" value={p.name} />
            <FieldForm projectId={p.id} field="address" label="Address" value={p.address ?? ""} />
            <FieldForm
              projectId={p.id}
              field="description"
              label="Description"
              hint="Original text only. Do not copy the developer's marketing copy."
              value={p.description ?? ""}
              multiline
            />
          </div>
        </SectionCard>

        <SectionCard id="location" title="Location" aside={<LocationBadge status={p.location_status as "verified" | "geocoded" | "pending"} />}>
          <PinEditor
            projectId={p.id}
            projectName={p.name}
            saved={p.lat != null && p.lng != null ? { lat: Number(p.lat), lng: Number(p.lng) } : null}
            status={p.location_status}
            {...pin}
          />
          {p.candidates.length > 0 && (
            <div className="rounded-md bg-surface-2 p-3 text-sm">
              <p className="font-medium text-ink">OpenStreetMap candidates</p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {p.candidates.map((c) => (
                  <li key={c.id}>
                    <Badge tone={c.status === "approved" ? "verified" : c.status === "rejected" ? "neutral" : "indicative"}>
                      <span className="tabular-nums">{Number(c.score).toFixed(2)}</span> {c.status}
                    </Badge>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-ink-2">
                Review them in <Link href="/admin/locations" className="font-medium text-accent underline">Location review</Link>.
              </p>
            </div>
          )}
        </SectionCard>
      </div>

      <SectionCard id="possession" title="Possession dates" description="Possession and soft-possession dates from the builder. Staff only.">
        <PossessionForm projectId={p.id} value={possession} />
      </SectionCard>

      <SectionCard id="notes" title={`Staff notes${notes.length ? ` (${notes.length})` : ""}`} description="Notes for the team about this project. Staff only; only an admin can delete a note.">
        <ProjectNotes projectId={p.id} notes={notes} canDelete={isAdmin} idPrefix="admin-note" />
      </SectionCard>

      <SectionCard id="contacts" title="Site contacts" description="Sales Manager, Resource Team and other people at the site. Staff only.">
        <ContactsEditor projectId={p.id} contacts={contacts} />
      </SectionCard>

      <SectionCard
        id="configurations"
        title="Configurations & prices"
        description="Unit types (1 RK to 6 BHK, converted units, jodi), sizes and prices. The builder asking price is public; the sellable price, units available and notes are staff-only."
      >
        {p.configurations.length > 0 ? (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className={tableCls}>
              <caption className="sr-only">Current configurations</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Type</th>
                  <th scope="col" className={thCls}>Carpet area</th>
                  <th scope="col" className={thCls}>Builder asking</th>
                  <th scope="col" className={thCls}>Sellable <span className="font-normal text-ink-3">(staff)</span></th>
                  <th scope="col" className={thCls}>Available</th>
                  <th scope="col" className={thCls}>Confidence</th>
                  <th scope="col" className={thCls}>Source</th>
                  <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {p.configurations.map((c) => (
                  <tr key={c.id}>
                    <td className={`${tdCls} whitespace-nowrap font-medium text-ink`}>{c.label}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{sqft(c.carpet_sqft_min, c.carpet_sqft_max)}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`} data-asking>{rupees(c.asking_price_inr)}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`} data-sellable>{rupees(c.sellable_price_inr)}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{c.units_available ?? "–"}{c.notes ? <span className="block max-w-48 whitespace-normal text-xs text-ink-2">{c.notes}</span> : null}</td>
                    <td className={tdCls}><ConfidenceTag level={c.confidence} /></td>
                    <td className={`${tdCls} min-w-48 text-xs text-ink-2`}><SourceRef value={c.source_ref} /></td>
                    <td className={`${tdCls} text-right`}>
                      <div className="flex flex-col items-end gap-2">
                        <EditConfig
                          projectId={p.id}
                          c={{
                            id: Number(c.id), label: c.label, carpetMin: c.carpet_sqft_min, carpetMax: c.carpet_sqft_max, askingPrice: c.asking_price_inr, sellablePrice: c.sellable_price_inr,
                            sourceRef: c.source_ref, confidence: c.confidence, structure: structureOf(c), unitsAvailable: c.units_available, notes: c.notes,
                          }}
                        />
                        <RemoveConfig projectId={p.id} configId={Number(c.id)} label={c.label} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-ink-2">No sizes or prices yet. The public page shows “Unavailable” until a sourced value is added.</p>
        )}
        <ConfigForm projectId={p.id} />
      </SectionCard>

      <SectionCard
        id="media"
        title="Photos & videos"
        description="Upload or capture on site. Photos are compressed and their location data removed; videos are compressed after upload. Only items with display rights appear on the public page."
      >
        {media.length > 0 ? <MediaList projectId={p.id} items={media} mode="media" /> : (
          <EmptyState icon={ImageSquare} title="No photos or videos yet">
            Take photos and videos at the site, or upload them below.
          </EmptyState>
        )}
        <MediaUploader projectId={p.id} mode="media" developerName={p.developer_name} />
        <MediaForm projectId={p.id} />
      </SectionCard>

      <SectionCard
        id="documents"
        title="Documents"
        description="Floor plans, flat layouts, brochures, price sheets and approvals. Price sheets, payment plans, approvals and legal papers are always staff-only."
      >
        {docs.length > 0 ? <MediaList projectId={p.id} items={docs} mode="documents" /> : <p className="text-sm text-ink-2">No documents yet.</p>}
        <MediaUploader projectId={p.id} mode="documents" developerName={p.developer_name} />
      </SectionCard>

      {isEditor && (<>
      <SectionCard id="parking" title="Parking">
        {ed.reraId ? rows("parking") : noReg}
      </SectionCard>

      <SectionCard id="legal" title="Legal & financial" description="Complaints, appeals, court cases, encumbrances and research findings. Pending items stay hidden from the public page.">
        {ed.reraId && ctx ? (
          <div className="space-y-8">
            {group("declarations", ed.details, ed.held.details)}
            {rows("litigation")}
            {rows("encumbrances")}
            <div className="space-y-3" data-findings>
              <h3 className="text-base font-semibold text-ink">Research findings <span className="font-normal text-ink-3">({ed.findings.length})</span></h3>
              {ed.findings.length === 0 ? (
                <p className="text-sm text-ink-2">No research findings for this registration or promoter.</p>
              ) : (
                <ul className="space-y-3">
                  {ed.findings.map((f) => (
                    <li key={f.id} className="space-y-2 rounded-lg border border-line bg-surface p-3 text-sm sm:p-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium text-ink wrap-anywhere">{f.title}</p>
                        <ReviewBadge status={f.reviewStatus} />
                        <Badge>{f.type.replace(/_/g, " ")}</Badge>
                      </div>
                      {f.detail && <p className="wrap-anywhere text-ink-2">{f.detail}</p>}
                      <p className="text-xs text-ink-3">Source: {f.sourceUrl ? <SourceRef value={f.sourceUrl} /> : f.sourceName}</p>
                      <ReviewForm ctx={ctx} kind="finding" id={f.id} status={f.reviewStatus} label={f.title} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : noReg}
      </SectionCard>

      <SectionCard id="registrations" title="Registrations" description="RERA registrations grouped into this project (phases or wings).">
        <div className="overflow-x-auto rounded-md border border-line">
          <table className={tableCls}>
            <caption className="sr-only">RERA registrations in this project</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>RERA ID</th>
                <th scope="col" className={thCls}>Registered name</th>
                <th scope="col" className={thCls}>Status</th>
                <th scope="col" className={thCls}>Grouping</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {p.registrations.map((r) => (
                <tr key={r.rera_id}>
                  <td className={`${tdCls} whitespace-nowrap font-mono text-xs`}>{r.rera_id}</td>
                  <td className={`${tdCls} min-w-48`}>{r.registered_name}</td>
                  <td className={tdCls}><StatusChip status={r.status} /></td>
                  <td className={`${tdCls} text-ink-2`}>{r.grouping_method ?? "Unavailable"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <GroupForm projectId={p.id} />
        {ed.regs.length > 1 && (
          <nav aria-label="Registration being edited" className="rounded-md bg-surface-2 p-3 text-sm">
            <p className="font-medium text-ink">The sections below edit one registration at a time:</p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {ed.regs.map((r) => (
                <li key={r.rera_id}>
                  <Link
                    href={`/admin/projects/${p.id}?rera=${r.rera_id}#registry`}
                    aria-current={r.rera_id === ed.reraId ? "true" : undefined}
                    className="tap inline-flex items-center rounded-md border border-line bg-surface px-3 font-mono text-xs text-ink hover:border-line-strong aria-[current=true]:border-accent aria-[current=true]:bg-accent-soft"
                  >
                    {r.rera_id}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </SectionCard>

      <SectionCard
        id="registry"
        title="Registry record"
        description={ed.reraId ? (
          <>
            Registration <span className="font-mono">{ed.reraId}</span>. Every save needs a source, is audited and recomputes the risk assessment
            {ed.risk ? ` (now v${ed.risk.version}, ${ed.risk.band})` : ""}.
          </>
        ) : undefined}
      >
        {ed.reraId ? group("registration", ed.registration, ed.held.registration) : noReg}
      </SectionCard>

      <SectionCard id="status" title="Status & planning">
        {ed.reraId ? group("status", ed.details, ed.held.details) : noReg}
      </SectionCard>

      <SectionCard id="land" title="Land & ownership">
        {ed.reraId ? group("land", ed.details, ed.held.details) : noReg}
      </SectionCard>

      <SectionCard id="rera-address" title="MahaRERA address">
        {ed.reraId ? group("address", ed.details, ed.held.details) : noReg}
      </SectionCard>

      <SectionCard id="promoter" title="Promoter & directors">
        {ed.reraId ? (
          <div className="space-y-8">
            {ed.developer ? group("developer", ed.developer, ed.held.developer) : <p className="text-sm text-ink-2">No promoter company is linked to this registration.</p>}
            {group("promoter", ed.details, ed.held.details)}
            {rows("persons")}
            {rows("professionals")}
            {rows("agents")}
          </div>
        ) : noReg}
      </SectionCard>

      <SectionCard id="building" title="Buildings & construction">
        {ed.reraId ? <div className="space-y-8">{rows("buildings")}{rows("qpr")}</div> : noReg}
      </SectionCard>

      <SectionCard id="units" title="Apartments & units">
        {ed.reraId ? rows("unitTypes") : noReg}
      </SectionCard>

      {isAdmin && (
        <SectionCard
          id="public-access"
          title="Public access"
          description={<>What public visitors see on this project&apos;s page, where it differs from the <Link href="/admin/public-access" className="font-medium text-accent underline">global settings</Link>. Items without an override inherit the global setting. Staff always see everything.</>}
        >
          <ProjectPublicAccess projectId={p.id} />
        </SectionCard>
      )}

      <SectionCard id="provenance" title="Provenance" description="Where each current value came from, who confirmed it and when.">
        {p.provenance.length > 0 ? (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className={tableCls}>
              <caption className="sr-only">Provenance of current values</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Field</th>
                  <th scope="col" className={thCls}>Confidence</th>
                  <th scope="col" className={thCls}>Source</th>
                  <th scope="col" className={thCls}>Recorded (UTC)</th>
                  <th scope="col" className={thCls}>By</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {p.provenance.map((f, i) => (
                  <tr key={i}>
                    <td className={`${tdCls} whitespace-nowrap font-medium`}>{f.field_name}</td>
                    <td className={tdCls}><ConfidenceTag level={f.confidence} /></td>
                    <td className={`${tdCls} min-w-48 text-xs text-ink-2`}><SourceRef value={f.source_ref} /></td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums text-xs text-ink-2`}>{f.retrieved_at}</td>
                    <td className={`${tdCls} text-xs text-ink-2`}>{f.email ?? "System"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState icon={ShieldCheck} title="Registry values only">
            No editor has changed this project yet; every value comes from the registry snapshot.
          </EmptyState>
        )}
      </SectionCard>
      </>)}
    </div>
  );
}
