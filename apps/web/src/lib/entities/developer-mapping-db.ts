import "server-only";
/**
 * Developer mapping (Admin → Developer mapping): reads, suggestions and audited writes.
 * A "developer" is a brand: a developer_groups row listed in brand_groups (migration 024). Promoters are linked with
 * brand_links (status 'suggested' | 'confirmed', migration 029); only confirmed links and per-project overrides
 * (project_developer_overrides) are used by public pages (lib/developer-directory.ts).
 * Every write runs in a transaction and writes audit_log (actor_id, action, entity_type, entity_id, diff_json).
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { displayName } from "../format";
import { isDistinctiveToken, promoterFirstToken } from "./brands";
import { ensureBrandGroup, linkPromoter, setLinkStatus, unlinkPromoter, type LinkStatus } from "./brands-db";
import { evidenceFromSignals, normalisePersonName, rankCandidates, type Candidate, type Signal } from "./developer-mapping";
import { normaliseAddress } from "./normalise";

export async function inTx<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const r = await fn(conn);
    await conn.commit();
    return r;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

export async function audit(conn: PoolConnection, userId: number | null, action: string, entityType: string, entityId: number | string, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    userId, action, entityType, String(entityId), JSON.stringify(diff),
  ]);
}

/* ---------------------------------------------------------------- reads */

export type BrandListRow = { id: number; name: string; slug: string; website: string | null; confirmed: number; suggested: number; overrides: number; hasLogo: boolean };

export async function listBrandsForMapping(q = ""): Promise<BrandListRow[]> {
  const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT g.id, g.name, g.slug, g.website, g.logo_media_id,
            (SELECT COUNT(*) FROM brand_links l JOIN developers d ON d.id = l.developer_id AND d.group_id = l.group_id
              WHERE l.group_id = g.id AND l.unlinked_at IS NULL AND l.status = 'confirmed') confirmed,
            (SELECT COUNT(*) FROM brand_links l JOIN developers d ON d.id = l.developer_id AND d.group_id = l.group_id
              WHERE l.group_id = g.id AND l.unlinked_at IS NULL AND l.status = 'suggested') suggested,
            (SELECT COUNT(*) FROM project_developer_overrides o WHERE o.group_id = g.id) overrides
       FROM brand_groups b JOIN developer_groups g ON g.id = b.group_id
      WHERE (? = '' OR g.name LIKE ?)
      ORDER BY g.name`,
    [q, like],
  );
  return rows.map((r) => ({
    id: Number(r.id), name: String(r.name), slug: String(r.slug), website: r.website ?? null, confirmed: Number(r.confirmed),
    suggested: Number(r.suggested), overrides: Number(r.overrides), hasLogo: r.logo_media_id != null,
  }));
}

export type MemberRow = { developerId: number; legalName: string; slug: string; status: LinkStatus; method: string; evidence: string; confidence: number; linkedAt: string; projects: number };
export type OverrideRow = { projectId: number; projectName: string; projectSlug: string; reraIds: string; promoter: string | null; note: string; createdAt: string };

export async function getBrandForMapping(groupId: number) {
  const [[g]] = await pool().query<RowDataPacket[]>(
    `SELECT g.id, g.name, g.slug, g.website, g.logo_media_id, b.brand_token, m.review_status logo_status, m.display_approved logo_approved
       FROM brand_groups b JOIN developer_groups g ON g.id = b.group_id LEFT JOIN media_assets m ON m.id = g.logo_media_id
      WHERE g.id = ?`,
    [groupId],
  );
  if (!g) return null;
  const [members] = await pool().query<RowDataPacket[]>(
    `SELECT d.id, d.legal_name, d.slug, l.status, l.method, l.evidence, l.confidence, l.linked_at,
            (SELECT COUNT(*) FROM projects p WHERE p.developer_id = d.id AND p.is_published = 1) projects
       FROM brand_links l JOIN developers d ON d.id = l.developer_id AND d.group_id = l.group_id
      WHERE l.group_id = ? AND l.unlinked_at IS NULL
      ORDER BY l.status = 'confirmed' DESC, projects DESC, d.legal_name`,
    [groupId],
  );
  const [ovr] = await pool().query<RowDataPacket[]>(
    `SELECT o.project_id, p.name, p.slug, d.legal_name, o.note, o.created_at,
            (SELECT GROUP_CONCAT(rr.rera_id ORDER BY rr.registration_date SEPARATOR ', ') FROM rera_registrations rr WHERE rr.project_id = p.id) rera_ids
       FROM project_developer_overrides o JOIN projects p ON p.id = o.project_id LEFT JOIN developers d ON d.id = p.developer_id
      WHERE o.group_id = ? ORDER BY p.name`,
    [groupId],
  );
  return {
    id: Number(g.id), name: String(g.name), slug: String(g.slug), website: g.website ?? null, token: g.brand_token ?? null,
    logo: g.logo_media_id == null ? null : { id: Number(g.logo_media_id), status: String(g.logo_status ?? "pending"), approved: Number(g.logo_approved ?? 0) === 1 },
    members: members.map((m) => ({
      developerId: Number(m.id), legalName: String(m.legal_name), slug: String(m.slug), status: (m.status === "confirmed" ? "confirmed" : "suggested") as LinkStatus,
      method: String(m.method), evidence: String(m.evidence), confidence: Number(m.confidence), linkedAt: String(m.linked_at), projects: Number(m.projects),
    })),
    overrides: ovr.map((o) => ({
      projectId: Number(o.project_id), projectName: displayName(String(o.name)), projectSlug: String(o.slug), reraIds: String(o.rera_ids ?? ""),
      promoter: o.legal_name ? String(o.legal_name) : null, note: String(o.note), createdAt: String(o.created_at),
    })),
  };
}

export type PromoterHit = { developerId: number; legalName: string; projects: number; brand: { id: number; name: string; status: LinkStatus } | null };

/** Promoter search by legal name or #id (for linking). */
export async function searchPromotersForMapping(q: string, limit = 30): Promise<PromoterHit[]> {
  const t = q.trim();
  if (t.length < 2) return [];
  const id = /^#?\d+$/.test(t) ? Number(t.replace("#", "")) : null;
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT d.id, d.legal_name,
            (SELECT COUNT(*) FROM projects p WHERE p.developer_id = d.id AND p.is_published = 1) projects,
            g.id gid, g.name gname, l.status
       FROM developers d
       LEFT JOIN brand_groups b ON b.group_id = d.group_id
       LEFT JOIN developer_groups g ON g.id = b.group_id
       LEFT JOIN brand_links l ON l.developer_id = d.id AND l.group_id = d.group_id AND l.unlinked_at IS NULL
      WHERE ${id ? "d.id = ?" : "d.legal_name LIKE ?"}
      ORDER BY projects DESC, d.legal_name LIMIT ?`,
    [id ?? `%${t.replace(/[%_\\]/g, "\\$&")}%`, limit],
  );
  return rows.map((r) => ({
    developerId: Number(r.id), legalName: String(r.legal_name), projects: Number(r.projects),
    brand: r.gid == null ? null : { id: Number(r.gid), name: String(r.gname), status: r.status === "confirmed" ? "confirmed" : "suggested" },
  }));
}

/** Dismissal key for mapping suggestions of one developer (brand_suggestion_dismissals). */
export const mappingSuggestionId = (groupId: number) => `map:${groupId}`;

/**
 * Suggested promoters for a developer, from real signals only (see developer-mapping.ts). Never applied automatically.
 */
export async function suggestPromotersForBrand(groupId: number, limit = 40): Promise<Candidate[]> {
  const brand = await getBrandForMapping(groupId);
  if (!brand) return [];
  const memberIds = brand.members.map((m) => m.developerId);
  const [dis] = await pool().query<RowDataPacket[]>("SELECT developer_id FROM brand_suggestion_dismissals WHERE suggestion_id = ?", [mappingSuggestionId(groupId)]);
  const exclude = new Set<number>([...memberIds, ...dis.map((d) => Number(d.developer_id))]);
  type Hit = { developerId: number; legalName: string; projects: number; currentBrand: string | null; signal: Signal };
  const hits: Hit[] = [];
  const ids = memberIds.length ? memberIds : [0];
  const info = async (devIds: number[]) => {
    if (!devIds.length) return new Map<number, { legalName: string; projects: number; currentBrand: string | null }>();
    const [rows] = await pool().query<RowDataPacket[]>(
      `SELECT d.id, d.legal_name, (SELECT COUNT(*) FROM projects p WHERE p.developer_id = d.id AND p.is_published = 1) projects,
              IF(b.group_id IS NOT NULL AND d.group_id <> ?, g.name, NULL) cur
         FROM developers d LEFT JOIN brand_groups b ON b.group_id = d.group_id LEFT JOIN developer_groups g ON g.id = d.group_id
        WHERE d.id IN (?)`,
      [groupId, devIds],
    );
    return new Map(rows.map((r) => [Number(r.id), { legalName: String(r.legal_name), projects: Number(r.projects), currentBrand: r.cur ?? null }]));
  };
  const add = async (pairs: Array<{ id: number; signal: Signal }>) => {
    const fresh = pairs.filter((p) => !exclude.has(p.id));
    const m = await info([...new Set(fresh.map((p) => p.id))]);
    for (const p of fresh) {
      const i = m.get(p.id);
      if (i) hits.push({ developerId: p.id, ...i, signal: p.signal });
    }
  };

  // website: promoters attached to the same official site as a member, or to a site of this developer.
  const [web] = await pool().query<RowDataPacket[]>(
    `SELECT DISTINCT e2.developer_id, s.host FROM developer_site_entities e2 JOIN developer_sites s ON s.id = e2.site_id
      WHERE e2.site_id IN (SELECT e1.site_id FROM developer_site_entities e1 WHERE e1.developer_id IN (?)) OR s.group_id = ?`,
    [ids, groupId],
  );
  await add(web.map((r) => ({ id: Number(r.developer_id), signal: { kind: "website" as const, detail: String(r.host) } })));

  // director: shared current DIN.
  const [dir] = await pool().query<RowDataPacket[]>(
    `SELECT DISTINCT p2.developer_id, p2.din FROM promoter_directors p1 JOIN promoter_directors p2 ON p2.din = p1.din AND p2.developer_id <> p1.developer_id
      WHERE p1.developer_id IN (?) AND p1.ceased_on IS NULL AND p2.ceased_on IS NULL`,
    [ids],
  );
  await add(dir.map((r) => ({ id: Number(r.developer_id), signal: { kind: "director" as const, detail: `DIN ${r.din}` } })));

  // address: same normalised registered office address.
  const [addrRows] = await pool().query<RowDataPacket[]>("SELECT registered_address FROM developers WHERE id IN (?) AND registered_address IS NOT NULL", [ids]);
  const addrKeys = [...new Set(addrRows.map((r) => normaliseAddress(String(r.registered_address))).filter((x): x is string => !!x && x.length >= 12))];
  if (addrKeys.length) {
    const [others] = await pool().query<RowDataPacket[]>("SELECT id, registered_address FROM developers WHERE registered_address IS NOT NULL AND id NOT IN (?)", [ids]);
    await add(others.filter((o) => addrKeys.includes(normaliseAddress(String(o.registered_address)) ?? "")).map((o) => ({
      id: Number(o.id), signal: { kind: "address" as const, detail: String(o.registered_address).slice(0, 120) },
    })));
  }

  // person: same person name in MahaRERA promoter filings (no DIN on file → name only).
  const [people] = await pool().query<RowDataPacket[]>("SELECT DISTINCT name FROM rera_promoter_persons WHERE developer_id IN (?)", [ids]);
  const names = [...new Set(people.map((p) => normalisePersonName(String(p.name))).filter((n) => n.split(" ").length >= 2))];
  if (names.length) {
    const [all] = await pool().query<RowDataPacket[]>("SELECT DISTINCT developer_id, name FROM rera_promoter_persons WHERE developer_id IS NOT NULL AND developer_id NOT IN (?)", [ids]);
    await add(all.filter((p) => names.includes(normalisePersonName(String(p.name)))).map((p) => ({
      id: Number(p.developer_id), signal: { kind: "person" as const, detail: `${normalisePersonName(String(p.name))} (same name, not verified by DIN)` },
    })));
  }

  // name / project: the developer's distinctive word (brand token, else first word of the name).
  const token = (brand.token ?? promoterFirstToken(brand.name) ?? "").toUpperCase();
  if (isDistinctiveToken(token)) {
    const [byName] = await pool().query<RowDataPacket[]>(
      "SELECT id, legal_name FROM developers WHERE legal_name LIKE ? OR legal_name LIKE ? OR legal_name LIKE ? LIMIT 400",
      [`${token}%`, `M/S%${token}%`, `THE ${token}%`],
    );
    await add(byName.filter((d) => promoterFirstToken(String(d.legal_name)) === token).map((d) => ({
      id: Number(d.id), signal: { kind: "name" as const, detail: `“${token}”` },
    })));
    const [byProject] = await pool().query<RowDataPacket[]>(
      `SELECT p.developer_id, COUNT(*) n, MIN(p.name) example FROM projects p
        WHERE p.developer_id IS NOT NULL AND (p.name LIKE ? OR p.name LIKE ?) GROUP BY p.developer_id LIMIT 400`,
      [`${token} %`, `% ${token} %`],
    );
    await add(byProject.map((r) => ({
      id: Number(r.developer_id), signal: { kind: "project" as const, detail: `${r.n} project(s), e.g. “${displayName(String(r.example))}”` },
    })));
  }
  return rankCandidates(hits, exclude, limit);
}

/* ---------------------------------------------------------------- writes (each audited) */

/** Create a developer (brand). Website optional (http/https). */
export async function createBrand(name: string, website: string | null, userId: number): Promise<number> {
  return inTx(async (conn) => {
    const clean = name.trim().replace(/\s+/g, " ");
    const [[dup]] = await conn.query<RowDataPacket[]>(
      "SELECT g.id FROM brand_groups b JOIN developer_groups g ON g.id = b.group_id WHERE LOWER(g.name) = LOWER(?)",
      [clean],
    );
    if (dup) throw new Error(`A developer named “${clean}” already exists.`);
    // No brand token: a token makes ensureBrandGroup reuse an existing brand, and editors name brands explicitly here.
    const id = await ensureBrandGroup(conn, clean, null, userId);
    if (website) {
      await conn.query("UPDATE developer_groups SET website = ? WHERE id = ?", [website, id]);
      await audit(conn, userId, "brand.update", "developer_group", id, { website: { from: null, to: website } });
    }
    return id;
  });
}

export async function updateBrand(groupId: number, name: string, website: string | null, userId: number): Promise<boolean> {
  return inTx(async (conn) => {
    const [[g]] = await conn.query<RowDataPacket[]>(
      "SELECT g.name, g.website FROM brand_groups b JOIN developer_groups g ON g.id = b.group_id WHERE g.id = ? FOR UPDATE",
      [groupId],
    );
    if (!g) throw new Error("Developer not found.");
    const diff: Record<string, { from: unknown; to: unknown }> = {};
    if (g.name !== name) diff.name = { from: g.name, to: name };
    if ((g.website ?? null) !== website) diff.website = { from: g.website ?? null, to: website };
    if (!Object.keys(diff).length) return false;
    await conn.query("UPDATE developer_groups SET name = ?, website = ? WHERE id = ?", [name, website, groupId]);
    await audit(conn, userId, "brand.update", "developer_group", groupId, diff);
    return true;
  });
}

/** Attach an uploaded logo (already stored as a pending media_assets row) to the developer. */
export async function setBrandLogo(groupId: number, mediaId: number, userId: number) {
  await inTx(async (conn) => {
    const [[g]] = await conn.query<RowDataPacket[]>("SELECT logo_media_id FROM developer_groups WHERE id = ? FOR UPDATE", [groupId]);
    if (!g) throw new Error("Developer not found.");
    await conn.query("UPDATE developer_groups SET logo_media_id = ? WHERE id = ?", [mediaId, groupId]);
    await audit(conn, userId, "brand.logo", "developer_group", groupId, { from: g.logo_media_id ?? null, to: mediaId });
  });
}

export type LinkRequest = { groupId: number; developerIds: number[]; status: LinkStatus; evidence: string; confidence: number; userId: number; fromSuggestions?: boolean };

/**
 * Link promoters (bulk) to a developer. With fromSuggestions, each promoter's evidence gets its own recomputed
 * signals appended (never trusted from the form). Returns the promoter rows linked (spelling variants included).
 */
export async function linkPromoters(req: LinkRequest): Promise<number[]> {
  let signals = new Map<number, Signal[]>();
  if (req.fromSuggestions) {
    const cands = await suggestPromotersForBrand(req.groupId, 500);
    signals = new Map(cands.map((c) => [c.developerId, c.signals]));
  }
  return inTx(async (conn) => {
    const [[bg]] = await conn.query<RowDataPacket[]>("SELECT group_id FROM brand_groups WHERE group_id = ?", [req.groupId]);
    if (!bg) throw new Error("Developer not found.");
    const out: number[] = [];
    for (const id of req.developerIds) {
      const sig = signals.get(id);
      const evidence = (sig?.length ? `${req.evidence} · ${evidenceFromSignals(sig)}` : req.evidence).slice(0, 1000);
      out.push(...(await linkPromoter(conn, req.groupId, { developerId: id, evidence, confidence: req.confidence, method: "manual", status: req.status, userId: req.userId })));
    }
    return out;
  });
}

/** Confirm / mark suggested / unlink members (bulk). Only promoters currently linked to this developer are touched. */
export async function changeMembers(groupId: number, developerIds: number[], op: "confirm" | "suggest" | "unlink", userId: number, note: string): Promise<number> {
  return inTx(async (conn) => {
    let n = 0;
    for (const id of developerIds) {
      const [[d]] = await conn.query<RowDataPacket[]>("SELECT group_id FROM developers WHERE id = ? FOR UPDATE", [id]);
      if (!d || Number(d.group_id) !== groupId) continue;
      if (op === "unlink") {
        if (await unlinkPromoter(conn, id, note || "unlinked in Admin → Developer mapping", userId)) n++;
      } else if (await setLinkStatus(conn, id, op === "confirm" ? "confirmed" : "suggested", userId)) n++;
    }
    return n;
  });
}

export async function dismissMappingSuggestions(groupId: number, developerIds: number[], userId: number) {
  await inTx(async (conn) => {
    for (const id of developerIds) {
      await conn.query("INSERT IGNORE INTO brand_suggestion_dismissals (suggestion_id, developer_id, dismissed_by) VALUES (?, ?, ?)", [mappingSuggestionId(groupId), id, userId]);
      await audit(conn, userId, "brand.dismiss_suggestion", "developer", id, { suggestion: mappingSuggestionId(groupId) });
    }
  });
}

/** Resolve "P51800012345", "#123", or a project slug to a project id. */
export async function findProjectRef(ref: string): Promise<{ id: number; name: string } | null> {
  const t = ref.trim();
  const [rows] = await pool().query<RowDataPacket[]>(
    /^#?\d+$/.test(t)
      ? "SELECT id, name FROM projects WHERE id = ?"
      : /^P[A-Z0-9]{8,}$/i.test(t.replace(/\s/g, ""))
        ? "SELECT p.id, p.name FROM projects p JOIN rera_registrations rr ON rr.project_id = p.id WHERE rr.rera_id = ? LIMIT 1"
        : "SELECT id, name FROM projects WHERE slug = ?",
    [/^#?\d+$/.test(t) ? Number(t.replace("#", "")) : /^P[A-Z0-9]{8,}$/i.test(t.replace(/\s/g, "")) ? t.replace(/\s/g, "").toUpperCase() : t],
  );
  return rows[0] ? { id: Number(rows[0].id), name: String(rows[0].name) } : null;
}

/** Set (or move) a per-project override to this developer. */
export async function setProjectOverride(groupId: number, projectId: number, note: string, userId: number) {
  await inTx(async (conn) => {
    const [[bg]] = await conn.query<RowDataPacket[]>("SELECT group_id FROM brand_groups WHERE group_id = ?", [groupId]);
    if (!bg) throw new Error("Developer not found.");
    const [[prev]] = await conn.query<RowDataPacket[]>("SELECT group_id, note FROM project_developer_overrides WHERE project_id = ? FOR UPDATE", [projectId]);
    await conn.query<ResultSetHeader>(
      `INSERT INTO project_developer_overrides (project_id, group_id, note, created_by) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE group_id = VALUES(group_id), note = VALUES(note), created_by = VALUES(created_by)`,
      [projectId, groupId, note, userId],
    );
    await audit(conn, userId, "brand.override_set", "project", projectId, {
      group_id: groupId, note, prev: prev ? { group_id: Number(prev.group_id), note: prev.note } : null,
    });
  });
}

export async function removeProjectOverride(groupId: number, projectId: number, userId: number): Promise<boolean> {
  return inTx(async (conn) => {
    const [[prev]] = await conn.query<RowDataPacket[]>("SELECT group_id, note FROM project_developer_overrides WHERE project_id = ? AND group_id = ? FOR UPDATE", [projectId, groupId]);
    if (!prev) return false;
    await conn.query("DELETE FROM project_developer_overrides WHERE project_id = ?", [projectId]);
    await audit(conn, userId, "brand.override_remove", "project", projectId, { group_id: groupId, note: prev.note });
    return true;
  });
}
