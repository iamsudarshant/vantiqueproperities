import "server-only";
import type { ResultSetHeader } from "@/lib/pg-compat";
import { writeAudit } from "./audit";
import { parseIdentifier } from "./auth-mpin";
import { execute, query } from "./db";
import { env } from "./env";
import { sendMail } from "./mail";
import { hashMpin, isMpinFormat, normalizePhone, weakMpinReason } from "./mpin";

export const STAFF_ROLES = ["agent", "editor", "admin"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export type StaffInput = { fullName: string; email: string | null; phone: string | null; role: StaffRole; tempMpin: string };
export type StaffField = "fullName" | "email" | "phone" | "role" | "tempMpin";
export type StaffParse = { ok: true; value: StaffInput } | { ok: false; field: StaffField; message: string };

/** Validates the "Add staff member" form. Pure (exported for tests). Needs an email or a mobile number. */
export function parseStaffForm(raw: { fullName?: unknown; email?: unknown; phone?: unknown; role?: unknown; tempMpin?: unknown }): StaffParse {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const fullName = s(raw.fullName).replace(/\s+/g, " ");
  if (fullName.length < 2 || fullName.length > 200) return { ok: false, field: "fullName", message: "Enter the person’s full name." };
  const emailRaw = s(raw.email);
  const phoneRaw = s(raw.phone);
  const email = emailRaw ? parseIdentifier("email", emailRaw) : null;
  if (emailRaw && !email) return { ok: false, field: "email", message: "Enter a valid email address." };
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (phoneRaw && !phone) return { ok: false, field: "phone", message: "Enter a valid mobile number, e.g. 98765 43210." };
  if (!email && !phone) return { ok: false, field: "email", message: "Enter an email address or a mobile number (they sign in with it)." };
  const role = s(raw.role);
  if (!(STAFF_ROLES as readonly string[]).includes(role)) return { ok: false, field: "role", message: "Choose a role." };
  const tempMpin = s(raw.tempMpin);
  if (!isMpinFormat(tempMpin)) return { ok: false, field: "tempMpin", message: "The temporary MPIN must be exactly 6 digits." };
  const weak = weakMpinReason(tempMpin);
  if (weak) return { ok: false, field: "tempMpin", message: weak };
  return { ok: true, value: { fullName, email, phone, role: role as StaffRole, tempMpin } };
}

export type CreateStaffResult = { ok: true; id: number; emailed: boolean } | { ok: false; field?: StaffField; message: string };

/**
 * Creates a staff account with a temporary MPIN (must be changed at first sign-in). Refuses when the email or phone
 * already belongs to an account: change that account's role in the list instead. When SMTP works, the new person gets
 * a welcome email with the sign-in link (never the MPIN, which the admin shares privately).
 */
export async function createStaffUser(actorId: number, input: StaffInput): Promise<CreateStaffResult> {
  const existing = await query<{ id: number; email: string | null; phone: string | null }>(
    "SELECT id, email, phone FROM users WHERE (email IS NOT NULL AND email = ?) OR (phone IS NOT NULL AND phone = ?) LIMIT 1",
    [input.email, input.phone],
  );
  if (existing.length) {
    const sameEmail = input.email && existing[0].email === input.email;
    return {
      ok: false,
      field: sameEmail ? "email" : "phone",
      message: `An account with this ${sameEmail ? "email" : "mobile number"} already exists. Find it in the list below and change its role.`,
    };
  }
  let id: number;
  try {
    const res = await execute(
      `INSERT INTO users (email, phone, full_name, role, mpin_hash, mpin_set_at, must_change_mpin, is_active)
       VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), 1, 1)`,
      [input.email, input.phone, input.fullName, input.role, await hashMpin(input.tempMpin)],
    );
    id = Number((res as ResultSetHeader).insertId);
  } catch (err) {
    if ((err as { code?: string }).code === "ER_DUP_ENTRY") return { ok: false, message: "That email or mobile number was just registered. Refresh the list." };
    throw err;
  }
  await writeAudit(null, actorId, "user.create_staff", "user", id, { after: { role: input.role, email: input.email, phone: input.phone, must_change_mpin: 1 } });

  let emailed = false;
  if (input.email) {
    const site = env().NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
    const how = input.phone ? "your email address or mobile number" : "your email address";
    const mail = await sendMail(
      input.email,
      "Your Vantique Properties team account",
      [
        `Hello ${input.fullName.split(" ")[0]},`,
        "",
        `An account has been created for you on Vantique Properties with ${input.role} access.`,
        "",
        `Sign in at ${site}/login using ${how} and the temporary 6-digit MPIN your admin gives you in person or by phone.`,
        "You will be asked to choose your own MPIN straight away.",
        "",
        "If you were not expecting this email, you can ignore it.",
      ].join("\n"),
    );
    emailed = mail.sent;
  }
  return { ok: true, id, emailed };
}
