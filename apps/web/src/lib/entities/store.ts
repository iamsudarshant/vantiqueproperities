/**
 * Agent D: writes corporate-registry data for one promoter (developers row).
 * Every write records:
 *   - field_provenance (source note, extraction_method, numeric confidence; previous row marked not current)
 *   - record_history for each changed value (old → new)
 *   - audit_log (one row per save)
 * and then recomputes developers.risk_flags.
 *
 * Used by the manual admin page (extraction_method 'manual', source 'admin_entry') and by a licensed provider
 * run (extraction_method 'api', source 'mca_licensed'). Takes a mysql2 Pool so a script or pipeline adapter can call it.
 */
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { cleanId, identifierKind } from "./normalise";
import type { RegistryResult } from "./registry";
import { computeRiskFlags, riskFlagsToColumn, type RiskFlag } from "./risk";
import {
  confidenceClass, CORPORATE_FIELDS, validateCharge, validateCorporate, validateDirector,
  type ChargeInput, type CorporateValues, type DirectorInput,
} from "./validate";

export type WriteMeta = {
  sourceNote: string;
  confidence: number; // 0–1
  method: "manual" | "api";
  userId: number | null;
  /** sources.code: 'admin_entry' for manual, 'mca_licensed' for a provider. */
  sourceCode?: string;
  sourceName?: string;
};

export type SaveResult = { changed: string[]; warnings: string[]; riskFlags: RiskFlag[] };

async function inTx<T>(pool: Pool, fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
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

const str = (v: unknown) => (v == null ? null : String(v));
const sameValue = (a: unknown, b: unknown) => str(a) === str(b) || (a != null && b != null && /^\d+(\.0+)?$/.test(String(a)) && Number(a) === Number(b));

async function sourceId(conn: PoolConnection, meta: WriteMeta): Promise<number> {
  const code = meta.sourceCode ?? (meta.method === "manual" ? "admin_entry" : "mca_licensed");
  const [[s]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = ?", [code]);
  if (!s) throw new Error(`Source '${code}' is missing (run migrations).`);
  return Number(s.id);
}

async function provenance(conn: PoolConnection, srcId: number, developerId: number, field: string, value: unknown, meta: WriteMeta) {
  await conn.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'developer' AND entity_id = ? AND field_name = ? AND is_current = 1", [String(developerId), field]);
  const cls = confidenceClass(meta.confidence);
  await conn.query(
    `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_ref, retrieved_at,
                                   verified_at, verified_by, confidence, confidence_score, extraction_method)
     VALUES ('developer', ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?)`,
    [
      String(developerId), field.slice(0, 64), JSON.stringify(value ?? null), srcId,
      meta.sourceName ?? (meta.method === "manual" ? "Manual entry" : "MCA data via licensed provider"),
      meta.sourceNote.slice(0, 1000), meta.method === "manual" && cls === "verified" ? new Date() : null, meta.userId, cls, meta.confidence, meta.method,
    ],
  );
}

async function history(conn: PoolConnection, developerId: number, field: string, oldV: unknown, newV: unknown, meta: WriteMeta) {
  await conn.query(
    "INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES ('developer', ?, ?, ?, ?, ?, ?)",
    [String(developerId), field.slice(0, 64), str(oldV)?.slice(0, 2000) ?? null, str(newV)?.slice(0, 2000) ?? null, meta.sourceNote.slice(0, 200), meta.userId],
  );
}

async function audit(conn: PoolConnection, meta: WriteMeta, action: string, developerId: number, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, 'developer', ?, ?)", [
    meta.userId, action, String(developerId), JSON.stringify(diff),
  ]);
}

async function lockDeveloper(conn: PoolConnection, developerId: number) {
  const [[d]] = await conn.query<RowDataPacket[]>(`SELECT id, ${CORPORATE_FIELDS.join(", ")}, registry_status, risk_flags FROM developers WHERE id = ? FOR UPDATE`, [developerId]);
  if (!d) throw new Error("Promoter not found.");
  return d;
}

/** Recomputes and stores risk flags (history row when they change). */
export async function recomputeRisk(conn: PoolConnection, developerId: number, meta: WriteMeta | null, opts: { maxOpenCharges?: number } = {}): Promise<RiskFlag[]> {
  const [[d]] = await conn.query<RowDataPacket[]>(
    `SELECT d.company_status, d.incorporation_date, d.risk_flags,
            (SELECT MIN(r.registration_date) FROM rera_registrations r WHERE r.developer_id = d.id) first_reg
       FROM developers d WHERE d.id = ?`,
    [developerId],
  );
  const [charges] = await conn.query<RowDataPacket[]>("SELECT status FROM promoter_charges WHERE developer_id = ?", [developerId]);
  const flags = computeRiskFlags(
    { companyStatus: d.company_status, incorporationDate: str(d.incorporation_date), firstRegistrationDate: str(d.first_reg), charges: charges.map((c) => ({ status: c.status })) },
    opts,
  );
  const col = riskFlagsToColumn(flags);
  if (col !== (d.risk_flags ?? null)) {
    await conn.query("UPDATE developers SET risk_flags = ? WHERE id = ?", [col, developerId]);
    if (meta) await history(conn, developerId, "risk_flags", d.risk_flags, col, { ...meta, sourceNote: `computed: ${meta.sourceNote}` });
  }
  return flags;
}

/** Recompute risk flags for every promoter with any registry data (script / pipeline use). */
export async function recomputeAllRisk(pool: Pool, opts: { maxOpenCharges?: number } = {}) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id FROM developers WHERE company_status IS NOT NULL OR incorporation_date IS NOT NULL OR risk_flags IS NOT NULL
        OR EXISTS (SELECT 1 FROM promoter_charges c WHERE c.developer_id = developers.id)`,
  );
  let flagged = 0;
  for (const r of rows) {
    const flags = await inTx(pool, (c) => recomputeRisk(c, Number(r.id), null, opts));
    if (flags.length) flagged++;
  }
  return { checked: rows.length, flagged };
}

/**
 * Saves corporate fields (already validated or raw strings). Only changed values are written.
 * A CIN already held by another developers row (UNIQUE) is kept as a promoter_identifiers claim instead and
 * becomes "shared_cin" evidence for the resolver.
 */
export async function saveCorporateFields(pool: Pool, developerId: number, values: Partial<CorporateValues>, meta: WriteMeta): Promise<SaveResult> {
  if (meta.sourceNote.trim().length < 5) throw new Error("A source note is required.");
  if (!(meta.confidence >= 0 && meta.confidence <= 1)) throw new Error("Confidence must be between 0 and 1.");
  return inTx(pool, async (conn) => {
    const before = await lockDeveloper(conn, developerId);
    const src = await sourceId(conn, meta);
    const changed: string[] = [];
    const warnings: string[] = [];
    const diff: Record<string, { before: unknown; after: unknown }> = {};

    for (const f of CORPORATE_FIELDS) {
      if (!(f in values)) continue;
      let v = values[f] ?? null;
      if (f === "cin_or_llpin" && v) {
        v = cleanId(String(v));
        const kind = identifierKind(v);
        if (!kind) throw new Error("Invalid CIN / LLPIN.");
        await conn.query(
          `INSERT INTO promoter_identifiers (developer_id, kind, value, source_note, confidence, extraction_method, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE source_note = VALUES(source_note), confidence = VALUES(confidence)`,
          [developerId, kind, v, meta.sourceNote.slice(0, 1000), meta.confidence, meta.method, meta.userId],
        );
        const [[other]] = await conn.query<RowDataPacket[]>("SELECT id, legal_name FROM developers WHERE cin_or_llpin = ? AND id <> ?", [v, developerId]);
        if (other) {
          warnings.push(`${v} is already recorded on promoter #${other.id} (${other.legal_name}). Kept as an identifier claim; re-run the resolver to group them.`);
          await provenance(conn, src, developerId, "identifier_claim", v, meta);
          diff.identifier_claim = { before: null, after: v };
          continue;
        }
      }
      if (sameValue(before[f], v)) continue;
      await conn.query(`UPDATE developers SET ${f} = ? WHERE id = ?`, [v, developerId]);
      await provenance(conn, src, developerId, f, v, meta);
      await history(conn, developerId, f, before[f], v, meta);
      diff[f] = { before: before[f] ?? null, after: v };
      changed.push(f);
    }
    // Registry status: done once an identifier is on file.
    if (changed.includes("cin_or_llpin")) {
      const status = values.cin_or_llpin ? "done" : "pending";
      if (before.registry_status !== status && before.registry_status !== "not_applicable") {
        await conn.query("UPDATE developers SET registry_status = ? WHERE id = ?", [status, developerId]);
        await history(conn, developerId, "registry_status", before.registry_status, status, meta);
      }
    }
    if (Object.keys(diff).length) {
      await audit(conn, meta, "promoter.update_registry", developerId, { ...diff, sourceNote: meta.sourceNote, confidence: meta.confidence, method: meta.method });
    }
    const riskFlags = await recomputeRisk(conn, developerId, meta);
    return { changed, warnings, riskFlags };
  });
}

/** Adds or updates a director link. Director rows hold name + DIN only (spec rule 9). */
export async function upsertDirector(pool: Pool, developerId: number, d: DirectorInput, meta: WriteMeta): Promise<SaveResult> {
  const v = validateDirector({ din: d.din, name: d.name, designation: d.designation ?? "", appointedOn: d.appointedOn ?? "", ceasedOn: d.ceasedOn ?? "" });
  if (!v.ok) throw new Error(Object.values(v.errors)[0]);
  const x = v.value;
  return inTx(pool, async (conn) => {
    await lockDeveloper(conn, developerId);
    const src = await sourceId(conn, meta);
    const field = `director:${x.din}`;
    const [[dir]] = await conn.query<RowDataPacket[]>("SELECT name FROM directors WHERE din = ?", [x.din]);
    if (!dir) await conn.query("INSERT INTO directors (din, name) VALUES (?, ?)", [x.din, x.name]);
    else if (dir.name !== x.name) {
      await conn.query("UPDATE directors SET name = ? WHERE din = ?", [x.name, x.din]);
      await conn.query("INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES ('director', ?, 'name', ?, ?, ?, ?)", [
        x.din, dir.name, x.name, meta.sourceNote.slice(0, 200), meta.userId,
      ]);
    }
    const [[link]] = await conn.query<RowDataPacket[]>("SELECT designation, appointed_on, ceased_on FROM promoter_directors WHERE developer_id = ? AND din = ?", [developerId, x.din]);
    const after = `${x.designation ?? ""}|${x.appointedOn ?? ""}|${x.ceasedOn ?? ""}`;
    const prior = link ? `${link.designation ?? ""}|${str(link.appointed_on) ?? ""}|${str(link.ceased_on) ?? ""}` : null;
    const changed: string[] = [];
    if (prior !== after) {
      await conn.query(
        `INSERT INTO promoter_directors (developer_id, din, designation, appointed_on, ceased_on) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE designation = VALUES(designation), appointed_on = VALUES(appointed_on), ceased_on = VALUES(ceased_on)`,
        [developerId, x.din, x.designation, x.appointedOn, x.ceasedOn],
      );
      await provenance(conn, src, developerId, field, x, meta);
      await history(conn, developerId, field, prior, `${x.name}|${after}`, meta);
      await audit(conn, meta, link ? "promoter.update_director" : "promoter.add_director", developerId, { director: x, before: prior, sourceNote: meta.sourceNote });
      changed.push(field);
    }
    return { changed, warnings: [], riskFlags: await recomputeRisk(conn, developerId, meta) };
  });
}

export async function removeDirector(pool: Pool, developerId: number, din: string, meta: WriteMeta): Promise<SaveResult> {
  return inTx(pool, async (conn) => {
    const [[link]] = await conn.query<RowDataPacket[]>(
      "SELECT pd.designation, pd.appointed_on, pd.ceased_on, d.name FROM promoter_directors pd JOIN directors d ON d.din = pd.din WHERE pd.developer_id = ? AND pd.din = ?",
      [developerId, din],
    );
    if (!link) return { changed: [], warnings: ["Director link not found."], riskFlags: [] };
    await conn.query("DELETE FROM promoter_directors WHERE developer_id = ? AND din = ?", [developerId, din]);
    await conn.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'developer' AND entity_id = ? AND field_name = ? AND is_current = 1", [String(developerId), `director:${din}`]);
    await history(conn, developerId, `director:${din}`, `${link.name}|${link.designation ?? ""}|${str(link.appointed_on) ?? ""}|${str(link.ceased_on) ?? ""}`, null, meta);
    await audit(conn, meta, "promoter.remove_director", developerId, { din, sourceNote: meta.sourceNote });
    // Directors not linked to any promoter any more are removed (name + DIN only; nothing else to keep).
    await conn.query("DELETE FROM directors WHERE din = ? AND NOT EXISTS (SELECT 1 FROM promoter_directors WHERE din = ?)", [din, din]);
    return { changed: [`director:${din}`], warnings: [], riskFlags: await recomputeRisk(conn, developerId, meta) };
  });
}

export async function addCharge(pool: Pool, developerId: number, c: ChargeInput, meta: WriteMeta): Promise<SaveResult & { chargeRowId: number }> {
  const v = validateCharge({ chargeId: c.chargeId ?? "", lender: c.lender, amount: c.amount == null ? "" : String(c.amount), createdOn: c.createdOn ?? "", status: c.status });
  if (!v.ok) throw new Error(Object.values(v.errors)[0]);
  const x = v.value;
  return inTx(pool, async (conn) => {
    await lockDeveloper(conn, developerId);
    const src = await sourceId(conn, meta);
    let rowId: number;
    let before: string | null = null;
    const [[existing]] = x.chargeId
      ? await conn.query<RowDataPacket[]>("SELECT id, lender, amount, created_on, status FROM promoter_charges WHERE developer_id = ? AND charge_id = ?", [developerId, x.chargeId])
      : [[undefined]];
    const after = `${x.lender}|${x.amount ?? ""}|${x.createdOn ?? ""}|${x.status}`;
    if (existing) {
      before = `${existing.lender ?? ""}|${existing.amount ?? ""}|${str(existing.created_on) ?? ""}|${existing.status}`;
      rowId = Number(existing.id);
      if (before === after) return { changed: [], warnings: [], riskFlags: await recomputeRisk(conn, developerId, null), chargeRowId: rowId };
      await conn.query("UPDATE promoter_charges SET lender = ?, amount = ?, created_on = ?, status = ? WHERE id = ?", [x.lender, x.amount, x.createdOn, x.status, rowId]);
    } else {
      const [ins] = await conn.query<ResultSetHeader>(
        "INSERT INTO promoter_charges (developer_id, charge_id, lender, amount, created_on, status) VALUES (?, ?, ?, ?, ?, ?)",
        [developerId, x.chargeId, x.lender, x.amount, x.createdOn, x.status],
      );
      rowId = ins.insertId;
    }
    const field = `charge:${rowId}`;
    await provenance(conn, src, developerId, field, x, meta);
    await history(conn, developerId, field, before, after, meta);
    await audit(conn, meta, existing ? "promoter.update_charge" : "promoter.add_charge", developerId, { charge: x, before, sourceNote: meta.sourceNote });
    return { changed: [field], warnings: [], riskFlags: await recomputeRisk(conn, developerId, meta), chargeRowId: rowId };
  });
}

export async function removeCharge(pool: Pool, developerId: number, chargeRowId: number, meta: WriteMeta): Promise<SaveResult> {
  return inTx(pool, async (conn) => {
    const [[c]] = await conn.query<RowDataPacket[]>("SELECT lender, amount, created_on, status FROM promoter_charges WHERE id = ? AND developer_id = ?", [chargeRowId, developerId]);
    if (!c) return { changed: [], warnings: ["Charge not found."], riskFlags: [] };
    await conn.query("DELETE FROM promoter_charges WHERE id = ?", [chargeRowId]);
    const field = `charge:${chargeRowId}`;
    await conn.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'developer' AND entity_id = ? AND field_name = ? AND is_current = 1", [String(developerId), field]);
    await history(conn, developerId, field, `${c.lender ?? ""}|${c.amount ?? ""}|${str(c.created_on) ?? ""}|${c.status}`, null, meta);
    await audit(conn, meta, "promoter.remove_charge", developerId, { chargeRowId, sourceNote: meta.sourceNote });
    return { changed: [field], warnings: [], riskFlags: await recomputeRisk(conn, developerId, meta) };
  });
}

/**
 * Writes a provider result (licensed API or manual provider). Fields present in the record are validated and saved;
 * directors upserted; charges upserted by charge ID. registry_status follows the result status.
 */
export async function applyRegistryResult(pool: Pool, developerId: number, result: RegistryResult, userId: number | null): Promise<SaveResult & { status: string }> {
  const meta: WriteMeta = {
    sourceNote: [result.provenance.source_name, result.provenance.source_url, result.provenance.fetched_at, result.notes].filter(Boolean).join(" · ").slice(0, 1000) || "registry provider",
    confidence: result.provenance.confidence,
    method: result.provenance.extraction_method,
    userId,
    sourceCode: result.provenance.extraction_method === "manual" ? "admin_entry" : "mca_licensed",
    sourceName: result.provenance.source_name,
  };
  const statusMap: Record<string, string> = { done: "done", partial: "pending", not_found: "not_found", failed: "pending", blocked_auth: "blocked", blocked_captcha: "blocked" };
  if (!result.record) {
    // Only record a terminal outcome; a failed/blocked lookup must not erase a manual "done".
    if (result.status === "not_found") {
      await pool.query("UPDATE developers SET registry_status = 'not_found' WHERE id = ? AND registry_status = 'pending'", [developerId]);
    }
    return { changed: [], warnings: [result.notes].filter(Boolean), riskFlags: [], status: result.status };
  }
  const r = result.record;
  const raw: Record<string, string> = {};
  const put = (k: string, v: unknown) => { if (v != null && v !== "") raw[k] = String(v); };
  put("cin_or_llpin", r.cinOrLlpin); put("incorporation_date", r.incorporationDate); put("roc", r.roc); put("company_status", r.companyStatus);
  put("authorised_capital", r.authorisedCapital); put("paid_up_capital", r.paidUpCapital); put("registered_address", r.registeredAddress); put("last_agm_date", r.lastAgmDate);
  const v = validateCorporate(raw);
  const warnings: string[] = [];
  let values: Partial<CorporateValues> = {};
  if (v.ok) values = v.value;
  else {
    // Keep the valid fields; report the rest.
    const bad = new Set(Object.keys(v.errors));
    const good = validateCorporate(Object.fromEntries(Object.entries(raw).filter(([k]) => !bad.has(k))));
    if (good.ok) values = good.value;
    warnings.push(...Object.values(v.errors));
  }
  const res = await saveCorporateFields(pool, developerId, values, meta);
  const changed = [...res.changed];
  warnings.push(...res.warnings);
  for (const d of r.directors) {
    try {
      changed.push(...(await upsertDirector(pool, developerId, d, meta)).changed);
    } catch (e) {
      warnings.push(`director ${d.din}: ${e instanceof Error ? e.message : e}`);
    }
  }
  for (const c of r.charges) {
    if (!c.lender) continue;
    try {
      changed.push(...(await addCharge(pool, developerId, { ...c, lender: c.lender }, meta)).changed);
    } catch (e) {
      warnings.push(`charge ${c.chargeId ?? ""}: ${e instanceof Error ? e.message : e}`);
    }
  }
  const status = statusMap[result.status] ?? "pending";
  await pool.query("UPDATE developers SET registry_status = ? WHERE id = ? AND registry_status <> 'not_applicable'", [status, developerId]);
  const conn = await pool.getConnection();
  try {
    return { changed, warnings, riskFlags: await recomputeRisk(conn, developerId, null), status: result.status };
  } finally {
    conn.release();
  }
}
