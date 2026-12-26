/**
 * Device-token lookup for the proxy (no "server-only" import, like lib/security/session's dbSessionLookup): live,
 * unrevoked token of an active staff account. The token hash is keyed with AUTH_SECRET by validateSession().
 */
export async function deviceTokenLookup(tokenHash: string): Promise<{ id: number; role: string } | null> {
  const { query } = await import("../db");
  const rows = await query<{ id: number; role: string }>(
    `SELECT u.id, u.role FROM offline_devices d JOIN users u ON u.id = d.user_id
      WHERE d.token_hash = ? AND d.revoked_at IS NULL AND d.expires_at > UTC_TIMESTAMP() AND u.is_active = 1 AND u.role IN ('agent','editor','admin') LIMIT 1`,
    [tokenHash],
  );
  return rows[0] ? { id: Number(rows[0].id), role: String(rows[0].role) } : null;
}
