import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage, EffectiveDate, Prose } from "@/components/content/ContentPage";
import { formatLongDate } from "@/lib/content/dates";
import { getSiteSettings } from "@/lib/content/settings";
import { env, isSmtpConfigured } from "@/lib/env";
import { storageMode } from "@/lib/storage";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

const DESCRIPTION = "What personal data Vantique Properties collects, why, who processes it, how long we keep it, and your rights under India's Digital Personal Data Protection Act, 2023.";

export const metadata: Metadata = pageMeta({
  title: "Privacy policy",
  description: DESCRIPTION,
  alternates: { canonical: "/privacy" },
  openGraph: { title: "Privacy policy · Vantique Properties", description: DESCRIPTION, url: "/privacy", type: "article" },
});

/**
 * Written from what the code actually does (enquiry/contact forms, sign-in, sessions, MPIN, local storage, rate
 * limiting, map tiles, configured processors). Must be reviewed by the owner's lawyer before go-live (see the admin
 * checklist). Company details come from Admin → Site content → Settings and are omitted when blank.
 */
export default async function PrivacyPage() {
  const s = await getSiteSettings();
  const e = env();
  const smtp = isSmtpConfigured(e);
  const s3 = storageMode() === "s3";
  const ai = !!e.ANTHROPIC_API_KEY;
  const who = s.company_legal_name ? `${s.company_legal_name} (“Vantique Properties”, “we”, “us”)` : "Vantique Properties (“we”, “us”)";
  const retention = s.enquiry_retention_months ? Number(s.enquiry_retention_months) : null;

  return (
    <ContentPage crumbs={[{ label: "Home", href: "/" }, { label: "Privacy policy" }]} eyebrow="Legal" title="Privacy policy" description={DESCRIPTION}>
      <EffectiveDate label="Effective from" date={formatLongDate(s.privacy_effective_date)} />
      <Prose>
        <h2 id="who">Who we are</h2>
        <p>
          This website is operated by {who}
          {s.registered_address ? <>, whose registered address is {s.registered_address.replace(/\n/g, ", ")}</> : null}. We are the
          data fiduciary for the personal data described here.
        </p>

        <h2 id="collect">What we collect and why</h2>
        <h3>When you send an enquiry or a contact message</h3>
        <p>
          We collect your name, email address and/or mobile number, the subject or type of enquiry, your message, and for
          project enquiries the budget range and the best time to call if you choose to give them. We also record the page you
          were on, the page that referred you, campaign tags in the link (for example utm_source), the time, and a keyed
          one-way hash of your IP address (not the address itself) to detect abuse. You must tick a consent box before
          submitting. We use this information only to reply to you and follow up on your enquiry.
        </p>
        <h3>When you create an account or sign in</h3>
        <p>
          We store your email address (team members may sign in with a mobile number instead), and your name if you add it.
          Sign-in codes are emailed to you, stored only as a hash and expire after 10 minutes. When you sign in we set a
          session (see Cookies below) and store a hash of its token together with your browser&apos;s user-agent string and a
          keyed hash of your IP address. If you save projects or searches, we keep them with your account.
        </p>
        <h3>Team members</h3>
        <p>
          Staff accounts may use a mobile PIN (MPIN). The PIN is stored only as a salted hash; failed attempts and temporary
          lock-outs are recorded to protect the account. Changes made in the admin area are written to an audit log with the
          staff member&apos;s account.
        </p>
        <h3>Protection against abuse</h3>
        <p>
          To limit spam and repeated sign-in attempts, the server counts requests per IP address in memory for a short window
          (minutes, up to an hour). These counters are not written to our database.
        </p>
        <h3>Technical logs</h3>
        <p>
          Like any website, the servers that run this site may record standard technical information such as IP address,
          date and time, page requested and browser type, for security and troubleshooting.
        </p>

        <h2 id="cookies">Cookies and local storage</h2>
        <ul>
          <li>
            <strong>Necessary:</strong> <code>vp_session</code> keeps team members signed in (set only at sign-in, up to 30
            days), <code>vp_consent</code> remembers your cookie choice, and your compare list and saved searches stay in your
            browser&apos;s local storage.
          </li>
          <li>
            <strong>Preferences (only if you allow them):</strong> your theme, map style and collapsed sections, and a copy of
            the public map pins so the map loads faster.
          </li>
          <li>
            <strong>Analytics (only if you allow it):</strong> <code>vp_vid</code>, a random id that counts unique visitors to
            project pages for 12 months. No IP address or browser details are stored with it.
          </li>
          <li>We do not use advertising cookies or third-party tracking scripts.</li>
        </ul>
        <p>
          The <Link href="/cookies">cookie policy</Link> lists every cookie and how long it is kept; change your choice with
          Cookie settings in the footer.
        </p>

        <h2 id="share">Who processes data for us</h2>
        <p>We do not sell personal data. We share it only with service providers who help us run the site:</p>
        <ul>
          {smtp && <li><strong>Our email service provider</strong>, to send sign-in codes and to deliver enquiry and contact messages to our team.</li>}
          {s3 && <li><strong>Our file storage provider</strong>, which hosts images we publish (no visitor data is stored there).</li>}
          <li>
            <strong>Map providers.</strong> When a page shows a map, your browser loads map tiles directly from OpenFreeMap
            (street map), EOX IT Services (satellite imagery) and Amazon Web Services Open Data (terrain). Like any web request,
            these providers receive your IP address and the map area requested. We do not send them any other information about you.
          </li>
          <li>
            <strong>YouTube (privacy-enhanced mode)</strong>, only on project pages that show an official video. The video is
            loaded from youtube-nocookie.com.
          </li>
          <li>
            <strong>OpenStreetMap Nominatim</strong>, used by our team to look up project addresses. Only property addresses are
            sent; no visitor data.
          </li>
          {ai && (
            <li>
              <strong>Anthropic</strong>, used by our team to help read public MahaRERA page captures. No visitor or enquiry data
              is sent.
            </li>
          )}
          <li>
            Links to Google Street View and Mapillary open those services in a new tab only when you click them; their own privacy
            policies then apply.
          </li>
        </ul>
        <p>We may also disclose information where the law requires it.</p>

        <h2 id="retention">How long we keep it</h2>
        <ul>
          <li>
            Enquiries and contact messages:{" "}
            {retention
              ? <>up to {retention} month{retention === 1 ? "" : "s"} after our last contact with you, unless the law requires us to keep them longer.</>
              : <>for as long as we need them to respond to you and follow up, unless the law requires us to keep them longer.</>}
          </li>
          <li>Sign-in codes: they expire 10 minutes after they are sent.</li>
          <li>Sessions: up to 30 days, or until you sign out.</li>
          <li>Your account, saved projects and saved searches: until you ask us to delete them.</li>
        </ul>

        <h2 id="rights">Your rights</h2>
        <p>Under the Digital Personal Data Protection Act, 2023 you can:</p>
        <ul>
          <li>ask for a summary of the personal data we hold about you and how we use it;</li>
          <li>ask us to correct, complete, update or erase your personal data;</li>
          <li>withdraw your consent at any time (this does not affect what we did before you withdrew it);</li>
          <li>nominate another person to exercise these rights on your behalf in case of death or incapacity;</li>
          <li>have your grievances addressed by us, and if you are not satisfied, complain to the Data Protection Board of India.</li>
        </ul>
        <p>
          To exercise a right, write to our grievance officer (below) or use the <Link href="/contact">contact form</Link> and
          choose “Privacy or data request”.
        </p>

        {(s.grievance_officer_name || s.grievance_officer_email) && (
          <>
            <h2 id="grievance">Grievance officer</h2>
            <p data-grievance>
              {s.grievance_officer_name && <><strong>{s.grievance_officer_name}</strong><br /></>}
              {s.grievance_officer_email && <>Email: <a href={`mailto:${s.grievance_officer_email}`}>{s.grievance_officer_email}</a><br /></>}
              {s.grievance_officer_phone && <>Phone: <a href={`tel:${s.grievance_officer_phone.replace(/[^\d+]/g, "")}`}>{s.grievance_officer_phone}</a></>}
            </p>
          </>
        )}

        <h2 id="children">Children</h2>
        <p>This site is meant for adults. We do not knowingly collect personal data from anyone under 18.</p>

        <h2 id="security">Security</h2>
        <p>
          Sign-in codes, PINs and session tokens are stored only as hashes, the session cookie cannot be read by page scripts,
          and access to enquiries is limited to authorised team members. No system is perfectly secure; if we become aware of a
          personal data breach we will act as the law requires.
        </p>

        <h2 id="changes">Changes to this policy</h2>
        <p>If we change this policy we will update it on this page{s.privacy_effective_date ? " and change the effective date above" : ""}.</p>
      </Prose>
    </ContentPage>
  );
}
