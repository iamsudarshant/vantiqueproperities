import Link from "next/link";
import { requireRole } from "@/lib/authz";
import { PageHeader, SectionCard } from "@/components/admin/Page";
import { Buildings, MagnifyingGlass } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";
import { query } from "@/lib/db";
import { areaOptions, prefillFrom, searchBuilders, searchDevelopers } from "@/lib/field/new-project";
import { NewProjectForm } from "./NewProjectForm";

export const dynamic = "force-dynamic";

/**
 * Add another project for a developer or builder (owner request 2026-12-16), e.g. a pre-launch tower with no MahaRERA
 * registration yet. Agents and above; saved as a draft until an editor publishes it.
 */
export default async function NewProject({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireRole("agent");
  const sp = await searchParams;
  const from = Number(sp.from) || null;
  const pre = from ? await prefillFrom(from) : null;
  const developerId = Number(sp.developer) || pre?.developer_id || null;
  const builderId = Number(sp.builder) || (!developerId ? pre?.builder_id : null) || null;
  const [dev] = developerId ? await query<{ id: number; legal_name: string }>("SELECT id, legal_name FROM developers WHERE id = ?", [developerId]) : [];
  const [bld] = builderId ? await query<{ id: number; name: string }>("SELECT id, name FROM builders WHERE id = ?", [builderId]) : [];
  const dq = (sp.dq ?? "").slice(0, 100);
  const [devs, blds, areas] = await Promise.all([dq ? searchDevelopers(dq) : [], dq ? searchBuilders(dq) : [], areaOptions()]);
  const keep = from ? `&from=${from}` : "";

  return (
    <div className="space-y-6">
      <PageHeader
        back={from ? { href: `/admin/projects/${from}`, label: "Back to project" } : { href: "/admin/projects", label: "Projects" }}
        title="New project"
        description="Add a project for a developer or builder that is not in the MahaRERA list yet (pre-launch, a new phase…). It is saved as a draft; after saving you can drop its pin and add contacts, configurations, photos and documents."
      />

      <SectionCard id="developer" title="1. Developer or builder">
        {dev || bld ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Buildings size={20} aria-hidden className="text-ink-3" />
            <span className="font-medium text-ink" data-chosen-developer>{dev?.legal_name ?? bld?.name}</span>
            <span className="text-ink-3">{dev ? "(promoter company)" : "(builder brand)"}</span>
            <Link href={`/admin/projects/new?change=1${keep}`} className={btn({ variant: "ghost", size: "sm" })}>Change</Link>
          </div>
        ) : null}
        {(!dev && !bld) || sp.change ? (
          <form role="search" className="space-y-3" action="/admin/projects/new">
            {from && <input type="hidden" name="from" value={from} />}
            <input type="hidden" name="change" value="1" />
            <label htmlFor="dq" className="block text-sm font-medium text-ink">Search developers and builders</label>
            <div className="flex max-w-xl gap-2">
              <input id="dq" name="dq" defaultValue={dq} minLength={2} placeholder="e.g. Lodha, Godrej, Runwal" className={inputCls} />
              <button className={btn({ variant: "secondary", className: "shrink-0" })}><MagnifyingGlass size={20} aria-hidden />Search</button>
            </div>
            {dq && devs.length + blds.length === 0 && <p className="text-sm text-ink-2">No developer or builder matches “{dq}”.</p>}
            {(devs.length > 0 || blds.length > 0) && (
              <ul className="divide-y divide-line rounded-md border border-line bg-surface text-sm" aria-label="Matching developers and builders">
                {blds.map((b) => (
                  <li key={`b${b.id}`}>
                    <Link href={`/admin/projects/new?builder=${b.id}${keep}`} className="tap flex items-center justify-between gap-2 px-3 py-2 hover:bg-surface-2">
                      <span className="font-medium text-ink">{b.name}</span><span className="text-xs text-ink-3">Builder · {b.host}</span>
                    </Link>
                  </li>
                ))}
                {devs.map((d) => (
                  <li key={`d${d.id}`}>
                    <Link href={`/admin/projects/new?developer=${d.id}${keep}`} className="tap flex items-center justify-between gap-2 px-3 py-2 hover:bg-surface-2">
                      <span className="font-medium text-ink">{d.legal_name}</span><span className="text-xs text-ink-3">{Number(d.n)} project{Number(d.n) === 1 ? "" : "s"}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </form>
        ) : null}
      </SectionCard>

      {(dev || bld) && !sp.change && (
        <SectionCard id="details" title="2. Project details">
          <NewProjectForm
            developerId={dev ? Number(dev.id) : null}
            builderId={bld ? Number(bld.id) : null}
            areas={areas}
            defaults={{ districtId: pre?.district_id ? Number(pre.district_id) : null, talukaId: pre?.taluka_id ? Number(pre.taluka_id) : null, projectType: pre?.project_type ?? "residential" }}
          />
        </SectionCard>
      )}
    </div>
  );
}
