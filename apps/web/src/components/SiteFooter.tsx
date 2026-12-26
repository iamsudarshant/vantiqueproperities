import Image from "next/image";
import Link from "next/link";
import { currentYearIST } from "@/lib/content/dates";
import { DATA_DISCLAIMER } from "@/lib/dd/source-label";
import { CookieSettingsButton } from "./CookieConsent";

const COLUMNS: { heading: string; links: { href: string; label: string }[] }[] = [
  {
    heading: "Explore",
    links: [
      { href: "/", label: "Map of projects" },
      { href: "/consultation", label: "Request a consultation" },
      { href: "/saved", label: "Saved on this device" },
      { href: "/developers", label: "Developers" },
      { href: "/blog", label: "Blog" },
      { href: "/faq", label: "FAQ" },
    ],
  },
  {
    heading: "Company",
    links: [
      { href: "/about", label: "About us" },
      { href: "/careers", label: "Careers" },
      { href: "/contact", label: "Contact us" },
      { href: "/login", label: "Staff login" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { href: "/privacy", label: "Privacy policy" },
      { href: "/cookies", label: "Cookie policy" },
      { href: "/terms", label: "Terms of use" },
      { href: "/disclaimer", label: "Disclaimer" },
    ],
  },
];

/**
 * Site-wide footer: link columns, the data disclaimer (owner request 2026-11-18) and the copyright line with the
 * current year computed at render time (owner request 2026-11-18).
 */
export function SiteFooter() {
  const year = currentYearIST();
  return (
    <footer className="border-t border-line bg-surface-2" data-site-footer>
      {/* Extra bottom space on small screens so fixed bars (enquire, compare) never cover the text. */}
      <div className="mx-auto max-w-7xl px-4 pb-28 pt-10 lg:pb-8">
        <div className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 lg:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))]">
          <div className="col-span-2 max-w-xs sm:col-span-3 lg:col-span-1">
            <Link href="/" className="tap inline-flex rounded-md">
              <Image src="/brand/vantique-logo-dark.png" alt="Vantique Properties home" width={843} height={240} sizes="127px" className="logo-on-light h-9 w-auto" />
              <Image src="/brand/vantique-logo-light.png" alt="Vantique Properties home" width={843} height={240} sizes="127px" className="logo-on-dark h-9 w-auto" />
            </Link>
            <p className="mt-3 text-sm leading-relaxed text-ink-2">MahaRERA-registered projects across the Mumbai Metropolitan Region, with the source and date of every fact.</p>
          </div>
          {COLUMNS.map((c) => (
            <nav key={c.heading} aria-label={`Footer: ${c.heading}`}>
              <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-accent">{c.heading}</h2>
              <ul className="mt-3 space-y-1">
                {c.links.map((l) => (
                  <li key={l.href}>
                    <Link href={l.href} className="tap inline-flex min-h-8 items-center rounded-sm text-sm text-ink-2 underline-offset-2 transition-colors hover:text-ink hover:underline">
                      {l.label}
                    </Link>
                  </li>
                ))}
                {c.heading === "Legal" && (
                  <li>
                    <CookieSettingsButton className="tap inline-flex min-h-8 items-center rounded-sm text-sm text-ink-2 underline-offset-2 transition-colors hover:text-ink hover:underline" />
                  </li>
                )}
              </ul>
            </nav>
          ))}
        </div>

        <div className="mt-8 border-t border-line pt-6">
          <p className="max-w-4xl text-xs leading-relaxed text-ink-3" data-disclaimer>
            <span className="font-semibold text-ink-2">Disclaimer: </span>
            {DATA_DISCLAIMER}
          </p>
          <p className="mt-4 text-xs text-ink-2" data-copyright>
            © {year} Vantique Properties. Designed and developed by Studioforks Solutions
          </p>
        </div>
      </div>
    </footer>
  );
}
