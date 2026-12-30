# Admin Guide

For the business owner, editors and sales agents. No programming knowledge is needed. Developer and server tasks are in [RUNBOOK.md](RUNBOOK.md) and [../DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md).

The admin area is at **`/admin`** on the site (for example `https://<your-domain>/admin`). Search engines are told not to index it.

## Contents

1. [Signing in](#1-signing-in)
2. [Roles: who can do what](#2-roles-who-can-do-what)
3. [Dashboard](#3-dashboard)
4. [Importing a new registry snapshot](#4-importing-a-new-registry-snapshot)
5. [Location review queue](#5-location-review-queue)
6. [Editing a project](#6-editing-a-project)
7. [Data-quality flags and possible phase groups](#7-data-quality-flags-and-possible-phase-groups)
8. [Enquiries pipeline](#8-enquiries-pipeline)
9. [Users and roles](#9-users-and-roles)
10. [Audit log](#10-audit-log)
11. [Enrichment page (new)](#11-enrichment-page-new)
12. [Public access: what visitors see (all pages)](#12-public-access-what-visitors-see-all-pages)
13. [Security: blocked visitors](#13-security-blocked-visitors)
14. [Media sources: reviewing project images](#14-media-sources-reviewing-project-images)
15. [Ground rules](#15-ground-rules)
16. [Blog](#16-blog)

> **2026-11-23/24 changes not yet reflected in sections 2 and 8:** the enquiries pipeline became the CRM (Admin → Leads, Buyers, Kanban board, follow-ups, site visits, negotiations, closing), and agents now have their own dashboard and CRM pages. See [PRODUCTION_READY_REPORT.md](PRODUCTION_READY_REPORT.md) §B and §C.

---

## 1. Signing in

There are two ways to sign in.

**With your MPIN (staff accounts that have one).**

1. Go to **`/login`**. Choose **Email** or **Mobile**.
2. Enter your email address, or your mobile number. A 10-digit Indian number can be typed without `+91`.
3. Enter your 6-digit **MPIN** (the eye button shows or hides it) and click **Sign in**. Staff land on `/admin`.

If the details are wrong you see one general message. It does not say whether the account exists or whether the MPIN was wrong. After **5 wrong attempts**, MPIN sign-in for that account pauses for **15 minutes**. If it happens again, the pause doubles each time (30 minutes, 1 hour, and so on, up to 24 hours). A successful sign-in resets this. While paused, you can still sign in with an email code (below), or ask another admin to reset your MPIN.

**With a one-time email code (everyone).** On `/login`, click **"No MPIN? Get a one-time code by email"**.

1. Enter your email address.
2. Check your inbox for **"Your sign-in code"**. It contains a 6-digit code and expires after **10 minutes**.
3. Enter the code. You land on your account page. Then go to `/admin`.

### Changing your MPIN

Go to **Account -> Security** (`/account/security`), or use **Change your MPIN** on your own row in **Admin -> Users**. Enter your current MPIN, the new MPIN, and the new MPIN again. You can do this at any time.

- The new MPIN must be 6 digits. It must not be the same digit six times (e.g. 444444), a simple sequence (e.g. 123456 or 654321), a repeating pattern (e.g. 121212), or the same as your current MPIN.
- Changing it signs you out on every other device.
- If you were given an initial MPIN, change it soon. Never share your MPIN, and do not reuse a bank card or phone PIN.
- Wrong "current MPIN" entries count toward the 5-attempt pause.

Things to know:
- You stay signed in for **30 days** on that browser, unless you sign out.
- A wrong code can be tried at most 5 times. After that, request a new code.
- At most 5 codes can be requested per email address per hour. There is also a per-connection limit. If you see "Too many…", wait and try again later.
- If you see **"Email is not configured on this server yet"**, the server's email (SMTP) settings are missing. Ask whoever runs the server (see [HANDOVER.md](HANDOVER.md)).
- If you sign in but `/admin` shows **"page not found"**, your account does not have a staff role yet. An admin must give you one (section 9).

## 2. Roles: who can do what

Every account has one role. Higher roles include everything the lower roles can do.

| Role | Who it is for | Can do |
|---|---|---|
| **user** | Public visitors with an account | Save projects and searches; see their own enquiries on the account page. No admin access |
| **agent** | Sales staff | Sees only **Enquiries**, and only enquiries **assigned to them**. Can change status and add notes. Cannot reassign |
| **editor** | Data team | Dashboard, Projects (edit facts, pins, prices, media, phase grouping, publish/unpublish), Location review (approve/reject one by one), Data quality, all Enquiries (including assignment), Audit log. Can **view** imports |
| **admin** | Owner / lead | Everything above, plus **upload and publish imports**, **bulk-approve** locations, and **Users** (change roles, disable accounts) |

Email addresses listed in the server setting `ADMIN_EMAILS` become admin automatically when they sign in.

## 3. Dashboard

**Admin → Dashboard** (editor and above) shows:
- totals: RERA registrations, projects, projects **on the map**, projects with **location pending**, and developer entities;
- projects by registry status and by district;
- the latest import, with its snapshot date.

"Projects" equals "registrations" until phases are grouped (section 6.5).

## 4. Importing a new registry snapshot

The registry data comes from AskRera's CC BY 4.0 file of MahaRERA filings. Refresh it monthly, or whenever AskRera publishes a new file.

**Who:** admin only. Editors can open past imports but cannot upload or publish.

### Steps

1. Download the CSV from `askrera.com/data/maharera-registered-projects/`.
2. Go to **Admin → Imports**, choose the file, and click **Upload & dry run**. Files up to 25 MB are accepted; it must be a `.csv` in the AskRera format.
3. The **dry run** stages the file and shows what *would* change. Nothing on the public site changes yet.
4. Read the numbers (below). If they look reasonable, click **Publish import**.
5. Check the Dashboard and a few project pages afterwards.

### What the dry-run numbers mean

| Number | Meaning | What to look for |
|---|---|---|
| **Rows in file** | All rows in the CSV. The hint shows how many are outside the MMR | Should be similar to the last file |
| **In MMR scope** | Rows in Mumbai City, Mumbai Suburban, Thane, Palghar and the Raigad MMR talukas | A large drop needs explaining before you publish |
| **New registrations** | RERA IDs not seen before | Usually tens to a few hundred per month |
| **Changed** | Existing registrations where a field changed (status, dates, units…). The hint shows how many are unchanged | Every change is recorded in the registration's history |
| **Invalid rows** | Rows that could not be read. The first 20 are listed with the reason | Should be 0 or very low |
| **Duplicate IDs** | The same RERA ID twice in the file | Should be 0 |
| **Missing from snapshot** | Registrations we have that are not in this file | They are **flagged, never deleted**. A large number usually means a partial or wrong file |
| **Unmapped talukas** | Registrations whose taluka text could not be matched; they are linked to the district only | The raw strings are listed so the mapping can be extended |

Below the numbers you also see data-quality flags found in the file, changes by field, and counts by district and by status.

If the page says **"This exact file has already been published"**, you uploaded the same file again. Publishing it again only refreshes snapshot dates.

The same import can be run from the command line by a developer (`npm run import:maharera`). It uses the same rules.

## 5. Location review queue

The registry does not publish coordinates. A project appears on the public map only after a person has accepted a location for it. No location is ever invented.

**Admin → Location review** (editor and above) lists **candidate pins** found by matching project names against OpenStreetMap (OSM). A developer runs the matching job (`npm run geo:osm-locate`); its results wait here.

Each candidate shows:
- the project name, RERA IDs, area and pincode;
- the OSM feature name, with a **view on OSM** link;
- whether the OSM postcode **matches**, **differs** or is **not tagged**;
- how many OSM features share this name;
- a **score** from 0 to 1. Green is 0.85 or more, amber is 0.7 or more, red is lower.

Click a candidate to preview it on the map at street level.

### Approve or reject

- **Approve:** the project goes on the public map as **"Location indicative"** (approximate, from OSM, reviewed by a person). Other pending candidates for the same project are set aside.
- **Reject:** the candidate is discarded. The project stays "location pending".

Check before approving: Is the OSM building in the right area? Does the postcode match? Is the name unique, or are there several features with this name?

Filters at the top: minimum score (0, 0.7, 0.85) and "ongoing + extended only" or all statuses.

### Bulk approve high confidence (admin only)

When candidates exist with score **0.85 or more**, and **only one candidate** for that project, an admin sees **Approve all high-confidence**. It asks for confirmation, then approves them all as "location indicative". It reports how many were approved and how many were skipped. Spot-check a sample on the map afterwards.

### Manual pin with evidence

For a precise location, click **Place manually** (or open the project in Admin → Projects). See section 6.2. A manual pin is saved as **"Location verified"**. Once a project has a verified location, an OSM candidate can no longer replace it.

## 6. Editing a project

**Admin → Projects** (editor and above): search by name, slug or exact RERA ID, then click a project. The editor page has these sections.

### 6.1 Details: name, address, description

Each field has its own **Save** button and a **Source / evidence (required)** box.

- **Why a source note is mandatory:** every fact on the public site shows where it came from and when. Without a source, a visitor cannot judge the fact, and we cannot defend it if a developer or buyer disputes it. The note is saved in the field's history ("provenance"), together with your account and the date. The old value is kept in the audit log.
- A source note must be at least 5 characters, for example a URL, "brochure p.2", or "site visit 2026-11-20".
- Tick **Verified with evidence** only when the source is authoritative (registry, official developer document, or your own site visit). Otherwise the value is shown as **indicative**.
- For the description, write original text. Do not paste marketing copy from developer websites or portals.

The **Provenance** table at the bottom of the page lists the current value of each edited field, its confidence, its source, the date and who saved it.

### 6.2 Location (pin tool)

1. Zoom in on the small map and click the exact spot. Switching to 3D helps to pick the right building.
2. Describe the **evidence** (at least 5 characters), for example "site plan p.3", "site visit 2026-11-20" or "developer email 12 Nov".
3. Click **Save verified location**.

The point must be inside the MMR area. **Clear location** removes the pin and asks for a reason; the project goes back to "location pending".

### 6.3 Configurations and prices

Add one row per configuration (for example "2 BHK"):
- carpet area min/max in sq ft;
- price min/max in **lakh** (enter 85 for ₹85 lakh, 185 for ₹1.85 crore);
- **Source URL / document**: required;
- **Verified**: tick only for an official document from the developer or the registry.

The project's public price range is calculated from these rows. If any row is not verified, the whole range shows as **indicative**. Use **remove** to delete a row. Never enter a price you cannot source. Never take prices from portals such as 99acres or MagicBricks (see [DATA_SOURCES_POLICY.md](DATA_SOURCES_POLICY.md)).

### 6.4 Media and rights

You can add:
- **images** (JPEG, PNG or WebP) or a **PDF brochure**, up to 10 MB. The file type is checked from the file itself, so a renamed file is refused;
- an **official YouTube video**, by pasting its link.

Every item needs **rights** information:

| Rights option | Shown publicly? |
|---|---|
| Our own (we created it) | Yes |
| Public domain | Yes |
| Licensed (paid/contract) | Yes, needs evidence |
| Developer gave written permission | Yes, needs evidence |
| Creative Commons licence | Yes, needs evidence |
| Official platform embed (e.g. developer's YouTube) | Yes, needs evidence (for a YouTube video, the link itself is recorded as evidence) |
| Link only — do not display | **No** |
| Unknown — do not display | **No** |

**Why media without rights stays hidden:** photos, renders and brochures belong to the developer or photographer. Publishing them without permission is copyright infringement and a legal risk for the business. The system therefore stores such media but never shows it, until you record a rights basis. For every publicly shown option except "our own" and "public domain", you must give an **evidence** reference (a URL or document reference, at least 5 characters).

**YouTube:** only YouTube links are accepted. Use the developer's **official** channel and enter the channel name as rights holder. The video is shown with YouTube's privacy-enhanced player (`youtube-nocookie.com`). The file is never downloaded or copied to our server.

Each media card shows **Shown publicly** or **Hidden (no display rights)**. You can update the rights or remove the item there.

### 6.5 Grouping phases

MahaRERA registers each phase or wing separately, so one real project can have several RERA IDs. Each starts as its own project.

To group them:
1. Open the main project.
2. Enter the RERA ID of another phase and click **Attach as phase**.
3. The registration moves into this project. The project it came from is unpublished if nothing is left in it; it is not deleted.

To undo, enter the RERA ID and click **Detach**. The registration returns to its original project, which is published again. A project's own original registration cannot be detached.

Candidates for grouping are listed under **Data quality → Possible phase groups** (section 7).

### 6.6 Publish / unpublish

The **Publish / Unpublish** button at the top hides or shows the project on the public site. Use it, for example, for a duplicate or a disputed record while you check it.

## 7. Data-quality flags and possible phase groups

**Admin → Data quality** (editor and above) has two views.

**Flags**: problems the importer found in the registry data. Click a flag to list the affected registrations. The flags are:

| Flag | Meaning |
|---|---|
| Ongoing, but the proposed completion date has passed | Overdue project not yet marked complete or extended |
| Promoter name missing in filing | No developer name in the registry |
| Name looks like a plot/survey descriptor | E.g. a survey number instead of a project name |
| Filed under Thane district with a Panvel-area pincode | Likely a district filing error |
| Proposed completion earlier than original | Unusual dates |
| Pincode outside MMR ranges / missing or invalid | Location data problem |
| Very large unit count (>3,000) | Check it is not a typo |
| Completion date before registration date | Date error |
| Original completion date missing | Incomplete filing |
| Unit count not a positive integer | Data error |
| Unrecognised status / project type | New value in the source file |
| Absent from the latest registry snapshot | Was in an earlier file, missing from the newest |

Flags describe the **source data**. We do not "fix" the registry. If the registry is wrong, keep its value and correct only our own descriptive fields, with a source note.

**Possible phase groups**: registrations with the same promoter, the same name and the same pincode. They are usually phases of one project. They are **never merged automatically**; use Attach as phase (section 6.5).

## 8. Enquiries pipeline

**Admin → Enquiries.** Agents see only enquiries assigned to them; editors and admins see all.

When a visitor sends an enquiry, it is saved here first. It is also emailed to the sales inbox (`ENQUIRY_NOTIFY_TO`, by default vantiqueproperties@gmail.com). Each card shows **emailed** or **email not sent**. "Email not sent" usually means SMTP is not configured; the enquiry is still saved here.

Each card shows the name, phone, email, project (or "General"), budget, preferred time, the date (UTC), the message, any campaign (UTM) tags, and earlier notes.

**Contact links:**
- the phone number is a **call** link (`tel:`);
- **WhatsApp** opens a chat with that number (`wa.me`);
- the email address opens your mail program.

**Statuses**: change them with the drop-down, then click **Update**.

| Status | Use when |
|---|---|
| new | Just arrived |
| contacted | You reached the person |
| qualified | Genuine buyer with a matching need/budget |
| visit | Site visit booked or done |
| won | Booking made |
| lost | Not proceeding |
| spam | Junk. Use it so spam does not distort your numbers |

**Assignment** (editor/admin): choose a staff member in the second drop-down. The agent then sees the enquiry in their list.

**Notes**: type the call outcome in the note box and click **Update**. Notes are kept with the enquiry and shown on the card, newest first.

The counters at the top show totals per status. The buttons filter the list by status.

**Privacy:** enquiries contain personal data. Visitors gave consent to be contacted about their enquiry only. Do not export it, forward it outside the team, or use it for unrelated marketing. See [SECURITY.md](SECURITY.md).

## 9. Users and roles

**Admin → Users** (admin only) lists accounts, with role and last sign-in.

- To give someone staff access: ask them to sign in once (this creates their account), then set their role and click **Save**.
- To remove access: set the status to **disabled**. They are signed out at once.
- You cannot demote or disable your own account. This prevents locking yourself out.
- Accounts without an email show their mobile number instead.
- The **MPIN** column shows whether the account has an MPIN: *Not set*, *Set*, *Temporary* (reset by an admin and not yet changed) or *Locked* (too many wrong attempts).
- **Reset MPIN** (admin only, for other accounts): type a temporary 6-digit MPIN and click **Set temporary MPIN**. The user is signed out everywhere and any lock is cleared. Give them the temporary MPIN privately (in person or by phone, not in a group chat). When they next sign in, they must choose a new MPIN before they can use the admin area. To change your own MPIN, use **Change your MPIN** on your own row.
- New MPIN accounts (for example an admin who signs in with a mobile number only) are created on the server with `npm run users:set-mpin` (see [SECURITY.md](SECURITY.md)). The MPIN is passed only in the `MPIN_VALUE` environment variable for that one command.
- Every change is recorded in the audit log.

Give each person the lowest role they need. Disable accounts of people who leave.

## 10. Audit log

**Admin → Audit log** (editor and above) records who changed what and when (UTC). It covers field edits (with before/after and source note), publishing, pins, location approvals and rejections, configurations, media, phase grouping, role changes and MPIN events (`auth.mpin_` sign-ins, failures, lockouts and changes; `user.mpin_reset`). MPINs themselves are never recorded.

Filter by action prefix, for example `location.`, `project.`, `media.` or `user.`. Project rows link to the project editor. Hover over the details column to see the full change.

Use it to answer "who changed this price/pin, and on what evidence?"

## 11. Enrichment page (new)

> **New:** this page is being built at the time of writing. Its exact layout may differ from this description. When in doubt, follow the explanations on the page itself.

**`/admin/enrichment`** brings together the tools for filling in facts the registry does not provide:
- **Official developer sites:** a list of each developer's official website, recorded only after the site's robots.txt and terms have been checked.
- **Fact review queue:** facts proposed from those sites (for example price ranges, configurations, carpet areas, addresses), each with its page URL and retrieval date. Nothing is published until an editor accepts it. Accepted facts are shown as **indicative**, with their source.
- **Address geocoding:** turning a sourced address into a candidate map location. As with OSM matches, a person reviews the result before the project appears on the map.

The rules in [DATA_SOURCES_POLICY.md](DATA_SOURCES_POLICY.md) apply: developer sites only, no portals, no Google, and no copying of text or photos.

## 12. Public access: what visitors see (all pages)

**Admin → Public access** (`/admin/public-access`, admin only) decides what **public visitors** see: people who are signed out, and buyers signed in with the `user` role. Agents, editors and admins always see everything.

**Since 2026-11-24 these settings apply everywhere project data appears**, not only on the project page: the home/explore map and list, search suggestions, `/projects`, area pages, developer and builder pages, Compare, the account page's saved projects and the AI assistant. There is one set of settings; you do not set each page separately.

How to use it:
- The page lists **sections and fields**. Each one is **Public** or **Locked**. A field (for example "Units") governs that value everywhere: project page, cards, map popups, compare, developer totals.
- A locked value is never sent to the browser. Visitors see "Locked — sign in" (or "Locked" in totals). Filters that would reveal it are switched off for them, for example the Locality (PIN code) and Village filters while the address is locked.
- Items marked **Sensitive** ask you to confirm before you make them public.
- **Reset to default** removes your choice and goes back to the built-in default. Nothing is deleted; every change is in the audit log (`access.rule.set`, `access.rule.reset`).
- **Always team only:** four items (pending-review records, the manual-review list, internal review states, source-file links) can never be made public.
- **Example:** "Unit count" governs the unit number everywhere: project page, cards, map popups, compare and developer totals.
- **Per project:** open the project in Admin → Projects and use the **Public access** panel to add an override for that project only ("Add override", then **Inherit global** to remove it). Projects with overrides are listed at the bottom of Admin → Public access.

The group **"Maps, lists and search"** (new) has one setting, **Map pins and card coordinates**. It is public by default, so pins stay on the public map. Locking it removes pins and coordinates for public visitors.

What public visitors see by default:
- project cards show the taluka/district, not the street address or PIN code;
- the map popup does not say "Location approximate";
- developer pages hide the company registry, directors and court records.
To show the street address again, make **Street address under the name** public. For the approximate-location note, make **Location (coordinates)** public (sensitive: it also publishes coordinates on the project page).

**Limits for public visitors (automatic):**
- At most **50 pages** of any list. Past that, a short notice replaces the cards.
- A daily allowance of project cards: **3,000 per day** per connection for signed-out visitors and **6,000 per day** per buyer account. Past it, the visitor sees "come back later". When a buyer account goes over, the admins get one email that day naming the account number. This is a sign of scraping; check the account in Admin → Users.
- The map sends at most 100 full cards per request, and pins only for the area in view.
- Staff are never limited.

## 13. Security: blocked visitors

**Admin → Security** (`/admin/security`, admin only) protects the site from scraping and abuse. Since 2026-11-24:

- **Only signed-out visitors are rate-limited and auto-blocked.** Anyone signed in (buyers included) is exempt. Your manual blocks still apply to everyone.
- **Auto-blocking is on.** A signed-out visitor who behaves like a scraper (too many requests, probing for weak spots, pretending to be Googlebot, walking through project lists) is blocked for **30 minutes**. After that, access comes back on its own. If they do it again, they are blocked again for another 30 minutes, and the block is counted as a repeat. A blocked visitor can still open the sign-in page, so a real customer on the same network can sign in.
- If the page shows **"Auto-blocking: disabled until TRUSTED_PROXY is set"**, the server setting `TRUSTED_PROXY` is missing. Ask whoever runs the server ([DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md)). Until it is set, nobody is auto-blocked.

### The "Blocked visitors" view

One row per offender (one internet address), covering the last 90 days:
- **Status:** blocked (with minutes left), blocked permanently, allowlisted, or not blocked;
- **Total blocks**, with a **Repeat offender** marker when there was more than one;
- the **last offence**, the **rules** that fired and the highest **risk score**, and request totals;
- how many other offenders share the same network or the same browser signature;
- **Shared address:** the address is used by many different devices (for example a mobile network). These are **not** blocked, only slowed down, so ordinary customers on that network are not locked out.

Use **By network (/24)** or **By user agent** at the top to group offenders that are probably the same scraper. Expand **incident history** on a row to see every detail: when it started and stopped, the pages requested (with counts), the browsers used, the reasons and the score, how long the block lasted and which repeat it was.

### Actions on an offender

Each action needs a **reason** and a **confirmation tick**, and is written to the audit log. Nothing is deleted.

| Action | Effect |
|---|---|
| **Unblock now** | Ends the address's current blocks. If it misbehaves again it is blocked again |
| **Block permanently** | A manual block with no end date, until an admin removes it |
| **Mark as allowed** | Allowlist: the address skips every limit and block. Use it only for your own office or a known partner |

The thresholds section (block length, score threshold, limits) is lower on the page. Change them only if you know why; the defaults are 30-minute blocks at a score of 80.

## 14. Media sources: reviewing project images

**Admin → Media sources** (`/admin/media-sources`, editor and above) shows project images that the image importer found on trusted sources. A developer runs the importer from the server ([DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md), "Project-image importer"). The sources and their licence rules are explained in [IMAGE_SOURCES.md](IMAGE_SOURCES.md).

| Source | What happens |
|---|---|
| Developer's official website (approved pages, on the developer's own site) | Published at once, under the owner's attestation of 2026-11-17. Images hosted elsewhere wait for review |
| YouTube thumbnail of a video on the developer's page | Waits for review |
| Image inside a brochure PDF we already hold | Waits for review |
| Wikimedia Commons (open licence) | Waits for review; hidden until approved |

The page shows counts (pending, approved, duplicates, skipped or failed) and a review list you can filter by **status** and **source**. Each candidate shows a preview, the project, how it was matched (with a link to the page or map element), the credit line, the licence and the source page.

Before approving, **open the source page**. Check that the image really shows this project and that its licence allows republishing.

- **Approve:** needs a short note and the confirmation tick. Open-licence images then become public with their credit line, and the project page links the licence and the source page.
- **Reject:** the image stays hidden and is not offered again.
- **Set as cover:** makes it the project's main photo (one cover per project).
- **Back to pending:** undo a decision.

"Duplicate" means the project already has the same picture. "Skipped" usually means a licence that does not allow reuse, a site whose robots.txt says no, or a missing setting (Commons needs `MEDIA_SOURCES_CONTACT_URL`). **Recent runs** lists each importer run. Images from portals, Google or anything without a clear licence are never collected.

## 15. Ground rules

- **Never invent data.** "Unavailable" and "location pending" are acceptable answers.
- **Every fact needs a source.** Use "verified" only with authoritative evidence.
- **No portal scraping.** Do not copy from 99acres, Housing, MagicBricks, NoBroker or Google Maps.
- **No media without rights.**
- **Registry values are not edited.** Corrections to the registry belong on the MahaRERA portal.
- **Personal data stays inside the admin area.**

---

## 16. Blog

**Admin → Blog** (editors and admins).

- **List:** counts of published, scheduled and draft posts, total views, search, filters. **Publish / Unpublish** and **Duplicate** work straight from the list.
- **Editor:** toolbar for headings, bold, italic, links, lists, quotes, tables and images, with a **Preview** tab. Uploaded images are converted to WebP and their metadata is removed. Use only images you have the right to use.
- **Topic and search:** category, tags (used to suggest related posts), search title and description for Google, and **Feature this post** (first on the blog).
- **Scheduling:** set the status to Published with a future date. The post appears on that date.
- **Views:** a total only. Staff, bots and prefetches are not counted, and nothing about the visitor is stored.

Posts supplied with the code are in `apps/web/content/blog`. `npm run blog:seed` checks them; `npm run blog:seed -- --publish` adds the missing ones and never changes a post that is already there (`--update` does).
