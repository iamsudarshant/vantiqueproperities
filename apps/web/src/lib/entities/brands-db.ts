/**
 * Brand linking: DB reads and writes (see brands.ts for the pure suggestion logic, docs/ENTITIES.md).
 * Every link and unlink is transactional, audit-logged (audit_log) and recorded in record_history.
 */
import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from "@/lib/pg-compat";
import { suggestBrands, type BrandDirector, type BrandProject, type BrandPromoter, type BrandSuggestion } from "./brands";

export type LinkMethod = "manual" | "suggestion" | "seed";
/** 'confirmed' links are used by public pages (developer directory / pages, project pages); 'suggested' ones are not. */
export type LinkStatus = "suggested" | "confirmed";
export type LinkInput = {
  developerId: number; evidence: string; confidence: number; method: LinkMethod; userId: number | null;
  /** Default: 'suggested' for rule-based seeds, 'confirmed' for editor links (manual / confirmed suggestion). */
  status?: LinkStatus;
};
export const defaultLinkStatus = (method: LinkMethod): LinkStatus => (method === "seed" ? "suggested" : "confirmed");

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 150) || "brand";

export function validateLinkMeta(evidence: string, confidence: string | number): { ok: true; evidence: string; confidence: number } | { ok: false; error: string } {
  const ev = String(evidence ?? "").trim();
  if (ev.length < 8) return { ok: false, error: "Evidence is required: a URL or a note of at least 8 characters." };
  if (ev.length > 1000) return { ok: false, error: "Evidence is too long (1000 characters max)." };
  const c = Number(confidence);
  if (!Number.isFinite(c) || c < 0 || c > 1) return { ok: false, error: "Confidence must be between 0 and 1." };
  return { ok: true, evidence: ev, confidence: Math.round(c * 100) / 100 };
}

async function audit(conn: PoolConnection | Pool, userId: number | null, action: string, entityType: string, entityId: number, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    userId, action, entityType, String(entityId), JSON.stringify(diff),
  ]);
}

/** Finds the brand group for a token, or creates it (developer_groups + brand_groups). */
export async function ensureBrandGroup(conn: PoolConnection, name: string, token: string | null, userId: number | null): Promise<number> {
  const tok = token ? token.toUpperCase().slice(0, 80) : null;
  if (tok) {
    const [[g]] = await conn.query<RowDataPacket[]>("SELECT group_id FROM brand_groups WHERE brand_token = ?", [tok]);
    if (g) return Number(g.group_id);
  }
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 200);
  if (clean.length < 2) throw new Error("Brand name is required.");
  let slug = `brand-${slugify(clean)}`;
  const [[taken]] = await conn.query<RowDataPacket[]>("SELECT id FROM developer_groups WHERE slug = ?", [slug]);
  if (taken) slug = `${slug}-${Date.now().toString(36)}`;
  const evidence = JSON.stringify({ method: "brand_link", kind: "brand", token: tok });
  const [res] = await conn.query<ResultSetHeader>(
    "INSERT INTO developer_groups (name, slug, confidence, linking_evidence_json) VALUES (?, ?, 'indicative', ?)",
    [clean, slug, evidence],
  );
  const id = Number(res.insertId);
  await conn.query("INSERT INTO brand_groups (group_id, brand_token, created_by) VALUES (?, ?, ?)", [id, tok, userId]);
  await audit(conn, userId, "brand.create", "developer_group", id, { name: clean, token: tok });
  return id;
}

/**
 * Link one promoter to a brand group. Its spelling variants (same resolver legal-entity group) move with it,
 * each with its own link row. Returns the developer ids linked.
 */
export async function linkPromoter(conn: PoolConnection, groupId: number, input: LinkInput): Promise<number[]> {
  const [[bg]] = await conn.query<RowDataPacket[]>("SELECT g.id, g.name FROM brand_groups b JOIN developer_groups g ON g.id = b.group_id WHERE b.group_id = ?", [groupId]);
  if (!bg) throw new Error("Brand group not found.");
  const [[d]] = await conn.query<RowDataPacket[]>("SELECT id, group_id FROM developers WHERE id = ? FOR UPDATE", [input.developerId]);
  if (!d) throw new Error("Promoter not found.");
  const ids = new Set<number>([Number(d.id)]);
  if (d.group_id != null && Number(d.group_id) !== groupId) {
    const [[isResolver]] = await conn.query<RowDataPacket[]>("SELECT 1 x FROM resolver_groups WHERE group_id = ?", [d.group_id]);
    if (isResolver) {
      const [sib] = await conn.query<RowDataPacket[]>("SELECT id FROM developers WHERE group_id = ? FOR UPDATE", [d.group_id]);
      for (const s of sib) ids.add(Number(s.id));
    }
  }
  const status: LinkStatus = input.status ?? defaultLinkStatus(input.method);
  const linked: number[] = [];
  for (const id of ids) {
    const [[row]] = await conn.query<RowDataPacket[]>("SELECT id, legal_name, group_id, group_match_method, group_match_confidence FROM developers WHERE id = ?", [id]);
    if (Number(row.group_id) === groupId) continue;
    const evidence = id === input.developerId ? input.evidence : `${input.evidence} (spelling variant of promoter #${input.developerId})`.slice(0, 1000);
    // Moving to another brand closes the previous active link (one active link per promoter; the row is kept).
    await conn.query(
      "UPDATE brand_links SET unlinked_at = NOW(), unlinked_by = ?, unlink_note = ? WHERE developer_id = ? AND unlinked_at IS NULL",
      [input.userId, `superseded by link to group #${groupId}`, id],
    );
    await conn.query(
      `INSERT INTO brand_links (group_id, developer_id, evidence, confidence, method, status, confirmed_by, confirmed_at,
                                prev_group_id, prev_match_method, prev_match_confidence, linked_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        groupId, id, evidence, input.confidence, input.method, status, status === "confirmed" ? input.userId : null,
        status === "confirmed" ? new Date().toISOString().slice(0, 19).replace("T", " ") : null,
        row.group_id, row.group_match_method, row.group_match_confidence, input.userId,
      ],
    );
    await conn.query("UPDATE developers SET group_id = ?, group_match_method = 'manual', group_match_confidence = ? WHERE id = ?", [groupId, input.confidence, id]);
    await conn.query(
      "INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES ('developer', ?, 'group_id', ?, ?, ?, ?)",
      [String(id), row.group_id == null ? null : String(row.group_id), String(groupId), `brand link: ${evidence}`.slice(0, 200), input.userId],
    );
    await audit(conn, input.userId, "brand.link", "developer", id, {
      group_id: groupId, brand: bg.name, evidence, confidence: input.confidence, method: input.method, status, prev_group_id: row.group_id,
    });
    linked.push(id);
  }
  return linked;
}

/**
 * Mark the promoter's active link as confirmed (or back to suggested). Returns false when there is no active link,
 * or it already has that status. Audited as brand.confirm_link / brand.unconfirm_link.
 */
export async function setLinkStatus(conn: PoolConnection, developerId: number, status: LinkStatus, userId: number | null): Promise<boolean> {
  const [[link]] = await conn.query<RowDataPacket[]>(
    `SELECT l.id, l.group_id, l.status FROM brand_links l JOIN developers d ON d.id = l.developer_id AND d.group_id = l.group_id
      WHERE l.developer_id = ? AND l.unlinked_at IS NULL ORDER BY l.id DESC LIMIT 1 FOR UPDATE`,
    [developerId],
  );
  if (!link || link.status === status) return false;
  await conn.query(
    "UPDATE brand_links SET status = ?, confirmed_by = ?, confirmed_at = ? WHERE id = ?",
    [status, status === "confirmed" ? userId : null, status === "confirmed" ? new Date().toISOString().slice(0, 19).replace("T", " ") : null, link.id],
  );
  await audit(conn, userId, status === "confirmed" ? "brand.confirm_link" : "brand.unconfirm_link", "developer", developerId, {
    group_id: Number(link.group_id), from: link.status, to: status,
  });
  return true;
}

/** Reverse an active link: the promoter goes back to its previous group (if it still exists). */
export async function unlinkPromoter(conn: PoolConnection, developerId: number, note: string, userId: number | null): Promise<boolean> {
  const [[link]] = await conn.query<RowDataPacket[]>(
    "SELECT * FROM brand_links WHERE developer_id = ? AND unlinked_at IS NULL ORDER BY id DESC LIMIT 1 FOR UPDATE",
    [developerId],
  );
  if (!link) return false;
  const [[d]] = await conn.query<RowDataPacket[]>("SELECT group_id FROM developers WHERE id = ? FOR UPDATE", [developerId]);
  let prev: number | null = link.prev_group_id == null ? null : Number(link.prev_group_id);
  if (prev != null) {
    const [[g]] = await conn.query<RowDataPacket[]>("SELECT id FROM developer_groups WHERE id = ?", [prev]);
    if (!g) prev = null;
  }
  if (d && Number(d.group_id) === Number(link.group_id)) {
    await conn.query("UPDATE developers SET group_id = ?, group_match_method = ?, group_match_confidence = ? WHERE id = ?", [
      prev, prev == null ? null : link.prev_match_method, prev == null ? null : link.prev_match_confidence, developerId,
    ]);
    await conn.query(
      "INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES ('developer', ?, 'group_id', ?, ?, ?, ?)",
      [String(developerId), String(link.group_id), prev == null ? null : String(prev), `brand unlink: ${note}`.slice(0, 200), userId],
    );
  }
  await conn.query("UPDATE brand_links SET unlinked_at = NOW(), unlinked_by = ?, unlink_note = ? WHERE id = ?", [userId, note.slice(0, 500), link.id]);
  await audit(conn, userId, "brand.unlink", "developer", developerId, { group_id: Number(link.group_id), restored_group_id: prev, note });
  return true;
}

/**
 * Confirm a suggestion: link the given members (re-computed server-side by the caller) to the suggestion's brand in one
 * transaction. Same evidence, confidence (0.7) and method ("suggestion") as the one-click confirm.
 */
export async function confirmSuggestionMembers(pool: Pool, sug: BrandSuggestion, members: BrandSuggestion["members"], userId: number | null): Promise<number[]> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const gid = await ensureBrandGroup(conn, sug.brandName, sug.token, userId);
    const out: number[] = [];
    for (const m of members) {
      const evidence = `confirmed suggestion ${sug.id}: ${m.reason}; ${sug.evidence}`.slice(0, 1000);
      out.push(...(await linkPromoter(conn, gid, { developerId: m.developerId, evidence, confidence: 0.7, method: "suggestion", userId })));
    }
    await conn.commit();
    return out;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

export async function dismissSuggestion(pool: Pool, suggestionId: string, developerId: number, userId: number | null) {
  await pool.query("INSERT IGNORE INTO brand_suggestion_dismissals (suggestion_id, developer_id, dismissed_by) VALUES (?, ?, ?)", [suggestionId.slice(0, 120), developerId, userId]);
  await audit(pool, userId, "brand.dismiss_suggestion", "developer", developerId, { suggestion: suggestionId });
}

/** Inputs for suggestBrands from the live tables. */
export async function loadBrandInputs(pool: Pool): Promise<{ promoters: BrandPromoter[]; projects: BrandProject[]; directors: BrandDirector[] }> {
  const [devs] = await pool.query<RowDataPacket[]>(
    `SELECT d.id, d.legal_name, d.group_id, IF(b.group_id IS NULL, NULL, d.group_id) brand_group_id
       FROM developers d LEFT JOIN brand_groups b ON b.group_id = d.group_id`,
  );
  const [regs] = await pool.query<RowDataPacket[]>("SELECT developer_id, registered_name FROM rera_registrations WHERE developer_id IS NOT NULL");
  const [dirs] = await pool.query<RowDataPacket[]>("SELECT developer_id, din FROM promoter_directors WHERE ceased_on IS NULL");
  return {
    promoters: devs.map((d) => ({
      id: Number(d.id), legalName: String(d.legal_name), groupId: d.group_id == null ? null : Number(d.group_id),
      brandGroupId: d.brand_group_id == null ? null : Number(d.brand_group_id),
    })),
    projects: regs.map((r) => ({ developerId: Number(r.developer_id), name: String(r.registered_name ?? "") })),
    directors: dirs.map((r) => ({ developerId: Number(r.developer_id), din: String(r.din) })),
  };
}

/** Open suggestions (dismissed members removed; suggestions left with no member dropped). */
export async function openSuggestions(pool: Pool): Promise<BrandSuggestion[]> {
  const inputs = await loadBrandInputs(pool);
  const [dis] = await pool.query<RowDataPacket[]>("SELECT suggestion_id, developer_id FROM brand_suggestion_dismissals");
  const dismissed = new Set(dis.map((d) => `${d.suggestion_id}|${Number(d.developer_id)}`));
  return suggestBrands(inputs.promoters, inputs.projects, inputs.directors)
    .map((s) => ({ ...s, members: s.members.filter((m) => !dismissed.has(`${s.id}|${m.developerId}`)) }))
    .filter((s) => s.members.length > 0);
}

export type BrandGroupView = {
  groupId: number; name: string; token: string | null; createdAt: string;
  members: Array<{ developerId: number; legalName: string; evidence: string; confidence: number; method: string; status: LinkStatus; linkedAt: string; projects: number }>;
};

export async function listBrandGroups(pool: Pool): Promise<BrandGroupView[]> {
  const [groups] = await pool.query<RowDataPacket[]>(
    "SELECT b.group_id, g.name, b.brand_token, b.created_at FROM brand_groups b JOIN developer_groups g ON g.id = b.group_id ORDER BY g.name",
  );
  const [links] = await pool.query<RowDataPacket[]>(
    `SELECT l.group_id, l.developer_id, d.legal_name, l.evidence, l.confidence, l.method, l.status, l.linked_at,
            (SELECT COUNT(*) FROM rera_registrations r WHERE r.developer_id = d.id) projects
       FROM brand_links l JOIN developers d ON d.id = l.developer_id
      WHERE l.unlinked_at IS NULL AND d.group_id = l.group_id ORDER BY projects DESC, d.legal_name`,
  );
  return groups.map((g) => ({
    groupId: Number(g.group_id), name: String(g.name), token: g.brand_token ?? null, createdAt: String(g.created_at),
    members: links.filter((l) => Number(l.group_id) === Number(g.group_id)).map((l) => ({
      developerId: Number(l.developer_id), legalName: String(l.legal_name), evidence: String(l.evidence), confidence: Number(l.confidence),
      method: String(l.method), status: l.status === "confirmed" ? "confirmed" : "suggested", linkedAt: String(l.linked_at), projects: Number(l.projects),
    })),
  }));
}
