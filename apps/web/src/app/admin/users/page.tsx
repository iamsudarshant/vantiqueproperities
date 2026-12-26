import Link from "next/link";
import { revalidatePath } from "next/cache";
import { Badge, PageHeader, Pager, capitalize, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { UsersThree } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { revokeSessions } from "@/lib/auth";
import { adminResetMpin } from "@/lib/auth-mpin";
import { assertRole, requireRole } from "@/lib/authz";
import { execute, query } from "@/lib/db";
import { filterHref, filterParams, hasActiveFilters, parseFilters, Where } from "@/lib/admin-filters";
import { isSmtpConfigured } from "@/lib/env";
import { createStaffUser, parseStaffForm } from "@/lib/staff";
import { AddStaffForm, type AddStaffState } from "./AddStaffForm";
import { DeviceList, type DeviceRow } from "./DeviceList";
import { revokeDevice } from "@/lib/offline/auth";
import { ResetMpinForm } from "./ResetMpinForm";
import { UserRoleForm, type RoleFormState } from "./UserRoleForm";

export const dynamic = "force-dynamic";
const ROLES = ["user", "agent", "editor", "admin"] as const;

async function setRole(_prev: RoleFormState, form: FormData): Promise<RoleFormState> {
  "use server";
  const me = await assertRole("admin");
  const id = Number(form.get("userId"));
  const role = String(form.get("role"));
  const active = form.get("active") === "1" ? 1 : 0;
  if (!ROLES.includes(role as (typeof ROLES)[number]) || !Number.isInteger(id)) return { ok: false, message: "Invalid role or user." };
  if (id === me.id && (role !== "admin" || !active)) return { ok: false, message: "You can’t demote or disable your own account." };
  await execute("UPDATE users SET role = ?, is_active = ? WHERE id = ?", [role, active, id]);
  if (!active) await revokeSessions(id); // also ends the proxy's cached anti-scraping exemption of those sessions
  await execute("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'user.set_role', 'user', ?, ?)", [
    me.id, String(id), JSON.stringify({ role, active }),
  ]);
  revalidatePath("/admin/users");
  return { ok: true, message: "Saved." };
}

async function resetMpin(_prev: RoleFormState, form: FormData): Promise<RoleFormState> {
  "use server";
  const me = await assertRole("admin");
  const id = Number(form.get("userId"));
  if (!Number.isInteger(id)) return { ok: false, message: "Invalid user." };
  const res = await adminResetMpin(me.id, id, String(form.get("tempMpin") ?? "").trim());
  if (res.ok) revalidatePath("/admin/users");
  return res;
}

async function addStaff(_prev: AddStaffState, form: FormData): Promise<AddStaffState> {
  "use server";
  const me = await assertRole("admin");
  const parsed = parseStaffForm({
    fullName: form.get("fullName"), email: form.get("email"), phone: form.get("phone"), role: form.get("role"), tempMpin: form.get("tempMpin"),
  });
  const str = (k: string) => String(form.get(k) ?? "").slice(0, 254);
  const values = { fullName: str("fullName"), email: str("email"), phone: str("phone"), role: str("role") };
  if (!parsed.ok) return { ok: false, field: parsed.field, message: parsed.message, at: Date.now(), values };
  const res = await createStaffUser(me.id, parsed.value);
  if (!res.ok) return { ok: false, field: res.field, message: res.message, at: Date.now(), values };
  revalidatePath("/admin/users");
  const who = parsed.value.email ?? parsed.value.phone;
  return {
    ok: true,
    at: Date.now(),
    message: `Account created for ${parsed.value.fullName} (${parsed.value.role}). ${res.emailed ? "A welcome email was sent. " : ""}Share the temporary MPIN privately; they sign in at /login with ${who}.`,
  };
}

async function revokeDeviceAction(form: FormData): Promise<void> {
  "use server";
  const me = await assertRole("admin");
  const id = Number(form.get("deviceId"));
  if (!Number.isSafeInteger(id) || id <= 0) return;
  await revokeDevice(id, me.id);
  revalidatePath("/admin/users");
}

const ROLE_HELP: [string, string][] = [
  ["User", "Saved items only."],
  ["Agent", "Sales CRM: their assigned leads and buyers, full project dossiers."],
  ["Editor", "Data review, locations, media; the whole CRM (assign leads, reports)."],
  ["Admin", "Imports, bulk actions, users, security; reopens won or lost leads."],
];

const PER_PAGE = 100;
const FILTERS = {
  q: true, dates: true,
  selects: { role: ROLES, status: ["active", "disabled"], mpin: ["set", "not_set", "temporary", "locked"] },
  sorts: ["role", "created", "last_login", "account"],
} as const;
const SORT_SQL: Record<string, (dir: string) => string> = {
  role: (d) => `FIELD(role, 'admin', 'editor', 'agent', 'user') ${d === "asc" ? "DESC" : "ASC"}, created_at DESC`,
  created: (d) => `created_at ${d}`,
  last_login: (d) => `last_login_at IS NULL, last_login_at ${d}`,
  account: (d) => `COALESCE(email, phone) ${d}`,
};

export default async function UsersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("admin");
  const f = parseFilters(await searchParams, FILTERS);
  const w = new Where();
  w.addIf(f.sel.role, "role = ?", f.sel.role);
  if (f.sel.status) w.add("is_active = ?", f.sel.status === "active" ? 1 : 0);
  if (f.sel.mpin === "set") w.add("mpin_hash IS NOT NULL AND must_change_mpin = 0");
  if (f.sel.mpin === "not_set") w.add("mpin_hash IS NULL");
  if (f.sel.mpin === "temporary") w.add("mpin_hash IS NOT NULL AND must_change_mpin = 1");
  if (f.sel.mpin === "locked") w.add("mpin_locked_until IS NOT NULL AND mpin_locked_until > UTC_TIMESTAMP()");
  w.search(["email", "phone", "full_name"], f.q);
  w.dateRange("created_at", f.from, f.to);
  const order = SORT_SQL[f.sort ?? "role"](f.dir === "asc" ? "ASC" : "DESC");
  const [[{ n }]] = await Promise.all([query<{ n: number }>(`SELECT COUNT(*) n FROM users WHERE ${w.sql}`, w.params)]);
  const total = Number(n);
  const pages = Math.ceil(total / PER_PAGE);
  const users = await query<{
    id: number; email: string | null; phone: string | null; role: string; is_active: number; last_login_at: string | null; created_at: string;
    has_mpin: number; must_change_mpin: number; mpin_locked: number;
  }>(
    `SELECT id, email, phone, role, is_active, last_login_at, created_at, mpin_hash IS NOT NULL has_mpin, must_change_mpin,
            (mpin_locked_until IS NOT NULL AND mpin_locked_until > UTC_TIMESTAMP()) mpin_locked
       FROM users WHERE ${w.sql} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...w.params, PER_PAGE, (f.page - 1) * PER_PAGE],
  );
  const devices = await query<DeviceRow>(
    `SELECT d.id, COALESCE(u.full_name, u.email, u.phone) user, u.role, d.device_name, DATE_FORMAT(d.created_at, '%Y-%m-%d %H:%i') created_at,
            DATE_FORMAT(d.last_used_at, '%Y-%m-%d %H:%i') last_used_at, DATE_FORMAT(d.expires_at, '%Y-%m-%d') expires_at
       FROM offline_devices d JOIN users u ON u.id = d.user_id
      WHERE d.revoked_at IS NULL AND d.expires_at > UTC_TIMESTAMP() ORDER BY d.last_used_at DESC LIMIT 200`,
  ).catch(() => [] as DeviceRow[]);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Users & roles"
        description="Change what each account can do. Emails listed in ADMIN_EMAILS become admin on sign-in; disabling an account signs it out everywhere. Reset MPIN sets a temporary MPIN the user must change at next sign-in."
      />

      <dl className="grid gap-3 rounded-lg border border-line bg-surface p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {ROLE_HELP.map(([r, d]) => (
          <div key={r}>
            <dt className="font-semibold text-ink">{r}</dt>
            <dd className="text-ink-2">{d}</dd>
          </div>
        ))}
      </dl>

      <AddStaffForm action={addStaff} smtpReady={isSmtpConfigured()} />

      <TableFilters
        label="Filter users"
        values={filterParams(f)}
        resultLabel={`${total.toLocaleString("en-IN")} account(s)`}
        fields={[
          { kind: "search", label: "Search", placeholder: "Email, phone or name" },
          { kind: "select", name: "role", label: "Role", options: ROLES.map((r) => ({ value: r, label: capitalize(r) })), allLabel: "All roles" },
          { kind: "select", name: "status", label: "Status", options: [{ value: "active", label: "Active" }, { value: "disabled", label: "Disabled" }], allLabel: "Any status" },
          { kind: "select", name: "mpin", label: "MPIN", options: [{ value: "set", label: "Set" }, { value: "not_set", label: "Not set" }, { value: "temporary", label: "Temporary" }, { value: "locked", label: "Locked" }], allLabel: "Any" },
          { kind: "dates", label: "Created" },
          { kind: "sort", options: [{ value: "role", label: "Role" }, { value: "created", label: "Created" }, { value: "last_login", label: "Last login" }, { value: "account", label: "Account" }] },
        ]}
      />

      {users.length === 0 ? (
        hasActiveFilters(f) ? (
          <EmptyState icon={UsersThree} title="No accounts match these filters">Try another role or status, or reset the filters.</EmptyState>
        ) : (
          <EmptyState icon={UsersThree} title="No users yet">Accounts are created when someone signs in for the first time, or when you add a staff member above.</EmptyState>
        )
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">User accounts</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Account</th>
                <th scope="col" className={thCls}>Status</th>
                <th scope="col" className={thCls}>MPIN</th>
                <th scope="col" className={thCls}>Last login (UTC)</th>
                <th scope="col" className={thCls}>Role and access</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {users.map((u) => (
                <tr key={u.id}>
                  <td className={`${tdCls} wrap-anywhere min-w-48 text-ink`}>
                    {u.email ?? u.phone}
                    {u.email && u.phone && <span className="block text-xs tabular-nums text-ink-2">{u.phone}</span>}
                    {u.id === me.id && <span className="ml-1 text-xs text-ink-3">(you)</span>}
                  </td>
                  <td className={tdCls}>{u.is_active ? <Badge tone="verified">Active</Badge> : <Badge tone="danger">Disabled</Badge>}</td>
                  <td className={tdCls}>
                    {!Number(u.has_mpin) ? (
                      <span className="text-ink-3">Not set</span>
                    ) : Number(u.mpin_locked) ? (
                      <Badge tone="danger">Locked</Badge>
                    ) : Number(u.must_change_mpin) ? (
                      <Badge tone="indicative">Temporary</Badge>
                    ) : (
                      <Badge tone="verified">Set</Badge>
                    )}
                  </td>
                  <td className={`${tdCls} whitespace-nowrap tabular-nums text-ink-2`}>{u.last_login_at ?? "Never"}</td>
                  <td className={`${tdCls} min-w-72`}>
                    <UserRoleForm
                      userId={Number(u.id)}
                      label={u.email ?? u.phone ?? `User #${u.id}`}
                      role={u.role}
                      active={!!u.is_active}
                      roles={ROLES}
                      isSelf={Number(u.id) === me.id}
                      action={setRole}
                    />
                    {Number(u.id) !== me.id ? (
                      <ResetMpinForm userId={Number(u.id)} label={u.email ?? u.phone ?? `User #${u.id}`} action={resetMpin} />
                    ) : (
                      <Link href="/account/security" className="mt-2 inline-block text-xs font-medium text-accent underline underline-offset-2 hover:text-ink">
                        Change your MPIN
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <DeviceList devices={devices} revoke={revokeDeviceAction} />
      <Pager prev={f.page > 1 ? filterHref("/admin/users", f, { page: f.page - 1 }) : null} next={f.page < pages ? filterHref("/admin/users", f, { page: f.page + 1 }) : null} />
    </div>
  );
}
