import type { Metadata, Viewport } from "next";
import { Inter, Playfair_Display } from "next/font/google";
import { JsonLd } from "@/components/content/JsonLd";
import { CompareTray } from "@/components/explore/CompareTray";
import { CookieConsent } from "@/components/CookieConsent";
import { ErrorReporter } from "@/components/ErrorReporter";
import { FloatingContact } from "@/components/FloatingContact";
import { ThemeScript } from "@/components/theme/ThemeScript";
import { Toaster } from "@/components/Toaster";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
/** Display serif for h1-h3 and hero numbers (exposed as the `font-display` utility via globals.css). */
const playfair = Playfair_Display({ subsets: ["latin"], variable: "--font-playfair", display: "swap", weight: ["500", "600", "700"] });

const SITE_DESCRIPTION =
  "Vantique Properties: explore MahaRERA-registered real-estate projects across Mumbai, Thane, Navi Mumbai, Palghar and Raigad, with sources and verification dates on every fact.";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  applicationName: "Vantique Properties",
  title: { default: "Vantique Properties | RERA-registered projects in the MMR", template: "%s · Vantique Properties" },
  description: SITE_DESCRIPTION,
  openGraph: {
    siteName: "Vantique Properties",
    title: "Vantique Properties | RERA-registered projects in the MMR",
    description: SITE_DESCRIPTION,
    type: "website",
    locale: "en_IN",
    images: [{ url: "/brand/vantique-logo-full.png", width: 3000, height: 1163, alt: "Vantique Properties" }],
  },
  twitter: { card: "summary_large_image", title: "Vantique Properties", description: SITE_DESCRIPTION },
};

const ORIGIN = siteUrl.replace(/\/+$/, "");

/** Site-wide Organization + WebSite (with a SearchAction on the explore page's `q` filter) for GEO/LLMO. */
const SITE_JSON_LD = [
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${ORIGIN}/#organization`,
    name: "Vantique Properties",
    url: `${ORIGIN}/`,
    logo: { "@type": "ImageObject", url: `${ORIGIN}/brand/vantique-logo-full.png`, width: 3000, height: 1163 },
    description: SITE_DESCRIPTION,
    areaServed: ["Mumbai", "Thane", "Navi Mumbai", "Palghar", "Raigad"].map((name) => ({ "@type": "Place", name })),
    contactPoint: { "@type": "ContactPoint", contactType: "customer support", url: `${ORIGIN}/contact`, availableLanguage: ["en"] },
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${ORIGIN}/#website`,
    name: "Vantique Properties",
    url: `${ORIGIN}/`,
    inLanguage: "en-IN",
    publisher: { "@id": `${ORIGIN}/#organization` },
    potentialAction: {
      "@type": "SearchAction",
      target: { "@type": "EntryPoint", urlTemplate: `${ORIGIN}/?q={search_term_string}` },
      "query-input": "required name=search_term_string",
    },
  },
];

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f2ea" },
    { media: "(prefers-color-scheme: dark)", color: "#13171e" },
  ],
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-IN" className={`${inter.variable} ${playfair.variable}`} suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body className="min-h-dvh">
        <JsonLd data={SITE_JSON_LD} />
        <a href="#main" className="skip-link">Skip to main content</a>
        <SiteHeader />
        <div id="main" tabIndex={-1} className="outline-none">
          {children}
        </div>
        <SiteFooter />
        <CompareTray />
        <FloatingContact />
        <Toaster />
        <ErrorReporter />
        <CookieConsent />
      </body>
    </html>
  );
}
