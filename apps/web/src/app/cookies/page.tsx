import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage, Prose } from "@/components/content/ContentPage";
import { CookieSettingsButton } from "@/components/CookieConsent";
import { btn } from "@/components/ui";
import { pageMeta } from "@/lib/seo/page-meta";

const DESCRIPTION = "Which cookies and browser storage Vantique Properties uses, why, for how long, and how to change your choice.";

export const metadata: Metadata = pageMeta({
  title: "Cookie policy",
  description: DESCRIPTION,
  alternates: { canonical: "/cookies" },
  openGraph: { title: "Cookie policy · Vantique Properties", description: DESCRIPTION, url: "/cookies", type: "article" },
});

type Row = { name: string; kind: string; purpose: string; duration: string };
const NECESSARY: Row[] = [
  { name: "vp_session", kind: "Cookie (first party, httpOnly)", purpose: "Keeps team members signed in. Set only when you sign in.", duration: "Up to 30 days, or until sign-out" },
  { name: "vp_edit_unlock", kind: "Cookie (first party, httpOnly)", purpose: "Confirms a team member's PIN before website editing.", duration: "30 minutes" },
  { name: "vp_consent", kind: "Cookie (first party)", purpose: "Remembers your cookie choice so we do not ask on every page.", duration: "180 days" },
  { name: "vp.compare.v1, vp_saved_projects_v1, vp_saved_searches_v1", kind: "Local storage", purpose: "Projects you add to compare, and projects and searches you save. Stays on your device.", duration: "Until you remove them" },
];
const PREFERENCES: Row[] = [
  { name: "vp-theme", kind: "Local storage", purpose: "Light, dark or system theme.", duration: "Until changed or cleared" },
  { name: "vp.basemap.v1", kind: "Local storage", purpose: "The map style you chose (street, satellite, terrain).", duration: "Until changed or cleared" },
  { name: "vp.sec.v1.*", kind: "Local storage", purpose: "Page sections you collapsed.", duration: "Until changed or cleared" },
  { name: "vp-map-pins-v1", kind: "Cache storage", purpose: "A copy of the public map pins, so the map loads faster on your next visit.", duration: "Refreshed when the data changes" },
];
const ANALYTICS: Row[] = [
  { name: "vp_vid", kind: "Cookie (first party, httpOnly)", purpose: "A random id to count unique visitors to project pages. No IP address or browser details are stored with it, and it is never shared.", duration: "12 months" },
];

function Table({ rows }: { rows: Row[] }) {
  return (
    <div className="not-prose my-4 overflow-x-auto rounded-lg border border-line">
      <table className="w-full text-left text-sm">
        <thead className="bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
          <tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Purpose</th><th className="px-3 py-2">Kept for</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-t border-line align-top">
              <td className="px-3 py-2 font-mono text-xs text-ink">{r.name}</td>
              <td className="px-3 py-2 text-ink-2">{r.kind}</td>
              <td className="px-3 py-2 text-ink-2">{r.purpose}</td>
              <td className="px-3 py-2 text-ink-2">{r.duration}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function CookiesPage() {
  return (
    <ContentPage crumbs={[{ label: "Home", href: "/" }, { label: "Cookie policy" }]} eyebrow="Legal" title="Cookie policy" description={DESCRIPTION}>
      <Prose>
        <p>
          We keep cookies to a minimum. There are no advertising cookies and no third-party tracking scripts. Necessary
          cookies are always on because the site cannot work without them; preferences and analytics are used only if you
          allow them. Until you choose, only necessary cookies are used.
        </p>
        <p className="not-prose">
          <CookieSettingsButton className={btn({ variant: "primary" })} />
        </p>
        <h2 id="necessary">Necessary</h2>
        <Table rows={NECESSARY} />
        <h2 id="preferences">Preferences (optional)</h2>
        <Table rows={PREFERENCES} />
        <h2 id="analytics">Analytics (optional)</h2>
        <Table rows={ANALYTICS} />
        <p>
          Without analytics consent, or when your browser sends Do Not Track or Global Privacy Control, a visit to a project
          page is only added to an anonymous daily total.
        </p>
        <h2 id="third-parties">Maps and videos</h2>
        <p>
          Map tiles load directly from OpenFreeMap, EOX and Amazon Web Services Open Data, and project videos from
          youtube-nocookie.com (YouTube&apos;s privacy-enhanced mode). These requests share your IP address with those
          providers, as any web request does; we do not send them anything else. See the{" "}
          <Link href="/privacy#share">privacy policy</Link> for details.
        </p>
        <h2 id="change">Changing your choice</h2>
        <p>
          Use <strong>Cookie settings</strong> in the footer at any time. Refusing preferences deletes the stored preferences
          from your device. You can also clear cookies and site data in your browser settings.
        </p>
      </Prose>
    </ContentPage>
  );
}
