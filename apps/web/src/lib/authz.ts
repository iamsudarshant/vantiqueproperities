import "server-only";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser, hasRole, type Role, type SessionUser } from "./auth";
import { logRequestEvent } from "./security/request";

/** Signed-in user without the role: an authorisation failure worth recording (anonymous redirects are not). */
async function logDenied(user: SessionUser, min: Role, kind: "page" | "action"): Promise<void> {
  await logRequestEvent({ category: "authz", severity: "medium", event: `authz.denied_${kind}`, userId: user.id, detail: { role: user.role, required: min } });
}

/**
 * Page guard: redirects anonymous users to /login, and returns 404 to signed-in users without the role
 * (so admin URLs are not advertised).
 */
export async function requireRole(min: Role): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!hasRole(user, min)) {
    await logDenied(user, min, "page");
    notFound();
  }
  return user;
}

/** Action guard: throws instead of redirecting. */
export async function assertRole(min: Role): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user || !hasRole(user, min)) {
    if (user) await logDenied(user, min, "action");
    throw new Error("Not authorised");
  }
  return user;
}
