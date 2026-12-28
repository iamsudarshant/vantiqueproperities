import Image from "next/image";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { GearSix, UserCircle } from "./icons";
import { DesktopNav, MobileNav } from "./NavLinks";
import { ThemeToggle } from "./theme/ThemeToggle";
import { btn } from "./ui";

export async function SiteHeader() {
  let user = null;
  try {
    user = await getCurrentUser();
  } catch {
    // DB unavailable: render header without session state rather than failing the page.
  }
  // Sign-in is for Vantique staff only (owner decision 2026-12-16). Visitors get "Request consultation" instead;
  // staff reach the sign-in page through the "Staff login" link in the footer.
  const staff = !!user && user.role !== "user";
  return (
    <header className="sticky top-0 z-30 h-14 border-b border-line bg-surface/95">
      <div className="relative mx-auto flex h-full max-w-[1600px] items-center gap-6 px-4">
        {/* Wordmark: the logo's alt text is the link's whole accessible name (no tagline, so name and visible label match). */}
        <Link href="/" className="tap flex shrink-0 items-center rounded-md" data-brand="vantique">
          <Image
            src="/brand/vantique-logo-dark.png"
            alt="Vantique Properties"
            width={843}
            height={240}
            priority
            sizes="(min-width: 768px) 141px, 113px"
            className="logo-on-light h-8 w-auto md:h-10"
          />
          <Image
            src="/brand/vantique-logo-light.png"
            alt="Vantique Properties"
            width={843}
            height={240}
            sizes="(min-width: 768px) 141px, 113px"
            className="logo-on-dark h-8 w-auto md:h-10"
          />
        </Link>
        <DesktopNav />
        <div className="ml-auto flex items-center gap-2 text-sm">
          <ThemeToggle />
          {staff && (
            <Link href="/admin" className={btn({ variant: "primary", size: "sm", className: "whitespace-nowrap" })} data-admin-link>
              <GearSix size={18} aria-hidden />
              Admin
            </Link>
          )}
          {staff && user ? (
            <Link href="/account/security" className={btn({ variant: "secondary", size: "sm", className: "max-w-[220px] max-lg:hidden" })}>
              <UserCircle size={18} aria-hidden />
              <span className="truncate">{user.fullName ?? user.label}</span>
            </Link>
          ) : (
            <Link href="/consultation" className={btn({ variant: "primary", size: "sm", className: "whitespace-nowrap" })} data-consult-cta>
              <span className="max-lg:hidden">Request consultation</span>
              <span className="lg:hidden">Consult us</span>
            </Link>
          )}
          <MobileNav
            accountHref={staff ? "/account/security" : "/saved"}
            accountLabel={staff ? "Your account" : "Saved on this device"}
            showAdmin={staff}
          />
        </div>
      </div>
    </header>
  );
}
