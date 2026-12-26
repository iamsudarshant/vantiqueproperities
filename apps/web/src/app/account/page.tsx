import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * Buyers have no accounts (owner decision 2026-12-16): their saved projects and searches live on their device
 * (/saved) and they reach us through /consultation. Staff use the admin and Account → Security (MPIN).
 */
export default async function AccountPage() {
  const user = await getCurrentUser().catch(() => null);
  if (!user) redirect("/saved");
  if (user.mustChangeMpin) redirect("/account/security?required=1");
  redirect("/admin");
}
