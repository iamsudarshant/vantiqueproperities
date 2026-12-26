"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { homeForRole, safeNext } from "@/lib/access";
import { requestLoginCode, signOut, verifyLoginCode, type Role } from "@/lib/auth";
import { query } from "@/lib/db";
import { MPIN_GENERIC_ERROR, signInWithMpin, type IdentifierKind } from "@/lib/auth-mpin";
import { normalizePhone } from "@/lib/mpin";
import { clientIp, clientIpKey, hit } from "@/lib/rate-limit";
import { ipKey } from "@/lib/security/ip";

export type LoginState = { step: "email" | "code"; email?: string; error?: string; info?: string };

/** Landing page for the role that just signed in (lib/auth stays unchanged, so the role is looked up here). */
async function roleOfEmail(email: string): Promise<Role> {
  const [u] = await query<{ role: Role }>("SELECT role FROM users WHERE email = ? AND is_active = 1", [email]).catch(() => []);
  return u?.role ?? "user";
}

const emailSchema = z.string().trim().email().max(254);
const codeSchema = z.string().trim().regex(/^\d{6}$/);

export async function loginAction(prev: LoginState, form: FormData): Promise<LoginState> {
  const intent = form.get("intent");
  // "Use a different email": back to step 1 with the address pre-filled.
  if (intent === "change") return { step: "email", email: String(form.get("email") ?? "").slice(0, 254) };
  if (intent === "request" || intent === "verify") {
    // Per-IP limits on top of the per-email limits in lib/auth (blocks spraying many addresses / guessing codes).
    const ip = await clientIp();
    const limit = intent === "request" ? hit(`otp-req:${ipKey(ip)}`, 10, 60 * 60_000) : hit(`otp-verify:${ipKey(ip)}`, 30, 15 * 60_000);
    if (!limit.ok) return { step: intent === "request" ? "email" : "code", email: String(form.get("email") ?? ""), error: "Too many attempts from this connection. Please try again later." };
  }
  if (intent === "request") {
    const email = emailSchema.safeParse(form.get("email"));
    if (!email.success) return { step: "email", email: String(form.get("email") ?? "").slice(0, 254), error: "Enter a valid email address." };
    const res = await requestLoginCode(email.data);
    if (!res.ok) return { step: "email", email: email.data, error: res.error };
    return { step: "code", email: email.data, info: "If this email belongs to a staff account, we emailed it a 6-digit code." };
  }
  if (intent === "verify") {
    const email = emailSchema.safeParse(form.get("email"));
    const code = codeSchema.safeParse(form.get("code"));
    if (!email.success) return { step: "email", error: "Enter a valid email address." };
    if (!code.success) return { step: "code", email: email.data, error: "Enter the 6-digit code." };
    const res = await verifyLoginCode(email.data, code.data);
    if (!res.ok) return { step: "code", email: email.data, error: res.error };
    // Return to the page that sent the user here (same-origin path only), else the role's home.
    redirect(safeNext(form.get("next")) ?? homeForRole(await roleOfEmail(email.data)));
  }
  return prev;
}

export type MpinLoginState = { kind: IdentifierKind; identifier?: string; error?: string; field?: "identifier" | "mpin" };

/** MPIN sign-in. Per-IP limit here; per-account atomic lockout in lib/auth-mpin. The PIN is never echoed back. */
export async function mpinLoginAction(_prev: MpinLoginState, form: FormData): Promise<MpinLoginState> {
  const kind: IdentifierKind = form.get("kind") === "phone" ? "phone" : "email";
  const identifier = String(form.get("identifier") ?? "").trim().slice(0, 254);
  const pin = String(form.get("mpin") ?? "").trim();
  if (!identifier) return { kind, identifier, field: "identifier", error: kind === "phone" ? "Enter your mobile number." : "Enter your email address." };
  if (kind === "phone" && !normalizePhone(identifier)) return { kind, identifier, field: "identifier", error: "Enter a 10-digit mobile number (or +country code and number)." };
  if (kind === "email" && !emailSchema.safeParse(identifier).success) return { kind, identifier, field: "identifier", error: "Enter a valid email address." };
  if (!/^\d{6}$/.test(pin)) return { kind, identifier, field: "mpin", error: "Enter your 6-digit MPIN." };
  const limit = hit(`mpin-login:${await clientIpKey()}`, 20, 15 * 60_000);
  if (!limit.ok) return { kind, identifier, field: "mpin", error: "Too many attempts from this connection. Please try again later." };
  const res = await signInWithMpin(kind, identifier, pin);
  if (!res.ok) return { kind, identifier, field: "mpin", error: res.error ?? MPIN_GENERIC_ERROR };
  if (res.mustChangeMpin) redirect("/account/security?required=1");
  redirect(safeNext(form.get("next")) ?? homeForRole(res.role));
}

export async function signOutAction(): Promise<void> {
  await signOut();
  redirect("/");
}
