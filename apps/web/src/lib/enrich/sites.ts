import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "../db";
import { isValidReraId } from "../format";
import { canonicalUrl, PoliteFetcher, siteHost } from "./fetcher";
import { normName } from "./match";

/**
 * Registry of OFFICIAL developer websites. Admins add them by hand with evidence that the site is the
 * developer's own (e.g. URL printed on the MahaRERA filing, the listed company's annual report, a
 * verified social profile). Listing portals and aggregators are refused outright.
 */

/** Listing portals, aggregators, search engines and social networks: never an "official developer site". */
const BLOCKED_HOSTS = [
  "99acres.com", "housing.com", "magicbricks.com", "nobroker.in", "nobroker.com", "squareyards.com", "commonfloor.com", "makaan.com",
  "proptiger.com", "propequity.in", "anarock.com", "nestaway.com", "quikr.com", "olx.in", "sulekha.com", "justdial.com", "indiamart.com",
  "google.com", "google.co.in", "goo.gl", "bing.com", "facebook.com", "instagram.com", "youtube.com", "linkedin.com", "twitter.com", "x.com",
  "wikipedia.org", "maharera.mahaonline.gov.in", "maharera.maharashtra.gov.in", "askrera.com", "zillow.com", "realestateindia.com",
  "propertywala.com", "roofandfloor.com", "homes.com", "houssed.com", "propnewstime.com", "tribeprop.com",
];

export function isBlockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  return BLOCKED_HOSTS.some((b) => h === b || h.endsWith(`.${b}`));
}

async function audit(conn: PoolConnection | null, userId: number | null, action: string, entityType: string, entityId: string, diff: unknown) {
  await (conn ?? pool()).query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    userId, action, entityType, entityId, JSON.stringify(diff),
  ]);
}

export type SiteRow = {
  id: number; url: string; host: string; label: string; official_evidence: string; status: "approved" | "disabled";
  robots_checked_at: string | null; robots_allowed: number | null; robots_crawl_delay_s: number | null; robots_note: string | null;
  last_crawled_at: string | null; last_crawl_json: string | null; added_by_email: string | null; created_at: string;
  entities: { id: number; legal_name: string }[]; pending_facts: number;
};

export async function listSites(): Promise<SiteRow[]> {
  const sites = await query<Omit<SiteRow, "entities" | "pending_facts"> & { pending_facts: number }>(
    `SELECT s.id, s.url, s.host, s.label, s.official_evidence, s.status, s.robots_checked_at, s.robots_allowed, s.robots_crawl_delay_s,
            s.robots_note, s.last_crawled_at, s.last_crawl_json, COALESCE(u.email, u.phone) added_by_email, s.created_at,
            (SELECT COUNT(*) FROM fact_candidates f WHERE f.site_id = s.id AND f.status = 'pending') pending_facts
       FROM developer_sites s LEFT JOIN users u ON u.id = s.added_by ORDER BY s.status, s.label`,
  );
  const ents = await query<{ site_id: number; id: number; legal_name: string }>(
    `SELECT e.site_id, d.id, d.legal_name FROM developer_site_entities e JOIN developers d ON d.id = e.developer_id ORDER BY d.legal_name`,
  );
  return sites.map((s) => ({
    ...s,
    id: Number(s.id),
    pending_facts: Number(s.pending_facts),
    entities: ents.filter((e) => Number(e.site_id) === Number(s.id)).map((e) => ({ id: Number(e.id), legal_name: e.legal_name })),
  }));
}

/** Developer (promoter legal entity) from a RERA ID, a numeric id, or an exact legal name. */
export async function resolveDeveloper(ref: string): Promise<{ id: number; legal_name: string }> {
  const r = ref.trim();
  if (!r) throw new Error("Enter a promoter legal name, developer id, or a RERA ID of one of its projects.");
  let rows: { id: number; legal_name: string }[];
  if (isValidReraId(r)) {
    rows = await query("SELECT d.id, d.legal_name FROM rera_registrations x JOIN developers d ON d.id = x.developer_id WHERE x.rera_id = ?", [r.toUpperCase()]);
    if (!rows.length) throw new Error(`RERA ID ${r.toUpperCase()} not found, or it has no promoter.`);
  } else if (/^\d+$/.test(r)) {
    rows = await query("SELECT id, legal_name FROM developers WHERE id = ?", [Number(r)]);
  } else {
    rows = await query("SELECT id, legal_name FROM developers WHERE normalized_name = ?", [normName(r)]);
  }
  if (!rows.length) throw new Error(`No promoter found for "${r}". Use the exact registered legal name or a RERA ID.`);
  return { id: Number(rows[0].id), legal_name: rows[0].legal_name };
}

export async function addSite(input: { url: string; label: string; evidence: string; developerRef?: string }, userId: number): Promise<number> {
  const url = canonicalUrl(input.url.trim());
  if (!url) throw new Error("Enter a full http(s) URL, e.g. https://www.example.com/");
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http(s) URLs.");
  const host = siteHost(u);
  if (isBlockedHost(host)) throw new Error(`${host} is a listing portal, aggregator, registry or social network, not an official developer website.`);
  const label = input.label.trim();
  if (label.length < 2 || label.length > 200) throw new Error("Give the developer/brand name (2–200 characters).");
  const evidence = input.evidence.trim();
  if (evidence.length < 10) throw new Error("Describe the evidence that this is the official site (at least 10 characters).");
  const dev = input.developerRef?.trim() ? await resolveDeveloper(input.developerRef) : null;
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const [dup] = await conn.query<RowDataPacket[]>("SELECT id FROM developer_sites WHERE host = ?", [host]);
    if (dup.length) throw new Error(`${host} is already registered.`);
    const [res] = await conn.query<ResultSetHeader>(
      "INSERT INTO developer_sites (url, host, label, official_evidence, added_by) VALUES (?, ?, ?, ?, ?)",
      [url, host, label, evidence.slice(0, 1000), userId],
    );
    if (dev) await conn.query("INSERT INTO developer_site_entities (site_id, developer_id, added_by) VALUES (?, ?, ?)", [res.insertId, dev.id, userId]);
    await audit(conn, userId, "enrichment.add_site", "developer_site", String(res.insertId), { url, host, label, evidence, developer: dev });
    await conn.commit();
    return res.insertId;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

export async function linkDeveloper(siteId: number, ref: string, userId: number) {
  const dev = await resolveDeveloper(ref);
  const [res] = await pool().query<ResultSetHeader>(
    "INSERT IGNORE INTO developer_site_entities (site_id, developer_id, added_by) SELECT id, ?, ? FROM developer_sites WHERE id = ?",
    [dev.id, userId, siteId],
  );
  if (res.affectedRows === 0) throw new Error("Site not found, or this promoter is already linked.");
  await audit(null, userId, "enrichment.link_developer", "developer_site", String(siteId), { developer: dev });
  return dev;
}

export async function unlinkDeveloper(siteId: number, developerId: number, userId: number) {
  await pool().query("DELETE FROM developer_site_entities WHERE site_id = ? AND developer_id = ?", [siteId, developerId]);
  await audit(null, userId, "enrichment.unlink_developer", "developer_site", String(siteId), { developerId });
}

export async function setSiteStatus(siteId: number, status: "approved" | "disabled", userId: number) {
  const [res] = await pool().query<ResultSetHeader>("UPDATE developer_sites SET status = ? WHERE id = ?", [status, siteId]);
  if (res.affectedRows === 0) throw new Error("Site not found.");
  await audit(null, userId, status === "approved" ? "enrichment.enable_site" : "enrichment.disable_site", "developer_site", String(siteId), {});
}

/** Removes the site; its fact candidates stay (site_id becomes NULL) so review history is kept. */
export async function removeSite(siteId: number, userId: number) {
  const [[s]] = await pool().query<RowDataPacket[]>("SELECT url, label FROM developer_sites WHERE id = ?", [siteId]);
  if (!s) throw new Error("Site not found.");
  await pool().query("DELETE FROM developer_sites WHERE id = ?", [siteId]);
  await audit(null, userId, "enrichment.remove_site", "developer_site", String(siteId), { url: s.url, label: s.label });
}

/** Fetch robots.txt for the site now and store the verdict. */
export async function checkSiteRobots(siteId: number, userId: number | null) {
  const [[s]] = await pool().query<RowDataPacket[]>("SELECT id, url FROM developer_sites WHERE id = ?", [siteId]);
  if (!s) throw new Error("Site not found.");
  const r = await new PoliteFetcher().checkRobots(String(s.url));
  await saveRobots(siteId, r.allowed, r.crawlDelaySec, r.note);
  await audit(null, userId, "enrichment.check_robots", "developer_site", String(siteId), { allowed: r.allowed, crawlDelaySec: r.crawlDelaySec, note: r.note });
  return r;
}

export async function saveRobots(siteId: number, allowed: boolean, crawlDelaySec: number | null, note: string) {
  await pool().query(
    "UPDATE developer_sites SET robots_checked_at = UTC_TIMESTAMP(), robots_allowed = ?, robots_crawl_delay_s = ?, robots_note = ? WHERE id = ?",
    [allowed ? 1 : 0, crawlDelaySec == null ? null : Math.ceil(crawlDelaySec), note.slice(0, 500), siteId],
  );
}
