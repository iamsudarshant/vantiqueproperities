/** Where an MPIN confirmation may send staff afterwards: same-site /admin paths only (no open redirect). Pure. */
export function safeAdminNext(raw: unknown): string {
  const s = String(raw ?? "");
  return /^\/admin(?:[/?#][A-Za-z0-9/_\-.?=&%#]*)?$/.test(s) && !s.includes("//") && !s.includes("\\") ? s : "/admin";
}
