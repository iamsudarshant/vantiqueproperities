import "server-only";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { z } from "zod";
import { pool, query } from "@/lib/db";
import { writeAudit } from "@/lib/audit";
import { slugify } from "@/lib/content/content-schema";
import { ADMIN_EDIT_SOURCE_TYPE } from "@/lib/dd/merge-pure";
import { ADMIN_EDIT_SOURCE_NAME } from "@/lib/dd/source-label";

/**
 * Manual projects (owner request 2026-12-16): staff add another project for a developer or builder that has no
 * MahaRERA registration yet (pre-launch, upcoming phase…). Saved as a DRAFT (unpublished) until an editor publishes
 * it. The registry importer never touches it (recomputeProjects only updates projects with registrations).
 */
export const newProjectSchema = z.object({
  name: z.string().trim().min(2, "Enter the project name.").max(300),
  developerId: z.coerce.number().int().positive().nullable(),
  builderId: z.coerce.number().int().positive().nullable(),
  projectType: z.enum(["residential", "commercial", "mixed", "plotted", "others"]).nullable(),
  districtId: z.coerce.number().int().positive({ message: "Choose a district." }),
  talukaId: z.coerce.number().int().positive().nullable(),
  address: z.string().trim().max(600).transform((s) => s || null),
  pincode: z.string().trim().transform((s, ctx) => {
    if (!s) return null;
    if (!/^4\d{5}$/.test(s)) {
      ctx.addIssue({ code: "custom", message: "Pincode: 6 digits starting with 4 (Maharashtra)." });
      return z.NEVER;
    }
    return s;
  }),
  description: z.string().trim().max(5000).transform((s) => s || null),
  sourceNote: z.string().trim().min(5, "Say where this information comes from (site visit, developer brochure…).").max(1000),
}).refine((v) => v.developerId || v.builderId, { message: "Choose the developer or builder.", path: ["developerId"] });

export type NewProjectInput = z.infer<typeof newProjectSchema>;

export function newProjectFromForm(form: FormData) {
  const s = (k: string) => String(form.get(k) ?? "").trim();
  const opt = (k: string) => (s(k) ? s(k) : null);
  return newProjectSchema.safeParse({
    name: s("name"), developerId: opt("developerId"), builderId: opt("builderId"), projectType: opt("projectType"),
    districtId: s("districtId"), talukaId: opt("talukaId"), address: s("address"), pincode: s("pincode"),
    description: s("description"), sourceNote: s("sourceNote"),
  });
}

/** Creates the draft project and returns its id. */
export async function createManualProject(v: NewProjectInput, userId: number): Promise<number> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const developerId = v.developerId;
    let groupId: number | null = null, devName: string | null = null;
    let builder: RowDataPacket | null = null;
    if (v.builderId) {
      [[builder]] = await conn.query<RowDataPacket[]>("SELECT id, name, website, developer_group_id FROM builders WHERE id = ?", [v.builderId]);
      if (!builder) throw new Error("Unknown builder.");
      groupId = builder.developer_group_id == null ? null : Number(builder.developer_group_id);
      devName = builder.name;
    }
    if (developerId) {
      const [[d]] = await conn.query<RowDataPacket[]>("SELECT id, group_id, legal_name FROM developers WHERE id = ?", [developerId]);
      if (!d) throw new Error("Unknown developer.");
      groupId = d.group_id == null ? groupId : Number(d.group_id);
      devName = d.legal_name;
    }
    const [[district]] = await conn.query<RowDataPacket[]>("SELECT id, name FROM geo_areas WHERE id = ? AND level = 'district'", [v.districtId]);
    if (!district) throw new Error("Choose a district.");
    let taluka: RowDataPacket | null = null;
    if (v.talukaId) {
      [[taluka]] = await conn.query<RowDataPacket[]>("SELECT id, name FROM geo_areas WHERE id = ? AND level = 'taluka' AND parent_id = ?", [v.talukaId, v.districtId]);
      if (!taluka) throw new Error("That taluka is not in the chosen district.");
    }
    const [[dupe]] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM projects WHERE name = ? AND (developer_id <=> ?) AND district_id = ? LIMIT 1", [v.name, developerId, v.districtId],
    );
    if (dupe) throw new Error(`A project with this name already exists for this developer in ${district.name} (project #${dupe.id}).`);
    const [[src]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'admin_entry'");
    const base = slugify(`${v.name} ${taluka?.name ?? district.name}`) || "project";
    const [[taken]] = await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM projects WHERE slug = ? OR slug LIKE ?", [base, `${base}-%`]);
    const slug = Number(taken.n) === 0 ? base : `${base}-${Date.now().toString(36)}`;
    const searchText = [v.name, devName, taluka?.name, district.name, v.pincode].filter(Boolean).join(" ");
    const [res] = await conn.query<ResultSetHeader>(
      `INSERT INTO projects (slug, name, developer_group_id, developer_id, project_type, district_id, taluka_id, address, pincode, location_status,
                             derived_status, description, search_text, is_published, confidence, primary_source_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'unknown', ?, ?, 0, 'indicative', ?, ?)`,
      [slug, v.name, groupId, developerId, v.projectType, v.districtId, taluka?.id ?? null, v.address, v.pincode, v.description, searchText, src.id, userId],
    );
    const projectId = res.insertId;
    if (builder) {
      await conn.query(
        `INSERT INTO builder_projects (builder_id, project_id, rera_ids, site_status, relation, evidence_url, checked_at)
         VALUES (?, ?, '', 'upcoming', 'own_promoter', ?, CURRENT_DATE())`,
        [builder.id, projectId, String(builder.website ?? "Staff entry").slice(0, 1000)],
      );
    }
    await conn.query(
      `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_type, source_ref, retrieved_at, verified_by,
                                     confidence, confidence_score, extraction_method)
       VALUES ('project', ?, 'name', ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, 'indicative', 0.8, 'manual')`,
      [String(projectId), JSON.stringify(v.name), src.id, ADMIN_EDIT_SOURCE_NAME, ADMIN_EDIT_SOURCE_TYPE, v.sourceNote, userId],
    );
    await writeAudit(conn, userId, "project.create_manual", "project", projectId, { after: { ...v, slug } });
    await conn.commit();
    return projectId;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/** Districts and their talukas for the form. */
export async function areaOptions() {
  const rows = await query<{ id: number; name: string; level: string; parent_id: number | null }>(
    "SELECT id, name, level, parent_id FROM geo_areas WHERE level IN ('district','taluka') ORDER BY name",
  );
  const districts = rows.filter((r) => r.level === "district").map((d) => ({
    id: Number(d.id), name: d.name, talukas: rows.filter((t) => t.level === "taluka" && Number(t.parent_id) === Number(d.id)).map((t) => ({ id: Number(t.id), name: t.name })),
  }));
  return districts;
}

/** Developer (promoter company) search for the form: name or RERA project name. */
export async function searchDevelopers(q: string) {
  const t = q.trim();
  if (t.length < 2) return [];
  const like = `%${t.replace(/[%_\\]/g, "\\$&")}%`;
  return query<{ id: number; legal_name: string; n: number }>(
    `SELECT d.id, d.legal_name, (SELECT COUNT(*) FROM projects p WHERE p.developer_id = d.id) n
       FROM developers d WHERE d.legal_name LIKE ? ORDER BY n DESC, d.legal_name LIMIT 20`,
    [like],
  );
}

export async function searchBuilders(q: string) {
  const t = q.trim();
  if (t.length < 2) return [];
  const like = `%${t.replace(/[%_\\]/g, "\\$&")}%`;
  return query<{ id: number; name: string; host: string }>("SELECT id, name, host FROM builders WHERE name LIKE ? OR host LIKE ? ORDER BY name LIMIT 10", [like, like]);
}

/** Prefill from an existing project ("add another project for this developer"). */
export async function prefillFrom(projectId: number) {
  const [p] = await query<{ developer_id: number | null; legal_name: string | null; district_id: number | null; taluka_id: number | null; project_type: string | null; builder_id: number | null; builder_name: string | null }>(
    `SELECT p.developer_id, d.legal_name, p.district_id, p.taluka_id, p.project_type,
            (SELECT bp.builder_id FROM builder_projects bp WHERE bp.project_id = p.id LIMIT 1) builder_id,
            (SELECT b.name FROM builder_projects bp JOIN builders b ON b.id = bp.builder_id WHERE bp.project_id = p.id LIMIT 1) builder_name
       FROM projects p LEFT JOIN developers d ON d.id = p.developer_id WHERE p.id = ?`,
    [projectId],
  );
  return p ?? null;
}
