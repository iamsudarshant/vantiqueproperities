import "server-only";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "@/lib/db";
import { writeAudit } from "@/lib/audit";
import type { ContactInput } from "./contacts-schema";

/**
 * Site contacts per project (Sales Manager, Resource Team…). STAFF ONLY (owner decision 2026-12-16): nothing outside
 * /admin reads this table. Audit entries are written with writeAudit, which redacts phone and email values.
 */
export type SiteContact = {
  id: number; role: string; name: string; designation: string | null; phone: string | null; altPhone: string | null;
  email: string | null; notes: string | null; isPrimary: boolean; updatedAt: string; updatedBy: string | null;
};

export async function listContacts(projectId: number): Promise<SiteContact[]> {
  const rows = await query<{
    id: number; role: string; name: string; designation: string | null; phone: string | null; alt_phone: string | null; email: string | null;
    notes: string | null; is_primary: number; updated_at: string; who: string | null;
  }>(
    `SELECT c.id, c.role, c.name, c.designation, c.phone, c.alt_phone, c.email, c.notes, c.is_primary,
            DATE_FORMAT(c.updated_at, '%Y-%m-%d') updated_at, COALESCE(u.full_name, u.email, u.phone) who
       FROM project_contacts c LEFT JOIN users u ON u.id = COALESCE(c.updated_by, c.created_by)
      WHERE c.project_id = ?
      ORDER BY FIELD(c.role, 'sales_manager','resource_team','site_head','crm','channel_partner','marketing','reception','other'), c.is_primary DESC, c.name`,
    [projectId],
  );
  return rows.map((r) => ({
    id: Number(r.id), role: r.role, name: r.name, designation: r.designation, phone: r.phone, altPhone: r.alt_phone, email: r.email,
    notes: r.notes, isPrimary: !!Number(r.is_primary), updatedAt: r.updated_at, updatedBy: r.who,
  }));
}

async function tx<T>(fn: (c: import("@/lib/pg-compat").PoolConnection) => Promise<T>): Promise<T> {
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

/** One primary contact per role per project. */
async function clearPrimary(conn: import("@/lib/pg-compat").PoolConnection, projectId: number, role: string, exceptId: number) {
  await conn.query("UPDATE project_contacts SET is_primary = 0 WHERE project_id = ? AND role = ? AND id <> ?", [projectId, role, exceptId]);
}

export async function addContact(projectId: number, c: ContactInput, userId: number): Promise<number> {
  return tx(async (conn) => {
    const [[p]] = await conn.query<RowDataPacket[]>("SELECT id FROM projects WHERE id = ?", [projectId]);
    if (!p) throw new Error("Unknown project.");
    const [[n]] = await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM project_contacts WHERE project_id = ?", [projectId]);
    if (Number(n.n) >= 50) throw new Error("A project can have at most 50 contacts.");
    const [res] = await conn.query<ResultSetHeader>(
      `INSERT INTO project_contacts (project_id, role, name, designation, phone, alt_phone, email, notes, is_primary, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [projectId, c.role, c.name, c.designation, c.phone, c.altPhone, c.email, c.notes, c.isPrimary ? 1 : 0, userId, userId],
    );
    if (c.isPrimary) await clearPrimary(conn, projectId, c.role, res.insertId);
    await writeAudit(conn, userId, "contact.add", "project", projectId, { after: { contactId: res.insertId, ...c } });
    return res.insertId;
  });
}

export async function updateContact(projectId: number, contactId: number, c: ContactInput, userId: number): Promise<void> {
  await tx(async (conn) => {
    const [[before]] = await conn.query<RowDataPacket[]>("SELECT * FROM project_contacts WHERE id = ? AND project_id = ? FOR UPDATE", [contactId, projectId]);
    if (!before) throw new Error("This contact is no longer on the project.");
    await conn.query(
      `UPDATE project_contacts SET role = ?, name = ?, designation = ?, phone = ?, alt_phone = ?, email = ?, notes = ?, is_primary = ?, updated_by = ?
        WHERE id = ? AND project_id = ?`,
      [c.role, c.name, c.designation, c.phone, c.altPhone, c.email, c.notes, c.isPrimary ? 1 : 0, userId, contactId, projectId],
    );
    if (c.isPrimary) await clearPrimary(conn, projectId, c.role, contactId);
    await writeAudit(conn, userId, "contact.update", "project", projectId, { before, after: { contactId, ...c } });
  });
}

export async function deleteContact(projectId: number, contactId: number, userId: number): Promise<void> {
  await tx(async (conn) => {
    const [[before]] = await conn.query<RowDataPacket[]>("SELECT * FROM project_contacts WHERE id = ? AND project_id = ? FOR UPDATE", [contactId, projectId]);
    if (!before) throw new Error("This contact is no longer on the project.");
    await conn.query("DELETE FROM project_contacts WHERE id = ?", [contactId]);
    await writeAudit(conn, userId, "contact.delete", "project", projectId, { before });
  });
}
